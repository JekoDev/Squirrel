import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPostgresMigrations, normalizeMigrations } from '../packages/db/src/postgres-migrations.ts';
import { withPostgresTenantTransaction } from '../packages/db/src/postgres-tenant-transaction.ts';
import { withPostgresWorkspaceMaintenance } from '../packages/db/src/workspace-maintenance.ts';
import { reviewedResetTables } from '../packages/db/src/reset-preview.ts';
import { postgresSnapshot } from '../apps/api/src/inventory-projection-repair.ts';
import { openTotp, totpKey } from '../apps/api/src/totp.ts';
import { outside } from './workspace-archive.mjs';
import { readProbeArchive, sealStream } from './backup-archive.mjs';

const limit=64*1024**2;
const format='squirrel-workspace-postgres-v1';
const ledger='squirrel_schema_migrations';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const setup="SET LOCAL TIME ZONE 'UTC'; SET LOCAL DateStyle='ISO, YMD'; SET LOCAL search_path=pg_catalog,public; SET LOCAL bytea_output='hex'";
async function spec() {
  const migrations=normalizeMigrations(await loadPostgresMigrations());
  const history=migrations.map(({id,checksum})=>({migration_id:id,checksum}));
  return {migrations,history,version:sha(JSON.stringify(history))};
}
async function checkRole(client) {
  const {rows:[role]}=await client.query("SELECT rolsuper,rolbypassrls,current_database() AS db FROM pg_roles WHERE rolname=current_user");
  if (!role || role.rolsuper || role.rolbypassrls) throw Error('A restricted role with row security is required.');
  return role.db;
}
async function catalog(client,probe=false) {
  const {rows}=await client.query(`SELECT c.relname AS name,c.relkind,c.relrowsecurity,c.relforcerowsecurity,
    array_agg(a.attname ORDER BY a.attnum) FILTER (WHERE a.attgenerated='')::text[] AS writable,
    json_agg(json_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attgenerated) ORDER BY a.attnum) AS fields
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    WHERE n.nspname='public' AND c.relkind IN ('r','p','m','f')
    GROUP BY c.oid`);
  const tables=rows.map(({name,fields})=>({name,scoped:fields.some(([col])=>col==='tenant_id')}));
  // Probe DDL runs in a rollback-only transaction without the migration runner's ledger.
  if(probe) tables.push({name:ledger,scoped:false});
  const names=reviewedResetTables('postgres',tables);
  if (!names || rows.some(r=>r.relkind!=='r'||(r.name!==ledger && (!r.relrowsecurity||!r.relforcerowsecurity))))
    throw Error('Workspace schema or row security review required.');
  return ['tenants',...names].map(name=>rows.find(r=>r.name===name));
}
function header(version,tenantId,tables) {
  return JSON.stringify([format,version,tenantId,tables.map(({name,fields})=>[name,fields])]);
}
// PostgreSQL encodes the values. Never round-trip timestamps, bigint or JSON numbers through JS.
async function* records(client,tenantId,version,tables) {
  yield header(version,tenantId,tables);
  for (const {name} of tables) {
    yield name;
    const column=name==='tenants'?'id':'tenant_id';
    await client.query('DECLARE workspace_rows NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS body FROM public.'+
      name+' t WHERE '+column+'=$1 ORDER BY row_to_json(t)::text COLLATE "C"',[tenantId]);
    let count=0;
    for (;;) {
      const result=await client.query('FETCH FORWARD 128 FROM workspace_rows');
      for (const {body} of result.rows) yield body;
      count+=result.rowCount;
      if (result.rowCount<128) break;
    }
    await client.query('CLOSE workspace_rows');
    if(name==='tenants' && count!==1) throw Error('Unknown workspace.');
  }
}
async function* payload(client,tenantId,version,tables,digest) {
  let size=0;
  for await (const body of records(client,tenantId,version,tables)) {
    const bytes=Buffer.from(body+'\n');
    size+=bytes.length;
    if(size>limit) throw Error('Workspace too large for in-memory probe.');
    digest.update(bytes);
    yield bytes;
  }
}
async function insertionOrder(client,tables) {
  const {rows}=await client.query(`SELECT child.relname AS child,parent.relname AS parent
    FROM pg_constraint k JOIN pg_class child ON child.oid=k.conrelid JOIN pg_class parent ON parent.oid=k.confrelid
    WHERE child.relnamespace='public'::regnamespace AND k.contype='f' AND NOT k.condeferrable AND child.oid<>parent.oid`);
  const pending=new Map(tables.map(t=>[t.name,t]));
  const order=[];
  while(pending.size) {
    const next=[...pending.keys()].find(name=>!rows.some(r=>r.child===name && pending.has(r.parent)));
    if (!next) throw Error('Unresolved table dependencies.');
    order.push(pending.get(next));
    pending.delete(next);
  }
  return order;
}
async function restore(client,bytes,tenantId,schema,digest,generation=null) {
  const tables=generation===null ? await catalog(client,true) : await sourceTables(client,schema);
  const lines=bytes.toString('utf8').split('\n');
  if (lines.pop()!=='' || lines[0]!==header(schema.version,tenantId,tables)) throw Error('Workspace or schema mismatch.');
  const counts={}, data=new Map();
  let pos=1;
  for(const {name} of tables) {
    if(lines[pos++]!==name) throw Error('Unexpected table.');
    const start=pos;
    while(lines[pos]?.startsWith('{')) {
      const row=JSON.parse(lines[pos++]);
      if(row[name==='tenants'?'id':'tenant_id']!==tenantId) throw Error('Unexpected tenant.');
    }
    counts[name]=pos-start;
    data.set(name,lines.slice(start,pos));
  }
  if(pos!==lines.length || counts.tenants!==1) throw Error('Invalid archive length.');
  if(generation!==null){
    if(JSON.parse(data.get('tenants')[0]).reset_generation!==generation-1 || counts.pending_reset_setup ||
      !data.get('user_accounts').some(line=>{const u=JSON.parse(line);return u.role==='admin' && u.active===true;}))
      throw Error('Invalid predecessor workspace.');
    const pending=await client.query(`DELETE FROM public.pending_reset_setup p USING public.tenants t
      WHERE t.id=$1 AND p.tenant_id=t.id AND p.generation=$2 AND t.reset_generation=p.generation
      AND EXISTS (SELECT 1 FROM public.workspace_reset_log l WHERE l.tenant_id=t.id AND l.operation_id=t.reset_operation
        AND l.generation=p.generation AND l.digest=$3 AND l.result='completed')`,[tenantId,generation,digest]);
    if(pending.rowCount!==1) throw Error('Expected pending reset.');
    await client.query(`DELETE FROM public.dashboard_layout_state WHERE tenant_id=$1 AND current_version=0
      AND published_revision_id IS NULL AND draft_revision_id IS NULL`,[tenantId]);
    for(const {name} of tables) if(name!=='tenants' &&
      (await client.query('SELECT 1 FROM public.'+name+' WHERE tenant_id=$1 LIMIT 1',[tenantId])).rowCount)
      throw Error('Recovery target contains data.');
    await client.query(`UPDATE public.tenants t SET name=a.name,locale=a.locale,timezone=a.timezone,
      base_currency=a.base_currency,created_at=a.created_at,reset_generation=a.reset_generation,reset_operation=a.reset_operation
      FROM json_populate_record(NULL::public.tenants,$1::json) a WHERE t.id=$2 AND a.id=t.id`,[data.get('tenants')[0],tenantId]);
  }
  await client.query('SET CONSTRAINTS ALL DEFERRED');
  for(const {name,writable} of await insertionOrder(client,tables)) {
    if(!counts[name] || (generation!==null && name==='tenants')) continue;
    // Identifiers come only from the locally migrated, isolated database.
    const cols=writable.map(c=>'"'+c.replaceAll('"','""')+'"').join(',');
    const result=await client.query('INSERT INTO public.'+name+' ('+cols+') SELECT '+cols+
      ' FROM json_populate_recordset(NULL::public.'+name+',$1::json)',['['+data.get(name).join(',')+']']);
    if(result.rowCount!==counts[name]) throw Error('Restore count mismatch.');
  }
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  const hash=createHash('sha256');
  for await(const _ of payload(client,tenantId,schema.version,tables,hash)) { /* hash all restored values */ }
  if(hash.digest('hex')!==digest) throw Error('Restored data differs.');
  const snapshot=await postgresSnapshot(client,tenantId);
  if(snapshot.blockers.length || snapshot.aggregateComparison.mismatchCount || snapshot.lotComparison.mismatchCount)
    throw Error('Inventory mismatch.');
  const key=totpKey(process.env.SQUIRREL_TOTP_KEY);
  try {
    const {rows}=await client.query('SELECT id,totp_secret FROM public.user_accounts WHERE tenant_id=$1 AND totp_secret IS NOT NULL',[tenantId]);
    for(const {id,totp_secret} of rows) openTotp(key,totp_secret,{id,tenantId}).fill(0);
  } finally { key?.fill(0); }
  if(generation===null) return {tenantId,digest,counts};
  await client.query('DELETE FROM public.auth_sessions WHERE tenant_id=$1',[tenantId]);
  await client.query('UPDATE public.user_accounts SET recovery_hash=NULL WHERE tenant_id=$1',[tenantId]);
  const held={};
  for(const name of ['event_outbox','background_jobs','connector_runs']){
    const extra=name==='connector_runs'?",completed_at=now(),last_error_code='RESTORE_REVIEW'":'';
    held[name]=(await client.query("UPDATE public."+name+" SET status='dead_lettered',lease_owner=NULL,lease_expires_at=NULL,"+
      "last_error='RESTORE_REVIEW'"+extra+" WHERE tenant_id=$1 AND status IN ('pending','processing')",[tenantId])).rowCount;
  }
  const advanced=await client.query('UPDATE public.tenants SET reset_generation=$2,reset_operation=NULL WHERE id=$1',[tenantId,generation+1]);
  if(advanced.rowCount!==1) throw Error('Recovery generation mismatch.');
  return {tenantId,digest,counts,generation:generation+1,held};
}

