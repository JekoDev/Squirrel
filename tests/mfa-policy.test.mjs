import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { registerAuth } from '../apps/api/src/auth.ts';
import { buildServer } from '../apps/api/src/server.ts';
import { authenticatorCode } from './helpers/authenticator.mjs';

const credentials = {username:'admin',password:randomUUID()};
const bootstrap = {...credentials,displayName:'Administrator'};
const post = (app,path,payload,headers={})=>app.inject({method:'POST',url:'/api/v1/'+path,payload,headers});
const headers = response=>({cookie:response.headers['set-cookie'].split(';')[0],'x-csrf-token':response.json().csrfToken});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'squirrel-enrollment-'));
  const dbPath = join(dir,'test.sqlite');
  const totpKeyHex = randomBytes(32).toString('hex');
  const instances=[];
  t.after(async()=>{
    for (const app of instances) await app.close();
    await rm(dir,{recursive:true,force:true});
  });
  return {dbPath,start(mfaPolicy){
    const app = buildServer({dbPath,logger:false,totpKeyHex,mfaPolicy,bootstrapToken:''});
    instances.push(app);
    return app;
  }};
}

test('invalid MFA settings fail before auth routes are registered',()=>{
  assert.throws(()=>registerAuth({}, {}, {mfaPolicy:'admins'}),/Invalid SQUIRREL_MFA_POLICY/);
  assert.throws(()=>registerAuth({}, {}, {mfaPolicy:'all'}),/requires SQUIRREL_TOTP_KEY/);
});

test('mandatory bootstrap creates no session until enrollment and prohibits disabling MFA',async t=>{
  const {start,dbPath}=await fixture(t);
  const app=start('admin');
  const pending=await post(app,'auth/bootstrap',bootstrap);
  assert.equal(pending.statusCode,202);
  assert.equal(pending.headers['set-cookie'],undefined);
  assert.equal(pending.headers['cache-control'],'no-store');
  const {secret,proof}=pending.json().enrollment;
  const otp=authenticatorCode(secret);
  const complete=extra=>post(app,'auth/login',{...credentials,otp,enrollmentProof:proof,...extra});
  assert.equal((await complete({password:randomUUID()})).statusCode,401);
  assert.equal((await complete({enrollmentProof:proof.slice(1)})).statusCode,400);
  assert.equal((await complete({otp:authenticatorCode(secret,-10)})).statusCode,401);
  const db=new DatabaseSync(dbPath);
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM auth_sessions').get().n,0);
    const done=await complete({});
    assert.equal(done.statusCode,200);
    const auth=headers(done);
    assert.equal((await app.inject({url:'/api/v1/inventory',headers:auth})).statusCode,200);
    assert.equal((await complete({})).statusCode,400);
    assert.equal((await post(app,'auth/login',credentials)).json().error.code,'TOTP_REQUIRED');
    const disable=await post(app,'auth/authenticator',{action:'disable',currentPassword:credentials.password,otp:authenticatorCode(secret,1)},auth);
    assert.equal(disable.json().error.code,'MFA_REQUIRED');
    assert.equal(db.prepare('SELECT count(*) n FROM auth_sessions').get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='auth.totp_enable'").get().n,1);
  } finally {db.close();}
});

test('tightening MFA blocks existing sessions by role and binds setup proofs to one account',async t=>{
  const {start}=await fixture(t);
  const optional=start('optional');
  const admin=headers(await post(optional,'auth/bootstrap',bootstrap));
  const viewer={...credentials,username:'viewer'};
  assert.equal((await post(optional,'users',{...viewer,role:'viewer',displayName:'Viewer'},admin)).statusCode,201);
  const reader=headers(await post(optional,'auth/login',viewer));
  const app=start('admin');
  const me=(server,auth)=>server.inject({url:'/api/v1/auth/me',headers:auth});
  assert.equal((await me(app,admin)).statusCode,401);
  assert.equal((await me(app,reader)).statusCode,200);
  const all=start('all');
  assert.equal((await me(all,reader)).statusCode,401);
  const {secret,proof}=(await post(all,'auth/login',credentials)).json().enrollment;
  const enroll={otp:authenticatorCode(secret),enrollmentProof:proof};
  assert.equal((await post(all,'auth/login',{...viewer,...enroll})).statusCode,400);
  assert.equal((await post(all,'auth/login',{...credentials,...enroll})).statusCode,200);
  assert.equal((await me(all,admin)).statusCode,401);
});
