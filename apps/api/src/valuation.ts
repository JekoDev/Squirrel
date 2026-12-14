import { DomainError } from '@squirrel/domain';
import type { InventoryReadRow } from './inventory-read-repository.ts';

export function valuationSql(pg: boolean, historical = false) {
  const db = pg ? 'public.' : '';
  const tenant = pg ? '$1' : ':tenant';
  const sites = pg ? '= ANY($2::text[])' : 'IN (SELECT value FROM json_each(:sites))';
  const end = pg ? '$3::timestamptz' : ':end';
  // Reconcile each visible location before aggregating. A missing opening
  // movement must not silently turn a positive position into zero.
  const history = `changes AS (
    SELECT tenant_id,product_id,source_location_id AS location_id,created_at,-quantity_milli AS delta
    FROM ${db}inventory_movements WHERE tenant_id=${tenant} AND source_location_id IS NOT NULL
    UNION ALL
    SELECT tenant_id,product_id,destination_location_id,created_at,quantity_milli
    FROM ${db}inventory_movements WHERE tenant_id=${tenant} AND destination_location_id IS NOT NULL
    UNION ALL
    SELECT tenant_id,product_id,location_id,NULL,-on_hand_milli
    FROM ${db}stock_balances WHERE tenant_id=${tenant}
  ), positions AS (
    SELECT c.tenant_id,l.warehouse_id,c.product_id,c.location_id,
      SUM(CASE WHEN c.created_at < ${end} THEN c.delta ELSE 0 END) AS closing,
      SUM(c.delta) AS mismatch
    FROM changes c JOIN ${db}locations l ON l.tenant_id=c.tenant_id AND l.id=c.location_id
    WHERE l.warehouse_id ${sites}
    GROUP BY c.tenant_id,l.warehouse_id,c.product_id,c.location_id
  ), stock AS (
    SELECT tenant_id,warehouse_id,product_id,CAST(SUM(closing) AS TEXT) AS quantity,
      MAX(CASE WHEN closing<0 OR mismatch<>0 THEN 1 ELSE 0 END) AS invalid
    FROM positions GROUP BY tenant_id,warehouse_id,product_id
    HAVING MAX(closing)>0 OR MIN(closing)<0 OR MAX(ABS(mismatch))<>0
  )`;
  const current = `stock AS (
    SELECT b.tenant_id,l.warehouse_id,b.product_id,CAST(SUM(b.on_hand_milli) AS TEXT) AS quantity
    FROM ${db}stock_balances b JOIN ${db}locations l ON l.tenant_id=b.tenant_id AND l.id=b.location_id
    WHERE b.tenant_id=${tenant} AND l.warehouse_id ${sites} AND b.on_hand_milli>0
    GROUP BY b.tenant_id,l.warehouse_id,b.product_id
  )`;
  return `WITH ${historical ? history : current}, costs AS (
    SELECT o.tenant_id,o.warehouse_id,d.product_id,o.order_number,r.id AS receipt_id,r.received_at,
      d.supplier_unit_cost_minor AS cost,d.supplier_currency_code AS currency,d.uom_snapshot,
      ROW_NUMBER() OVER (PARTITION BY o.tenant_id,o.warehouse_id,d.product_id
        ORDER BY r.received_at DESC,r.id DESC) AS position_rank
    FROM ${db}purchase_receipt_lines r
    JOIN ${db}purchase_order_lines d ON d.tenant_id=r.tenant_id AND d.id=r.purchase_order_line_id
      AND d.purchase_order_id=r.purchase_order_id
    JOIN ${db}purchase_orders o ON o.tenant_id=d.tenant_id AND o.id=d.purchase_order_id
    WHERE o.tenant_id=${tenant} AND o.warehouse_id ${sites}
    ${historical ? `AND r.received_at < ${end} AND EXISTS (
      SELECT 1 FROM ${db}inventory_movements m WHERE m.tenant_id=r.tenant_id
      AND m.id=r.inventory_movement_id AND m.product_id=d.product_id AND m.created_at < ${end})` : ''}
  )
  SELECT w.code AS warehouse,p.sku,p.uom,s.quantity,${historical ? 's.invalid,' : ''}
    c.cost,c.currency,c.receipt_id,c.order_number,c.received_at,c.uom_snapshot
  FROM stock s JOIN ${db}products p ON p.tenant_id=s.tenant_id AND p.id=s.product_id
  JOIN ${db}warehouses w ON w.tenant_id=s.tenant_id AND w.id=s.warehouse_id
  LEFT JOIN costs c ON c.tenant_id=s.tenant_id AND c.product_id=s.product_id
    AND c.warehouse_id=s.warehouse_id AND c.position_rank=1
  ORDER BY w.code,p.sku,p.id LIMIT 10001`;
}

export function stockValuation(rows: InventoryReadRow[], asOf?: string) {
  if (rows.length > 10000) throw new DomainError('VALUATION_TOO_LARGE','Select a smaller warehouse scope.',400);
  const values = new Map<string,bigint>();
  let missing = 0;
  const lines = rows.map(row => {
    if (Number(row.invalid) === 1)
      throw new DomainError('VALUATION_HISTORY_INCOMPLETE','Check movement history and stock balances.',409);
    const milli = BigInt(String(row.quantity));
    const quantity = (milli / 1000n).toString() + (milli % 1000n
      ? '.' + String(milli % 1000n).padStart(3,'0').replace(/0+$/,'') : '');
    const source = row.receipt_id == null ? null : {
      receiptId: String(row.receipt_id), order: String(row.order_number),
      receivedAt: (row.received_at instanceof Date ? row.received_at : new Date(String(row.received_at))).toISOString(),
      unit: String(row.uom_snapshot),
    };
    const status = !source ? 'no_receipt' : source.unit !== row.uom ? 'unit_changed'
      : row.cost == null || !/^[A-Z]{3}$/.test(String(row.currency)) ? 'no_cost' : 'estimated';
    const base = { warehouse:String(row.warehouse), sku:String(row.sku), unit:String(row.uom), quantity, source, status };
    if (status !== 'estimated') {
      missing++;
      return { ...base, currency:null, unitCostMinor:null, valueMinor:null };
    }
    const cost = BigInt(String(row.cost)), currency = String(row.currency);
    const value = (cost * milli + 500n) / 1000n;
    values.set(currency,(values.get(currency) ?? 0n) + value);
    return { ...base, currency, unitCostMinor:String(cost), valueMinor:String(value) };
  });
  return { method:'last_po_receipt_per_warehouse_v1', asOfUtc:asOf ?? null, generatedAt:new Date().toISOString(), missing, lines,
    subtotals:[...values].map(([currency,value]) => ({currency,valueMinor:String(value)})) };
}
