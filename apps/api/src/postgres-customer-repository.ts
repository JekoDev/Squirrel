import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import {
  customerFromRow, normalizedEmail, normalizedName, optionalText, requestHash,
  type Customer, type CustomerContext, type CustomerDirectoryScope, type CustomerInput,
  type CustomerRepository, type UpdateCustomerInput,
} from './customer-repository.ts';

type Row = Record<string, unknown>;

async function query(client: PostgresQueryClient, sql: string, values: unknown[]) {
  try {
    return (await client.query(sql, values) as { rows: Row[] }).rows;
  } catch (error) {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code === '23505' && pg.constraint === 'customers_tenant_name_key') {
      throw new DomainError('CUSTOMER_ALREADY_EXISTS', 'A customer with that name already exists.', 409);
    }
    throw error;
  }
}

function fields(input: CustomerInput | UpdateCustomerInput, prior?: Customer) {
  const { name, nameKey } = normalizedName(input.name ?? prior?.name ?? '');
  const merged = { ...prior, ...input };
  return [name, nameKey, normalizedEmail(merged.email), optionalText(merged.phone, 48, 'Phone'),
    optionalText(merged.addressLine1, 180, 'Address line'), optionalText(merged.addressLine2, 180, 'Address line'),
    optionalText(merged.postalCode, 24, 'Postal code'), optionalText(merged.city, 100, 'City'),
    optionalText(merged.region, 100, 'Region'), optionalText(merged.country, 80, 'Country')];
}

export class PostgresCustomerRepository implements CustomerRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  async listCustomers(tenantId: string, scope?: CustomerDirectoryScope) {
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      const rows = await query(client, `WITH visible AS (
        SELECT c.*, ($2::text[] IS NULL OR EXISTS (
          SELECT 1 FROM public.orders o WHERE o.tenant_id = c.tenant_id
            AND o.customer_id = c.id AND o.warehouse_id = ANY($2))) AS contact_visible
        FROM public.customers c WHERE c.tenant_id = $1 AND ($3::text[] IS NULL OR EXISTS (
          SELECT 1 FROM public.orders o WHERE o.tenant_id = c.tenant_id
            AND o.customer_id = c.id AND o.warehouse_id = ANY($3)))
      ) SELECT id, name, active, version, created_at, updated_at,
        CASE WHEN contact_visible THEN email END AS email,
        CASE WHEN contact_visible THEN phone END AS phone,
        CASE WHEN contact_visible THEN address_line1 END AS address_line1,
        CASE WHEN contact_visible THEN address_line2 END AS address_line2,
        CASE WHEN contact_visible THEN postal_code END AS postal_code,
        CASE WHEN contact_visible THEN city END AS city,
        CASE WHEN contact_visible THEN region END AS region,
        CASE WHEN contact_visible THEN country END AS country
      FROM visible ORDER BY active DESC, name COLLATE "C", id`,
      [tenantId, scope ? scope.contactWarehouseIds ?? [] : null, scope?.nameWarehouseIds ?? null]);
      return rows.map(customerFromRow);
    });
  }

  async findCustomerByExactName(tenantId: string, name: string) {
    const key = name.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase('en');
    if (key.length < 2 || key.length > 160) return null;
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      const [row] = await query(client, 'SELECT id, name, active FROM public.customers WHERE tenant_id = $1 AND name_key = $2', [tenantId, key]);
      return row ? { id: String(row.id), name: String(row.name), active: row.active === true } : null;
    });
  }

  async createCustomer({ tenantId, actorId, idempotencyKey }: CustomerContext, input: CustomerInput) {
    const hash = requestHash(input);
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [JSON.stringify(['customers.create', tenantId, idempotencyKey])]);
      const [prior] = await query(client, `SELECT request_hash, response_json FROM public.customer_create_idempotency
        WHERE tenant_id = $1 AND idempotency_key = $2`, [tenantId, idempotencyKey]);
      if (prior) {
        if (prior.request_hash !== hash) throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'That request key was already used for a different action.', 409);
        return { result: prior.response_json as Customer, replayed: true };
      }
      const id = randomUUID();
      const [row] = await query(client, `INSERT INTO public.customers
        (id, tenant_id, name, name_key, email, phone, address_line1, address_line2, postal_code, city, region, country,
          created_by, created_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now(),now()) RETURNING *`,
      [id, tenantId, ...fields(input), actorId]);
      const result = customerFromRow(row!);
      await new PostgresAuditEventWriter(client, tenantId).append({
        actorId, action: 'customers.create', resourceType: 'customer', resourceId: id,
        details: { customerId: id }, occurredAt: result.createdAt,
      });
      await client.query(`INSERT INTO public.customer_create_idempotency
        (tenant_id, idempotency_key, request_hash, response_json, created_at) VALUES ($1,$2,$3,$4::jsonb,now())`,
      [tenantId, idempotencyKey, hash, JSON.stringify(result)]);
      return { result, replayed: false };
    });
  }

  async updateCustomer({ tenantId, actorId }: Omit<CustomerContext, 'idempotencyKey'>, id: string, input: UpdateCustomerInput) {
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      const [prior] = await query(client, 'SELECT * FROM public.customers WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, id]);
      if (!prior) throw new DomainError('CUSTOMER_NOT_FOUND', 'Customer was not found.', 404);
      const current = customerFromRow(prior);
      if (current.version !== input.version) throw new DomainError('CUSTOMER_VERSION_CONFLICT', 'Customer details changed. Reload and try again.', 409);
      const [row] = await query(client, `UPDATE public.customers SET name=$3, name_key=$4, email=$5, phone=$6,
        address_line1=$7, address_line2=$8, postal_code=$9, city=$10, region=$11, country=$12, active=$13,
        version=version+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [tenantId, id, ...fields(input, current), input.active ?? current.active]);
      const result = customerFromRow(row!);
      await new PostgresAuditEventWriter(client, tenantId).append({
        actorId, action: 'customers.update', resourceType: 'customer', resourceId: id,
        details: { changedFields: Object.keys(input).filter(key => key !== 'version') }, occurredAt: result.updatedAt,
      });
      return result;
    });
  }
}
