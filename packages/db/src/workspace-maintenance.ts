import type {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {reviewedResetTables,resetTableNames} from './reset-preview.ts';
import {sqliteTransaction} from './sqlite-transaction.ts';
import {withPostgresTenantTransaction,type PostgresConnectionPool,type PostgresQueryClient} from './postgres-tenant-transaction.ts';

const maintenance='WORKSPACE_MAINTENANCE';
const unsafeQueries=[
  "SELECT 1 FROM background_jobs WHERE tenant_id=? AND status='processing'",
  "SELECT 1 FROM event_outbox WHERE tenant_id=? AND status='processing'",
  "SELECT 1 FROM workflow_runs WHERE tenant_id=? AND status='running'",
  "SELECT 1 FROM connector_runs WHERE tenant_id=? AND (status IN ('processing','partial','outcome_unknown','dead_lettered') OR (status='pending' AND attempts>0))",
  "SELECT 1 FROM brain_external_history WHERE tenant_id=? AND outcome='started'",
];
const unsafeJobs=unsafeQueries.join(' UNION ALL ')+' LIMIT 1';

function sqliteGuards() {
  const guards=new Map<string,string>();
  for (const table of ['tenants','workspace_reset_log',...resetTableNames('sqlite')]) {
    const column=table==='tenants'?'id':'tenant_id';
    for (const action of ['INSERT','UPDATE','DELETE']) {
      const trigger='workspace_guard_'+table+'_'+action.toLowerCase();
      const ids=action==='UPDATE'?['OLD','NEW']:action==='INSERT'?['NEW']:['OLD'];
      const when=ids.map(ref=>ref+'.'+column).join(',');
      // Operator-only lease fields are changed by the maintenance connection.
      const op=table==='tenants' && action==='UPDATE'
        ? 'UPDATE OF id,name,locale,timezone,base_currency,created_at,reset_generation' : action;
      guards.set(trigger,`CREATE TRIGGER ${trigger} BEFORE ${op} ON ${table}
        WHEN EXISTS (SELECT 1 FROM tenants WHERE id IN (${when}) AND reset_lock_until>unixepoch())
        BEGIN SELECT RAISE(ABORT,'WORKSPACE_MAINTENANCE'); END`);
    }
  }
  return guards;
}

export function installSqliteMaintenanceGuards(db:DatabaseSync) {
  const fields=new Set(db.prepare("PRAGMA main.table_info('tenants')").all().map(row=>row.name));
  const existing=new Set(db.prepare("SELECT name FROM main.sqlite_schema WHERE type='trigger'").all().map(row=>row.name));
  const missing=[...sqliteGuards()].filter(([name])=>!existing.has(name));
  if(!missing.length && fields.has('reset_lock_until') && fields.has('reset_lock_owner')) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if(!fields.has('reset_lock_until')) db.exec('ALTER TABLE tenants ADD COLUMN reset_lock_until INTEGER');
    if(!fields.has('reset_lock_owner')) db.exec('ALTER TABLE tenants ADD COLUMN reset_lock_owner TEXT');
    for(const [,sql] of missing) db.exec(sql.replace('CREATE TRIGGER ','CREATE TRIGGER IF NOT EXISTS '));
    db.exec('COMMIT');
  } catch(error) {
    if(db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function checkSqliteGuards(db:DatabaseSync) {
  const tables=db.prepare(`SELECT t.name,
    EXISTS(SELECT 1 FROM pragma_table_info(t.name,'main') WHERE name='tenant_id') AS scoped
    FROM main.sqlite_schema t WHERE t.type='table' AND t.name NOT GLOB 'sqlite_*'`).all();
  const reviewed=reviewedResetTables('sqlite',tables.map(row=>({name:String(row.name),scoped:row.scoped===1})));
  const guards=new Map(db.prepare("SELECT name,sql FROM main.sqlite_schema WHERE type='trigger'").all().map(r=>[r.name,r.sql]));
  if(!reviewed || [...sqliteGuards()].some(([name,sql])=>guards.get(name)!==sql))
    throw Error('WORKSPACE_GUARD_REVIEW_REQUIRED');
}

export function checkSqliteCommit(db:DatabaseSync,tenantId:string) {
  if(!db.isTransaction || db.prepare('PRAGMA foreign_keys').get()?.foreign_keys!==1) throw Error(maintenance);
  checkSqliteGuards(db);
  if(!db.prepare('SELECT 1 FROM main.tenants WHERE id=? AND (reset_lock_until IS NULL OR reset_lock_until<=unixepoch())').get(tenantId))
    throw Error(maintenance);
  if(db.prepare(unsafeJobs).get(...unsafeQueries.map(()=>tenantId))) throw Error('WORKSPACE_UNRESOLVED_ACTIVITY');
}

// Only hold SQLite's database-wide writer lock while changing the lease. A stalled
// process cannot release a replacement lease or report success after its own expires.
export async function withSqliteWorkspaceMaintenance<T>(db:DatabaseSync,tenantId:string,work:()=>Promise<T>):Promise<T> {
  const owner=randomUUID();
  await sqliteTransaction(db,()=>{
    checkSqliteGuards(db);
    const acquired=db.prepare(`UPDATE main.tenants SET reset_lock_owner=?,reset_lock_until=unixepoch()+300
      WHERE id=? AND (reset_lock_until IS NULL OR reset_lock_until<=unixepoch())`).run(owner,tenantId);
    if(acquired.changes!==1) throw Error(maintenance);
    if(db.prepare(unsafeJobs).get(...unsafeQueries.map(()=>tenantId))) throw Error('WORKSPACE_UNRESOLVED_ACTIVITY');
  });
  let released=false;
  try {
    const value=await work();
    await sqliteTransaction(db,()=>{
      checkSqliteGuards(db);
      const result=db.prepare(`UPDATE main.tenants SET reset_lock_owner=NULL,reset_lock_until=NULL
        WHERE id=? AND reset_lock_owner=? AND reset_lock_until>unixepoch()`).run(tenantId,owner);
      if(result.changes!==1) throw Error('WORKSPACE_LEASE_LOST');
    });
    released=true;
    return value;
  } finally {
    if(!released) await sqliteTransaction(db,()=>{
      db.prepare('UPDATE main.tenants SET reset_lock_owner=NULL,reset_lock_until=NULL WHERE id=? AND reset_lock_owner=?').run(tenantId,owner);
    });
  }
}

export async function withPostgresWorkspaceMaintenance<T>(pool:PostgresConnectionPool,tenantId:string,
    work:(client:PostgresQueryClient)=>Promise<T>):Promise<T> {
  // READ COMMITTED gives the checks after the lock a fresh snapshot of earlier writers.
  return withPostgresTenantTransaction(pool,tenantId,async client=>{
    await client.query("SET LOCAL search_path=pg_catalog,public; SET LOCAL idle_in_transaction_session_timeout='5min'");
    const lockSql="SELECT pg_try_advisory_xact_lock(hashtextextended('squirrel:maintenance:' || $1::text,0)) AS held, pg_current_xact_id()::text AS xid";
    const lock=await client.query(lockSql,[tenantId]) as {rows:{held:boolean;xid:string}[]};
    if(!lock.rows[0]?.held) throw Error(maintenance);
    const tables=await client.query(`SELECT c.relname AS name,
      EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped) AS scoped,
      EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid=c.oid AND t.tgname='squirrel_workspace_guard'
        AND t.tgenabled IN ('O','A') AND t.tgtype=31 AND t.tgqual IS NULL AND t.tgattr=''::int2vector
        AND t.tgfoid='public.squirrel_workspace_write_guard()'::regprocedure) AS guarded
      FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','m','f')`) as {rows:{name:string;scoped:boolean;guarded:boolean}[]};
    if(!reviewedResetTables('postgres',tables.rows) || tables.rows.some(t=>t.name!=='squirrel_schema_migrations' && !t.guarded))
      throw Error('WORKSPACE_GUARD_REVIEW_REQUIRED');
    const tenant=await client.query('SELECT id FROM public.tenants WHERE id=$1',[tenantId]) as {rows:unknown[]};
    if(tenant.rows.length!==1) throw Error('WORKSPACE_UNAVAILABLE');
    const jobs=await client.query(unsafeJobs.replaceAll('?', '$1'),[tenantId]) as {rows:unknown[]};
    if(jobs.rows.length) throw Error('WORKSPACE_UNRESOLVED_ACTIVITY');
    const result=await work(client);
    // Fail closed on loss of the transaction or connection while probing a separate database.
    const end=await client.query('SELECT pg_current_xact_id()::text AS xid') as {rows:{xid:string}[]};
    if(end.rows[0]?.xid!==lock.rows[0].xid) throw Error('WORKSPACE_LEASE_LOST');
    return result;
  },'maintenance');
}
