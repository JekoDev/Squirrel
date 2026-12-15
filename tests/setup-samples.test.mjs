import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {sealTotp,totpCode} from '../apps/api/src/totp.ts';
import {buildServer} from '../apps/api/src/server.ts';
import {createDatabase} from '../packages/db/src/index.ts';
import {withSqliteWorkspaceMaintenance} from '../packages/db/src/workspace-maintenance.ts';

async function fixture(t,legacy=false){
  const dir=await mkdtemp(join(tmpdir(),'squirrel-wizard-'));
  const dbPath=join(dir,'setup.sqlite');
  if(legacy) createDatabase(dbPath).close();
  const key=randomBytes(32);
  const open=()=>buildServer({dbPath,logger:false,bootstrapToken:'',totpKeyHex:key.toString('hex'),mfaPolicy:'optional',containerMode:false});
  let app=open();
  const db=new DatabaseSync(dbPath);
  t.after(async()=>{ await app.close(); db.close(); await rm(dir,{recursive:true,force:true}); });
  const password=randomUUID();
  return {
    request:options=>app.inject(options),
    db,key,password, count:table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n,
    status:async()=> (await app.inject({method:'GET',url:'/api/v1/auth/status'})).json(),
    bootstrap:sampleData=>app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{
      username:'owner',displayName:'Owner',password,sampleData,
    }}),
    restart:async()=>{await app.close();app=open();},
  };
}

for(const samples of [false,true]) test('SQLite first setup persists sampleData='+samples+' across restart',async t=>{
  const f=await fixture(t);
  assert.equal((await f.status()).sampleDataDefault,true);
  assert.equal(f.count('warehouses'),0);
  await f.restart();
  assert.equal((await f.bootstrap(samples)).statusCode,201);
  await f.restart();
  assert.equal((await f.status()).bootstrapRequired,false);
  assert.equal((await f.bootstrap(!samples)).statusCode,409);
  for(const [table,size] of Object.entries({warehouses:1,locations:5,customers:1,products:4,lots:4,stock_balances:8,
    lot_balances:8,inventory_movements:8,orders:1,order_lines:1,order_pick_tasks:1,reservations:1})){
    assert.equal(f.count(table),samples?size:0,table);
  }
  assert.equal(f.count('pending_first_setup'),0);
  const audit=f.db.prepare("SELECT details_json FROM audit_log WHERE action='setup.initial_data'").all();
  assert.deepEqual(audit.map(row=>JSON.parse(row.details_json)),[{sampleData:samples}]);
});

test('local Gemma selection survives a SQLite restart without inherited provider settings',async t=>{
  const f=await fixture(t);
  const setup=await f.bootstrap(true);
  assert.equal(setup.statusCode,201);
  const session=res=>({cookie:res.headers['set-cookie'].split(';')[0],'x-csrf-token':res.json().csrfToken});
  const url='/api/v1/brain/configuration';
  const local={providerKind:'ollama',baseUrl:'http://127.0.0.1:11434',model:'gemma4:e2b'};
  const saved=await f.request({method:'PUT',url:url+'/local',headers:session(setup),payload:local});
  assert.equal(saved.statusCode,200,saved.body);
  await f.restart();
  const login=await f.request({method:'POST',url:'/api/v1/auth/login',payload:{username:'owner',password:f.password}});
  assert.equal(login.statusCode,200);
  const config=await f.request({url,headers:session(login)});
  assert.equal(config.statusCode,200);
  assert.deepEqual(config.json().localConfiguration,local);
  assert.equal(config.json().source,'tenant');
  assert.equal(config.json().active.remote,false);
  assert.equal(config.json().active.model,local.model);
});

