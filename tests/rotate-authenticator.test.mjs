import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { rotateAuthenticatorKey } from '../apps/api/src/rotate-authenticator-key.ts';
import { openTotp, sealTotp } from '../apps/api/src/totp.ts';

test('rotation checks all tenants, rejects stale confirmation, rolls back a late failure and preserves replay counters', async t => {
  const dir = await mkdtemp(join(tmpdir(),'squirrel-rotation-'));
  const path = join(dir,'fixture.sqlite');
  const db = new DatabaseSync(path);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const old = randomBytes(32), next = randomBytes(32), secret = randomBytes(20);
  const env = { SQUIRREL_DB_DRIVER:'sqlite', SQUIRREL_DB_PATH:path,
    SQUIRREL_TOTP_KEY:old.toString('hex'), SQUIRREL_NEXT_TOTP_KEY:next.toString('hex') };
  db.exec('CREATE TABLE user_accounts(tenant_id TEXT,id TEXT,totp_secret TEXT,totp_step INTEGER,PRIMARY KEY(tenant_id,id))');
  const insert = db.prepare('INSERT INTO user_accounts VALUES (?,?,?,?)');
  insert.run('one','off',null,null);
  for (const tenantId of ['one','two']) for (let i=0;i<140;i++) {
    const id=String(i);
    insert.run(tenantId,id,sealTotp(old,secret,{tenantId,id}),i);
  }
  const read = ()=>db.prepare('SELECT * FROM user_accounts ORDER BY tenant_id,id').all();
  const before = read();
  const plan = await rotateAuthenticatorKey(env,[]);
  assert.equal(plan.count,280);
  assert.deepEqual(read(),before);
  const apply=['--apply',plan.fingerprint];
  await assert.rejects(rotateAuthenticatorKey({...env,SQUIRREL_NEXT_TOTP_KEY:old.toString('hex')},[]));
  await assert.rejects(rotateAuthenticatorKey({...env,SQUIRREL_NEXT_TOTP_KEY:randomBytes(32).toString('hex')},apply));
  db.exec("UPDATE user_accounts SET totp_step=1000 WHERE tenant_id='two' AND id='99'");
  await assert.rejects(rotateAuthenticatorKey(env,apply),/Preview changed/);
  db.exec("UPDATE user_accounts SET totp_step=99 WHERE tenant_id='two' AND id='99'");
  db.exec(`CREATE TRIGGER broken AFTER UPDATE ON user_accounts WHEN NEW.tenant_id='two' AND NEW.id='99'
    BEGIN UPDATE user_accounts SET totp_step=1000 WHERE tenant_id='one' AND id='1'; END;`);
  await assert.rejects(rotateAuthenticatorKey(env,apply),/Verification failed/);
  assert.deepEqual(read(),before);
  db.exec('DROP TRIGGER broken');
  assert.deepEqual(await rotateAuthenticatorKey(env,apply),{status:'rotated',count:280});
  for (const row of read()) {
    if (row.id==='off') { assert.equal(row.totp_secret,null); continue; }
    const subject={tenantId:row.tenant_id,id:row.id};
    assert.deepEqual(openTotp(next,row.totp_secret,subject),secret);
    assert.throws(()=>openTotp(old,row.totp_secret,subject));
    assert.equal(row.totp_step,Number(row.id));
  }
  await assert.rejects(rotateAuthenticatorKey(env,apply));
  const run = spawnSync(process.execPath,['--import','tsx','apps/api/src/rotate-authenticator-key.ts'],{
    encoding:'utf8', env:{...process.env,...env,SQUIRREL_RUNTIME_DATABASE_URL:'',SQUIRREL_MIGRATOR_DATABASE_URL:''},
  });
  assert.equal(run.status,1);
  assert.match(run.stderr,/Rotation failed/);
  for(const value of [env.SQUIRREL_TOTP_KEY,env.SQUIRREL_NEXT_TOTP_KEY,path]) assert.ok(!(run.stdout+run.stderr).includes(value));
});
