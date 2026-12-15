import {changeNote,noteTable,type Note,type NoteUpdate} from './context-note.ts';
import {checkProductName,importNameCheck,readNamePolicy} from './product-names.ts';
import {productNameKey,type ProductNamePolicy} from '../../../packages/domain/src/product-name.ts';
import { changeHandling } from './handling.ts';
import type { Handling, MarkerUpdate } from '../../../packages/domain/src/handling.ts';
import { configuredTaxProfile, readTaxProfile, type TaxProfile } from './tax-profile.ts';
import { createHash, randomUUID } from 'node:crypto';
import { commitConnectorStagingWithinTransaction, sqliteTransaction } from '@squirrel/db';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { currencyMinorUnits, DomainError, formatQuantity, parseMoneyMinor, parseQuantity } from '@squirrel/domain';

type Row = Record<string, unknown>;
export type StagingImport = { batchId: string; mapping: Record<string,string> };
export type CatalogContext = { tenantId: string; actorId: string;
  agentApproval?:{tool:string; requestId:string; digest:string; approvedAt:string} };
export type ProductTrackingMode = 'none' | 'lot' | 'serial';
export type ProductRotationPolicy = 'fefo' | 'fifo' | 'lifo';
export type CreateProductInput = { sku: string; name: string; category: string; uom: string; reorderPoint: string; safetyStock?: string; maxStock?: string | null; rotationPolicy?: ProductRotationPolicy; barcode?: string; internalBarcode?: string; tags?: string[]; unitVolumeCm3?: number; salePrice?: string; taxRateBps?: number; taxProfile?: TaxProfile; trackingMode?: ProductTrackingMode };
export type UpdateProductInput = { version: number; name?: string; category?: string; reorderPoint?: string; safetyStock?: string; maxStock?: string | null; rotationPolicy?: ProductRotationPolicy; barcode?: string | null; internalBarcode?: string | null; tags?: string[]; unitVolumeCm3?: number | null; salePrice?: string | null; taxRateBps?: number | null; taxProfile?: TaxProfile | null; active?: boolean };
export type CreateWarehouseInput = { code: string; name: string; timezone: string };
export type Warehouse = { id: string; code: string; name: string; timezone: string };
export type CreateLocationInput = {
  code: string; name: string; kind: 'receiving' | 'storage' | 'pick-face' | 'shipping' | 'quarantine' | 'zone' | 'aisle' | 'rack';
  warehouseId?: string; parentId?: string | null; capacityCm3?: number;
};
export type UpdateLocationInput = { version: number; name?: string; active?: boolean; parentId?: string | null; capacityCm3?: number | null };

export type CatalogProduct = {
  id: string; sku: string; name: string; category: string; uom: string; barcode: string | null; internalBarcode: string | null; unitVolumeCm3: number | null;
  tags: string[]; salePriceMinor: number | null; taxRateBps: number | null; taxProfile: TaxProfile | null; trackingMode: ProductTrackingMode; rotationPolicy: ProductRotationPolicy; reorderPoint: string; safetyStock: string; maxStock: string | null; active: boolean; version: number;
};
export type CatalogLocation = {
  id: string; code: string; name: string; kind: string; warehouseId: string; warehouseCode: string; parentId: string | null; capacityCm3: number | null;
  path: string; depth: number; hasChildren: boolean; active: boolean; version: number;
};
export type CatalogSnapshot = { warehouses: Warehouse[]; products: CatalogProduct[]; locations: CatalogLocation[] };
export type ProductListItem = { id: string; sku: string; name: string; category: string; uom: string; barcode: string | null; internalBarcode: string | null; tags: string[]; unit_volume_cm3: number | null; sale_price_minor: number | null; tax_rate_bps: number | null; tracking_mode: ProductTrackingMode; rotation_policy: ProductRotationPolicy; reorder_point_milli: number; safety_stock_milli: number; max_stock_milli: number | null };
export type CatalogProductSearchResult = Pick<ProductListItem, 'sku' | 'name' | 'category' | 'uom'>;
export type ProductImportCandidate = { rowNumber: number; input: CreateProductInput };
export type ProductIdentity = { sku: string; name:string; barcode: string | null };
export type IdempotentCatalogImport = { result: CatalogProduct[]; replayed: boolean };
export type LocationListItem = {
  id: string; code: string; name: string; kind: string; warehouseId: string; warehouseCode: string;
  parentId: string | null; path: string; depth: number; capacityCm3: number | null;
};

export interface CatalogRepository {
  purgeProduct(context:CatalogContext, productId:string, version:number, confirmSku:string):Promise<void>;
  setNote(context:CatalogContext, input:NoteUpdate, author:string):Promise<Note|null>;
  setHandling(context: CatalogContext, productId: string, input: MarkerUpdate): Promise<Handling>;
  listProducts(tenantId: string): Promise<ProductListItem[]>;
  listWarehouses(tenantId: string): Promise<Warehouse[]>;
  listLocations(tenantId: string): Promise<LocationListItem[]>;
  getLocationWarehouseId(tenantId: string, locationId: string): Promise<string | null>;
  getCatalog(tenantId: string): Promise<CatalogSnapshot>;
  searchProducts(tenantId: string, query: string, limit?: number): Promise<CatalogProductSearchResult[]>;
  getProductBySku(tenantId: string, sku: string): Promise<CatalogProduct | null>;
  productSkuExists(tenantId: string, sku: string): Promise<boolean>;
  internalBarcodeExists(tenantId: string, barcode: string): Promise<boolean>;
  listProductIdentities(tenantId: string): Promise<ProductIdentity[]>;
  namePolicy(tenantId:string):Promise<ProductNamePolicy>;
  setNamePolicy(context:CatalogContext,input:ProductNamePolicy):Promise<ProductNamePolicy>;
  createProduct(context: CatalogContext, input: CreateProductInput): Promise<CatalogProduct>;
  /** The optional callback must write through the same database transaction as the catalog import. */
  importProducts(
    context: CatalogContext,
    idempotencyKey: string,
    rows: ProductImportCandidate[],
    staging?: StagingImport,
  ): Promise<IdempotentCatalogImport>;
  updateProduct(context: CatalogContext, productId: string, input: UpdateProductInput): Promise<CatalogProduct>;
  createWarehouse(context: CatalogContext, input: CreateWarehouseInput): Promise<Warehouse>;
  createLocation(context: CatalogContext, input: CreateLocationInput): Promise<CatalogLocation>;
  updateLocation(context: CatalogContext, locationId: string, input: UpdateLocationInput): Promise<CatalogLocation>;
}

function isoNow(): string {
  return new Date().toISOString();
}

