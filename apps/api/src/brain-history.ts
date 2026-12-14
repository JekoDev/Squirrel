import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {FastifyInstance} from 'fastify';
import {DomainError} from '@squirrel/domain';
import {sqliteTransaction,withPostgresTenantTransaction,type AuditEventRepository,type PostgresConnectionPool} from '@squirrel/db';
import type {ModelProvider} from '@squirrel/brain';
import {principalFor} from './auth.ts';

type Row=Record<string,unknown>;
type Query=(sql:string,...args:(string|number)[])=>Promise<Row[]>;
type Store=<T>(tenantId:string,work:(query:Query)=>Promise<T>)=>Promise<T>;
type Entry={id:string;tenantId:string;actorId:string;provider:string;model:string;startedAt:string;expiresAt:string};
type Outcome='started'|'answered'|'failed';

export function sqliteHistory(db:DatabaseSync):Store{
  return (_tenant,work)=>sqliteTransaction(db,()=>work(async(sql,...args)=>db.prepare(sql).all(...args)));
}
export function postgresHistory(pool:PostgresConnectionPool):Store{
  return (tenant,work)=>withPostgresTenantTransaction(pool,tenant,client=>work(async(sql,...args)=>{
    let n=0;
    const statement=sql.replace(/\?/g,()=>'$'+(++n)).replace(/\b(brain_external_history|user_accounts)\b/g,'public.$1');
    return (await client.query(statement,args) as {rows:Row[]}).rows;
  }));
}

