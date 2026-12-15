import { sqliteTransaction } from './sqlite-transaction.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from './audit.ts';
import type { PostgresConnectionPool, PostgresQueryClient } from './postgres-tenant-transaction.ts';
import { withPostgresTenantTransaction } from './postgres-tenant-transaction.ts';
import { PostgresAuditEventWriter } from './postgres-audit-event-writer.ts';

export type BrainProviderKind = 'openai-compatible' | 'ollama';

export type BrainProviderLocalSettings = {
  providerKind: BrainProviderKind;
  baseUrl: string;
  model: string;
};

export type BrainProviderSettingsContext = {
  tenantId: string;
  actorId: string;
};

type Selection={local:BrainProviderLocalSettings|null;destination:string|null};
type RemoteSelection={destination:string;profile:string;model:string};
type QuotaRequest={tenantId:string;destination:string} & (
  | {kind:'list';userId?:string}
  | {kind:'limit';actorId:string;userId:string;dailyLimit:number}
  | {kind:'charge';userId:string;tokens:number}
);
type Quota={userId:string;username:string;role:string;dailyLimit:number|null;used:number;remaining:number|null;day:string};
type Query=(sql:string,args:(string|number)[])=>Promise<Record<string,unknown>[]>;

async function quotas(input:QuotaRequest,query:Query,pg:boolean){
  const {tenantId,destination,userId}=input;
  const day=new Date().toISOString().slice(0,10);
  if(!/^[a-f0-9]{64}$/.test(destination) || userId==='') throw new TypeError('Invalid quota scope.');
  const keys=[tenantId,destination];
  if(input.kind!=='list'){
    const user=await query('SELECT role FROM user_accounts WHERE tenant_id=? AND id=? AND active'+(pg?' FOR UPDATE':''),[tenantId,input.userId]);
    if(!user.length) return [];
    if(input.kind==='limit'){
      await query(`INSERT INTO brain_remote_quotas(tenant_id,destination,user_id,daily_limit,usage_day,used)
        VALUES(?,?,?,?,?,0) ON CONFLICT(tenant_id,user_id,destination) DO UPDATE SET daily_limit=excluded.daily_limit`,
        [...keys,input.userId,input.dailyLimit,day]);
    }else{
      if(!Number.isSafeInteger(input.tokens)||input.tokens<1) throw new TypeError('Invalid token count.');
      // The user lock serializes grants and debits, including the first request of the day.
      const [row]=await query('SELECT daily_limit,usage_day,used FROM brain_remote_quotas WHERE tenant_id=? AND destination=? AND user_id=?',
        [...keys,input.userId]);
      const limit=row?.daily_limit??(user[0]!.role==='admin'?Infinity:0);
      const used=row?.usage_day===day?Number(row.used):0;
      if(used+input.tokens>Number(limit)) return [];
      await query(`INSERT INTO brain_remote_quotas(tenant_id,destination,user_id,usage_day,used)
        VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,user_id,destination) DO UPDATE SET usage_day=excluded.usage_day,used=excluded.used`,
        [...keys,input.userId,day,used+input.tokens]);
    }
  }
  const rows=await query(`SELECT u.id,u.username,u.role,q.daily_limit,q.usage_day,q.used FROM user_accounts u
    LEFT JOIN brain_remote_quotas q ON q.tenant_id=u.tenant_id AND q.user_id=u.id AND q.destination=?
    WHERE u.tenant_id=? AND u.active${userId?' AND u.id=?':''} ORDER BY u.username_key`,[destination,tenantId,...(userId?[userId]:[])]);
  return rows.map((row):Quota=>{
    const used=row.usage_day===day?Number(row.used):0;
    const dailyLimit=row.daily_limit==null?(row.role==='admin'?null:0):Number(row.daily_limit);
    return {userId:String(row.id),username:String(row.username),role:String(row.role),dailyLimit,used,day,
      remaining:dailyLimit===null?null:Math.max(0,dailyLimit-used)};
  });
}
function quotaEvent(input:Extract<QuotaRequest,{kind:'limit'}>){
  return {actorId:input.actorId,action:'brain.remote_quota.update',resourceType:'user_account',resourceId:input.userId,
    details:{destination:input.destination,dailyLimit:input.dailyLimit},occurredAt:new Date().toISOString()};
}
function readSelection(row:Record<string,unknown>|undefined):Selection{
  const local=row?.provider_kind==null?null:{providerKind:String(row.provider_kind) as BrainProviderKind,baseUrl:String(row.base_url),model:String(row.model)};
  if(local)validateSettings(local);
  return {local,destination:row?.destination==null?null:String(row.destination)};
}
function remoteEvent(context:BrainProviderSettingsContext,settings:RemoteSelection,occurredAt:string){
  validateContext(context);
  if(!/^[a-f0-9]{64}$/.test(settings.destination)||!Number.isFinite(Date.parse(occurredAt)))throw new TypeError('Invalid remote selection.');
  return {actorId:context.actorId,action:'brain.provider_configuration.remote',resourceType:'brain_provider_configuration',
    resourceId:context.tenantId,details:{profile:settings.profile,model:settings.model,destination:settings.destination},occurredAt};
}
export type BrainProviderSettingsRepository = {
  quotas(input:QuotaRequest):Promise<Quota[]>;
  selection(tenantId:string):Promise<Selection>;
  saveRemote(context:BrainProviderSettingsContext,settings:RemoteSelection,updatedAt:string):Promise<void>;
  get(tenantId: string): Promise<BrainProviderLocalSettings | undefined>;
  saveLocal(context: BrainProviderSettingsContext, settings: BrainProviderLocalSettings, updatedAt: string): Promise<void>;
  reset(context: BrainProviderSettingsContext, auditDetails: { environmentProviderId: string; remote: boolean }, occurredAt: string): Promise<void>;
};

