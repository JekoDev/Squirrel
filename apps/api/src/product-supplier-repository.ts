import { sqliteTransaction } from '@squirrel/db';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { currencyMinorUnits, DomainError, formatQuantity, parseMoneyMinor, parseQuantity } from '@squirrel/domain';

type Row = Record<string, unknown>;

export type ProductSupplierContext = { tenantId: string; actorId: string };
export type ProductSupplierInput = {
  supplierId: string;
  supplierSku?: string | null;
  unitCost?: string | null;
  currencyCode?: string;
  orderMultiple?: string;
  minimumOrderQuantity?: string;
  leadTimeDays?: number | null;
  preferred?: boolean;
};
export type ProductSupplier = {
  id: string;
  productId: string;
  sku: string;
  productName: string;
  supplierId: string;
  supplierName: string;
  supplierActive: boolean;
  supplierSku: string | null;
  unitCost: string | null;
  currencyCode: string;
  orderMultiple: string;
  minimumOrderQuantity: string;
  leadTimeDays: number | null;
  preferred: boolean;
  version: number;
  updatedAt: string;
};
export type ReplaceProductSuppliersResult = { productId: string; productVersion: number; suppliers: ProductSupplier[] };

type NormalizedInput = {
  supplierId: string;
  supplierSku: string | null;
  unitCostMinor: number | null;
  currencyCode: string;
  orderMultipleMilli: number;
  minimumOrderMilli: number;
  leadTimeDays: number | null;
  preferred: boolean;
};

export const storedOffer = (row: Row) => ({
  supplierId: String(row.supplier_id),
  supplierSku: row.supplier_sku === null ? null : String(row.supplier_sku),
  unitCostMinor: row.unit_cost_minor === null ? null : Number(row.unit_cost_minor),
  currencyCode: String(row.currency_code),
  orderMultipleMilli: Number(row.order_multiple_milli),
  minimumOrderMilli: Number(row.minimum_order_milli),
  leadTimeDays: row.lead_time_days === null ? null : Number(row.lead_time_days),
  preferred: Number(row.preferred) === 1,
});

export function productSupplierFromRow(row: Row): ProductSupplier {
  const currencyCode = String(row.currency_code);
  const unitCostMinor = row.unit_cost_minor === null ? null : Number(row.unit_cost_minor);
  const fractionDigits = currencyMinorUnits(currencyCode);
  const unitCost = unitCostMinor === null
    ? null
    : (unitCostMinor / (10 ** fractionDigits)).toFixed(fractionDigits);
  return {
    id: String(row.id),
    productId: String(row.product_id),
    sku: String(row.sku),
    productName: String(row.product_name),
    supplierId: String(row.supplier_id),
    supplierName: String(row.supplier_name),
    supplierActive: Number(row.supplier_active) === 1,
    supplierSku: row.supplier_sku === null ? null : String(row.supplier_sku),
    unitCost,
    currencyCode,
    orderMultiple: formatQuantity(Number(row.order_multiple_milli)),
    minimumOrderQuantity: formatQuantity(Number(row.minimum_order_milli)),
    leadTimeDays: row.lead_time_days === null ? null : Number(row.lead_time_days),
    preferred: Number(row.preferred) === 1,
    version: Number(row.version),
    updatedAt: String(row.updated_at),
  };
}

