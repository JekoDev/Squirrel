import {changeNote,noteTable,type NoteUpdate} from './context-note.ts';
import {checkProductName,importNameCheck,readNamePolicy} from './product-names.ts';
import {productNameKey,type ProductNamePolicy} from '../../../packages/domain/src/product-name.ts';
import { changeHandling } from './handling.ts';
import type { MarkerUpdate } from '../../../packages/domain/src/handling.ts';
import { configuredTaxProfile, readTaxProfile, type TaxProfile } from './tax-profile.ts';
import { createHash, randomUUID } from 'node:crypto';
import { DomainError, currencyMinorUnits, formatQuantity, parseMoneyMinor, parseQuantity } from '@squirrel/domain';
import { prepareConnectorCommit, PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import type {
  CatalogContext, StagingImport,
  CatalogLocation,
  CatalogProduct,
  CatalogProductSearchResult,
  CatalogRepository,
  CatalogSnapshot,
  CreateLocationInput,
  CreateProductInput,
  CreateWarehouseInput,
  IdempotentCatalogImport,
  LocationListItem,
  ProductIdentity,
  ProductImportCandidate,
  ProductListItem,
  ProductRotationPolicy,
  ProductTrackingMode,
  UpdateLocationInput,
  UpdateProductInput,
  Warehouse,
} from './catalog-repository.ts';
import { normalizeProductTags, parseStockTarget } from './catalog-repository.ts';

type Row = Record<string, unknown>;
type QueryResult<RowType> = { rows: RowType[]; rowCount?: number | null };

const productColumns = `id, sku, name, category, uom, barcode, internal_barcode, tags, unit_volume_cm3,
  sale_price_minor, tax_rate_bps, tax_profile, tracking_mode, rotation_policy, reorder_point_milli, safety_stock_milli, max_stock_milli, active, version`;
const stockLocationKinds = new Set(['receiving', 'storage', 'pick-face', 'shipping', 'quarantine']);
const productParentKinds = new Set(['storage', 'pick-face', 'quarantine', 'zone', 'aisle', 'rack']);
const maxVolumeCm3 = 9_000_000_000_000;

function rowsFromResult<T extends Row>(result: unknown): T[] {
  if (!result || typeof result !== 'object' || !Array.isArray((result as QueryResult<T>).rows)) {
    throw new TypeError('The PostgreSQL client returned an invalid query result.');
  }
  return (result as QueryResult<T>).rows;
}

function rowCount(result: unknown): number {
  if (!result || typeof result !== 'object') throw new TypeError('The PostgreSQL client returned an invalid query result.');
  const count = (result as QueryResult<Row>).rowCount;
  return typeof count === 'number' ? count : 0;
}

function postgresError(error: unknown): { code?: string; constraint?: string } {
  if (!error || typeof error !== 'object') return {};
  const value = error as { code?: unknown; constraint?: unknown };
  return {
    ...(typeof value.code === 'string' ? { code: value.code } : {}),
    ...(typeof value.constraint === 'string' ? { constraint: value.constraint } : {}),
  };
}

function pgString(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`The PostgreSQL row has no valid ${key}.`);
  return value;
}

function pgNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new TypeError('The PostgreSQL row contains an unsafe integer.');
  return parsed;
}

function pgBool(value: unknown): boolean {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  throw new TypeError('The PostgreSQL row contains an invalid boolean.');
}

function productTagsFromPgRow(row: Row): string[] {
  if (!Array.isArray(row.tags)) throw new TypeError('The PostgreSQL row contains invalid product tags.');
  let normalized: string[];
  try { normalized = normalizeProductTags(row.tags); }
  catch { throw new TypeError('The PostgreSQL row contains invalid product tags.'); }
  if (JSON.stringify(row.tags) !== JSON.stringify(normalized)) throw new TypeError('The PostgreSQL row contains non-canonical product tags.');
  return normalized;
}

function productFromPgRow(row: Row): CatalogProduct {
  const trackingMode = row.tracking_mode;
  if (trackingMode !== 'none' && trackingMode !== 'lot' && trackingMode !== 'serial') {
    throw new TypeError('The PostgreSQL row contains an unsupported tracking mode.');
  }
  const reorderPoint = Number(row.reorder_point_milli);
  if (!Number.isSafeInteger(reorderPoint) || reorderPoint < 0) throw new TypeError('The PostgreSQL row contains an invalid reorder point.');
  const safetyStock = Number(row.safety_stock_milli);
  if (!Number.isSafeInteger(safetyStock) || safetyStock < 0) throw new TypeError('The PostgreSQL row contains an invalid safety stock.');
  const maxStock = row.max_stock_milli === null ? null : Number(row.max_stock_milli);
  if (maxStock !== null && (!Number.isSafeInteger(maxStock) || maxStock < reorderPoint + safetyStock)) throw new TypeError('The PostgreSQL row contains an invalid maximum stock.');
  const rotationPolicy = row.rotation_policy;
  if (rotationPolicy !== 'fefo' && rotationPolicy !== 'fifo' && rotationPolicy !== 'lifo') throw new TypeError('The PostgreSQL row contains an unsupported rotation policy.');
  return {
    id: pgString(row, 'id'), sku: pgString(row, 'sku'), name: pgString(row, 'name'),
    category: pgString(row, 'category'), uom: pgString(row, 'uom'),
    barcode: row.barcode === null ? null : pgString(row, 'barcode'),
    internalBarcode: row.internal_barcode === null ? null : pgString(row, 'internal_barcode'),
    unitVolumeCm3: pgNumberOrNull(row.unit_volume_cm3),
    tags: productTagsFromPgRow(row),
    salePriceMinor: pgNumberOrNull(row.sale_price_minor), taxProfile: readTaxProfile(row.tax_profile), taxRateBps: pgNumberOrNull(row.tax_rate_bps),
    trackingMode, rotationPolicy, reorderPoint: formatQuantity(reorderPoint), safetyStock: formatQuantity(safetyStock),
    maxStock: maxStock === null ? null : formatQuantity(maxStock), active: pgBool(row.active),
    version: Number(row.version),
  };
}

function productListItemFromPgRow(row: Row): ProductListItem {
  const trackingMode = row.tracking_mode;
  if (trackingMode !== 'none' && trackingMode !== 'lot' && trackingMode !== 'serial') throw new TypeError('The PostgreSQL row contains an unsupported tracking mode.');
  const rotationPolicy = row.rotation_policy;
  if (rotationPolicy !== 'fefo' && rotationPolicy !== 'fifo' && rotationPolicy !== 'lifo') throw new TypeError('The PostgreSQL row contains an unsupported rotation policy.');
  return {
    id: pgString(row, 'id'), sku: pgString(row, 'sku'), name: pgString(row, 'name'),
    category: pgString(row, 'category'), uom: pgString(row, 'uom'),
    barcode: row.barcode === null ? null : pgString(row, 'barcode'),
    internalBarcode: row.internal_barcode === null ? null : pgString(row, 'internal_barcode'),
    tags: productTagsFromPgRow(row),
    unit_volume_cm3: pgNumberOrNull(row.unit_volume_cm3),
    sale_price_minor: pgNumberOrNull(row.sale_price_minor), tax_rate_bps: pgNumberOrNull(row.tax_rate_bps),
    tracking_mode: trackingMode, rotation_policy: rotationPolicy, reorder_point_milli: Number(row.reorder_point_milli), safety_stock_milli: Number(row.safety_stock_milli),
    max_stock_milli: row.max_stock_milli === null ? null : Number(row.max_stock_milli),
  };
}

