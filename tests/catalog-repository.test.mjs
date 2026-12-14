import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatabase, DEMO_TENANT_ID } from '../packages/db/src/index.ts';
import { SqliteCatalogRepository } from '../apps/api/src/catalog-repository.ts';

test('catalog repository rolls product and location writes back when audit writing fails', async () => {
  const db = createDatabase(':memory:');
  try {
    const auditFailure = new Error('audit writer unavailable');
    const repository = new SqliteCatalogRepository(db, { append: async () => { throw auditFailure; } });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' };

    await assert.rejects(repository.createProduct(context, {
      sku: 'catalog-atomic-product', name: 'Atomic product', category: 'Test', uom: 'pcs', reorderPoint: '1',
    }), (error) => error === auditFailure);
    await assert.rejects(repository.createLocation(context, {
      code: 'catalog-atomic-location', name: 'Atomic location', kind: 'storage',
    }), (error) => error === auditFailure);

    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'CATALOG-ATOMIC-PRODUCT').count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM locations WHERE tenant_id = ? AND code = ?')
      .get(DEMO_TENANT_ID, 'CATALOG-ATOMIC-LOCATION').count), 0);

    const productBefore = db.prepare('SELECT name, version FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'MOSS-001');
    const locationBefore = db.prepare('SELECT name, version FROM locations WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, 'loc-a01');
    await assert.rejects(repository.updateProduct(context, 'product-moss', {
      version: Number(productBefore.version), name: 'Should roll back',
    }), (error) => error === auditFailure);
    await assert.rejects(repository.updateLocation(context, 'loc-a01', {
      version: Number(locationBefore.version), name: 'Should roll back',
    }), (error) => error === auditFailure);
    assert.deepEqual(db.prepare('SELECT name, version FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'MOSS-001'), productBefore);
    assert.deepEqual(db.prepare('SELECT name, version FROM locations WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, 'loc-a01'), locationBefore);
  } finally {
    db.close();
  }
});

test('catalog repository scopes snapshots and edits to their supplied tenant', async () => {
  const db = createDatabase(':memory:');
  try {
    const tenantId = 'catalog-repository-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(tenantId, 'Other tenant', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    const repository = new SqliteCatalogRepository(db, { append: async () => {} });
    assert.deepEqual(await repository.getCatalog(tenantId), { warehouses: [], products: [], locations: [] });

    await assert.rejects(repository.updateProduct({ tenantId, actorId: 'other-admin' }, 'product-moss', {
      version: 1, name: 'Cross-tenant edit',
    }), (error) => error?.code === 'PRODUCT_NOT_FOUND');
    await assert.rejects(repository.updateLocation({ tenantId, actorId: 'other-admin' }, 'loc-a01', {
      version: 1, name: 'Cross-tenant edit',
    }), (error) => error?.code === 'LOCATION_NOT_FOUND');
    assert.equal((await repository.listProducts(tenantId)).length, 0);
    assert.equal((await repository.listLocations(tenantId)).length, 0);
    assert.equal(await repository.getLocationWarehouseId(tenantId, 'loc-a01'), null);
    assert.equal(await repository.getLocationWarehouseId(DEMO_TENANT_ID, 'loc-a01'), 'warehouse-main');
  } finally {
    db.close();
  }
});

test('catalog identity existence checks are tenant-scoped', async () => {
  const db = createDatabase(':memory:');
  try {
    const repository = new SqliteCatalogRepository(db, { append: async () => {} });
    assert.equal(await repository.productSkuExists(DEMO_TENANT_ID, 'MOSS-001'), true);
    assert.equal(await repository.productSkuExists(DEMO_TENANT_ID, 'missing-sku'), false);
    assert.equal(await repository.internalBarcodeExists(DEMO_TENANT_ID, 'SQ-0123456789ABCDEF'), false);

    const product = await repository.createProduct({ tenantId: DEMO_TENANT_ID, actorId: 'barcode-admin' }, {
      sku: 'LOOKUP-BARCODE', name: 'Lookup barcode', category: 'Test', uom: 'pcs', reorderPoint: '0',
      internalBarcode: 'SQ-0123456789ABCDEF',
    });
    assert.equal(await repository.internalBarcodeExists(DEMO_TENANT_ID, product.internalBarcode), true);

    const otherTenant = 'catalog-identity-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(otherTenant, 'Other tenant', 'en', 'Europe/Berlin', '2026-12-03T00:00:00.000Z');
    assert.equal(await repository.productSkuExists(otherTenant, 'MOSS-001'), false);
    assert.equal(await repository.internalBarcodeExists(otherTenant, product.internalBarcode), false);
  } finally {
    db.close();
  }
});

test('catalog product search is literal, bounded, tenant-scoped and excludes inactive products', async () => {
  const db = createDatabase(':memory:');
  try {
    const repository = new SqliteCatalogRepository(db, { append: async () => {} });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'catalog-search-admin' };
    const product = await repository.createProduct(context, {
      sku: 'SEARCH-001', name: 'Search needle item', category: 'Searchable goods', uom: 'pcs', reorderPoint: '0',
      barcode: 'MFG-SEARCH-42', internalBarcode: 'SQ-AAAAAAAAAAAAAAAA',
    });

    assert.deepEqual(await repository.searchProducts(DEMO_TENANT_ID, 'NEEDLE'), [{
      sku: product.sku, name: product.name, category: product.category, uom: product.uom,
    }]);
    assert.equal((await repository.searchProducts(DEMO_TENANT_ID, 'MFG-SEARCH-42'))[0]?.sku, product.sku);
    assert.equal((await repository.searchProducts(DEMO_TENANT_ID, product.internalBarcode))[0]?.sku, product.sku);
    assert.deepEqual(await repository.searchProducts(DEMO_TENANT_ID, '%'), []);
    assert.deepEqual(await repository.searchProducts('unknown-tenant', 'needle'), []);
    assert.deepEqual(await repository.searchProducts(DEMO_TENANT_ID, 'needle', 21), []);

    await repository.updateProduct(context, product.id, { version: product.version, active: false });
    assert.deepEqual(await repository.searchProducts(DEMO_TENANT_ID, 'needle'), []);
  } finally {
    db.close();
  }
});

test('locations support same-warehouse hierarchy, return paths and keep containers out of operational choices', async () => {
  const db = createDatabase(':memory:');
  try {
    const repository = new SqliteCatalogRepository(db, { append: async () => {} });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'demo-admin' };
    const root = await repository.createLocation(context, { code: 'ZONE-A', name: 'Zone A', kind: 'storage' });
    const aisle = await repository.createLocation(context, {
      code: 'AISLE-01', name: 'Aisle 01', kind: 'storage', parentId: root.id,
    });
    const bin = await repository.createLocation(context, {
      code: 'BIN-01', name: 'Bin 01', kind: 'pick-face', parentId: aisle.id,
    });

    const catalog = await repository.getCatalog(DEMO_TENANT_ID);
    assert.equal(catalog.locations.find((item) => item.id === root.id)?.path, 'ZONE-A');
    assert.equal(catalog.locations.find((item) => item.id === aisle.id)?.path, 'ZONE-A / AISLE-01');
    assert.equal(catalog.locations.find((item) => item.id === bin.id)?.path, 'ZONE-A / AISLE-01 / BIN-01');
    assert.equal(catalog.locations.find((item) => item.id === root.id)?.hasChildren, true);
    const operational = await repository.listLocations(DEMO_TENANT_ID);
    assert.equal(operational.some((item) => item.id === root.id || item.id === aisle.id), false);
    assert.equal(operational.some((item) => item.id === bin.id), true);

    await assert.rejects(repository.updateLocation(context, root.id, { version: root.version, parentId: bin.id }),
      (error) => error?.code === 'LOCATION_PARENT_CYCLE');
    await assert.rejects(repository.updateLocation(context, root.id, { version: root.version, active: false }),
      (error) => error?.code === 'LOCATION_HAS_ACTIVE_CHILDREN');
    await assert.rejects(repository.createLocation(context, {
      code: 'UNDER-OCCUPIED', name: 'Invalid child', kind: 'storage', parentId: 'loc-a01',
    }), (error) => error?.code === 'LOCATION_PARENT_HAS_STOCK');
    await assert.rejects(repository.createLocation(context, {
      code: 'UNDER-RECEIVING', name: 'Invalid child', kind: 'storage', parentId: 'loc-receiving',
    }), (error) => error?.code === 'LOCATION_PARENT_KIND_NOT_ALLOWED');
  } finally {
    db.close();
  }
});

test('location hierarchy rejects parent links across warehouses', async () => {
  const db = createDatabase(':memory:');
  try {
    const tenantId = DEMO_TENANT_ID;
    db.prepare('INSERT INTO warehouses (id, tenant_id, code, name, timezone) VALUES (?, ?, ?, ?, ?)')
      .run('warehouse-other', tenantId, 'WH-OTHER', 'Other warehouse', 'Europe/Berlin');
    db.prepare(`INSERT INTO locations (id, tenant_id, warehouse_id, code, name, kind, parent_id)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`)
      .run('loc-other-parent', tenantId, 'warehouse-other', 'OTHER-A', 'Other A', 'storage');
    const repository = new SqliteCatalogRepository(db, { append: async () => {} });
    const context = { tenantId, actorId: 'demo-admin' };
    const child = await repository.createLocation(context, { code: 'MOVE-ME', name: 'Move me', kind: 'storage' });
    await assert.rejects(repository.updateLocation(context, child.id, {
      version: child.version, parentId: 'loc-other-parent',
    }), (error) => error?.code === 'LOCATION_PARENT_WAREHOUSE_MISMATCH');
  } finally {
    db.close();
  }
});

test('location capacity configuration respects current stock and product unit volume', async () => {
  const db = createDatabase(':memory:');
  try {
    const repository = new SqliteCatalogRepository(db, { append: async () => {} });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'capacity-admin' };
    const product = await repository.createProduct(context, {
      sku: 'CAPACITY-ITEM', name: 'Capacity item', category: 'Test', uom: 'each', reorderPoint: '0', unitVolumeCm3: 250,
    });
    const location = await repository.createLocation(context, {
      code: 'CAPACITY-BIN', name: 'Capacity bin', kind: 'storage', capacityCm3: 1_000,
    });
    assert.equal(product.unitVolumeCm3, 250);
    assert.equal(location.capacityCm3, 1_000);

    await assert.rejects(repository.createLocation(context, {
      code: 'CAPACITY-ZONE', name: 'Invalid capacity zone', kind: 'zone', capacityCm3: 5_000,
    }), (error) => error?.code === 'LOCATION_CAPACITY_KIND_NOT_ALLOWED');
    await assert.rejects(repository.createLocation(context, {
      code: 'CAPACITY-CHILD', name: 'Invalid child', kind: 'storage', parentId: location.id,
    }), (error) => error?.code === 'LOCATION_HAS_CAPACITY');

    db.prepare(`INSERT INTO stock_balances (tenant_id, product_id, location_id, on_hand_milli, reserved_milli, updated_at)
      VALUES (?, ?, ?, 3000, 0, ?)`)
      .run(DEMO_TENANT_ID, product.id, location.id, '2026-12-04T00:00:00.000Z');
    await assert.rejects(repository.updateLocation(context, location.id, { version: location.version, capacityCm3: 500 }),
      (error) => error?.code === 'LOCATION_CAPACITY_BELOW_STOCK');
    await assert.rejects(repository.updateProduct(context, product.id, { version: product.version, unitVolumeCm3: 400 }),
      (error) => error?.code === 'PRODUCT_VOLUME_EXCEEDS_LOCATION_CAPACITY');
    await assert.rejects(repository.updateProduct(context, product.id, { version: product.version, unitVolumeCm3: null }),
      (error) => error?.code === 'LOCATION_CAPACITY_UNKNOWN_STOCK_VOLUME');
  } finally {
    db.close();
  }
});

