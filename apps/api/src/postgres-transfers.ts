import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import { DomainError, parseQuantity, formatQuantity } from '@squirrel/domain';
import { lotRotationOrder, normalizedSerialNumbers, validateLocationScan, requestHash, isExpired,
  type InventoryMutationContext, type InventoryMutationRepository, type TransferInput, type TransferResult } from './inventory-mutation-repository.ts';
import { locations, move, type Location } from './postgres-stock-movements.ts';

type Product = { id: string; sku: string; tracking_mode: string; rotation_policy: 'fifo' | 'lifo' | 'fefo'; unit_volume_cm3: string | null };
type Lot = { lot_id: string; lot_code: string; expiry: string | null; available: string };
type Unit = { id: string; lot_id: string; serial_key: string; location_id: string | null; quality: string | null; reserved: boolean };

async function rows<T>(client: PostgresQueryClient, sql: string, values: unknown[]) {
  return (await client.query(sql,values) as { rows: T[] }).rows;
}

async function serialGroups(client: PostgresQueryClient, tenant: string, product: string, source: string, names: string[]) {
  const groups = new Map<string,string[]>();
  if (!names.length) return groups;
  const units = await rows<Unit>(client,`SELECT s.id,s.lot_id,s.serial_key,
    (SELECT m.destination_location_id FROM public.movement_serial_units link
      JOIN public.inventory_movements m ON m.tenant_id=link.tenant_id AND m.id=link.movement_id
      WHERE link.tenant_id=s.tenant_id AND link.serial_unit_id=s.id ORDER BY m.created_at DESC,m.id DESC LIMIT 1) AS location_id,
    (SELECT q.status FROM public.quality_inspection_serial_units q WHERE q.tenant_id=s.tenant_id AND q.serial_unit_id=s.id
      ORDER BY q.updated_at DESC,q.quality_inspection_id DESC LIMIT 1) AS quality,
    EXISTS (SELECT 1 FROM public.reservation_serial_units r WHERE r.tenant_id=s.tenant_id
      AND r.serial_unit_id=s.id AND r.status='active') AS reserved
    FROM public.serial_units s WHERE s.tenant_id=$1 AND s.product_id=$2 AND s.serial_key=ANY($3::text[])`,
  [tenant,product,names.map(n => n.toUpperCase())]);
  const byKey = new Map(units.map(u => [u.serial_key,u]));
  for (const name of names) {
    const unit = byKey.get(name.toUpperCase());
    if (!unit) throw new DomainError('SERIAL_NOT_REGISTERED','Unknown serial number for this product.',409);
    if (unit.location_id !== source) throw new DomainError('SERIAL_LOCATION_CONFLICT','Serial number is not at the scanned source.',409);
    if (unit.quality !== 'accepted') throw new DomainError('SERIAL_QUALITY_NOT_ACCEPTED','Serial number has not passed inspection.',409);
    if (unit.reserved) throw new DomainError('SERIAL_RESERVED','Serial number is reserved for an order.',409);
    const group = groups.get(unit.lot_id) ?? [];
    group.push(unit.id);
    groups.set(unit.lot_id,group);
  }
  return groups;
}

async function advanceTasks(client: PostgresQueryClient, { tenantId,actorId }: InventoryMutationContext, source: string,
  lot: string, amount: number, units: string[]) {
  const tasks = await rows<{ id: string; remaining: string; selected: string[] }>(client,`SELECT t.id,
    t.quantity_milli-t.completed_milli AS remaining,ARRAY(SELECT u.serial_unit_id FROM public.putaway_task_serial_units u
      WHERE u.tenant_id=t.tenant_id AND u.putaway_task_id=t.id AND u.status='open' AND u.serial_unit_id=ANY($4::text[])) AS selected
    FROM public.putaway_tasks t WHERE t.tenant_id=$1 AND t.source_location_id=$2 AND t.lot_id=$3 AND t.status='open'
    ORDER BY t.created_at,t.id FOR UPDATE OF t`,[tenantId,source,lot,units]);
  let left = amount;
  for (const task of tasks) {
    const quantity = units.length ? task.selected.length*1000 : Math.min(left,Number(task.remaining));
    if (!quantity) continue;
    if (quantity > Number(task.remaining)) throw new DomainError('PUTAWAY_SERIAL_TASK_MISMATCH','Task remainder changed.',409);
    if (units.length) {
      const updated = await rows(client,`UPDATE public.putaway_task_serial_units SET status='completed',updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND putaway_task_id=$2 AND status='open' AND serial_unit_id=ANY($3::text[]) RETURNING serial_unit_id`,
      [tenantId,task.id,task.selected]);
      if (updated.length !== task.selected.length) throw new DomainError('PUTAWAY_SERIAL_CHANGED','Task serials changed.',409);
    }
    await client.query(`UPDATE public.putaway_tasks SET completed_milli=completed_milli+$3,
      status=CASE WHEN completed_milli+$3=quantity_milli THEN 'completed' ELSE 'open' END,
      updated_at=clock_timestamp(),updated_by=$4 WHERE tenant_id=$1 AND id=$2`,[tenantId,task.id,quantity,actorId]);
    left -= quantity;
    if (!left) break;
  }
  if (units.length && left) throw new DomainError('PUTAWAY_SERIAL_TASK_MISSING','An open task is required for every receiving serial.',409);
}