export function normalizeOffers(value: ProductSupplierInput[], baseCurrency: string): NormalizedInput[] {
  if (!Array.isArray(value) || value.length > 20) {
    throw new DomainError('INVALID_PRODUCT_SUPPLIERS', 'Assign at most 20 suppliers to one product.', 400);
  }
  const seen = new Set<string>();
  const normalized = value.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new DomainError('INVALID_PRODUCT_SUPPLIERS', 'Each supplier offer must be an object.', 400);
    }
    const supplierId = typeof raw.supplierId === 'string' ? raw.supplierId.trim() : '';
    if (!supplierId || supplierId.length > 80 || seen.has(supplierId)) {
      throw new DomainError('INVALID_PRODUCT_SUPPLIERS', 'Supplier IDs must be present and unique.', 400);
    }
    seen.add(supplierId);
    if (raw.supplierSku !== undefined && raw.supplierSku !== null && typeof raw.supplierSku !== 'string') {
      throw new DomainError('INVALID_SUPPLIER_SKU', 'Supplier SKU must be text.', 400);
    }
    const supplierSkuText = typeof raw.supplierSku === 'string' ? raw.supplierSku.normalize('NFKC').trim() : '';
    if (supplierSkuText.length > 80 || /[\u0000-\u001f\u007f]/u.test(supplierSkuText)) {
      throw new DomainError('INVALID_SUPPLIER_SKU', 'Supplier SKU must be at most 80 characters without control characters.', 400);
    }
    if (raw.currencyCode !== undefined && typeof raw.currencyCode !== 'string') {
      throw new DomainError('INVALID_CURRENCY', 'Currency must be an uppercase ISO 4217 code.', 400);
    }
    if (raw.unitCost !== undefined && raw.unitCost !== null && typeof raw.unitCost !== 'string') {
      throw new DomainError('INVALID_SUPPLIER_PRICE', 'Supplier price must be a decimal string.', 400);
    }
    const currencyCode = (raw.currencyCode ?? baseCurrency).trim().toUpperCase();
    currencyMinorUnits(currencyCode);
    const unitCostMinor = raw.unitCost === undefined || raw.unitCost === null || raw.unitCost === ''
      ? null : parseMoneyMinor(raw.unitCost, currencyCode);
    const orderMultipleMilli = parseQuantity(raw.orderMultiple ?? '1');
    const minimumOrderMilli = parseQuantity(raw.minimumOrderQuantity ?? '1');
    const leadTimeDays = raw.leadTimeDays === undefined || raw.leadTimeDays === null ? null : raw.leadTimeDays;
    if (leadTimeDays !== null && (!Number.isSafeInteger(leadTimeDays) || leadTimeDays < 0 || leadTimeDays > 3650)) {
      throw new DomainError('INVALID_LEAD_TIME', 'Supplier lead time must be a whole number from 0 to 3650 days.', 400);
    }
    if (raw.preferred !== undefined && typeof raw.preferred !== 'boolean') {
      throw new DomainError('INVALID_PRODUCT_SUPPLIERS', 'Preferred must be true or false.', 400);
    }
    return {
      supplierId,
      supplierSku: supplierSkuText || null,
      unitCostMinor,
      currencyCode,
      orderMultipleMilli,
      minimumOrderMilli,
      leadTimeDays,
      preferred: raw.preferred ?? false,
    };
  });
  if (normalized.filter((offer) => offer.preferred).length > 1) {
    throw new DomainError('MULTIPLE_PREFERRED_SUPPLIERS', 'Choose at most one preferred supplier for a product.', 400);
  }
  return normalized.sort((left, right) => left.supplierId < right.supplierId ? -1 : left.supplierId > right.supplierId ? 1 : 0);
}

/** Local SQLite adapter for tenant-scoped product/supplier offers and their audit history. */
export interface ProductSupplierRepository {
  listForProduct(tenantId: string, productId: string): Promise<ProductSupplier[]>;
  list(tenantId: string): Promise<ProductSupplier[]>;
  replace(context: ProductSupplierContext, productId: string, expectedVersion: number,
    offers: ProductSupplierInput[]): Promise<ReplaceProductSuppliersResult>;
}

