import { sqliteTransaction } from '@squirrel/db';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';

type Row = Record<string, unknown>;
export type CustomerContext = { tenantId: string; actorId: string; idempotencyKey: string };
export type CustomerInput = {
  name: string; email?: string; phone?: string; addressLine1?: string; addressLine2?: string;
  postalCode?: string; city?: string; region?: string; country?: string;
};
export type UpdateCustomerInput = {
  version: number; name?: string; email?: string | null; phone?: string | null;
  addressLine1?: string | null; addressLine2?: string | null; postalCode?: string | null;
  city?: string | null; region?: string | null; country?: string | null; active?: boolean;
};
export type Customer = {
  id: string; name: string; email: string | null; phone: string | null;
  addressLine1: string | null; addressLine2: string | null; postalCode: string | null;
  city: string | null; region: string | null; country: string | null;
  active: boolean; version: number; createdAt: string; updatedAt: string;
};
export type IdempotentCustomerResult = { result: Customer; replayed: boolean };
export type CustomerDirectoryScope = {
  contactWarehouseIds: readonly string[];
  /** Omit to allow order writers to search the tenant-wide customer directory by name. */
  nameWarehouseIds?: readonly string[];
};

export interface CustomerRepository {
  listCustomers(tenantId: string, scope?: CustomerDirectoryScope): Promise<Customer[]>;
  findCustomerByExactName(tenantId: string, name: string): Promise<Pick<Customer, 'id' | 'name' | 'active'> | null>;
  createCustomer(context: CustomerContext, input: CustomerInput): Promise<IdempotentCustomerResult>;
  updateCustomer(context: Omit<CustomerContext, 'idempotencyKey'>, customerId: string, input: UpdateCustomerInput): Promise<Customer>;
}

function isoNow(): string {
  return new Date().toISOString();
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function requestHash(value: unknown): string {
  return createHash('sha256').update(stable(value)).digest('hex');
}

export function normalizedName(value: string): { name: string; nameKey: string } {
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 160) throw new DomainError('INVALID_CUSTOMER', 'Customer name must be between 2 and 160 characters.', 400);
  return { name, nameKey: name.normalize('NFKC').toLocaleLowerCase('en') };
}

export function optionalText(value: string | null | undefined, max: number, label: string): string | null {
  const normalized = value?.trim().replace(/\s+/g, ' ') ?? '';
  if (normalized.length > max) throw new DomainError('INVALID_CUSTOMER', `${label} must be at most ${max} characters.`, 400);
  return normalized || null;
}

export function normalizedEmail(value: string | null | undefined): string | null {
  const email = optionalText(value, 254, 'Email')?.toLowerCase() ?? null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new DomainError('INVALID_CUSTOMER_EMAIL', 'Enter a valid customer email address.', 400);
  }
  return email;
}

