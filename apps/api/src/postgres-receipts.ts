import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import { DomainError, formatQuantity, parseQuantity } from '@squirrel/domain';
import { normalizedSerialNumbers, requestHash, validateLocationScan, validateReceiptBarcode,
  validDate, type ReceiptInput, type ReceiptResult, type InventoryMutationRepository, type CustomerReturnInput, type InventoryMutationContext } from './inventory-mutation-repository.ts';

async function query<T>(client: PostgresQueryClient, sql: string, values: unknown[]) {
  return (await client.query(sql, values) as { rows: T[] }).rows;
}

type Product = { id: string; sku: string; tracking_mode: string; barcode: string | null;
  internal_barcode: string | null; unit_volume_cm3: string | null };
type Destination = { id: string; warehouse_id: string; code: string; kind: string; capacity_cm3: string | null; parent: boolean };

export async function receivingLocation(client: PostgresQueryClient, tenantId: string, locationId: string) {
  const [location] = await query<Destination>(client, `SELECT id,warehouse_id,code,kind,capacity_cm3,
    EXISTS (SELECT 1 FROM public.locations child WHERE child.tenant_id=l.tenant_id AND child.parent_id=l.id) AS parent
    FROM public.locations l WHERE l.tenant_id=$1 AND l.id=$2 AND l.active FOR UPDATE`, [tenantId,locationId]);
  if (!location) throw new DomainError('LOCATION_NOT_FOUND', 'That warehouse location is not available.', 404);
  if (location.parent) throw new DomainError('LOCATION_NOT_LEAF', 'Choose a leaf location.', 409);
  if (location.kind !== 'receiving') throw new DomainError('LOCATION_NOT_ALLOWED', 'Choose a receiving location.');
  return location;
}

export async function checkCapacity(client: PostgresQueryClient, tenantId: string, destination: { id: string; capacity_cm3: string | null }) {
  if (destination.capacity_cm3 === null) return;
  const [usage] = await query<{ unknown: boolean; used: string }>(client,
    `SELECT bool_or(p.unit_volume_cm3 IS NULL) AS unknown,sum(b.on_hand_milli::numeric*p.unit_volume_cm3) AS used
     FROM public.stock_balances b JOIN public.products p ON p.tenant_id=b.tenant_id AND p.id=b.product_id
     WHERE b.tenant_id=$1 AND b.location_id=$2 AND b.on_hand_milli>0`, [tenantId,destination.id]);
  if (!usage || usage.unknown) throw new DomainError('LOCATION_CAPACITY_UNKNOWN_STOCK_VOLUME', 'The destination contains stock without volume.', 409);
  if (BigInt(usage.used) > BigInt(destination.capacity_cm3)*1000n) throw new DomainError('LOCATION_CAPACITY_EXCEEDED', 'Not enough destination capacity.', 409);
}

// Product and receiving location must be locked by the caller before updating both projections.
async function receivePending(client: PostgresQueryClient, { tenantId, actorId, idempotencyKey }: InventoryMutationContext,
  product: Product, destination: Destination, lotId: string, amount: number, units: string[], reason: string, reference: string | null) {
  if (destination.capacity_cm3 !== null && product.unit_volume_cm3 === null) {
    throw new DomainError('PRODUCT_VOLUME_REQUIRED', 'Set the product volume before receiving into this location.', 409);
  }
  for (const table of ['stock_balances','lot_balances']) {
    const byLot = table === 'lot_balances';
    await client.query(`INSERT INTO public.${table} AS b
      (tenant_id,product_id,location_id,on_hand_milli,updated_at${byLot ? ',lot_id' : ''})
      VALUES ($1,$2,$3,$4,clock_timestamp()${byLot ? ',$5' : ''})
      ON CONFLICT (tenant_id,${byLot ? 'lot_id' : 'product_id'},location_id) DO UPDATE SET
      on_hand_milli=b.on_hand_milli+$4,version=b.version+1,updated_at=clock_timestamp()`,
    [tenantId,product.id,destination.id,amount,...(byLot ? [lotId] : [])]);
  }
  await checkCapacity(client,tenantId,destination);
  const movementId = randomUUID(), qualityInspectionId = randomUUID();
  await client.query(`INSERT INTO public.inventory_movements
    (tenant_id,id,kind,product_id,lot_id,destination_location_id,quantity_milli,reason,reference,actor_id,idempotency_key,created_at)
    VALUES ($1,$2,'receipt',$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp())`,
  [tenantId,movementId,product.id,lotId,destination.id,amount,reason,reference,actorId,requestHash({ receipt: idempotencyKey })]);
  await client.query(`INSERT INTO public.quality_inspections
    (tenant_id,id,inventory_movement_id,product_id,lot_id,receipt_location_id,quantity_milli,pending_milli,status,created_by,updated_by,created_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$7,'pending',$8,$8,clock_timestamp(),clock_timestamp())`,
  [tenantId,qualityInspectionId,movementId,product.id,lotId,destination.id,amount,actorId]);
  if (units.length) {
    await client.query(`INSERT INTO public.movement_serial_units (tenant_id,movement_id,serial_unit_id,created_at)
      SELECT $1,$2,id,clock_timestamp() FROM unnest($3::text[]) AS id`, [tenantId,movementId,units]);
    await client.query(`INSERT INTO public.quality_inspection_serial_units
      (tenant_id,quality_inspection_id,serial_unit_id,product_id,lot_id,status,updated_at)
      SELECT $1,$2,id,$4,$5,'pending',clock_timestamp() FROM unnest($3::text[]) AS id`,
    [tenantId,qualityInspectionId,units,product.id,lotId]);
  }
  return { movementId, qualityInspectionId, qualityStatus: 'pending' as const };
}

