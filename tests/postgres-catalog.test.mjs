import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PostgresCatalogRepository } from '../apps/api/src/postgres-catalog-repository.ts';
import { loadPostgresMigrations } from '../packages/db/src/postgres-migrations.ts';

const productRow = {
  id: 'product-a', sku: 'BOLT-01', name: 'Bolt', category: 'Fasteners', uom: 'pcs', barcode: 'MFG-1',
  internal_barcode: 'SQ-0123456789ABCDEF', unit_volume_cm3: '12', sale_price_minor: '199', tax_rate_bps: 1900,
  tags: ['fragile'], tracking_mode: 'lot', rotation_policy: 'fefo', reorder_point_milli: '1500', safety_stock_milli: '500', active: true, version: 1,
  max_stock_milli: null,
};

function createPool(respond, { failAt } = {}) {
  const calls = [];
  let releases = 0;
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (failAt && text.includes(failAt)) throw new Error(`query failed: ${failAt}`);
      return respond(text, values) ?? { rows: [], rowCount: 1 };
    },
    release() { releases += 1; },
  };
  return {
    calls,
    get releases() { return releases; },
    async connect() { return client; },
  };
}

const context = { tenantId: 'tenant-a', actorId: 'admin-a' };
const createInput = {
  sku: ' bolt-01 ', name: ' Bolt ', category: ' Fasteners ', uom: 'pcs', reorderPoint: '1.5',
  safetyStock: '0.5', maxStock: '4',
  barcode: ' MFG-1 ', internalBarcode: 'SQ-0123456789ABCDEF', tags: ['fragile'], unitVolumeCm3: 12, salePrice: '1.99', taxRateBps: 1900,
};