export function customerFromRow(row: Row): Customer {
  return {
    id: String(row.id), name: String(row.name), email: row.email === null ? null : String(row.email),
    phone: row.phone === null ? null : String(row.phone),
    addressLine1: row.address_line1 === null ? null : String(row.address_line1),
    addressLine2: row.address_line2 === null ? null : String(row.address_line2),
    postalCode: row.postal_code === null ? null : String(row.postal_code),
    city: row.city === null ? null : String(row.city), region: row.region === null ? null : String(row.region),
    country: row.country === null ? null : String(row.country), active: Number(row.active) === 1,
    version: Number(row.version),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

const customerSelect = `SELECT id, name, email, phone, address_line1, address_line2, postal_code, city, region, country,
    active, version, created_at, updated_at FROM customers`;

/** Async customer directory port backed by tenant-scoped SQLite transactions and audit events. */
export class SqliteCustomerRepository implements CustomerRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  async listCustomers(tenantId: string, scope?: CustomerDirectoryScope): Promise<Customer[]> {
    if (scope === undefined) {
      return (this.db.prepare(`${customerSelect} WHERE tenant_id = ? ORDER BY active DESC, name, id`).all(tenantId) as Row[])
        .map(customerFromRow);
    }
    const contactWarehouseIds = [...new Set(scope.contactWarehouseIds)];
    const nameWarehouseIds = scope.nameWarehouseIds === undefined ? undefined : [...new Set(scope.nameWarehouseIds)];
    const hasContactOrder = contactWarehouseIds.length > 0
      ? `EXISTS (SELECT 1 FROM orders scoped_order
          WHERE scoped_order.tenant_id = customers.tenant_id AND scoped_order.customer_id = customers.id
            AND scoped_order.warehouse_id IN (${contactWarehouseIds.map(() => '?').join(', ')}))`
      : '0';
    const hasNameOrder = nameWarehouseIds === undefined ? '1' : nameWarehouseIds.length > 0
      ? `EXISTS (SELECT 1 FROM orders name_order
          WHERE name_order.tenant_id = customers.tenant_id AND name_order.customer_id = customers.id
            AND name_order.warehouse_id IN (${nameWarehouseIds.map(() => '?').join(', ')}))`
      : '0';
    const scopedQuery = `SELECT id, name,
        CASE WHEN contact_visible THEN email ELSE NULL END AS email,
        CASE WHEN contact_visible THEN phone ELSE NULL END AS phone,
        CASE WHEN contact_visible THEN address_line1 ELSE NULL END AS address_line1,
        CASE WHEN contact_visible THEN address_line2 ELSE NULL END AS address_line2,
        CASE WHEN contact_visible THEN postal_code ELSE NULL END AS postal_code,
        CASE WHEN contact_visible THEN city ELSE NULL END AS city,
        CASE WHEN contact_visible THEN region ELSE NULL END AS region,
        CASE WHEN contact_visible THEN country ELSE NULL END AS country,
        active, version, created_at, updated_at
      FROM (
        SELECT customers.*, ${hasContactOrder} AS contact_visible, ${hasNameOrder} AS name_visible
        FROM customers WHERE tenant_id = ?
      ) WHERE name_visible ORDER BY active DESC, name, id`;
    return (this.db.prepare(scopedQuery).all(
      ...contactWarehouseIds, ...(nameWarehouseIds ?? []), tenantId,
    ) as Row[]).map(customerFromRow);
  }

  async findCustomerByExactName(tenantId: string, name: string): Promise<Pick<Customer, 'id' | 'name' | 'active'> | null> {
    const nameKey = name.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase('en');
    if (nameKey.length < 2 || nameKey.length > 160) return null;
    const row = this.db.prepare('SELECT id, name, active FROM customers WHERE tenant_id = ? AND name_key = ?')
      .get(tenantId, nameKey) as Row | undefined;
    return row ? { id: String(row.id), name: String(row.name), active: Number(row.active) === 1 } : null;
  }

  async createCustomer(context: CustomerContext, input: CustomerInput): Promise<IdempotentCustomerResult> {
    const bodyHash = requestHash(input);
    return sqliteTransaction(this.db, async () => {
      const existing = this.db.prepare(`SELECT action, request_hash, response_json FROM idempotency_records
        WHERE tenant_id = ? AND idempotency_key = ?`).get(context.tenantId, context.idempotencyKey) as Row | undefined;
      if (existing) {
        if (existing.action !== 'customers.create' || existing.request_hash !== bodyHash) {
          throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'That request key was already used for a different action.', 409);
        }
        if (typeof existing.response_json !== 'string') {
          throw new DomainError('IDEMPOTENCY_RESULT_MISSING', 'The original customer result is unavailable. Contact an administrator.', 500);
        }
        const result = JSON.parse(String(existing.response_json)) as Customer;
        return { result, replayed: true };
      }
      this.db.prepare(`INSERT INTO idempotency_records (tenant_id, idempotency_key, action, request_hash, response_json, created_at)
        VALUES (?, ?, 'customers.create', ?, NULL, ?)`).run(context.tenantId, context.idempotencyKey, bodyHash, isoNow());
      const { name, nameKey } = normalizedName(input.name);
      const email = normalizedEmail(input.email);
      const phone = optionalText(input.phone, 48, 'Phone');
      const addressLine1 = optionalText(input.addressLine1, 180, 'Address line');
      const addressLine2 = optionalText(input.addressLine2, 180, 'Address line');
      const postalCode = optionalText(input.postalCode, 24, 'Postal code');
      const city = optionalText(input.city, 100, 'City');
      const region = optionalText(input.region, 100, 'Region');
      const country = optionalText(input.country, 80, 'Country');
      const id = randomUUID();
      const createdAt = isoNow();
      try {
        this.db.prepare(`INSERT INTO customers
          (id, tenant_id, name, name_key, email, phone, address_line1, address_line2, postal_code, city, region, country,
           active, version, created_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?)`)
          .run(id, context.tenantId, name, nameKey, email, phone, addressLine1, addressLine2, postalCode, city, region, country,
            context.actorId, createdAt, createdAt);
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE constraint failed: customers.tenant_id, customers.name_key')) {
          throw new DomainError('CUSTOMER_ALREADY_EXISTS', 'A customer with that name already exists.', 409);
        }
        throw error;
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'customers.create',
        resourceType: 'customer', resourceId: id, details: { customerId: id }, occurredAt: createdAt,
      });
      const row = this.db.prepare(`${customerSelect} WHERE tenant_id = ? AND id = ?`).get(context.tenantId, id) as Row;
      const result = customerFromRow(row);
      this.db.prepare(`UPDATE idempotency_records SET response_json = ? WHERE tenant_id = ? AND idempotency_key = ?`)
        .run(JSON.stringify(result), context.tenantId, context.idempotencyKey);
      return { result, replayed: false };
    });
  }

  async updateCustomer(context: Omit<CustomerContext, 'idempotencyKey'>, customerId: string, input: UpdateCustomerInput): Promise<Customer> {
    return sqliteTransaction(this.db, async () => {
      const current = this.db.prepare(`${customerSelect} WHERE tenant_id = ? AND id = ?`)
        .get(context.tenantId, customerId) as Row | undefined;
      if (!current) throw new DomainError('CUSTOMER_NOT_FOUND', 'Customer was not found.', 404);
      if (Number(current.version) !== input.version) throw new DomainError('CUSTOMER_VERSION_CONFLICT', 'Customer details changed. Reload and try again.', 409);
      const { name, nameKey } = input.name === undefined
        ? { name: String(current.name), nameKey: String((this.db.prepare('SELECT name_key FROM customers WHERE tenant_id = ? AND id = ?').get(context.tenantId, customerId) as Row).name_key) }
        : normalizedName(input.name);
      const email = input.email === undefined ? current.email as string | null : normalizedEmail(input.email);
      const phone = input.phone === undefined ? current.phone as string | null : optionalText(input.phone, 48, 'Phone');
      const addressLine1 = input.addressLine1 === undefined ? current.address_line1 as string | null : optionalText(input.addressLine1, 180, 'Address line');
      const addressLine2 = input.addressLine2 === undefined ? current.address_line2 as string | null : optionalText(input.addressLine2, 180, 'Address line');
      const postalCode = input.postalCode === undefined ? current.postal_code as string | null : optionalText(input.postalCode, 24, 'Postal code');
      const city = input.city === undefined ? current.city as string | null : optionalText(input.city, 100, 'City');
      const region = input.region === undefined ? current.region as string | null : optionalText(input.region, 100, 'Region');
      const country = input.country === undefined ? current.country as string | null : optionalText(input.country, 80, 'Country');
      const active = input.active === undefined ? Number(current.active) : Number(input.active);
      const updatedAt = isoNow();
      try {
        const changed = this.db.prepare(`UPDATE customers SET name = ?, name_key = ?, email = ?, phone = ?, address_line1 = ?,
            address_line2 = ?, postal_code = ?, city = ?, region = ?, country = ?, active = ?, version = version + 1, updated_at = ?
          WHERE tenant_id = ? AND id = ? AND version = ?`)
          .run(name, nameKey, email, phone, addressLine1, addressLine2, postalCode, city, region, country, active, updatedAt,
            context.tenantId, customerId, input.version);
        if (Number(changed.changes) !== 1) throw new DomainError('CUSTOMER_VERSION_CONFLICT', 'Customer details changed. Reload and try again.', 409);
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE constraint failed: customers.tenant_id, customers.name_key')) {
          throw new DomainError('CUSTOMER_ALREADY_EXISTS', 'A customer with that name already exists.', 409);
        }
        throw error;
      }
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'customers.update',
        resourceType: 'customer', resourceId: customerId,
        details: { changedFields: Object.keys(input).filter((key) => key !== 'version') }, occurredAt: updatedAt,
      });
      const row = this.db.prepare(`${customerSelect} WHERE tenant_id = ? AND id = ?`).get(context.tenantId, customerId) as Row;
      return customerFromRow(row);
    });
  }
}
