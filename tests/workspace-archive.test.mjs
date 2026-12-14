import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {withSqliteWorkspaceMaintenance} from '../packages/db/src/workspace-maintenance.ts';
import { createDatabase,DEMO_TENANT_ID as id } from '../packages/db/src/index.ts';
import { sealTotp } from '../apps/api/src/totp.ts';
import { SqliteAuditEventRepository } from '../packages/db/src/index.ts';
import { SqliteInventoryMutationRepository } from '../apps/api/src/inventory-mutation-repository.ts';
import { archive,readProbeArchive } from '../scripts/backup-archive.mjs';
import { archiveWorkspace,probeWorkspace,assertSqliteWorkspaceUnchanged,restoreSqliteWorkspace } from '../scripts/workspace-archive.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'squirrel-probe-'));
  const source=join(dir,'fixture.sqlite');
  const db=createDatabase(source);
  const old={...process.env};
  t.after(()=>{
    db.close();
    for(const key of ['SQUIRREL_BACKUP_KEY_FILE','SQUIRREL_TOTP_KEY']){
      if(old[key]===undefined) delete process.env[key]; else process.env[key]=old[key];
    }
    rmSync(dir,{recursive:true,force:true});
  });
  process.env.SQUIRREL_BACKUP_KEY_FILE=join(dir,'probe.key');
  archive('keygen');
  const key=randomBytes(32);
  process.env.SQUIRREL_TOTP_KEY=key.toString('hex');
  const secret=sealTotp(key,randomBytes(20),{tenantId:id,id:'fixture'});
  db.prepare("INSERT INTO user_accounts(id,tenant_id,username,username_key,display_name,password_hash,role,created_at,totp_secret,totp_step) VALUES ('fixture',?,'operator','operator','Protected Name',?,'admin',?,?,9007199254740993)")
    .run(id,randomBytes(32).toString('hex'),new Date().toISOString(),secret);
  db.exec("INSERT INTO tenants(id,name,created_at) VALUES ('second','Foreign Name','test'); INSERT INTO warehouses(id,tenant_id,code,name,timezone) VALUES ('other','second','other','Foreign Site','UTC')");
  return {source,db,file:join(dir,'one.sqbak')};
}

test('operator recovery restores only the pending predecessor, invalidates sessions and holds outbound work',async t=>{
  let target;
  t.after(()=>target?.close());
  const {db,file}=fixture(t);
  const inventory=new SqliteInventoryMutationRepository(db,new SqliteAuditEventRepository(db));
  await inventory.createOrder({tenantId:id,actorId:'fixture',idempotencyKey:'recover-order'},
    {customerName:'Fixture',warehouseId:'warehouse-main',lines:[{sku:'MOSS-001',quantity:'1'}]});
  db.prepare("INSERT INTO auth_sessions(id,tenant_id,user_id,session_token_hash,csrf_token,created_at,expires_at) VALUES ('old',?,'fixture','old-token','old','now','later')").run(id);
  const {digest,counts}=await archiveWorkspace(db,id,file);
  const path=file+'.sqlite';
  target=createDatabase(path,'wizard');
  target.exec(`DELETE FROM pending_first_setup;
    UPDATE tenants SET reset_generation=1;
    INSERT INTO tenants(id,name,created_at) VALUES ('second','Live workspace','today');
    INSERT INTO user_accounts(id,tenant_id,username,username_key,display_name,password_hash,role,created_at)
      VALUES ('other','second','other','other','Other','hash','admin','now');
    INSERT INTO auth_sessions(id,tenant_id,user_id,session_token_hash,csrf_token,created_at,expires_at)
      VALUES ('live','second','other','live-token','csrf','now','later');`);
  const restore=()=>restoreSqliteWorkspace(target,id,file,digest,1);
  await assert.rejects(restore(),/pending reset/);
  target.prepare('INSERT INTO pending_reset_setup VALUES (?,?,?,?)').run(id,1,'a'.repeat(64),100);
  const operation='b'.repeat(64);
  target.prepare("INSERT INTO workspace_reset_log VALUES (?,?,'fixture',?,1,'now','completed')").run(id,operation,digest);
  await assert.rejects(restore(),/pending reset/);
  target.prepare('UPDATE tenants SET reset_operation=? WHERE id=?').run(operation,id);
  target.prepare("INSERT INTO warehouses (id,tenant_id,code,name,timezone) VALUES ('block',?,'block','Busy','UTC')").run(id);
  await assert.rejects(restore(),/contains data/);
  target.exec("DELETE FROM warehouses WHERE id='block'");
  await assert.rejects(restoreSqliteWorkspace(target,id,file,'0'.repeat(64),1),/digest/);
  await assert.rejects(restoreSqliteWorkspace(target,id,file,digest,2),/predecessor/);
  // An unrelated session owns the same globally unique token hash. Fail during
  // the copy after tenant replacement, preserving both the lock and live session.
  target.exec("UPDATE auth_sessions SET session_token_hash='old-token' WHERE id='live'");
  await assert.rejects(restore(),/UNIQUE constraint failed: auth_sessions.session_token_hash/);
  assert.equal(target.prepare('SELECT reset_generation FROM tenants WHERE id=?').get(id).reset_generation,1);
  assert.equal(target.prepare('SELECT 1 FROM user_accounts WHERE tenant_id=?').get(id),undefined);
  assert.equal(target.prepare("SELECT session_token_hash FROM auth_sessions WHERE id='live'").get().session_token_hash,'old-token');
  target.exec("UPDATE auth_sessions SET session_token_hash='live-token' WHERE id='live'");
  assert.equal(target.prepare('SELECT generation FROM pending_reset_setup').get().generation,1);
  const result=spawnSync(process.execPath,['--import','tsx','scripts/workspace-archive.mjs','restore',id,file,path,digest,'1'],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.generation,2);
  assert.ok(report.held.event_outbox>0);
  assert.equal(target.prepare("SELECT count(*) n FROM event_outbox WHERE status='pending'").get().n,0);
  for(const name of ['orders','reservations','audit_log','products','inventory_movements']){
    assert.equal(target.prepare('SELECT count(*) n FROM '+name+' WHERE tenant_id=?').get(id).n,counts[name]);
  }
  assert.equal(target.prepare("SELECT CAST(totp_step AS TEXT) n FROM user_accounts WHERE id='fixture'").get().n,'9007199254740993');
  assert.deepEqual(target.prepare('SELECT session_token_hash FROM auth_sessions').all().map(r=>r.session_token_hash),['live-token']);
  assert.equal(target.prepare("SELECT name FROM tenants WHERE id='second'").get().name,'Live workspace');
  assert.equal(target.prepare('SELECT 1 FROM pending_reset_setup').get(),undefined);
  await assert.rejects(restore(),/pending reset/);
});