function locationFromPgRow(row: Row): CatalogLocation {
  return {
    id: pgString(row, 'id'), code: pgString(row, 'code'), name: pgString(row, 'name'),
    kind: pgString(row, 'kind'), warehouseId: pgString(row, 'warehouse_id'), warehouseCode: pgString(row, 'warehouse_code'),
    parentId: row.parent_id === null ? null : pgString(row, 'parent_id'),
    capacityCm3: pgNumberOrNull(row.capacity_cm3), path: pgString(row, 'path'), depth: Number(row.depth),
    hasChildren: Number(row.child_count) > 0, active: pgBool(row.active), version: Number(row.version),
  };
}

function normalizedBarcode(value: string | null | undefined): string | null {
  const barcode = value?.trim() ?? '';
  if (barcode.length > 80) throw new DomainError('INVALID_BARCODE', 'Barcode must be at most 80 characters.', 400);
  return barcode || null;
}

function normalizedInternalBarcode(value: string | null | undefined): string | null {
  const barcode = value?.trim() ?? '';
  if (!barcode) return null;
  if (!/^SQ-[0-9A-F]{16}$/.test(barcode)) {
    throw new DomainError('INVALID_INTERNAL_BARCODE', 'Internal barcodes must use the generated SQ- plus 16 uppercase hexadecimal format.', 400);
  }
  return barcode;
}

function validatedTaxRate(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000) {
    throw new DomainError('INVALID_TAX_RATE', 'Tax rate must be a whole number of basis points from 0 to 10000.', 400);
  }
  return value;
}

function validatedCm3(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maxVolumeCm3) {
    throw new DomainError('INVALID_CAPACITY', `${label} must be a positive whole number of cubic centimetres.`, 400);
  }
  return value;
}

function duplicateError(constraint: string | undefined): DomainError | undefined {
  switch (constraint) {
    case 'products_tenant_id_sku_key': return new DomainError('SKU_TAKEN', 'That SKU is already in use.', 409);
    case 'products_tenant_barcode_uq': return new DomainError('BARCODE_TAKEN', 'That barcode is already assigned to another product.', 409);
    case 'products_tenant_internal_barcode_uq': return new DomainError('INTERNAL_BARCODE_TAKEN', 'That Squirrel internal barcode is already assigned to another product.', 409);
    case 'warehouses_tenant_id_code_key': return new DomainError('WAREHOUSE_CODE_TAKEN', 'That warehouse code is already in use.', 409);
    case 'locations_tenant_id_code_key': return new DomainError('LOCATION_CODE_TAKEN', 'That location code is already in use.', 409);
    default: return undefined;
  }
}

const locationsCte = `WITH RECURSIVE location_paths(id, tenant_id, path, depth, ancestry) AS (
    SELECT id, tenant_id, code::text, 0, ARRAY[id]::text[]
    FROM public.locations WHERE tenant_id = $1 AND parent_id IS NULL
    UNION ALL
    SELECT child.id, child.tenant_id, location_paths.path || ' / ' || child.code,
      location_paths.depth + 1, array_append(location_paths.ancestry, child.id)
    FROM public.locations child JOIN location_paths
      ON child.tenant_id = location_paths.tenant_id AND child.parent_id = location_paths.id
    WHERE NOT child.id = ANY(location_paths.ancestry)
  )
  SELECT location.id, location.tenant_id, location.warehouse_id, location.code, location.name, location.kind,
    location.parent_id, location.active, location.version, location.capacity_cm3,
    location_paths.path, location_paths.depth, warehouse.code AS warehouse_code,
    (SELECT count(*)::integer FROM public.locations child
      WHERE child.tenant_id = location.tenant_id AND child.parent_id = location.id) AS child_count
  FROM public.locations location
  JOIN public.warehouses warehouse ON warehouse.tenant_id = location.tenant_id AND warehouse.id = location.warehouse_id
  JOIN location_paths ON location_paths.tenant_id = location.tenant_id AND location_paths.id = location.id
  WHERE location.tenant_id = $1 AND ($2::boolean = false OR location.active = true)
  ORDER BY location_paths.path COLLATE "C"`;

