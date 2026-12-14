import { salesSql } from './sales-report.ts';
import { valuationSql } from './valuation.ts';
import { readOrders } from './postgres-order-read.ts';
import { withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient as Client } from '@squirrel/db';
import { formatQuantity } from '@squirrel/domain';
import { projectInventory, projectMovements, projectReplenishment, type InventoryReadRow as Row,
  type CapacityReportQuery, type MovementReportQuery, type StockReadRepository, type ValuationQuery } from './inventory-read-repository.ts';

async function rows(client: Client, sql: string, values: unknown[]) {
  return (await client.query(sql, values) as { rows: Row[] }).rows;
}

const pending = `SELECT tenant_id,product_id,lot_id,receipt_location_id,sum(pending_milli) AS pending_milli
  FROM public.quality_inspections WHERE tenant_id=$1 AND pending_milli>0
  GROUP BY tenant_id,product_id,lot_id,receipt_location_id`;

const movementScope = `FROM public.inventory_movements m
  JOIN public.products p ON p.tenant_id=m.tenant_id AND p.id=m.product_id
  LEFT JOIN public.locations src ON src.tenant_id=m.tenant_id AND src.id=m.source_location_id
  LEFT JOIN public.locations dst ON dst.tenant_id=m.tenant_id AND dst.id=m.destination_location_id`;
const visibleMovement = `m.tenant_id=$1 AND (src.warehouse_id IS NULL OR src.warehouse_id=ANY($2::text[]))
  AND (dst.warehouse_id IS NULL OR dst.warehouse_id=ANY($2::text[]))
  AND (src.warehouse_id IS NOT NULL OR dst.warehouse_id IS NOT NULL)`;

async function dashboardCounts(client: Client, tenant: string, sites?: readonly string[]) {
  const [r] = await rows(client, `SELECT count(DISTINCT customer_id) customers,
    count(*) FILTER (WHERE status='reserved') AS orders,
    (SELECT count(*) FROM public.purchase_orders WHERE tenant_id=$1 AND status IN ('open','partially_received')
      AND ($2::text[] IS NULL OR warehouse_id=ANY($2))) AS purchases,
    (SELECT count(*) FROM public.quality_inspections i JOIN public.locations l
      ON l.tenant_id=i.tenant_id AND l.id=i.receipt_location_id
      WHERE i.tenant_id=$1 AND i.pending_milli>0 AND ($2::text[] IS NULL OR l.warehouse_id=ANY($2))) AS inspections,
    (SELECT count(*) FROM public.warehouses WHERE tenant_id=$1 AND ($2::text[] IS NULL OR id=ANY($2))) AS warehouses
    FROM public.orders WHERE tenant_id=$1 AND ($2::text[] IS NULL OR warehouse_id=ANY($2))`, [tenant, sites ?? null]);
  return { customerCount:Number(r!.customers), openOrderCount:Number(r!.orders), openPurchaseOrderCount:Number(r!.purchases),
    pendingQualityCount:Number(r!.inspections), warehouseCount:Number(r!.warehouses) };
}

export class PostgresInventoryReadRepository implements StockReadRepository {
  private snapshot?: { tenant: string; client: Client };
  constructor(private readonly pool: PostgresConnectionPool) {}

  static inTransaction(pool:PostgresConnectionPool,tenant:string,client:Client) {
    const reader=new PostgresInventoryReadRepository(pool);
    reader.snapshot={tenant,client};
    return reader;
  }

  private async read<T>(tenant: string, work: (client: Client) => Promise<T>): Promise<T> {
    if (!this.snapshot) return withPostgresTenantTransaction(this.pool, tenant, work, 'read-snapshot');
    if (this.snapshot.tenant !== tenant) throw new Error('Inventory snapshot tenant mismatch');
    return work(this.snapshot.client);
  }

  withSnapshot<T>(tenant: string, work: (reader: StockReadRepository) => Promise<T>): Promise<T> {
    return this.read(tenant, async client => {
      const reader = new PostgresInventoryReadRepository(this.pool);
      reader.snapshot = { tenant, client };
      try { return await work(reader); }
      finally { delete reader.snapshot; }
    });
  }

  listOrders(tenant: string, exactOrderNumber?: string, sites?: readonly string[]) {
    return this.read(tenant, client => readOrders(client, tenant, exactOrderNumber, sites));
  }

