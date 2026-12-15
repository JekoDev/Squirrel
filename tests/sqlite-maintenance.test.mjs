import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { createDatabase, DEMO_TENANT_ID, enqueueBackgroundJob, enqueueConnectorRun, claimConnectorRuns } from '../packages/db/src/index.ts';
import { buildServer } from '../apps/api/src/server.ts';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { backupDatabase, restoreDatabase } from '../scripts/sqlite-maintenance.mjs';

function cleanDirectoryFiles(directory) {
  const resolvedDirectory = resolve(directory);
  for (const name of readdirSync(resolvedDirectory)) {
    const path = resolve(resolvedDirectory, name);
    assert.equal(dirname(path), resolvedDirectory);
    assert.ok(lstatSync(path).isFile(), `unexpected non-file in ${resolvedDirectory}`);
    rmSync(path);
  }
  rmdirSync(resolvedDirectory);
}

test('full SQLite recovery isolates stale counts, credentials and unfinished work across repeated restores',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'squirrel-full-recovery-'));
  t.after(()=>cleanDirectoryFiles(dir));
  const dbPath=join(dir,'live.sqlite'),snapshot=join(dir,'backup.sqlite');
  const tenantId=DEMO_TENANT_ID,credentials={username:'tester',password:randomUUID()};
  const source=buildServer({dbPath,logger:false});
  let oldCookie,actorId;
  try{
    const setup=await source.inject({method:'POST',url:'/api/v1/auth/bootstrap',
      payload:{...credentials,displayName:'Test Admin',sampleData:true}});
    assert.equal(setup.statusCode,201);
    oldCookie=setup.headers['set-cookie'].split(';')[0];
    actorId=setup.json().user.id;
  }finally{await source.close();}
  const db=new DatabaseSync(dbPath);
  const now=new Date().toISOString();
  try{
    db.prepare('UPDATE user_accounts SET recovery_hash=?').run('a'.repeat(64));
    db.prepare('UPDATE auth_sessions SET reset_grant_hash=?').run('b'.repeat(64));
    const request={tenantId,connectorId:'recovery-test',direction:'outbound',objectType:'products',
      mappingVersion:'v1',idempotencyKey:'recover-outbound-01'};
    enqueueConnectorRun(db,{tenantId,actorId,request,connectorId:request.connectorId,
      idempotencyKey:request.idempotencyKey,createdAt:now});
    assert.equal(claimConnectorRuns(db,'old-worker',{now}).length,1);
    enqueueBackgroundJob(db,{tenantId,jobType:'workflow.schedule.tick',createdAt:now,scheduledAt:now,
      payload:{workflowId:'review',workflowVersion:1,eventId:'test'},idempotencyKey:'recover-scheduled-job'});
  }finally{db.close();}
  backupDatabase(dbPath,snapshot);
  const live=new DatabaseSync(dbPath);
  live.exec('UPDATE tenants SET reset_generation=7');
  live.close();
  const restore=recoveryGeneration=>restoreDatabase(snapshot,dbPath,{confirmRestore:true,recoveryGeneration});
  assert.throws(()=>restore(7),/exceed/);
  const first=restore();
  assert.equal(first.generation,8);
  assert.equal(first.held.connector_runs,1);
  assert.equal(first.held.background_jobs,1);
  assert.ok(first.held.event_outbox>0);
  assert.equal(restore().generation,9);
  const app=buildServer({dbPath,logger:false});
  const recovered=new DatabaseSync(dbPath);
  try{
    assert.equal(recovered.prepare('SELECT recovery_hash FROM user_accounts').get().recovery_hash,null);
    assert.equal(recovered.prepare('SELECT reset_grant_hash FROM auth_sessions').get().reset_grant_hash,null);
    const connector=recovered.prepare('SELECT * FROM connector_runs').get();
    assert.equal(connector.last_error_code,'RESTORE_REVIEW');
    assert.equal(connector.lease_owner,null);
    assert.equal(claimConnectorRuns(recovered,'new-worker').length,0);
    assert.equal((await app.inject({url:'/api/v1/auth/me',headers:{cookie:oldCookie}})).statusCode,401);
    const session=await app.inject({method:'POST',url:'/api/v1/auth/login',payload:credentials});
    assert.equal(session.json().user.generation,9);
    const lot=recovered.prepare("SELECT lot_id,version FROM lot_balances WHERE location_id='loc-a02' AND product_id='product-moss'").get();
    const count=g=>app.inject({method:'POST',url:'/api/v1/counts',headers:{
      cookie:session.headers['set-cookie'].split(';')[0],'x-csrf-token':session.json().csrfToken,
      'idempotency-key':'restore-full-count','x-squirrel-generation':g},
      payload:{sku:'MOSS-001',locationId:'loc-a02',lotId:lot.lot_id,locationScanCode:'A-02-01',
        expectedBalanceVersion:lot.version,countedQuantity:'10',reason:'After recovery'}});
    for(const g of ['0','7','8'])assert.equal((await count(g)).json().error.code,'OFFLINE_GENERATION_CHANGED');
    assert.equal((await count('9')).statusCode,201);
    assert.equal(recovered.prepare('SELECT count(*) AS n FROM cycle_count_adjustments').get().n,1);
  }finally{recovered.close();await app.close();}
});

