import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient as Client } from '@squirrel/db';
import { DomainError, parseQuantity, formatQuantity } from '@squirrel/domain';
import { checkCapacity } from './postgres-receipts.ts';
import { locations, type Location } from './postgres-stock-movements.ts';
import { normalizedSerialNumbers, validateLocationScan, requestHash, type InventoryMutationContext as Context,
  type InventoryMutationRepository, type CycleCountInput, type CycleCountResult, type CycleCountDecisionInput,
  type CycleCountAdjustment } from './inventory-mutation-repository.ts';

type Product = { id: string; sku: string; tracking_mode: string; unit_volume_cm3: string | null };
type Identity = { id: string | null; name: string };
type Evidence = { observed: Identity[]; missing: Identity[]; gained: Identity[] };
type Count = { id: string; product_id: string; lot_id: string; location_id: string; location_scan_code: string;
  expected_on_hand_milli: string; expected_balance_version: number; counted_milli: string; reason: string;
  serial_evidence: Evidence; requires_review: boolean };
type RecordView = Count & { sku: string; product_name: string; lot_code: string; expiry: string | null;
  location_code: string; warehouse_id: string; warehouse_code: string; creator: string; created_at: Date;
  decision: 'approved' | 'rejected' | null; decider: string | null; decided_at: Date | null; decision_reason: string | null;
  loss_id: string | null; gain_id: string | null };

async function rows<T>(client: Client, sql: string, values: unknown[]) {
  return (await client.query(sql,values) as { rows: T[] }).rows;
}

async function list(client: Client, tenant: string, sites?: readonly string[], id?: string): Promise<CycleCountAdjustment[]> {
  const data = await rows<RecordView>(client,`SELECT a.*,p.sku,p.name AS product_name,b.lot_code,to_char(b.expiry_date,'YYYY-MM-DD') AS expiry,
    l.code AS location_code,w.id AS warehouse_id,w.code AS warehouse_code,u.display_name AS creator,v.display_name AS decider,
    d.decision,d.decided_at,d.reason AS decision_reason,d.gain_id,d.loss_id
    FROM public.cycle_count_adjustments a JOIN public.products p ON p.tenant_id=a.tenant_id AND p.id=a.product_id
    JOIN public.lots b ON b.tenant_id=a.tenant_id AND b.id=a.lot_id
    JOIN public.locations l ON l.tenant_id=a.tenant_id AND l.id=a.location_id
    JOIN public.warehouses w ON w.tenant_id=l.tenant_id AND w.id=l.warehouse_id
    JOIN public.user_accounts u ON u.tenant_id=a.tenant_id AND u.id=a.created_by
    LEFT JOIN public.cycle_count_decisions d ON d.tenant_id=a.tenant_id AND d.count_id=a.id
    LEFT JOIN public.user_accounts v ON v.tenant_id=d.tenant_id AND v.id=d.decided_by
    WHERE a.tenant_id=$1 AND ($2::text[] IS NULL OR w.id=ANY($2)) AND ($3::text IS NULL OR a.id=$3)
    ORDER BY (a.requires_review AND d.decision IS NULL) DESC,a.created_at DESC,a.id DESC LIMIT 200`,[tenant,sites ?? null,id ?? null]);
  return data.map(r => ({
    id:r.id, sku:r.sku, productName:r.product_name, lotId:r.lot_id, lotCode:r.lot_code, expiryDate:r.expiry,
    locationId:r.location_id, locationCode:r.location_code, warehouseId:r.warehouse_id, warehouseCode:r.warehouse_code,
    expectedQuantity:formatQuantity(Number(r.expected_on_hand_milli)), countedQuantity:formatQuantity(Number(r.counted_milli)),
    variance:formatQuantity(Number(r.counted_milli)-Number(r.expected_on_hand_milli)), reason:r.reason,
    status:r.decision ?? (r.requires_review ? 'pending' : 'no_change'), createdBy:r.creator, createdAt:r.created_at.toISOString(),
    decidedBy:r.decider, decidedAt:r.decided_at?.toISOString() ?? null, decisionReason:r.decision_reason,
    movementId:r.loss_id ?? r.gain_id, movementIds:[r.loss_id,r.gain_id].filter((v): v is string => v !== null),
    countedSerialNumbers:r.serial_evidence.observed.map(s => s.name), missingSerialNumbers:r.serial_evidence.missing.map(s => s.name),
    gainedSerialNumbers:r.serial_evidence.gained.map(s => s.name),
  }));
}

