import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportProductsCsv, exportProductsJson, parseProductImport } from '../apps/api/src/bridge-product-import.ts';

test('product CSV and JSON imports preserve min/max planning, rotation policy and normalized product tags', () => {
  const csv = parseProductImport('csv', 'sku,name,category,uom,reorderPoint,safetyStock,maxStock,rotationPolicy,tags\nTAG-01,Tagged item,Handling,pcs,1,2.5,10,fifo,fragile|keep dry\n');
  assert.deepEqual(csv.fileIssues, []);
  assert.equal(csv.rows[0].input.safetyStock, '2.5');
  assert.equal(csv.rows[0].input.maxStock, '10');
  assert.equal(csv.rows[0].input.rotationPolicy, 'fifo');
  assert.deepEqual(csv.rows[0].input.tags, ['fragile', 'keep dry']);

  const json = parseProductImport('json', JSON.stringify([{
    sku: 'TAG-02', name: 'Another tagged item', category: 'Handling', uom: 'pcs', reorderPoint: '0', safetyStock: '1.25', maxStock: '4.5', rotationPolicy: 'LIFO', tags: ['  Keep dry ', 'fragile', 'FRAGILE'],
  }]));
  assert.deepEqual(json.fileIssues, []);
  assert.equal(json.rows[0].input.safetyStock, '1.25');
  assert.equal(json.rows[0].input.maxStock, '4.5');
  assert.equal(json.rows[0].input.rotationPolicy, 'lifo');
  assert.deepEqual(json.rows[0].input.tags, ['Keep dry', 'fragile']);
});

test('product import rejects a combined reorder target outside the supported range', () => {
  const parsed = parseProductImport('json', JSON.stringify([{
    sku: 'TAG-05', name: 'Too large target', category: 'Handling', uom: 'pcs',
    reorderPoint: '9000000000', safetyStock: '0.001',
  }]));
  assert.match(parsed.rows[0].issues.join(' '), /safetyStock: reorder point plus safety stock/);
});

test('product import rejects a maximum below the reorder point and safety stock', () => {
  const parsed = parseProductImport('json', JSON.stringify([{
    sku: 'TAG-07', name: 'Invalid max', category: 'Handling', uom: 'pcs',
    reorderPoint: '10', safetyStock: '2', maxStock: '11.999',
  }]));
  assert.match(parsed.rows[0].issues.join(' '), /maxStock: must be at least/);
});

test('product import rejects malformed or over-limit tag lists', () => {
  const comma = parseProductImport('json', JSON.stringify([{
    sku: 'TAG-03', name: 'Bad tag', category: 'Handling', uom: 'pcs', reorderPoint: '0', tags: ['not,valid'],
  }]));
  assert.match(comma.rows[0].issues.join(' '), /tags:/);

  const tooMany = parseProductImport('json', JSON.stringify([{
    sku: 'TAG-04', name: 'Too many tags', category: 'Handling', uom: 'pcs', reorderPoint: '0',
    tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`),
  }]));
  assert.match(tooMany.rows[0].issues.join(' '), /tags:/);
});

test('product import rejects an unknown lot rotation policy', () => {
  const parsed = parseProductImport('json', JSON.stringify([{
    sku: 'TAG-06', name: 'Invalid rotation', category: 'Handling', uom: 'pcs', reorderPoint: '0', rotationPolicy: 'random',
  }]));
  assert.match(parsed.rows[0].issues.join(' '), /rotationPolicy:/);
});

test('product CSV and JSON exports include tags in round-trip-friendly forms', () => {
  const product = {
    id: 'product-tag', sku: 'TAG-01', name: 'Tagged item', category: 'Handling', uom: 'pcs', barcode: null,
    internalBarcode: null, tags: ['fragile', 'keep dry'], unit_volume_cm3: null, sale_price_minor: null,
    tax_rate_bps: null, tracking_mode: 'lot', rotation_policy: 'lifo', reorder_point_milli: 0, safety_stock_milli: 2500, max_stock_milli: null,
  };
  const csv = exportProductsCsv([product], (milli) => String(milli / 1000));
  assert.equal(csv, 'sku,name,category,uom,reorderPoint,safetyStock,maxStock,rotationPolicy,barcode,tags,unitVolumeCm3\r\nTAG-01,Tagged item,Handling,pcs,0,2.5,,lifo,,fragile|keep dry,\r\n');
  assert.deepEqual(exportProductsJson([product], (milli) => String(milli / 1000))[0].tags, ['fragile', 'keep dry']);
  assert.equal(exportProductsJson([product], (milli) => String(milli / 1000))[0].safetyStock, '2.5');
  assert.equal(exportProductsJson([product], (milli) => String(milli / 1000))[0].rotationPolicy, 'lifo');
});
