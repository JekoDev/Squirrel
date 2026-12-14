import type { PostgresQueryClient as Client } from '@squirrel/db';
import { formatQuantity } from '@squirrel/domain';
import { projectOrder, type InventoryReadRow as Row } from './inventory-read-repository.ts';

async function query(client: Client, sql: string, values: unknown[]) {
  return (await client.query(sql, values) as { rows: Row[] }).rows;
}

function group(rows: Row[], key: string) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const id = String(row[key]);
    const items = groups.get(id) ?? [];
    items.push(row);
    groups.set(id, items);
  }
  return (id: unknown) => groups.get(String(id)) ?? [];
}

function iso(value: unknown) {
  return value instanceof Date ? value.toISOString() : null;
}

// Collect lines, reservations, serials and packages in batches bounded by the visible order IDs.
// All queries run on one repeatable-read connection.
export async function readOrders(client: Client, tenantId: string, exact?: string, sites?: readonly string[]) {
  if (sites?.length === 0) return [];
  const orders = await query(client, `SELECT o.*,w.code AS warehouse_code,w.name AS warehouse_name,
      dest.id AS destination_id,dest.code AS destination_code,t.id AS task_id,t.status AS task_status,
      t.assigned_user_id,t.assigned_at,t.version,t.updated_at,u.display_name AS assigned_user_name,
      assigner.display_name AS assigned_by_name
    FROM public.orders o JOIN public.warehouses w ON w.tenant_id=o.tenant_id AND w.id=o.warehouse_id
    LEFT JOIN public.order_pick_tasks t ON t.tenant_id=o.tenant_id AND t.order_id=o.id
    LEFT JOIN public.user_accounts u ON u.tenant_id=t.tenant_id AND u.id=t.assigned_user_id
    LEFT JOIN public.user_accounts assigner ON assigner.tenant_id=t.tenant_id AND assigner.id=t.assigned_by
    LEFT JOIN LATERAL (SELECT l.id,l.code FROM public.locations l
      WHERE l.tenant_id=o.tenant_id AND l.warehouse_id=o.warehouse_id AND l.kind='shipping' AND l.active
        AND NOT EXISTS (SELECT 1 FROM public.locations child WHERE child.tenant_id=l.tenant_id AND child.parent_id=l.id)
      ORDER BY l.code LIMIT 1) dest ON true
    WHERE o.tenant_id=$1 AND ($2::text IS NULL OR o.order_number=$2)
      AND ($3::text[] IS NULL OR o.warehouse_id=ANY($3))
    ORDER BY o.created_at DESC,o.id DESC LIMIT $4`, [tenantId,exact ?? null,sites ?? null,exact === undefined ? 50 : 1]);
  if (!orders.length) return [];
  const args = [tenantId, orders.map(o => o.id)];
  const lines = await query(client, `SELECT l.*,p.sku,p.name,p.uom,p.tracking_mode,p.barcode,p.internal_barcode
    FROM public.order_lines l JOIN public.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
    WHERE l.tenant_id=$1 AND l.order_id=ANY($2::text[]) ORDER BY l.order_id,p.sku,l.id`, args);
  const lineArgs = [tenantId,lines.map(l => l.id)];
  const reservations = await query(client, `SELECT r.id,r.order_line_id,r.location_id,r.status,r.quantity_milli,
      loc.code AS location_code,loc.kind IN ('storage','pick-face') AND loc.active AND NOT EXISTS
        (SELECT 1 FROM public.locations c WHERE c.tenant_id=loc.tenant_id AND c.parent_id=loc.id) AS pickable,
      lot.id AS lot_id,lot.lot_code,to_char(lot.expiry_date,'YYYY-MM-DD') AS expiry_date,
      ARRAY(SELECT s.serial_number FROM public.reservation_serial_units rs
        JOIN public.serial_units s ON s.tenant_id=rs.tenant_id AND s.id=rs.serial_unit_id
        WHERE rs.tenant_id=r.tenant_id AND rs.reservation_id=r.id AND rs.status='active'
          AND NOT EXISTS (SELECT 1 FROM public.pick_confirmation_serial_units ps WHERE ps.tenant_id=rs.tenant_id
            AND ps.reservation_id=rs.reservation_id AND ps.serial_unit_id=rs.serial_unit_id)
        ORDER BY s.serial_key COLLATE "C") AS serials
    FROM public.reservations r JOIN public.lots lot ON lot.tenant_id=r.tenant_id AND lot.id=r.lot_id
    JOIN public.locations loc ON loc.tenant_id=r.tenant_id AND loc.id=r.location_id
    WHERE r.tenant_id=$1 AND r.order_line_id=ANY($2::text[])
    ORDER BY r.order_line_id,lot.expiry_date NULLS LAST,lot.lot_code,r.created_at,r.id`, lineArgs);
  const picks = await query(client, `SELECT pc.id,pc.order_line_id,pc.reservation_id,pc.quantity_milli,pc.shipped_milli,
      coalesce((SELECT sum(a.quantity_milli) FROM public.order_package_allocations a
        JOIN public.order_packages p ON p.tenant_id=a.tenant_id AND p.id=a.package_id
        WHERE a.tenant_id=pc.tenant_id AND a.pick_confirmation_id=pc.id AND p.status='packed'),0) AS packed
    FROM public.pick_confirmations pc WHERE pc.tenant_id=$1 AND pc.order_line_id=ANY($2::text[])`, lineArgs);
  const serials = await query(client, `SELECT pc.order_line_id,s.lot_id,s.serial_number,
      last_move.id=ps.movement_id AND NOT EXISTS (SELECT 1 FROM public.order_package_serial_units u
        WHERE u.tenant_id=s.tenant_id AND u.serial_unit_id=s.id AND u.status='assigned') AS packable,
      last_move.kind='shipment' AND a.order_line_id=pc.order_line_id AND NOT EXISTS (
        SELECT 1 FROM public.customer_return_receipts cr JOIN public.movement_serial_units link
          ON link.tenant_id=cr.tenant_id AND link.movement_id=cr.inventory_movement_id
        WHERE cr.tenant_id=s.tenant_id AND cr.order_line_id=pc.order_line_id AND link.serial_unit_id=s.id) AS returnable
    FROM public.pick_confirmations pc JOIN public.pick_confirmation_serial_units ps
      ON ps.tenant_id=pc.tenant_id AND ps.pick_confirmation_id=pc.id
    JOIN public.serial_units s ON s.tenant_id=ps.tenant_id AND s.id=ps.serial_unit_id
    JOIN LATERAL (SELECT m.id,m.kind FROM public.movement_serial_units link
      JOIN public.inventory_movements m ON m.tenant_id=link.tenant_id AND m.id=link.movement_id
      WHERE link.tenant_id=s.tenant_id AND link.serial_unit_id=s.id
      ORDER BY m.created_at DESC,m.id DESC LIMIT 1) last_move ON true
    LEFT JOIN public.package_shipments sh ON sh.tenant_id=s.tenant_id AND sh.movement_id=last_move.id
    LEFT JOIN public.order_package_allocations a ON a.tenant_id=sh.tenant_id AND a.id=sh.package_allocation_id
    WHERE pc.tenant_id=$1 AND pc.order_line_id=ANY($2::text[]) ORDER BY s.serial_key COLLATE "C"`, lineArgs);
  const returns = await query(client, `SELECT order_line_id,lot_id,sum(quantity_milli) AS returned
    FROM public.customer_return_receipts WHERE tenant_id=$1 AND order_line_id=ANY($2::text[])
    GROUP BY order_line_id,lot_id`, lineArgs);
  const packages = await query(client, `SELECT id,order_id,package_code,status,created_at,shipped_at,voided_at,void_reason
    FROM public.order_packages WHERE tenant_id=$1 AND order_id=ANY($2::text[]) ORDER BY created_at,id`, args);
  const allocations = await query(client, `SELECT a.package_id,a.order_line_id,p.sku,a.quantity_milli,
      ARRAY(SELECT s.serial_number FROM public.order_package_serial_units ps
        JOIN public.serial_units s ON s.tenant_id=ps.tenant_id AND s.id=ps.serial_unit_id
        WHERE ps.tenant_id=a.tenant_id AND ps.package_allocation_id=a.id ORDER BY s.serial_key COLLATE "C") AS serials
    FROM public.order_package_allocations a JOIN public.order_lines l ON l.tenant_id=a.tenant_id AND l.id=a.order_line_id
    JOIN public.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
    WHERE a.tenant_id=$1 AND a.order_id=ANY($2::text[]) ORDER BY a.package_id,p.sku,a.id`, args);

  const picksFor = group(picks,'reservation_id');
  const unitsFor = group(serials,'order_line_id');
  const reservationsFor = group(reservations,'order_line_id');
  const returnsFor = group(returns,'order_line_id');
  const linesFor = group(lines,'order_id');
  const packagesFor = group(packages,'order_id');
  const allocationsFor = group(allocations,'package_id');

  function packageView(pkg: Row) {
    const contents = new Map<string,{ sku:unknown; quantity:number; serialNumbers:string[] }>();
    for (const a of allocationsFor(pkg.id)) {
      const key = String(a.order_line_id);
      const item = contents.get(key) ?? { sku:a.sku,quantity:0,serialNumbers:[] };
      item.quantity += Number(a.quantity_milli);
      item.serialNumbers.push(...a.serials as string[]);
      contents.set(key,item);
    }
    return {
      id:pkg.id,code:pkg.package_code,status:pkg.status,createdAt:iso(pkg.created_at),
      shippedAt:iso(pkg.shipped_at),voidedAt:iso(pkg.voided_at),voidReason:pkg.void_reason,
      lines:[...contents].map(([lineId,item]) => ({ lineId,sku:item.sku,quantity:formatQuantity(item.quantity),
        serialNumbers:item.serialNumbers.sort((a,b) => a.toUpperCase().localeCompare(b.toUpperCase(),'en')) })),
    };
  }

  function lineView(line: Row) {
    const units = unitsFor(line.id);
    const lots = new Map<unknown,{ lotId:unknown; lotCode:unknown; expiryDate:unknown; shipped:number }>();
    const returned = new Map(returnsFor(line.id).map(r => [r.lot_id,Number(r.returned)]));
    const pickSources: Row[] = [];
    let reserved = 0, picked = 0, shippable = 0, packable = 0;
    for (const r of reservationsFor(line.id)) {
      const lot = lots.get(r.lot_id) ?? { lotId:r.lot_id,lotCode:r.lot_code,expiryDate:r.expiry_date,shipped:0 };
      let remaining = Number(r.quantity_milli), shipped = 0;
      for (const pc of picksFor(r.id)) {
        const amount = Number(pc.quantity_milli), sent = Number(pc.shipped_milli);
        remaining -= amount;
        shipped += sent;
        picked += amount;
        shippable += amount-sent;
        packable += Math.max(0,amount-sent-Number(pc.packed));
      }
      lot.shipped += shipped;
      lots.set(r.lot_id,lot);
      if (r.status !== 'active') continue;
      reserved += Number(r.quantity_milli)-shipped;
      if (r.pickable && remaining>0) pickSources.push({ locationId:r.location_id,locationCode:r.location_code,
        remaining:formatQuantity(remaining),serialNumbers:r.serials });
    }
    const details = {
      pickSources,packableSerialNumbers:units.filter(u => u.packable).map(u => u.serial_number),
      lots:[...lots.values()].map(({lotCode,expiryDate}) => ({lotCode,expiryDate})),
      returnLots:[...lots.values()].filter(l => l.shipped>0).map(l => {
        const received = returned.get(l.lotId) ?? 0;
        return { ...l,shipped:formatQuantity(l.shipped),returned:formatQuantity(received),
          returnable:formatQuantity(Math.max(0,l.shipped-received)),
          serialNumbers:units.filter(u => u.lot_id===l.lotId && u.returnable).map(u => u.serial_number) };
      }),
    };
    return { ...line,reserved_milli:reserved,picked_milli:picked,shippable_milli:shippable,packable_milli:packable,details };
  }

  return orders.map(o => projectOrder(
    { ...o,created_at:iso(o.created_at),shipped_at:iso(o.shipped_at) },linesFor(o.id).map(lineView),
    o.destination_id ? { id:o.destination_id,code:o.destination_code } : undefined,
    o.task_id ? { id:o.task_id,status:o.task_status,assigned_user_id:o.assigned_user_id,assigned_user_name:o.assigned_user_name,
      assigned_by_name:o.assigned_by_name,assigned_at:iso(o.assigned_at),version:o.version,updated_at:iso(o.updated_at) } : undefined,
    packagesFor(o.id).map(packageView),line => line.details as Row));
}