  listInventory(tenant: string, businessDate: string, sites?: readonly string[]) {
    return this.read(tenant, async client => {
      const args = [tenant, sites ?? null];
      const positions = await rows(client, `SELECT p.id AS product_id,p.sku,p.name AS product_name,p.category,p.uom,p.handling_flags,p.handling_version,p.context_note AS product_note,l.context_note AS location_note,
        p.reorder_point_milli,p.safety_stock_milli,l.id AS location_id,l.code AS location_code,l.name AS location_name,
        l.kind AS location_kind,w.id AS warehouse_id,w.code AS warehouse_code,
        coalesce(b.on_hand_milli,0) AS on_hand_milli,coalesce(b.reserved_milli,0) AS reserved_milli
        FROM public.products p JOIN public.locations l ON l.tenant_id=p.tenant_id
        JOIN public.warehouses w ON w.tenant_id=l.tenant_id AND w.id=l.warehouse_id
        LEFT JOIN public.stock_balances b ON b.tenant_id=p.tenant_id AND b.product_id=p.id AND b.location_id=l.id
        WHERE p.tenant_id=$1 AND p.active AND l.active AND ($2::text[] IS NULL OR l.warehouse_id=ANY($2))
          AND l.kind IN ('storage','pick-face','receiving','shipping','quarantine')
          AND NOT EXISTS (SELECT 1 FROM public.locations child WHERE child.tenant_id=l.tenant_id AND child.parent_id=l.id)
        ORDER BY p.name,w.code,l.code`, args);
      const lots = await rows(client, `WITH pending AS (${pending})
        SELECT b.product_id,b.location_id,b.lot_id,b.on_hand_milli,b.reserved_milli,b.version,
          coalesce(q.pending_milli,0) AS pending_milli,t.lot_code,t.handling_flags,t.handling_version,t.context_note,to_char(t.expiry_date,'YYYY-MM-DD') AS expiry_date
        FROM public.lot_balances b JOIN public.lots t ON t.tenant_id=b.tenant_id AND t.id=b.lot_id
        JOIN public.locations l ON l.tenant_id=b.tenant_id AND l.id=b.location_id
        LEFT JOIN pending q ON q.tenant_id=b.tenant_id AND q.product_id=b.product_id AND q.lot_id=b.lot_id
          AND q.receipt_location_id=b.location_id
        WHERE b.tenant_id=$1 AND ($2::text[] IS NULL OR l.warehouse_id=ANY($2))
        ORDER BY t.expiry_date NULLS LAST,t.lot_code`, args);
      return projectInventory(positions, lots, businessDate);
    });
  }

  getDashboardCounts(tenant: string, sites?: readonly string[]) {
    return this.read(tenant, client => dashboardCounts(client, tenant, sites));
  }

  getAdminDashboard(tenant: string, businessDate: string, updatedAt: string) {
    return this.read(tenant, async client => {
      const [r] = await rows(client, `WITH pending AS (${pending}), available AS (
        SELECT b.product_id,sum(greatest(0,b.on_hand_milli-b.reserved_milli-coalesce(q.pending_milli,0))) AS quantity
        FROM public.lot_balances b JOIN public.lots t ON t.tenant_id=b.tenant_id AND t.id=b.lot_id
        JOIN public.locations l ON l.tenant_id=b.tenant_id AND l.id=b.location_id
        LEFT JOIN pending q ON q.tenant_id=b.tenant_id AND q.product_id=b.product_id AND q.lot_id=b.lot_id
          AND q.receipt_location_id=b.location_id
        WHERE b.tenant_id=$1 AND l.active AND l.kind IN ('storage','pick-face') AND (t.expiry_date IS NULL OR t.expiry_date >= $2::date)
          AND NOT EXISTS (SELECT 1 FROM public.locations child WHERE child.tenant_id=l.tenant_id AND child.parent_id=l.id)
        GROUP BY b.product_id)
        SELECT count(*) products,count(*) FILTER (WHERE coalesce(a.quantity,0)<=p.reorder_point_milli+p.safety_stock_milli) low,
          (SELECT coalesce(sum(on_hand_milli),0) FROM public.stock_balances WHERE tenant_id=$1) on_hand,
          (SELECT coalesce(sum(reserved_milli),0) FROM public.stock_balances WHERE tenant_id=$1) reserved
        FROM public.products p LEFT JOIN available a ON a.product_id=p.id WHERE p.tenant_id=$1 AND p.active`, [tenant,businessDate]);
      return { ...await dashboardCounts(client,tenant), productCount:Number(r!.products), lowStockCount:Number(r!.low),
        onHand:formatQuantity(Number(r!.on_hand)), reserved:formatQuantity(Number(r!.reserved)), updatedAt };
    });
  }