test('full restore refuses pending reset setup in either copy and live snapshot side files',t=>{
  const dir=mkdtempSync(join(tmpdir(),'squirrel-reset-restore-'));
  t.after(()=>cleanDirectoryFiles(dir));
  const destination=join(dir,'live.sqlite'),snapshot=join(dir,'before.sqlite'),pending=join(dir,'pending.sqlite');
  createDatabase(destination).close();
  backupDatabase(destination,snapshot);
  const db=new DatabaseSync(destination);
  try{
    db.prepare(`INSERT INTO pending_reset_setup (tenant_id,generation,code_hash,expires_ms)
      VALUES (?,1,?,?)`).run(DEMO_TENANT_ID,'a'.repeat(64),Date.now()+60000);
  }finally{db.close();}
  backupDatabase(destination,pending);
  const options={confirmRestore:true,recoveryGeneration:12};
  assert.throws(()=>restoreDatabase(snapshot,destination,options),/Pending workspace reset/);
  assert.throws(()=>restoreDatabase(pending,snapshot,options),/Pending workspace reset/);
  const live=new DatabaseSync(destination);
  try{
    assert.equal(live.prepare('SELECT count(*) AS n FROM pending_reset_setup').get().n,1);
    live.exec('PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; UPDATE tenants SET name=name');
    assert.throws(()=>restoreDatabase(destination,snapshot,options),/side files/);
  }finally{live.close();}
  assert.ok(!readdirSync(dir).some(f=>f.includes('.restore-')||f.includes('.replaced-')));
});

test('SQLite maintenance verifies backups and preserves a pre-restore safety copy', () => {
  const directory = mkdtempSync(join(process.cwd(), '.sqlite-maintenance-test-'));
  const databasePath = join(directory, 'demo.sqlite');
  const backupPath = join(directory, "customer's-backup.sqlite");
  try {
    createDatabase(databasePath).close();
    const original = new DatabaseSync(databasePath);
    const originalTenantName = original.prepare('SELECT name FROM tenants WHERE id = ?').get(DEMO_TENANT_ID).name;
    original.close();

    assert.equal(backupDatabase(databasePath, backupPath), backupPath);
    assert.throws(() => backupDatabase(databasePath, backupPath), /Backup already exists/);
    assert.throws(() => restoreDatabase(backupPath, databasePath), /explicit confirmation/);

    const changed = new DatabaseSync(databasePath);
    changed.prepare('UPDATE tenants SET name = ? WHERE id = ?').run('Changed after backup', DEMO_TENANT_ID);
    changed.close();

    const restored = restoreDatabase(backupPath, databasePath, { confirmRestore: true });
    assert.equal(restored.databasePath, databasePath);
    assert.ok(restored.safetyBackupPath && existsSync(restored.safetyBackupPath));
    assert.ok(restored.replacedDatabasePath && existsSync(restored.replacedDatabasePath));

    const restoredDb = new DatabaseSync(databasePath);
    try {
      assert.equal(restoredDb.prepare('SELECT name FROM tenants WHERE id = ?').get(DEMO_TENANT_ID).name, originalTenantName);
      assert.equal(restoredDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(restoredDb.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      restoredDb.close();
    }

    const safetyDb = new DatabaseSync(restored.safetyBackupPath);
    try {
      assert.equal(safetyDb.prepare('SELECT name FROM tenants WHERE id = ?').get(DEMO_TENANT_ID).name, 'Changed after backup');
    } finally {
      safetyDb.close();
    }
  } finally {
    cleanDirectoryFiles(directory);
  }
});

test('SQLite restore refuses to replace a database that still has open connections', () => {
  const directory = mkdtempSync(join(process.cwd(), '.sqlite-maintenance-test-'));
  const databasePath = join(directory, 'demo.sqlite');
  const backupPath = join(directory, 'backup.sqlite');
  let openDb;
  try {
    createDatabase(databasePath).close();
    backupDatabase(databasePath, backupPath);
    openDb = new DatabaseSync(databasePath);
    assert.throws(() => restoreDatabase(backupPath, databasePath, { confirmRestore: true }), /Stop the API and worker/);
    openDb.close();
    openDb = undefined;
  } finally {
    openDb?.close();
    cleanDirectoryFiles(directory);
  }
});