test('PostgreSQL migrations define the extended catalog and read-only inventory runtime access', async () => {
  const migrations = await loadPostgresMigrations();
  const runtimeGrants = await readFile(new URL('../scripts/postgres-grant-runtime.sql', import.meta.url), 'utf8');
  assert.deepEqual(migrations.map(({ id }) => id), ['0001_identity-and-audit', '0002_warehouse-access-requests', '0003_catalog', '0004_product-tags', '0005_product-safety-stock', '0006_product-rotation-policy', '0007_product-max-stock', '0008_product-suppliers', '0009_lot-balances', '0010_inventory-movements', '0011_serial-identities', '0012_brain-provider-settings', '0013_customers-and-orders', '0014_order-reservations', '0015_order-lifecycle', '0016_pick-transfers', '0017_order-packages', '0018_customer-returns', '0019_quality-putaway', '0020_cycle-counts', '0021_purchase-orders', '0022_purchase-discrepancies', '0023_shipment-notices', '0024_workflow-queue', '0025_workflow-definitions', '0026_workflow-runtime', '0027_connector-runs', '0028_connector-staging-commits', '0029_dashboard-modules', '0030_tax-profiles', '0031_session-client', '0032_saved-recovery', '0033_authenticator', '0034_workflow-archive', '0035_handling-markers', '0036_context-notes', '0037_messages', '0038_brain-remote-selection', '0039_order-confirmations', '0040_brain-external-history', '0041_workspace-reset-authorization', '0042_workspace-maintenance', '0043_reset-setup', '0044_workspace-reset','0045_reorder-schedules','0046_purge-archived-product','0047_brain-remote-quotas','0048_qr-login-settings','0049_product-name-settings']);
  assert.match(migrations[3].sql, /ADD COLUMN tags text\[\] NOT NULL DEFAULT '\{\}'::text\[\]/);
  assert.match(migrations[3].sql, /cardinality\(tags\) <= 20/);
  assert.match(migrations[3].sql, /USING gin\(tags\)/);
  assert.match(migrations[4].sql, /ADD COLUMN safety_stock_milli bigint NOT NULL DEFAULT 0 CHECK \(safety_stock_milli >= 0\)/);
  assert.match(migrations[5].sql, /ADD COLUMN rotation_policy text NOT NULL DEFAULT 'fefo'/);
  assert.match(migrations[5].sql, /rotation_policy IN \('fefo', 'fifo', 'lifo'\)/);
  assert.match(migrations[6].sql, /ADD COLUMN max_stock_milli bigint CHECK \(max_stock_milli IS NULL OR max_stock_milli >= 0\)/);
  assert.match(migrations[7].sql, /CREATE TABLE public\.suppliers/);
  assert.match(migrations[7].sql, /CREATE TABLE public\.product_suppliers/);
  assert.match(migrations[7].sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(migrations[7].sql, /product_suppliers_one_preferred_uq/);
  assert.match(migrations[8].sql, /CREATE TABLE public\.lots/);
  assert.match(migrations[8].sql, /FOREIGN KEY \(tenant_id, lot_id, product_id\) REFERENCES public\.lots\(tenant_id, id, product_id\)/);
  assert.match(migrations[8].sql, /FOREIGN KEY \(tenant_id, product_id, location_id\) REFERENCES public\.stock_balances/);
  assert.match(migrations[8].sql, /ALTER TABLE public\.lots FORCE ROW LEVEL SECURITY/);
  assert.match(migrations[8].sql, /ALTER TABLE public\.lot_balances FORCE ROW LEVEL SECURITY/);
  assert.match(migrations[8].sql, /lot_code text NOT NULL/);
  assert.match(migrations[8].sql, /expiry_date date/);
  assert.match(migrations[9].sql, /FOREIGN KEY \(tenant_id, lot_id, product_id\) REFERENCES public\.lots/);
  assert.match(migrations[9].sql, /kind = 'transfer'.*source_location_id <> destination_location_id/s);
  assert.match(migrations[9].sql, /BEFORE UPDATE OR DELETE/);
  assert.match(migrations[9].sql, /BEFORE TRUNCATE ON public\.inventory_movements/);
  assert.match(migrations[9].sql, /RAISE EXCEPTION 'INVENTORY_MOVEMENT_APPEND_ONLY'/);
  assert.match(migrations[9].sql, /ALTER TABLE public\.inventory_movements FORCE ROW LEVEL SECURITY/);
  assert.match(migrations[10].sql, /CREATE TABLE public\.serial_units/);
  assert.match(migrations[10].sql, /FOREIGN KEY \(tenant_id, lot_id, product_id\) REFERENCES public\.lots/);
  assert.match(migrations[10].sql, /SERIAL_TRACKING_REQUIRED/);
  assert.match(migrations[10].sql, /SERIAL_MOVEMENT_PRODUCT_LOT_MISMATCH/);
  assert.match(migrations[10].sql, /BEFORE TRUNCATE ON public\.movement_serial_units/);
  assert.match(migrations[10].sql, /ALTER TABLE public\.serial_units FORCE ROW LEVEL SECURITY/);
  assert.match(migrations[10].sql, /ALTER TABLE public\.movement_serial_units FORCE ROW LEVEL SECURITY/);
  assert.match(runtimeGrants, /GRANT SELECT ON TABLE public\.lots, public\.lot_balances TO squirrel_runtime/);
  assert.match(runtimeGrants, /GRANT SELECT ON TABLE public\.inventory_movements TO squirrel_runtime/);
  assert.match(runtimeGrants, /GRANT SELECT ON TABLE public\.serial_units, public\.movement_serial_units TO squirrel_runtime/);
  const reservationGrant = 'GRANT UPDATE (reserved_milli, version, updated_at) ON TABLE public.stock_balances, public.lot_balances TO squirrel_runtime;';
  assert.ok(runtimeGrants.includes(reservationGrant));
  const transferGrants = "GRANT INSERT ON TABLE public.stock_balances, public.lot_balances, public.inventory_movements, public.movement_serial_units TO squirrel_runtime;\nGRANT UPDATE (on_hand_milli) ON TABLE public.stock_balances, public.lot_balances TO squirrel_runtime;".split('\n');
  transferGrants.push('GRANT INSERT ON TABLE public.lots, public.serial_units TO squirrel_runtime;');
  transferGrants.push('GRANT UPDATE (context_note) ON TABLE public.products, public.lots, public.locations TO squirrel_runtime;');
  transferGrants.push('GRANT UPDATE (handling_flags, handling_version) ON TABLE public.products, public.lots TO squirrel_runtime;');
  for (const grant of transferGrants) assert.ok(runtimeGrants.includes(grant));
  assert.doesNotMatch(transferGrants.reduce((sql, grant) => sql.replace(grant, ''), runtimeGrants.replace(reservationGrant, '')),
    /GRANT\s+(?:ALL(?:\s+PRIVILEGES)?|[^;]*\b(?:INSERT|UPDATE|DELETE|TRUNCATE|REFERENCES|TRIGGER)\b)[^;]*\bpublic\.(?:lots|lot_balances|inventory_movements|serial_units|movement_serial_units)\b/i,
    'Only the listed inventory writes are allowed.');
});

test('PostgreSQL catalog product creation is tenant-scoped and commits audit/outbox with the product', async () => {
  const pool = createPool((text) => {
    if (text.startsWith('SELECT base_currency FROM public.tenants')) return { rows: [{ base_currency: 'EUR' }] };
    if (text.startsWith('SELECT id FROM public.products')) return { rows: [] };
    if (text.startsWith('SELECT id FROM public.products') && text.includes('barcode =')) return { rows: [] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) return { rows: [{ ...productRow, max_stock_milli: '4000' }] };
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  const product = await repository.createProduct(context, createInput);

  assert.equal(product.sku, 'BOLT-01');
  assert.equal(product.name, 'Bolt');
  assert.equal(product.reorderPoint, '1.5');
  assert.equal(product.safetyStock, '0.5');
  assert.equal(product.maxStock, '4');
  assert.equal(product.rotationPolicy, 'fefo');
  assert.equal(product.salePriceMinor, 199);
  assert.deepEqual(product.tags, ['fragile']);
  assert.equal(product.active, true);
  assert.equal(pool.releases, 1);
  assert.equal(pool.calls[0].text, 'BEGIN');
  assert.equal(pool.calls[1].text, "SELECT set_config('app.tenant_id', $1, true)");
  assert.deepEqual(pool.calls[1].values, ['tenant-a']);
  assert.equal(pool.calls.at(-1).text, 'COMMIT');
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.products')));
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.audit_log')));
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.event_outbox')));
});

test('PostgreSQL catalog identity existence checks use tenant transactions and bound values', async () => {
  const pool = createPool((text, values) => {
    if (text.includes('internal_barcode =')) {
      return { rows: values[1] === 'SQ-0123456789ABCDEF' ? [{ '?column?': 1 }] : [] };
    }
    if (text.includes('sku =')) {
      return { rows: values[1] === 'BOLT-01' ? [{ '?column?': 1 }] : [] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  assert.equal(await repository.productSkuExists(context.tenantId, 'BOLT-01'), true);
  assert.equal(await repository.productSkuExists(context.tenantId, 'MISSING'), false);
  assert.equal(await repository.internalBarcodeExists(context.tenantId, 'SQ-0123456789ABCDEF'), true);
  assert.equal(await repository.internalBarcodeExists(context.tenantId, 'SQ-0000000000000000'), false);

  const identityQueries = pool.calls.filter(({ text }) => text.includes('SELECT 1 FROM public.products'));
  assert.deepEqual(identityQueries.map(({ values }) => values), [
    ['tenant-a', 'BOLT-01'], ['tenant-a', 'MISSING'],
    ['tenant-a', 'SQ-0123456789ABCDEF'], ['tenant-a', 'SQ-0000000000000000'],
  ]);
  assert.ok(identityQueries.every(({ text }) => text.includes('tenant_id = $1')));
  assert.equal(pool.calls.filter(({ text }) => text.startsWith("SELECT set_config('app.tenant_id'")).length, 4);
  assert.equal(pool.calls.filter(({ text }) => text === 'COMMIT').length, 4);
  assert.equal(pool.releases, 4);
});

test('PostgreSQL catalog search uses a bounded tenant query with literal search text', async () => {
  const pool = createPool((text, values) => {
    if (text.includes('strpos(lower(sku), $2)')) {
      return { rows: values[1] === 'bolt' ? [{ sku: 'BOLT-01', name: 'Bolt', category: 'Fasteners', uom: 'pcs' }] : [] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  assert.deepEqual(await repository.searchProducts(context.tenantId, ' BOLT ', 5), [{
    sku: 'BOLT-01', name: 'Bolt', category: 'Fasteners', uom: 'pcs',
  }]);
  assert.deepEqual(await repository.searchProducts(context.tenantId, '%'), []);
  assert.deepEqual(await repository.searchProducts(context.tenantId, 'bolt', 21), []);

  const search = pool.calls.find(({ text }) => text.includes('strpos(lower(sku), $2)'));
  assert.deepEqual(search.values, ['tenant-a', 'bolt', 5]);
  assert.match(search.text, /tenant_id = \$1 AND active = true/);
  assert.match(search.text, /LIMIT \$3/);
  assert.equal(pool.calls[1].text, "SELECT set_config('app.tenant_id', $1, true)");
  assert.equal(pool.calls.at(-1).text, 'COMMIT');
});

test('PostgreSQL catalog product update uses optimistic versions and audits changed fields', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.products') && text.includes('FOR UPDATE')) return { rows: [{ ...productRow }] };
    if (text.includes('SELECT base_currency FROM public.tenants')) return { rows: [{ base_currency: 'EUR' }] };
    if (text.includes('FROM public.products') && text.includes('barcode =')) return { rows: [] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) {
      return { rows: [{ ...productRow, name: 'Steel bolt', version: 2 }] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  const product = await repository.updateProduct(context, 'product-a', { version: 1, name: 'Steel bolt' });

  assert.equal(product.name, 'Steel bolt');
  assert.equal(product.version, 2);
  const update = pool.calls.find(({ text }) => text.includes('UPDATE public.products SET'));
  assert.ok(update);
  assert.match(update.text, /version = version \+ 1/);
  const audit = pool.calls.find(({ text }) => text.includes('INSERT INTO public.audit_log'));
  assert.ok(audit);
  assert.equal(audit.values[3], 'catalog.product.update');
});

test('PostgreSQL catalog persists safety stock through its versioned update', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.products') && text.includes('FOR UPDATE')) return { rows: [{ ...productRow }] };
    if (text.includes('SELECT base_currency FROM public.tenants')) return { rows: [{ base_currency: 'EUR' }] };
    if (text.includes('FROM public.products') && text.includes('barcode =')) return { rows: [] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) {
      return { rows: [{ ...productRow, safety_stock_milli: '1250', version: 2 }] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  const product = await repository.updateProduct(context, 'product-a', { version: 1, safetyStock: '1.25' });

  assert.equal(product.safetyStock, '1.25');
  assert.equal(product.version, 2);
  const update = pool.calls.find(({ text }) => text.includes('UPDATE public.products SET'));
  assert.ok(update);
  assert.match(update.text, /safety_stock_milli = \$10/);
  assert.equal(update.values[9], 1250);
});

test('PostgreSQL catalog persists lot rotation policy through its versioned update', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.products') && text.includes('FOR UPDATE')) return { rows: [{ ...productRow }] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) {
      return { rows: [{ ...productRow, rotation_policy: 'lifo', version: 2 }] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  const product = await repository.updateProduct(context, 'product-a', { version: 1, rotationPolicy: 'lifo' });

  assert.equal(product.rotationPolicy, 'lifo');
  assert.equal(product.version, 2);
  const update = pool.calls.find(({ text }) => text.includes('UPDATE public.products SET'));
  assert.ok(update);
  assert.match(update.text, /rotation_policy = \$12/);
  assert.equal(update.values[11], 'lifo');
});

test('PostgreSQL catalog persists, audits and clears the optional maximum stock', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.products') && text.includes('FOR UPDATE')) return { rows: [{ ...productRow, max_stock_milli: '4000' }] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) {
      return { rows: [{ ...productRow, max_stock_milli: null, version: 2 }] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  const product = await repository.updateProduct(context, 'product-a', { version: 1, maxStock: null });

  assert.equal(product.maxStock, null);
  assert.equal(product.version, 2);
  const update = pool.calls.find(({ text }) => text.includes('UPDATE public.products SET'));
  assert.ok(update);
  assert.match(update.text, /max_stock_milli = \$11/);
  assert.equal(update.values[10], null);
  const audit = pool.calls.find(({ text }) => text.includes('INSERT INTO public.audit_log'));
  assert.ok(audit);
  assert.match(String(audit.values[6]), /"maxStock":null/);
});

test('PostgreSQL catalog can assign an internal barcode once through a versioned product update', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.products') && text.includes('FOR UPDATE')) return { rows: [{ ...productRow, internal_barcode: null }] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) {
      return { rows: [{ ...productRow, internal_barcode: 'SQ-0123456789ABCDEF', version: 2 }] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  const product = await repository.updateProduct(context, 'product-a', { version: 1, internalBarcode: 'SQ-0123456789ABCDEF' });

  assert.equal(product.internalBarcode, 'SQ-0123456789ABCDEF');
  const update = pool.calls.find(({ text }) => text.includes('UPDATE public.products SET'));
  assert.match(update.text, /internal_barcode = \$4/);
  assert.equal(update.values[3], 'SQ-0123456789ABCDEF');
});

test('PostgreSQL product tags use the versioned update and share its audit transaction', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.products') && text.includes('FOR UPDATE')) return { rows: [{ ...productRow }] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) {
      return { rows: [{ ...productRow, tags: ['radioactive'], version: 2 }] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  const product = await repository.updateProduct(context, 'product-a', { version: 1, tags: ['radioactive'] });

  assert.deepEqual(product.tags, ['radioactive']);
  const update = pool.calls.find(({ text }) => text.includes('UPDATE public.products SET'));
  assert.ok(update);
  assert.match(update.text, /tags = \$5/);
  assert.deepEqual(update.values[4], ['radioactive']);
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.audit_log')));
  assert.equal(pool.calls.at(-1).text, 'COMMIT');
});

test('PostgreSQL catalog rejects stale product versions without a write', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.products') && text.includes('FOR UPDATE')) return { rows: [{ ...productRow, version: 3 }] };
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  await assert.rejects(repository.updateProduct(context, 'product-a', { version: 2, name: 'Stale name' }),
    (error) => error?.code === 'CATALOG_VERSION_CONFLICT');
  assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
  assert.equal(pool.calls.some(({ text }) => text.includes('UPDATE public.products SET')), false);
  assert.equal(pool.calls.some(({ text }) => text.includes('INSERT INTO public.audit_log')), false);
});

test('PostgreSQL catalog rolls a created product back if its atomic audit append fails', async () => {
  const pool = createPool((text) => {
    if (text.startsWith('SELECT base_currency FROM public.tenants')) return { rows: [{ base_currency: 'EUR' }] };
    if (text.startsWith('SELECT id FROM public.products')) return { rows: [] };
    return { rows: [], rowCount: 1 };
  }, { failAt: 'INSERT INTO public.audit_log' });
  const repository = new PostgresCatalogRepository(pool);

  await assert.rejects(repository.createProduct(context, createInput), /query failed: INSERT INTO public\.audit_log/);
  assert.ok(pool.calls.some(({ text }) => text.includes('INSERT INTO public.products')));
  assert.equal(pool.calls.some(({ text }) => text.includes('INSERT INTO public.event_outbox')), false);
  assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
});

test('PostgreSQL catalog validates internal barcode format before database writes', async () => {
  const pool = createPool(() => ({ rows: [] }));
  const repository = new PostgresCatalogRepository(pool);

  await assert.rejects(repository.createProduct(context, { ...createInput, internalBarcode: 'BAD-CODE' }),
    (error) => error?.code === 'INVALID_INTERNAL_BARCODE');
  assert.equal(pool.calls.at(-1).text, 'ROLLBACK');
  assert.equal(pool.calls.some(({ text }) => text.includes('INSERT INTO public.products')), false);
});

test('PostgreSQL product listing applies tenant context and maps integer database values', async () => {
  const pool = createPool((text) => {
    if (text.includes('FROM public.products') && text.includes('active = true')) return { rows: [{ ...productRow }] };
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  const products = await repository.listProducts('tenant-b');

  assert.equal(products.length, 1);
  assert.equal(products[0].unit_volume_cm3, 12);
  assert.equal(products[0].sale_price_minor, 199);
  assert.equal(products[0].tracking_mode, 'lot');
  assert.deepEqual(products[0].tags, ['fragile']);
  const query = pool.calls.find(({ text }) => text.includes('FROM public.products') && text.includes('active = true'));
  assert.deepEqual(query.values, ['tenant-b']);
  assert.match(query.text, /tenant_id = \$1/);
});

test('PostgreSQL catalog resolves a location warehouse only inside the supplied tenant', async () => {
  const pool = createPool((text, values) => {
    if (text.includes('SELECT warehouse_id FROM public.locations')) {
      assert.deepEqual(values, ['tenant-b', 'location-b']);
      return { rows: [{ warehouse_id: 'warehouse-b' }] };
    }
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);

  assert.equal(await repository.getLocationWarehouseId('tenant-b', 'location-b'), 'warehouse-b');
  const query = pool.calls.find(({ text }) => text.includes('SELECT warehouse_id FROM public.locations'));
  assert.match(query.text, /WHERE tenant_id = \$1 AND id = \$2/);
  assert.equal(pool.calls[1].text, "SELECT set_config('app.tenant_id', $1, true)");
  assert.equal(pool.calls.at(-1).text, 'COMMIT');
});

test('PostgreSQL catalog product import is idempotent and keeps its tenant transaction', async () => {
  const product = { ...productRow, internal_barcode: null, unit_volume_cm3: null, sale_price_minor: null, tax_rate_bps: null };
  const pool = createPool((text) => {
    if (text.includes('SELECT action, request_hash, response_json')) return { rows: [{ action: 'catalog.products.import', request_hash: importHash, response_json: JSON.stringify([product]) }] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) return { rows: [product] };
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);
  const candidates = [{ rowNumber: 1, input: { sku: 'BOLT-01', name: 'Bolt', category: 'Fasteners', uom: 'pcs', reorderPoint: '1.5' } }];
  const importHash = (await import('node:crypto')).createHash('sha256')
    .update(JSON.stringify(candidates.map(({ rowNumber, input }) => ({ rowNumber, input })))).digest('hex');

  const result = await repository.importProducts(context, 'catalog-import-123', candidates);

  assert.equal(result.replayed, true);
  assert.equal(result.result[0].sku, 'BOLT-01');
  assert.ok(pool.calls.some(({ text }) => text.includes('pg_advisory_xact_lock')));
  assert.equal(pool.calls.at(-1).text, 'COMMIT');
  assert.equal(pool.calls.some(({ text }) => text.includes('INSERT INTO public.products')), false);
});

test('PostgreSQL catalog import writes and returns the selected lot rotation policy', async () => {
  const importedRow = { ...productRow, sku: 'BOLT-02', name: 'Imported bolt', rotation_policy: 'lifo' };
  const pool = createPool((text) => {
    if (text.includes('SELECT action, request_hash, response_json')) return { rows: [] };
    if (text.startsWith('SELECT sku FROM public.products')) return { rows: [] };
    if (text.startsWith('SELECT barcode FROM public.products')) return { rows: [] };
    if (text.includes('SELECT id, sku, name, category, uom, barcode, internal_barcode')) return { rows: [importedRow] };
    return { rows: [], rowCount: 1 };
  });
  const repository = new PostgresCatalogRepository(pool);
  const candidates = [{ rowNumber: 1, input: {
    sku: 'BOLT-02', name: 'Imported bolt', category: 'Fasteners', uom: 'pcs', reorderPoint: '0', rotationPolicy: 'lifo',
  } }];

  const imported = await repository.importProducts(context, 'catalog-rotation-import', candidates);

  assert.equal(imported.replayed, false);
  assert.equal(imported.result[0].rotationPolicy, 'lifo');
  const insert = pool.calls.find(({ text }) => text.includes('INSERT INTO public.products'));
  assert.ok(insert);
  assert.equal(insert.values[12], 'lifo');
});

test('PostgreSQL catalog rejects a cross-database import callback before opening a transaction', async () => {
  const pool = createPool(() => ({ rows: [] }));
  const repository = new PostgresCatalogRepository(pool);
  const candidates = [{ rowNumber: 1, input: { sku: 'BOLT-01', name: 'Bolt', category: 'Fasteners', uom: 'pcs', reorderPoint: '0' } }];

  await assert.rejects(repository.importProducts(context, 'catalog-import-callback', candidates, () => {}),
    (error) => error?.code === 'POSTGRES_IMPORT_CALLBACK_UNSUPPORTED');
  assert.equal(pool.calls.length, 0, 'No PostgreSQL work may start when atomic staging cannot be guaranteed.');
  assert.equal(pool.releases, 0);
});