async function evidence(client: Client, tenant: string, product: Product, lot: string, location: string, expected: number, scans: string[]) {
  const result: Evidence = { observed:[], missing:[], gained:[] };
  if (product.tracking_mode !== 'serial') return result;
  const units = await rows<{ id:string; serial_number:string; serial_key:string; lot_id:string; destination_location_id:string|null;
    recoverable:boolean; reserved:boolean }>(client,`SELECT s.id,s.serial_number,s.serial_key,s.lot_id,last.destination_location_id,
    (last.kind='count_adjustment' AND last.reference='CYCLE-COUNT' AND last.destination_location_id IS NULL) AS recoverable,
    EXISTS (SELECT 1 FROM public.reservation_serial_units r WHERE r.tenant_id=s.tenant_id AND r.serial_unit_id=s.id AND r.status='active') AS reserved
    FROM public.serial_units s LEFT JOIN LATERAL (
      SELECT m.kind,m.reference,m.destination_location_id FROM public.movement_serial_units link
      JOIN public.inventory_movements m ON m.tenant_id=link.tenant_id AND m.id=link.movement_id
      WHERE link.tenant_id=s.tenant_id AND link.serial_unit_id=s.id ORDER BY m.created_at DESC,m.id DESC LIMIT 1
    ) last ON true WHERE s.tenant_id=$1 AND s.product_id=$2 AND (s.lot_id=$3 OR s.serial_key=ANY($4::text[]))
    ORDER BY s.serial_key`,[tenant,product.id,lot,scans.map(s => s.toUpperCase())]);
  const byKey = new Map(units.map(u => [u.serial_key,u]));
  const present = units.filter(u => u.lot_id===lot && u.destination_location_id===location);
  if (present.length*1000 !== expected) throw new DomainError('SERIAL_BALANCE_MISMATCH','Serial identities do not match stock.',409);
  const scanned = new Set(scans.map(s => s.toUpperCase()));
  for (const unit of present) {
    const found = scanned.has(unit.serial_key);
    if (!found && unit.reserved) throw new DomainError('SERIAL_RESERVED','Resolve the serial reservation before counting this unit as missing.',409);
    (found ? result.observed : result.missing).push({ id:unit.id,name:unit.serial_number });
  }
  for (const name of scans) {
    const unit = byKey.get(name.toUpperCase());
    if (!unit) result.gained.push({ id:null,name });
    else if (unit.lot_id !== lot) throw new DomainError('SERIAL_LOT_MISMATCH','Serial belongs to another batch.',409);
    else if (unit.destination_location_id !== location) {
      if (!unit.recoverable || unit.reserved) throw new DomainError('SERIAL_LOCATION_CONFLICT','Serial cannot be added at this location.',409);
      result.gained.push({ id:unit.id,name:unit.serial_number });
    }
  }
  return result;
}

async function validate(client: Client, tenant: string, product: Product, location: Location, lotId: string,
  version: number, counted: number, scans: string[], prior?: Count) {
  const [balance] = await rows<{ version:number; on_hand_milli:string; reserved_milli:string }>(client,`SELECT version,on_hand_milli,reserved_milli
    FROM public.lot_balances WHERE tenant_id=$1 AND product_id=$2 AND lot_id=$3 AND location_id=$4 FOR UPDATE`,
  [tenant,product.id,lotId,location.id]);
  if (!balance || balance.version !== version || (prior && prior.expected_on_hand_milli !== balance.on_hand_milli)) {
    throw new DomainError('CYCLE_COUNT_STALE','Stock changed. Refresh inventory and count again.',409);
  }
  if (counted < Number(balance.reserved_milli)) throw new DomainError('COUNT_BELOW_RESERVED','Resolve order reservations first.',409);
  const expected = Number(balance.on_hand_milli);
  const snapshot = await evidence(client,tenant,product,lotId,location.id,expected,scans);
  const changed = counted !== expected || snapshot.missing.length > 0 || snapshot.gained.length > 0;
  if (prior && requestHash(snapshot) !== requestHash(prior.serial_evidence)) {
    throw new DomainError('CYCLE_COUNT_SERIAL_CHANGED','Serial evidence changed. Count again.',409);
  }
  if (changed && location.kind === 'quarantine') {
    const locked = await rows(client,`SELECT 1 FROM public.quality_inspections q WHERE q.tenant_id=$1 AND q.lot_id=$2
      AND q.quarantine_location_id=$3 AND (q.held_milli>0 OR q.rejected_milli>COALESCE((SELECT sum(d.quantity_milli)
        FROM public.quality_rejection_dispositions d WHERE d.tenant_id=q.tenant_id AND d.quality_inspection_id=q.id),0)) LIMIT 1`,
    [tenant,lotId,location.id]);
    if (locked.length) throw new DomainError('QUALITY_QUARANTINE_LOCKED','Resolve the quality decision before changing stock.',409);
  }
  return { expected,snapshot,changed };
}