export async function receiveReturn(client: PostgresQueryClient, context: InventoryMutationContext, orderId: string,
  order: { order_number: string; warehouse_id: string }, product: Product | undefined, input: CustomerReturnInput) {
  const { tenantId, actorId } = context;
  const { lineId, lotId, locationId } = input;
  if (!product) throw new DomainError('ORDER_LINE_NOT_FOUND', 'That line does not belong to this order.', 404);
  validateReceiptBarcode({ barcode: product.barcode, internalBarcode: product.internal_barcode }, input.barcode);
  const [lot] = await query<{ lot_code: string }>(client,
    'SELECT lot_code FROM public.lots WHERE tenant_id=$1 AND id=$2 AND product_id=$3', [tenantId,lotId,product.id]);
  if (!lot) throw new DomainError('LOT_NOT_FOUND', 'That batch does not belong to this product.', 404);
  const destination = await receivingLocation(client,tenantId,locationId);
  if (destination.warehouse_id !== order.warehouse_id) {
    throw new DomainError('RETURN_WAREHOUSE_MISMATCH', 'Customer returns must be received into the order warehouse.', 409);
  }
  validateLocationScan(destination,input.locationScanCode);
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 240) throw new DomainError('RETURN_REASON_REQUIRED', 'Enter a return reason between 3 and 240 characters.', 400);
  const amount = parseQuantity(input.quantity);
  if (amount <= 0) throw new DomainError('INVALID_QUANTITY', 'Return quantities must be positive.', 400);
  const serialNumbers = normalizedSerialNumbers(input.serialNumbers,amount,product.tracking_mode === 'serial');
  const [balance] = await query<{ remaining: string }>(client, `SELECT COALESCE(sum(m.quantity_milli),0)-
    COALESCE((SELECT sum(r.quantity_milli) FROM public.customer_return_receipts r
      WHERE r.tenant_id=$1 AND r.order_line_id=$2 AND r.lot_id=$3),0) AS remaining
    FROM public.order_package_allocations a
    JOIN public.package_shipments s ON s.tenant_id=a.tenant_id AND s.package_allocation_id=a.id
    JOIN public.inventory_movements m ON m.tenant_id=s.tenant_id AND m.id=s.movement_id
    WHERE a.tenant_id=$1 AND a.order_line_id=$2 AND m.lot_id=$3 AND m.kind='shipment'`, [tenantId,lineId,lotId]);
  const remaining = Number(balance?.remaining ?? 0);
  if (remaining <= 0) throw new DomainError('NO_RETURNABLE_SHIPMENT', 'There is no unreturned shipped quantity for this item and batch.', 409);
  if (amount > remaining) throw new DomainError('RETURN_QUANTITY_EXCEEDED', 'Only '+formatQuantity(remaining)+' remains returnable for this item and batch.', 409);
  let units: string[] = [];
  if (serialNumbers.length) {
    const eligible = await query<{ id: string }>(client, `SELECT u.id FROM public.serial_units u
      JOIN LATERAL (SELECT m.id,m.kind FROM public.movement_serial_units link JOIN public.inventory_movements m
        ON m.tenant_id=link.tenant_id AND m.id=link.movement_id WHERE link.tenant_id=u.tenant_id AND link.serial_unit_id=u.id
        ORDER BY m.created_at DESC,m.id DESC LIMIT 1) last_move ON last_move.kind='shipment'
      JOIN public.package_shipments s ON s.tenant_id=u.tenant_id AND s.movement_id=last_move.id
      JOIN public.order_package_allocations a ON a.tenant_id=s.tenant_id AND a.id=s.package_allocation_id
      WHERE u.tenant_id=$1 AND a.order_line_id=$2 AND u.lot_id=$3 AND u.product_id=$4 AND u.serial_key=ANY($5::text[])
        AND NOT EXISTS (SELECT 1 FROM public.customer_return_receipts r JOIN public.movement_serial_units link
          ON link.tenant_id=r.tenant_id AND link.movement_id=r.inventory_movement_id
          WHERE r.tenant_id=u.tenant_id AND r.order_line_id=$2 AND link.serial_unit_id=u.id)`,
    [tenantId,lineId,lotId,product.id,serialNumbers.map(n => n.toUpperCase())]);
    if (eligible.length !== serialNumbers.length) throw new DomainError('SERIAL_NOT_RETURNABLE', 'Each scanned serial number must belong to this shipment and be unreturned.', 409);
    units = eligible.map(u => u.id);
  }
  const receipt = await receivePending(client,context,product,destination,lotId,amount,units,'Customer return: '+reason,order.order_number);
  const returnId = randomUUID(), quantity = formatQuantity(amount);
  await client.query(`INSERT INTO public.customer_return_receipts
    (tenant_id,id,order_id,order_line_id,product_id,lot_id,receiving_location_id,inventory_movement_id,quality_inspection_id,quantity_milli,reason,actor_id,received_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,clock_timestamp())`,
  [tenantId,returnId,orderId,lineId,product.id,lotId,locationId,receipt.movementId,receipt.qualityInspectionId,amount,reason,actorId]);
  return { returnId, result: { ...receipt, returnId, orderId, orderNumber: order.order_number, lineId, sku: product.sku,
      lotId, lotCode: lot.lot_code, receivingLocationId: locationId, quantity,
      returnableRemaining: formatQuantity(remaining-amount), committed: true as const },
    details: { sku: product.sku, lotCode: lot.lot_code, quantity, receivingLocation: destination.code,
      qualityInspectionId: receipt.qualityInspectionId, serialNumbers } };
}

