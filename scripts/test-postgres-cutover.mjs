import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { authenticatorCode } from '../tests/helpers/authenticator.mjs';

const randomKey = () => randomBytes(32).toString('hex');

// Never print child output, which may contain secrets.
function stack(project, env, replacement = false) {
  const standalone = process.env.SQUIRREL_TEST_COMPOSE_EXE;
  const options = [...(standalone ? [] : ['compose']), '-p', project, '-f', 'compose.postgres.yaml'];
  if (replacement) options.push('-f', 'scripts/compose.cutover.yaml');
  return (args, input) => {
    const result = spawnSync(standalone || 'docker', [...options, ...args], {
      env, ...(typeof input==='number' ? {stdio:[input,'pipe','pipe']} : {input}),
      windowsHide:true, timeout:120000, maxBuffer:32*1024*1024,
    });
    if (result.status !== 0) {
      throw new Error(`${project} ${args[0]} ${args.at(-1)} failed (${result.error?.code ?? result.status})`);
    }
    return result.stdout;
  };
}

function recoverDump(source, original, dir) {
  const key = join(dir,'keys','recovery.key');
  const wrongKey = join(dir,'keys','unrelated.key');
  const sealed = join(dir,'source.sqbak');
  const copy = join(dir,'recovery.sqbak');
  const damaged = join(dir,'damaged.sqbak');
  const opened = join(dir,'restored.dump');
  function run(keyFile, script, args, expectFailure=false) {
    const result = spawnSync(process.execPath,['scripts/'+script+'.mjs',...args],{
      env:{...process.env,SQUIRREL_BACKUP_KEY_FILE:keyFile,
        SQUIRREL_COMPOSE_EXE:process.env.SQUIRREL_TEST_COMPOSE_EXE || ''},
      windowsHide:true, timeout:120000, encoding:'utf8',
    });
    if (expectFailure) {
      assert.equal(result.status,1);
      assert.ok(result.stderr.includes('Backup authentication failed'));
      assert.ok(!existsSync(opened));
    } else assert.equal(result.status,0,script+' '+args[0]+' failed');
  }
  run(key,'backup-archive',['keygen']);
  run(wrongKey,'backup-archive',['keygen']);
  run(key,'postgres-backup',[sealed,'--compose',source]);
  copyFileSync(sealed,copy);
  rmSync(sealed);
  original(['stop','database']);
  copyFileSync(copy,damaged);
  const fd = openSync(damaged,'r+');
  try {
    const byte = Buffer.alloc(1);
    assert.equal(readSync(fd,byte,0,1,24),1);
    byte[0] ^= 1;
    assert.equal(writeSync(fd,byte,0,1,24),1);
  } finally { closeSync(fd); }
  run(wrongKey,'backup-archive',['open',copy,opened],true);
  run(key,'backup-archive',['open',damaged,opened],true);
  run(key,'backup-archive',['verify',copy]);
  run(key,'backup-archive',['open',copy,opened]);
  console.info('Source offline. Incorrect key and corrupt archive rejected. Encrypted PostgreSQL copy recovered.');
  return opened;
}

