import {receivingLimit,type ReceivingPage} from './receiving-page.ts';
import {receivingSql,queuePage,pageSize,type ReceivingRow} from './receiving-queue.ts';
import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import { DomainError, parseQuantity, formatQuantity } from '@squirrel/domain';
import { locations, move } from './postgres-stock-movements.ts';
import { isExpired, normalizedSerialNumbers, putawayTaskFromRow, qualityInspectionFromRow, qualityStatus,
  requestHash, requireReason, validateLocationScan, type InventoryMutationRepository, type InventoryMutationContext,
  type QualityInspection, type CompletePutawayInput, type CompletePutawayResult, type InspectQualityInput,
  type ReleaseQualityHoldInput, type DisposeRejectedQualityInput } from './inventory-mutation-repository.ts';

type Client = PostgresQueryClient;
type Context = InventoryMutationContext;
type Item = { product_id: string; lot_id: string; sku: string; tracking_mode: string; unit_volume_cm3: string | null;
  lot_code: string; expiry_date: string | null; warehouse_id: string; source: string; quantity_milli: string; status: string };
type Inspection = Item & { pending_milli: string; accepted_milli: string; held_milli: string; rejected_milli: string;
  quarantine_location_id: string | null };
type Row = Record<string, unknown> & { created_at: Date; updated_at: Date };

async function rows<T>(client: Client, sql: string, values: unknown[]) {
  return (await client.query(sql, values) as { rows: T[] }).rows;
}
function dates(row: Row) {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}
const disposed = `EXISTS (SELECT 1 FROM public.quality_rejection_dispositions d
  JOIN public.movement_serial_units m ON m.tenant_id=d.tenant_id AND m.movement_id=d.inventory_movement_id
  WHERE d.tenant_id=u.tenant_id AND d.quality_inspection_id=u.quality_inspection_id AND m.serial_unit_id=u.serial_unit_id)`;

async function inspections(client: Client, tenant: string, sites?: readonly string[], id?: string,page?:ReceivingPage) {
  const data = await rows<Row & { units: QualityInspection['serialUnits'] }>(client, `SELECT q.*,p.sku,p.name AS product_name,
    b.lot_code,to_char(b.expiry_date,'YYYY-MM-DD') AS expiry_date,l.code AS receipt_location,h.code AS quarantine_location,
    COALESCE(po.order_number,o.order_number) AS order_number,COALESCE((SELECT sum(d.quantity_milli) FROM public.quality_rejection_dispositions d
      WHERE d.tenant_id=q.tenant_id AND d.quality_inspection_id=q.id),0) AS disposed_milli,
    (SELECT jsonb_agg(jsonb_build_object('serialNumber',s.serial_number,'status',CASE WHEN ${disposed}
      THEN 'disposed' ELSE u.status END) ORDER BY s.serial_key) FROM public.quality_inspection_serial_units u
      JOIN public.serial_units s ON s.tenant_id=u.tenant_id AND s.id=u.serial_unit_id
      WHERE u.tenant_id=q.tenant_id AND u.quality_inspection_id=q.id) AS units
    FROM public.quality_inspections q JOIN public.products p ON p.tenant_id=q.tenant_id AND p.id=q.product_id
    JOIN public.lots b ON b.tenant_id=q.tenant_id AND b.id=q.lot_id
    JOIN public.locations l ON l.tenant_id=q.tenant_id AND l.id=q.receipt_location_id
    LEFT JOIN public.locations h ON h.tenant_id=q.tenant_id AND h.id=q.quarantine_location_id
    LEFT JOIN public.purchase_receipt_lines pr ON pr.tenant_id=q.tenant_id AND pr.quality_inspection_id=q.id
    LEFT JOIN public.purchase_orders po ON po.tenant_id=q.tenant_id AND po.id=pr.purchase_order_id
    LEFT JOIN public.customer_return_receipts r ON r.tenant_id=q.tenant_id AND r.quality_inspection_id=q.id
    LEFT JOIN public.orders o ON o.tenant_id=q.tenant_id AND o.id=r.order_id
    WHERE q.tenant_id=$1 AND ($2::text[] IS NULL OR l.warehouse_id=ANY($2)) AND ($3::text IS NULL OR q.id=$3)
      AND ($4::text IS NULL OR b.lot_code=$4)
      AND (NOT $5::boolean OR q.pending_milli>0 OR q.held_milli>0 OR q.rejected_milli>COALESCE((
        SELECT SUM(d.quantity_milli) FROM public.quality_rejection_dispositions d
        WHERE d.tenant_id=q.tenant_id AND d.quality_inspection_id=q.id),0))
    ORDER BY q.created_at DESC,q.id DESC LIMIT $6 OFFSET $7`, [tenant,sites ?? null,id ?? null,
      page?.lotCode??null,page?.openOnly??false,receivingLimit(page),page?.offset??0]);
  return data.map(r => qualityInspectionFromRow(dates(r),r.units ?? []));
}

