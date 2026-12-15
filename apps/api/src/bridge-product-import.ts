import type { CreateProductInput, ProductListItem } from './catalog-repository.ts';
import {importNameCheck} from './product-names.ts';
import { normalizeProductTags, parseStockTarget } from './catalog-repository.ts';

export type ProductImportFormat = 'csv' | 'json';
export type ProductImportRow = { rowNumber: number; input?: CreateProductInput; issues: string[] };
export type ProductImportParseResult = { rows: ProductImportRow[]; fileIssues: string[] };

const MAX_SOURCE_CHARS = 120_000;
const MAX_IMPORT_ROWS = 500;
const MAX_VOLUME_CM3 = 9_000_000_000_000;
const REQUIRED_FIELDS = ['sku', 'name', 'category', 'uom', 'reorderPoint'] as const;
const ALLOWED_FIELDS = new Set(['sku', 'name', 'category', 'uom', 'reorderPoint', 'safetyStock', 'maxStock', 'rotationPolicy', 'barcode', 'tags', 'unitVolumeCm3']);
const CSV_FIELD_ALIASES = new Map([
  ['sku', 'sku'], ['name', 'name'], ['category', 'category'], ['uom', 'uom'],
  ['reorderpoint', 'reorderPoint'], ['safetystock', 'safetyStock'], ['maxstock', 'maxStock'], ['rotationpolicy', 'rotationPolicy'], ['barcode', 'barcode'], ['tags', 'tags'], ['unitvolumecm3', 'unitVolumeCm3'],
]);

type CsvRecord = { cells: string[]; rowNumber: number };

function parseCsvRecords(source: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let quoteClosed = false;
  let line = 1;
  let recordLine = 1;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? '';
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
        quoteClosed = true;
      } else {
        cell += character;
        if (character === '\n') line += 1;
      }
      continue;
    }
    if (quoteClosed && character !== ',' && character !== '\r' && character !== '\n') {
      throw new Error(`Unexpected character after a quoted CSV value on line ${line}.`);
    }
    if (character === '"') {
      if (cell.length > 0) throw new Error(`Unexpected quote inside an unquoted CSV value on line ${line}.`);
      quoted = true;
      quoteClosed = false;
    } else if (character === ',') {
      cells.push(cell);
      cell = '';
      quoteClosed = false;
    } else if (character === '\r' || character === '\n') {
      cells.push(cell);
      records.push({ cells, rowNumber: recordLine });
      cells = [];
      cell = '';
      quoteClosed = false;
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      line += 1;
      recordLine = line;
    } else {
      cell += character;
      quoteClosed = false;
    }
  }
  if (quoted) throw new Error(`Unclosed quoted CSV value on line ${recordLine}.`);
  if (cell.length > 0 || cells.length > 0 || quoteClosed) {
    cells.push(cell);
    records.push({ cells, rowNumber: recordLine });
  }
  return records;
}

function fieldText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.trim();
}

