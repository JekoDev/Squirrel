import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../packages/db/src/index.ts';
import { isSensitiveFileName } from '../scripts/security-preflight.mjs';
import { publish, sealStream } from '../scripts/backup-archive.mjs';
import { customDump } from '../scripts/postgres-backup.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'squirrel-backup-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = name => join(dir,name);
  const env = {...process.env,SQUIRREL_BACKUP_KEY_FILE:file('offline.key'),SQUIRREL_DB_PATH:file('demo.sqlite')};
  function run(...args) {
    const script = ['backup','restore'].includes(args[0]) ? 'sqlite-maintenance' : 'backup-archive';
    const result = spawnSync(process.execPath,['scripts/'+script+'.mjs',...args],{env,encoding:'utf8'});
    if (existsSync(env.SQUIRREL_BACKUP_KEY_FILE)) {
      assert.ok(!(result.stdout+result.stderr).includes(readFileSync(env.SQUIRREL_BACKUP_KEY_FILE,'utf8')));
    }
    return result;
  }
  function ok(...args) {
    const result = run(...args);
    assert.equal(result.status,0,result.stderr);
  }
  function fail(...args) {
    const result = run(...args);
    assert.equal(result.status,1);
    return result.stderr;
  }
  ok('keygen');
  return {file,env,ok,fail,clean:()=>assert.ok(!readdirSync(dir).some(f=>f.startsWith('.squirrel-')))};
}

test('snapshot publication preserves concurrent writers and cleans failed staging files',t=>{
  const {file,clean}=fixture(t);
  const destination=file('snapshot.sqlite');
  assert.throws(()=>publish(destination,staging=>{
    assert.ok(isSensitiveFileName(basename(staging)));
    writeFileSync(staging,'incomplete');
    assert.equal(existsSync(destination),false);
    throw new Error('validation failed');
  }),/validation failed/);
  assert.equal(existsSync(destination),false);
  clean();
  assert.throws(()=>publish(destination,staging=>{
    writeFileSync(staging,'second');
    publish(destination,first=>writeFileSync(first,'first'));
  }),{code:'EEXIST'});
  assert.equal(readFileSync(destination,'utf8'),'first');
  clean();
});

test('streamed PostgreSQL backups reject incomplete output even with a valid dump signature',async t=>{
  const {file,env,ok,clean} = fixture(t);
  const previous = process.env.SQUIRREL_BACKUP_KEY_FILE;
  t.after(()=>{
    if (previous===undefined) delete process.env.SQUIRREL_BACKUP_KEY_FILE;
    else process.env.SQUIRREL_BACKUP_KEY_FILE=previous;
  });
  process.env.SQUIRREL_BACKUP_KEY_FILE=env.SQUIRREL_BACKUP_KEY_FILE;
  const target = file('stream.sqbak');
  const stream = code=>sealStream(target,()=>customDump(process.execPath,['-e',code],process.env));
  await assert.rejects(stream("process.stdout.write('PGDMPpartial');process.exitCode=9"),/dump failed/);
  await assert.rejects(stream("process.stdout.write('unexpected text')"),/custom-format/);
  await assert.rejects(sealStream(target,()=>customDump(file('absent-client'),[],process.env)),/dump failed/);
  assert.ok(!existsSync(target));
  clean();
  await stream("process.stdout.write('PG');setTimeout(()=>process.stdout.write('DMPcontent'),30)");
  await assert.rejects(stream("process.exitCode=1"),/already exists/);
  ok('open',target,file('stream.dump'));
  assert.equal(readFileSync(file('stream.dump'),'utf8'),'PGDMPcontent');
  clean();
});

