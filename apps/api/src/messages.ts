import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {FastifyInstance} from 'fastify';
import {DomainError} from '@squirrel/domain';
import {PostgresAuditEventWriter,sqliteTransaction,withPostgresTenantTransaction,
  type AuditEventRepository,type PostgresConnectionPool} from '@squirrel/db';
import {principalFor,type AuthPrincipal} from './auth.ts';

type Row=Record<string,unknown>;
type Tx={
  query:(sql:string,...args:(string|number)[])=>Promise<Row[]>;
  audit:(actorId:string,id:string,details:Row)=>Promise<void>;
};
type Store=<T>(tenant:string,write:boolean,work:(tx:Tx)=>Promise<T>)=>Promise<T>;
const event=(actorId:string,resourceId:string,details:Row)=>({
  action:'messages.broadcast',actorId,resourceId,resourceType:'message',details,occurredAt:new Date().toISOString()
});
export function sqliteMessages(db:DatabaseSync,audit:AuditEventRepository):Store {
  return (tenantId,write,work)=>sqliteTransaction(db,()=>work({
    query:async(sql,...args)=>db.prepare(sql).all(...args),
    audit:async(...args)=>{await audit.append({tenantId,...event(...args)});}
  }),write?undefined:'read-snapshot');
}
export function postgresMessages(pool:PostgresConnectionPool):Store {
  return (tenantId,write,work)=>withPostgresTenantTransaction(pool,tenantId,client=>work({
    async query(sql,...args){
      let n=0;
      const statement=sql.replace(/\?/g,()=>'$'+(++n))
        .replace(/\b(user_accounts|user_messages|message_deliveries)\b/g,'public.$1');
      return (await client.query(statement,args) as {rows:Row[]}).rows;
    },
    audit:(...args)=>new PostgresAuditEventWriter(client,tenantId).append(event(...args))
  }),write?undefined:'read-snapshot');
}

type Message={key:string;text:string};
type Broadcast=Message & {kind:'info'|'emergency';confirmation:boolean;audience:'all'|'selected';recipients:string[]};
type Direct=Message & {recipient:string};
const invalid=()=>new DomainError('INVALID_MESSAGE','Check the message and recipients.',400);
const missing=()=>new DomainError('MESSAGE_NOT_FOUND','Message not found.',404);

async function send(store:Store,actor:AuthPrincipal,data:Broadcast|Direct){
  const {tenantId,id:sender}=actor;
  const text=data.text.trim();
  if(!text||text.includes('\0'))throw invalid();
  const kind='recipient' in data?'direct':data.kind;
  const confirmation='confirmation' in data && data.confirmation;
  if('audience' in data && (data.audience==='all')!==(data.recipients.length===0))throw invalid();
  const recipients='recipient' in data?[data.recipient]:data.audience==='all'?'all':data.recipients;
  if(kind==='direct' && recipients.includes(sender))throw invalid();
  const hash=createHash('sha256').update(JSON.stringify([kind,text,confirmation,
    recipients==='all'?'all':[...recipients].sort()])).digest('hex');
  return store(tenantId,true,async({query,audit})=>{
    const id=randomUUID();
    const inserted=await query(`INSERT INTO user_messages
      (tenant_id,id,sender_id,request_key,request_hash,kind,body,confirmation,sent_at)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,sender_id,request_key) DO NOTHING RETURNING id`,
      tenantId,id,sender,data.key,hash,kind,text,Number(confirmation),new Date().toISOString());
    if(!inserted.length){
      const [old]=await query('SELECT id,request_hash FROM user_messages WHERE tenant_id=? AND sender_id=? AND request_key=?',tenantId,sender,data.key);
      if(!old||old.request_hash!==hash)throw new DomainError('MESSAGE_KEY_CONFLICT','Message key already used.',409);
      return {id:old.id};
    }
    const selected=recipients==='all'?[]:recipients;
    const clause=selected.length?' AND id IN ('+selected.map(()=>'?').join(',')+')':'';
    const deliveries=await query(`INSERT INTO message_deliveries (tenant_id,message_id,recipient_id)
      SELECT tenant_id,?,id FROM user_accounts WHERE tenant_id=? AND active${clause} RETURNING recipient_id`,
      id,tenantId,...selected);
    if(!deliveries.length || (recipients!=='all' && deliveries.length!==recipients.length))throw invalid();
    if(kind!=='direct')await audit(sender,id,{kind,confirmation,count:deliveries.length});
    return {id};
  });
}