test('internal product barcodes are tenant-unique, separate from manufacturer barcodes and immutable', async () => {
  const db = createDatabase(':memory:');
  try {
    const repository = new SqliteCatalogRepository(db, { append: async () => {} });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'barcode-admin' };
    const internalBarcode = 'SQ-0123456789ABCDEF';
    const product = await repository.createProduct(context, {
      sku: 'INTERNAL-CODE-01', name: 'Tagged item', category: 'Test', uom: 'pcs', reorderPoint: '0',
      barcode: 'MANUFACTURER-123', internalBarcode,
    });

    assert.equal(product.barcode, 'MANUFACTURER-123');
    assert.equal(product.internalBarcode, internalBarcode);
    assert.equal((await repository.getProductBySku(DEMO_TENANT_ID, 'INTERNAL-CODE-01'))?.internalBarcode, internalBarcode);
    assert.equal((await repository.listProducts(DEMO_TENANT_ID)).find((item) => item.id === product.id)?.internalBarcode, internalBarcode);

    await assert.rejects(repository.createProduct(context, {
      sku: 'INTERNAL-CODE-02', name: 'Duplicate tag', category: 'Test', uom: 'pcs', reorderPoint: '0', internalBarcode,
    }), (error) => error?.code === 'INTERNAL_BARCODE_TAKEN');
    await assert.rejects(repository.createProduct(context, {
      sku: 'INTERNAL-CODE-INVALID', name: 'Invalid tag', category: 'Test', uom: 'pcs', reorderPoint: '0', internalBarcode: 'EAN-INVALID',
    }), (error) => error?.code === 'INVALID_INTERNAL_BARCODE');
    await assert.rejects(repository.updateProduct(context, product.id, {
      version: product.version, internalBarcode: 'SQ-FEDCBA9876543210',
    }), (error) => error?.code === 'INTERNAL_BARCODE_IMMUTABLE');
    await assert.rejects(repository.updateProduct(context, product.id, {
      version: product.version, internalBarcode: null,
    }), (error) => error?.code === 'INTERNAL_BARCODE_IMMUTABLE');

    const otherTenant = 'internal-barcode-other-tenant';
    db.prepare('INSERT INTO tenants (id, name, locale, timezone, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(otherTenant, 'Other tenant', 'en', 'Europe/Berlin', '2026-12-11T00:00:00.000Z');
    const sameCodeOtherTenant = await repository.createProduct({ tenantId: otherTenant, actorId: 'other-admin' }, {
      sku: 'INTERNAL-CODE-01', name: 'Other tenant item', category: 'Test', uom: 'pcs', reorderPoint: '0', internalBarcode,
    });
    assert.equal(sameCodeOtherTenant.internalBarcode, internalBarcode);
  } finally {
    db.close();
  }
});

