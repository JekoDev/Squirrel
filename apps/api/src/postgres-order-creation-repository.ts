import { checkCapacity, receiveReturn } from './postgres-receipts.ts';
import type { CustomerReturnInput, CustomerReturnResult } from './inventory-mutation-repository.ts';
import { pack, voidPackage, ship } from './postgres-packages.ts';
import type { PackOrderInput, OrderPackageResult, VoidOrderPackageInput, OrderPackageVoidResult,
  ShipPackagesInput, ShipmentResult } from './inventory-mutation-repository.ts';
import { planOrderPicks, assertLotNotExpired, type FulfillmentInput, type PickResult } from './inventory-mutation-repository.ts';
import type { PickTaskAssignee, PickTaskAssignmentContext, PickTaskAssignmentInput, PickTaskAssignmentResult } from './inventory-mutation-repository.ts';
import type { BackorderReservationResult, OrderCancellationResult } from './inventory-mutation-repository.ts';
import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import { DomainError, currencyMinorUnits, formatQuantity, parseQuantity } from '@squirrel/domain';
import { normalizedName } from './customer-repository.ts';
import { businessDate, lotRotationOrder, requestHash, type CreateOrderInput, type InventoryMutationContext,
  type InventoryMutationRepository, type OrderCreationResult, type ReservationAllocation } from './inventory-mutation-repository.ts';

type Product = { id: string; sku: string; tracking_mode: string; rotation_policy: 'fifo' | 'lifo' | 'fefo';
  sale_price_minor: string | null; tax_rate_bps: number | null; tax_profile: string | null };
type Candidate = { location_id: string; code: string; lot_id: string; lot_code: string; expiry: string | null; available: string };
type Customer = { id: string; name: string; name_key: string; active: boolean };

async function rows<T>(client: PostgresQueryClient, sql: string, values: unknown[]): Promise<T[]> {
  return (await client.query(sql, values) as { rows: T[] }).rows;
}

function deny(): never {
  throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have edit access to this warehouse.', 403);
}

async function resolveCustomer(client: PostgresQueryClient, context: InventoryMutationContext, input: CreateOrderInput,
  allWarehouses: boolean, audit: PostgresAuditEventWriter): Promise<Customer> {
  const name = input.customerName === undefined ? undefined : normalizedName(input.customerName);
  if (!input.customerId && !name) throw new DomainError('CUSTOMER_REQUIRED', 'Select a customer or provide a customer name.');
  if (name && !input.customerId && allWarehouses) {
    const id = randomUUID();
    const [created] = await rows<Customer>(client, `INSERT INTO public.customers
      (tenant_id, id, name, name_key, created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,now(),now())
      ON CONFLICT (tenant_id, name_key) DO NOTHING RETURNING id, name, name_key, active`,
    [context.tenantId, id, name.name, name.nameKey, context.actorId]);
    if (created) {
      await audit.append({ actorId: context.actorId, action: 'customers.create_from_order', resourceType: 'customer',
        resourceId: id, details: { source: 'order_creation' } });
      return created;
    }
  }
  const [customer] = await rows<Customer>(client, `SELECT id, name, name_key, active FROM public.customers
    WHERE tenant_id=$1 AND ${input.customerId ? 'id' : 'name_key'}=$2 FOR SHARE`,
  [context.tenantId, input.customerId ?? name?.nameKey]);
  if (!customer && !input.customerId) deny();
  if (!customer || (!customer.active && input.customerId)) throw new DomainError('CUSTOMER_NOT_FOUND', 'Select an active customer.', 404);
  if (!customer.active) throw new DomainError('CUSTOMER_INACTIVE', 'This customer is inactive.', 409);
  if (name && customer.name_key !== name.nameKey) throw new DomainError('CUSTOMER_CHANGED', 'Review the changed customer before ordering.', 409);
  return customer;
}

