import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {FastifyInstance} from 'fastify';
import {DomainError,formatQuantity,lineNetMinor,taxMinor} from '@squirrel/domain';
import {PostgresAuditEventWriter,sqliteTransaction,withPostgresTenantTransaction,
  type AuditEventRepository,type PostgresConnectionPool} from '@squirrel/db';
import {principalFor} from './auth.ts';
import type {WarehouseAccessRepository} from './warehouse-access.ts';

type Row=Record<string,unknown>;
type Input={tenantId:string;actorId:string;warehouseId:string;orderId:string;locale?:'en'|'de'};
type Adapter={
  query:(sql:string,...args:string[])=>Promise<Row[]>;
  audit:(documentNumber:string,issuedAt:string)=>Promise<void>;
  postgres:boolean;
};

function safe(value:number){
  if(!Number.isSafeInteger(value))throw new DomainError('INVALID_MONEY_CALCULATION','Order amount exceeds safe precision.',400);
  return value;
}
function makeSnapshot(input:Input,rows:Row[]){
  const header=rows[0]!;
  const issuedAt=new Date().toISOString();
  const documentNumber='AB-'+issuedAt.slice(0,4)+'-'+randomUUID().toUpperCase();
  const lines=rows.map(row=>{
    const milli=safe(Number(row.requested_milli));
    const price=row.unit_price_minor==null?null:safe(Number(row.unit_price_minor));
    const rate=row.tax_rate_bps==null?null:safe(Number(row.tax_rate_bps));
    const net=price===null?null:lineNetMinor(price,milli);
    const tax=net===null||rate===null?null:taxMinor(net,rate);
    return {sku:String(row.sku),name:String(row.name),uom:String(row.uom),quantity:formatQuantity(milli),
      unitPriceMinor:price,taxRateBps:rate,netMinor:net,taxMinor:tax};
  });
  const net=lines.reduce((sum,line)=>safe(sum+(line.netMinor??0)),0);
  const tax=lines.reduce((sum,line)=>safe(sum+(line.taxMinor??0)),0);
  const totals=lines.every(l=>l.taxMinor!==null)?{netMinor:net,taxMinor:tax,grossMinor:safe(net+tax)}:null;
  return {version:1,locale:input.locale,issuedAt,documentNumber,orderNumber:String(header.order_number),
    workspace:String(header.workspace),warehouse:String(header.warehouse_code),customer:String(header.customer_name),
    orderedAt:new Date(String(header.created_at)).toISOString(),currency:String(header.currency_code),lines,totals};
}
export type Confirmation=ReturnType<typeof makeSnapshot>;

async function resolveConfirmation(input:Input,{query,audit,postgres}:Adapter){
  const {tenantId,actorId,warehouseId,orderId,locale}=input;
  const [order]=await query(`SELECT status FROM orders WHERE tenant_id=? AND id=? AND warehouse_id=?${postgres&&locale?' FOR UPDATE':''}`,
    tenantId,orderId,warehouseId);
  if(!order)throw new DomainError('ORDER_NOT_FOUND','Order not found.',404);
  const [existing]=await query('SELECT snapshot FROM order_confirmations WHERE tenant_id=? AND order_id=?',tenantId,orderId);
  if(existing)return JSON.parse(String(existing.snapshot)) as Confirmation;
  if(!locale)return null;
  if(order.status==='cancelled')throw new DomainError('ORDER_CANCELLED','Cannot confirm a cancelled order.',409);
  const rows=await query(`SELECT t.name AS workspace,w.code AS warehouse_code,o.order_number,o.customer_name,o.currency_code,o.created_at,
      l.requested_milli,l.unit_price_minor,l.tax_rate_bps,p.sku,p.name,p.uom
    FROM orders o JOIN tenants t ON t.id=o.tenant_id
    JOIN warehouses w ON w.tenant_id=o.tenant_id AND w.id=o.warehouse_id
    JOIN order_lines l ON l.tenant_id=o.tenant_id AND l.order_id=o.id
    JOIN products p ON p.tenant_id=l.tenant_id AND p.id=l.product_id
    WHERE o.tenant_id=? AND o.id=? AND o.warehouse_id=? ORDER BY p.sku,l.id`,tenantId,orderId,warehouseId);
  if(!rows.length)throw new DomainError('EMPTY_ORDER','Cannot confirm an empty order.',409);
  const snapshot=makeSnapshot(input,rows);
  await query(`INSERT INTO order_confirmations(tenant_id,order_id,document_number,snapshot,issued_at,issued_by)
    VALUES(?,?,?,?,?,?)`,tenantId,orderId,snapshot.documentNumber,JSON.stringify(snapshot),snapshot.issuedAt,actorId);
  await audit(snapshot.documentNumber,snapshot.issuedAt);
  return snapshot;
}
const event=(input:Input,documentNumber:string,occurredAt:string)=>({
  actorId:input.actorId,action:'order.confirmation.issued',resourceType:'order',resourceId:input.orderId,
  details:{documentNumber,warehouseId:input.warehouseId,locale:input.locale},occurredAt
});
type Store=(input:Input)=>Promise<Confirmation|null>;
export function sqliteConfirmations(db:DatabaseSync,events:AuditEventRepository):Store{
  return input=>sqliteTransaction(db,()=>resolveConfirmation(input,{
    postgres:false,query:async(sql,...args)=>db.prepare(sql).all(...args),
    audit:async(...args)=>{await events.append({tenantId:input.tenantId,...event(input,...args)});}
  }),input.locale?undefined:'read-snapshot');
}
export function postgresConfirmations(pool:PostgresConnectionPool):Store{
  return input=>withPostgresTenantTransaction(pool,input.tenantId,client=>resolveConfirmation(input,{
    postgres:true,query:async(sql,...args)=>{
      let n=0;
      const statement=sql.replace(/\?/g,()=>'$'+(++n))
        .replace(/\b(orders|order_lines|order_confirmations|tenants|warehouses|products)\b/g,'public.$1');
      return (await client.query(statement,args) as {rows:Row[]}).rows;
    },
    audit:(...args)=>new PostgresAuditEventWriter(client,input.tenantId).append(event(input,...args))
  }),input.locale?undefined:'read-snapshot');
}
export function registerConfirmations(app:FastifyInstance,store:Store,access:Pick<WarehouseAccessRepository,'warehouseForOrder'>){
  type Params={orderId:string};
  const url='/api/v1/orders/:orderId/confirmation';
  const params={type:'object',additionalProperties:false,required:['orderId'],properties:{orderId:{type:'string',minLength:1,maxLength:200}}};
  app.get<{Params:Params}>(url,{schema:{params}},async request=>{
    const actor=principalFor(request);
    const {orderId}=request.params;
    const warehouseId=await access.warehouseForOrder(actor,orderId,'view');
    return {document:await store({tenantId:actor.tenantId,actorId:actor.id,orderId,warehouseId})};
  });
  app.post<{Params:Params;Body:{locale:'de'|'en'}}>(url,{schema:{params,body:{
    type:'object',additionalProperties:false,required:['locale'],properties:{locale:{type:'string',enum:['de','en']}}
  }}},async request=>{
    const actor=principalFor(request);
    const {orderId}=request.params;
    const warehouseId=await access.warehouseForOrder(actor,orderId,'edit');
    return {document:await store({tenantId:actor.tenantId,actorId:actor.id,orderId,warehouseId,locale:request.body.locale})};
  });
}