test('only admins see workspace counts and the preview has no write method',async t=>{
  const f=await fixture(t);
  const url='/api/v1/admin/workspace/reset-preview';
  const session=res=>({cookie:String(res.headers['set-cookie']).split(';')[0],'x-csrf-token':res.json().csrfToken});
  const headers=session(await f.bootstrap(true));
  assert.equal((await f.request({url})).statusCode,401);
  const result=await f.request({url,headers});
  assert.equal(result.statusCode,200);
  assert.equal(result.headers['cache-control'],'no-store');
  assert.equal(result.json().canReset,false);
  assert.equal(result.json().canPrepare,false);
  const disabled=await f.request({method:'POST',url:'/api/v1/admin/workspace/reset-prepare',headers,
    payload:{proof:'a'.repeat(64)+'.'+'b'.repeat(64)+'.'+Date.now()}});
  assert.equal(disabled.statusCode,503);
  assert.equal(disabled.json().error.code,'RESET_MAINTENANCE_DISABLED');
  assert.equal(result.json().counts.find(row=>row.name==='orders').records,1);
  assert.equal(result.body.includes('Forest Moss Planter'),false);
  assert.equal(result.body.includes('MOSS-001'),false);
  const login={username:'reader',password:randomUUID()};
  const user=await f.request({method:'POST',url:'/api/v1/users',headers,payload:{...login,displayName:'Reader',role:'viewer'}});
  assert.equal(user.statusCode,201);
  const reader=session(await f.request({method:'POST',url:'/api/v1/auth/login',payload:login}));
  assert.equal((await f.request({url,headers:reader})).statusCode,403);
  for(const action of ['authorize','prepare','cancel']) assert.equal((await f.request({
    method:'POST',url:'/api/v1/admin/workspace/reset-'+action,headers:reader,payload:{},
  })).statusCode,403);
  assert.ok((await f.request({method:'POST',url,headers})).statusCode>=400);
  assert.equal(f.count('orders'),1);
});

async function resetFixture(t) {
  const f=await fixture(t);
  const session=res=>({cookie:String(res.headers['set-cookie']).split(';')[0],'x-csrf-token':res.json().csrfToken});
  const headers=session(await f.bootstrap(true));
  const root='/api/v1/admin/workspace/reset-';
  const preview=async (h=headers)=>(await f.request({url:root+'preview',headers:h})).json().previewId;
  const post=(action,payload,h=headers)=>f.request({method:'POST',url:root+action,headers:h,payload});
  const authorize=async (extra={},h=headers)=>post('authorize',{previewId:await preview(h),currentPassword:f.password,...extra},h);
  const cancel=(proof,h=headers)=>post('cancel',{proof},h);
  return {...f,session,headers,preview,authorize,cancel};
}

test('maintenance blocks a second API connection while leaving reads available',async t=>{
  const f=await resetFixture(t);
  const tenant=f.db.prepare('SELECT id FROM tenants').get().id;
  const add=()=>f.request({method:'POST',url:'/api/v1/users',headers:f.headers,
    payload:{username:'maintenance',password:randomUUID(),displayName:'Maintenance',role:'viewer'}});
  await withSqliteWorkspaceMaintenance(f.db,tenant,async()=>{
    const result=await add();
    assert.equal(result.statusCode,503,result.body);
    assert.equal(result.json().error.code,'WORKSPACE_MAINTENANCE');
    assert.equal(f.count('user_accounts'),1);
    assert.equal((await f.request({url:'/api/v1/users',headers:f.headers})).statusCode,200);
  });
  assert.equal((await add()).statusCode,201);
});