async function plan(client: PostgresQueryClient, tenant: string, product: Product, source: Location, destination: Location,
  quantity: number, serials: string[]) {
  const groups = await serialGroups(client,tenant,product.id,source.id,serials);
  const lots = await rows<Lot>(client,`SELECT b.lot_id,lots.lot_code,to_char(lots.expiry_date,'YYYY-MM-DD') AS expiry,
    b.on_hand_milli-b.reserved_milli-COALESCE((SELECT sum(q.pending_milli) FROM public.quality_inspections q
      WHERE q.tenant_id=b.tenant_id AND q.lot_id=b.lot_id AND q.receipt_location_id=b.location_id AND q.pending_milli>0),0) AS available
    FROM public.lot_balances b JOIN public.lots ON lots.tenant_id=b.tenant_id AND lots.id=b.lot_id
    WHERE b.tenant_id=$1 AND b.product_id=$2 AND b.location_id=$3 AND b.on_hand_milli>0
    ORDER BY ${lotRotationOrder(serials.length ? 'fefo' : product.rotation_policy)} FOR UPDATE OF b`,[tenant,product.id,source.id]);
  let remaining = quantity;
  const allocations = [];
  for (const lot of lots) {
    const units = groups.get(lot.lot_id) ?? [];
    if (isExpired(lot.expiry) && destination.kind !== 'quarantine') {
      if (units.length) throw new DomainError('EXPIRED_STOCK_TRANSFER_BLOCKED','Expired serials can only move to quarantine.',409);
      continue;
    }
    const amount = serials.length ? units.length*1000 : Math.min(remaining,Number(lot.available));
    if (amount <= 0 || amount > Number(lot.available)) continue;
    allocations.push({ lot,amount,units });
    remaining -= amount;
    if (!remaining) break;
  }
  if (remaining) throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK','Not enough eligible unreserved stock at the source.',409);
  return allocations;
}

export class PostgresTransferRepository implements Pick<InventoryMutationRepository,'transfer'> {
  constructor(private readonly pool: PostgresConnectionPool) {}

