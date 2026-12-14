import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction,
  type PostgresConnectionPool, type PostgresQueryClient as Client } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import { normalizeOffers, productSupplierFromRow, storedOffer, type ProductSupplierContext,
  type ProductSupplierInput, type ProductSupplierRepository } from './product-supplier-repository.ts';

async function rows<T>(client: Client, sql: string, values: unknown[]) {
  return (await client.query(sql, values) as { rows: T[] }).rows;
}

async function readOffers(client: Client, tenant: string, productId?: string) {
  const offers = await rows<Record<string, unknown> & { updated_at: Date }>(client, `SELECT o.*,
      p.sku, p.name AS product_name, s.name AS supplier_name, s.active AS supplier_active
    FROM public.product_suppliers o
    JOIN public.products p ON p.tenant_id=o.tenant_id AND p.id=o.product_id
    JOIN public.suppliers s ON s.tenant_id=o.tenant_id AND s.id=o.supplier_id
    WHERE o.tenant_id=$1 AND (($2::text IS NULL AND p.active) OR o.product_id=$2)
    ORDER BY p.sku,o.preferred DESC,s.name,o.supplier_id`, [tenant, productId ?? null]);
  return offers.map(row => productSupplierFromRow({ ...row, updated_at: row.updated_at.toISOString() }));
}

async function requireEditor(client: Client, { tenantId, actorId }: ProductSupplierContext) {
  const [actor] = await rows<{ role: string }>(client,
    'SELECT role FROM public.user_accounts WHERE tenant_id=$1 AND id=$2 AND active FOR SHARE', [tenantId, actorId]);
  if (actor?.role === 'admin') return;
  if (actor?.role !== 'warehouse_manager') throw new DomainError('FORBIDDEN', 'Catalog management is required.', 403);
  const grants = await rows<{ warehouse_id: string }>(client, `SELECT warehouse_id FROM public.user_warehouse_access
    WHERE tenant_id=$1 AND user_id=$2 AND access_level='edit' ORDER BY warehouse_id FOR SHARE`, [tenantId, actorId]);
  const sites = await rows<{ id: string }>(client, 'SELECT id FROM public.warehouses WHERE tenant_id=$1', [tenantId]);
  const allowed = new Set(grants.map(g => g.warehouse_id));
  if (!sites.length || sites.some(site => !allowed.has(site.id))) {
    throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'Edit access to all warehouses is required.', 403);
  }
}

export class PostgresProductSupplierRepository implements ProductSupplierRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  list(tenantId: string) {
    return withPostgresTenantTransaction(this.pool, tenantId, client => readOffers(client, tenantId));
  }

  listForProduct(tenantId: string, productId: string) {
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      const [product] = await rows(client, 'SELECT id FROM public.products WHERE tenant_id=$1 AND id=$2', [tenantId, productId]);
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
      return readOffers(client, tenantId, productId);
    });
  }

  async replace(context: ProductSupplierContext, productId: string, expectedVersion: number, offers: ProductSupplierInput[]) {
    const { tenantId, actorId } = context;
    try {
      return await withPostgresTenantTransaction(this.pool, tenantId, async client => {
        await requireEditor(client, context);
        // Purchase orders lock this same product before reading the price and quantity terms.
        const [product] = await rows<{ sku: string; version: number; base_currency: string }>(client,
          `SELECT p.sku,p.version,t.base_currency FROM public.products p JOIN public.tenants t ON t.id=p.tenant_id
           WHERE p.tenant_id=$1 AND p.id=$2 FOR UPDATE OF p`, [tenantId, productId]);
        if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
        if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
          throw new DomainError('INVALID_PRODUCT_VERSION', 'A positive product version is required.', 400);
        }
        if (product.version !== expectedVersion) {
          throw new DomainError('PRODUCT_VERSION_CONFLICT', 'Reload the product before saving supplier offers.', 409);
        }
        const after = normalizeOffers(offers, product.base_currency);
        const before = (await rows<Record<string, unknown>>(client,
          'SELECT * FROM public.product_suppliers WHERE tenant_id=$1 AND product_id=$2', [tenantId, productId]))
          .map(storedOffer).sort((a,b) => a.supplierId < b.supplierId ? -1 : a.supplierId > b.supplierId ? 1 : 0);
        const changed = JSON.stringify(before) !== JSON.stringify(after);
        if (changed) {
          const ids = after.map(o => o.supplierId);
          const active = await rows(client,
            'SELECT id FROM public.suppliers WHERE tenant_id=$1 AND active AND id=ANY($2::text[])', [tenantId, ids]);
          if (active.length !== ids.length) {
            throw new DomainError('SUPPLIER_NOT_FOUND', 'Every linked supplier must exist and be active in this workspace.', 404);
          }
          await client.query('UPDATE public.products SET version=version+1 WHERE tenant_id=$1 AND id=$2', [tenantId, productId]);
          await client.query('DELETE FROM public.product_suppliers WHERE tenant_id=$1 AND product_id=$2 AND supplier_id<>ALL($3::text[])',
            [tenantId, productId, ids]);
          await client.query('UPDATE public.product_suppliers SET preferred=false WHERE tenant_id=$1 AND product_id=$2 AND preferred',
            [tenantId, productId]);
          for (const offer of after) {
            await client.query(`INSERT INTO public.product_suppliers
              (id,tenant_id,product_id,supplier_id,supplier_sku,unit_cost_minor,currency_code,order_multiple_milli,
               minimum_order_milli,lead_time_days,preferred,created_by,updated_by,created_at,updated_at)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,now(),now())
              ON CONFLICT (tenant_id,product_id,supplier_id) DO UPDATE SET
                supplier_sku=excluded.supplier_sku,unit_cost_minor=excluded.unit_cost_minor,currency_code=excluded.currency_code,
                order_multiple_milli=excluded.order_multiple_milli,minimum_order_milli=excluded.minimum_order_milli,
                lead_time_days=excluded.lead_time_days,preferred=excluded.preferred,version=product_suppliers.version+1,
                updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
            [randomUUID(), tenantId, productId, offer.supplierId, offer.supplierSku, offer.unitCostMinor,
              offer.currencyCode, offer.orderMultipleMilli, offer.minimumOrderMilli, offer.leadTimeDays, offer.preferred, actorId]);
          }
          await new PostgresAuditEventWriter(client, tenantId).append({
            actorId, action: 'catalog.product.suppliers.update', resourceType: 'product', resourceId: productId,
            details: { sku: product.sku, expectedVersion, nextVersion: expectedVersion + 1, before, after },
          });
        }
        return { productId, productVersion: expectedVersion + Number(changed), suppliers: await readOffers(client, tenantId, productId) };
      });
    } catch (error) {
      const pg = error as { code?: string; constraint?: string };
      if (pg?.code === '23505' && pg.constraint === 'product_suppliers_supplier_sku_uq') {
        throw new DomainError('SUPPLIER_SKU_ALREADY_LINKED', 'That supplier item number is already linked to another product.', 409);
      }
      throw error;
    }
  }
}