function validateSettings(settings: BrainProviderLocalSettings): void {
  if ((settings.providerKind !== 'openai-compatible' && settings.providerKind !== 'ollama')
    || !settings.baseUrl.trim() || settings.baseUrl.trim() !== settings.baseUrl || settings.baseUrl.length > 500
    || !settings.model.trim() || settings.model.trim() !== settings.model || settings.model.length > 200) {
    throw new TypeError('Brain provider settings are invalid.');
  }
}

function validateTenantId(tenantId: string): void {
  if (!tenantId || tenantId.trim() !== tenantId || tenantId.length > 200) {
    throw new TypeError('Brain provider settings tenant is invalid.');
  }
}

function validateContext(context: BrainProviderSettingsContext): void {
  if (!context.tenantId || context.tenantId.trim() !== context.tenantId || context.tenantId.length > 200
    || !context.actorId || context.actorId.trim() !== context.actorId || context.actorId.length > 200) {
    throw new TypeError('Brain provider settings context is invalid.');
  }
}

/** Local SQLite profile. Mutations and audit/outbox records share one transaction. */
export class SqliteBrainProviderSettingsRepository implements BrainProviderSettingsRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  async quotas(input:QuotaRequest){
    return sqliteTransaction(this.db,async()=>{
      const rows=await quotas(input,async(sql,args)=>this.db.prepare(sql).all(...args),false);
      if(rows.length && input.kind==='limit') await this.auditEvents.append({...quotaEvent(input),tenantId:input.tenantId});
      return rows;
    },input.kind==='list'?'read-snapshot':undefined);
  }

  async selection(tenantId:string){
    validateTenantId(tenantId);
    return sqliteTransaction(this.db,()=>readSelection(this.db.prepare(`SELECT l.provider_kind,l.base_url,l.model,r.destination
      FROM tenants t LEFT JOIN tenant_brain_provider_settings l ON l.tenant_id=t.id
      LEFT JOIN tenant_brain_remote_selection r ON r.tenant_id=t.id WHERE t.id=?`).get(tenantId)),'read-snapshot');
  }

  async saveRemote(context:BrainProviderSettingsContext,settings:RemoteSelection,updatedAt:string){
    const event=remoteEvent(context,settings,updatedAt);
    await sqliteTransaction(this.db,async()=>{
      this.db.prepare(`INSERT INTO tenant_brain_remote_selection(tenant_id,destination,updated_by,updated_at)
        VALUES(?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET destination=excluded.destination,
        updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
        .run(context.tenantId,settings.destination,context.actorId,updatedAt);
      await this.auditEvents.append({...event,tenantId:context.tenantId});
    });
  }

  async get(tenantId: string): Promise<BrainProviderLocalSettings | undefined> {
    validateTenantId(tenantId);
    const row = this.db.prepare(`SELECT provider_kind, base_url, model
      FROM tenant_brain_provider_settings WHERE tenant_id = ?`).get(tenantId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const settings = { providerKind: String(row.provider_kind) as BrainProviderKind, baseUrl: String(row.base_url), model: String(row.model) };
    validateSettings(settings);
    return settings;
  }

  async saveLocal(context: BrainProviderSettingsContext, settings: BrainProviderLocalSettings, updatedAt: string): Promise<void> {
    validateContext(context);
    validateSettings(settings);
    if (!Number.isFinite(Date.parse(updatedAt))) throw new TypeError('Brain provider settings timestamp is invalid.');
    return sqliteTransaction(this.db, async () => {
      this.db.prepare('DELETE FROM tenant_brain_remote_selection WHERE tenant_id=?').run(context.tenantId);
      this.db.prepare(`INSERT INTO tenant_brain_provider_settings (tenant_id, provider_kind, base_url, model, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id) DO UPDATE SET provider_kind = excluded.provider_kind, base_url = excluded.base_url,
          model = excluded.model, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
        .run(context.tenantId, settings.providerKind, settings.baseUrl, settings.model, context.actorId, updatedAt);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId,
        action: 'brain.provider_configuration.updated', resourceType: 'brain_provider_configuration', resourceId: context.tenantId,
        details: { providerKind: settings.providerKind, model: settings.model }, occurredAt: updatedAt,
      });
    });
  }

  async reset(
    context: BrainProviderSettingsContext,
    auditDetails: { environmentProviderId: string; remote: boolean },
    occurredAt: string,
  ): Promise<void> {
    validateContext(context);
    if (!auditDetails.environmentProviderId || auditDetails.environmentProviderId.trim() !== auditDetails.environmentProviderId
      || auditDetails.environmentProviderId.length > 200
      || typeof auditDetails.remote !== 'boolean' || !Number.isFinite(Date.parse(occurredAt))) {
      throw new TypeError('Brain provider reset audit data is invalid.');
    }
    return sqliteTransaction(this.db, async () => {
      this.db.prepare('DELETE FROM tenant_brain_remote_selection WHERE tenant_id=?').run(context.tenantId);
      this.db.prepare('DELETE FROM tenant_brain_provider_settings WHERE tenant_id = ?').run(context.tenantId);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId,
        action: 'brain.provider_configuration.reset', resourceType: 'brain_provider_configuration', resourceId: context.tenantId,
        details: auditDetails, occurredAt,
      });
    });
  }
}