function validateInput(record: Record<string, unknown>, rowNumber: number): ProductImportRow {
  const issues: string[] = [];
  for (const key of Object.keys(record)) {
    if (!ALLOWED_FIELDS.has(key)) issues.push(`${key}: unknown field.`);
  }
  const sku = fieldText(record.sku)?.toUpperCase();
  const name = fieldText(record.name);
  const category = fieldText(record.category);
  const uom = fieldText(record.uom);
  const reorderPoint = fieldText(record.reorderPoint);
  const safetyStock = fieldText(record.safetyStock) || undefined;
  const maxStock = fieldText(record.maxStock) || undefined;
  const rawRotationPolicy = record.rotationPolicy;
  const rotationPolicy = fieldText(rawRotationPolicy)?.toLowerCase();
  if (rawRotationPolicy !== undefined && rawRotationPolicy !== null && typeof rawRotationPolicy !== 'string') {
    issues.push('rotationPolicy: choose fefo, fifo or lifo.');
  } else if (rotationPolicy !== undefined && !['fefo', 'fifo', 'lifo'].includes(rotationPolicy)) {
    issues.push('rotationPolicy: choose fefo, fifo or lifo.');
  }
  if (!sku) issues.push('sku: required text value.');
  else if (sku.length > 48 || !/^[A-Z0-9][A-Z0-9._/-]*$/.test(sku)) issues.push('sku: use 1–48 letters, digits, dot, underscore, slash or hyphen; start with a letter or digit.');
  if (!name) issues.push('name: required text value.');
  else if (name.length > 120) issues.push('name: maximum 120 characters.');
  if (!category) issues.push('category: required text value.');
  else if (category.length > 80) issues.push('category: maximum 80 characters.');
  if (!uom) issues.push('uom: required text value.');
  else if (uom.length > 16 || !/^[A-Za-z0-9._-]+$/.test(uom)) issues.push('uom: use up to 16 letters, digits, dot, underscore or hyphen.');
  if (!reorderPoint) issues.push('reorderPoint: required decimal value.');
  else if (reorderPoint.length > 32 || !/^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/.test(reorderPoint)) issues.push('reorderPoint: use a non-negative number with up to 3 decimal places.');
  else {
    const [whole = '0', fraction = ''] = reorderPoint.split('.');
    const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
    if (!Number.isSafeInteger(milli) || milli > 9_000_000_000_000) issues.push('reorderPoint: value is outside the supported range.');
  }
  if (safetyStock !== undefined) {
    if (safetyStock.length > 32 || !/^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/.test(safetyStock)) issues.push('safetyStock: use a non-negative number with up to 3 decimal places.');
    else {
      const [whole = '0', fraction = ''] = safetyStock.split('.');
      const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
      if (!Number.isSafeInteger(milli) || milli > 9_000_000_000_000) issues.push('safetyStock: value is outside the supported range.');
    }
  }
  if (record.maxStock !== undefined && record.maxStock !== null && typeof record.maxStock !== 'string') {
    issues.push('maxStock: use a non-negative number with up to 3 decimal places, or leave it empty.');
  } else if (maxStock !== undefined && (maxStock.length > 32 || !/^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/.test(maxStock))) {
    issues.push('maxStock: use a non-negative number with up to 3 decimal places.');
  } else if (maxStock !== undefined) {
    const [whole = '0', fraction = ''] = maxStock.split('.');
    const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
    if (!Number.isSafeInteger(milli) || milli > 9_000_000_000_000) issues.push('maxStock: value is outside the supported range.');
  }
  if (reorderPoint && !issues.some((issue) => issue.startsWith('reorderPoint:') || issue.startsWith('safetyStock:') || issue.startsWith('maxStock:'))) {
    try { parseStockTarget(reorderPoint, safetyStock ?? '0'); }
    catch { issues.push('safetyStock: reorder point plus safety stock exceeds the supported target range.'); }
    if (maxStock !== undefined && !issues.some((issue) => issue.startsWith('safetyStock:'))) {
      try { parseStockTarget(reorderPoint, safetyStock ?? '0', maxStock); }
      catch { issues.push('maxStock: must be at least reorderPoint plus safetyStock, within the supported target range.'); }
    }
  }
  const barcodeValue = record.barcode;
  const barcode = barcodeValue === undefined || barcodeValue === null ? undefined : fieldText(barcodeValue);
  if (barcodeValue !== undefined && barcodeValue !== null && barcode === undefined) issues.push('barcode: expected text.');
  else if (barcode && barcode.length > 80) issues.push('barcode: maximum 80 characters.');

  let tags: string[] | undefined;
  if (record.tags !== undefined && record.tags !== null) {
    const rawTags = Array.isArray(record.tags)
      ? record.tags
      : typeof record.tags === 'string'
        ? record.tags === '' ? [] : record.tags.split('|')
        : null;
    if (rawTags === null) issues.push('tags: expected an array of text values or a pipe-separated CSV value.');
    else {
      try { tags = normalizeProductTags(rawTags); }
      catch (error) { issues.push(`tags: ${error instanceof Error ? error.message : 'invalid tags.'}`); }
    }
  }

  const rawVolume = record.unitVolumeCm3;
  let unitVolumeCm3: number | undefined;
  if (rawVolume !== undefined && rawVolume !== null && rawVolume !== '') {
    if (typeof rawVolume === 'number' && Number.isSafeInteger(rawVolume)) unitVolumeCm3 = rawVolume;
    else if (typeof rawVolume === 'string' && /^\d+$/.test(rawVolume.trim())) unitVolumeCm3 = Number(rawVolume.trim());
    else issues.push('unitVolumeCm3: use a positive whole number of cubic centimetres.');
    if (unitVolumeCm3 !== undefined && (!Number.isSafeInteger(unitVolumeCm3) || unitVolumeCm3 <= 0 || unitVolumeCm3 > MAX_VOLUME_CM3)) {
      issues.push('unitVolumeCm3: value must be between 1 and 9,000,000,000,000.');
    }
  }
  if (issues.length > 0 || !sku || !name || !category || !uom || !reorderPoint) return { rowNumber, issues };
  return {
    rowNumber,
    input: { sku, name, category, uom, reorderPoint, ...(safetyStock ? { safetyStock } : {}), ...(maxStock ? { maxStock } : {}), ...(rotationPolicy ? { rotationPolicy: rotationPolicy as 'fefo' | 'fifo' | 'lifo' } : {}), ...(barcode ? { barcode } : {}), ...(tags === undefined ? {} : { tags }), ...(unitVolumeCm3 === undefined ? {} : { unitVolumeCm3 }) },
    issues,
  };
}