  transfer(context: InventoryMutationContext, input: TransferInput) {
    const { tenantId,actorId,idempotencyKey: key } = context;
    const action = 'inventory.transfer.post', hash = requestHash(input);
    return withPostgresTenantTransaction(this.pool,tenantId,async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[JSON.stringify(['inventory',tenantId,key])]);
      const [actor] = await rows<{ role: string }>(client,`SELECT role FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role IN ('admin','warehouse_manager','operator') FOR SHARE`,[tenantId,actorId]);
      if (!actor) throw new DomainError('FORBIDDEN','You cannot transfer stock.',403);
      const products = await rows<Product>(client,`SELECT id,sku,tracking_mode,rotation_policy,unit_volume_cm3 FROM public.products
        WHERE tenant_id=$1 AND active AND (sku=$2 OR id=$2) ORDER BY id FOR UPDATE`,[tenantId,input.sku]);
      const lookup = await locations(client,tenantId,input.sourceLocationId,input.destinationLocationId);
      const source = lookup(input.sourceLocationId,['receiving','storage','pick-face']);
      const destination = lookup(input.destinationLocationId,['storage','pick-face','quarantine','shipping']);
      const sites = [...new Set([source.warehouse_id,destination.warehouse_id])];
      if (actor.role !== 'admin') {
        const rights = await rows(client,`SELECT warehouse_id FROM public.user_warehouse_access
          WHERE tenant_id=$1 AND user_id=$2 AND warehouse_id=ANY($3::text[]) AND access_level='edit' ORDER BY warehouse_id FOR SHARE`,
        [tenantId,actorId,sites]);
        if (rights.length !== sites.length) throw new DomainError('WAREHOUSE_ACCESS_DENIED','Edit access required for both locations.',403);
      }
      const [prior] = await rows<{ action: string; request_hash: string; response_json: TransferResult }>(client,
        'SELECT action,request_hash,response_json FROM public.inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$2',[tenantId,key]);
      if (prior) {
        if (prior.action !== action || prior.request_hash !== hash) throw new DomainError('IDEMPOTENCY_KEY_REUSED','That request key was already used.',409);
        return { result: prior.response_json,replayed: true };
      }
      const [product] = products;
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND','No active product matches this item.',404);
      if (products.length > 1) throw new DomainError('AMBIGUOUS_PRODUCT','This code matches multiple products.',409);
      const sourceLocationScanCode = validateLocationScan(source,input.sourceLocationScanCode);
      const locationScanCode = validateLocationScan(destination,input.locationScanCode);
      if (source.id === destination.id) throw new DomainError('TRANSFER_SAME_LOCATION','Choose different locations.',400);
      if (sites.length > 1 && source.kind === 'receiving') {
        throw new DomainError('CROSS_WAREHOUSE_TRANSFER_FROM_RECEIVING','Put stock away before transferring it between warehouses.',409);
      }
      if (sites.length > 1 && !['storage','pick-face'].includes(destination.kind)) {
        throw new DomainError('CROSS_WAREHOUSE_DESTINATION_NOT_ALLOWED','Choose a storage or pick-face location.',409);
      }
      const quantity = parseQuantity(input.quantity);
      const serial = product.tracking_mode === 'serial';
      const serialNumbers = normalizedSerialNumbers(input.serialNumbers,quantity,serial);
      if (serial && destination.kind === 'shipping') throw new DomainError('SERIAL_SHIPPING_TRANSFER_BLOCKED','Use order picking for shipping serials.',409);
      const allocations = await plan(client,tenantId,product,source,destination,quantity,serialNumbers);
      const movementIds: string[] = [], lots: TransferResult['lots'] = [];
      for (const { lot,amount,units } of allocations) {
        const item = { product_id: product.id,lot_id: lot.lot_id,unit_volume_cm3: product.unit_volume_cm3 };
        if (source.kind === 'receiving') await advanceTasks(client,context,source.id,lot.lot_id,amount,units);
        movementIds.push(await move(client,context,item,source,destination,amount,units,input.reason ?? 'Internal putaway / transfer',null));
        lots.push({ lotCode: lot.lot_code,expiryDate: lot.expiry,quantity: formatQuantity(amount) });
      }
      const movementId = movementIds[0];
      if (!movementId) throw new DomainError('INVALID_QUANTITY','Transfer quantities must be positive.',400);
      const summary = { sku: product.sku,source: source.code,sourceWarehouseCode: source.warehouse_code,
        destination: destination.code,destinationWarehouseCode: destination.warehouse_code,lots };
      const result: TransferResult = { ...summary,movementId,movementIds,...(serial ? { serialNumbers } : {}),
        quantity: formatQuantity(quantity),status: 'committed' };
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId,action,resourceType: 'inventory_movement',resourceId: movementId,
        details: { ...summary,sourceWarehouseId: source.warehouse_id,destinationWarehouseId: destination.warehouse_id,
          transferScope: sites.length > 1 ? 'between_warehouses' : 'within_warehouse',sourceLocationScanCode,locationScanCode },
      });
      await client.query(`INSERT INTO public.inventory_idempotency (tenant_id,idempotency_key,action,request_hash,response_json,created_at)
        VALUES ($1,$2,$3,$4,$5::jsonb,now())`,[tenantId,key,action,hash,JSON.stringify(result)]);
      return { result,replayed: false };
    });
  }
}