// Only the user-facing pair is eligible. Suppress the whole field on a secret marker.
export function redactHistory(value:string){
  if(/(?:password|passwd|passwort|kennwort|private.key|api[ _-]?key|secret|bearer|authorization|access[ _-]?token|refresh[ _-]?token|token\s*[:=]|cookie\s*[:=]|otpauth:|sk-[\w-]{10,}|gh[pousr]_|-----BEGIN|<think\b|<analysis\b)/iu.test(value))return '[redacted]';
  return value.replace(/\S+/gu, word=>word.includes('@')?'[email]':word)
    .replace(/(?:https?|ftp):\/\/\S+/giu,'[url]')
    .replace(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/giu,'[account]')
    .replace(/\+?\d(?:[ .()/-]?\d){7,}/gu,'[number]')
    .replace(/[\w-]{32,}/gu,'[identifier]').slice(0,4000);
}
function aad(entry:Entry,outcome:string){
  return Buffer.from(JSON.stringify([1,entry.tenantId,entry.id,entry.actorId,entry.provider,entry.model,entry.startedAt,entry.expiresAt,outcome]));
}
function seal(key:Buffer,entry:Entry,outcome:Outcome,prompt:string,answer:string|null){
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(aad(entry,outcome));
  const content=JSON.stringify({prompt:redactHistory(prompt),answer:answer===null?null:redactHistory(answer)});
  const ciphertext=Buffer.concat([cipher.update(content,'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),ciphertext]).toString('base64');
}
function open(key:Buffer,entry:Entry,outcome:string,value:string){
  try{
    const bytes=Buffer.from(value,'base64');
    const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
    cipher.setAAD(aad(entry,outcome));
    cipher.setAuthTag(bytes.subarray(12,28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8')) as {prompt:string;answer:string|null};
  }catch{throw new DomainError('HISTORY_UNAVAILABLE','Cannot open this record.',503);}
}
function metadata(r:Row):Entry{
  return {tenantId:String(r.tenant_id),id:String(r.id),actorId:String(r.actor_id),provider:String(r.provider),
    model:String(r.model),startedAt:String(r.started_at),expiresAt:String(r.expires_at)};
}
export function createBrainHistory(store:Store,env:NodeJS.ProcessEnv=process.env,clock:()=>number=Date.now){
  const ids=(v?:string)=>(v??'').split(',').map(s=>s.trim()).filter(Boolean);
  const tenants=new Set(ids(env.SQUIRREL_AI_HISTORY_TENANTS));
  const cleanup=new Set([...tenants,...ids(env.SQUIRREL_AI_HISTORY_PURGE_TENANTS)]);
  const key=Buffer.from(env.SQUIRREL_AI_HISTORY_KEY??'','base64');
  const days=Number(env.SQUIRREL_AI_HISTORY_DAYS??7);
  if(tenants.size&&(key.length!==32||key.toString('base64')!==env.SQUIRREL_AI_HISTORY_KEY||
    !Number.isInteger(days)||days<1||days>30))throw Error('Brain history needs a dedicated 32-byte base64 key and 1–30 days retention.');
  const now=()=>new Date(clock()).toISOString();
  const retention=(tenant:string)=>tenants.has(tenant)?days:0;
  async function purge(){
    for(const tenant of cleanup){
      await store(tenant,query=>query('DELETE FROM brain_external_history WHERE tenant_id=? AND expires_at<=?',tenant,now()));
    }
  }
  async function record<T extends {answer:string}>(context:{tenantId:string;actorId:string;id:string;profile?:string|undefined},
    provider:ModelProvider,prompt:string,run:(p:ModelProvider)=>Promise<T>):Promise<T>{
    if(!provider.remote||!tenants.has(context.tenantId))return run(provider);
    const started=clock();
    const entry:Entry={...context,provider:context.profile?context.profile+' / '+provider.id:provider.id,model:provider.model,
      startedAt:new Date(started).toISOString(),expiresAt:new Date(started+days*86400000).toISOString()};
    let initiated=false;
    const wrapped:ModelProvider={id:provider.id,model:provider.model,remote:true,complete:async request=>{
      if(!initiated){
        const encrypted=seal(key,entry,'started',prompt,null);
        await store(entry.tenantId,q=>q('INSERT INTO brain_external_history (tenant_id,id,actor_id,provider,model,started_at,expires_at,outcome,sealed) VALUES (?,?,?,?,?,?,?,?,?)',
          entry.tenantId,entry.id,entry.actorId,entry.provider,entry.model,entry.startedAt,entry.expiresAt,'started',encrypted));
        initiated=true;
      }
      return provider.complete(request);
    }};
    async function finish(outcome:Outcome,answer:string|null){
      const encrypted=seal(key,entry,outcome,prompt,answer);
      await store(entry.tenantId,q=>q('UPDATE brain_external_history SET outcome=?,sealed=? WHERE tenant_id=? AND id=?',
        outcome,encrypted,entry.tenantId,entry.id));
    }
    let result:T;
    try{result=await run(wrapped);}
    catch(error){if(initiated)await finish('failed',null);throw error;}
    if(initiated)await finish('answered',result.answer);
    return result;
  }
  async function list(tenant:string,offset:number){
    if(!tenants.has(tenant))return [];
    const rows=await store(tenant,q=>q('SELECT h.id,h.actor_id,h.provider,h.model,h.started_at,h.expires_at,h.outcome,u.display_name,u.username FROM brain_external_history h JOIN user_accounts u ON u.tenant_id=h.tenant_id AND u.id=h.actor_id WHERE h.tenant_id=? AND h.expires_at>? ORDER BY h.started_at DESC,h.id DESC LIMIT 25 OFFSET ?',tenant,now(),offset));
    return rows.map(r=>({id:r.id,actorId:r.actor_id,author:r.display_name,username:r.username,provider:r.provider,model:r.model,
      startedAt:r.started_at,expiresAt:r.expires_at,outcome:r.outcome}));
  }
  async function detail(tenant:string,id:string){
    const row=tenants.has(tenant)?(await store(tenant,q=>q('SELECT * FROM brain_external_history WHERE tenant_id=? AND id=? AND expires_at>?',tenant,id,now())))[0]:undefined;
    if(!row)throw new DomainError('HISTORY_NOT_FOUND','History entry not found.',404);
    return open(key,metadata(row),String(row.outcome),String(row.sealed));
  }
  return {retention,record,list,detail,purge,scheduled:cleanup.size>0};
}

export function registerBrainHistory(app:FastifyInstance,history:ReturnType<typeof createBrainHistory>,events:AuditEventRepository){
  if(history.scheduled){
    let running:Promise<void>|undefined;
    const sweep=()=>running??=history.purge().catch(()=>{app.log.error('Brain history expiry sweep failed.');}).finally(()=>{running=undefined;});
    const timer=setInterval(sweep,60_000);
    timer.unref();
    app.addHook('onReady',async()=>{await sweep();});
    app.addHook('onClose',async()=>{clearInterval(timer);await running;});
  }
  app.get<{Querystring:{offset?:number}}>('/api/v1/brain/history',{schema:{querystring:{
    type:'object',additionalProperties:false,properties:{offset:{type:'integer',minimum:0,maximum:2147483647}}
  }}},async request=>{
    const actor=principalFor(request);
    const offset=request.query.offset??0;
    await events.append({tenantId:actor.tenantId,actorId:actor.id,action:'brain.history.list',resourceType:'brain_history',
      resourceId:actor.tenantId,details:{offset},occurredAt:new Date().toISOString()});
    return {days:history.retention(actor.tenantId),items:await history.list(actor.tenantId,offset)};
  });
  app.get<{Params:{id:string}}>('/api/v1/brain/history/:id',{schema:{params:{
    type:'object',required:['id'],properties:{id:{type:'string',pattern:'^[a-f0-9-]{36}$'}}
  }}},async request=>{
    const actor=principalFor(request);
    await events.append({tenantId:actor.tenantId,actorId:actor.id,action:'brain.history.open',resourceType:'brain_history',
      resourceId:request.params.id,details:{},occurredAt:new Date().toISOString()});
    return history.detail(actor.tenantId,request.params.id);
  });
}
