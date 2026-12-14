import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../packages/db/src/index.ts';
import { reviewedResetTables } from '../packages/db/src/reset-preview.ts';
import { sqliteTransaction } from '../packages/db/src/sqlite-transaction.ts';
import { withSqliteWorkspaceMaintenance } from '../packages/db/src/workspace-maintenance.ts';
import { openTotp, totpKey } from '../apps/api/src/totp.ts';
import { inventoryChecks } from './inventory-checks.mjs';
import { sealStream, readProbeArchive } from './backup-archive.mjs';

const limit = 64 * 1024 ** 2;
const format = 'squirrel-workspace-sqlite-v1';
const project = realpathSync(fileURLToPath(new URL('../',import.meta.url)));
export function outside(file) {
  const path = relative(project,realpathSync(file));
  if (!isAbsolute(path) && !path.startsWith('..'+sep) && path !== '..') throw Error('Use storage outside the project.');
}
function catalog(db) {
  const tables = db.prepare("SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'").all();
  const columns = db.prepare("SELECT name,hidden FROM pragma_table_xinfo(?, 'main') ORDER BY cid");
  const fields = new Map(tables.map(({name})=>[name,columns.all(name)]));
  const names = reviewedResetTables('sqlite',tables.map(({name})=>({
    name, scoped:fields.get(name).some(c=>c.name==='tenant_id')
  })));
  if (!names) throw Error('Workspace schema review required.');
  return ['tenants', ...names].map(name=>{
    if (fields.get(name).some(c=>c.hidden)) throw Error('Unexpected generated column.');
    return {name, columns:fields.get(name).map(c=>c.name).sort()};
  });
}
function schema() {
  // All executable DDL originates in the current application, never in the archive.
  const template = createDatabase(':memory:');
  try {
    const ddl = template.prepare("SELECT type,sql FROM main.sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END,name").all();
    return {ddl, tables:catalog(template), version:createHash('sha256').update(JSON.stringify(ddl)).digest('hex')};
  } finally { template.close(); }
}
const quote = name=>'"'+name.replaceAll('"','""')+'"';
function encode(value) {
  if (typeof value==='bigint') return {integer:String(value)};
  if (value instanceof Uint8Array) return {blob:Buffer.from(value).toString('base64')};
  if (typeof value==='number' && !Number.isFinite(value)) throw Error('Unsupported numeric value.');
  return value;
}
function decode(value) {
  if (value===null || typeof value!=='object') return value;
  if (typeof value.integer==='string') return BigInt(value.integer);
  if (typeof value.blob==='string') return Buffer.from(value.blob,'base64');
  throw Error('Invalid archive value.');
}
function* records(db, tenantId, spec) {
  if (JSON.stringify(catalog(db))!==JSON.stringify(spec.tables)) throw Error('Workspace columns differ.');
  if (!db.prepare('SELECT 1 FROM main.tenants WHERE id=?').get(tenantId)) throw Error('Unknown workspace.');
  yield [format,spec.version,tenantId];
  for (const {name,columns} of spec.tables) {
    // A transient maintenance lease must never survive restoration or affect the logical digest.
    const list = columns.map(c=>name==='tenants' && ['reset_lock_until','reset_lock_owner'].includes(c)
      ? 'NULL AS '+quote(c) : quote(c)).join(',');
    const scope = name==='tenants'?'id':'tenant_id';
    const stmt = db.prepare('SELECT '+list+' FROM main.'+name+' WHERE '+scope+'=? ORDER BY '+columns.map(quote).join(','));
    stmt.setReadBigInts(true);
    stmt.setReturnArrays(true);
    yield [name,columns];
    for (const values of stmt.iterate(tenantId)) yield [name,...values.map(encode)];
  }
}
function* payload(db,tenantId,spec,hash) {
  let size=0;
  for (const row of records(db,tenantId,spec)) {
    const bytes=Buffer.from(JSON.stringify(row)+'\n');
    size+=bytes.length;
    if (size>limit) throw Error('Workspace too large for in-memory probe.');
    hash.update(bytes);
    yield bytes;
  }
}
export function probeWorkspace(file,tenantId,expectedDigest) {
  return inspectWorkspace(file,tenantId,expectedDigest,(_db,_spec,report)=>report);
}
function inspectWorkspace(file,tenantId,expectedDigest,accept) {
  const spec=schema();
  const bytes=readProbeArchive(file,limit);
  const db=new DatabaseSync(':memory:');
  try {
    const digest=createHash('sha256').update(bytes).digest('hex');
    if (digest!==expectedDigest) throw Error('Snapshot digest mismatch.');
    const lines=bytes.toString('utf8').split('\n');
    if (lines.pop()!=='' || lines[0]!==JSON.stringify([format,spec.version,tenantId])) throw Error('Workspace or schema mismatch.');
    db.exec('PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; BEGIN; PRAGMA defer_foreign_keys=ON;');
    for (const item of spec.ddl) if (item.type!=='trigger') db.exec(item.sql);
    const counts={};
    let pos=1;
    for (const {name,columns} of spec.tables) {
      if (lines[pos++]!==JSON.stringify([name,columns])) throw Error('Archive table mismatch.');
      const insert=db.prepare('INSERT INTO '+name+' ('+columns.map(quote).join(',')+') VALUES ('+columns.map(()=>'?').join(',')+')');
      const scope=columns.indexOf(name==='tenants'?'id':'tenant_id');
      counts[name]=0;
      while (pos<lines.length) {
        const [table,...row]=JSON.parse(lines[pos]);
        if (table!==name) break;
        if (row.length!==columns.length || row[scope]!==tenantId) throw Error('Invalid workspace row.');
        insert.run(...row.map(decode));
        counts[name]++;
        pos++;
      }
    }
    if (pos!==lines.length || counts.tenants!==1) throw Error('Invalid archive length.');
    for (const item of spec.ddl) if (item.type==='trigger') db.exec(item.sql);
    db.exec('COMMIT');
    if (db.prepare('PRAGMA foreign_key_check').get() || db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')
      throw Error('Restored database failed integrity checks.');
    const hash=createHash('sha256');
    for (const _ of payload(db,tenantId,spec,hash)) { /* compare every restored field */ }
    if (hash.digest('hex')!==digest) throw Error('Restored data differs.');
    if (inventoryChecks(db).some(c=>c.mismatches.length)) throw Error('Inventory mismatch.');
    const key=totpKey(process.env.SQUIRREL_TOTP_KEY);
    try {
      for (const {id,totp_secret} of db.prepare('SELECT id,totp_secret FROM user_accounts WHERE totp_secret IS NOT NULL').iterate())
        openTotp(key,totp_secret,{id,tenantId}).fill(0);
    } finally { key?.fill(0); }
    return accept(db,spec,{tenantId,digest,counts});
  } finally { bytes.fill(0); db.close(); }
}

// A dedicated operator connection is required. The in-memory database stays open
// until the entire copy is checked, so a file swap cannot change the approved rows.
export async function restoreSqliteWorkspace(target,tenantId,file,digest,generation) {
  outside(file);
  if(!Number.isSafeInteger(generation) || generation<1 || generation>=2147483647 ||
    !/^[a-f0-9]{64}$/.test(digest) || target.isTransaction) throw Error('Invalid recovery scope.');
  target.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL');
  return sqliteTransaction(target,()=>inspectWorkspace(file,tenantId,digest,(source,spec,report)=>{
    if(target.prepare('PRAGMA foreign_keys').get().foreign_keys!==1 ||
      JSON.stringify(catalog(target))!==JSON.stringify(spec.tables)) throw Error('Unexpected recovery schema.');
    const triggers=db=>db.prepare("SELECT name,sql FROM main.sqlite_schema WHERE type='trigger' ORDER BY name").all();
    if(JSON.stringify(triggers(target))!==JSON.stringify(triggers(source)) ||
      target.prepare("SELECT 1 FROM sqlite_temp_schema WHERE type IN ('table','trigger','view')").get())
      throw Error('Unexpected recovery triggers.');
    const archived=source.prepare('SELECT * FROM tenants WHERE id=?').get(tenantId);
    if(archived.reset_generation!==generation-1 || report.counts.pending_reset_setup || report.counts.pending_first_setup ||
      !source.prepare("SELECT 1 FROM user_accounts WHERE active=1 AND role='admin'").get())
      throw Error('Invalid predecessor workspace.');
    const pending=target.prepare(`SELECT 1 FROM tenants t JOIN pending_reset_setup p ON p.tenant_id=t.id
      WHERE t.id=? AND t.reset_generation=? AND p.generation=t.reset_generation
      AND EXISTS (SELECT 1 FROM workspace_reset_log l WHERE l.tenant_id=t.id AND l.operation_id=t.reset_operation
        AND l.generation=p.generation AND l.digest=? AND l.result='completed')
      AND (t.reset_lock_until IS NULL OR t.reset_lock_until<=unixepoch())`).get(tenantId,generation,digest);
    if(!pending) throw Error('Expected pending reset.');
    target.exec('PRAGMA defer_foreign_keys=ON');
    target.prepare('DELETE FROM pending_reset_setup WHERE tenant_id=? AND generation=?').run(tenantId,generation);
    target.prepare(`DELETE FROM dashboard_layout_state WHERE tenant_id=? AND current_version=0
      AND draft_revision_id IS NULL AND published_revision_id IS NULL`).run(tenantId);
    const tables=spec.tables.filter(t=>t.name!=='tenants');
    for(const {name} of tables) {
      if(target.prepare('SELECT 1 FROM main.'+name+' WHERE tenant_id=?').get(tenantId))
        throw Error('Recovery target contains data.');
    }
    // Reconstruct the exact snapshot before applying invalidations. No other
    // connection can see this intermediate generation inside BEGIN IMMEDIATE.
    target.prepare(`UPDATE tenants SET name=?,locale=?,timezone=?,base_currency=?,created_at=?,
      reset_generation=?,reset_operation=?,reset_lock_until=NULL,reset_lock_owner=NULL WHERE id=?`)
      .run(archived.name,archived.locale,archived.timezone,archived.base_currency,archived.created_at,archived.reset_generation,archived.reset_operation,tenantId);
    const remaining=new Set(tables.map(t=>t.name));
    while(remaining.size){
      const before=remaining.size;
      for(const {name,columns} of tables){
        if(!remaining.has(name)) continue;
        if(report.counts[name] && source.prepare('PRAGMA foreign_key_list('+name+')').all()
          .some(f=>f.table!==name && remaining.has(f.table) && report.counts[f.table])) continue;
        remaining.delete(name);
        if(!report.counts[name]) continue;
        const fields=columns.map(quote).join(',');
        const rows=source.prepare('SELECT '+fields+' FROM '+name+' WHERE tenant_id=?');
        rows.setReturnArrays(true);
        rows.setReadBigInts(true);
        const insert=target.prepare('INSERT INTO main.'+name+' ('+fields+') VALUES ('+columns.map(()=>'?').join(',')+')');
        for(const row of rows.iterate(tenantId)) insert.run(...row);
      }
      if(before===remaining.size) throw Error('Unreviewed recovery dependency cycle.');
    }
    assertSqliteWorkspaceUnchanged(target,tenantId,digest);
    target.prepare('DELETE FROM auth_sessions WHERE tenant_id=?').run(tenantId);
    target.prepare('UPDATE user_accounts SET recovery_hash=NULL WHERE tenant_id=?').run(tenantId);
    const held={};
    for(const name of ['event_outbox','background_jobs','connector_runs']){
      const extra=name==='connector_runs'?",completed_at=?,last_error_code='RESTORE_REVIEW'":'';
      held[name]=target.prepare("UPDATE "+name+" SET status='dead_lettered',lease_owner=NULL,lease_expires_at=NULL,"+
        "last_error='RESTORE_REVIEW'"+extra+" WHERE tenant_id=? AND status IN ('pending','processing')")
        .run(...(extra?[new Date().toISOString()]:[]),tenantId).changes;
    }
    target.prepare('UPDATE tenants SET reset_generation=?,reset_operation=NULL WHERE id=?').run(generation+1,tenantId);
    if(target.prepare('PRAGMA foreign_key_check').get()) throw Error('Recovery reference mismatch.');
    return {...report,generation:generation+1,held};
  }));
}

// The maintenance connection owns BEGIN IMMEDIATE. Only these immutable
// journals admit a scoped DELETE during the transaction. SQLite rolls DDL back
// with the row changes if the operator process dies before COMMIT.
const journalGuards=[
  'trg_movement_serial_units_no_delete','trg_pick_serial_units_no_delete',
  'trg_cycle_count_serial_units_no_delete','trg_serial_units_no_delete',
  'trg_cycle_count_serial_additions_no_delete','trg_cycle_count_adjustment_movements_no_delete',
  'trg_order_package_allocations_no_delete','trg_order_package_serial_units_no_delete','trg_order_packages_no_delete',
];
export function replaceSqliteWorkspace(db,tenantId,file,digest,operationId,generation){
  if(!db.isTransaction || db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1 ||
    db.prepare("SELECT 1 FROM sqlite_temp_schema WHERE type IN ('trigger','table','view')").get())
    throw Error('Expected private operator transaction.');
  return inspectWorkspace(file,tenantId,digest,(source,spec,report)=>{
    const triggers=conn=>conn.prepare("SELECT name,sql FROM main.sqlite_schema WHERE type='trigger' ORDER BY name").all();
    const canonical=triggers(source);
    if(JSON.stringify(triggers(db))!==JSON.stringify(canonical)) throw Error('Unexpected workspace triggers.');
    const sql=journalGuards.map(name=>canonical.find(row=>row.name===name)?.sql);
    if(sql.some(statement=>!statement)) throw Error('Missing journal guards.');
    if(source.prepare('SELECT reset_generation FROM tenants').get().reset_generation!==generation ||
      generation>=2147483646 || report.counts.pending_reset_setup || report.counts.pending_first_setup)
      throw Error('Invalid generation.');
    assertSqliteWorkspaceUnchanged(db,tenantId,digest);
    const tables=spec.tables.slice(1);
    const remaining=new Set(tables.map(t=>t.name));
    const order=[];
    while(remaining.size){
      const before=remaining.size;
      for(const name of remaining){
        const refs=source.prepare('PRAGMA foreign_key_list('+name+')').all();
        if(refs.some(f=>f.table!==name && remaining.has(f.table))) continue;
        order.unshift(name);
        remaining.delete(name);
      }
      if(before===remaining.size) throw Error('Unreviewed reset dependencies.');
    }
    for(const name of journalGuards) db.exec('DROP TRIGGER main.'+name);
    const changes=()=>db.prepare('SELECT total_changes() n').get().n;
    const start=changes();
    let removed=0;
    for(const name of order){
      const result=db.prepare('DELETE FROM main.'+name+' WHERE tenant_id=?').run(tenantId);
      if(result.changes!==report.counts[name]) throw Error('Unexpected reset count.');
      removed+=result.changes;
    }
    if(changes()-start!==removed) throw Error('Unexpected cascading changes.');
    for(const statement of sql) db.exec(statement);
    if(JSON.stringify(triggers(db))!==JSON.stringify(canonical)) throw Error('Journal guard mismatch.');
    const result=db.prepare(`UPDATE main.tenants SET reset_generation=reset_generation+1,reset_operation=?,
      reset_lock_owner=NULL,reset_lock_until=NULL WHERE id=? AND reset_generation=?`).run(operationId,tenantId,generation);
    if(result.changes!==1 || db.prepare('PRAGMA foreign_key_check').get()) throw Error('Invalid reset.');
    return removed;
  });
}

// Call again inside the final maintenance transaction. Counts alone miss edits in place.
export function assertSqliteWorkspaceUnchanged(db,tenantId,digest) {
  if(!db.isTransaction) throw Error('A workspace transaction is required.');
  const hash=createHash('sha256');
  for(const _ of payload(db,tenantId,schema(),hash)) { /* compare the entire snapshot */ }
  if(hash.digest('hex')!==digest) throw Object.assign(Error('Workspace changed since backup.'),{code:'STALE'});
}

export async function archiveWorkspace(db,tenantId,file) {
  if (!isAbsolute(file)) throw Error('Absolute archive path required.');
  outside(dirname(file));
  const key=process.env.SQUIRREL_BACKUP_KEY_FILE;
  if (!key || !isAbsolute(key)) throw Error('Absolute backup key path required.');
  outside(key);
  const spec=schema();
  const hash=createHash('sha256');
  const distinctFrom=totpKey(process.env.SQUIRREL_TOTP_KEY);
  try {
    await sqliteTransaction(db,()=>sealStream(file,()=>payload(db,tenantId,spec,hash),{distinctFrom}),'read-snapshot');
  } finally { distinctFrom?.fill(0); }
  const report=probeWorkspace(file,tenantId,hash.digest('hex'));
  await sqliteTransaction(db,()=>assertSqliteWorkspaceUnchanged(db,tenantId,report.digest),'read-snapshot');
  return report;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  let db;
  try {
    const prepare=process.argv[2]==='prepare';
    const [source,tenantId,file,...extra]=process.argv.slice(prepare?3:2);
    if (!source || !tenantId || !file || !isAbsolute(file))
      throw Error('Invalid arguments.');
    if (source==='restore') {
      const [database,hash,number]=extra;
      if(extra.length!==3 || !isAbsolute(database) || !statSync(database).isFile() || !/^[1-9][0-9]*$/.test(number))
        throw Error('Expected existing database, digest and pending generation.');
      db=new DatabaseSync(database);
      console.log(JSON.stringify(await restoreSqliteWorkspace(db,tenantId,file,hash,Number(number))));
    } else if (!prepare && source==='verify') {
      if (extra.length!==1 || !/^[a-f0-9]{64}$/.test(extra[0])) throw Error('Expected digest.');
      outside(file);
      console.log(JSON.stringify(probeWorkspace(file,tenantId,extra[0])));
    } else {
      if (extra.length || !isAbsolute(source) || !statSync(source).isFile()) throw Error('Invalid source.');
      db=new DatabaseSync(source,{readOnly:!prepare});
      db.exec('PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500');
      if(!prepare) db.exec('PRAGMA query_only=ON');
      const create=()=>archiveWorkspace(db,tenantId,file);
      console.log(JSON.stringify(prepare?await withSqliteWorkspaceMaintenance(db,tenantId,create):await create()));
    }
  } catch {
    console.error('Workspace archive or isolated recovery check failed. Do not proceed with reset.');
    process.exitCode=1;
  } finally { db?.close(); }
}