test('reset confirmation is session-bound, replaceable, single-use and protected by CSRF',async t=>{
  const f=await resetFixture(t);
  const old=await f.preview();
  const other=f.session(await f.request({url:'/api/v1/auth/login',method:'POST',payload:{username:'owner',password:f.password}}));
  assert.equal((await f.authorize({previewId:old})).statusCode,409);
  assert.equal((await f.authorize({previewId:await f.preview(other)})).statusCode,409);
  assert.equal((await f.authorize({},{cookie:f.headers.cookie})).statusCode,403);
  const first=await f.authorize();
  assert.equal(first.statusCode,200);
  assert.equal(first.headers['cache-control'],'no-store');
  assert.equal(first.json().canReset,false);
  const {proof}=first.json();
  assert.equal((await f.cancel(proof,other)).statusCode,409);
  const stored=f.db.prepare('SELECT reset_grant_hash AS digest FROM auth_sessions WHERE reset_grant_hash IS NOT NULL').get();
  assert.match(stored.digest,/^[0-9a-f]{64}$/);
  assert.notEqual(stored.digest,proof.slice(0,64));
  const next=(await f.authorize()).json().proof;
  assert.equal((await f.cancel(proof)).statusCode,409);
  assert.equal((await f.cancel(next,{cookie:f.headers.cookie})).statusCode,403);
  assert.equal((await f.cancel(next.slice(0,64)+proof.slice(64,-1)+(next.endsWith('1')?'2':'1'))).statusCode,409);
  const both=await Promise.all([f.cancel(next),f.cancel(next)]);
  assert.deepEqual(both.map(r=>r.statusCode).sort(),[200,409]);
  assert.equal(f.count('orders'),1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM auth_sessions WHERE reset_grant_hash IS NOT NULL').get().n,0);
  const events=f.db.prepare("SELECT action,details_json FROM audit_log WHERE action LIKE 'workspace.reset_%'").all();
  assert.equal(events.filter(row=>row.action==='workspace.reset_cancelled').length,1);
  assert.equal(events.filter(row=>row.action==='workspace.reset_identity_confirmed').length,2);
  for(const secret of [proof,next,f.password]) assert.equal(JSON.stringify(events).includes(secret),false);
});

test('reset confirmation is limited by the active session and an audit failure rolls back issuance',async t=>{
  const f=await resetFixture(t);
  f.db.exec("CREATE TRIGGER reject_grant BEFORE INSERT ON audit_log WHEN NEW.action='workspace.reset_identity_confirmed' BEGIN SELECT RAISE(ABORT,'test fault'); END");
  assert.equal((await f.authorize()).statusCode,500);
  assert.equal(f.db.prepare('SELECT reset_grant_hash digest FROM auth_sessions').get().digest,null);
  f.db.exec('DROP TRIGGER reject_grant');
  const expiresAt=new Date(Date.now()+60_000).toISOString();
  f.db.prepare('UPDATE auth_sessions SET expires_at=?').run(expiresAt);
  assert.equal((await f.authorize()).json().expiresAt,expiresAt);
});

test('reset confirmation expires after five minutes and rejects changed generation, role and logout',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const f=await resetFixture(t);
  const first=(await f.authorize()).json();
  assert.equal(Date.parse(first.expiresAt)-Date.now(),300000);
  t.mock.timers.tick(300000);
  assert.equal((await f.cancel(first.proof)).statusCode,409);
  const second=(await f.authorize()).json();
  const previewId=await f.preview();
  f.db.exec('UPDATE tenants SET reset_generation=reset_generation+1');
  assert.equal((await f.cancel(second.proof)).statusCode,409);
  assert.equal((await f.authorize({previewId})).statusCode,409);
  const third=(await f.authorize()).json();
  f.db.exec("UPDATE user_accounts SET role='viewer'");
  assert.equal((await f.cancel(third.proof)).statusCode,403);
  f.db.exec("UPDATE user_accounts SET role='admin'");
  await f.request({method:'POST',url:'/api/v1/auth/logout',headers:f.headers});
  assert.equal((await f.cancel(third.proof)).statusCode,401);
  assert.equal(f.db.prepare('SELECT reset_grant_hash digest FROM auth_sessions').get().digest,null);
});

test('workspace reauthentication enforces fresh MFA and persistent throttling',async t=>{
  const f=await resetFixture(t);
  const seed=randomBytes(20);
  const actor=f.db.prepare('SELECT tenant_id tenantId,id FROM user_accounts').get();
  const step=Math.floor(Date.now()/30000);
  f.db.prepare('UPDATE user_accounts SET totp_secret=?,totp_step=?').run(sealTotp(f.key,seed,actor),step-1);
  const otp=totpCode(seed,step);
  assert.equal((await f.authorize({currentPassword:randomUUID(),otp})).statusCode,403);
  assert.equal((await f.authorize()).statusCode,403);
  const ok=await f.authorize({otp});
  assert.equal(ok.statusCode,200);
  assert.equal((await f.authorize({otp})).statusCode,403);
  for(let i=0;i<4;i++) assert.equal((await f.authorize({currentPassword:randomUUID()})).statusCode,403);
  await f.restart();
  assert.equal((await f.authorize({otp:totpCode(seed,step+1)})).statusCode,429);
  assert.equal((await f.cancel(ok.json().proof)).statusCode,200);
  assert.equal(f.count('orders'),1);
});

test('failed sample data insertion rolls back the account and all opening balances',async t=>{
  const f=await fixture(t);
  f.db.exec("CREATE TRIGGER stop_setup BEFORE INSERT ON orders BEGIN SELECT RAISE(ABORT,'test fault'); END");
  assert.equal((await f.bootstrap(true)).statusCode,500);
  for(const table of ['user_accounts','products','inventory_movements','stock_balances','customers']) assert.equal(f.count(table),0);
  assert.equal(f.count('pending_first_setup'),1);
  f.db.exec('DROP TRIGGER stop_setup');
  assert.equal((await f.bootstrap(true)).statusCode,201);
  assert.equal(f.count('products'),4);
});

test('pre-existing SQLite workspace cannot be reseeded or cleared by the setup flag',async t=>{
  const f=await fixture(t,true);
  assert.equal((await f.status()).sampleDataDefault,undefined);
  assert.equal((await f.bootstrap(true)).statusCode,409);
  assert.equal(f.count('user_accounts'),0);
  assert.equal((await f.bootstrap(false)).statusCode,201);
  assert.equal(f.count('products'),4);
  assert.equal(f.count('orders'),1);
});