async function allocate(client: PostgresQueryClient, tenant: string, warehouse: string, product: Product,
  lineId: string, requested: number, allocations: ReservationAllocation[]) {
  const serial = product.tracking_mode === 'serial';
  if (serial && requested % 1000) throw new DomainError('SERIAL_QUANTITY_MUST_BE_WHOLE', 'Serial-tracked order quantities must be whole units.');
  const candidates = await rows<Candidate>(client, `SELECT lb.location_id, locations.code, lb.lot_id, lots.lot_code,
      to_char(lots.expiry_date,'YYYY-MM-DD') AS expiry,
      lb.on_hand_milli - lb.reserved_milli - COALESCE((SELECT sum(q.pending_milli) FROM public.quality_inspections q
        WHERE q.tenant_id=lb.tenant_id AND q.lot_id=lb.lot_id AND q.receipt_location_id=lb.location_id AND q.pending_milli>0),0) AS available
    FROM public.lot_balances lb
    JOIN public.locations ON locations.tenant_id=lb.tenant_id AND locations.id=lb.location_id
    JOIN public.lots ON lots.tenant_id=lb.tenant_id AND lots.id=lb.lot_id
    WHERE lb.tenant_id=$1 AND lb.product_id=$2 AND locations.warehouse_id=$3 AND locations.active
      AND locations.kind IN ('storage','pick-face') AND lb.on_hand_milli>lb.reserved_milli
      AND NOT EXISTS (SELECT 1 FROM public.locations child WHERE child.tenant_id=lb.tenant_id AND child.parent_id=locations.id)
      AND (lots.expiry_date IS NULL OR lots.expiry_date >= $4::date)
    ORDER BY ${lotRotationOrder(product.rotation_policy, true)}
    FOR UPDATE OF lb FOR SHARE OF locations`, [tenant, product.id, warehouse, businessDate()]);
  let remaining = requested;
  for (const candidate of candidates) {
    if (!remaining) break;
    const { lot_id: lot, location_id: location } = candidate;
    let quantity = Math.min(remaining, Number(candidate.available));
    if (quantity <= 0) continue;
    const units = serial ? await rows<{ id: string }>(client, `SELECT s.id FROM public.serial_units s
      WHERE s.tenant_id=$1 AND s.product_id=$2 AND s.lot_id=$3
        AND (SELECT m.destination_location_id FROM public.movement_serial_units link
          JOIN public.inventory_movements m ON m.tenant_id=link.tenant_id AND m.id=link.movement_id
          WHERE link.tenant_id=s.tenant_id AND link.serial_unit_id=s.id ORDER BY m.created_at DESC,m.id DESC LIMIT 1)=$4
        AND (SELECT q.status FROM public.quality_inspection_serial_units q WHERE q.tenant_id=s.tenant_id AND q.serial_unit_id=s.id
          ORDER BY q.updated_at DESC,q.quality_inspection_id DESC LIMIT 1)='accepted'
        AND NOT EXISTS (SELECT 1 FROM public.reservation_serial_units r
          WHERE r.tenant_id=s.tenant_id AND r.serial_unit_id=s.id AND r.status='active')
      ORDER BY s.serial_key COLLATE "C" LIMIT $5`, [tenant, product.id, lot, location, Math.floor(quantity / 1000)]) : [];
    if (serial) quantity = units.length * 1000;
    if (!quantity) continue;
    for (const table of ['stock_balances', 'lot_balances']) {
      const byLot = table === 'lot_balances';
      const changed = await rows(client, `UPDATE public.${table} SET reserved_milli=reserved_milli+$4,
        version=version+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND product_id=$2 AND location_id=$3
        AND on_hand_milli-reserved_milli >= $4 ${byLot ? 'AND lot_id=$5' : ''} RETURNING version`,
      [tenant, product.id, location, quantity, ...(byLot ? [lot] : [])]);
      if (changed.length !== 1) throw new DomainError('STOCK_CONFLICT', 'Stock changed. Reload the order.', 409);
    }
    const id = randomUUID();
    await client.query(`INSERT INTO public.reservations
      (tenant_id,id,order_line_id,product_id,lot_id,location_id,quantity_milli,status,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'active',clock_timestamp())`, [tenant, id, lineId, product.id, lot, location, quantity]);
    if (units.length) await client.query(`INSERT INTO public.reservation_serial_units
      (tenant_id,reservation_id,product_id,lot_id,serial_unit_id,status,created_at,updated_at)
      SELECT $1,$2,$3,$4,unit,'active',now(),now() FROM unnest($5::text[]) AS unit`,
    [tenant, id, product.id, lot, units.map(unit => unit.id)]);
    allocations.push({ sku: product.sku, location: candidate.code, lotCode: candidate.lot_code,
      expiryDate: candidate.expiry, quantity: formatQuantity(quantity) });
    remaining -= quantity;
  }
  return remaining;
}

type Order = { order_number: string; warehouse_id: string; status: string };
type Line = Product & { barcode: string | null; internal_barcode: string | null; unit_volume_cm3: string | null; active: boolean; line_id: string; requested_milli: string; shipped_milli: string; picked: string; reserved: string };