async function tasks(client: Client, tenant: string, sites?: readonly string[], id?: string,page?:ReceivingPage) {
  const data = await rows<Row & { units: string[] }>(client, `SELECT t.*,p.sku,p.name AS product_name,b.lot_code,
    to_char(b.expiry_date,'YYYY-MM-DD') AS expiry_date,l.code AS source_location,d.code AS suggested_destination,
    ARRAY(SELECT s.serial_number FROM public.putaway_task_serial_units u
      JOIN public.serial_units s ON s.tenant_id=u.tenant_id AND s.id=u.serial_unit_id
      WHERE u.tenant_id=t.tenant_id AND u.putaway_task_id=t.id AND u.status='open' ORDER BY s.serial_key) AS units
    FROM public.putaway_tasks t JOIN public.products p ON p.tenant_id=t.tenant_id AND p.id=t.product_id
    JOIN public.lots b ON b.tenant_id=t.tenant_id AND b.id=t.lot_id
    JOIN public.locations l ON l.tenant_id=t.tenant_id AND l.id=t.source_location_id
    LEFT JOIN public.locations d ON d.tenant_id=t.tenant_id AND d.id=t.suggested_destination_id
    WHERE t.tenant_id=$1 AND ($2::text[] IS NULL OR l.warehouse_id=ANY($2)) AND ($3::text IS NULL OR t.id=$3)
      AND ($4::text IS NULL OR b.lot_code=$4) AND (NOT $5::boolean OR t.status='open')
    ORDER BY (t.status='open') DESC,t.created_at DESC,t.id DESC LIMIT $6 OFFSET $7`, [tenant,sites ?? null,id ?? null,
      page?.lotCode??null,page?.openOnly??false,receivingLimit(page),page?.offset??0]);
  return data.map(r => putawayTaskFromRow(dates(r),r.units));
}