function productFromRow(row: Row): CatalogProduct {
  return {
    id: String(row.id), sku: String(row.sku), name: String(row.name), category: String(row.category), uom: String(row.uom),
    barcode: row.barcode === null ? null : String(row.barcode),
    internalBarcode: row.internal_barcode === null ? null : String(row.internal_barcode),
    unitVolumeCm3: row.unit_volume_cm3 === null ? null : Number(row.unit_volume_cm3),
    tags: tagsFromJson(row.tags_json),
    salePriceMinor: row.sale_price_minor === null ? null : Number(row.sale_price_minor),
    taxProfile: readTaxProfile(row.tax_profile), taxRateBps: row.tax_rate_bps === null ? null : Number(row.tax_rate_bps),
    trackingMode: String(row.tracking_mode) as ProductTrackingMode,
    rotationPolicy: String(row.rotation_policy) as ProductRotationPolicy,
    reorderPoint: formatQuantity(Number(row.reorder_point_milli)), safetyStock: formatQuantity(Number(row.safety_stock_milli)),
    maxStock: row.max_stock_milli === null ? null : formatQuantity(Number(row.max_stock_milli)),
    active: Number(row.active) === 1, version: Number(row.version),
  };
}

const MAX_PRODUCT_TAGS = 20;
const MAX_PRODUCT_TAG_LENGTH = 40;
const MAX_STOCK_TARGET_MILLI = 9_000_000_000_000;

export function parseStockTarget(reorderPoint: string, safetyStock: string, maxStock?: string | null): { reorderPointMilli: number; safetyStockMilli: number; maxStockMilli: number | null } {
  const reorderPointMilli = parseQuantity(reorderPoint, { allowZero: true });
  const safetyStockMilli = parseQuantity(safetyStock, { allowZero: true });
  const minimumTarget = reorderPointMilli + safetyStockMilli;
  if (minimumTarget > MAX_STOCK_TARGET_MILLI) {
    throw new DomainError('INVALID_STOCK_TARGET', 'The reorder point plus safety stock exceeds the supported quantity range.', 400);
  }
  const maxStockMilli = maxStock === undefined || maxStock === null || maxStock === ''
    ? null : parseQuantity(maxStock, { allowZero: true });
  if (maxStockMilli !== null && (maxStockMilli < minimumTarget || maxStockMilli > MAX_STOCK_TARGET_MILLI)) {
    throw new DomainError('INVALID_STOCK_TARGET', 'The maximum stock must be at least the reorder point plus safety stock and within the supported quantity range.', 400);
  }
  return { reorderPointMilli, safetyStockMilli, maxStockMilli };
}

export function normalizeProductTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_PRODUCT_TAGS) {
    throw new DomainError('INVALID_PRODUCT_TAGS', `Provide at most ${MAX_PRODUCT_TAGS} product tags.`, 400);
  }
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const rawTag of value) {
    if (typeof rawTag !== 'string') throw new DomainError('INVALID_PRODUCT_TAGS', 'Each product tag must be text.', 400);
    const tag = rawTag.normalize('NFKC').trim();
    if (!tag || tag.length > MAX_PRODUCT_TAG_LENGTH || /[\u0000-\u001f\u007f,|]/u.test(tag)) {
      throw new DomainError('INVALID_PRODUCT_TAGS', `Tags must be 1–${MAX_PRODUCT_TAG_LENGTH} characters without commas, pipes or control characters.`, 400);
    }
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags;
}

function tagsFromJson(value: unknown): string[] {
  if (typeof value !== 'string') throw new TypeError('The stored product tags are not JSON text.');
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch { throw new TypeError('The stored product tags are invalid JSON.'); }
  let normalized: string[];
  try { normalized = normalizeProductTags(parsed); }
  catch { throw new TypeError('The stored product tags are invalid.'); }
  if (JSON.stringify(parsed) !== JSON.stringify(normalized)) throw new TypeError('The stored product tags are not canonical.');
  return normalized;
}

function validatedTaxRate(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000) {
    throw new DomainError('INVALID_TAX_RATE', 'Tax rate must be a whole number of basis points from 0 to 10000.', 400);
  }
  return value;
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

const MAX_VOLUME_CM3 = 9_000_000_000_000;
const STOCK_LOCATION_KINDS = new Set(['receiving', 'storage', 'pick-face', 'shipping', 'quarantine']);

function validatedCm3(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_VOLUME_CM3) {
    throw new DomainError('INVALID_CAPACITY', `${label} must be a positive whole number of cubic centimetres.`, 400);
  }
  return value;
}

function locationFromRow(row: Row): CatalogLocation {
  return {
    id: String(row.id), code: String(row.code), name: String(row.name), kind: String(row.kind),
    warehouseId: String(row.warehouse_id), warehouseCode: String(row.warehouse_code),
    parentId: row.parent_id === null ? null : String(row.parent_id),
    capacityCm3: row.capacity_cm3 === null ? null : Number(row.capacity_cm3),
    path: String(row.path), depth: Number(row.depth), hasChildren: Number(row.child_count) > 0,
    active: Number(row.active) === 1, version: Number(row.version),
  };
}