const identifier={type:'string',minLength:1,maxLength:200,pattern:'^[^\\u0000]+$'};
const params={type:'object',additionalProperties:false,required:['id'],properties:{id:identifier}};
const content={key:{type:'string',pattern:'^[0-9a-f-]{36}$'},text:{type:'string',minLength:1,maxLength:2000}};
const offset={type:'integer',minimum:0,maximum:2147483647};
export function registerMessages(app:FastifyInstance,store:Store){
  app.post<{Body:Broadcast}>('/api/v1/messages/broadcast',{schema:{body:{
    type:'object',additionalProperties:false,required:['key','text','kind','confirmation','audience','recipients'],
    properties:{...content,kind:{type:'string',enum:['info','emergency']},confirmation:{type:'boolean'},
      audience:{type:'string',enum:['all','selected']},
      recipients:{type:'array',maxItems:100,uniqueItems:true,items:identifier}}
  }}},request=>send(store,principalFor(request),request.body));
  app.post<{Body:Direct}>('/api/v1/messages/direct',{schema:{body:{
    type:'object',additionalProperties:false,required:['key','text','recipient'],properties:{...content,recipient:identifier}
  }}},request=>send(store,principalFor(request),request.body));
  app.get<{Querystring:{offset?:number}}>('/api/v1/messages/recipients',{schema:{querystring:{
    type:'object',additionalProperties:false,properties:{offset}
  }}},request=>{
    const {tenantId}=principalFor(request);
    return store(tenantId,false,({query})=>query(`SELECT id,display_name,username FROM user_accounts
      WHERE tenant_id=? AND active ORDER BY display_name,id LIMIT 100 OFFSET ?`,tenantId,request.query.offset??0));
  });
  app.get('/api/v1/messages/status',request=>{
    const {tenantId,id}=principalFor(request);
    return store(tenantId,false,async({query})=>{
      const [totals]=await query(`SELECT COUNT(*) AS pending,
        SUM(CASE WHEN m.kind='emergency' THEN 1 ELSE 0 END) AS urgent
        FROM message_deliveries d JOIN user_messages m ON m.tenant_id=d.tenant_id AND m.id=d.message_id
        WHERE d.tenant_id=? AND d.recipient_id=? AND (d.read_at IS NULL OR (m.confirmation=1 AND d.confirmed_at IS NULL))`,tenantId,id);
      return {pending:Number(totals?.pending??0),urgent:Number(totals?.urgent??0)};
    });
  });
  app.get<{Querystring:{box?:'sent'|'inbox'|'pending';offset?:number}}>('/api/v1/messages',{schema:{querystring:{
    type:'object',additionalProperties:false,properties:{offset,box:{type:'string',enum:['sent','inbox','pending']}}
  }}},request=>{
    const {tenantId,id}=principalFor(request);
    const {box='inbox',offset=0}=request.query;
    const fields='m.id,m.kind,m.body,m.sent_at,m.confirmation,m.sender_id,u.display_name,u.username';
    return store(tenantId,false,({query})=>box==='sent'?query(`SELECT ${fields},
        (SELECT COUNT(*) FROM message_deliveries d WHERE d.tenant_id=m.tenant_id AND d.message_id=m.id) AS recipients,
        v.display_name AS recipient_name,v.username AS recipient_username
      FROM user_messages m JOIN user_accounts u ON u.tenant_id=m.tenant_id AND u.id=m.sender_id
      LEFT JOIN message_deliveries r ON m.kind='direct' AND r.tenant_id=m.tenant_id AND r.message_id=m.id
      LEFT JOIN user_accounts v ON v.tenant_id=r.tenant_id AND v.id=r.recipient_id
      WHERE m.tenant_id=? AND m.sender_id=? ORDER BY m.sent_at DESC,m.id DESC LIMIT 25 OFFSET ?`,tenantId,id,offset):
      query(`SELECT ${fields},d.read_at,d.confirmed_at FROM message_deliveries d
      JOIN user_messages m ON m.tenant_id=d.tenant_id AND m.id=d.message_id
      JOIN user_accounts u ON u.tenant_id=m.tenant_id AND u.id=m.sender_id
      WHERE d.tenant_id=? AND d.recipient_id=?
      ${box==='pending'?"AND (d.read_at IS NULL OR (m.confirmation=1 AND d.confirmed_at IS NULL)) ORDER BY CASE WHEN m.kind='emergency' THEN 0 ELSE 1 END,":"ORDER BY"}
      m.sent_at DESC,m.id DESC LIMIT 25 OFFSET ?`,tenantId,id,offset));
  });
  app.put<{Params:{id:string};Body:{confirm:boolean}}>('/api/v1/messages/:id/read',{schema:{params,
    body:{type:'object',additionalProperties:false,required:['confirm'],properties:{confirm:{type:'boolean'}}}
  }},request=>{
    const {tenantId,id}=principalFor(request);
    return store(tenantId,true,async({query})=>{
      const now=new Date().toISOString();
      const confirm=request.body.confirm;
      const [result]=await query(`UPDATE message_deliveries SET read_at=COALESCE(read_at,?)
        ${confirm?',confirmed_at=COALESCE(confirmed_at,?)':''}
        WHERE tenant_id=? AND recipient_id=? AND message_id=?
        ${confirm?'AND EXISTS(SELECT 1 FROM user_messages m WHERE m.tenant_id=message_deliveries.tenant_id AND m.id=message_deliveries.message_id AND m.confirmation=1)':''}
        RETURNING read_at,confirmed_at`,now,...(confirm?[now]:[]),tenantId,id,request.params.id);
      if(!result)throw missing();
      return result;
    });
  });
  app.get<{Params:{id:string};Querystring:{offset?:number}}>('/api/v1/messages/:id/receipts',{schema:{
    params,querystring:{type:'object',additionalProperties:false,properties:{offset}}
  }},request=>{
    const {tenantId,id}=principalFor(request);
    return store(tenantId,false,async({query})=>{
      const rows=await query(`SELECT u.display_name,u.username,d.confirmed_at FROM user_messages m
        JOIN message_deliveries d ON d.tenant_id=m.tenant_id AND d.message_id=m.id
        JOIN user_accounts u ON u.tenant_id=d.tenant_id AND u.id=d.recipient_id
        WHERE m.tenant_id=? AND m.sender_id=? AND m.id=? AND m.confirmation=1 AND m.kind<>'direct'
        ORDER BY u.display_name,u.id LIMIT 100 OFFSET ?`,tenantId,id,request.params.id,request.query.offset??0);
      if(!rows.length&&!request.query.offset)throw missing();
      return rows;
    });
  });
}