async function createTask(client: Client, { tenantId,actorId }: Context, inspection: string, item: Item, source: string,
  amount: number, units: string[]) {
  if (!amount) return null;
  const expired = isExpired(item.expiry_date);
  const candidates = await rows<{ id: string; code: string; same: boolean; fits: boolean }>(client, `SELECT l.id,l.code,
    COALESCE(bool_or(b.product_id=$3),false) AS same,l.capacity_cm3 IS NULL OR
    ($4::numeric IS NOT NULL AND count(b.product_id)=count(p.unit_volume_cm3) AND
      COALESCE(sum(b.on_hand_milli::numeric*p.unit_volume_cm3),0)+$4::numeric*$5::numeric<=l.capacity_cm3::numeric*1000) AS fits
    FROM public.locations l LEFT JOIN public.stock_balances b ON b.tenant_id=l.tenant_id AND b.location_id=l.id AND b.on_hand_milli>0
    LEFT JOIN public.products p ON p.tenant_id=b.tenant_id AND p.id=b.product_id
    WHERE l.tenant_id=$1 AND l.warehouse_id=$2 AND l.active AND l.kind=ANY($6::text[])
      AND NOT EXISTS (SELECT 1 FROM public.locations c WHERE c.tenant_id=l.tenant_id AND c.parent_id=l.id)
    GROUP BY l.id ORDER BY ${expired ? '' : "same DESC,count(b.product_id),(l.kind='storage') DESC,"}l.code`,
  [tenantId,item.warehouse_id,item.product_id,item.unit_volume_cm3,amount,expired ? ['quarantine'] : ['storage','pick-face']]);
  const choice = candidates.find(c => c.fits);
  const reason = choice ? expired ? 'Expired batch; route to quarantine.' : choice.same ? 'Keep this SKU together in '+choice.code+'.'
    : 'Fewest distinct SKUs; storage locations are preferred ('+choice.code+').'
    : candidates.length ? 'No eligible location has enough capacity for this task in this warehouse.'
      : expired ? 'This batch is expired. Add an active quarantine location.' : 'No active storage or pick-face location is available.';
  const id = randomUUID();
  await client.query(`INSERT INTO public.putaway_tasks
    (tenant_id,id,quality_inspection_id,product_id,lot_id,source_location_id,suggested_destination_id,suggestion_reason,quantity_milli,created_by,updated_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`, [tenantId,id,inspection,item.product_id,item.lot_id,source,choice?.id ?? null,reason,amount,actorId]);
  if (units.length) await client.query(`INSERT INTO public.putaway_task_serial_units
    (tenant_id,putaway_task_id,quality_inspection_id,serial_unit_id) SELECT $1,$2,$3,id FROM unnest($4::text[]) AS id`,
  [tenantId,id,inspection,units]);
  return id;
}

type Decision = InspectQualityInput | ReleaseQualityHoldInput;
type Operations = 'listQualityInspections' | 'listPutawayTasks' | 'inspectQuality' | 'releaseQualityHold' | 'disposeRejectedQuality' | 'completePutawayTask';

export class PostgresQualityRepository implements Pick<InventoryMutationRepository,Operations> {
  constructor(private readonly pool: PostgresConnectionPool) {}

  receivingQueue(tenantId:string,sites:string[],page:number){
    const start=(page-1)*pageSize+1;
    return withPostgresTenantTransaction(this.pool,tenantId,async client=>
      queuePage(await rows<ReceivingRow>(client,receivingSql('postgres'),[tenantId,sites,start,start+pageSize-1]),start));
  }

  listQualityInspections(tenantId: string, sites?: readonly string[],page?:ReceivingPage) {
    return withPostgresTenantTransaction(this.pool,tenantId,c => inspections(c,tenantId,sites,undefined,page));
  }
  listPutawayTasks(tenantId: string, sites?: readonly string[],page?:ReceivingPage) {
    return withPostgresTenantTransaction(this.pool,tenantId,c => tasks(c,tenantId,sites,undefined,page));
  }