function csvRows(source: string): ProductImportParseResult {
  let records: CsvRecord[];
  try {
    records = parseCsvRecords(source.replace(/^\uFEFF/, ''));
  } catch (error) {
    return { rows: [], fileIssues: [error instanceof Error ? error.message : 'CSV could not be parsed.'] };
  }
  if (records.length === 0) return { rows: [], fileIssues: ['CSV is empty. Add a header row and at least one product.'] };
  const headers: Array<string | null> = [];
  const seen = new Set<string>();
  const fileIssues: string[] = [];
  for (const raw of records[0]?.cells ?? []) {
    const normalized = CSV_FIELD_ALIASES.get(raw.trim().toLowerCase().replace(/[ _-]/g, ''));
    if (!normalized) {
      fileIssues.push(`Unknown CSV column “${raw.trim().slice(0, 60)}”.`);
      headers.push(null);
    } else if (seen.has(normalized)) {
      fileIssues.push(`CSV column “${raw.trim()}” is mapped more than once.`);
      headers.push(null);
    } else {
      seen.add(normalized);
      headers.push(normalized);
    }
  }
  for (const field of REQUIRED_FIELDS) if (!seen.has(field)) fileIssues.push(`CSV is missing required column “${field}”.`);
  const dataRecords = records.slice(1);
  if (dataRecords.length > MAX_IMPORT_ROWS) return { rows: [], fileIssues: [...fileIssues, `CSV may contain at most ${MAX_IMPORT_ROWS} product rows.`] };
  const rows = dataRecords.map(({ cells, rowNumber }): ProductImportRow => {
    const record: Record<string, unknown> = {};
    const issues: string[] = [];
    if (cells.length !== headers.length) issues.push(`row: expected ${headers.length} columns, found ${cells.length}.`);
    headers.forEach((header, index) => {
      if (header) record[header] = cells[index] ?? '';
    });
    const validated = validateInput(record, rowNumber);
    return { ...validated, issues: [...issues, ...validated.issues] };
  });
  return { rows, fileIssues };
}

