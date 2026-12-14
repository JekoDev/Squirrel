import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction,
  type PostgresConnectionPool, type PostgresQueryClient as Client } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import type { DashboardLayoutHistoryEntry, DashboardLayoutRevision } from '@squirrel/layouts';
import type { ModuleDescriptor } from '@squirrel/modules/renderers';
import { checkModuleChange, isDefaultModule, toState, type ModuleLifecycleRepository } from './module-lifecycle-repository.ts';
import { layoutHash, type DashboardLayoutRepository, type DashboardLayoutState,
  type StoredDashboardLayoutRevision } from './dashboard-layout-repository.ts';

type Save = Parameters<DashboardLayoutRepository['saveDraft']>[0];
type Publish = Parameters<DashboardLayoutRepository['publishDraft']>[0];
type Restore = Parameters<DashboardLayoutRepository['restorePublishedAsDraft']>[0];
type ModuleRow = { module_id:string; module_version:string; enabled:boolean; version:number };

async function rows<T>(client:Client, sql:string, values:unknown[]) {
  return (await client.query(sql,values) as {rows:T[]}).rows;
}

export async function initializeDashboard(client:Client, tenantId:string, modules:readonly ModuleDescriptor[], now:string) {
  const inserted = await rows(client,`INSERT INTO public.dashboard_layout_state (tenant_id,updated_at)
    VALUES ($1,$2) ON CONFLICT (tenant_id) DO NOTHING RETURNING tenant_id`,[tenantId,now]);
  if (!inserted.length) return;
  for (const module of modules.filter(isDefaultModule)) {
    await client.query(`INSERT INTO public.tenant_modules
      (tenant_id,module_id,module_version,enabled,version,created_at,updated_at) VALUES ($1,$2,$3,true,1,$4,$4)`,
    [tenantId,module.moduleId,module.version,now]);
  }
}

// Layout and module edits share one lock. Cross-checks made by the route callbacks must use
// that same connection, including when a second writer is waiting with a small pool.
export class PostgresDashboardRepository implements DashboardLayoutRepository, ModuleLifecycleRepository {
  private readonly scope = new AsyncLocalStorage<{tenantId:string;client:Client}>();
  constructor(private readonly pool:PostgresConnectionPool) {}

  initializeTenant(tenantId:string, modules:readonly ModuleDescriptor[]) {
    return withPostgresTenantTransaction(this.pool,tenantId,client =>
      initializeDashboard(client,tenantId,modules,new Date().toISOString()));
  }

  private read<T>(tenantId:string, work:(client:Client)=>Promise<T>) {
    const current = this.scope.getStore();
    if (!current) return withPostgresTenantTransaction(this.pool,tenantId,work);
    if (current.tenantId !== tenantId) throw new DomainError('FORBIDDEN','Dashboard tenant mismatch.',403);
    return work(current.client);
  }

  private change<T>({tenantId,actorId}:{tenantId:string;actorId:string},
    work:(client:Client,state:DashboardLayoutState)=>Promise<T>) {
    return withPostgresTenantTransaction(this.pool,tenantId,async client => {
      const [admin] = await rows(client,`SELECT id FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role='admin' FOR SHARE`,[tenantId,actorId]);
      if (!admin) throw new DomainError('FORBIDDEN','Dashboard changes require an active administrator.',403);
      const state = await this.state(client,tenantId,true);
      return this.scope.run({tenantId,client},()=>work(client,state));
    });
  }

  private async state(client:Client,tenantId:string,lock:boolean) {
    const [state] = await rows<DashboardLayoutState>(client,`SELECT current_version AS "currentVersion",
      published_revision_id AS "publishedRevisionId", draft_revision_id AS "draftRevisionId"
      FROM public.dashboard_layout_state WHERE tenant_id=$1` + (lock ? ' FOR UPDATE' : ''),[tenantId]);
    if (!state) throw new DomainError('LAYOUT_STATE_UNAVAILABLE','Dashboard layout state is unavailable.',500);
    return state;
  }

  getState(tenantId:string) {
    return this.read(tenantId,client=>this.state(client,tenantId,false));
  }

  getRevision(tenantId:string,revisionId:string) {
    return this.read(tenantId,async client=>{
      const [revision] = await rows<Omit<StoredDashboardLayoutRevision,'createdAt'> & {createdAt:Date}>(client,
        `SELECT id AS "revisionId", version, status, layout_json::text AS "layoutJson",
          content_hash AS "contentHash", created_by AS "createdBy", created_at AS "createdAt"
          FROM public.dashboard_layout_revisions WHERE tenant_id=$1 AND id=$2`,[tenantId,revisionId]);
      return revision ? {...revision,createdAt:revision.createdAt.toISOString()} : null;
    });
  }

  listHistory(tenantId:string) {
    return this.read(tenantId,async client=>{
      const history = await rows<Omit<DashboardLayoutHistoryEntry,'createdAt'> & {createdAt:Date}>(client,
        `SELECT id AS "revisionId",version,status,created_at AS "createdAt",created_by AS "createdBy"
          FROM public.dashboard_layout_revisions WHERE tenant_id=$1 ORDER BY version DESC LIMIT 20`,[tenantId]);
      return history.map(row=>({...row,createdAt:row.createdAt.toISOString()}));
    });
  }