  private change<T, I extends Item>(context: Context, action: string, id: string, input: object,
    apply: (client: Client, item: I) => Promise<{ result: T; details: Record<string,unknown> }>) {
    const { tenantId,actorId,idempotencyKey: key } = context;
    const task = action === 'inventory.putaway.complete';
    const hash = requestHash(task ? { taskId: id,...input } : { inspectionId: id,...input });
    return withPostgresTenantTransaction(this.pool,tenantId,async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[JSON.stringify(['inventory',tenantId,key])]);
      const [actor] = await rows<{ role: string }>(client,`SELECT role FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active FOR SHARE`,[tenantId,actorId]);
      if (!actor || !['admin','warehouse_manager',...(task ? ['operator'] : [])].includes(actor.role)) {
        throw new DomainError('FORBIDDEN','This account cannot perform the operation.',403);
      }
      const source = task ? 'source_location_id' : 'receipt_location_id';
      // Manual receiving transfers also advance tasks. Lock the product first on both paths.
      if (task) await client.query(`SELECT p.id FROM public.products p
        JOIN public.putaway_tasks t ON t.tenant_id=p.tenant_id AND t.product_id=p.id
        WHERE t.tenant_id=$1 AND t.id=$2 FOR UPDATE OF p`,[tenantId,id]);
      const [item] = await rows<I>(client,`SELECT x.*,x.${source} AS source,l.warehouse_id,p.sku,p.tracking_mode,p.unit_volume_cm3,
        b.lot_code,to_char(b.expiry_date,'YYYY-MM-DD') AS expiry_date FROM public.${task ? 'putaway_tasks' : 'quality_inspections'} x
        JOIN public.products p ON p.tenant_id=x.tenant_id AND p.id=x.product_id
        JOIN public.locations l ON l.tenant_id=x.tenant_id AND l.id=x.${source}
        JOIN public.lots b ON b.tenant_id=x.tenant_id AND b.id=x.lot_id
        WHERE x.tenant_id=$1 AND x.id=$2 FOR UPDATE OF p,x`,[tenantId,id]);
      if (!item) throw new DomainError(task ? 'PUTAWAY_TASK_NOT_FOUND' : 'QUALITY_INSPECTION_NOT_FOUND','Record not found.',404);
      if (actor.role !== 'admin') {
        const grant = await rows(client,`SELECT user_id FROM public.user_warehouse_access
          WHERE tenant_id=$1 AND user_id=$2 AND warehouse_id=$3 AND access_level='edit' FOR SHARE`,[tenantId,actorId,item.warehouse_id]);
        if (!grant.length) throw new DomainError('WAREHOUSE_ACCESS_DENIED','Edit access required.',403);
      }
      const [prior] = await rows<{ action: string; request_hash: string; response_json: T }>(client,
        'SELECT action,request_hash,response_json FROM public.inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$2',[tenantId,key]);
      if (prior) {
        if (prior.action !== action || prior.request_hash !== hash) throw new DomainError('IDEMPOTENCY_KEY_REUSED','That request key was already used.',409);
        return { result: prior.response_json, replayed: true };
      }
      const { result,details } = await apply(client,item);
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId,action,resourceType: task ? 'putaway_task' : 'quality_inspection',resourceId: id,details,
      });
      await client.query(`INSERT INTO public.inventory_idempotency (tenant_id,idempotency_key,action,request_hash,response_json,created_at)
        VALUES ($1,$2,$3,$4,$5::jsonb,now())`,[tenantId,key,action,hash,JSON.stringify(result)]);
      return { result,replayed: false };
    });
  }

  inspectQuality(context: Context, id: string, input: InspectQualityInput) {
    return this.decide(context,id,input,false);
  }
  releaseQualityHold(context: Context, id: string, input: ReleaseQualityHoldInput) {
    return this.decide(context,id,input,true);
  }

  private decide(context: Context, id: string, input: Decision, release: boolean) {
    const { tenantId,actorId } = context;
    return this.change<QualityInspection,Inspection>(context,release ? 'inventory.quality.release' : 'inventory.quality.inspect',
      id,input,async (client,item) => {
        const expected = Number(release ? item.held_milli : item.pending_milli);
        if (release && (!expected || !item.quarantine_location_id)) throw new DomainError('QUALITY_HOLD_NOT_FOUND','No held stock remains.',409);
        if (!release && (!expected || item.status !== 'pending')) throw new DomainError('QUALITY_INSPECTION_CLOSED','This inspection is closed.',409);
        const reason = requireReason(input.reason);
        const accepted = parseQuantity(input.acceptedQuantity,{ allowZero: true });
        const rejected = parseQuantity(input.rejectedQuantity,{ allowZero: true });
        const held = 'heldQuantity' in input ? parseQuantity(input.heldQuantity,{ allowZero: true }) : 0;
        if (accepted+held+rejected !== expected) throw new DomainError('QUALITY_QUANTITY_MISMATCH','Quantities must total '+formatQuantity(expected)+'.',400);
        const prior = release ? 'held' : 'pending';
        const serial = item.tracking_mode === 'serial';
        const evidence = await rows<{ id: string; serial_key: string }>(client,`SELECT s.id,s.serial_key FROM public.quality_inspection_serial_units u
          JOIN public.serial_units s ON s.tenant_id=u.tenant_id AND s.id=u.serial_unit_id
          WHERE u.tenant_id=$1 AND u.quality_inspection_id=$2 AND u.status=$3 FOR UPDATE OF u`,[tenantId,id,prior]);
        const available = new Map(evidence.map(s => [s.serial_key,s.id]));
        if (serial && available.size*1000 !== expected) throw new DomainError('SERIAL_QUALITY_EVIDENCE_MISSING','Serial evidence is incomplete.',409);
        const resolve = (names: string[] | undefined, amount: number) => normalizedSerialNumbers(names,amount,serial).map(name => {
          const key = name.toUpperCase(), unit = available.get(key);
          if (!unit) throw new DomainError('SERIAL_QUALITY_EVIDENCE_MISMATCH','Assign each eligible serial exactly once.',409);
          available.delete(key);
          return unit;
        });
        const split = { accepted: resolve(input.acceptedSerialNumbers,accepted),
          held: resolve('heldSerialNumbers' in input ? input.heldSerialNumbers : undefined,held),
          rejected: resolve(input.rejectedSerialNumbers,rejected) };
        const amount = release ? accepted : held+rejected;
        const sourceId = release ? item.quarantine_location_id! : item.source;
        const targetId = release ? (input as ReleaseQualityHoldInput).receivingLocationId : (input as InspectQualityInput).quarantineLocationId;
        if (amount && !targetId) throw new DomainError(release ? 'RECEIVING_LOCATION_REQUIRED' : 'QUARANTINE_LOCATION_REQUIRED','Choose a destination.',400);
        const lookup = await locations(client,tenantId,sourceId,amount ? targetId : undefined);
        const source = lookup(sourceId,[release ? 'quarantine' : 'receiving']);
        const sourceLocationScanCode = validateLocationScan(source,input.sourceLocationScanCode);
        const target = amount ? lookup(targetId!,[release ? 'receiving' : 'quarantine']) : null;
        if (source.warehouse_id !== item.warehouse_id || (target && source.warehouse_id !== target.warehouse_id)) {
          throw new DomainError(release ? 'QUALITY_RELEASE_WAREHOUSE_MISMATCH' : 'QUALITY_QUARANTINE_WAREHOUSE_MISMATCH','Stay within the receipt warehouse.',409);
        }
        const locationScanCode = target ? validateLocationScan(target,input.locationScanCode) : null;
        if (target) await move(client,context,item,source,target,amount,release ? split.accepted : [...split.held,...split.rejected],
          (release ? 'Quality hold released: ' : 'Quality hold/rejection: ')+reason,id);
        const nextAccepted = Number(item.accepted_milli)+accepted, nextRejected = Number(item.rejected_milli)+rejected;
        const status = qualityStatus(0,nextAccepted,held,nextRejected);
        await client.query(`UPDATE public.quality_inspections SET pending_milli=0,accepted_milli=$3,held_milli=$4,rejected_milli=$5,
          status=$6,reason=$7,quarantine_location_id=$8,updated_by=$9,updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2`,
        [tenantId,id,nextAccepted,held,nextRejected,status,reason,release ? source.id : target?.id ?? null,actorId]);
        for (const [outcome,units] of Object.entries(split)) {
          if (units.length) await client.query(`UPDATE public.quality_inspection_serial_units SET status=$3,updated_at=clock_timestamp()
            WHERE tenant_id=$1 AND quality_inspection_id=$2 AND serial_unit_id=ANY($4::text[])`,[tenantId,id,outcome,units]);
        }
        const putawayTaskId = await createTask(client,context,id,item,release && target ? target.id : source.id,accepted,split.accepted);
        return { result: (await inspections(client,tenantId,undefined,id))[0]!,details: { accepted: formatQuantity(accepted),
          held: formatQuantity(held),rejected: formatQuantity(rejected),reason,sourceLocationScanCode,locationScanCode,putawayTaskId,
          quarantineLocation: release ? source.code : target?.code ?? null,receivingLocation: release ? target?.code ?? null : source.code } };
      });
  }

  disposeRejectedQuality(context: Context, id: string, input: DisposeRejectedQualityInput) {
    const { tenantId,actorId } = context;
    return this.change<QualityInspection,Inspection>(context,'inventory.quality.dispose_rejected',id,input,async (client,item) => {
      if (!item.quarantine_location_id) throw new DomainError('QUALITY_QUARANTINE_NOT_FOUND','No quarantine location was recorded.',409);
      const [used] = await rows<{ n: string }>(client,`SELECT COALESCE(sum(quantity_milli),0) AS n
        FROM public.quality_rejection_dispositions WHERE tenant_id=$1 AND quality_inspection_id=$2`,[tenantId,id]);
      const remaining = Number(item.rejected_milli)-Number(used!.n);
      if (remaining <= 0) throw new DomainError('QUALITY_REJECTION_ALREADY_DISPOSED','No rejected stock remains.',409);
      const amount = parseQuantity(input.quantity);
      if (amount > remaining) throw new DomainError('QUALITY_DISPOSAL_EXCEEDS_REJECTED','Disposal exceeds rejected stock.',409);
      const reason = requireReason(input.reason);
      const serialNumbers = normalizedSerialNumbers(input.serialNumbers,amount,item.tracking_mode === 'serial');
      const selected = await rows<{ id: string }>(client,`SELECT s.id FROM public.quality_inspection_serial_units u
        JOIN public.serial_units s ON s.tenant_id=u.tenant_id AND s.id=u.serial_unit_id
        WHERE u.tenant_id=$1 AND u.quality_inspection_id=$2 AND u.status='rejected'
          AND s.serial_key=ANY($3::text[]) AND NOT ${disposed}`,[tenantId,id,serialNumbers.map(n => n.toUpperCase())]);
      if (selected.length !== serialNumbers.length) throw new DomainError('SERIAL_QUALITY_EVIDENCE_MISMATCH','Scan only undisposed rejected units.',409);
      const lookup = await locations(client,tenantId,item.quarantine_location_id);
      const source = lookup(item.quarantine_location_id,['quarantine']);
      if (source.warehouse_id !== item.warehouse_id) throw new DomainError('QUALITY_QUARANTINE_WAREHOUSE_MISMATCH','Invalid quarantine warehouse.',409);
      const sourceLocationScanCode = validateLocationScan(source,input.sourceLocationScanCode);
      const movementId = await move(client,context,item,source,null,amount,selected.map(s => s.id),'Scrap rejected quality stock: '+reason,id);
      const dispositionId = randomUUID();
      await client.query(`INSERT INTO public.quality_rejection_dispositions
        (tenant_id,id,quality_inspection_id,inventory_movement_id,quantity_milli,reason,actor_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [tenantId,dispositionId,id,movementId,amount,reason,actorId]);
      return { result: (await inspections(client,tenantId,undefined,id))[0]!,details: { dispositionId,movementId,
        quantity: formatQuantity(amount),reason,sourceLocation: source.code,sourceLocationScanCode,serialNumbers } };
    });
  }

  completePutawayTask(context: Context, id: string, input: CompletePutawayInput) {
    const { tenantId,actorId } = context;
    return this.change<CompletePutawayResult,Item & { completed_milli: string }>(context,'inventory.putaway.complete',id,input,async (client,item) => {
      if (item.status !== 'open') throw new DomainError('PUTAWAY_TASK_COMPLETE','This task is complete.',409);
      const amount = parseQuantity(input.quantity), completed = Number(item.completed_milli)+amount;
      const remaining = Number(item.quantity_milli)-completed;
      if (remaining < 0) throw new DomainError('PUTAWAY_QUANTITY_EXCEEDED','Quantity exceeds task remainder.',409);
      const names = normalizedSerialNumbers(input.serialNumbers,amount,item.tracking_mode === 'serial');
      const selected = await rows<{ id: string }>(client,`SELECT s.id FROM public.putaway_task_serial_units u
        JOIN public.serial_units s ON s.tenant_id=u.tenant_id AND s.id=u.serial_unit_id
        WHERE u.tenant_id=$1 AND u.putaway_task_id=$2 AND u.status='open' AND s.serial_key=ANY($3::text[]) FOR UPDATE OF u`,
      [tenantId,id,names.map(n => n.toUpperCase())]);
      if (selected.length !== names.length) throw new DomainError('PUTAWAY_SERIAL_NOT_IN_TASK','Scan open serials assigned to this task.',409);
      const lookup = await locations(client,tenantId,item.source,input.destinationLocationId);
      const source = lookup(item.source,['receiving']), target = lookup(input.destinationLocationId,['storage','pick-face','quarantine']);
      const sourceLocationScanCode = validateLocationScan(source,input.sourceLocationScanCode);
      const locationScanCode = validateLocationScan(target,input.locationScanCode);
      if (source.warehouse_id !== item.warehouse_id || target.warehouse_id !== source.warehouse_id) {
        throw new DomainError('PUTAWAY_WAREHOUSE_MISMATCH','Stay within the receipt warehouse.',409);
      }
      if (isExpired(item.expiry_date) !== (target.kind === 'quarantine')) {
        throw new DomainError(isExpired(item.expiry_date) ? 'EXPIRED_PUTAWAY_REQUIRES_QUARANTINE' : 'PUTAWAY_LOCATION_NOT_ALLOWED',
          'Only expired stock should go to quarantine.',409);
      }
      const available = await rows(client,`SELECT 1 FROM public.lot_balances b WHERE tenant_id=$1 AND lot_id=$2 AND location_id=$3
        AND on_hand_milli-reserved_milli-COALESCE((SELECT sum(q.pending_milli) FROM public.quality_inspections q
          WHERE q.tenant_id=b.tenant_id AND q.lot_id=b.lot_id AND q.receipt_location_id=b.location_id),0)>=$4`,
      [tenantId,item.lot_id,source.id,amount]);
      if (!available.length) throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK','Not enough inspected stock.',409);
      const reason = input.reason?.trim() || 'Putaway task completed';
      if (reason.length > 240) throw new DomainError('INVALID_REASON','Reason must be no longer than 240 characters.',400);
      const units = selected.map(s => s.id);
      const movementId = await move(client,context,item,source,target,amount,units,reason,'putaway:'+id);
      await client.query(`UPDATE public.putaway_tasks SET completed_milli=$3,status=$4,updated_by=$5,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND id=$2`,[tenantId,id,completed,remaining ? 'open' : 'completed',actorId]);
      if (units.length) await client.query(`UPDATE public.putaway_task_serial_units SET status='completed',updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND putaway_task_id=$2 AND serial_unit_id=ANY($3::text[])`,[tenantId,id,units]);
      return { result: { movementId,task: (await tasks(client,tenantId,undefined,id))[0]!,status: 'committed' },
        details: { sku: item.sku,lotCode: item.lot_code,source: source.code,destination: target.code,
          quantity: formatQuantity(amount),sourceLocationScanCode,locationScanCode,completed: formatQuantity(completed),remaining: formatQuantity(remaining) } };
    });
  }
}