export function parseProductImport(format: ProductImportFormat, source: string): ProductImportParseResult {
  if (source.length === 0) return { rows: [], fileIssues: ['Import content is empty.'] };
  if (source.length > MAX_SOURCE_CHARS) return { rows: [], fileIssues: [`Import content may not exceed ${MAX_SOURCE_CHARS} characters.`] };
  if (format === 'csv') return csvRows(source);
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return { rows: [], fileIssues: ['JSON is invalid. Expected an array of product objects.'] };
  }
  if (!Array.isArray(value)) return { rows: [], fileIssues: ['JSON must be an array of product objects.'] };
  if (value.length > MAX_IMPORT_ROWS) return { rows: [], fileIssues: [`JSON may contain at most ${MAX_IMPORT_ROWS} product rows.`] };
  if (value.length === 0) return { rows: [], fileIssues: ['JSON array is empty. Add at least one product.'] };
  return {
    rows: value.map((item, index) => item && typeof item === 'object' && !Array.isArray(item)
      ? validateInput(item as Record<string, unknown>, index + 1)
      : { rowNumber: index + 1, issues: ['row: expected a product object.'] }),
    fileIssues: [],
  };
}

export function appendCatalogConflicts(
  rows: ProductImportRow[],
  existingProducts: Array<{ sku: string; name:string; barcode: string | null }>,
  allowDuplicates=true,
): ProductImportRow[] {
  const checkName=allowDuplicates?null:importNameCheck(existingProducts);
  const existingSkus = new Set(existingProducts.map((product) => product.sku.toUpperCase()));
  const existingBarcodes = new Set(existingProducts.flatMap((product) => product.barcode ? [product.barcode] : []));
  const seenSkus = new Map<string, number>();
  const seenBarcodes = new Map<string, number>();
  return rows.map((row) => {
    if (!row.input) return row;
    const issues = [...row.issues];
    const nameIssue=checkName?.(row.input.name,row.rowNumber);
    if(nameIssue)issues.push(nameIssue);
    const sku = row.input.sku.toUpperCase();
    if (existingSkus.has(sku)) issues.push('sku: already exists in the catalog.');
    const firstSkuRow = seenSkus.get(sku);
    if (firstSkuRow !== undefined) issues.push(`sku: duplicates row ${firstSkuRow}.`);
    else seenSkus.set(sku, row.rowNumber);
    if (row.input.barcode) {
      if (existingBarcodes.has(row.input.barcode)) issues.push('barcode: already belongs to a catalog product.');
      const firstBarcodeRow = seenBarcodes.get(row.input.barcode);
      if (firstBarcodeRow !== undefined) issues.push(`barcode: duplicates row ${firstBarcodeRow}.`);
      else seenBarcodes.set(row.input.barcode, row.rowNumber);
    }
    return { ...row, issues };
  });
}

function csvSafe(value: string): string {
  const safe = /^[\t\r\n ]*[=+\-@]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function exportProductsCsv(products: ProductListItem[], formatQuantity: (milli: number) => string): string {
  const header = ['sku', 'name', 'category', 'uom', 'reorderPoint', 'safetyStock', 'maxStock', 'rotationPolicy', 'barcode', 'tags', 'unitVolumeCm3'];
  const rows = products.map((product) => [
    product.sku, product.name, product.category, product.uom, formatQuantity(product.reorder_point_milli),
    formatQuantity(product.safety_stock_milli), product.max_stock_milli === null ? '' : formatQuantity(product.max_stock_milli), product.rotation_policy, product.barcode ?? '', product.tags.join('|'), product.unit_volume_cm3 === null ? '' : String(product.unit_volume_cm3),
  ]);
  return [header, ...rows].map((row) => row.map(csvSafe).join(',')).join('\r\n') + '\r\n';
}

export function exportProductsJson(products: ProductListItem[], formatQuantity: (milli: number) => string) {
  return products.map((product) => ({
    sku: product.sku,
    name: product.name,
    category: product.category,
    uom: product.uom,
    reorderPoint: formatQuantity(product.reorder_point_milli),
    safetyStock: formatQuantity(product.safety_stock_milli),
    ...(product.max_stock_milli === null ? {} : { maxStock: formatQuantity(product.max_stock_milli) }),
    rotationPolicy: product.rotation_policy,
    ...(product.barcode ? { barcode: product.barcode } : {}),
    tags: product.tags,
    ...(product.unit_volume_cm3 === null ? {} : { unitVolumeCm3: product.unit_volume_cm3 }),
  }));
}