test('maintenance isolates writers, rejects overlap, and never releases a replacement lease',async t=>{
  const {db,source,file}=fixture(t);
  const other=new DatabaseSync(source);
  const lock=work=>withSqliteWorkspaceMaintenance(db,id,work);
  const write=()=>other.prepare("UPDATE products SET name='Locked' WHERE tenant_id=?").run(id);
  try {
    const report=await lock(async()=>{
      assert.throws(write,/WORKSPACE_MAINTENANCE/);
      assert.throws(()=>other.prepare('DELETE FROM stock_balances WHERE tenant_id=?').run(id),/WORKSPACE_MAINTENANCE/);
      assert.throws(()=>other.prepare("INSERT INTO warehouses (id,tenant_id,code,name,timezone) VALUES ('new',?,'TEST','Test','UTC')").run(id),/WORKSPACE_MAINTENANCE/);
      assert.throws(()=>other.prepare("UPDATE warehouses SET tenant_id=? WHERE tenant_id='second'").run(id),/WORKSPACE_MAINTENANCE/);
      assert.equal(other.exec("UPDATE warehouses SET name='Available' WHERE tenant_id='second'"),undefined);
      await assert.rejects(withSqliteWorkspaceMaintenance(other,id,async()=>{}),/WORKSPACE_MAINTENANCE/);
      return archiveWorkspace(db,id,file);
    });
    const fresh=await archiveWorkspace(db,id,file+'.sqbak');
    assert.equal(fresh.digest,report.digest);
    await assert.rejects(lock(async()=>{throw Error('interrupted');}),/interrupted/);
    assert.ok(write().changes>0);
    await assert.rejects(lock(async()=>{
      other.prepare("UPDATE tenants SET reset_lock_owner='replacement', reset_lock_until=unixepoch()+20 WHERE id=?").run(id);
    }),/WORKSPACE_LEASE_LOST/);
    assert.throws(write,/WORKSPACE_MAINTENANCE/);
    other.prepare('UPDATE tenants SET reset_lock_until=unixepoch()-1 WHERE id=?').run(id);
    await lock(async()=>assert.throws(write,/WORKSPACE_MAINTENANCE/));
    assert.ok(write().changes>0);
    other.exec('DROP TRIGGER workspace_guard_products_update');
    await assert.rejects(lock(async()=>{}),/WORKSPACE_GUARD_REVIEW_REQUIRED/);
  } finally { other.close(); }
});