export class SqliteProductSupplierRepository implements ProductSupplierRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  async listForProduct(tenantId: string, productId: string): Promise<ProductSupplier[]> {
    const product = this.db.prepare('SELECT id FROM products WHERE tenant_id = ? AND id = ?')
      .get(tenantId, productId);
    if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
    const rows = this.db.prepare(`SELECT offer.id, offer.product_id, products.sku, products.name AS product_name,
        offer.supplier_id, suppliers.name AS supplier_name, suppliers.active AS supplier_active,
        offer.supplier_sku, offer.unit_cost_minor, offer.currency_code, offer.order_multiple_milli,
        offer.minimum_order_milli, offer.lead_time_days, offer.preferred, offer.version, offer.updated_at
      FROM product_suppliers offer
      JOIN products ON products.tenant_id = offer.tenant_id AND products.id = offer.product_id
      JOIN suppliers ON suppliers.tenant_id = offer.tenant_id AND suppliers.id = offer.supplier_id
      WHERE offer.tenant_id = ? AND offer.product_id = ?
      ORDER BY offer.preferred DESC, suppliers.name, offer.supplier_id`).all(tenantId, productId) as Row[];
    return rows.map(productSupplierFromRow);
  }

  async list(tenantId: string): Promise<ProductSupplier[]> {
    const rows = this.db.prepare(`SELECT offer.id, offer.product_id, products.sku, products.name AS product_name,
        offer.supplier_id, suppliers.name AS supplier_name, suppliers.active AS supplier_active,
        offer.supplier_sku, offer.unit_cost_minor, offer.currency_code, offer.order_multiple_milli,
        offer.minimum_order_milli, offer.lead_time_days, offer.preferred, offer.version, offer.updated_at
      FROM product_suppliers offer
      JOIN products ON products.tenant_id = offer.tenant_id AND products.id = offer.product_id
      JOIN suppliers ON suppliers.tenant_id = offer.tenant_id AND suppliers.id = offer.supplier_id
      WHERE offer.tenant_id = ? AND products.active = 1
      ORDER BY products.sku, offer.preferred DESC, suppliers.name, offer.supplier_id`).all(tenantId) as Row[];
    return rows.map(productSupplierFromRow);
  }

  async replace(
    context: ProductSupplierContext,
    productId: string,
    expectedVersion: number,
    offers: ProductSupplierInput[],
  ): Promise<ReplaceProductSuppliersResult> {
    return sqliteTransaction(this.db, async () => {
      const product = this.db.prepare(`SELECT id, sku, version FROM products WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, productId) as Row | undefined;
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        throw new DomainError('INVALID_PRODUCT_VERSION', 'A positive product version is required.', 400);
      }
      if (Number(product.version) !== expectedVersion) {
        throw new DomainError('PRODUCT_VERSION_CONFLICT', 'This product changed. Reload it before saving supplier offers.', 409);
      }
      const baseCurrency = String((this.db.prepare('SELECT base_currency FROM tenants WHERE id = ?')
        .get(context.tenantId) as Row | undefined)?.base_currency ?? 'EUR').toUpperCase();
      const normalized = normalizeOffers(offers, baseCurrency);
      const existing = this.db.prepare(`SELECT offer.supplier_id, offer.supplier_sku, offer.unit_cost_minor, offer.currency_code,
          offer.order_multiple_milli, offer.minimum_order_milli, offer.lead_time_days, offer.preferred
        FROM product_suppliers offer WHERE offer.tenant_id = ? AND offer.product_id = ? ORDER BY offer.supplier_id COLLATE BINARY`)
        .all(context.tenantId, productId) as Row[];
      const previous = existing.map(storedOffer);
      if (JSON.stringify(previous) !== JSON.stringify(normalized)) {
        const supplierIds = normalized.map((offer) => offer.supplierId);
        const activeSuppliers = supplierIds.length === 0 ? [] : this.db.prepare(`SELECT id FROM suppliers
          WHERE tenant_id = ? AND active = 1 AND id IN (${supplierIds.map(() => '?').join(',')})`)
          .all(context.tenantId, ...supplierIds) as Row[];
        if (activeSuppliers.length !== supplierIds.length) {
          throw new DomainError('SUPPLIER_NOT_FOUND', 'Every linked supplier must exist and be active in this workspace.', 404);
        }
        for (const offer of normalized) {
          if (!offer.supplierSku) continue;
          const collision = this.db.prepare(`SELECT product_id FROM product_suppliers
            WHERE tenant_id = ? AND supplier_id = ? AND supplier_sku = ? AND product_id <> ? LIMIT 1`)
            .get(context.tenantId, offer.supplierId, offer.supplierSku, productId);
          if (collision) {
            throw new DomainError('SUPPLIER_SKU_ALREADY_LINKED', 'That supplier item number is already linked to another product.', 409);
          }
        }
        const changed = this.db.prepare('UPDATE products SET version = version + 1 WHERE tenant_id = ? AND id = ? AND version = ?')
          .run(context.tenantId, productId, expectedVersion).changes;
        if (changed !== 1) throw new DomainError('PRODUCT_VERSION_CONFLICT', 'This product changed. Reload it before saving supplier offers.', 409);
        const now = new Date().toISOString();
        this.db.prepare('UPDATE product_suppliers SET preferred = 0 WHERE tenant_id = ? AND product_id = ?')
          .run(context.tenantId, productId);
        const upsert = this.db.prepare(`INSERT INTO product_suppliers
          (id, tenant_id, product_id, supplier_id, supplier_sku, unit_cost_minor, currency_code,
           order_multiple_milli, minimum_order_milli, lead_time_days, preferred, version,
           created_by, updated_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
          ON CONFLICT (tenant_id, product_id, supplier_id) DO UPDATE SET
            supplier_sku = excluded.supplier_sku, unit_cost_minor = excluded.unit_cost_minor,
            currency_code = excluded.currency_code, order_multiple_milli = excluded.order_multiple_milli,
            minimum_order_milli = excluded.minimum_order_milli, lead_time_days = excluded.lead_time_days,
            preferred = excluded.preferred, version = product_suppliers.version + 1,
            updated_by = excluded.updated_by, updated_at = excluded.updated_at`);
        for (const offer of normalized) {
          upsert.run(randomUUID(), context.tenantId, productId, offer.supplierId, offer.supplierSku,
            offer.unitCostMinor, offer.currencyCode, offer.orderMultipleMilli, offer.minimumOrderMilli,
            offer.leadTimeDays, Number(offer.preferred), context.actorId, context.actorId, now, now);
        }
        if (supplierIds.length === 0) {
          this.db.prepare('DELETE FROM product_suppliers WHERE tenant_id = ? AND product_id = ?').run(context.tenantId, productId);
        } else {
          this.db.prepare(`DELETE FROM product_suppliers WHERE tenant_id = ? AND product_id = ?
            AND supplier_id NOT IN (${supplierIds.map(() => '?').join(',')})`).run(context.tenantId, productId, ...supplierIds);
        }
        await this.auditEvents.append({
          tenantId: context.tenantId,
          actorId: context.actorId,
          action: 'catalog.product.suppliers.update',
          resourceType: 'product',
          resourceId: productId,
          details: {
            sku: String(product.sku),
            expectedVersion,
            nextVersion: expectedVersion + 1,
            before: previous,
            after: normalized,
          },
          occurredAt: now,
        });
      }
      const rows = this.db.prepare(`SELECT offer.id, offer.product_id, products.sku, products.name AS product_name,
          offer.supplier_id, suppliers.name AS supplier_name, suppliers.active AS supplier_active,
          offer.supplier_sku, offer.unit_cost_minor, offer.currency_code, offer.order_multiple_milli,
          offer.minimum_order_milli, offer.lead_time_days, offer.preferred, offer.version, offer.updated_at
        FROM product_suppliers offer
        JOIN products ON products.tenant_id = offer.tenant_id AND products.id = offer.product_id
        JOIN suppliers ON suppliers.tenant_id = offer.tenant_id AND suppliers.id = offer.supplier_id
        WHERE offer.tenant_id = ? AND offer.product_id = ? ORDER BY offer.preferred DESC, suppliers.name, offer.supplier_id`)
        .all(context.tenantId, productId) as Row[];
      const currentVersion = Number((this.db.prepare('SELECT version FROM products WHERE tenant_id = ? AND id = ?')
        .get(context.tenantId, productId) as Row).version);
      return { productId, productVersion: currentVersion, suppliers: rows.map(productSupplierFromRow) };
    });
  }
}