export async function receiveSupplierStock(client: PostgresQueryClient, context: InventoryMutationContext,
  product: Product, destination: Destination, input: Omit<ReceiptInput, 'sku'>, reference: string | null) {
  const { tenantId } = context;
  const barcode = validateReceiptBarcode({ barcode: product.barcode, internalBarcode: product.internal_barcode },input.barcode);
  const locationScanCode = validateLocationScan(destination,input.locationScanCode);
  const amount = parseQuantity(input.quantity);
  if (amount <= 0) throw new DomainError('INVALID_QUANTITY', 'Receipt quantities must be positive.', 400);
  const lotCode = input.lotCode.trim().toUpperCase(), expiryDate = input.expiryDate ?? null;
  if (!lotCode || lotCode.length > 64) throw new DomainError('INVALID_LOT_CODE', 'Enter a batch code up to 64 characters.');
  if (expiryDate !== null && (!validDate(expiryDate) || expiryDate.startsWith('0000-'))) {
    throw new DomainError('INVALID_EXPIRY_DATE', 'Enter a real calendar date in YYYY-MM-DD format.');
  }
  const [existing] = await query<{ id: string; expiry: string | null }>(client,
    `SELECT id,to_char(expiry_date,'YYYY-MM-DD') AS expiry FROM public.lots
     WHERE tenant_id=$1 AND product_id=$2 AND lot_code=$3`, [tenantId,product.id,lotCode]);
  if (existing && existing.expiry !== expiryDate) throw new DomainError('LOT_EXPIRY_CONFLICT', 'That batch already has a different expiry date.', 409);
  const lotId = existing?.id ?? randomUUID();
  if (!existing) await client.query(`INSERT INTO public.lots (tenant_id,id,product_id,lot_code,expiry_date,created_at)
    VALUES ($1,$2,$3,$4,$5,clock_timestamp())`, [tenantId,lotId,product.id,lotCode,expiryDate]);
  const serials = normalizedSerialNumbers(input.serialNumbers,amount,product.tracking_mode === 'serial');
  const units = serials.map(() => randomUUID());
  if (units.length) {
    const inserted = await query(client, `INSERT INTO public.serial_units
      (tenant_id,id,product_id,lot_id,serial_number,serial_key,created_at)
      SELECT $1,id,$2,$3,num,serial_key,clock_timestamp() FROM unnest($4::text[],$5::text[],$6::text[]) AS u(id,num,serial_key)
      ON CONFLICT (tenant_id,product_id,serial_key) DO NOTHING RETURNING id`,
    [tenantId,product.id,lotId,units,serials,serials.map(s => s.toUpperCase())]);
    if (inserted.length !== units.length) throw new DomainError('SERIAL_ALREADY_REGISTERED', 'A serial number is already registered for this product.', 409);
  }
  const receipt = await receivePending(client,context,product,destination,lotId,amount,units,input.reason ?? 'Supplier receipt',reference);
  return { receipt, barcode, locationScanCode, lotId, lotCode, expiryDate, amount };
}