  getReplenishmentSuggestions(tenant: string, inventory: readonly Row[], sites?: readonly string[]) {
    return this.read(tenant, async client => {
      if (sites?.length === 0) return { count:0, items:[] };
      const products = await rows(client, `SELECT id,sku,name,uom,reorder_point_milli,safety_stock_milli,max_stock_milli
        FROM public.products WHERE tenant_id=$1 AND active AND (reorder_point_milli>0 OR safety_stock_milli>0 OR max_stock_milli IS NOT NULL)`, [tenant]);
      const inbound = await rows(client, `SELECT l.product_id,sum(l.ordered_milli-l.received_milli) AS outstanding_milli
        FROM public.purchase_order_lines l JOIN public.purchase_orders o ON o.tenant_id=l.tenant_id AND o.id=l.purchase_order_id
        WHERE o.tenant_id=$1 AND o.status IN ('open','partially_received') AND ($2::text[] IS NULL OR o.warehouse_id=ANY($2))
        GROUP BY l.product_id`, [tenant, sites ?? null]);
      const offers = await rows(client, `SELECT o.product_id,o.supplier_id,s.name AS supplier_name,o.supplier_sku,
          o.order_multiple_milli,o.minimum_order_milli,o.preferred
        FROM public.product_suppliers o JOIN public.suppliers s ON s.tenant_id=o.tenant_id AND s.id=o.supplier_id
        WHERE o.tenant_id=$1 AND s.active ORDER BY o.product_id,o.preferred DESC,s.name,o.supplier_id`, [tenant]);
      return projectReplenishment(inventory, sites, products, inbound, offers);
    });
  }

  listMovements(tenant: string, sites: readonly string[], limit = 25) {
    return this.read(tenant, async client => {
      const events = await rows(client, `SELECT m.id,m.kind,m.quantity_milli,m.reason,m.reference,m.created_at,
          t.lot_code,to_char(t.expiry_date,'YYYY-MM-DD') AS expiry_date,p.sku,p.name AS product_name,
          src.code AS source_code,dst.code AS destination_code,sw.code AS source_warehouse_code,
          dw.code AS destination_warehouse_code,coalesce(u.display_name,m.actor_id) AS actor_name
        ${movementScope}
        LEFT JOIN public.lots t ON t.tenant_id=m.tenant_id AND t.id=m.lot_id
        LEFT JOIN public.warehouses sw ON sw.tenant_id=src.tenant_id AND sw.id=src.warehouse_id
        LEFT JOIN public.warehouses dw ON dw.tenant_id=dst.tenant_id AND dw.id=dst.warehouse_id
        LEFT JOIN public.user_accounts u ON u.tenant_id=m.tenant_id AND u.id=m.actor_id
        WHERE ${visibleMovement} ORDER BY m.created_at DESC,m.id DESC LIMIT $3`, [tenant,sites,limit]);
      return projectMovements(events.map(e => ({ ...e,created_at:(e.created_at as Date).toISOString() })));
    });
  }

  getValuationRows(q: ValuationQuery) {
    return this.read(q.tenantId, client => rows(client, valuationSql(true,!!q.endExclusive),
      q.endExclusive ? [q.tenantId,q.warehouseIds,q.endExclusive] : [q.tenantId,q.warehouseIds]));
  }

  getSalesReportRows(q: MovementReportQuery) {
    return this.read(q.tenantId, client => rows(client, salesSql(true), [q.tenantId, q.warehouseIds, q.start, q.endExclusive]));
  }

  getMovementReportRows(q: MovementReportQuery) {
    return this.read(q.tenantId, client => rows(client, `SELECT to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS report_date,
        m.kind,p.uom,count(*) AS movement_count,sum(m.quantity_milli) AS quantity_milli
      ${movementScope}
      WHERE ${visibleMovement} AND m.created_at >= $3 AND m.created_at < $4
        AND ($5::text IS NULL OR src.warehouse_id=$5 OR dst.warehouse_id=$5)
      GROUP BY report_date,m.kind,p.uom ORDER BY report_date DESC,m.kind,p.uom`,
    [q.tenantId,q.warehouseIds,q.start,q.endExclusive,q.warehouseId ?? null]));
  }

  getCapacityReportRows(q: CapacityReportQuery) {
    return this.read(q.tenantId, client => rows(client, `SELECT l.id AS location_id,l.warehouse_id,w.code AS warehouse_code,
        w.name AS warehouse_name,l.code AS location_code,l.name AS location_name,l.kind,l.capacity_cm3,
        b.product_id,b.on_hand_milli,p.sku,p.name AS product_name,p.uom,p.unit_volume_cm3
      FROM public.locations l JOIN public.warehouses w ON w.tenant_id=l.tenant_id AND w.id=l.warehouse_id
      LEFT JOIN public.stock_balances b ON b.tenant_id=l.tenant_id AND b.location_id=l.id AND b.on_hand_milli>0
      LEFT JOIN public.products p ON p.tenant_id=b.tenant_id AND p.id=b.product_id
      WHERE l.tenant_id=$1 AND l.warehouse_id=ANY($2::text[]) AND ($3::text IS NULL OR l.warehouse_id=$3)
        AND l.active AND l.kind IN ('receiving','storage','pick-face','shipping','quarantine') AND l.capacity_cm3 IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.locations child WHERE child.tenant_id=l.tenant_id AND child.parent_id=l.id AND child.active)
      ORDER BY w.code,l.code,p.sku`, [q.tenantId,q.warehouseIds,q.warehouseId ?? null]));
  }
}