export async function restorePostgresWorkspace(target,probe,tenantId,file,digest,generation){
  if(!Number.isSafeInteger(generation) || generation<1 || generation>=2147483647 || !/^[a-f0-9]{64}$/.test(digest))
    throw Error('Invalid recovery scope.');
  await probePostgresWorkspace(probe,tenantId,file,digest);
  const schema=await spec();
  outside(file);
  const bytes=readProbeArchive(file,limit);
  try{
    if(sha(bytes)!==digest) throw Error('Snapshot digest mismatch.');
    return await withPostgresWorkspaceMaintenance(target,tenantId,
      client=>restore(client,bytes,tenantId,schema,digest,generation));
  }finally{bytes.fill(0);}
}
export async function probePostgresWorkspace(pool,tenantId,file,digest) {
  outside(file);
  const schema=await spec();
  const client=await pool.connect();
  let bytes;
  try {
    await client.query('BEGIN');
    await client.query(setup);
    const db=await checkRole(client);
    if(!/^squirrel_probe_[a-z0-9_]{1,40}$/.test(db)) throw Error('Isolated probe database required.');
    const objects=await client.query(`SELECT 1 FROM pg_namespace n WHERE n.nspname='public' AND (
      EXISTS(SELECT FROM pg_class WHERE relnamespace=n.oid) OR EXISTS(SELECT FROM pg_proc WHERE pronamespace=n.oid)
      OR EXISTS(SELECT FROM pg_type WHERE typnamespace=n.oid))`);
    if(objects.rowCount) throw Error('Probe database must be empty.');
    bytes=readProbeArchive(file,limit);
    if(sha(bytes)!==digest) throw Error('Snapshot digest mismatch.');
    await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
    for (const migration of schema.migrations) await client.query(migration.sql);
    return await restore(client,bytes,tenantId,schema,digest);
  } finally {
    bytes?.fill(0);
    try { await client.query('ROLLBACK'); } finally { client.release(true); }
  }
}
async function sourceTables(client,schema) {
  await client.query(setup);
  await checkRole(client);
  const tables=await catalog(client);
  const history=await client.query('SELECT migration_id,checksum FROM public.squirrel_schema_migrations ORDER BY migration_id COLLATE "C"');
  if(JSON.stringify(history.rows)!==JSON.stringify(schema.history)) throw Error('Migration history mismatch.');
  return tables;
}

