import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, type PostgresQueryClient } from '@squirrel/db';
import { DomainError, formatQuantity, parseQuantity } from '@squirrel/domain';
import { assertLotNotExpired, normalizedSerialNumbers, requestHash, type InventoryMutationContext,
  type PackOrderInput, type OrderPackageResult, type VoidOrderPackageInput, type ShipPackagesInput } from './inventory-mutation-repository.ts';

async function query<T>(client: PostgresQueryClient, sql: string, args: unknown[]) {
  return (await client.query(sql,args) as { rows: T[] }).rows;
}

// The caller holds the order and product locks until the audit and replay records commit.
export async function pack(client: PostgresQueryClient, { tenantId, actorId }: InventoryMutationContext,
  input: PackOrderInput, lines: { line_id: string; sku: string; tracking_mode: string }[]) {
  const { orderId } = input;
  const code = input.packageCode.trim();
  if (!code || code.length > 120 || /[\u0000-\u001f\u007f]/.test(code)) {
    throw new DomainError('PACKAGE_CODE_INVALID', 'Enter a package code with 1 to 120 printable characters.', 400);
  }
  if (!input.lines.length) throw new DomainError('PACKAGE_CONTENT_REQUIRED', 'Add at least one picked order line.', 400);
  const id = randomUUID(), createdAt = new Date().toISOString();
  const inserted = await query(client, `INSERT INTO public.order_packages
    (tenant_id,id,order_id,package_code,status,created_by,created_at) VALUES ($1,$2,$3,$4,'packed',$5,$6)
    ON CONFLICT DO NOTHING RETURNING id`, [tenantId,id,orderId,code,actorId,createdAt]);
  if (!inserted.length) throw new DomainError('PACKAGE_CODE_TAKEN', 'That package code is already used on this order.', 409);
  const packed: OrderPackageResult['lines'] = [];
  const seen = new Set<string>();
  for (const { lineId, quantity: raw, serialNumbers: scans } of input.lines) {
    if (seen.has(lineId)) throw new DomainError('DUPLICATE_ORDER_LINE', 'A package may include each order line once.', 400);
    seen.add(lineId);
    const line = lines.find(l => l.line_id === lineId);
    if (!line) throw new DomainError('ORDER_LINE_NOT_FOUND', 'That line does not belong to this order.', 404);
    const quantity = parseQuantity(raw);
    if (quantity <= 0) throw new DomainError('INVALID_QUANTITY', 'Package quantities must be positive.', 400);
    const serialNumbers = normalizedSerialNumbers(scans, quantity, line.tracking_mode === 'serial');
    const picks = await query<{ id: string; available: string }>(client, `SELECT pc.id,pc.quantity_milli-pc.shipped_milli-
      COALESCE((SELECT sum(a.quantity_milli) FROM public.order_package_allocations a
        JOIN public.order_packages p ON p.tenant_id=a.tenant_id AND p.id=a.package_id
        WHERE a.tenant_id=pc.tenant_id AND a.pick_confirmation_id=pc.id AND p.status='packed'),0) AS available
      FROM public.pick_confirmations pc WHERE pc.tenant_id=$1 AND pc.order_line_id=$2 AND pc.quantity_milli>pc.shipped_milli
      ORDER BY pc.picked_at,pc.id FOR UPDATE`, [tenantId,lineId]);
    const exceeded = () => new DomainError('PACKED_QUANTITY_EXCEEDED', 'Not enough picked quantity available for '+line.sku+'.', 409);
    if (picks.reduce((n,p) => n+Number(p.available),0) < quantity) throw exceeded();
    const groups = new Map<string,string[]>();
    if (serialNumbers.length) {
      const units = await query<{ id: string; serial_key: string; pick_id: string }>(client,
        `SELECT s.id,s.serial_key,ps.pick_confirmation_id AS pick_id FROM public.pick_confirmation_serial_units ps
         JOIN public.serial_units s ON s.tenant_id=ps.tenant_id AND s.id=ps.serial_unit_id
         WHERE ps.tenant_id=$1 AND ps.pick_confirmation_id=ANY($2::text[])
           AND (SELECT m.id FROM public.movement_serial_units link JOIN public.inventory_movements m
             ON m.tenant_id=link.tenant_id AND m.id=link.movement_id WHERE link.tenant_id=s.tenant_id AND link.serial_unit_id=s.id
             ORDER BY m.created_at DESC,m.id DESC LIMIT 1)=ps.movement_id
           AND NOT EXISTS (SELECT 1 FROM public.order_package_serial_units u WHERE u.tenant_id=s.tenant_id
             AND u.serial_unit_id=s.id AND u.status='assigned')`, [tenantId,picks.map(p => p.id)]);
      const available = new Map(units.map(u => [u.serial_key,u]));
      for (const number of serialNumbers) {
        const unit = available.get(number.toUpperCase());
        if (!unit) throw new DomainError('PACKAGE_SERIAL_NOT_AVAILABLE', 'Serial number '+number+' is not available on this pick.', 409);
        const group = groups.get(unit.pick_id) ?? [];
        group.push(unit.id);
        groups.set(unit.pick_id,group);
      }
    }
    let remaining = quantity;
    for (const pick of picks) {
      const units = groups.get(pick.id) ?? [];
      const amount = serialNumbers.length ? units.length*1000 : Math.min(remaining,Number(pick.available));
      if (amount > Number(pick.available)) throw exceeded();
      if (!amount) continue;
      const allocation = randomUUID();
      await client.query(`INSERT INTO public.order_package_allocations
        (tenant_id,id,order_id,package_id,order_line_id,pick_confirmation_id,quantity_milli)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [tenantId,allocation,orderId,id,lineId,pick.id,amount]);
      if (units.length) await client.query(`INSERT INTO public.order_package_serial_units
        (tenant_id,package_allocation_id,pick_confirmation_id,serial_unit_id,status)
        SELECT $1,$2,$3,unit,'assigned' FROM unnest($4::text[]) AS unit`, [tenantId,allocation,pick.id,units]);
      remaining -= amount;
    }
    if (remaining) throw exceeded();
    packed.push({ lineId, sku: line.sku, quantity: formatQuantity(quantity), serialNumbers });
  }
  return { packageId: id, result: { id, code, status: 'packed' as const, createdAt, lines: packed },
    details: { orderId, packageCode: code, lineCount: packed.length,
      lines: packed.map(({ serialNumbers, ...line }) => ({ ...line, serialCount: serialNumbers.length })) } };
}

export async function voidPackage(client: PostgresQueryClient, { tenantId, actorId }: InventoryMutationContext,
  { orderId, packageId, reason: raw }: VoidOrderPackageInput) {
  const reason = raw.trim();
  if (reason.length < 3 || reason.length > 240) throw new DomainError('PACKAGE_VOID_REASON_REQUIRED', 'Enter a cancellation reason between 3 and 240 characters.', 400);
  const [pkg] = await query<{ package_code: string; status: string }>(client,
    'SELECT package_code,status FROM public.order_packages WHERE tenant_id=$1 AND order_id=$2 AND id=$3 FOR UPDATE',
    [tenantId,orderId,packageId]);
  if (!pkg) throw new DomainError('ORDER_PACKAGE_NOT_FOUND', 'Package was not found on this order.', 404);
  if (pkg.status !== 'packed') throw new DomainError('ORDER_PACKAGE_NOT_PACKED', 'Only a packed, unshipped package can be cancelled.', 409);
  const voidedAt = new Date().toISOString();
  await client.query(`UPDATE public.order_packages SET status='void',voided_by=$3,voided_at=$4,void_reason=$5
    WHERE tenant_id=$1 AND id=$2`, [tenantId,packageId,actorId,voidedAt,reason]);
  await client.query(`UPDATE public.order_package_serial_units u SET status='released' FROM public.order_package_allocations a
    WHERE u.tenant_id=$1 AND a.tenant_id=u.tenant_id AND u.package_allocation_id=a.id AND a.package_id=$2 AND u.status='assigned'`,
  [tenantId,packageId]);
  return { packageId, result: { id: packageId, code: pkg.package_code, status: 'void' as const, reason, voidedAt },
    details: { orderId, packageCode: pkg.package_code, reason } };
}

type Allocation = { id: string; order_line_id: string; pick_confirmation_id: string; reservation_id: string;
  product_id: string; location_id: string; lot_id: string; lot_code: string; expiry_date: string | null;
  sku: string; tracking_mode: string; quantity_milli: string };

export async function ship(client: PostgresQueryClient, { tenantId, actorId, idempotencyKey }: InventoryMutationContext,
  { orderId, packageIds }: ShipPackagesInput, orderNumber: string) {
  if (!packageIds.length || new Set(packageIds).size !== packageIds.length) {
    throw new DomainError('PACKAGE_SELECTION_INVALID', 'Select one or more distinct packed packages to ship.', 400);
  }
  const packages = await query<{ id: string; status: string; package_code: string }>(client,
    'SELECT id,status,package_code FROM public.order_packages WHERE tenant_id=$1 AND order_id=$2 AND id=ANY($3::text[]) FOR UPDATE',
    [tenantId,orderId,packageIds]);
  if (packages.length !== packageIds.length) throw new DomainError('ORDER_PACKAGE_NOT_FOUND', 'Package was not found on this order.', 404);
  if (packages.some(p => p.status !== 'packed')) throw new DomainError('ORDER_PACKAGE_NOT_PACKED', 'Only packed packages can be shipped.', 409);
  const audit = new PostgresAuditEventWriter(client,tenantId);
  const shipments = [];
  const packageCodes: string[] = [];
  for (const packageId of packageIds) {
    const packageCode = packages.find(p => p.id === packageId)!.package_code;
    packageCodes.push(packageCode);
    const allocations = await query<Allocation>(client, `SELECT a.*,pc.reservation_id,pc.product_id,pc.location_id,
      r.lot_id,b.lot_code,to_char(b.expiry_date,'YYYY-MM-DD') AS expiry_date,p.sku,p.tracking_mode
      FROM public.order_package_allocations a
      JOIN public.pick_confirmations pc ON pc.tenant_id=a.tenant_id AND pc.id=a.pick_confirmation_id
      JOIN public.reservations r ON r.tenant_id=a.tenant_id AND r.id=pc.reservation_id
      JOIN public.products p ON p.tenant_id=a.tenant_id AND p.id=pc.product_id
      JOIN public.lots b ON b.tenant_id=a.tenant_id AND b.id=r.lot_id
      WHERE a.tenant_id=$1 AND a.package_id=$2 ORDER BY a.order_line_id,a.created_at,a.id FOR UPDATE OF pc,r`, [tenantId,packageId]);
    if (!allocations.length) throw new DomainError('EMPTY_ORDER_PACKAGE', 'A package without contents cannot be shipped.', 409);
    for (const a of allocations) {
      assertLotNotExpired({ id: a.lot_id, lot_code: a.lot_code, expiry_date: a.expiry_date });
      const amount = Number(a.quantity_milli);
      const units = await query<{ serial_unit_id: string }>(client, `SELECT u.serial_unit_id FROM public.order_package_serial_units u
        JOIN public.pick_confirmation_serial_units ps ON ps.tenant_id=u.tenant_id AND ps.pick_confirmation_id=u.pick_confirmation_id
          AND ps.serial_unit_id=u.serial_unit_id
        WHERE u.tenant_id=$1 AND u.package_allocation_id=$2 AND u.status='assigned'
          AND (SELECT m.id FROM public.movement_serial_units link JOIN public.inventory_movements m
            ON m.tenant_id=link.tenant_id AND m.id=link.movement_id WHERE link.tenant_id=u.tenant_id AND link.serial_unit_id=u.serial_unit_id
            ORDER BY m.created_at DESC,m.id DESC LIMIT 1)=ps.movement_id FOR UPDATE OF u`, [tenantId,a.id]);
      if (units.length*1000 !== (a.tracking_mode === 'serial' ? amount : 0)) {
        throw new DomainError('PACKAGE_SERIAL_MISMATCH', 'The package must retain the exact picked units.', 409);
      }
      const updated = await query(client, `UPDATE public.pick_confirmations pc SET shipped_milli=shipped_milli+$3
        WHERE tenant_id=$1 AND id=$2 AND shipped_milli+$3<=quantity_milli AND EXISTS (SELECT 1 FROM public.reservations r
          WHERE r.tenant_id=pc.tenant_id AND r.id=pc.reservation_id AND r.status='active' AND r.location_id=pc.location_id)
        RETURNING id`, [tenantId,a.pick_confirmation_id,amount]);
      if (!updated.length) throw new DomainError('PACKAGE_PICK_QUANTITY_CHANGED', 'The packed pick changed. Review the package.', 409);
      for (const table of ['stock_balances','lot_balances']) {
        const byLot = table === 'lot_balances';
        const changed = await query(client, `UPDATE public.${table} SET on_hand_milli=on_hand_milli-$4,reserved_milli=reserved_milli-$4,
          version=version+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND product_id=$2 AND location_id=$3
          AND reserved_milli >= $4 ${byLot ? 'AND lot_id=$5' : ''} RETURNING version`,
        [tenantId,a.product_id,a.location_id,amount,...(byLot ? [a.lot_id] : [])]);
        if (!changed.length) throw new DomainError('STOCK_CONFLICT', 'Stock changed. Reload the order.', 409);
      }
      const movement = randomUUID();
      await client.query(`INSERT INTO public.inventory_movements
        (tenant_id,id,kind,product_id,lot_id,source_location_id,quantity_milli,reason,reference,actor_id,idempotency_key,created_at)
        VALUES ($1,$2,'shipment',$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp())`,
      [tenantId,movement,a.product_id,a.lot_id,a.location_id,amount,'Customer shipment '+orderNumber+' · '+packageCode,
        orderNumber,actorId,requestHash({ idempotencyKey, allocation: a.id })]);
      await client.query('INSERT INTO public.package_shipments (tenant_id,package_allocation_id,movement_id) VALUES ($1,$2,$3)',
        [tenantId,a.id,movement]);
      if (units.length) {
        const ids = units.map(u => u.serial_unit_id);
        const fulfilled = await query(client, `UPDATE public.reservation_serial_units SET status='fulfilled',updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND reservation_id=$2 AND status='active' AND serial_unit_id=ANY($3::text[]) RETURNING serial_unit_id`,
        [tenantId,a.reservation_id,ids]);
        if (fulfilled.length !== units.length) throw new DomainError('SHIPMENT_SERIAL_RESERVATION_CHANGED', 'A serial reservation changed.', 409);
        await client.query(`INSERT INTO public.movement_serial_units (tenant_id,movement_id,serial_unit_id,created_at)
          SELECT $1,$2,id,clock_timestamp() FROM unnest($3::text[]) AS id`, [tenantId,movement,ids]);
        await client.query(`UPDATE public.order_package_serial_units SET status='shipped'
          WHERE tenant_id=$1 AND package_allocation_id=$2 AND status='assigned'`, [tenantId,a.id]);
      }
      await client.query(`UPDATE public.reservations SET status='fulfilled' WHERE tenant_id=$1 AND id=$2 AND quantity_milli=(
        SELECT sum(shipped_milli) FROM public.pick_confirmations WHERE tenant_id=$1 AND reservation_id=$2)`, [tenantId,a.reservation_id]);
      await client.query('UPDATE public.order_lines SET shipped_milli=shipped_milli+$3 WHERE tenant_id=$1 AND id=$2',
        [tenantId,a.order_line_id,amount]);
      await audit.append({ actorId, action: 'inventory.shipment.post', resourceType: 'inventory_movement', resourceId: movement,
        details: { sku: a.sku, orderNumber, packageId, packageCode, pickConfirmationId: a.pick_confirmation_id,
          lotCode: a.lot_code, expiryDate: a.expiry_date } });
      shipments.push({ packageCode, lineId: a.order_line_id, sku: a.sku, locationId: a.location_id,
        lotCode: a.lot_code, expiryDate: a.expiry_date, quantity: formatQuantity(amount) });
    }
    await client.query(`UPDATE public.order_packages SET status='shipped',shipped_at=clock_timestamp()
      WHERE tenant_id=$1 AND id=$2`, [tenantId,packageId]);
  }
  const unshipped = await query(client, `SELECT id FROM public.order_lines WHERE tenant_id=$1 AND order_id=$2
    AND shipped_milli<requested_milli LIMIT 1`, [tenantId,orderId]);
  const complete = !unshipped.length;
  const shippedAt = complete ? new Date().toISOString() : null;
  if (complete) await client.query("UPDATE public.orders SET status='shipped',shipped_at=$3 WHERE tenant_id=$1 AND id=$2",
    [tenantId,orderId,shippedAt]);
  return { result: { orderId, orderNumber, status: complete ? 'shipped' : 'partially_shipped', shippedAt, packageCodes, shipments, committed: true as const },
    details: { packageCount: packageCodes.length, packageCodes, shipmentCount: shipments.length, complete } };
}