function rowsFromResult<Row extends Record<string, unknown>>(result: unknown): Row[] {
  if (!result || typeof result !== 'object' || !Array.isArray((result as { rows?: unknown }).rows)) {
    throw new TypeError('The PostgreSQL client returned an invalid query result.');
  }
  return (result as { rows: Row[] }).rows;
}

/** PostgreSQL adapter. Every query uses tenant context on one checked-out transaction client. */
export class PostgresBrainProviderSettingsRepository implements BrainProviderSettingsRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  async quotas(input:QuotaRequest){
    return withPostgresTenantTransaction(this.pool,input.tenantId,async client=>{
      const rows=await quotas(input,async(sql,args)=>{
        let n=0;
        const paramSql=sql.replaceAll('?',()=>'$'+(++n)).replace(/\b(user_accounts|brain_remote_quotas)\b/g,'public.$1');
        return rowsFromResult(await client.query(paramSql,args));
      },true);
      if(rows.length && input.kind==='limit') await new PostgresAuditEventWriter(client,input.tenantId).append(quotaEvent(input));
      return rows;
    });
  }

  async selection(tenantId:string){
    validateTenantId(tenantId);
    return withPostgresTenantTransaction(this.pool,tenantId,async client=>readSelection(rowsFromResult(await client.query(
      `SELECT l.provider_kind,l.base_url,l.model,r.destination FROM public.tenants t
       LEFT JOIN public.tenant_brain_provider_settings l ON l.tenant_id=t.id
       LEFT JOIN public.tenant_brain_remote_selection r ON r.tenant_id=t.id WHERE t.id=$1`,[tenantId]))[0]));
  }

  async saveRemote(context:BrainProviderSettingsContext,settings:RemoteSelection,updatedAt:string){
    const event=remoteEvent(context,settings,updatedAt);
    await withPostgresTenantTransaction(this.pool,context.tenantId,async client=>{
      await client.query(`INSERT INTO public.tenant_brain_remote_selection(tenant_id,destination,updated_by,updated_at)
        VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id) DO UPDATE SET destination=excluded.destination,
        updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
        [context.tenantId,settings.destination,context.actorId,updatedAt]);
      await new PostgresAuditEventWriter(client,context.tenantId).append(event);
    });
  }

  async get(tenantId: string): Promise<BrainProviderLocalSettings | undefined> {
    validateTenantId(tenantId);
    return withPostgresTenantTransaction(this.pool, tenantId, async (client) => {
      const rows = rowsFromResult(await client.query(`SELECT provider_kind, base_url, model
        FROM public.tenant_brain_provider_settings WHERE tenant_id = $1`, [tenantId]));
      const row = rows[0];
      if (!row) return undefined;
      const settings = {
        providerKind: String(row.provider_kind) as BrainProviderKind,
        baseUrl: String(row.base_url),
        model: String(row.model),
      };
      validateSettings(settings);
      return settings;
    });
  }

  async saveLocal(context: BrainProviderSettingsContext, settings: BrainProviderLocalSettings, updatedAt: string): Promise<void> {
    validateContext(context);
    validateSettings(settings);
    if (!Number.isFinite(Date.parse(updatedAt))) throw new TypeError('Brain provider settings timestamp is invalid.');
    await withPostgresTenantTransaction(this.pool, context.tenantId, async (client) => {
      await client.query('DELETE FROM public.tenant_brain_remote_selection WHERE tenant_id=$1',[context.tenantId]);
      await client.query(`INSERT INTO public.tenant_brain_provider_settings
        (tenant_id, provider_kind, base_url, model, updated_by, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6::timestamptz)
        ON CONFLICT (tenant_id) DO UPDATE SET provider_kind = EXCLUDED.provider_kind,
          base_url = EXCLUDED.base_url, model = EXCLUDED.model, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
      [context.tenantId, settings.providerKind, settings.baseUrl, settings.model, context.actorId, updatedAt]);
      await new PostgresAuditEventWriter(client, context.tenantId).append({
        actorId: context.actorId, action: 'brain.provider_configuration.updated',
        resourceType: 'brain_provider_configuration', resourceId: context.tenantId,
        details: { providerKind: settings.providerKind, model: settings.model }, occurredAt: updatedAt,
      });
    });
  }

  async reset(
    context: BrainProviderSettingsContext,
    auditDetails: { environmentProviderId: string; remote: boolean },
    occurredAt: string,
  ): Promise<void> {
    validateContext(context);
    if (!auditDetails.environmentProviderId || auditDetails.environmentProviderId.trim() !== auditDetails.environmentProviderId
      || auditDetails.environmentProviderId.length > 200
      || typeof auditDetails.remote !== 'boolean' || !Number.isFinite(Date.parse(occurredAt))) {
      throw new TypeError('Brain provider reset audit data is invalid.');
    }
    await withPostgresTenantTransaction(this.pool, context.tenantId, async (client: PostgresQueryClient) => {
      await client.query('DELETE FROM public.tenant_brain_remote_selection WHERE tenant_id=$1',[context.tenantId]);
      await client.query('DELETE FROM public.tenant_brain_provider_settings WHERE tenant_id = $1', [context.tenantId]);
      await new PostgresAuditEventWriter(client, context.tenantId).append({
        actorId: context.actorId, action: 'brain.provider_configuration.reset',
        resourceType: 'brain_provider_configuration', resourceId: context.tenantId,
        details: auditDetails, occurredAt,
      });
    });
  }
}