// The maintenance caller owns the transaction and its tenant lock.
export async function assertPostgresWorkspaceUnchanged(client,tenantId,digest) {
  const schema=await spec();
  const tables=await sourceTables(client,schema);
  const hash=createHash('sha256');
  for await(const _ of payload(client,tenantId,schema.version,tables,hash)) { /* re-read all rows */ }
  if(hash.digest('hex')!==digest) throw Object.assign(Error('Workspace changed since backup.'),{code:'STALE'});
  return tables;
}

// Only called inside withPostgresWorkspaceMaintenance. No table-wide DDL,
// privilege elevation or suspension of triggers, foreign keys or RLS.
export async function replacePostgresWorkspace(client,probe,file,tenantId,actorId,operationId,digest,generation){
  if(generation>=2147483646) throw Error('Invalid generation.');
  const report=await probePostgresWorkspace(probe,tenantId,file,digest);
  if(report.counts.pending_reset_setup) throw Error('Setup already pending.');
  const tables=await assertPostgresWorkspaceUnchanged(client,tenantId,digest);
  const order=(await insertionOrder(client,tables)).reverse();
  await client.query('SET CONSTRAINTS ALL DEFERRED');
  await client.query(`INSERT INTO public.workspace_reset_log
    (tenant_id,operation_id,actor_id,digest,generation,result) VALUES ($1,$2,$3,$4,$5,'completed')`,
    [tenantId,operationId,actorId,digest,generation+1]);
  await client.query("SELECT set_config('app.reset_operation',$1,true)",[operationId]);
  let removed=0;
  for(const {name} of order){
    if(name==='tenants') continue;
    const result=await client.query('DELETE FROM public.'+name+' WHERE tenant_id=$1',[tenantId]);
    if(result.rowCount!==report.counts[name]) throw Error('Unexpected reset count.');
    removed+=result.rowCount;
  }
  const advanced=await client.query(`UPDATE public.tenants SET reset_generation=reset_generation+1,reset_operation=$2
    WHERE id=$1 AND reset_generation=$3`,[tenantId,operationId,generation]);
  if(advanced.rowCount!==1) throw Error('Reset generation mismatch.');
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  return removed;
}