test('archive CLI authenticates multi-block dumps, rejects damage and never replaces an existing key or output',t=>{
  const {file,env,ok,fail,clean} = fixture(t);
  const original = readFileSync(env.SQUIRREL_BACKUP_KEY_FILE);
  fail('keygen');
  assert.deepEqual(readFileSync(env.SQUIRREL_BACKUP_KEY_FILE),original);
  const source = file('fixture.dump'), sealed = file('snapshot.sqbak'), restored = file('recovered.dump');
  const bytes = randomBytes(2*1024*1024+57);
  writeFileSync(source,bytes);
  ok('seal',source,sealed);
  ok('verify',sealed);
  const encrypted = readFileSync(sealed);
  assert.ok(!encrypted.includes(bytes.subarray(0,32)));
  fail('seal',source,sealed);
  ok('seal',source,file('second.sqbak'));
  assert.notDeepEqual(readFileSync(file('second.sqbak')).subarray(8,20),encrypted.subarray(8,20));
  for (const index of [0,10,1024*1024,encrypted.length-1]) {
    const bad = Buffer.from(encrypted);
    bad[index] ^= 1;
    writeFileSync(sealed,bad);
    fail('open',sealed,restored);
    assert.ok(!existsSync(restored));
    clean();
  }
  writeFileSync(sealed,encrypted.subarray(0,-1));
  fail('verify',sealed);
  writeFileSync(sealed,encrypted);
  ok('open',sealed,restored);
  fail('open',sealed,restored);
  assert.deepEqual(readFileSync(restored),bytes);
  for (const name of ['fixture.dump','snapshot.sqbak','offline.key']) assert.ok(isSensitiveFileName(name));
  clean();
});

test('encrypted SQLite restore validates before touching the destination and retains a safety copy',t=>{
  const {file,env,ok,fail,clean} = fixture(t);
  const backup = file('before.sqbak');
  const db = env.SQUIRREL_DB_PATH;
  const setup = createDatabase(db);
  setup.prepare(`INSERT INTO user_accounts(id,tenant_id,username,username_key,display_name,password_hash,role,active,created_at)
    SELECT 'u',id,'u','u','Tester','unused','viewer',1,'2026-01-01' FROM tenants LIMIT 1`).run();
  setup.prepare(`INSERT INTO auth_sessions(id,tenant_id,user_id,session_token_hash,csrf_token,created_at,expires_at)
    SELECT 's',tenant_id,id,'unused','unused','2026-01-01','2099-01-01' FROM user_accounts WHERE id='u'`).run();
  setup.close();
  fail('backup','--encrypted',file('wrong.sqlite'));
  assert.ok(!existsSync(file('wrong.sqlite')));
  ok('backup','--','--encrypted',backup);
  ok('verify',backup);
  assert.ok(!readFileSync(backup).includes('SQLite format 3'));
  const live = new DatabaseSync(db);
  live.exec("UPDATE tenants SET name='post-snapshot'");
  live.close();
  const before = readFileSync(db);
  fail('restore',backup);
  const key = env.SQUIRREL_BACKUP_KEY_FILE;
  env.SQUIRREL_BACKUP_KEY_FILE = file('other.key');
  fail('backup',file('no-key.sqbak'));
  assert.ok(!existsSync(file('no-key.sqbak')));
  ok('keygen');
  assert.match(fail('restore',backup,'--confirm-restore'),/authentication failed/);
  assert.deepEqual(readFileSync(db),before);
  assert.ok(!readdirSync(file('.')).some(f=>f.includes('pre-restore')));
  clean();
  env.SQUIRREL_BACKUP_KEY_FILE = key;
  ok('restore',backup,'--confirm-restore');
  const restored = new DatabaseSync(db);
  assert.ok(restored.prepare("SELECT revoked_at FROM auth_sessions WHERE id='s'").get().revoked_at);
  restored.close();
  const readName = path => {
    const connection = new DatabaseSync(path);
    try { return connection.prepare('SELECT name FROM tenants LIMIT 1').get().name; }
    finally { connection.close(); }
  };
  assert.notEqual(readName(db),'post-snapshot');
  assert.equal(readName(file(readdirSync(file('.')).find(f=>f.includes('pre-restore')))),'post-snapshot');
  env.SQUIRREL_DB_PATH=file('replacement.sqlite');
  assert.match(fail('restore',backup,'--confirm-restore'),/--generation/);
  for(const g of ['0','1.2','2147483647','1e3']){
    assert.match(fail('restore',backup,'--confirm-restore','--generation',g),/generation/);
  }
  assert.ok(!existsSync(env.SQUIRREL_DB_PATH));
  ok('restore',backup,'--confirm-restore','--generation','17');
  const replacement=new DatabaseSync(env.SQUIRREL_DB_PATH);
  assert.equal(replacement.prepare('SELECT reset_generation FROM tenants LIMIT 1').get().reset_generation,17);
  replacement.close();
  clean();
});