test('product tags normalize, persist, version and appear in catalog projections', async () => {
  const db = createDatabase(':memory:');
  try {
    const auditEvents = [];
    const repository = new SqliteCatalogRepository(db, { append: async (event) => auditEvents.push(event) });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'tag-admin' };
    const product = await repository.createProduct(context, {
      sku: 'TAGGED-01', name: 'Tagged product', category: 'Handling', uom: 'pcs', reorderPoint: '0', safetyStock: '2.5', rotationPolicy: 'fifo',
      tags: ['  Fragile  ', 'Keep dry', 'fragile'],
    });
    assert.deepEqual(product.tags, ['Fragile', 'Keep dry']);
    assert.equal(product.safetyStock, '2.5');
    assert.equal(product.rotationPolicy, 'fifo');
    assert.deepEqual((await repository.listProducts(DEMO_TENANT_ID)).find((item) => item.id === product.id)?.tags, product.tags);
    assert.deepEqual((await repository.getCatalog(DEMO_TENANT_ID)).products.find((item) => item.id === product.id)?.tags, product.tags);
    assert.deepEqual(auditEvents[0].details.tags, product.tags);
    assert.equal(auditEvents[0].details.safetyStock, '2.5');
    assert.equal(auditEvents[0].details.rotationPolicy, 'fifo');

    const updated = await repository.updateProduct(context, product.id, { version: product.version, tags: ['Radioactive'], safetyStock: '3', rotationPolicy: 'lifo' });
    assert.deepEqual(updated.tags, ['Radioactive']);
    assert.equal(updated.safetyStock, '3');
    assert.equal(updated.rotationPolicy, 'lifo');
    assert.equal(updated.version, 2);
    const renamed = await repository.updateProduct(context, product.id, { version: updated.version, name: 'Still tagged' });
    assert.deepEqual(renamed.tags, ['Radioactive'], 'Omitting tags preserves the current set.');
    assert.equal(renamed.version, 3);

    await assert.rejects(repository.updateProduct(context, product.id, { version: renamed.version, tags: ['bad,tag'] }),
      (error) => error?.code === 'INVALID_PRODUCT_TAGS');
    await assert.rejects(repository.updateProduct(context, product.id, { version: renamed.version, tags: ['bad|tag'] }),
      (error) => error?.code === 'INVALID_PRODUCT_TAGS');
    await assert.rejects(repository.updateProduct(context, product.id, { version: renamed.version, tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`) }),
      (error) => error?.code === 'INVALID_PRODUCT_TAGS');
    await assert.rejects(repository.updateProduct(context, product.id, { version: renamed.version, reorderPoint: '9000000000', safetyStock: '0.001' }),
      (error) => error?.code === 'INVALID_STOCK_TARGET');
    await assert.rejects(repository.updateProduct(context, product.id, { version: renamed.version, rotationPolicy: 'random' }),
      (error) => error?.code === 'INVALID_ROTATION_POLICY');
    assert.deepEqual((await repository.getProductBySku(DEMO_TENANT_ID, product.sku))?.tags, ['Radioactive']);
  } finally {
    db.close();
  }
});

test('product max stock persists, versions, audits and stays above the reorder trigger', async () => {
  const db = createDatabase(':memory:');
  try {
    const auditEvents = [];
    const repository = new SqliteCatalogRepository(db, { append: async (event) => auditEvents.push(event) });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'max-stock-admin' };
    const product = await repository.createProduct(context, {
      sku: 'MAX-STOCK-01', name: 'Max stock item', category: 'Test', uom: 'pcs',
      reorderPoint: '10', safetyStock: '2', maxStock: '50',
    });
    assert.equal(product.maxStock, '50');
    assert.equal((await repository.listProducts(DEMO_TENANT_ID)).find((item) => item.id === product.id)?.max_stock_milli, 50_000);
    assert.equal(auditEvents[0].details.maxStock, '50');

    const updated = await repository.updateProduct(context, product.id, { version: product.version, maxStock: '75' });
    assert.equal(updated.maxStock, '75');
    assert.equal(updated.version, 2);
    assert.equal(auditEvents[1].details.maxStock, '75');

    const cleared = await repository.updateProduct(context, product.id, { version: updated.version, maxStock: null });
    assert.equal(cleared.maxStock, null);
    assert.equal(cleared.version, 3);
    await assert.rejects(repository.updateProduct(context, product.id, { version: cleared.version, maxStock: '11.999' }),
      (error) => error?.code === 'INVALID_STOCK_TARGET');
    await assert.rejects(repository.createProduct(context, {
      sku: 'MAX-STOCK-02', name: 'Invalid max', category: 'Test', uom: 'pcs',
      reorderPoint: '10', safetyStock: '2', maxStock: '11.999',
    }), (error) => error?.code === 'INVALID_STOCK_TARGET');
  } finally {
    db.close();
  }
});

test('catalog import persists and replays the selected lot rotation policy', async () => {
  const db = createDatabase(':memory:');
  try {
    const auditEvents = [];
    const repository = new SqliteCatalogRepository(db, { append: async (event) => auditEvents.push(event) });
    const context = { tenantId: DEMO_TENANT_ID, actorId: 'rotation-import-admin' };
    const candidates = [{ rowNumber: 2, input: {
      sku: 'ROTATION-IMPORT-01', name: 'Rotation import item', category: 'Test', uom: 'pcs', reorderPoint: '0', rotationPolicy: 'lifo',
    } }];

    const imported = await repository.importProducts(context, 'rotation-import-01', candidates);
    assert.equal(imported.replayed, false);
    assert.equal(imported.result[0].rotationPolicy, 'lifo');
    assert.equal((await repository.listProducts(DEMO_TENANT_ID)).find((item) => item.sku === 'ROTATION-IMPORT-01')?.rotation_policy, 'lifo');
    assert.equal(auditEvents[0].details.rotationPolicy, 'lifo');

    const replay = await repository.importProducts(context, 'rotation-import-01', candidates);
    assert.equal(replay.replayed, true);
    assert.equal(replay.result[0].rotationPolicy, 'lifo');
  } finally {
    db.close();
  }
});