/** PostgreSQL adapter for catalog, location and warehouse operations. */
export class PostgresCatalogRepository implements CatalogRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  async listProducts(tenantId: string): Promise<ProductListItem[]> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => rowsFromResult(await client.query(`SELECT id, sku, name, category,
        uom, barcode, internal_barcode, tags, unit_volume_cm3, sale_price_minor, tax_rate_bps, tracking_mode, rotation_policy, reorder_point_milli, safety_stock_milli, max_stock_milli
      FROM public.products WHERE tenant_id = $1 AND active = true ORDER BY name COLLATE "C"`, [tenantId])).map(productListItemFromPgRow));
  }

  async listWarehouses(tenantId: string): Promise<Warehouse[]> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => rowsFromResult(await client.query(`SELECT id, code, name, timezone
      FROM public.warehouses WHERE tenant_id = $1 ORDER BY code COLLATE "C"`, [tenantId])).map((row) => ({
      id: pgString(row, 'id'), code: pgString(row, 'code'), name: pgString(row, 'name'), timezone: pgString(row, 'timezone'),
    })));
  }

  async listLocations(tenantId: string): Promise<LocationListItem[]> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => rowsFromResult(await client.query(locationsCte, [tenantId, true]))
      .filter((row) => Number(row.child_count) === 0 && stockLocationKinds.has(String(row.kind)))
      .map((row) => ({
        id: pgString(row, 'id'), code: pgString(row, 'code'), name: pgString(row, 'name'), kind: pgString(row, 'kind'),
        warehouseId: pgString(row, 'warehouse_id'), warehouseCode: pgString(row, 'warehouse_code'),
        parentId: row.parent_id === null ? null : pgString(row, 'parent_id'), path: pgString(row, 'path'),
        depth: Number(row.depth), capacityCm3: pgNumberOrNull(row.capacity_cm3),
      })));
  }

  async getLocationWarehouseId(tenantId: string, locationId: string): Promise<string | null> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const rows = rowsFromResult(await client.query(`SELECT warehouse_id FROM public.locations
        WHERE tenant_id = $1 AND id = $2`, [tenantId, locationId]));
      return rows[0] ? pgString(rows[0], 'warehouse_id') : null;
    });
  }

  async getCatalog(tenantId: string): Promise<CatalogSnapshot> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const warehouses = await client.query('SELECT id, code, name, timezone FROM public.warehouses WHERE tenant_id = $1 ORDER BY code COLLATE "C"', [tenantId]);
      const products = await client.query(`SELECT ${productColumns} FROM public.products WHERE tenant_id = $1 ORDER BY sku COLLATE "C"`, [tenantId]);
      const locations = await client.query(locationsCte, [tenantId, false]);
      return {
        warehouses: rowsFromResult(warehouses).map((row) => ({ id: pgString(row, 'id'), code: pgString(row, 'code'), name: pgString(row, 'name'), timezone: pgString(row, 'timezone') })),
        products: rowsFromResult(products).map(productFromPgRow),
        locations: rowsFromResult(locations).map(locationFromPgRow),
      };
    });
  }

  async getProductBySku(tenantId: string, sku: string): Promise<CatalogProduct | null> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const rows = rowsFromResult(await client.query(`SELECT ${productColumns} FROM public.products
        WHERE tenant_id = $1 AND sku = $2 AND active = true`, [tenantId, sku]));
      return rows[0] ? productFromPgRow(rows[0]) : null;
    });
  }

  async searchProducts(tenantId: string, query: string, limit = 5): Promise<CatalogProductSearchResult[]> {
    const needle = query.trim().toLocaleLowerCase('en');
    if (!needle || needle.length > 100 || !Number.isInteger(limit) || limit < 1 || limit > 20) return [];
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => rowsFromResult(await client.query(`SELECT sku, name, category, uom
      FROM public.products WHERE tenant_id = $1 AND active = true AND (
        strpos(lower(sku), $2) > 0 OR strpos(lower(name), $2) > 0 OR strpos(lower(category), $2) > 0
        OR strpos(lower(COALESCE(barcode, '')), $2) > 0 OR strpos(lower(COALESCE(internal_barcode, '')), $2) > 0
      ) ORDER BY lower(name), sku COLLATE "C" LIMIT $3`, [tenantId, needle, limit])).map((row) => ({
      sku: pgString(row, 'sku'), name: pgString(row, 'name'), category: pgString(row, 'category'), uom: pgString(row, 'uom'),
    })));
  }

  async productSkuExists(tenantId: string, sku: string): Promise<boolean> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) =>
      rowsFromResult(await client.query('SELECT 1 FROM public.products WHERE tenant_id = $1 AND sku = $2', [tenantId, sku])).length > 0);
  }

  async internalBarcodeExists(tenantId: string, barcode: string): Promise<boolean> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) =>
      rowsFromResult(await client.query('SELECT 1 FROM public.products WHERE tenant_id = $1 AND internal_barcode = $2', [tenantId, barcode])).length > 0);
  }

  async listProductIdentities(tenantId: string): Promise<ProductIdentity[]> {
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => rowsFromResult(await client.query(`SELECT sku, name, barcode FROM public.products
      WHERE tenant_id = $1 ORDER BY sku COLLATE "C"`, [tenantId])).map((row) => ({
      sku: pgString(row, 'sku'), name:pgString(row,'name'), barcode: row.barcode === null ? null : pgString(row, 'barcode'),
    })));
  }

  private async policy(client:PostgresQueryClient,tenant:string,lock=false){
    // Serialize policy edits and title writes even before the first settings row exists.
    if(lock)await client.query('SELECT pg_advisory_xact_lock($1::bigint)',[
      createHash('sha256').update('squirrel:product-name:'+tenant).digest().readBigInt64BE(0).toString()]);
    return readNamePolicy(rowsFromResult(await client.query(
      'SELECT allow_duplicates,revision FROM public.product_name_settings WHERE tenant_id=$1',[tenant]))[0]);
  }

  async namePolicy(tenant:string){
    return withPostgresTenantTransaction(this.pool,tenant,client=>this.policy(client,tenant));
  }

  async setNamePolicy(context:CatalogContext,input:ProductNamePolicy){
    return this.tx(context,async client=>{
      const current=await this.policy(client,context.tenantId,true);
      if(current.revision!==input.revision)throw new DomainError('NAME_POLICY_CHANGED','Reload the catalog settings.',409);
      if(current.allowDuplicates===input.allowDuplicates)return current;
      const revision=randomUUID();
      await client.query(`INSERT INTO public.product_name_settings(tenant_id,allow_duplicates,revision) VALUES($1,$2,$3)
        ON CONFLICT(tenant_id) DO UPDATE SET allow_duplicates=excluded.allow_duplicates,revision=excluded.revision`,
        [context.tenantId,input.allowDuplicates,revision]);
      await this.audit(client,context,'catalog.product.name_policy','tenant',context.tenantId,
        {before:current.allowDuplicates,allowDuplicates:input.allowDuplicates});
      return {...input,revision};
    });
  }

  private async checkName(client:PostgresQueryClient,tenant:string,name:string){
    if(!(await this.policy(client,tenant,true)).allowDuplicates)
      checkProductName(name,rowsFromResult(await client.query('SELECT name FROM public.products WHERE tenant_id=$1',[tenant])));
  }

  async createProduct(context: CatalogContext, input: CreateProductInput): Promise<CatalogProduct> {
    try {
      return await this.tx(context, async (client) => {
        const sku = input.sku.trim().toUpperCase();
        const name = input.name.trim();
        await this.checkName(client,context.tenantId,name);
        const category = input.category.trim();
        const uom = input.uom.trim();
        const barcode = normalizedBarcode(input.barcode);
        const internalBarcode = normalizedInternalBarcode(input.internalBarcode);
        const tags = normalizeProductTags(input.tags ?? []);
        const trackingMode = input.trackingMode ?? 'lot';
        if (!['none', 'lot', 'serial'].includes(trackingMode)) throw new DomainError('INVALID_TRACKING_MODE', 'Choose none, lot or serial tracking for this product.', 400);
        const rotationPolicy = input.rotationPolicy ?? 'fefo';
        if (!['fefo', 'fifo', 'lifo'].includes(rotationPolicy)) throw new DomainError('INVALID_ROTATION_POLICY', 'Choose FEFO, FIFO or LIFO lot rotation.', 400);
        const unitVolumeCm3 = input.unitVolumeCm3 === undefined ? null : validatedCm3(input.unitVolumeCm3, 'Product unit volume');
        const tenantRows = rowsFromResult(await client.query('SELECT base_currency FROM public.tenants WHERE id = $1', [context.tenantId]));
        const currencyCode = String(tenantRows[0]?.base_currency ?? 'EUR');
        currencyMinorUnits(currencyCode);
        const salePriceMinor = input.salePrice === undefined ? null : parseMoneyMinor(input.salePrice, currencyCode);
        const taxRateBps = validatedTaxRate(input.taxRateBps);
        const taxProfile = configuredTaxProfile(input.taxProfile, taxRateBps);
        if ((salePriceMinor === null) !== (taxRateBps === null)) throw new DomainError('INCOMPLETE_PRODUCT_PRICING', 'Configure both a sale price and tax rate, or leave both empty.', 400);
        if (!name || !category || !uom) throw new DomainError('INVALID_PRODUCT', 'Name, category and unit are required.', 400);
        const priorSku = rowsFromResult(await client.query('SELECT id FROM public.products WHERE tenant_id = $1 AND sku = $2', [context.tenantId, sku]));
        if (priorSku.length) throw new DomainError('SKU_TAKEN', 'That SKU is already in use.', 409);
        await this.assertBarcodeAvailable(client, context.tenantId, barcode);
        await this.assertInternalBarcodeAvailable(client, context.tenantId, internalBarcode);
        const { reorderPointMilli: reorderPoint, safetyStockMilli: safetyStock, maxStockMilli: maxStock } = parseStockTarget(input.reorderPoint, input.safetyStock ?? '0', input.maxStock);
        const id = randomUUID();
        await client.query(`INSERT INTO public.products
          (id, tenant_id, sku, name, category, uom, barcode, internal_barcode, tags, unit_volume_cm3, sale_price_minor,
           tax_rate_bps, reorder_point_milli, safety_stock_milli, max_stock_milli, tracking_mode, rotation_policy, active, version, tax_profile)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, true, 1, $18)`,
        [id, context.tenantId, sku, name, category, uom, barcode, internalBarcode, tags, unitVolumeCm3, salePriceMinor, taxRateBps, reorderPoint, safetyStock, maxStock, trackingMode, rotationPolicy, taxProfile]);
        await this.audit(client, context, 'catalog.product.create', 'product', id, {
          ...(context.agentApproval && {agentApproval:context.agentApproval}),
          sku, category, uom, barcode, internalBarcode, tags, unitVolumeCm3, salePriceMinor, taxRateBps, taxProfile: readTaxProfile(taxProfile), trackingMode,
          reorderPoint: formatQuantity(reorderPoint), safetyStock: formatQuantity(safetyStock), maxStock: maxStock === null ? null : formatQuantity(maxStock), rotationPolicy,
        });
        return this.readProduct(client, context.tenantId, id);
      });
    } catch (error) {
      const mapped = postgresError(error);
      if (mapped.code === '23505') throw duplicateError(mapped.constraint) ?? error;
      throw error;
    }
  }

  async importProducts(context: CatalogContext, idempotencyKey: string, candidates: ProductImportCandidate[], staging?: StagingImport): Promise<IdempotentCatalogImport> {
    if (typeof staging === 'function') {
      throw new DomainError('POSTGRES_IMPORT_CALLBACK_UNSUPPORTED',
        'Connector staging must use the same PostgreSQL transaction as the catalog import.', 503);
    }
    if (candidates.length === 0 || candidates.length > 500) throw new DomainError('INVALID_PRODUCT_IMPORT', 'Import between 1 and 500 products per batch.');
    const requestBody = JSON.stringify(candidates.map(({ rowNumber, input }) => ({ rowNumber, input })));
    const requestHash = createHash('sha256').update(requestBody).digest('hex');
    try {
      return await this.tx(context, async (client) => {
        await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [this.importLockKey(context.tenantId, idempotencyKey)]);
        const prior = rowsFromResult(await client.query(`SELECT action, request_hash, response_json FROM public.catalog_import_idempotency
          WHERE tenant_id = $1 AND idempotency_key = $2`, [context.tenantId, idempotencyKey]))[0];
        if (prior) {
          if (prior.action !== 'catalog.products.import' || prior.request_hash !== requestHash) {
            throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'That request key was already used for a different action.', 409);
          }
          if (typeof prior.response_json !== 'string') throw new DomainError('IDEMPOTENCY_RESULT_MISSING', 'The original import result is unavailable. Contact an administrator.', 500);
          const imported = { result: JSON.parse(prior.response_json) as CatalogProduct[], replayed: true };
          if (staging) await finishStaging(client,context,staging,imported);
          return imported;
        }

        const policy=await this.policy(client,context.tenantId,true);
        const products=rowsFromResult(await client.query('SELECT sku,name FROM public.products WHERE tenant_id = $1', [context.tenantId]));
        const checkName=policy.allowDuplicates?null:importNameCheck(products);
        const existingSkus = new Set(products.map((row) => String(row.sku).toUpperCase()));
        const existingBarcodes = new Set(rowsFromResult(await client.query('SELECT barcode FROM public.products WHERE tenant_id = $1 AND barcode IS NOT NULL', [context.tenantId]))
          .map((row) => String(row.barcode)));
        const seenSkus = new Map<string, number>();
        const seenBarcodes = new Map<string, number>();
        const conflicts: string[] = [];
        for (const { rowNumber, input } of candidates) {
          const issue=checkName?.(input.name,rowNumber);
          if(issue)conflicts.push('row '+rowNumber+': '+issue);
          const sku = input.sku.trim().toUpperCase();
          const barcode = input.barcode?.trim() || null;
          if (existingSkus.has(sku)) conflicts.push(`row ${rowNumber}: SKU ${sku} already exists.`);
          const priorSkuRow = seenSkus.get(sku);
          if (priorSkuRow !== undefined) conflicts.push(`row ${rowNumber}: SKU duplicates row ${priorSkuRow}.`);
          else seenSkus.set(sku, rowNumber);
          if (barcode) {
            if (existingBarcodes.has(barcode)) conflicts.push(`row ${rowNumber}: barcode already belongs to a product.`);
            const priorBarcodeRow = seenBarcodes.get(barcode);
            if (priorBarcodeRow !== undefined) conflicts.push(`row ${rowNumber}: barcode duplicates row ${priorBarcodeRow}.`);
            else seenBarcodes.set(barcode, rowNumber);
          }
        }
        if (conflicts.length) throw new DomainError('PRODUCT_IMPORT_CONFLICT', conflicts.slice(0, 10).join(' '), 409);

        await client.query(`INSERT INTO public.catalog_import_idempotency
          (tenant_id, idempotency_key, action, request_hash, response_json, created_at)
          VALUES ($1, $2, 'catalog.products.import', $3, NULL, $4::timestamptz)`,
        [context.tenantId, idempotencyKey, requestHash, this.now()]);
        const result: CatalogProduct[] = [];
        for (const { rowNumber, input } of candidates) {
          const sku = input.sku.trim().toUpperCase();
          const name = input.name.trim();
          const category = input.category.trim();
          const uom = input.uom.trim();
          const barcode = normalizedBarcode(input.barcode);
          const unitVolumeCm3 = input.unitVolumeCm3 === undefined ? null : validatedCm3(input.unitVolumeCm3, 'Product unit volume');
          if (!name || !category || !uom) throw new DomainError('INVALID_PRODUCT', `row ${rowNumber}: name, category and unit are required.`);
          const { reorderPointMilli: reorderPoint, safetyStockMilli: safetyStock, maxStockMilli: maxStock } = parseStockTarget(input.reorderPoint, input.safetyStock ?? '0', input.maxStock);
        const rotationPolicy = input.rotationPolicy ?? 'fefo';
        if (!['fefo', 'fifo', 'lifo'].includes(rotationPolicy)) throw new DomainError('INVALID_ROTATION_POLICY', 'Choose FEFO, FIFO or LIFO lot rotation.', 400);
          const id = randomUUID();
          const tags = normalizeProductTags(input.tags ?? []);
          await client.query(`INSERT INTO public.products
            (id, tenant_id, sku, name, category, uom, barcode, tags, unit_volume_cm3, reorder_point_milli, safety_stock_milli, max_stock_milli, rotation_policy, active, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, 1)`,
          [id, context.tenantId, sku, name, category, uom, barcode, tags, unitVolumeCm3, reorderPoint, safetyStock, maxStock, rotationPolicy]);
          await this.audit(client, context, 'catalog.product.import', 'product', id,
            { sku, category, uom, barcode, tags, unitVolumeCm3, reorderPoint: formatQuantity(reorderPoint), safetyStock: formatQuantity(safetyStock), maxStock: maxStock === null ? null : formatQuantity(maxStock), rotationPolicy, rowNumber, idempotencyKey });
          result.push(await this.readProduct(client, context.tenantId, id));
        }
        const imported = { result, replayed: false };
        await client.query(`UPDATE public.catalog_import_idempotency SET response_json = $1
          WHERE tenant_id = $2 AND idempotency_key = $3`, [JSON.stringify(result), context.tenantId, idempotencyKey]);
        if (staging) await finishStaging(client,context,staging,imported);
        return imported;
      });
    } catch (error) {
      const mapped = postgresError(error);
      if (mapped.code === '23505' && ['products_tenant_id_sku_key', 'products_tenant_barcode_uq'].includes(mapped.constraint ?? '')) {
        throw new DomainError('PRODUCT_IMPORT_CONFLICT', 'One or more SKUs or barcodes were assigned by another import.', 409);
      }
      throw error;
    }
  }

  async setNote(context:CatalogContext,input:NoteUpdate,author:string){
    return this.tx(context,async client=>{
      const table=noteTable(input.target);
      const current=rowsFromResult(await client.query(`SELECT context_note FROM public.${table} WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[context.tenantId,input.id]))[0];
      const result=changeNote(current,input,author);
      if(result.changed){
        await client.query(`UPDATE public.${table} SET context_note=$3 WHERE tenant_id=$1 AND id=$2`,[context.tenantId,input.id,JSON.stringify(result.note)]);
        await this.audit(client,context,'catalog.note.update',input.target,input.id,result.details);
      }
      return result.note;
    });
  }

  async setHandling(context: CatalogContext, productId: string, input: MarkerUpdate) {
    return this.tx(context, async client=>{
      const target=input.lotId===undefined?'products':'lots';
      const id=input.lotId ?? productId;
      const predicate='tenant_id=$1 AND id=$2'+(target==='lots'?' AND product_id=$3':'');
      const args=target==='lots'?[context.tenantId,id,productId]:[context.tenantId,id];
      const current=rowsFromResult(await client.query(`SELECT handling_flags,handling_version FROM public.${target}
        WHERE ${predicate} FOR UPDATE`,args))[0];
      const {before,after,flags,changed}=changeHandling(current,input);
      if (changed) {
        await client.query(`UPDATE public.${target} SET handling_flags=$${args.length+1},handling_version=handling_version+1
          WHERE ${predicate}`,[...args,flags]);
        await this.audit(client,context,'catalog.handling.update',target==='lots'?'lot':'product',id,
          {productId,before,after,...(context.agentApproval&&{agentApproval:context.agentApproval})});
      }
      return after;
    });
  }

  async purgeProduct(context:CatalogContext, productId:string, version:number, confirmSku:string) {
    await this.tx(context, async client=>{
      const row=rowsFromResult(await client.query('SELECT id FROM public.products WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
        [context.tenantId,productId]))[0];
      if(!row) throw new DomainError('PRODUCT_NOT_FOUND','Product was not found.',404);
      try {
        const result=rowsFromResult(await client.query('SELECT public.purge_archived_product($1,$2,$3,$4) AS deleted',
          [context.actorId,productId,version,confirmSku]))[0];
        if(!result || !pgBool(result.deleted)) throw new DomainError('PRODUCT_PURGE_CONFLICT','Verify the archived SKU and current version.',409);
      } catch(error) {
        if(postgresError(error).code==='23503')
          throw new DomainError('PRODUCT_IN_USE','Linked records must be retained. Keep this product archived.',409);
        throw error;
      }
      await this.audit(client,context,'catalog.product.purge','product',productId,{sku:confirmSku,version});
    });
  }

  async updateProduct(context: CatalogContext, productId: string, input: UpdateProductInput): Promise<CatalogProduct> {
    try {
      return await this.tx(context, async (client) => {
        const current = rowsFromResult(await client.query(`SELECT ${productColumns} FROM public.products
          WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [context.tenantId, productId]))[0];
        if (!current) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
        if (Number(current.version) !== input.version) throw new DomainError('CATALOG_VERSION_CONFLICT', 'This product changed. Reload it before saving.', 409);
        const name = input.name === undefined ? String(current.name) : input.name.trim();
        if(productNameKey(name)!==productNameKey(String(current.name)))await this.checkName(client,context.tenantId,name);
        const category = input.category === undefined ? String(current.category) : input.category.trim();
        const barcode = input.barcode === undefined ? (current.barcode === null ? null : String(current.barcode)) : normalizedBarcode(input.barcode);
        const currentInternalBarcode = current.internal_barcode === null ? null : String(current.internal_barcode);
        const internalBarcode = input.internalBarcode === undefined ? currentInternalBarcode : normalizedInternalBarcode(input.internalBarcode);
        const currentTags = productTagsFromPgRow(current);
        const tags = input.tags === undefined ? currentTags : normalizeProductTags(input.tags);
        if (currentInternalBarcode !== null && internalBarcode !== currentInternalBarcode) throw new DomainError('INTERNAL_BARCODE_IMMUTABLE', 'An assigned Squirrel internal barcode cannot be changed or removed.', 409);
        const currentVolume = pgNumberOrNull(current.unit_volume_cm3);
        const unitVolumeCm3 = input.unitVolumeCm3 === undefined ? currentVolume
          : input.unitVolumeCm3 === null ? null : validatedCm3(input.unitVolumeCm3, 'Product unit volume');
        const tenantRows = rowsFromResult(await client.query('SELECT base_currency FROM public.tenants WHERE id = $1', [context.tenantId]));
        const currencyCode = String(tenantRows[0]?.base_currency ?? 'EUR');
        currencyMinorUnits(currencyCode);
        const currentSalePrice = pgNumberOrNull(current.sale_price_minor);
        const salePriceMinor = input.salePrice === undefined ? currentSalePrice
          : input.salePrice === null ? null : parseMoneyMinor(input.salePrice, currencyCode);
        const currentTaxRate = pgNumberOrNull(current.tax_rate_bps);
        const taxRateBps = input.taxRateBps === undefined ? currentTaxRate : validatedTaxRate(input.taxRateBps);
        const taxProfile = configuredTaxProfile(input.taxProfile, taxRateBps, { raw: current.tax_profile, rate: currentTaxRate });
        if ((salePriceMinor === null) !== (taxRateBps === null)) throw new DomainError('INCOMPLETE_PRODUCT_PRICING', 'Configure both a sale price and tax rate, or clear both.', 400);
        if (!name || !category) throw new DomainError('INVALID_PRODUCT', 'Name and category are required.', 400);
        await this.assertBarcodeAvailable(client, context.tenantId, barcode, productId);
        await this.assertInternalBarcodeAvailable(client, context.tenantId, internalBarcode, productId);
        if (unitVolumeCm3 !== currentVolume) await this.assertProductVolumeChangeFits(client, context.tenantId, productId, unitVolumeCm3);
        const { reorderPointMilli: reorderPoint, safetyStockMilli: safetyStock, maxStockMilli: maxStock } = parseStockTarget(
          input.reorderPoint ?? formatQuantity(Number(current.reorder_point_milli)),
          input.safetyStock ?? formatQuantity(Number(current.safety_stock_milli)),
          input.maxStock === undefined ? current.max_stock_milli === null ? null : formatQuantity(Number(current.max_stock_milli)) : input.maxStock,
        );
        const rotationPolicy = input.rotationPolicy ?? String(current.rotation_policy) as ProductRotationPolicy;
        if (!['fefo', 'fifo', 'lifo'].includes(rotationPolicy)) throw new DomainError('INVALID_ROTATION_POLICY', 'Choose FEFO, FIFO or LIFO lot rotation.', 400);
        const active = input.active ?? pgBool(current.active);
        if (!active && pgBool(current.active)) {
          const stock = rowsFromResult(await client.query(`SELECT coalesce(sum(on_hand_milli), 0)::text AS quantity
            FROM public.stock_balances WHERE tenant_id = $1 AND product_id = $2`, [context.tenantId, productId]))[0];
          if (BigInt(String(stock?.quantity ?? 0)) > 0n) throw new DomainError('PRODUCT_HAS_STOCK', 'Move or ship this product’s remaining stock before deactivating it.', 409);
        }
        const changed = name !== current.name || category !== current.category || reorderPoint !== Number(current.reorder_point_milli)
          || safetyStock !== Number(current.safety_stock_milli)
          || maxStock !== (current.max_stock_milli === null ? null : Number(current.max_stock_milli))
          || rotationPolicy !== current.rotation_policy
          || active !== pgBool(current.active) || barcode !== current.barcode || internalBarcode !== currentInternalBarcode
          || unitVolumeCm3 !== currentVolume || salePriceMinor !== currentSalePrice || taxRateBps !== currentTaxRate || taxProfile !== (current.tax_profile ?? null)
          || JSON.stringify(tags) !== JSON.stringify(currentTags);
        if (changed) {
          const update = await client.query(`UPDATE public.products SET name = $1, category = $2, barcode = $3,
              internal_barcode = $4, tags = $5, unit_volume_cm3 = $6, sale_price_minor = $7, tax_rate_bps = $8,
              reorder_point_milli = $9, safety_stock_milli = $10, max_stock_milli = $11, rotation_policy = $12, active = $13, tax_profile = $17, version = version + 1
            WHERE tenant_id = $14 AND id = $15 AND version = $16`,
          [name, category, barcode, internalBarcode, tags, unitVolumeCm3, salePriceMinor, taxRateBps, reorderPoint, safetyStock, maxStock, rotationPolicy,
            active, context.tenantId, productId, input.version, taxProfile]);
          if (rowCount(update) !== 1) throw new DomainError('CATALOG_VERSION_CONFLICT', 'This product changed. Reload it before saving.', 409);
          await this.audit(client, context, 'catalog.product.update', 'product', productId, {
            ...(context.agentApproval && {agentApproval:context.agentApproval}),
            sku: String(current.sku), name, category, barcode, internalBarcode, tags, unitVolumeCm3, salePriceMinor, taxRateBps, taxProfile: readTaxProfile(taxProfile),
            reorderPoint: formatQuantity(reorderPoint), safetyStock: formatQuantity(safetyStock), maxStock: maxStock === null ? null : formatQuantity(maxStock), rotationPolicy, active,
            fields: Object.keys(input).filter((key) => key !== 'version'),
          });
        }
        return this.readProduct(client, context.tenantId, productId);
      });
    } catch (error) {
      const mapped = postgresError(error);
      if (mapped.code === '23505') throw duplicateError(mapped.constraint) ?? error;
      throw error;
    }
  }

  async createWarehouse(context: CatalogContext, input: CreateWarehouseInput): Promise<Warehouse> {
    try {
      return await this.tx(context, async (client) => {
        const code = input.code.trim().toUpperCase();
        const name = input.name.trim();
        const timezone = input.timezone.trim();
        if (!name || !timezone) throw new DomainError('INVALID_WAREHOUSE', 'Warehouse name and timezone are required.', 400);
        try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date()); }
        catch { throw new DomainError('INVALID_TIMEZONE', 'Use a valid IANA timezone such as Europe/Berlin.', 400); }
        const duplicate = rowsFromResult(await client.query('SELECT id FROM public.warehouses WHERE tenant_id = $1 AND code = $2', [context.tenantId, code]));
        if (duplicate.length) throw new DomainError('WAREHOUSE_CODE_TAKEN', 'That warehouse code is already in use.', 409);
        const id = randomUUID();
        await client.query('INSERT INTO public.warehouses (id, tenant_id, code, name, timezone) VALUES ($1, $2, $3, $4, $5)', [id, context.tenantId, code, name, timezone]);
        await this.audit(client, context, 'warehouses.create', 'warehouse', id, { code, name, timezone });
        return { id, code, name, timezone };
      });
    } catch (error) {
      const mapped = postgresError(error);
      if (mapped.code === '23505') throw duplicateError(mapped.constraint) ?? error;
      throw error;
    }
  }

  async createLocation(context: CatalogContext, input: CreateLocationInput): Promise<CatalogLocation> {
    try {
      return await this.tx(context, async (client) => {
        const code = input.code.trim().toUpperCase();
        const name = input.name.trim();
        if (!name) throw new DomainError('INVALID_LOCATION', 'Location name is required.', 400);
        const duplicate = rowsFromResult(await client.query('SELECT id FROM public.locations WHERE tenant_id = $1 AND code = $2', [context.tenantId, code]));
        if (duplicate.length) throw new DomainError('LOCATION_CODE_TAKEN', 'That location code is already in use.', 409);
        const parentId = input.parentId ?? null;
        const parent = parentId ? await this.validateLocationParent(client, context.tenantId, parentId, input.warehouseId) : undefined;
        if (parentId && !parent) throw new DomainError('LOCATION_PARENT_NOT_FOUND', 'The selected parent location was not found.', 404);
        const defaultWarehouse = input.warehouseId ? undefined : rowsFromResult(await client.query(`SELECT id FROM public.warehouses
          WHERE tenant_id = $1 ORDER BY code COLLATE "C" LIMIT 1`, [context.tenantId]))[0];
        const warehouseId = parent ? String(parent.warehouse_id) : input.warehouseId ?? String(defaultWarehouse?.id ?? '');
        if (!warehouseId) throw new DomainError('WAREHOUSE_NOT_FOUND', 'Create a warehouse before adding a location.', 409);
        const warehouseExists = rowsFromResult(await client.query('SELECT 1 FROM public.warehouses WHERE tenant_id = $1 AND id = $2', [context.tenantId, warehouseId]));
        if (!warehouseExists.length) throw new DomainError('WAREHOUSE_NOT_FOUND', 'The selected warehouse was not found.', 404);
        const capacityCm3 = input.capacityCm3 === undefined ? null : validatedCm3(input.capacityCm3, 'Location capacity');
        if (capacityCm3 !== null && !stockLocationKinds.has(input.kind)) throw new DomainError('LOCATION_CAPACITY_KIND_NOT_ALLOWED', 'Only operational stock locations can have a capacity.', 409);
        const id = randomUUID();
        await client.query(`INSERT INTO public.locations (id, tenant_id, warehouse_id, code, name, kind, parent_id, active, version, capacity_cm3)
          VALUES ($1, $2, $3, $4, $5, $6, $7, true, 1, $8)`, [id, context.tenantId, warehouseId, code, name, input.kind, parentId, capacityCm3]);
        await this.audit(client, context, 'locations.create', 'location', id, { code, kind: input.kind, warehouseId, parentId, capacityCm3 });
        return this.readLocation(client, context.tenantId, id);
      });
    } catch (error) {
      const mapped = postgresError(error);
      if (mapped.code === '23505') throw duplicateError(mapped.constraint) ?? error;
      throw error;
    }
  }

  async updateLocation(context: CatalogContext, locationId: string, input: UpdateLocationInput): Promise<CatalogLocation> {
    return this.tx(context, async (client) => {
      const current = rowsFromResult(await client.query(`SELECT location.id, location.code, location.name, location.kind,
          location.warehouse_id, location.parent_id, location.active, location.version, location.capacity_cm3,
          EXISTS (SELECT 1 FROM public.locations child WHERE child.tenant_id = location.tenant_id AND child.parent_id = location.id) AS has_children
        FROM public.locations location WHERE location.tenant_id = $1 AND location.id = $2 FOR UPDATE`, [context.tenantId, locationId]))[0];
      if (!current) throw new DomainError('LOCATION_NOT_FOUND', 'Location was not found.', 404);
      if (Number(current.version) !== input.version) throw new DomainError('CATALOG_VERSION_CONFLICT', 'This location changed. Reload it before saving.', 409);
      const name = input.name === undefined ? String(current.name) : input.name.trim();
      if (!name) throw new DomainError('INVALID_LOCATION', 'Location name is required.', 400);
      const active = input.active ?? pgBool(current.active);
      const currentCapacity = pgNumberOrNull(current.capacity_cm3);
      const capacityCm3 = input.capacityCm3 === undefined ? currentCapacity
        : input.capacityCm3 === null ? null : validatedCm3(input.capacityCm3, 'Location capacity');
      if (capacityCm3 !== currentCapacity && capacityCm3 !== null) {
        if (!stockLocationKinds.has(String(current.kind))) throw new DomainError('LOCATION_CAPACITY_KIND_NOT_ALLOWED', 'Only operational stock locations can have a capacity.', 409);
        if (pgBool(current.has_children)) throw new DomainError('LOCATION_CAPACITY_REQUIRES_LEAF', 'Capacity can only be set on a leaf location.', 409);
        await this.assertLocationCapacityFitsCurrent(client, context.tenantId, locationId, capacityCm3);
      }
      const oldParentId = current.parent_id === null ? null : String(current.parent_id);
      const parentId = input.parentId === undefined ? oldParentId : input.parentId;
      if (parentId !== null && parentId !== oldParentId) {
        const parent = await this.validateLocationParent(client, context.tenantId, parentId, String(current.warehouse_id), locationId);
        if (!parent) throw new DomainError('LOCATION_PARENT_NOT_FOUND', 'The selected parent location was not found.', 404);
      }
      if (!active && pgBool(current.active)) {
        const stock = rowsFromResult(await client.query(`SELECT coalesce(sum(on_hand_milli), 0)::text AS quantity
          FROM public.stock_balances WHERE tenant_id = $1 AND location_id = $2`, [context.tenantId, locationId]))[0];
        if (BigInt(String(stock?.quantity ?? 0)) > 0n) throw new DomainError('LOCATION_HAS_STOCK', 'Move or ship this location’s remaining stock before deactivating it.', 409);
        const children = rowsFromResult(await client.query(`SELECT count(*)::integer AS count FROM public.locations
          WHERE tenant_id = $1 AND parent_id = $2 AND active = true`, [context.tenantId, locationId]))[0];
        if (Number(children?.count ?? 0) > 0) throw new DomainError('LOCATION_HAS_ACTIVE_CHILDREN', 'Deactivate or move this location’s active child locations first.', 409);
        if (current.kind === 'receiving' || current.kind === 'shipping') {
          await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [this.requiredLocationLockKey(context.tenantId, String(current.kind))]);
          const count = rowsFromResult(await client.query(`SELECT count(*)::integer AS count FROM public.locations
            WHERE tenant_id = $1 AND kind = $2 AND active = true`, [context.tenantId, String(current.kind)]))[0];
          if (Number(count?.count ?? 0) <= 1) throw new DomainError('LAST_REQUIRED_LOCATION', `Keep at least one active ${String(current.kind)} location.`, 409);
        }
      }
      const changed = name !== current.name || active !== pgBool(current.active) || parentId !== oldParentId || capacityCm3 !== currentCapacity;
      if (changed) {
        const update = await client.query(`UPDATE public.locations SET name = $1, parent_id = $2, active = $3,
            capacity_cm3 = $4, version = version + 1
          WHERE tenant_id = $5 AND id = $6 AND version = $7`, [name, parentId, active, capacityCm3, context.tenantId, locationId, input.version]);
        if (rowCount(update) !== 1) throw new DomainError('CATALOG_VERSION_CONFLICT', 'This location changed. Reload it before saving.', 409);
        await this.audit(client, context, 'locations.update', 'location', locationId, {
          code: String(current.code), kind: String(current.kind), name, active, parentId, capacityCm3,
          fields: Object.keys(input).filter((key) => key !== 'version'),
        });
      }
      return this.readLocation(client, context.tenantId, locationId);
    });
  }

  private now(): string { return new Date().toISOString(); }

  private tx<T>(context: CatalogContext, work: (client: PostgresQueryClient) => Promise<T>): Promise<T> {
    return withPostgresTenantTransaction(this.pool, context.tenantId, work);
  }

  private async audit(client: PostgresQueryClient, context: CatalogContext, action: string, resourceType: string,
    resourceId: string, details: Record<string, unknown>): Promise<void> {
    await new PostgresAuditEventWriter(client, context.tenantId).append({
      actorId: context.actorId, action, resourceType, resourceId, details, occurredAt: this.now(),
    });
  }

  private importLockKey(tenantId: string, key: string): string {
    return createHash('sha256').update(`squirrel:catalog-import:${tenantId}:${key}`).digest().readBigInt64BE(0).toString();
  }

  private requiredLocationLockKey(tenantId: string, kind: string): string {
    return createHash('sha256').update(`squirrel:required-location:${tenantId}:${kind}`).digest().readBigInt64BE(0).toString();
  }

  private async readProduct(client: PostgresQueryClient, tenantId: string, id: string): Promise<CatalogProduct> {
    const row = rowsFromResult(await client.query(`SELECT ${productColumns} FROM public.products WHERE tenant_id = $1 AND id = $2`, [tenantId, id]))[0];
    if (!row) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
    return productFromPgRow(row);
  }

  private async readLocations(client: PostgresQueryClient, tenantId: string, activeOnly: boolean): Promise<Row[]> {
    return rowsFromResult(await client.query(locationsCte, [tenantId, activeOnly]));
  }

  private async readLocation(client: PostgresQueryClient, tenantId: string, id: string): Promise<CatalogLocation> {
    const row = (await this.readLocations(client, tenantId, false)).find((candidate) => String(candidate.id) === id);
    if (!row) throw new DomainError('LOCATION_NOT_FOUND', 'Location was not found.', 404);
    return locationFromPgRow(row);
  }

  private async assertBarcodeAvailable(client: PostgresQueryClient, tenantId: string, barcode: string | null, exceptId?: string): Promise<void> {
    if (!barcode) return;
    const rows = rowsFromResult(await client.query(`SELECT id FROM public.products WHERE tenant_id = $1 AND barcode = $2
      AND ($3::text IS NULL OR id <> $3)`, [tenantId, barcode, exceptId ?? null]));
    if (rows.length) throw new DomainError('BARCODE_TAKEN', 'That barcode is already assigned to another product.', 409);
  }

  private async assertInternalBarcodeAvailable(client: PostgresQueryClient, tenantId: string, barcode: string | null, exceptId?: string): Promise<void> {
    if (!barcode) return;
    const rows = rowsFromResult(await client.query(`SELECT id FROM public.products WHERE tenant_id = $1 AND internal_barcode = $2
      AND ($3::text IS NULL OR id <> $3)`, [tenantId, barcode, exceptId ?? null]));
    if (rows.length) throw new DomainError('INTERNAL_BARCODE_TAKEN', 'That Squirrel internal barcode is already assigned to another product.', 409);
  }

  private async locationStockVolumeMilli(client: PostgresQueryClient, tenantId: string, locationId: string,
    productOverride?: { id: string; unitVolumeCm3: number | null }): Promise<bigint> {
    const balances = rowsFromResult(await client.query(`SELECT balance.product_id, balance.on_hand_milli::text AS on_hand_milli,
        product.unit_volume_cm3::text AS unit_volume_cm3
      FROM public.stock_balances balance JOIN public.products product
        ON product.tenant_id = balance.tenant_id AND product.id = balance.product_id
      WHERE balance.tenant_id = $1 AND balance.location_id = $2 AND balance.on_hand_milli > 0`, [tenantId, locationId]));
    let used = 0n;
    for (const balance of balances) {
      const id = String(balance.product_id);
      const unitVolume = productOverride?.id === id ? productOverride.unitVolumeCm3
        : balance.unit_volume_cm3 === null ? null : Number(balance.unit_volume_cm3);
      if (unitVolume === null) throw new DomainError('LOCATION_CAPACITY_UNKNOWN_STOCK_VOLUME', 'Set a unit volume for every stocked product before limiting this location.', 409);
      if (!Number.isSafeInteger(unitVolume) || unitVolume <= 0) throw new TypeError('The PostgreSQL stock row contains an invalid unit volume.');
      used += BigInt(String(balance.on_hand_milli)) * BigInt(unitVolume);
    }
    return used;
  }

  private async assertLocationCapacityFitsCurrent(client: PostgresQueryClient, tenantId: string, locationId: string, capacityCm3: number): Promise<void> {
    const used = await this.locationStockVolumeMilli(client, tenantId, locationId);
    if (used > BigInt(capacityCm3) * 1000n) throw new DomainError('LOCATION_CAPACITY_BELOW_STOCK', 'The capacity cannot be lower than the current stock volume.', 409);
  }

  private async assertProductVolumeChangeFits(client: PostgresQueryClient, tenantId: string, productId: string, unitVolumeCm3: number | null): Promise<void> {
    const locations = rowsFromResult(await client.query(`SELECT DISTINCT location.id, location.capacity_cm3::text AS capacity_cm3
      FROM public.locations location JOIN public.stock_balances balance
        ON balance.tenant_id = location.tenant_id AND balance.location_id = location.id
      WHERE location.tenant_id = $1 AND location.capacity_cm3 IS NOT NULL
        AND balance.product_id = $2 AND balance.on_hand_milli > 0`, [tenantId, productId]));
    for (const location of locations) {
      const used = await this.locationStockVolumeMilli(client, tenantId, String(location.id), { id: productId, unitVolumeCm3 });
      if (used > BigInt(String(location.capacity_cm3)) * 1000n) {
        throw new DomainError('PRODUCT_VOLUME_EXCEEDS_LOCATION_CAPACITY', 'This volume would exceed a capacity-controlled location containing the product.', 409);
      }
    }
  }

  private async validateLocationParent(client: PostgresQueryClient, tenantId: string, parentId: string,
    warehouseId?: string, locationId?: string): Promise<Row | undefined> {
    const parent = rowsFromResult(await client.query(`SELECT id, warehouse_id, kind, active, capacity_cm3
      FROM public.locations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, parentId]))[0];
    if (!parent) return undefined;
    if (locationId) {
      const descendants = rowsFromResult(await client.query(`WITH RECURSIVE descendants(id) AS (
          SELECT id FROM public.locations WHERE tenant_id = $1 AND parent_id = $2
          UNION
          SELECT child.id FROM public.locations child JOIN descendants parent ON child.parent_id = parent.id
          WHERE child.tenant_id = $1
        ) SELECT id FROM descendants WHERE id = $3 LIMIT 1`, [tenantId, locationId, parentId]));
      if (parentId === locationId || descendants.length) throw new DomainError('LOCATION_PARENT_CYCLE', 'A location cannot be nested inside itself or one of its descendants.', 409);
    }
    if (!pgBool(parent.active)) throw new DomainError('LOCATION_PARENT_INACTIVE', 'An inactive location cannot contain child locations.', 409);
    if (parent.capacity_cm3 !== null) throw new DomainError('LOCATION_HAS_CAPACITY', 'Clear a leaf location capacity before adding child locations beneath it.', 409);
    if (!productParentKinds.has(String(parent.kind))) throw new DomainError('LOCATION_PARENT_KIND_NOT_ALLOWED', 'Only storage, pick-face, quarantine, zone, aisle or rack locations can contain child locations.', 409);
    if (warehouseId && String(parent.warehouse_id) !== warehouseId) throw new DomainError('LOCATION_PARENT_WAREHOUSE_MISMATCH', 'Parent and child locations must belong to the same warehouse.', 409);
    const occupied = rowsFromResult(await client.query(`SELECT coalesce(sum(on_hand_milli), 0)::text AS on_hand,
        coalesce(sum(reserved_milli), 0)::text AS reserved FROM public.stock_balances WHERE tenant_id = $1 AND location_id = $2`, [tenantId, parentId]))[0];
    if (BigInt(String(occupied?.on_hand ?? 0)) > 0n || BigInt(String(occupied?.reserved ?? 0)) > 0n) {
      throw new DomainError('LOCATION_PARENT_HAS_STOCK', 'Move all stock out of a location before adding child locations beneath it.', 409);
    }
    return parent;
  }
}

async function finishStaging(client: PostgresQueryClient, context: CatalogContext,
  staging: StagingImport, imported: IdempotentCatalogImport) {
  const { tenantId, actorId } = context;
  const { batchId, mapping } = staging;
  const { mappingHash, mappingJson, productCount, committedAt } = prepareConnectorCommit({
    tenantId, actorId, batchId, mapping, productCount: imported.result.length, committedAt: new Date().toISOString(),
  });
  const [admin] = rowsFromResult(await client.query(`SELECT id FROM public.user_accounts
    WHERE tenant_id=$1 AND id=$2 AND active AND role='admin' FOR SHARE`, [tenantId,actorId]));
  if (!admin) throw new DomainError('CONNECTOR_STAGING_COMMIT_ACTOR_INVALID', 'An active administrator is required.', 403);
  const [batch] = rowsFromResult(await client.query(`SELECT b.status,b.row_count,b.issues_json,
      r.request_json->>'objectType' AS object_type
    FROM public.connector_staging_batches b JOIN public.connector_runs r ON r.tenant_id=b.tenant_id AND r.id=b.run_id
    WHERE b.tenant_id=$1 AND b.id=$2 FOR UPDATE OF b`,[tenantId,batchId]));
  if (!batch) throw new DomainError('CONNECTOR_STAGING_BATCH_NOT_FOUND', 'Staging batch was not found.', 404);
  if (imported.replayed && batch.status === 'committed') {
    const [prior] = rowsFromResult(await client.query(`SELECT mapping_hash FROM public.connector_staging_commits
      WHERE tenant_id=$1 AND batch_id=$2`,[tenantId,batchId]));
    if (prior?.mapping_hash !== mappingHash) throw new Error('CONNECTOR_STAGING_COMMIT_IDEMPOTENCY_CONFLICT');
    return;
  }
  if (imported.replayed || batch.status !== 'pending_review' || batch.object_type !== 'products') {
    throw new DomainError('CONNECTOR_STAGING_BATCH_NOT_PENDING', 'The staging batch changed before it could be imported.', 409);
  }
  const [count] = rowsFromResult(await client.query(`SELECT count(*)::integer AS total,
    count(*) FILTER (WHERE issues_json='[]'::jsonb)::integer AS ready FROM public.connector_staging_rows
    WHERE tenant_id=$1 AND batch_id=$2`,[tenantId,batchId]));
  if (!Array.isArray(batch.issues_json) || batch.issues_json.length || batch.row_count !== productCount ||
      count?.total !== productCount || count.ready !== productCount) {
    throw new DomainError('CONNECTOR_STAGING_REQUIRES_REVIEW', 'Review the complete staging batch before importing.', 409);
  }
  await client.query(`UPDATE public.connector_staging_batches SET status='committed' WHERE tenant_id=$1 AND id=$2`,
    [tenantId,batchId]);
  await client.query(`INSERT INTO public.connector_staging_commits
    (tenant_id,batch_id,actor_id,mapping_json,mapping_hash,product_count,committed_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`,[tenantId,batchId,actorId,mappingJson,mappingHash,productCount,committedAt]);
  await new PostgresAuditEventWriter(client,tenantId).append({
    actorId, action:'bridge.connector.staging.commit', resourceType:'connector_run', resourceId:batchId,
    details:{mappingHash,mappedFields:Object.keys(mapping).sort(),productCount}, occurredAt:committedAt,
  });
}