test('SQLite guarded CLI releases after success and refuses unresolved external work',async t=>{
  const {db,source,file}=fixture(t);
  const run=()=>spawnSync(process.execPath,['--import','tsx','scripts/workspace-archive.mjs','prepare',source,id,file],{encoding:'utf8'});
  db.prepare("INSERT INTO brain_external_history (tenant_id,id,actor_id,provider,model,started_at,expires_at,outcome,sealed) VALUES (?,'external','fixture','fixture','demo','now','later','started','test')").run(id);
  assert.notEqual(run().status,0);
  assert.equal(db.prepare('SELECT reset_lock_owner owner FROM tenants WHERE id=?').get(id).owner,null);
  db.exec("UPDATE brain_external_history SET outcome='failed'");
  const result=run();
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).counts.brain_external_history,1);
  assert.equal(db.prepare('SELECT reset_lock_owner owner FROM tenants WHERE id=?').get(id).owner,null);
});

test('read-only CLI restores one tenant in memory including MFA and exact 64-bit integers',async t=>{
  const {source,db,file}=fixture(t);
  const inventory=new SqliteInventoryMutationRepository(db,new SqliteAuditEventRepository(db));
  await inventory.createOrder({tenantId:id,actorId:'fixture',idempotencyKey:'probe-order'},
    {customerName:'Fixture',warehouseId:'warehouse-main',lines:[{sku:'MOSS-001',quantity:'1'}]});
  const result=spawnSync(process.execPath,['--import','tsx','scripts/workspace-archive.mjs',source,id,file],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const {digest,counts}=JSON.parse(result.stdout);
  assert.equal(counts.tenants,1);
  assert.equal(counts.user_accounts,1);
  assert.throws(()=>assertSqliteWorkspaceUnchanged(db,id,digest),/transaction/);
  db.exec('BEGIN');
  try {
    db.exec("UPDATE tenants SET name='Updated' WHERE id='second'");
    assertSqliteWorkspaceUnchanged(db,id,digest);
    db.prepare("UPDATE tenants SET name='Changed in place' WHERE id=?").run(id);
    assert.throws(()=>assertSqliteWorkspaceUnchanged(db,id,digest),/changed since backup/);
  } finally { db.exec('ROLLBACK'); }
  assert.ok(counts.reservations>0 && counts.audit_log>0);
  const replay=spawnSync(process.execPath,['--import','tsx','scripts/workspace-archive.mjs','verify',id,file,digest],{encoding:'utf8'});
  assert.equal(replay.status,0,replay.stderr);
  assert.deepEqual(JSON.parse(replay.stdout),JSON.parse(result.stdout));
  assert.ok(counts.stock_balances>0);
  assert.equal(counts.warehouses,db.prepare('SELECT count(*) n FROM warehouses WHERE tenant_id=?').get(id).n);
  assert.equal(db.prepare('SELECT count(*) n FROM tenants').get().n,2);
  assert.ok(!readFileSync(file).includes('Protected Name'));
  const data=readProbeArchive(file,64*1024**2).toString();
  assert.match(data,/Protected Name/);
  assert.match(data,/9007199254740993/);
  assert.doesNotMatch(data,/Foreign Name|Foreign Site/);
  assert.throws(()=>probeWorkspace(file,'second',digest),/schema mismatch/);
  assert.throws(()=>probeWorkspace(file,id,'bad'),/digest mismatch/);
  assert.throws(()=>readProbeArchive(file,1),/too large/);
  process.env.SQUIRREL_TOTP_KEY=randomBytes(32).toString('hex');
  assert.throws(()=>probeWorkspace(file,id,digest),/Authenticator key/);
  const damaged=readFileSync(file);
  damaged[25]^=1;
  writeFileSync(file,damaged);
  assert.throws(()=>probeWorkspace(file,id,digest),/authentication failed/);
});

test('missing keys, inconsistent inventory and unknown tables fail without modifying source data',async t=>{
  const {db,file}=fixture(t);
  const key=process.env.SQUIRREL_BACKUP_KEY_FILE;
  delete process.env.SQUIRREL_BACKUP_KEY_FILE;
  await assert.rejects(archiveWorkspace(db,id,file),/backup key/);
  process.env.SQUIRREL_BACKUP_KEY_FILE=key;
  const mfa=process.env.SQUIRREL_TOTP_KEY;
  process.env.SQUIRREL_TOTP_KEY=readFileSync(key,'utf8');
  await assert.rejects(archiveWorkspace(db,id,file),/separate authenticator/);
  process.env.SQUIRREL_TOTP_KEY=mfa;
  db.exec('UPDATE stock_balances SET on_hand_milli=on_hand_milli+1');
  const changes=()=>db.prepare('SELECT total_changes() n').get().n;
  const before=changes();
  await assert.rejects(archiveWorkspace(db,id,file),/Inventory mismatch/);
  await assert.rejects(archiveWorkspace(db,id,file),/already exists/);
  db.exec('CREATE TABLE unexpected(tenant_id TEXT)');
  await assert.rejects(archiveWorkspace(db,id,file+'.sqbak'),/schema review/);
  assert.equal(changes(),before);
});