export async function verifyCutover({api, waitForApi, credentials, warehouseId, locationId, sku}) {
  const env = process.env;
  assert.equal(env.SQUIRREL_TEST_COMPOSE_DISPOSABLE, 'true');
  assert.equal(env.SQUIRREL_TENANT_ID, 'compose-test');
  assert.equal(env.SQUIRREL_HOST_PORT, '33197');
  assert.ok(/^[a-f0-9]{64}$/.test(env.SQUIRREL_TOTP_KEY));
  const source = env.SQUIRREL_TEST_SOURCE_PROJECT || 'squirrel-pg-check';
  assert.match(source, /^squirrel-(pg-check|dr-[a-f0-9]+)$/);
  const original = stack(source, env);
  const targetEnv = {...env, SQUIRREL_TEST_SOURCE_IMAGE:'localhost/'+source+':local',
    SQUIRREL_PG_OWNER_PASSWORD:randomKey(), SQUIRREL_PG_RUNTIME_PASSWORD:randomKey(),
    SQUIRREL_TOTP_KEY:randomKey(), SQUIRREL_BOOTSTRAP_TOKEN:''};
  const replacement = stack('squirrel-recovery-'+randomKey().slice(0,12), targetEnv, true);
  const db = ['exec','-T','--user','postgres','database'];
  const psql = [...db,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','squirrel_owner','-d','squirrel'];
  const sql = (query, run = replacement) => run(psql,query+';\n').toString().trim();
  const identity = 'SELECT system_identifier FROM pg_control_system()';
  const sourceId = sql(identity,original);
  assert.match(sourceId,/^\d+$/);
  const currentPassword = credentials.password;
  const {secret,proof} = await api('auth/authenticator',{action:'begin',currentPassword},200);
  await api('auth/authenticator',{action:'enable',currentPassword,proof,otp:authenticatorCode(secret,-1)},200);
  await api('auth/me');
  original(['stop','worker']);
  const second=await api('warehouses',{code:'SECOND',name:'Second warehouse',timezone:'UTC'});
  const bin=await api('locations',{warehouseId:second.id,code:'SECOND-IN',name:'Receiving',kind:'receiving'});
  await api('warehouses',{code:'HIDDEN',name:'Private warehouse',timezone:'UTC'});
  const operator={username:'warehouse.operator',password:randomKey().slice(0,32)};
  await api('users',{...operator,displayName:'Warehouse operator',role:'operator',warehouseGrants:[
    {warehouseId,accessLevel:'view'},{warehouseId:second.id,accessLevel:'edit'},
  ]});
  original(['stop','api']);
  const dir = mkdtempSync(join(tmpdir(),'squirrel-cutover-'));
  let started = false;
  try {
    const opened = recoverDump(source,original,dir);
    started = true;
    replacement(['up','-d','--wait','database']);
    const destinationId = sql(identity);
    assert.match(destinationId,/^\d+$/);
    assert.notEqual(destinationId,sourceId);
    replacement(['exec','-T','-e','SQUIRREL_PG_RUNTIME_PASSWORD',...psql.slice(2)],
      "\\getenv pass SQUIRREL_PG_RUNTIME_PASSWORD\nCREATE ROLE squirrel_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pass';\n");
    const input = openSync(opened,'r');
    try {
      replacement([...db,'pg_restore','-U','squirrel_owner','--single-transaction','-d','squirrel'],input);
    } finally {
      closeSync(input);
      rmSync(opened);
    }
    assert.equal(sql("SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL"),'1');
    // Seed interrupted work only in the isolated copy. No external connector runs.
    sql(`UPDATE user_accounts SET recovery_hash=repeat('a',64) WHERE username='admin';
      INSERT INTO background_jobs(tenant_id,id,job_type,payload_json,idempotency_key,request_hash,
        scheduled_at,available_at,created_at,updated_at)
      VALUES ('compose-test','test-job','workflow.schedule.tick',
        '{"workflowId":"w","eventId":"e","workflowVersion":1}','test-job',repeat('b',64),now(),now(),now(),now());
      INSERT INTO connector_runs(tenant_id,id,connector_id,actor_id,request_json,request_hash,
        idempotency_key,status,max_attempts,lease_owner,lease_expires_at,available_at,created_at,updated_at)
      SELECT tenant_id,'test-run','c',id,
        '{"direction":"outbound","tenantId":"compose-test","connectorId":"c","idempotencyKey":"recovery-run"}',
        repeat('c',64),'recovery-run','processing',5,'previous-worker',now()+interval '1 hour',now(),now(),now()
      FROM user_accounts WHERE username='admin'`);
    const prepare=readFileSync('scripts/postgres-after-restore.sql','utf8');
    const recover=(cluster,generation)=>replacement([...psql,'-v','target_cluster='+cluster,
      '-v','recovery_generation='+generation],prepare);
    assert.throws(()=>recover(sourceId,17));
    assert.throws(()=>recover(destinationId,0));
    assert.equal(sql("SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL"),'1');
    const pending=Number(sql("SELECT count(*) FROM event_outbox WHERE status IN ('pending','processing')"));
    assert.ok(pending>0);
    recover(destinationId,17);
    assert.throws(()=>recover(destinationId,17));
    const held="SELECT count(*) FROM event_outbox WHERE status='dead_lettered' AND last_error='RESTORE_REVIEW'";
    assert.equal(Number(sql(held)),pending);
    assert.equal(sql("SELECT count(*) FROM user_accounts WHERE recovery_hash IS NOT NULL"),'0');
    assert.equal(sql("SELECT count(*) FROM background_jobs WHERE id='test-job' AND status='dead_lettered' AND last_error='RESTORE_REVIEW'"),'1');
    assert.equal(sql("SELECT count(*) FROM connector_runs WHERE id='test-run' AND status='dead_lettered' AND last_error_code='RESTORE_REVIEW' AND lease_owner IS NULL"),'1');
    replacement(['up','-d','--no-build','--wait','api']);
    await waitForApi();
    await api('auth/me',undefined,401);
    const login = (status) => api('auth/login',{...credentials,otp:authenticatorCode(secret)},status);
    assert.equal((await login(503)).error.code,'TOTP_UNAVAILABLE');
    targetEnv.SQUIRREL_TOTP_KEY = env.SQUIRREL_TOTP_KEY;
    replacement(['up','-d','--no-build','--no-deps','--force-recreate','--wait','api']);
    await waitForApi();
    assert.equal((await api('auth/login',credentials,401)).error.code,'TOTP_REQUIRED');
    assert.equal((await login(200)).user.generation,17);
    const oldCount={sku,locationId,locationScanCode:'IN',lotId:sql('SELECT lot_id FROM lot_balances LIMIT 1'),
      countedQuantity:'2',expectedBalanceVersion:1,reason:'Count from previous server'};
    assert.equal((await api('counts',oldCount,409)).error.code,'OFFLINE_GENERATION_CHANGED');
    const trace = async lot => (await api('reports/recall-trace?sku='+sku+'&lotCode='+lot)).stockTotals;
    assert.equal((await trace('TEST')).onHand,'2');
    await api('receipts',{sku,locationId,locationScanCode:'IN',quantity:'3',lotCode:'RECOVERED'});
    assert.equal((await trace('RECOVERED')).pendingInspection,'3');
    const event = "SELECT status FROM event_outbox WHERE tenant_id='compose-test' AND event_type='inventory.receipt.post' AND payload_json->'details'->>'lotCode'='RECOVERED'";
    assert.equal(sql(event),'pending');
    replacement(['up','-d','--no-build','--no-deps','worker']);
    for (let i=0;i<30 && sql(event)!=='delivered';i++) await sleep(1000);
    assert.equal(sql(event),'delivered');
    assert.equal((await api('auth/login',operator,200)).user.generation,17);
    const visible=(await api('warehouses')).map(w=>[w.code,w.accessLevel]).sort();
    assert.deepEqual(visible,[['SECOND','edit'],['WH','view']]);
    const receipt={sku,quantity:'1',lotCode:'ACCESS'};
    await api('receipts',{...receipt,locationId,locationScanCode:'IN'},403);
    await api('receipts',{...receipt,locationId:bin.id,locationScanCode:bin.code});
    assert.equal(Number(sql(held)),pending);
    console.info('Recovery generation, stale count refusal, held events and restored warehouse permissions verified.');
    console.info('Replacement API, revoked session, wrong and restored MFA key, receipt and worker delivery verified.');
  } finally {
    try { rmSync(dir,{recursive:true,force:true}); }
    finally { if (started) replacement(['down','--volumes']); }
  }
}