/** Async catalog port with a local adapter; the SQLite implementation serializes each write and its audit event. */
export class SqliteCatalogRepository implements CatalogRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  async listProducts(tenantId: string): Promise<ProductListItem[]> {
    return (this.db.prepare(`SELECT id, sku, name, category, uom, barcode, internal_barcode, tags_json, unit_volume_cm3, sale_price_minor, tax_rate_bps, tax_profile, tracking_mode, rotation_policy, reorder_point_milli, safety_stock_milli, max_stock_milli FROM products
      WHERE tenant_id = ? AND active = 1 ORDER BY name`).all(tenantId) as Row[]).map((row) => ({
      id: String(row.id), sku: String(row.sku), name: String(row.name), category: String(row.category), uom: String(row.uom),
      barcode: row.barcode === null ? null : String(row.barcode),
      internalBarcode: row.internal_barcode === null ? null : String(row.internal_barcode),
      tags: tagsFromJson(row.tags_json),
      unit_volume_cm3: row.unit_volume_cm3 === null ? null : Number(row.unit_volume_cm3),
      sale_price_minor: row.sale_price_minor === null ? null : Number(row.sale_price_minor),
      tax_rate_bps: row.tax_rate_bps === null ? null : Number(row.tax_rate_bps),
      tracking_mode: String(row.tracking_mode) as ProductTrackingMode,
      rotation_policy: String(row.rotation_policy) as ProductRotationPolicy,
      reorder_point_milli: Number(row.reorder_point_milli),
      safety_stock_milli: Number(row.safety_stock_milli),
      max_stock_milli: row.max_stock_milli === null ? null : Number(row.max_stock_milli),
    }));
  }

  async listWarehouses(tenantId: string): Promise<Warehouse[]> {
    return (this.db.prepare(`SELECT id, code, name, timezone FROM warehouses WHERE tenant_id = ? ORDER BY code`)
      .all(tenantId) as Row[]).map((row) => ({
      id: String(row.id), code: String(row.code), name: String(row.name), timezone: String(row.timezone),
    }));
  }

  async listLocations(tenantId: string): Promise<LocationListItem[]> {
    return this.readLocations(tenantId, true).filter((row) => Number(row.child_count) === 0
      && ['receiving', 'storage', 'pick-face', 'shipping', 'quarantine'].includes(String(row.kind))).map((row) => ({
      id: String(row.id), code: String(row.code), name: String(row.name), kind: String(row.kind),
      warehouseId: String(row.warehouse_id), warehouseCode: String(row.warehouse_code),
      capacityCm3: row.capacity_cm3 === null ? null : Number(row.capacity_cm3),
      parentId: row.parent_id === null ? null : String(row.parent_id), path: String(row.path), depth: Number(row.depth),
    }));
  }

  async getLocationWarehouseId(tenantId: string, locationId: string): Promise<string | null> {
    const row = this.db.prepare('SELECT warehouse_id FROM locations WHERE tenant_id = ? AND id = ?')
      .get(tenantId, locationId) as Row | undefined;
    return row ? String(row.warehouse_id) : null;
  }

  async getCatalog(tenantId: string): Promise<CatalogSnapshot> {
    return {
      warehouses: await this.listWarehouses(tenantId),
      products: (this.db.prepare(`SELECT id, sku, name, category, uom, barcode, internal_barcode, tags_json, unit_volume_cm3, sale_price_minor, tax_rate_bps, tax_profile, tracking_mode, rotation_policy, reorder_point_milli, safety_stock_milli, max_stock_milli, active, version FROM products
        WHERE tenant_id = ? ORDER BY sku`).all(tenantId) as Row[]).map(productFromRow),
      locations: this.readLocations(tenantId, false).map(locationFromRow),
    };
  }

  async getProductBySku(tenantId: string, sku: string): Promise<CatalogProduct | null> {
    const row = this.db.prepare('SELECT id FROM products WHERE tenant_id = ? AND sku = ? AND active = 1')
      .get(tenantId, sku) as Row | undefined;
    return row ? this.readProduct(tenantId, String(row.id)) : null;
  }

  async searchProducts(tenantId: string, query: string, limit = 5): Promise<CatalogProductSearchResult[]> {
    const needle = query.trim().toLocaleLowerCase('en');
    if (!needle || needle.length > 100 || !Number.isInteger(limit) || limit < 1 || limit > 20) return [];
    return (this.db.prepare(`SELECT sku, name, category, uom FROM products
      WHERE tenant_id = ? AND active = 1 AND (
        instr(lower(sku), ?) > 0 OR instr(lower(name), ?) > 0 OR instr(lower(category), ?) > 0
        OR instr(lower(COALESCE(barcode, '')), ?) > 0 OR instr(lower(COALESCE(internal_barcode, '')), ?) > 0
      ) ORDER BY lower(name), sku LIMIT ?`).all(tenantId, needle, needle, needle, needle, needle, limit) as Row[])
      .map((row) => ({ sku: String(row.sku), name: String(row.name), category: String(row.category), uom: String(row.uom) }));
  }

  async productSkuExists(tenantId: string, sku: string): Promise<boolean> {
    return Boolean(this.db.prepare('SELECT 1 FROM products WHERE tenant_id = ? AND sku = ?').get(tenantId, sku));
  }

  async internalBarcodeExists(tenantId: string, barcode: string): Promise<boolean> {
    return Boolean(this.db.prepare('SELECT 1 FROM products WHERE tenant_id = ? AND internal_barcode = ?').get(tenantId, barcode));
  }

  async listProductIdentities(tenantId: string): Promise<ProductIdentity[]> {
    return (this.db.prepare('SELECT sku, name, barcode FROM products WHERE tenant_id = ? ORDER BY sku').all(tenantId) as Row[])
      .map((row) => ({ sku: String(row.sku), name:String(row.name), barcode: row.barcode === null ? null : String(row.barcode) }));
  }

  private policy(tenant:string){
    return readNamePolicy(this.db.prepare('SELECT allow_duplicates,revision FROM product_name_settings WHERE tenant_id=?').get(tenant));
  }

  async namePolicy(tenant:string){
    return sqliteTransaction(this.db,async()=>this.policy(tenant),'read-snapshot');
  }

  async setNamePolicy({tenantId,actorId}:CatalogContext,input:ProductNamePolicy){
    return this.transaction(async()=>{
      const current=this.policy(tenantId);
      if(current.revision!==input.revision)throw new DomainError('NAME_POLICY_CHANGED','Reload the catalog settings.',409);
      if(current.allowDuplicates===input.allowDuplicates)return current;
      const revision=randomUUID();
      this.db.prepare(`INSERT INTO product_name_settings(tenant_id,allow_duplicates,revision) VALUES(?,?,?)
        ON CONFLICT(tenant_id) DO UPDATE SET allow_duplicates=excluded.allow_duplicates,revision=excluded.revision`)
        .run(tenantId,Number(input.allowDuplicates),revision);
      await this.auditEvents.append({tenantId,actorId,action:'catalog.product.name_policy',resourceType:'tenant',resourceId:tenantId,
        details:{before:current.allowDuplicates,allowDuplicates:input.allowDuplicates},occurredAt:isoNow()});
      return {...input,revision};
    });
  }

  private checkName(tenant:string,name:string){
    if(!this.policy(tenant).allowDuplicates)
      checkProductName(name,this.db.prepare('SELECT name FROM products WHERE tenant_id=?').iterate(tenant));
  }

  async importProducts(
    context: CatalogContext,
    idempotencyKey: string,
    rows: ProductImportCandidate[],
    staging?: StagingImport,
  ): Promise<IdempotentCatalogImport> {
    const finish = (imported: IdempotentCatalogImport) => {
      if (!staging) return;
      const status = commitConnectorStagingWithinTransaction(this.db, {
        ...context, ...staging, productCount: imported.result.length, committedAt: new Date().toISOString(),
      });
      if (status !== (imported.replayed ? 'already_committed' : 'committed')) {
        throw new DomainError('CONNECTOR_STAGING_BATCH_NOT_PENDING', 'The staging batch changed before it could be imported.', 409);
      }
    };
    if (rows.length === 0 || rows.length > 500) throw new DomainError('INVALID_PRODUCT_IMPORT', 'Import between 1 and 500 products per batch.');
    const requestBody = JSON.stringify(rows.map(({ rowNumber, input }) => ({ rowNumber, input })));
    const requestHash = createHash('sha256').update(requestBody).digest('hex');
    return this.transaction(async () => {
      const prior = this.db.prepare(`SELECT action, request_hash, response_json FROM idempotency_records
        WHERE tenant_id = ? AND idempotency_key = ?`).get(context.tenantId, idempotencyKey) as Row | undefined;
      if (prior) {
        if (prior.action !== 'catalog.products.import' || prior.request_hash !== requestHash) {
          throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'That request key was already used for a different action.', 409);
        }
        if (typeof prior.response_json !== 'string') {
          throw new DomainError('IDEMPOTENCY_RESULT_MISSING', 'The original import result is unavailable. Contact an administrator.', 500);
        }
        const result = JSON.parse(String(prior.response_json)) as CatalogProduct[];
        const imported = { result, replayed: true };
        finish(imported);
        return imported;
      }

      const skuRows = this.db.prepare('SELECT sku,name FROM products WHERE tenant_id = ?').all(context.tenantId) as Row[];
      const checkName=this.policy(context.tenantId).allowDuplicates?null:importNameCheck(skuRows);
      const barcodeRows = this.db.prepare('SELECT barcode FROM products WHERE tenant_id = ? AND barcode IS NOT NULL').all(context.tenantId) as Row[];
      const existingSkus = new Set(skuRows.map((row) => String(row.sku).toUpperCase()));
      const existingBarcodes = new Set(barcodeRows.map((row) => String(row.barcode)));
      const seenSkus = new Map<string, number>();
      const seenBarcodes = new Map<string, number>();
      const conflicts: string[] = [];
      for (const { rowNumber, input } of rows) {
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
      if (conflicts.length > 0) {
        throw new DomainError('PRODUCT_IMPORT_CONFLICT', conflicts.slice(0, 10).join(' '), 409);
      }

      this.db.prepare(`INSERT INTO idempotency_records (tenant_id, idempotency_key, action, request_hash, response_json, created_at)
        VALUES (?, ?, 'catalog.products.import', ?, NULL, ?)`).run(context.tenantId, idempotencyKey, requestHash, isoNow());
      const result: CatalogProduct[] = [];
      for (const { rowNumber, input } of rows) {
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
        this.db.prepare(`INSERT INTO products (id, tenant_id, sku, name, category, uom, barcode, tags_json, unit_volume_cm3, reorder_point_milli, safety_stock_milli, max_stock_milli, rotation_policy, active, version)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`)
          .run(id, context.tenantId, sku, name, category, uom, barcode, JSON.stringify(tags), unitVolumeCm3, reorderPoint, safetyStock, maxStock, rotationPolicy);
        await this.auditEvents.append({
          tenantId: context.tenantId, actorId: context.actorId, action: 'catalog.product.import',
          resourceType: 'product', resourceId: id,
          details: { sku, category, uom, barcode, tags, unitVolumeCm3, rotationPolicy, reorderPoint: formatQuantity(reorderPoint), safetyStock: formatQuantity(safetyStock), maxStock: maxStock === null ? null : formatQuantity(maxStock), rowNumber, idempotencyKey },
          occurredAt: isoNow(),
        });
        result.push(this.readProduct(context.tenantId, id));
      }
      this.db.prepare(`UPDATE idempotency_records SET response_json = ? WHERE tenant_id = ? AND idempotency_key = ?`)
        .run(JSON.stringify(result), context.tenantId, idempotencyKey);
      const imported = { result, replayed: false };
      finish(imported);
      return imported;
    });
  }

  async createProduct(context: CatalogContext, input: CreateProductInput): Promise<CatalogProduct> {
    return this.transaction(async () => {
      const sku = input.sku.trim().toUpperCase();
      const name = input.name.trim();
      this.checkName(context.tenantId,name);
      const category = input.category.trim();
      const uom = input.uom.trim();
      const barcode = normalizedBarcode(input.barcode);
      const internalBarcode = normalizedInternalBarcode(input.internalBarcode);
      const tags = normalizeProductTags(input.tags ?? []);
      const trackingMode = input.trackingMode ?? 'lot';
      if (!['none', 'lot', 'serial'].includes(trackingMode)) {
        throw new DomainError('INVALID_TRACKING_MODE', 'Choose none, lot or serial tracking for this product.', 400);
      }
      const rotationPolicy = input.rotationPolicy ?? 'fefo';
      if (!['fefo', 'fifo', 'lifo'].includes(rotationPolicy)) throw new DomainError('INVALID_ROTATION_POLICY', 'Choose FEFO, FIFO or LIFO lot rotation.', 400);
      const unitVolumeCm3 = input.unitVolumeCm3 === undefined ? null : validatedCm3(input.unitVolumeCm3, 'Product unit volume');
      const currencyCode = String((this.db.prepare('SELECT base_currency FROM tenants WHERE id = ?').get(context.tenantId) as Row | undefined)?.base_currency ?? 'EUR');
      currencyMinorUnits(currencyCode);
      const salePriceMinor = input.salePrice === undefined ? null : parseMoneyMinor(input.salePrice, currencyCode);
      const taxRateBps = validatedTaxRate(input.taxRateBps);
      const taxProfile = configuredTaxProfile(input.taxProfile, taxRateBps);
      if ((salePriceMinor === null) !== (taxRateBps === null)) {
        throw new DomainError('INCOMPLETE_PRODUCT_PRICING', 'Configure both a sale price and tax rate, or leave both empty.', 400);
      }
      if (!name || !category || !uom) throw new DomainError('INVALID_PRODUCT', 'Name, category and unit are required.');
      if (this.db.prepare('SELECT id FROM products WHERE tenant_id = ? AND sku = ?').get(context.tenantId, sku)) {
        throw new DomainError('SKU_TAKEN', 'That SKU is already in use.', 409);
      }
      this.assertBarcodeAvailable(context.tenantId, barcode);
      this.assertInternalBarcodeAvailable(context.tenantId, internalBarcode);
      const { reorderPointMilli: reorderPoint, safetyStockMilli: safetyStock, maxStockMilli: maxStock } = parseStockTarget(input.reorderPoint, input.safetyStock ?? '0', input.maxStock);
      const id = randomUUID();
      this.db.prepare(`INSERT INTO products (id, tenant_id, sku, name, category, uom, barcode, internal_barcode, tags_json, unit_volume_cm3, sale_price_minor, tax_rate_bps, reorder_point_milli, safety_stock_milli, max_stock_milli, tracking_mode, rotation_policy, active, version, tax_profile)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)`)
        .run(id, context.tenantId, sku, name, category, uom, barcode, internalBarcode, JSON.stringify(tags), unitVolumeCm3, salePriceMinor, taxRateBps, reorderPoint, safetyStock, maxStock, trackingMode, rotationPolicy, taxProfile);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'catalog.product.create',
        resourceType: 'product', resourceId: id,
        details: { ...(context.agentApproval && {agentApproval:context.agentApproval}), sku, category, uom, barcode, internalBarcode, tags, unitVolumeCm3, salePriceMinor, taxRateBps, taxProfile: readTaxProfile(taxProfile), trackingMode, rotationPolicy, reorderPoint: formatQuantity(reorderPoint), safetyStock: formatQuantity(safetyStock), maxStock: maxStock === null ? null : formatQuantity(maxStock) }, occurredAt: isoNow(),
      });
      return this.readProduct(context.tenantId, id);
    });
  }

  async setNote(context:CatalogContext,input:NoteUpdate,author:string){
    return this.transaction(async()=>{
      const {tenantId,actorId}=context;
      const table=noteTable(input.target);
      const current=this.db.prepare(`SELECT context_note FROM ${table} WHERE tenant_id=? AND id=?`).get(tenantId,input.id);
      const result=changeNote(current,input,author);
      if(result.changed){
        this.db.prepare(`UPDATE ${table} SET context_note=? WHERE tenant_id=? AND id=?`).run(JSON.stringify(result.note),tenantId,input.id);
        await this.auditEvents.append({tenantId,actorId,action:'catalog.note.update',resourceType:input.target,
          resourceId:input.id,details:result.details,occurredAt:result.note.updatedAt});
      }
      return result.note;
    });
  }

  async setHandling(context: CatalogContext, productId: string, input: MarkerUpdate) {
    return this.transaction(async () => {
      const {tenantId,actorId}=context;
      const target=input.lotId===undefined ? 'products' : 'lots';
      const id=input.lotId ?? productId;
      const predicate='tenant_id=? AND id=?'+(target==='lots'?' AND product_id=?':'');
      const args=target==='lots'?[tenantId,id,productId]:[tenantId,id];
      const current=this.db.prepare(`SELECT handling_flags,handling_version FROM ${target} WHERE ${predicate}`).get(...args);
      const {before,after,flags,changed}=changeHandling(current,input);
      if (changed) {
        this.db.prepare(`UPDATE ${target} SET handling_flags=?,handling_version=handling_version+1 WHERE ${predicate}`).run(flags,...args);
        await this.auditEvents.append({tenantId,actorId,action:'catalog.handling.update',resourceType:target==='lots'?'lot':'product',
          resourceId:id,details:{productId,before,after,...(context.agentApproval&&{agentApproval:context.agentApproval})},occurredAt:isoNow()});
      }
      return after;
    });
  }

  async purgeProduct(context:CatalogContext, productId:string, version:number, confirmSku:string) {
    await this.transaction(async()=>{
      const current=this.db.prepare('SELECT sku,active,version FROM products WHERE tenant_id=? AND id=?')
        .get(context.tenantId,productId) as Row|undefined;
      if(!current) throw new DomainError('PRODUCT_NOT_FOUND','Product was not found.',404);
      if(Number(current.active)!==0 || Number(current.version)!==version || current.sku!==confirmSku)
        throw new DomainError('PRODUCT_PURGE_CONFLICT','Verify the archived SKU and current version.',409);
      try {
        const deleted=this.db.prepare('DELETE FROM products WHERE tenant_id=? AND id=? AND active=0 AND version=? AND sku=?')
          .run(context.tenantId,productId,version,confirmSku);
        if(deleted.changes!==1) throw new DomainError('PRODUCT_PURGE_CONFLICT','Product changed.',409);
      } catch(error) {
        if((error as {errcode?:number}).errcode===787)
          throw new DomainError('PRODUCT_IN_USE','Linked records must be retained. Keep this product archived.',409);
        throw error;
      }
      await this.auditEvents.append({tenantId:context.tenantId,actorId:context.actorId,action:'catalog.product.purge',
        resourceType:'product',resourceId:productId,details:{sku:confirmSku,version}});
    });
  }

  async updateProduct(context: CatalogContext, productId: string, input: UpdateProductInput): Promise<CatalogProduct> {
    return this.transaction(async () => {
      const current = this.db.prepare(`SELECT id, sku, name, category, uom, barcode, internal_barcode, tags_json, unit_volume_cm3, sale_price_minor, tax_rate_bps, tax_profile, reorder_point_milli, safety_stock_milli, max_stock_milli, rotation_policy, active, version FROM products
        WHERE tenant_id = ? AND id = ?`).get(context.tenantId, productId) as Row | undefined;
      if (!current) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
      if (Number(current.version) !== input.version) throw new DomainError('CATALOG_VERSION_CONFLICT', 'This product changed. Reload it before saving.', 409);
      const name = input.name === undefined ? String(current.name) : input.name.trim();
      if(productNameKey(name)!==productNameKey(String(current.name)))this.checkName(context.tenantId,name);
      const category = input.category === undefined ? String(current.category) : input.category.trim();
      const barcode = input.barcode === undefined ? (current.barcode === null ? null : String(current.barcode)) : normalizedBarcode(input.barcode);
      const currentInternalBarcode = current.internal_barcode === null ? null : String(current.internal_barcode);
      const internalBarcode = input.internalBarcode === undefined ? currentInternalBarcode : normalizedInternalBarcode(input.internalBarcode);
      const currentTags = tagsFromJson(current.tags_json);
      const tags = input.tags === undefined ? currentTags : normalizeProductTags(input.tags);
      if (currentInternalBarcode !== null && internalBarcode !== currentInternalBarcode) {
        throw new DomainError('INTERNAL_BARCODE_IMMUTABLE', 'An assigned Squirrel internal barcode cannot be changed or removed.', 409);
      }
      const currentVolume = current.unit_volume_cm3 === null ? null : Number(current.unit_volume_cm3);
      const unitVolumeCm3 = input.unitVolumeCm3 === undefined ? currentVolume
        : input.unitVolumeCm3 === null ? null : validatedCm3(input.unitVolumeCm3, 'Product unit volume');
      const currencyCode = String((this.db.prepare('SELECT base_currency FROM tenants WHERE id = ?').get(context.tenantId) as Row | undefined)?.base_currency ?? 'EUR');
      currencyMinorUnits(currencyCode);
      const currentSalePrice = current.sale_price_minor === null ? null : Number(current.sale_price_minor);
      const salePriceMinor = input.salePrice === undefined ? currentSalePrice
        : input.salePrice === null ? null : parseMoneyMinor(input.salePrice, currencyCode);
      const currentTaxRate = current.tax_rate_bps === null ? null : Number(current.tax_rate_bps);
      const taxRateBps = input.taxRateBps === undefined ? currentTaxRate : validatedTaxRate(input.taxRateBps);
      const taxProfile = configuredTaxProfile(input.taxProfile, taxRateBps, { raw: current.tax_profile, rate: currentTaxRate });
      if ((salePriceMinor === null) !== (taxRateBps === null)) {
        throw new DomainError('INCOMPLETE_PRODUCT_PRICING', 'Configure both a sale price and tax rate, or clear both.', 400);
      }
      if (!name || !category) throw new DomainError('INVALID_PRODUCT', 'Name and category are required.');
      this.assertBarcodeAvailable(context.tenantId, barcode, String(current.id));
      this.assertInternalBarcodeAvailable(context.tenantId, internalBarcode, String(current.id));
      if (unitVolumeCm3 !== currentVolume) this.assertProductVolumeChangeFits(context.tenantId, String(current.id), unitVolumeCm3);
      const { reorderPointMilli: reorderPoint, safetyStockMilli: safetyStock, maxStockMilli: maxStock } = parseStockTarget(
        input.reorderPoint ?? formatQuantity(Number(current.reorder_point_milli)),
        input.safetyStock ?? formatQuantity(Number(current.safety_stock_milli)),
        input.maxStock === undefined ? current.max_stock_milli === null ? null : formatQuantity(Number(current.max_stock_milli)) : input.maxStock,
      );
      const rotationPolicy = input.rotationPolicy ?? String(current.rotation_policy) as ProductRotationPolicy;
      if (!['fefo', 'fifo', 'lifo'].includes(rotationPolicy)) throw new DomainError('INVALID_ROTATION_POLICY', 'Choose FEFO, FIFO or LIFO lot rotation.', 400);
      const active = input.active ?? Number(current.active) === 1;
      if (!active && Number(current.active) === 1) {
        const stock = this.db.prepare(`SELECT COALESCE(SUM(on_hand_milli), 0) AS quantity FROM stock_balances
          WHERE tenant_id = ? AND product_id = ?`).get(context.tenantId, String(current.id)) as Row;
        if (Number(stock.quantity) > 0) throw new DomainError('PRODUCT_HAS_STOCK', 'Move or ship this product’s remaining stock before deactivating it.', 409);
      }
      const changed = name !== current.name || category !== current.category || reorderPoint !== Number(current.reorder_point_milli)
        || safetyStock !== Number(current.safety_stock_milli)
        || maxStock !== (current.max_stock_milli === null ? null : Number(current.max_stock_milli))
        || rotationPolicy !== current.rotation_policy
        || Number(active) !== Number(current.active) || barcode !== current.barcode || internalBarcode !== currentInternalBarcode || unitVolumeCm3 !== currentVolume
        || salePriceMinor !== currentSalePrice || taxRateBps !== currentTaxRate || taxProfile !== (current.tax_profile ?? null) || JSON.stringify(tags) !== JSON.stringify(currentTags);
      if (changed) {
        this.db.prepare(`UPDATE products SET name = ?, category = ?, barcode = ?, internal_barcode = ?, tags_json = ?, unit_volume_cm3 = ?, sale_price_minor = ?, tax_rate_bps = ?, tax_profile = ?, reorder_point_milli = ?, safety_stock_milli = ?, max_stock_milli = ?, rotation_policy = ?, active = ?, version = version + 1
          WHERE tenant_id = ? AND id = ? AND version = ?`)
          .run(name, category, barcode, internalBarcode, JSON.stringify(tags), unitVolumeCm3, salePriceMinor, taxRateBps, taxProfile, reorderPoint, safetyStock, maxStock, rotationPolicy, Number(active), context.tenantId, String(current.id), input.version);
        await this.auditEvents.append({
          tenantId: context.tenantId, actorId: context.actorId, action: 'catalog.product.update',
          resourceType: 'product', resourceId: String(current.id),
          details: {
            ...(context.agentApproval && {agentApproval:context.agentApproval}),
            sku: String(current.sku), name, category, barcode, internalBarcode, tags, unitVolumeCm3, salePriceMinor, taxRateBps, taxProfile: readTaxProfile(taxProfile),
            reorderPoint: formatQuantity(reorderPoint), safetyStock: formatQuantity(safetyStock), maxStock: maxStock === null ? null : formatQuantity(maxStock), rotationPolicy, active,
            fields: Object.keys(input).filter((key) => key !== 'version'),
          }, occurredAt: isoNow(),
        });
      }
      return this.readProduct(context.tenantId, String(current.id));
    });
  }

  async createWarehouse(context: CatalogContext, input: CreateWarehouseInput): Promise<Warehouse> {
    return this.transaction(async () => {
      const code = input.code.trim().toUpperCase();
      const name = input.name.trim();
      const timezone = input.timezone.trim();
      if (!name || !timezone) throw new DomainError('INVALID_WAREHOUSE', 'Warehouse name and timezone are required.');
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
      } catch {
        throw new DomainError('INVALID_TIMEZONE', 'Use a valid IANA timezone such as Europe/Berlin.');
      }
      if (this.db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? AND code = ?').get(context.tenantId, code)) {
        throw new DomainError('WAREHOUSE_CODE_TAKEN', 'That warehouse code is already in use.', 409);
      }
      const id = randomUUID();
      this.db.prepare('INSERT INTO warehouses (id, tenant_id, code, name, timezone) VALUES (?, ?, ?, ?, ?)')
        .run(id, context.tenantId, code, name, timezone);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'warehouses.create',
        resourceType: 'warehouse', resourceId: id, details: { code, name, timezone }, occurredAt: isoNow(),
      });
      return { id, code, name, timezone };
    });
  }

  async createLocation(context: CatalogContext, input: CreateLocationInput): Promise<CatalogLocation> {
    return this.transaction(async () => {
      const code = input.code.trim().toUpperCase();
      const name = input.name.trim();
      if (!name) throw new DomainError('INVALID_LOCATION', 'Location name is required.');
      if (this.db.prepare('SELECT id FROM locations WHERE tenant_id = ? AND code = ?').get(context.tenantId, code)) {
        throw new DomainError('LOCATION_CODE_TAKEN', 'That location code is already in use.', 409);
      }
      const parentId = input.parentId ?? null;
      const parent = parentId
        ? this.validateLocationParent(context.tenantId, parentId, input.warehouseId)
        : undefined;
      if (parentId && !parent) throw new DomainError('LOCATION_PARENT_NOT_FOUND', 'The selected parent location was not found.', 404);
      const defaultWarehouse = input.warehouseId ? undefined
        : this.db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? ORDER BY code LIMIT 1').get(context.tenantId) as Row | undefined;
      const warehouseId = parent ? String(parent.warehouse_id) : input.warehouseId ?? String(defaultWarehouse?.id ?? '');
      if (!warehouseId) throw new DomainError('WAREHOUSE_NOT_FOUND', 'Create a warehouse before adding a location.', 409);
      const warehouseExists = this.db.prepare('SELECT 1 FROM warehouses WHERE tenant_id = ? AND id = ?')
        .get(context.tenantId, warehouseId);
      if (!warehouseExists) throw new DomainError('WAREHOUSE_NOT_FOUND', 'The selected warehouse was not found.', 404);
      const capacityCm3 = input.capacityCm3 === undefined ? null : validatedCm3(input.capacityCm3, 'Location capacity');
      if (capacityCm3 !== null && !STOCK_LOCATION_KINDS.has(input.kind)) {
        throw new DomainError('LOCATION_CAPACITY_KIND_NOT_ALLOWED', 'Only operational stock locations can have a capacity.', 409);
      }
      const id = randomUUID();
      this.db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id, active, version, capacity_cm3)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?)`)
        .run(id, context.tenantId, warehouseId, code, name, input.kind, parentId, capacityCm3);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'locations.create',
        resourceType: 'location', resourceId: id, details: { code, kind: input.kind, warehouseId, parentId, capacityCm3 }, occurredAt: isoNow(),
      });
      return this.readLocation(context.tenantId, id);
    });
  }

  async updateLocation(context: CatalogContext, locationId: string, input: UpdateLocationInput): Promise<CatalogLocation> {
    return this.transaction(async () => {
      const current = this.db.prepare(`SELECT id, code, name, kind, warehouse_id, parent_id, active, version, capacity_cm3,
          EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id) AS has_children
        FROM locations
        WHERE tenant_id = ? AND id = ?`).get(context.tenantId, locationId) as Row | undefined;
      if (!current) throw new DomainError('LOCATION_NOT_FOUND', 'Location was not found.', 404);
      if (Number(current.version) !== input.version) throw new DomainError('CATALOG_VERSION_CONFLICT', 'This location changed. Reload it before saving.', 409);
      const name = input.name === undefined ? String(current.name) : input.name.trim();
      if (!name) throw new DomainError('INVALID_LOCATION', 'Location name is required.');
      const active = input.active ?? Number(current.active) === 1;
      const currentCapacity = current.capacity_cm3 === null ? null : Number(current.capacity_cm3);
      const capacityCm3 = input.capacityCm3 === undefined ? currentCapacity
        : input.capacityCm3 === null ? null : validatedCm3(input.capacityCm3, 'Location capacity');
      if (capacityCm3 !== currentCapacity && capacityCm3 !== null) {
        if (!STOCK_LOCATION_KINDS.has(String(current.kind))) {
          throw new DomainError('LOCATION_CAPACITY_KIND_NOT_ALLOWED', 'Only operational stock locations can have a capacity.', 409);
        }
        if (Number(current.has_children) > 0) {
          throw new DomainError('LOCATION_CAPACITY_REQUIRES_LEAF', 'Capacity can only be set on a leaf location.', 409);
        }
        this.assertLocationCapacityFitsCurrent(context.tenantId, String(current.id), capacityCm3);
      }
      const parentId = input.parentId === undefined
        ? (current.parent_id === null ? null : String(current.parent_id)) : input.parentId;
      if (parentId !== null && parentId !== current.parent_id) {
        const parent = this.validateLocationParent(context.tenantId, parentId, String(current.warehouse_id), String(current.id));
        if (!parent) throw new DomainError('LOCATION_PARENT_NOT_FOUND', 'The selected parent location was not found.', 404);
      }
      if (!active && Number(current.active) === 1) {
        const stock = this.db.prepare(`SELECT COALESCE(SUM(on_hand_milli), 0) AS quantity FROM stock_balances
          WHERE tenant_id = ? AND location_id = ?`).get(context.tenantId, String(current.id)) as Row;
        if (Number(stock.quantity) > 0) throw new DomainError('LOCATION_HAS_STOCK', 'Move or ship this location’s remaining stock before deactivating it.', 409);
        const children = this.db.prepare('SELECT COUNT(*) AS count FROM locations WHERE tenant_id = ? AND parent_id = ? AND active = 1')
          .get(context.tenantId, String(current.id)) as Row;
        if (Number(children.count) > 0) throw new DomainError('LOCATION_HAS_ACTIVE_CHILDREN', 'Deactivate or move this location’s active child locations first.', 409);
        if (current.kind === 'receiving' || current.kind === 'shipping') {
          const count = this.db.prepare(`SELECT COUNT(*) AS count FROM locations WHERE tenant_id = ? AND kind = ? AND active = 1`)
            .get(context.tenantId, String(current.kind)) as Row;
          if (Number(count.count) <= 1) throw new DomainError('LAST_REQUIRED_LOCATION', `Keep at least one active ${String(current.kind)} location.`, 409);
        }
      }
      const changed = name !== current.name || Number(active) !== Number(current.active) || parentId !== current.parent_id
        || capacityCm3 !== currentCapacity;
      if (changed) {
        this.db.prepare(`UPDATE locations SET name = ?, parent_id = ?, active = ?, capacity_cm3 = ?, version = version + 1
          WHERE tenant_id = ? AND id = ? AND version = ?`)
          .run(name, parentId, Number(active), capacityCm3, context.tenantId, String(current.id), input.version);
        await this.auditEvents.append({
          tenantId: context.tenantId, actorId: context.actorId, action: 'locations.update',
          resourceType: 'location', resourceId: String(current.id),
          details: {
            code: String(current.code), kind: String(current.kind), name, active, parentId, capacityCm3,
            fields: Object.keys(input).filter((key) => key !== 'version'),
          }, occurredAt: isoNow(),
        });
      }
      return this.readLocation(context.tenantId, String(current.id));
    });
  }

  private readProduct(tenantId: string, productId: string): CatalogProduct {
    const row = this.db.prepare(`SELECT id, sku, name, category, uom, barcode, internal_barcode, tags_json, unit_volume_cm3, sale_price_minor, tax_rate_bps, tax_profile, tracking_mode, rotation_policy, reorder_point_milli, safety_stock_milli, max_stock_milli, active, version FROM products
      WHERE tenant_id = ? AND id = ?`).get(tenantId, productId) as Row | undefined;
    if (!row) throw new DomainError('PRODUCT_NOT_FOUND', 'Product was not found.', 404);
    return productFromRow(row);
  }

  private assertBarcodeAvailable(tenantId: string, barcode: string | null, exceptProductId?: string): void {
    if (!barcode) return;
    const duplicate = this.db.prepare(`SELECT id FROM products WHERE tenant_id = ? AND barcode = ? AND (? IS NULL OR id <> ?)`)
      .get(tenantId, barcode, exceptProductId ?? null, exceptProductId ?? null);
    if (duplicate) throw new DomainError('BARCODE_TAKEN', 'That barcode is already assigned to another product.', 409);
  }

  private assertInternalBarcodeAvailable(tenantId: string, barcode: string | null, exceptProductId?: string): void {
    if (!barcode) return;
    const duplicate = this.db.prepare(`SELECT id FROM products WHERE tenant_id = ? AND internal_barcode = ? AND (? IS NULL OR id <> ?)`)
      .get(tenantId, barcode, exceptProductId ?? null, exceptProductId ?? null);
    if (duplicate) throw new DomainError('INTERNAL_BARCODE_TAKEN', 'That Squirrel internal barcode is already assigned to another product.', 409);
  }

  private locationStockVolumeMilli(tenantId: string, locationId: string, productOverride?: { id: string; unitVolumeCm3: number | null }): bigint {
    const balances = this.db.prepare(`SELECT balances.product_id, balances.on_hand_milli, products.unit_volume_cm3
      FROM stock_balances balances JOIN products ON products.tenant_id = balances.tenant_id AND products.id = balances.product_id
      WHERE balances.tenant_id = ? AND balances.location_id = ? AND balances.on_hand_milli > 0`)
      .all(tenantId, locationId) as Row[];
    let usedVolumeMilliCm3 = 0n;
    for (const balance of balances) {
      const productId = String(balance.product_id);
      const unitVolume = productOverride?.id === productId
        ? productOverride.unitVolumeCm3
        : balance.unit_volume_cm3 === null ? null : Number(balance.unit_volume_cm3);
      if (unitVolume === null) {
        throw new DomainError('LOCATION_CAPACITY_UNKNOWN_STOCK_VOLUME', 'Set a unit volume for every stocked product before limiting this location.', 409);
      }
      usedVolumeMilliCm3 += BigInt(Number(balance.on_hand_milli)) * BigInt(unitVolume);
    }
    return usedVolumeMilliCm3;
  }

  private assertLocationCapacityFitsCurrent(tenantId: string, locationId: string, capacityCm3: number): void {
    const used = this.locationStockVolumeMilli(tenantId, locationId);
    if (used > BigInt(capacityCm3) * 1000n) {
      throw new DomainError('LOCATION_CAPACITY_BELOW_STOCK', 'The capacity cannot be lower than the current stock volume.', 409);
    }
  }

  private assertProductVolumeChangeFits(tenantId: string, productId: string, unitVolumeCm3: number | null): void {
    const locations = this.db.prepare(`SELECT DISTINCT locations.id, locations.capacity_cm3 FROM locations
      JOIN stock_balances ON stock_balances.tenant_id = locations.tenant_id AND stock_balances.location_id = locations.id
      WHERE locations.tenant_id = ? AND locations.capacity_cm3 IS NOT NULL
        AND stock_balances.product_id = ? AND stock_balances.on_hand_milli > 0`)
      .all(tenantId, productId) as Row[];
    for (const location of locations) {
      const used = this.locationStockVolumeMilli(tenantId, String(location.id), { id: productId, unitVolumeCm3 });
      const capacity = Number(location.capacity_cm3);
      if (used > BigInt(capacity) * 1000n) {
        throw new DomainError('PRODUCT_VOLUME_EXCEEDS_LOCATION_CAPACITY', 'This volume would exceed a capacity-controlled location containing the product.', 409);
      }
    }
  }

  private readLocation(tenantId: string, locationId: string): CatalogLocation {
    const row = this.readLocations(tenantId, false).find((item) => String(item.id) === locationId);
    if (!row) throw new DomainError('LOCATION_NOT_FOUND', 'Location was not found.', 404);
    return locationFromRow(row);
  }

  private readLocations(tenantId: string, activeOnly: boolean): Row[] {
    return this.db.prepare(`WITH RECURSIVE location_paths(id, tenant_id, path, depth, ancestry) AS (
        SELECT id, tenant_id, code, 0, '/' || id || '/' FROM locations WHERE tenant_id = ? AND parent_id IS NULL
        UNION ALL
        SELECT child.id, child.tenant_id, location_paths.path || ' / ' || child.code,
          location_paths.depth + 1, location_paths.ancestry || child.id || '/'
        FROM locations child JOIN location_paths
          ON child.tenant_id = location_paths.tenant_id AND child.parent_id = location_paths.id
        WHERE instr(location_paths.ancestry, '/' || child.id || '/') = 0
      )
      SELECT location.id, location.tenant_id, location.warehouse_id, location.code, location.name, location.kind,
        location.parent_id, location.active, location.version, location.capacity_cm3, location_paths.path, location_paths.depth,
        warehouses.code AS warehouse_code,
        (SELECT COUNT(*) FROM locations child WHERE child.tenant_id = location.tenant_id AND child.parent_id = location.id) AS child_count
      FROM locations location JOIN warehouses ON warehouses.tenant_id = location.tenant_id AND warehouses.id = location.warehouse_id
      JOIN location_paths
        ON location_paths.tenant_id = location.tenant_id AND location_paths.id = location.id
      WHERE location.tenant_id = ? AND (? = 0 OR location.active = 1)
      ORDER BY location_paths.path`).all(tenantId, tenantId, Number(activeOnly)) as Row[];
  }

  private validateLocationParent(tenantId: string, parentId: string, warehouseId?: string, locationId?: string): Row | undefined {
    const parent = this.db.prepare(`SELECT id, warehouse_id, kind, active, capacity_cm3 FROM locations WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, parentId) as Row | undefined;
    if (!parent) return undefined;
    if (locationId) {
      const cycle = this.db.prepare(`WITH RECURSIVE descendants(id) AS (
          SELECT id FROM locations WHERE tenant_id = ? AND parent_id = ?
          UNION
          SELECT child.id FROM locations child JOIN descendants ON child.parent_id = descendants.id
          WHERE child.tenant_id = ?
        )
        SELECT 1 FROM descendants WHERE id = ? LIMIT 1`)
        .get(tenantId, locationId, tenantId, parentId);
      if (parentId === locationId || cycle) throw new DomainError('LOCATION_PARENT_CYCLE', 'A location cannot be nested inside itself or one of its descendants.', 409);
    }
    if (Number(parent.active) !== 1) throw new DomainError('LOCATION_PARENT_INACTIVE', 'An inactive location cannot contain child locations.', 409);
    if (parent.capacity_cm3 !== null) throw new DomainError('LOCATION_HAS_CAPACITY', 'Clear a leaf location capacity before adding child locations beneath it.', 409);
    if (!['storage', 'pick-face', 'quarantine', 'zone', 'aisle', 'rack'].includes(String(parent.kind))) {
      throw new DomainError('LOCATION_PARENT_KIND_NOT_ALLOWED', 'Only storage, pick-face, quarantine, zone, aisle or rack locations can contain child locations.', 409);
    }
    if (warehouseId && String(parent.warehouse_id) !== warehouseId) {
      throw new DomainError('LOCATION_PARENT_WAREHOUSE_MISMATCH', 'Parent and child locations must belong to the same warehouse.', 409);
    }
    const occupied = this.db.prepare(`SELECT COALESCE(SUM(on_hand_milli), 0) AS on_hand,
        COALESCE(SUM(reserved_milli), 0) AS reserved
      FROM stock_balances WHERE tenant_id = ? AND location_id = ?`)
      .get(tenantId, parentId) as Row;
    if (Number(occupied.on_hand) > 0 || Number(occupied.reserved) > 0) {
      throw new DomainError('LOCATION_PARENT_HAS_STOCK', 'Move all stock out of a location before adding child locations beneath it.', 409);
    }
    return parent;
  }

  private async transaction<T>(work: () => T | Promise<T>): Promise<T> {
    return sqliteTransaction(this.db, work);
  }
}