// Direct supplier receipts and customer returns share the pending inspection transaction.
export class PostgresReceiptRepository implements Pick<InventoryMutationRepository, 'receive'> {
  constructor(private readonly pool: PostgresConnectionPool) {}

  receive(context: InventoryMutationContext, input: ReceiptInput) {
    const { tenantId, actorId, idempotencyKey: key } = context;
    const action = 'inventory.receipt.post', hash = requestHash(input);
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['inventory',tenantId,key])]);
      const [actor] = await query<{ role: string }>(client, `SELECT role FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role IN ('admin','warehouse_manager','operator') FOR SHARE`, [tenantId,actorId]);
      if (!actor) throw new DomainError('FORBIDDEN', 'You cannot receive stock.', 403);
      const products = await query<Product>(client, `SELECT id,sku,barcode,internal_barcode,tracking_mode,unit_volume_cm3
        FROM public.products WHERE tenant_id=$1 AND (sku=$2 OR id=$2) AND active ORDER BY id FOR UPDATE`, [tenantId,input.sku]);
      const destination = await receivingLocation(client,tenantId,input.locationId);
      if (actor.role !== 'admin') {
        const rights = await query(client, `SELECT user_id FROM public.user_warehouse_access
          WHERE tenant_id=$1 AND user_id=$2 AND warehouse_id=$3 AND access_level='edit' FOR SHARE`, [tenantId,actorId,destination.warehouse_id]);
        if (!rights.length) throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You cannot receive stock here.', 403);
      }
      const [previous] = await query<{ action: string; request_hash: string; response_json: ReceiptResult }>(client,
        'SELECT action,request_hash,response_json FROM public.inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$2', [tenantId,key]);
      if (previous) {
        if (previous.action !== action || previous.request_hash !== hash) throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'That request key was already used.', 409);
        return { result: previous.response_json, replayed: true };
      }
      const [product] = products;
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'No active product matches this item.', 404);
      if (products.length > 1) throw new DomainError('AMBIGUOUS_PRODUCT', 'This code matches multiple products.', 409);
      const { receipt, barcode, locationScanCode, lotId, lotCode, expiryDate, amount } =
        await receiveSupplierStock(client,context,product,destination,input,null);
      const result: ReceiptResult = { ...receipt, sku: product.sku, location: destination.code, lotId, lotCode,
        expiryDate, quantity: formatQuantity(amount), status: 'committed' };
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId, action, resourceType: 'inventory_movement', resourceId: receipt.movementId,
        details: { sku: product.sku, location: destination.code, locationScanCode, lotCode, expiryDate, barcode,
          quantity: result.quantity, qualityInspectionId: receipt.qualityInspectionId, qualityStatus: 'pending' },
      });
      await client.query(`INSERT INTO public.inventory_idempotency (tenant_id,idempotency_key,action,request_hash,response_json,created_at)
        VALUES ($1,$2,$3,$4,$5::jsonb,now())`, [tenantId,key,action,hash,JSON.stringify(result)]);
      return { result, replayed: false };
    });
  }
}
