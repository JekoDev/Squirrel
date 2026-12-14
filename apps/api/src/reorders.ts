import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DomainError, formatQuantity, parseQuantity } from '@squirrel/domain';
import { PostgresAuditEventWriter, SqliteAuditEventRepository, sqliteTransaction,
  withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import { SqliteInventoryReadRepository, type ReplenishmentSuggestion, type StockReadRepository } from './inventory-read-repository.ts';
import { PostgresInventoryReadRepository } from './postgres-inventory-read.ts';

type Row=Record<string,unknown>;
type Entry=ReplenishmentSuggestion & {
  unitCostMinor:string|null; currency:string|null; offerVersion:string|null;
  status:'pending'|'limit'|'supplier'|'approved'|'rejected';
};
type Tx={
  pg:boolean;
  read:Pick<StockReadRepository,'listInventory'|'getReplenishmentSuggestions'>;
  query:(sql:string,...args:(string|number)[])=>Promise<Row[]>;
  audit:(actorId:string,action:string,warehouseId:string,details:Row)=>Promise<unknown>;
};
export type ReorderStore=<T>(tenant:string,work:(tx:Tx)=>Promise<T>)=>Promise<T>;
export type ReorderApproval={batchId:string;productId:string};
export type ScheduleSettings={revision:string;intervalMinutes:number;limit:string};
const stale=():never=>{throw new DomainError('REORDER_STALE','Refresh the schedule and review the current stock and supplier terms.',409);};

export function sqliteReorderTx(db:DatabaseSync,tenant:string):Tx {
  return {
    pg:false, read:new SqliteInventoryReadRepository(db),
    query:async(sql,...args)=>db.prepare(sql).all(...args),
    audit:(actorId,action,resourceId,details)=>new SqliteAuditEventRepository(db).append({
      tenantId:tenant,actorId,action,resourceId,resourceType:'reorder_schedule',details,occurredAt:new Date().toISOString()
    })
  };
}
export function postgresReorderTx(pool:PostgresConnectionPool,client:PostgresQueryClient,tenant:string):Tx {
  return {
    pg:true, read:PostgresInventoryReadRepository.inTransaction(pool,tenant,client),
    query:async(sql,...args)=>{
      let n=0;
      const statement=sql.replace(/\?/g,()=>'$'+(++n))
        .replace(/\b(reorder_schedules|warehouses|products|product_suppliers|user_accounts|user_warehouse_access)\b/g,'public.$1');
      return (await client.query(statement,args) as {rows:Row[]}).rows;
    },
    audit:(actorId,action,resourceId,details)=>new PostgresAuditEventWriter(client,tenant).append({
      actorId,action,resourceId,resourceType:'reorder_schedule',details
    })
  };
}
export function sqliteReorders(db:DatabaseSync):ReorderStore {
  return (tenant,work)=>sqliteTransaction(db,()=>work(sqliteReorderTx(db,tenant)));
}
export function postgresReorders(pool:PostgresConnectionPool):ReorderStore {
  return (tenant,work)=>withPostgresTenantTransaction(pool,tenant,client=>work(postgresReorderTx(pool,client,tenant)));
}

async function authorize(tx:Tx,tenant:string,site:string,actor:string) {
  const [user]=await tx.query('SELECT role FROM user_accounts WHERE tenant_id=? AND id=? AND active'+
    (tx.pg?' FOR SHARE':''),tenant,actor);
  if(user?.role==='admin') return;
  if(user?.role==='warehouse_manager' && (await tx.query(
    "SELECT 1 FROM user_warehouse_access WHERE tenant_id=? AND user_id=? AND warehouse_id=? AND access_level='edit'"+
    (tx.pg?' FOR SHARE':''),tenant,actor,site)).length) return;
  throw new DomainError('WAREHOUSE_ACCESS_DENIED','Warehouse edit access required.',403);
}

async function snapshot(tx:Tx,tenant:string,site:string,limit:number,now:Date) {
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const inventory=await tx.read.listInventory(tenant,date,[site]);
  const {items}=await tx.read.getReplenishmentSuggestions(tenant,inventory,[site]);
  const offers=await tx.query('SELECT product_id,supplier_id,version,unit_cost_minor,currency_code FROM product_suppliers WHERE tenant_id=?',tenant);
  const terms=new Map(offers.map(row=>[JSON.stringify([row.product_id,row.supplier_id]),row]));
  return items.map((item):Entry=>{
    const offer=terms.get(JSON.stringify([item.productId,item.supplierId]));
    const quantity=item.orderQuantity && parseQuantity(item.orderQuantity);
    const incoming=parseQuantity(item.incoming,{allowZero:true});
    const available=parseQuantity(item.available,{allowZero:true});
    const over=quantity && (quantity>limit || (item.maxStock!==null &&
      available+incoming+quantity>parseQuantity(item.maxStock,{allowZero:true})));
    return {...item,unitCostMinor:offer?.unit_cost_minor==null?null:String(offer.unit_cost_minor),
      currency:offer?String(offer.currency_code):null,offerVersion:offer?String(offer.version):null,
      status:!offer || !quantity?'supplier':over?'limit':'pending'};
  });
}

async function getRow(tx:Tx,tenant:string,site:string,lock=false) {
  const [row]=await tx.query('SELECT * FROM reorder_schedules WHERE tenant_id=? AND warehouse_id=?'+
    (lock && tx.pg?' FOR UPDATE':''),tenant,site);
  return row;
}
function view(row:Row|undefined) {
  if(!row) return null;
  return {warehouseId:String(row.warehouse_id),revision:String(row.revision),
    intervalMinutes:Number(row.interval_minutes),limit:formatQuantity(Number(row.limit_milli)),
    nextAt:row.interval_minutes?String(row.next_at):null,checkedAt:row.checked_at,
    batchId:String(row.batch_id),entries:JSON.parse(String(row.entries)) as Entry[]};
}
export async function schedule(tx:Tx,tenant:string,site:string,actor:string,settings?:ScheduleSettings) {
  await authorize(tx,tenant,site,actor);
  if(!settings) return view(await getRow(tx,tenant,site));
  if(tx.pg) await tx.query('SELECT pg_advisory_xact_lock(hashtextextended(?,0))',JSON.stringify(['reorder-settings',tenant,site]));
  const [warehouse]=await tx.query('SELECT id FROM warehouses WHERE tenant_id=? AND id=?',tenant,site);
  if(!warehouse) throw new DomainError('WAREHOUSE_NOT_FOUND','Choose a warehouse.',404);
  const current=await getRow(tx,tenant,site,true);
  if((current?.revision??'')!==settings.revision) return stale();
  const limit=parseQuantity(settings.limit);
  const revision=randomUUID();
  const now=new Date();
  const entries=settings.intervalMinutes?await snapshot(tx,tenant,site,limit,now):[];
  const next=new Date(now.getTime()+settings.intervalMinutes*60_000).toISOString();
  await tx.query(`INSERT INTO reorder_schedules
    (tenant_id,warehouse_id,revision,interval_minutes,limit_milli,next_at,checked_at,batch_id,entries)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,warehouse_id) DO UPDATE SET revision=excluded.revision,
    interval_minutes=excluded.interval_minutes,limit_milli=excluded.limit_milli,next_at=excluded.next_at,
    checked_at=excluded.checked_at,batch_id=excluded.batch_id,entries=excluded.entries`,
    tenant,site,revision,settings.intervalMinutes,limit,next,now.toISOString(),randomUUID(),JSON.stringify(entries));
  await tx.audit(actor,'procurement.reorder.schedule',site,{...settings,revision,warehouseId:site});
  return view(await getRow(tx,tenant,site));
}

// Each worker turn advances one due warehouse. The row lock serializes ticks and decisions.
export async function tickReorders(store:ReorderStore,tenant:string,now=new Date()) {
  return store(tenant,async tx=>{
    const [row]=await tx.query(`SELECT * FROM reorder_schedules WHERE tenant_id=? AND interval_minutes>0 AND next_at<=?
      ORDER BY next_at,warehouse_id LIMIT 1`+(tx.pg?' FOR UPDATE SKIP LOCKED':''),tenant,now.toISOString());
    if(!row) return false;
    const site=String(row.warehouse_id);
    const entries=await snapshot(tx,tenant,site,Number(row.limit_milli),now);
    const next=new Date(now.getTime()+Number(row.interval_minutes)*60_000).toISOString();
    await tx.query('UPDATE reorder_schedules SET entries=?,batch_id=?,checked_at=?,next_at=? WHERE tenant_id=? AND warehouse_id=?',
      JSON.stringify(entries),randomUUID(),now.toISOString(),next,tenant,site);
    return true;
  });
}

export async function decideReorder(tx:Tx,tenant:string,site:string,actor:string,ref:ReorderApproval,
  order?:{supplierId:string;lines:{sku:string;quantity:string}[]}) {
  await authorize(tx,tenant,site,actor);
  const current=view(await getRow(tx,tenant,site,true));
  if(!current?.intervalMinutes || current.batchId!==ref.batchId) return stale();
  const item=current.entries.find(entry=>entry.productId===ref.productId);
  if(item?.status!=='pending') return stale();
  if(order) {
    if(order.supplierId!==item.supplierId || order.lines.length!==1 || order.lines[0]?.sku!==item.sku ||
       order.lines[0]?.quantity!==item.orderQuantity) return stale();
    if(tx.pg) {
      await tx.query('SELECT id FROM products WHERE tenant_id=? AND id=? FOR SHARE',tenant,item.productId);
      await tx.query('SELECT id FROM product_suppliers WHERE tenant_id=? AND product_id=? FOR SHARE',tenant,item.productId);
    }
    const latest=await snapshot(tx,tenant,site,parseQuantity(current.limit),new Date());
    if(JSON.stringify(latest.find(entry=>entry.productId===item.productId))!==JSON.stringify(item)) return stale();
  }
  item.status=order?'approved':'rejected';
  await tx.query('UPDATE reorder_schedules SET entries=? WHERE tenant_id=? AND warehouse_id=?',
    JSON.stringify(current.entries),tenant,site);
  await tx.audit(actor,'procurement.reorder.'+item.status,site,{...ref,warehouseId:site,sku:item.sku,
    supplierId:item.supplierId,quantity:item.orderQuantity,limit:current.limit});
  return current;
}