async function adjust(client: Client, context: Context, product: Product, location: Location, count: Count, lotCode: string) {
  const { tenantId,actorId,idempotencyKey } = context;
  const { missing,gained } = count.serial_evidence;
  const variance = Number(count.counted_milli)-Number(count.expected_on_hand_milli);
  const serial = product.tracking_mode === 'serial';
  const movements: { loss?: string; gain?: string } = {};
  for (const direction of ['loss','gain'] as const) {
    const gain = direction === 'gain';
    const identities = gain ? gained : missing;
    const amount = serial ? identities.length*1000 : Math.max(0,gain ? variance : -variance);
    if (!amount) continue;
    if (gain && location.capacity_cm3 !== null && product.unit_volume_cm3 === null) {
      throw new DomainError('PRODUCT_VOLUME_REQUIRED','Set the unit volume for this product.',409);
    }
    const ids: string[] = [];
    for (const unit of identities) {
      if (unit.id) ids.push(unit.id);
      else {
        const id = randomUUID();
        await client.query(`INSERT INTO public.serial_units (tenant_id,id,product_id,lot_id,serial_number,serial_key,created_at)
          VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())`,[tenantId,id,product.id,count.lot_id,unit.name,unit.name.toUpperCase()]);
        ids.push(id);
      }
    }
    for (const table of ['stock_balances','lot_balances']) {
      const byLot = table === 'lot_balances';
      const updated = await rows(client,`UPDATE public.${table} SET on_hand_milli=on_hand_milli+$4,version=version+1,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND product_id=$2 AND location_id=$3 AND on_hand_milli+$4>=reserved_milli
        ${byLot ? 'AND lot_id=$5' : ''} RETURNING version`,[tenantId,product.id,location.id,gain ? amount : -amount,...(byLot ? [count.lot_id] : [])]);
      if (!updated.length) throw new DomainError('COUNT_BELOW_RESERVED','Resolve order reservations first.',409);
    }
    if (gain) await checkCapacity(client,tenantId,location);
    const movement = randomUUID();
    movements[direction] = movement;
    await client.query(`INSERT INTO public.inventory_movements
      (tenant_id,id,kind,product_id,lot_id,source_location_id,destination_location_id,quantity_milli,reason,reference,actor_id,idempotency_key,created_at)
      VALUES ($1,$2,'count_adjustment',$3,$4,$5,$6,$7,$8,'CYCLE-COUNT',$9,$10,clock_timestamp())`,
    [tenantId,movement,product.id,count.lot_id,gain ? null : location.id,gain ? location.id : null,amount,count.reason,actorId,requestHash({ idempotencyKey,direction })]);
    if (ids.length) await client.query(`INSERT INTO public.movement_serial_units (tenant_id,movement_id,serial_unit_id,created_at)
      SELECT $1,$2,id,clock_timestamp() FROM unnest($3::text[]) AS id`,[tenantId,movement,ids]);
    if (serial && gain) {
      const inspection = randomUUID();
      await client.query(`INSERT INTO public.quality_inspections (tenant_id,id,inventory_movement_id,product_id,lot_id,receipt_location_id,
        quantity_milli,pending_milli,accepted_milli,status,reason,created_by,updated_by,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,0,$7,'accepted','Accepted through approved physical cycle count',$8,$8,clock_timestamp(),clock_timestamp())`,
      [tenantId,inspection,movement,product.id,count.lot_id,location.id,amount,actorId]);
      await client.query(`INSERT INTO public.quality_inspection_serial_units
        (tenant_id,quality_inspection_id,serial_unit_id,product_id,lot_id,status,updated_at)
        SELECT $1,$2,id,$3,$4,'accepted',clock_timestamp() FROM unnest($5::text[]) AS id`,[tenantId,inspection,product.id,count.lot_id,ids]);
    }
    await new PostgresAuditEventWriter(client,tenantId).append({
      actorId,action:'inventory.count.post',resourceType:'inventory_movement',resourceId:movement,
      details:{ sku:product.sku,location:location.code,lotCode,counted:formatQuantity(Number(count.counted_milli)),
        variance:formatQuantity(variance),reason:count.reason,locationScanCode:count.location_scan_code,countId:count.id,movementRole:serial ? direction : 'net' },
    });
  }
  return movements;
}