  saveDraft(input:Save) { return this.revise(input); }
  publishDraft(input:Publish) { return this.revise(input); }
  restorePublishedAsDraft(input:Restore) { return this.revise(input); }

  private revise(input:Save|Publish|Restore):Promise<DashboardLayoutRevision> {
    const {context,createdAt} = input;
    const {tenantId,actorId} = context;
    return this.change(context,async (client,state)=>{
      if (state.currentVersion !== input.expectedVersion) {
        throw new DomainError('LAYOUT_VERSION_CONFLICT','The dashboard layout changed. Reload it before editing.',409);
      }
      const publish = 'draftRevisionId' in input;
      const version = state.currentVersion + 1;
      const revisionId = randomUUID();
      const status = publish ? 'published' : 'draft';
      const details:Record<string,unknown> = {version};
      let action = 'dashboard.layout.draft.save';
      let layout;
      if ('layout' in input) {
        layout = input.layout;
      } else {
        if (publish && state.draftRevisionId !== input.draftRevisionId) {
          throw new DomainError('LAYOUT_DRAFT_CHANGED','The saved draft changed. Reload it before publishing.',409);
        }
        const stored = await this.getRevision(tenantId,publish ? input.draftRevisionId : input.revisionId);
        if (publish && stored?.status !== 'draft') throw new DomainError('LAYOUT_DRAFT_NOT_FOUND','No current dashboard draft is available.',404);
        if (!stored) throw new DomainError('LAYOUT_REVISION_NOT_FOUND','That dashboard revision is no longer available.',404);
        if (!publish && stored.status !== 'published') {
          throw new DomainError('LAYOUT_REVISION_NOT_PUBLISHED','Only a published layout can be restored.',400);
        }
        layout = input.validateRevision(stored);
        details[publish ? 'draftRevisionId' : 'restoredRevisionId'] = stored.revisionId;
        action = publish ? 'dashboard.layout.publish' : 'dashboard.layout.restore_to_draft';
      }
      await input.assertEnabled(layout);
      await client.query(`INSERT INTO public.dashboard_layout_revisions
        (tenant_id,id,version,status,layout_json,content_hash,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [tenantId,revisionId,version,status,JSON.stringify(layout),layoutHash(layout),actorId,createdAt]);
      const publishedId = publish ? revisionId : state.publishedRevisionId;
      await client.query(`UPDATE public.dashboard_layout_state SET current_version=$2,published_revision_id=$3,
        draft_revision_id=$4,updated_at=$5 WHERE tenant_id=$1`,[tenantId,version,publishedId,publish ? null : revisionId,createdAt]);
      await client.query(`DELETE FROM public.dashboard_layout_revisions WHERE tenant_id=$1
        AND version <= $2 AND id IS DISTINCT FROM $3`,[tenantId,version-50,publishedId]);
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId,action,resourceType:'dashboard_layout',resourceId:revisionId,details,occurredAt:createdAt,
      });
      return {revisionId,version,status,layout,createdAt,createdBy:actorId};
    });
  }

  private async moduleRows(client:Client,tenantId:string) {
    const list = await rows<ModuleRow>(client,`SELECT module_id,module_version,enabled,version
      FROM public.tenant_modules WHERE tenant_id=$1`,[tenantId]);
    return new Map(list.map(row=>[row.module_id,row]));
  }

  list(tenantId:string,modules:readonly ModuleDescriptor[]) {
    return this.read(tenantId,async client=>{
      const map = await this.moduleRows(client,tenantId);
      return modules.map(module=>toState(module,map.get(module.moduleId))).sort((a,b)=>a.moduleId.localeCompare(b.moduleId));
    });
  }

  async setEnabled(...args:Parameters<ModuleLifecycleRepository['setEnabled']>) {
    const [context,modules,moduleId,enabled,expectedVersion,isModuleInUse] = args;
    const {tenantId,actorId} = context;
    const module = modules.find(item=>item.moduleId===moduleId);
    if (!module) throw new DomainError('MODULE_NOT_INSTALLED','That module is not present in the local package directory.',404);
    return this.change(context,async client=>{
      const map = await this.moduleRows(client,tenantId);
      const unchanged = await checkModuleChange(module,modules,map,enabled,expectedVersion,isModuleInUse);
      if (unchanged) return unchanged;
      const current = map.get(moduleId);
      const now = new Date().toISOString();
      const [row] = await rows<ModuleRow>(client,`INSERT INTO public.tenant_modules AS m
        (tenant_id,module_id,module_version,enabled,version,updated_by,created_at,updated_at)
        VALUES ($1,$2,$3,$4,1,$5,$6,$6) ON CONFLICT (tenant_id,module_id) DO UPDATE SET
          module_version=EXCLUDED.module_version,enabled=EXCLUDED.enabled,version=m.version+1,
          updated_by=EXCLUDED.updated_by,updated_at=EXCLUDED.updated_at RETURNING module_id,module_version,enabled,version`,
      [tenantId,moduleId,module.version,enabled,actorId,now]);
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId,action:enabled ? 'module.enable' : 'module.disable',resourceType:'module',resourceId:moduleId,
        details:{enabled,installedVersion:module.version,previousRecordedVersion:current?.module_version ?? null,
          previousEnabled:current?.enabled ?? false},occurredAt:now,
      });
      return toState(module,row);
    });
  }
}