export async function archivePostgresWorkspace(source,probe,tenantId,file,prepare=false,validate=null) {
  const key=process.env.SQUIRREL_BACKUP_KEY_FILE;
  if (!key || !isAbsolute(key) || !isAbsolute(file)) throw Error('Absolute key and archive paths required.');
  outside(key);
  outside(dirname(file));
  const schema=await spec();
  const hash=createHash('sha256');
  const capture=async client=>{
    const tables=await sourceTables(client,schema);
    const distinctFrom=totpKey(process.env.SQUIRREL_TOTP_KEY);
    try {
      await sealStream(file,()=>payload(client,tenantId,schema.version,tables,hash),{distinctFrom});
    } finally { distinctFrom?.fill(0); }
  };
  if(prepare) return withPostgresWorkspaceMaintenance(source,tenantId,async client=>{
    if(validate) await validate(client);
    await capture(client);
    const report=await probePostgresWorkspace(probe,tenantId,file,hash.digest('hex'));
    await assertPostgresWorkspaceUnchanged(client,tenantId,report.digest);
    if(validate) await validate(client);
    return report;
  });
  await withPostgresTenantTransaction(source,tenantId,capture,'read-snapshot');
  const report=await probePostgresWorkspace(probe,tenantId,file,hash.digest('hex'));
  await withPostgresTenantTransaction(source,tenantId,
    client=>assertPostgresWorkspaceUnchanged(client,tenantId,report.digest),'read-snapshot');
  return report;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {Pool}=createRequire(new URL('../apps/api/package.json',import.meta.url))('pg');
  const connect=connectionString=>{
    if(!connectionString) throw Error('Missing maintenance connection.');
    return new Pool({connectionString,max:1,connectionTimeoutMillis:10000});
  };
  let source,probe;
  try {
    const [mode,tenantId,file,digest,...extra]=process.argv.slice(2);
    if(!tenantId || !file || !isAbsolute(file) || (mode==='restore'?extra.length!==1:extra.length)) throw Error('Invalid arguments.');
    probe=connect(process.env.SQUIRREL_PROBE_DATABASE_URL);
    if(mode==='verify' && /^[a-f0-9]{64}$/.test(digest)) console.log(JSON.stringify(await probePostgresWorkspace(probe,tenantId,file,digest)));
    else if(mode==='restore' && /^[1-9][0-9]*$/.test(extra[0])){
      source=connect(process.env.SQUIRREL_RESET_DATABASE_URL);
      console.log(JSON.stringify(await restorePostgresWorkspace(source,probe,tenantId,file,digest,Number(extra[0]))));
    } else if((mode==='create'||mode==='prepare') && digest===undefined) {
      source=connect(process.env.SQUIRREL_ARCHIVE_DATABASE_URL);
      console.log(JSON.stringify(await archivePostgresWorkspace(source,probe,tenantId,file,mode==='prepare')));
    } else throw Error('Invalid mode.');
  } catch {
    console.error('PostgreSQL workspace archive or recovery check failed. Do not proceed with reset.');
    process.exitCode=1;
  } finally { await source?.end(); await probe?.end(); }
}