type Locked = { client: Client; product: Product; location: Location; lotCode: string };
export class PostgresCountRepository implements Pick<InventoryMutationRepository,'count' | 'listCycleCountAdjustments' | 'decideCycleCountAdjustment'> {
  constructor(private readonly pool: PostgresConnectionPool) {}

  listCycleCountAdjustments(tenant: string, sites?: readonly string[]) {
    return withPostgresTenantTransaction(this.pool,tenant,client => list(client,tenant,sites));
  }

  private change<T>(context: Context, request: CycleCountInput | (CycleCountDecisionInput & { countId: string }),
    run: (locked: Locked, prior?: Count) => Promise<T>) {
    const { tenantId,actorId,idempotencyKey:key } = context;
    const deciding = 'countId' in request;
    const action = deciding ? 'inventory.count.decide' : 'inventory.count.post', hash = requestHash(request);
    return withPostgresTenantTransaction(this.pool,tenantId,async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[JSON.stringify(['inventory',tenantId,key])]);
      const [actor] = await rows<{ role:string }>(client,'SELECT role FROM public.user_accounts WHERE tenant_id=$1 AND id=$2 AND active FOR SHARE',[tenantId,actorId]);
      if (!actor || !['admin','warehouse_manager',...(deciding ? [] : ['operator'])].includes(actor.role)) {
        throw new DomainError('FORBIDDEN','This account cannot perform this count operation.',403);
      }
      const [prior] = deciding ? await rows<Count>(client,
        'SELECT * FROM public.cycle_count_adjustments WHERE tenant_id=$1 AND id=$2',[tenantId,request.countId]) : [];
      if (deciding && !prior) throw new DomainError('CYCLE_COUNT_NOT_FOUND','Cycle count was not found.',404);
      const products = await rows<Product>(client,`SELECT id,sku,tracking_mode,unit_volume_cm3 FROM public.products
        WHERE tenant_id=$1 AND active AND (id=$2 OR (NOT $3::boolean AND sku=$2)) ORDER BY id FOR UPDATE`,
      [tenantId,deciding ? prior!.product_id : request.sku,deciding]);
      const locationId = deciding ? prior!.location_id : request.locationId;
      const lookup = await locations(client,tenantId,locationId);
      const location = lookup(locationId,['storage','pick-face','quarantine']);
      if (actor.role !== 'admin') {
        const grant = await rows(client,`SELECT user_id FROM public.user_warehouse_access
          WHERE tenant_id=$1 AND user_id=$2 AND warehouse_id=$3 AND access_level='edit' FOR SHARE`,[tenantId,actorId,location.warehouse_id]);
        if (!grant.length) throw new DomainError('WAREHOUSE_ACCESS_DENIED','Edit access required.',403);
      }
      const [previous] = await rows<{ action:string; request_hash:string; response_json:T }>(client,
        'SELECT action,request_hash,response_json FROM public.inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$2',[tenantId,key]);
      if (previous) {
        if (previous.action !== action || previous.request_hash !== hash) throw new DomainError('IDEMPOTENCY_KEY_REUSED','That request key was already used.',409);
        return { result:previous.response_json,replayed:true };
      }
      const [product] = products;
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND','No active product matches this item.',404);
      if (products.length > 1) throw new DomainError('AMBIGUOUS_PRODUCT','This code matches multiple products.',409);
      const [lot] = await rows<{ lot_code:string }>(client,'SELECT lot_code FROM public.lots WHERE tenant_id=$1 AND product_id=$2 AND id=$3',
        [tenantId,product.id,deciding ? prior!.lot_id : request.lotId]);
      if (!lot) throw new DomainError('LOT_NOT_FOUND','That batch does not belong to this product.',404);
      const result = await run({ client,product,location,lotCode:lot.lot_code },prior);
      await client.query(`INSERT INTO public.inventory_idempotency (tenant_id,idempotency_key,action,request_hash,response_json,created_at)
        VALUES ($1,$2,$3,$4,$5::jsonb,now())`,[tenantId,key,action,hash,JSON.stringify(result)]);
      return { result,replayed:false };
    });
  }

  count(context: Context, input: CycleCountInput) {
    const { tenantId,actorId } = context;
    return this.change<CycleCountResult>(context,input,async ({ client,product,location,lotCode }) => {
      const locationScanCode = validateLocationScan(location,input.locationScanCode);
      const counted = parseQuantity(input.countedQuantity,{ allowZero:true }), reason = input.reason.trim();
      if (reason.length < 3 || reason.length > 240) throw new DomainError('COUNT_REASON_REQUIRED','Enter a count reason between 3 and 240 characters.',400);
      if (!Number.isSafeInteger(input.expectedBalanceVersion) || input.expectedBalanceVersion < 1) {
        throw new DomainError('COUNT_BALANCE_VERSION_REQUIRED','Submit the counted balance version.',400);
      }
      const serial = product.tracking_mode === 'serial';
      if (serial && !input.serialNumbers) throw new DomainError('SERIAL_NUMBERS_REQUIRED','Scan every counted serial.',400);
      const countedSerialNumbers = normalizedSerialNumbers(input.serialNumbers,counted,serial);
      const { expected,snapshot,changed } = await validate(client,tenantId,product,location,input.lotId,input.expectedBalanceVersion,counted,countedSerialNumbers);
      const countId = randomUUID();
      await client.query(`INSERT INTO public.cycle_count_adjustments (tenant_id,id,product_id,lot_id,location_id,expected_on_hand_milli,
        expected_balance_version,counted_milli,reason,location_scan_code,requires_review,serial_evidence,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)`,
      [tenantId,countId,product.id,input.lotId,location.id,expected,input.expectedBalanceVersion,counted,reason,locationScanCode,changed,JSON.stringify(snapshot),actorId]);
      const summary = { sku:product.sku,location:location.code,lotCode,expected:formatQuantity(expected),counted:formatQuantity(counted),
        variance:formatQuantity(counted-expected),countedSerialNumbers,missingSerialNumbers:snapshot.missing.map(s => s.name),
        gainedSerialNumbers:snapshot.gained.map(s => s.name) };
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId,action:'inventory.count.submit',resourceType:'cycle_count_adjustment',resourceId:countId,
        details:{ ...summary,locationScanCode,reason,status:changed ? 'pending' : 'no_change' },
      });
      return { ...summary,countId,lotId:input.lotId,status:changed ? 'pending_review' : 'no_change' };
    });
  }

  decideCycleCountAdjustment(context: Context, countId: string, input: CycleCountDecisionInput) {
    const { tenantId,actorId } = context;
    return this.change<CycleCountAdjustment>(context,{ countId,...input },async ({ client,product,location,lotCode },count) => {
      // The product lock serializes decisions. Read the decision after acquiring that lock.
      if (!count?.requires_review || (await rows(client,'SELECT count_id FROM public.cycle_count_decisions WHERE tenant_id=$1 AND count_id=$2',[tenantId,countId])).length) {
        throw new DomainError('CYCLE_COUNT_ALREADY_DECIDED','This count has already been decided.',409);
      }
      const reason = input.reason?.trim() || null;
      if (input.decision === 'rejected' && (!reason || reason.length < 3)) {
        throw new DomainError('CYCLE_COUNT_REJECTION_REASON_REQUIRED','Enter a rejection reason.',400);
      }
      if (reason && reason.length > 240) throw new DomainError('CYCLE_COUNT_DECISION_REASON_INVALID','Decision reason too long.',400);
      let movements: { gain?:string; loss?:string } = {};
      if (input.decision === 'approved') {
        const scans = [...count.serial_evidence.observed,...count.serial_evidence.gained].map(s => s.name);
        await validate(client,tenantId,product,location,count.lot_id,count.expected_balance_version,Number(count.counted_milli),scans,count);
        movements = await adjust(client,context,product,location,count,lotCode);
      }
      await client.query(`INSERT INTO public.cycle_count_decisions (tenant_id,count_id,decision,reason,decided_by,loss_id,gain_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,[tenantId,countId,input.decision,reason,actorId,movements.loss ?? null,movements.gain ?? null]);
      const [saved] = await list(client,tenantId,undefined,countId);
      if (!saved) throw new DomainError('CYCLE_COUNT_RESULT_MISSING','The saved count could not be loaded.',500);
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId,action:input.decision === 'approved' ? 'inventory.count.approve' : 'inventory.count.reject',
        resourceType:'cycle_count_adjustment',resourceId:countId,
        details:{ sku:product.sku,location:location.code,lotCode,variance:saved.variance,reason,movementId:saved.movementId,movementIds:saved.movementIds },
      });
      return saved;
    });
  }
}