export class PostgresOrderCreationRepository implements Pick<InventoryMutationRepository,
  'createOrder' | 'cancelOrder' | 'reserveOrderBackorders' | 'listPickAssignees' | 'assignPickTask' | 'pickOrder'
  | 'packOrder' | 'voidOrderPackage' | 'shipOrder' | 'receiveCustomerReturn'> {
  constructor(private readonly pool: PostgresConnectionPool) {}

  listPickAssignees(tenantId: string, warehouseId: string) {
    return withPostgresTenantTransaction(this.pool, tenantId, client => rows<PickTaskAssignee>(client,
      `SELECT u.id,u.display_name AS "displayName",u.role FROM public.user_accounts u
       WHERE u.tenant_id=$1 AND u.active AND u.role IN ('admin','warehouse_manager','operator')
         AND (u.role='admin' OR EXISTS (SELECT 1 FROM public.user_warehouse_access g
           WHERE g.tenant_id=u.tenant_id AND g.user_id=u.id AND g.warehouse_id=$2 AND g.access_level='edit'))
       ORDER BY CASE u.role WHEN 'warehouse_manager' THEN 0 WHEN 'operator' THEN 1 ELSE 2 END,u.display_name,u.id`,
      [tenantId, warehouseId]));
  }

  async assignPickTask({ tenantId, actorId }: PickTaskAssignmentContext, orderId: string,
    { assignedUserId, expectedVersion }: PickTaskAssignmentInput): Promise<PickTaskAssignmentResult> {
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      const users = await rows<PickTaskAssignee>(client, `SELECT id,display_name AS "displayName",role
        FROM public.user_accounts WHERE tenant_id=$1 AND id IN ($2,$3) AND active
        AND role IN ('admin','warehouse_manager','operator') ORDER BY id FOR SHARE`, [tenantId, actorId, assignedUserId]);
      const actor = users.find(user => user.id === actorId);
      if (!actor || actor.role === 'operator') throw new DomainError('FORBIDDEN', 'You do not have permission to assign pick tasks.', 403);
      const [order] = await rows<Order>(client, `SELECT warehouse_id FROM public.orders
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, orderId]);
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      const grants = await rows<{ user_id: string }>(client, `SELECT user_id FROM public.user_warehouse_access
        WHERE tenant_id=$1 AND warehouse_id=$2 AND user_id IN ($3,$4) AND access_level='edit' ORDER BY user_id FOR SHARE`,
      [tenantId, order.warehouse_id, actorId, assignedUserId]);
      const editable = (user: PickTaskAssignee) => user.role === 'admin' || grants.some(g => g.user_id === user.id);
      if (!editable(actor)) throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have edit access to this warehouse.', 403);
      const [task] = await rows<{ id: string; version: number; status: string; assigned_user_id: string | null }>(client,
        `SELECT id,version,status,assigned_user_id FROM public.order_pick_tasks
         WHERE tenant_id=$1 AND order_id=$2 FOR UPDATE`, [tenantId, orderId]);
      if (!task) throw new DomainError('PICK_TASK_NOT_FOUND', 'This order has no open picking task.', 404);
      if (task.version !== expectedVersion) {
        throw new DomainError('PICK_TASK_VERSION_CONFLICT', 'The pick task changed. Reload the order before assigning it.', 409);
      }
      if (['completed','cancelled'].includes(task.status)) {
        throw new DomainError('PICK_TASK_CLOSED', 'A completed or cancelled pick task cannot be assigned.', 409);
      }
      const assignee = users.find(user => user.id === assignedUserId && editable(user));
      if (assignedUserId !== null && !assignee) {
        throw new DomainError('PICK_ASSIGNEE_NOT_ELIGIBLE', 'Choose an active picker with edit access to this warehouse.', 400);
      }
      const assignedUserName = assignee?.displayName ?? null;
      const result = { id: task.id, assignedUserId, assignedUserName };
      if (task.assigned_user_id === assignedUserId) return { ...result, status: task.status, version: task.version };
      const picked = await rows(client, `SELECT 1 FROM public.pick_confirmations p JOIN public.order_lines l
        ON l.tenant_id=p.tenant_id AND l.id=p.order_line_id WHERE p.tenant_id=$1 AND l.order_id=$2 LIMIT 1`, [tenantId, orderId]);
      const status = picked.length ? 'in_progress' : assignedUserId ? 'assigned' : 'open';
      const occurredAt = new Date().toISOString();
      await client.query(`UPDATE public.order_pick_tasks SET assigned_user_id=$3,assigned_by=$4,assigned_at=$5,
        status=$6,version=version+1,updated_at=$7 WHERE tenant_id=$1 AND id=$2`,
      [tenantId, task.id, assignedUserId, assignedUserId ? actorId : null, assignedUserId ? occurredAt : null, status, occurredAt]);
      await new PostgresAuditEventWriter(client, tenantId).append({
        actorId, action: 'orders.pick_task.assign', resourceType: 'order_pick_task', resourceId: task.id,
        details: { orderId, previousAssignedUserId: task.assigned_user_id, assignedUserId, assignedUserName, status }, occurredAt,
      });
      return { ...result, status, version: task.version + 1 };
    });
  }

  pickOrder(context: InventoryMutationContext, input: FulfillmentInput) {
    const { tenantId, actorId, idempotencyKey: requestKey } = context;
    const { orderId } = input;
    return this.changeOrder<PickResult>(context, orderId, 'orders.pick.confirm', async (client, order, lines) => {
      const audit = new PostgresAuditEventWriter(client, tenantId);
      const [task] = await rows<{ id: string; assigned_user_id: string | null }>(client,
        `SELECT id,assigned_user_id FROM public.order_pick_tasks WHERE tenant_id=$1 AND order_id=$2 FOR UPDATE`, [tenantId, orderId]);
      if (task?.assigned_user_id && task.assigned_user_id !== actorId) {
        throw new DomainError('PICK_TASK_ASSIGNED_TO_OTHER', 'This pick task is assigned to another warehouse user.', 403);
      }
      const [staging] = await rows<{ id: string; code: string; warehouseId: string; capacity_cm3: string | null }>(client,
        `SELECT id,code,warehouse_id AS "warehouseId",capacity_cm3 FROM public.locations l
         WHERE tenant_id=$1 AND warehouse_id=$2 AND kind='shipping' AND active
           AND NOT EXISTS (SELECT 1 FROM public.locations c WHERE c.tenant_id=l.tenant_id AND c.parent_id=l.id)
         ORDER BY code LIMIT 1 FOR UPDATE`, [tenantId, order.warehouse_id]);
      if (!staging) throw new DomainError('WAREHOUSE_SHIPPING_LOCATION_REQUIRED', 'The order warehouse has no active shipping leaf location.', 409);
      const allocations = await rows<{ id: string; location_id: string; warehouseId: string; code: string; quantity_milli: string }>(client,
        `SELECT r.*,l.code,l.warehouse_id AS "warehouseId",b.lot_code,to_char(b.expiry_date,'YYYY-MM-DD') AS expiry_date,0 AS picked_milli
         FROM public.reservations r JOIN public.locations l ON l.tenant_id=r.tenant_id AND l.id=r.location_id
         JOIN public.lots b ON b.tenant_id=r.tenant_id AND b.id=r.lot_id
         JOIN public.order_lines ol ON ol.tenant_id=r.tenant_id AND ol.id=r.order_line_id
         WHERE r.tenant_id=$1 AND ol.order_id=$2 AND r.status='active' AND l.active AND l.kind IN ('storage','pick-face')
           AND NOT EXISTS (SELECT 1 FROM public.locations c WHERE c.tenant_id=l.tenant_id AND c.parent_id=l.id)
           AND NOT EXISTS (SELECT 1 FROM public.pick_confirmations pc WHERE pc.tenant_id=r.tenant_id AND pc.reservation_id=r.id)
         ORDER BY r.order_line_id,r.created_at,r.id FOR UPDATE OF r FOR SHARE OF l`, [tenantId, orderId]);
      const serials = new Map<string, Array<{ id: string; serialKey: string; serialNumber: string }>>();
      const units = await rows<{ id: string; reservation_id: string; serialKey: string; serialNumber: string }>(client,
        `SELECT s.id,u.reservation_id,s.serial_key AS "serialKey",s.serial_number AS "serialNumber"
         FROM public.reservation_serial_units u JOIN public.serial_units s ON s.tenant_id=u.tenant_id AND s.id=u.serial_unit_id
         JOIN public.reservations r ON r.tenant_id=u.tenant_id AND r.id=u.reservation_id
         WHERE u.tenant_id=$1 AND u.reservation_id=ANY($2::text[]) AND u.status='active'
           AND (SELECT m.destination_location_id FROM public.movement_serial_units link
             JOIN public.inventory_movements m ON m.tenant_id=link.tenant_id AND m.id=link.movement_id
             WHERE link.tenant_id=s.tenant_id AND link.serial_unit_id=s.id ORDER BY m.created_at DESC,m.id DESC LIMIT 1)=r.location_id
           AND (SELECT q.status FROM public.quality_inspection_serial_units q WHERE q.tenant_id=s.tenant_id AND q.serial_unit_id=s.id
             ORDER BY q.updated_at DESC,q.quality_inspection_id DESC LIMIT 1)='accepted' FOR UPDATE OF u`,
        [tenantId, allocations.map(a => a.id)]);
      for (const unit of units) {
        const group = serials.get(unit.reservation_id) ?? [];
        group.push(unit);
        serials.set(unit.reservation_id, group);
      }
      const locations = new Map(allocations.map(a => [a.location_id, { ...a, id: a.location_id }]));
      const { plannedPicks, verifiedLocationScans } = planOrderPicks(input, lines.map(l => ({ ...l, id: l.line_id })),
        allocations, serials, staging, order.warehouse_id, id => locations.get(id)!);
      if (task && !task.assigned_user_id) {
        await client.query(`UPDATE public.order_pick_tasks SET assigned_user_id=$3,assigned_by=$3,assigned_at=now(),
          status='in_progress',version=version+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, task.id, actorId]);
        await audit.append({ actorId, action: 'orders.pick_task.claim', resourceType: 'order_pick_task', resourceId: task.id,
          details: { orderId, assignedUserId: actorId } });
      }
      const picks: PickResult['picks'] = [];
      let total = 0;
      for (const { lineId, allocation, quantity, serialUnitIds } of plannedPicks) {
        const product = String(allocation.product_id), source = String(allocation.location_id), lot = String(allocation.lot_id);
        const lotCode = String(allocation.lot_code), expiryDate = allocation.expiry_date as string | null;
        if (staging.capacity_cm3 !== null && lines.find(l => l.line_id === lineId)?.unit_volume_cm3 == null) {
          throw new DomainError("PRODUCT_VOLUME_REQUIRED", "Set the product volume before picking into this location.", 409);
        }
        assertLotNotExpired({ id: lot, lot_code: lotCode, expiry_date: expiryDate });
        const reservation = String(allocation.id), movement = randomUUID(), confirmation = randomUUID();
        for (const table of ['stock_balances','lot_balances']) {
          const byLot = table === 'lot_balances';
          const changed = await rows(client, `UPDATE public.${table} SET on_hand_milli=on_hand_milli-$4,reserved_milli=reserved_milli-$4,
            version=version+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND product_id=$2 AND location_id=$3
            AND reserved_milli >= $4 ${byLot ? 'AND lot_id=$5' : ''} RETURNING version`,
          [tenantId,product,source,quantity,...(byLot ? [lot] : [])]);
          if (!changed.length) throw new DomainError('STOCK_CONFLICT', 'Stock changed. Reload the order.', 409);
          await client.query(`INSERT INTO public.${table} AS b
            (tenant_id,product_id,location_id,on_hand_milli,reserved_milli,updated_at${byLot ? ',lot_id' : ''})
            VALUES ($1,$2,$3,$4,$4,clock_timestamp()${byLot ? ',$5' : ''})
            ON CONFLICT (tenant_id,${byLot ? 'lot_id' : 'product_id'},location_id) DO UPDATE SET
            on_hand_milli=b.on_hand_milli+$4,reserved_milli=b.reserved_milli+$4,version=b.version+1,updated_at=clock_timestamp()`,
          [tenantId,product,staging.id,quantity,...(byLot ? [lot] : [])]);
        }
        await client.query(`INSERT INTO public.inventory_movements
          (tenant_id,id,kind,product_id,lot_id,source_location_id,destination_location_id,quantity_milli,reason,reference,actor_id,idempotency_key,created_at)
          VALUES ($1,$2,'transfer',$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp())`,
        [tenantId,movement,product,lot,source,staging.id,quantity,'Pick for order '+order.order_number,order.order_number,actorId,
          requestHash({ requestKey, reservation })]);
        const split = quantity < Number(allocation.quantity_milli);
        const target = split ? randomUUID() : reservation;
        if (split) {
          await client.query(`UPDATE public.reservations SET quantity_milli=quantity_milli-$3 WHERE tenant_id=$1 AND id=$2`,
            [tenantId,reservation,quantity]);
          await client.query(`INSERT INTO public.reservations
            (tenant_id,id,order_line_id,product_id,lot_id,location_id,quantity_milli,status,created_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,'active',clock_timestamp())`, [tenantId,target,lineId,product,lot,staging.id,quantity]);
          if (serialUnitIds.length) await client.query(`UPDATE public.reservation_serial_units SET reservation_id=$3,updated_at=now()
            WHERE tenant_id=$1 AND reservation_id=$2 AND serial_unit_id=ANY($4::text[]) AND status='active'`,
          [tenantId,reservation,target,serialUnitIds]);
        } else {
          await client.query('UPDATE public.reservations SET location_id=$3 WHERE tenant_id=$1 AND id=$2', [tenantId,reservation,staging.id]);
        }
        await client.query(`INSERT INTO public.pick_confirmations
          (tenant_id,id,order_line_id,reservation_id,product_id,location_id,quantity_milli,actor_id,picked_at,movement_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp(),$9)`, [tenantId,confirmation,lineId,target,product,staging.id,quantity,actorId,movement]);
        if (serialUnitIds.length) {
          await client.query(`INSERT INTO public.movement_serial_units (tenant_id,movement_id,serial_unit_id,created_at)
            SELECT $1,$2,id,clock_timestamp() FROM unnest($3::text[]) AS id`, [tenantId,movement,serialUnitIds]);
          await client.query(`INSERT INTO public.pick_confirmation_serial_units
            (tenant_id,pick_confirmation_id,reservation_id,movement_id,serial_unit_id,created_at)
            SELECT $1,$2,$3,$4,id,clock_timestamp() FROM unnest($5::text[]) AS id`, [tenantId,confirmation,target,movement,serialUnitIds]);
        }
        await audit.append({ actorId, action: 'inventory.pick.post', resourceType: 'inventory_movement', resourceId: movement,
          details: { orderNumber: order.order_number, from: source, to: staging.code, sourceLocationScanCode: verifiedLocationScans.get(source),
            locationScanCode: staging.code, lotCode, quantity: formatQuantity(quantity) } });
        picks.push({ lineId, sourceLocationId: source, locationId: staging.id, lotCode, expiryDate, quantity: formatQuantity(quantity) });
        total += quantity;
      }
      await checkCapacity(client, tenantId, staging);
      const remaining = allocations.some(a => !plannedPicks.some(p => p.allocation.id === a.id && p.quantity === Number(a.quantity_milli)));
      await client.query(`UPDATE public.order_pick_tasks SET status=$3,version=version+1,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND order_id=$2`, [tenantId,orderId,remaining ? 'in_progress' : 'completed']);
      const complete = lines.every(line => Number(line.picked) + plannedPicks.filter(p => p.lineId === line.line_id)
        .reduce((n,p) => n+p.quantity,0) >= Number(line.requested_milli));
      const status = lines.some(l => Number(l.shipped_milli)) ? 'partially_shipped' : complete ? 'picked' : 'partially_picked';
      return { result: { orderId, orderNumber: order.order_number, status, picks, committed: true, requestKey },
        details: { pickLineCount: picks.length, quantity: formatQuantity(total),
          locationScans: [...verifiedLocationScans].map(([locationId,locationScanCode]) => ({ locationId,locationScanCode })) } };
    }, input);
  }

  packOrder(context: InventoryMutationContext, input: PackOrderInput) {
    return this.changeOrder<OrderPackageResult>(context, input.orderId, 'orders.package.create',
      (client, _order, lines) => pack(client, context, input, lines), input);
  }

  voidOrderPackage(context: InventoryMutationContext, input: VoidOrderPackageInput) {
    return this.changeOrder<OrderPackageVoidResult>(context, input.orderId, 'orders.package.void',
      client => voidPackage(client, context, input), input);
  }

  shipOrder(context: InventoryMutationContext, input: ShipPackagesInput) {
    return this.changeOrder<ShipmentResult>(context, input.orderId, 'orders.ship',
      (client, order) => ship(client, context, input, order.order_number), input);
  }

  receiveCustomerReturn(context: InventoryMutationContext, orderId: string, input: CustomerReturnInput) {
    return this.changeOrder<CustomerReturnResult>(context, orderId, 'orders.return.receive',
      (client, order, lines) => receiveReturn(client, context, orderId, order, lines.find(l => l.line_id === input.lineId), input),
      { orderId, ...input });
  }

  private async changeOrder<T extends CustomerReturnResult | PickResult | BackorderReservationResult | OrderCancellationResult
    | OrderPackageResult | OrderPackageVoidResult | ShipmentResult>(
    context: InventoryMutationContext, orderId: string, action: string,
    change: (client: PostgresQueryClient, order: Order, lines: Line[]) => Promise<{ result: T; details: Record<string, unknown>; packageId?: string; returnId?: string }>,
    request: object = { orderId },
  ) {
    const { tenantId, actorId, idempotencyKey: key } = context;
    const hash = requestHash(request);
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['inventory', tenantId, key])]);
      const [actor] = await rows<{ role: string }>(client, `SELECT role FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role IN ('admin','warehouse_manager','operator') FOR SHARE`, [tenantId, actorId]);
      if (!actor) deny();
      const [order] = await rows<Order>(client, `SELECT order_number,warehouse_id,status FROM public.orders
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, orderId]);
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
      if (actor.role !== 'admin') {
        const grant = await rows(client, `SELECT warehouse_id FROM public.user_warehouse_access
          WHERE tenant_id=$1 AND user_id=$2 AND warehouse_id=$3 AND access_level='edit' FOR SHARE`,
        [tenantId, actorId, order.warehouse_id]);
        if (!grant.length) deny();
      }
      const [previous] = await rows<{ action: string; request_hash: string; response_json: T }>(client,
        'SELECT action,request_hash,response_json FROM public.inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$2', [tenantId, key]);
      if (previous) {
        if (previous.action !== action || previous.request_hash !== hash) throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'That request key was already used.', 409);
        return { result: previous.response_json, replayed: true };
      }
      if (order.status !== 'reserved' && !(action === 'orders.return.receive' && order.status === 'shipped')) {
        const code = action === 'orders.cancel' ? 'ORDER_NOT_CANCELLABLE'
          : action === 'orders.pick.confirm' ? 'ORDER_NOT_PICKABLE'
          : action === 'orders.ship' ? 'ORDER_NOT_SHIPPABLE'
          : action.startsWith('orders.package.') ? 'ORDER_NOT_PACKABLE' : 'BACKORDER_ORDER_CLOSED';
        throw new DomainError(code, 'This order is no longer open.', 409);
      }
      // All order mutations lock products in the same order as initial allocation.
      const lines = await rows<Line>(client, `SELECT p.id,p.sku,p.rotation_policy,p.tracking_mode,p.active,p.unit_volume_cm3,p.barcode,p.internal_barcode,
          l.id AS line_id,l.requested_milli,l.shipped_milli,
          COALESCE((SELECT sum(pc.quantity_milli) FROM public.pick_confirmations pc
            WHERE pc.tenant_id=l.tenant_id AND pc.order_line_id=l.id),0) AS picked,
          COALESCE((SELECT sum(r.quantity_milli - COALESCE((SELECT sum(pc.shipped_milli) FROM public.pick_confirmations pc
            WHERE pc.tenant_id=r.tenant_id AND pc.reservation_id=r.id),0)) FROM public.reservations r
            WHERE r.tenant_id=l.tenant_id AND r.order_line_id=l.id AND r.status='active'),0) AS reserved
        FROM public.order_lines l JOIN public.products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
        WHERE l.tenant_id=$1 AND l.order_id=$2 ORDER BY p.id COLLATE "C",l.id FOR UPDATE OF p`, [tenantId, orderId]);
      const { result, details, packageId, returnId } = await change(client, order, lines);
      await new PostgresAuditEventWriter(client, tenantId).append({
        actorId, action, resourceType: returnId ? 'customer_return' : packageId ? 'order_package' : 'order',
        resourceId: returnId ?? packageId ?? orderId,
        details: { orderNumber: order.order_number, ...details },
      });
      await client.query(`INSERT INTO public.inventory_idempotency (tenant_id,idempotency_key,action,request_hash,response_json,created_at)
        VALUES ($1,$2,$3,$4,$5::jsonb,now())`, [tenantId, key, action, hash, JSON.stringify(result)]);
      return { result, replayed: false };
    });
  }

  async reserveOrderBackorders(context: InventoryMutationContext, orderId: string) {
    return this.changeOrder<BackorderReservationResult>(context, orderId, 'orders.backorders.reserve', async (client, order, lines) => {
      const reservations: BackorderReservationResult['reservations'] = [];
      const backorders: BackorderReservationResult['backorders'] = [];
      let added = 0;
      for (const line of lines) {
        const demand = Number(line.requested_milli) - Number(line.shipped_milli) - Number(line.reserved);
        if (demand <= 0) continue;
        const allocations: ReservationAllocation[] = [];
        const remaining = line.active ? await allocate(client, context.tenantId, order.warehouse_id, line, line.line_id, demand, allocations) : demand;
        added += demand - remaining;
        reservations.push(...allocations.map(a => ({ ...a, lineId: line.line_id })));
        if (remaining) backorders.push({ lineId: line.line_id, sku: line.sku, quantity: formatQuantity(remaining) });
      }
      if (!added && !backorders.length) throw new DomainError('NO_BACKORDER_QUANTITY', 'This order has no unreserved quantity to allocate.', 409);
      if (added) await client.query(`INSERT INTO public.order_pick_tasks AS task (tenant_id,id,order_id,status,created_at,updated_at)
        VALUES ($1,$2,$3,'open',now(),now()) ON CONFLICT (tenant_id,order_id) DO UPDATE SET
          status=CASE WHEN task.assigned_user_id IS NULL THEN 'open' ELSE 'assigned' END,
          version=task.version+1,updated_at=clock_timestamp() WHERE task.status='completed'`,
      [context.tenantId, randomUUID(), orderId]);
      const status = lines.some(l => Number(l.shipped_milli)>0) ? 'partially_shipped'
        : lines.some(l => Number(l.picked)>0) ? 'partially_picked' : backorders.length ? 'backordered' : 'reserved';
      const newlyReserved = formatQuantity(added);
      return {
        result: { orderId, orderNumber: order.order_number, status, reservations, backorders, newlyReserved,
          committed: true, requestKey: context.idempotencyKey },
        details: { newlyReserved, reservationCount: reservations.length, remainingBackorderLineCount: backorders.length },
      };
    });
  }

  async cancelOrder(context: InventoryMutationContext, orderId: string) {
    const { tenantId } = context;
    return this.changeOrder<OrderCancellationResult>(context, orderId, 'orders.cancel', async (client, order, lines) => {
      if (lines.some(l => Number(l.shipped_milli)>0)) throw new DomainError('ORDER_HAS_SHIPPED_STOCK', 'Shipped goods require a return.', 409);
      if (lines.some(l => Number(l.picked)>0)) throw new DomainError('ORDER_HAS_PICKED_STOCK', 'This order has picked stock.', 409);
      const active = await rows<{ id: string; product_id: string; lot_id: string; location_id: string; quantity_milli: string }>(client,
        `SELECT r.id,r.product_id,r.lot_id,r.location_id,r.quantity_milli FROM public.reservations r
          JOIN public.order_lines l ON l.tenant_id=r.tenant_id AND l.id=r.order_line_id
          WHERE r.tenant_id=$1 AND l.order_id=$2 AND r.status='active' ORDER BY r.id FOR UPDATE OF r`, [tenantId, orderId]);
      for (const r of active) {
        for (const table of ['stock_balances', 'lot_balances']) {
          const lot = table === 'lot_balances';
          const changed = await rows(client, `UPDATE public.${table} SET reserved_milli=reserved_milli-$4,
            version=version+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND product_id=$2 AND location_id=$3
            AND reserved_milli >= $4 ${lot ? 'AND lot_id=$5' : ''} RETURNING version`,
          [tenantId, r.product_id, r.location_id, r.quantity_milli, ...(lot ? [r.lot_id] : [])]);
          if (changed.length !== 1) throw new DomainError('STOCK_CONFLICT', 'Reserved stock does not match the order.', 409);
        }
        await client.query(`UPDATE public.reservation_serial_units SET status='released',updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND reservation_id=$2 AND status='active'`, [tenantId, r.id]);
        await client.query("UPDATE public.reservations SET status='released' WHERE tenant_id=$1 AND id=$2", [tenantId, r.id]);
      }
      await client.query("UPDATE public.orders SET status='cancelled' WHERE tenant_id=$1 AND id=$2", [tenantId, orderId]);
      await client.query(`UPDATE public.order_pick_tasks SET status='cancelled',assigned_user_id=NULL,assigned_by=NULL,
        assigned_at=NULL,version=version+1,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND order_id=$2 AND status NOT IN ('completed','cancelled')`, [tenantId, orderId]);
      return {
        result: { orderId, orderNumber: order.order_number, status: 'cancelled', releasedReservationCount: active.length, committed: true },
        details: { releasedReservationCount: active.length },
      };
    });
  }

  async createOrder(context: InventoryMutationContext, input: CreateOrderInput) {
    const { tenantId, actorId, idempotencyKey: key } = context;
    const hash = requestHash(input);
    const action = 'orders.create_and_reserve';
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['inventory', tenantId, key])]);
      const [user] = await rows<{ role: string }>(client, `SELECT role FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role IN ('admin','warehouse_manager','operator') FOR SHARE`, [tenantId, actorId]);
      if (!user) deny();
      const sites = await rows<{ id: string; code: string; currency: string }>(client, `SELECT w.id,w.code,t.base_currency AS currency
        FROM public.warehouses w JOIN public.tenants t ON t.id=w.tenant_id WHERE w.tenant_id=$1 ORDER BY w.code COLLATE "C"`, [tenantId]);
      const grants = new Set((await rows<{ warehouse_id: string }>(client, `SELECT warehouse_id FROM public.user_warehouse_access
        WHERE tenant_id=$1 AND user_id=$2 AND access_level='edit' ORDER BY warehouse_id FOR SHARE`, [tenantId, actorId])).map(g => g.warehouse_id));
      const editable = (site: { id: string }) => user.role === 'admin' || grants.has(site.id);
      const site = sites.find(w => editable(w) && (!input.warehouseId || input.warehouseId === w.id));
      if (!site) deny();
      const [previous] = await rows<{ action: string; request_hash: string; response_json: OrderCreationResult }>(client,
        'SELECT action,request_hash,response_json FROM public.inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$2', [tenantId, key]);
      if (previous) {
        if (previous.action !== action || previous.request_hash !== hash) throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'That request key was already used.', 409);
        if (previous.response_json.warehouseId !== site.id) deny();
        return { result: previous.response_json, replayed: true };
      }
      if (!input.lines.length || input.lines.length > 20) throw new DomainError('INVALID_ORDER', 'An order needs 1 to 20 lines.');
      currencyMinorUnits(site.currency);
      const shipping = await rows(client, `SELECT id FROM public.locations l WHERE l.tenant_id=$1 AND l.warehouse_id=$2
        AND l.kind='shipping' AND l.active AND NOT EXISTS (SELECT 1 FROM public.locations c WHERE c.tenant_id=l.tenant_id AND c.parent_id=l.id)
        ORDER BY code LIMIT 1 FOR SHARE`, [tenantId, site.id]);
      if (!shipping.length) throw new DomainError('WAREHOUSE_SHIPPING_LOCATION_REQUIRED', 'Add an active shipping leaf location to this warehouse.', 409);
      const audit = new PostgresAuditEventWriter(client, tenantId);
      const customer = await resolveCustomer(client, context, input, sites.every(editable), audit);
      // A consistent lock order prevents opposite line orders from deadlocking.
      const products = await rows<Product>(client, `SELECT id,sku,tracking_mode,rotation_policy,sale_price_minor,tax_rate_bps,tax_profile
        FROM public.products WHERE tenant_id=$1 AND active AND (sku=ANY($2::text[]) OR id=ANY($2::text[]))
        ORDER BY id COLLATE "C" FOR UPDATE`, [tenantId, input.lines.map(line => line.sku)]);
      const orderId = randomUUID();
      const orderNumber = 'SO-' + randomUUID().slice(0, 8).toUpperCase();
      await client.query(`INSERT INTO public.orders (tenant_id,id,order_number,customer_id,customer_name,currency_code,warehouse_id,status,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'reserved',now())`, [tenantId, orderId, orderNumber, customer.id, customer.name, site.currency, site.id]);
      const reservations: ReservationAllocation[] = [];
      const backorders: OrderCreationResult['backorders'] = [];
      let short = 0;
      for (const line of input.lines) {
        const matches = products.filter(p => p.sku === line.sku || p.id === line.sku);
        const product = matches[0];
        if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'No active product matches this line.', 404);
        if (matches.length > 1) throw new DomainError('AMBIGUOUS_PRODUCT', 'Select a unique product.', 409);
        const requested = parseQuantity(line.quantity);
        const lineId = randomUUID();
        await client.query(`INSERT INTO public.order_lines (tenant_id,id,order_id,product_id,requested_milli,unit_price_minor,tax_rate_bps,tax_profile)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [tenantId, lineId, orderId, product.id, requested, product.sale_price_minor, product.tax_rate_bps, product.tax_profile]);
        const remaining = await allocate(client, tenantId, site.id, product, lineId, requested, reservations);
        if (remaining && !input.allowBackorder) throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK',
          product.sku + ' is short by ' + formatQuantity(remaining) + '. No order was created.', 409);
        short += remaining;
        if (remaining) backorders.push({ lineId, sku: product.sku, quantity: formatQuantity(remaining) });
      }
      if (reservations.length) await client.query(`INSERT INTO public.order_pick_tasks (tenant_id,id,order_id,status,created_at,updated_at)
        VALUES ($1,$2,$3,'open',now(),now())`, [tenantId, randomUUID(), orderId]);
      await audit.append({ actorId, action, resourceType: 'order', resourceId: orderId,
        details: { orderNumber, warehouseCode: site.code, reservationCount: reservations.length,
          backorderLineCount: backorders.length, backorderedQuantity: formatQuantity(short) } });
      const result: OrderCreationResult = { orderId, orderNumber, customerName: customer.name, warehouseId: site.id, warehouseCode: site.code,
        status: short ? 'backordered' : 'reserved', reservations, backorders, committed: true, requestKey: key };
      await client.query(`INSERT INTO public.inventory_idempotency (tenant_id,idempotency_key,action,request_hash,response_json,created_at)
        VALUES ($1,$2,$3,$4,$5::jsonb,now())`, [tenantId, key, action, hash, JSON.stringify(result)]);
      return { result, replayed: false };
    });
  }
}
