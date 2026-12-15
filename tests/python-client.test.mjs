import test from 'node:test';
import assert from 'node:assert/strict';
import {checkPythonClient} from './helpers/python-client.mjs';
import {authenticatorCode} from './helpers/authenticator.mjs';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildServer} from '../apps/api/src/server.ts';
import {backupDatabase,restoreDatabase} from '../scripts/sqlite-maintenance.mjs';
import {DatabaseSync} from 'node:sqlite';

test('Python submits a fresh count once after SQLite recovery and refuses stale work',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'squirrel-python-recovery-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const dbPath=join(dir,'fixture.sqlite'),backup=join(dir,'backup.sqlite');
  const recovered={username:'pyadmin',password:randomUUID()};
  const options={dbPath,logger:false,secureCookies:false,mfaPolicy:'optional'};
  const source=buildServer(options);
  try{
    const setup=await source.inject({method:'POST',url:'/api/v1/auth/bootstrap',
      payload:{...recovered,displayName:'Fixture Admin',sampleData:true}});
    assert.equal(setup.statusCode,201);
  }finally{await source.close();}
  backupDatabase(dbPath,backup);
  const {generation}=restoreDatabase(backup,dbPath,{confirmRestore:true});
  assert.equal(generation,1);
  const server=buildServer(options);
  try{
    const origin=await server.listen({host:'127.0.0.1',port:0});
    await checkPythonClient(origin,{recovered,generation});
  }finally{await server.close();}
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{assert.equal(db.prepare('SELECT count(*) AS n FROM cycle_count_adjustments').get().n,1);}
  finally{db.close();}
});

test('Python client authenticates and posts a receipt once against a real API', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'squirrel-python-'));
  const server=buildServer({dbPath:join(dir,'fixture.sqlite'),logger:false,secureCookies:false,mfaPolicy:'optional',totpKeyHex:randomBytes(32).toString('hex')});
  t.after(async()=>{
    await server.close();
    await rm(dir,{recursive:true,force:true});
  });
  const password=randomUUID()+'xA1';
  const bootstrap=await server.inject({method:'POST',url:'/api/v1/auth/bootstrap',
    payload:{username:'pyadmin',displayName:'Fixture Admin',password}});
  assert.equal(bootstrap.statusCode,201);
  const origin=await server.listen({host:'127.0.0.1',port:0});
  await checkPythonClient(origin,{password});
  const headers={cookie:bootstrap.headers['set-cookie'].split(';')[0],'x-csrf-token':bootstrap.json().csrfToken};
  const action=body=>server.inject({method:'POST',url:'/api/v1/auth/authenticator',headers,payload:{currentPassword:password,...body}});
  const setup=await action({action:'begin'});
  assert.equal(setup.statusCode,200);
  const {secret,proof}=setup.json();
  assert.equal((await action({action:'enable',proof,otp:authenticatorCode(secret)})).statusCode,200);
  await checkPythonClient(origin,{password,otp:authenticatorCode(secret,1)});
});
