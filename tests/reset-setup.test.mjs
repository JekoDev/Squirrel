import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildServer} from '../apps/api/src/server.ts';
import {createDatabase,DEMO_TENANT_ID as tenantId,sqliteTransaction} from '../packages/db/src/index.ts';
import {issueSqliteSetup} from '../scripts/reset-setup.mjs';

async function fixture(t,mandatory=false) {
  const dir=await mkdtemp(join(tmpdir(),'squirrel-setup-'));
  const dbPath=join(dir,'fixture.sqlite');
  const db=createDatabase(dbPath,'wizard');
  const original=mandatory?randomBytes(32).toString('hex'):'';
  const apps=[];
  t.after(async()=>{
    for(const app of apps) await app.close();
    db.close();
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  db.exec('UPDATE tenants SET reset_generation=1; DELETE FROM pending_first_setup');
  const connect=()=>{
    const app=buildServer({dbPath,logger:false,bootstrapToken:original,containerMode:false,
      mfaPolicy:mandatory?'admin':'optional',totpKeyHex:randomBytes(32).toString('hex')});
    apps.push(app);
    return app;
  };
  const app=connect();
  const scope={tenantId,generation:1,dir};
  const credentials={username:'new-owner',displayName:'New Owner',password:randomUUID()};
  const setup=(token,options={},server=app)=>server.inject({method:'POST',url:'/api/v1/auth/bootstrap',
    payload:{...credentials,...(token?{bootstrapToken:token}:{}),...options}});
  const issue=async()=>{
    const result=await sqliteTransaction(db,()=>issueSqliteSetup(db,scope));
    const data=JSON.parse(await readFile(result.file,'utf8'));
    assert.equal(data.tenantId,tenantId);
    assert.equal(data.generation,1);
    assert.match(data.code,/^[a-f0-9]{64}$/);
    return data.code;
  };
  const renew=(id=tenantId,gen='1')=>spawnSync(process.execPath,['--import','tsx','scripts/reset-setup.mjs','reissue',id,gen],
    {windowsHide:true,encoding:'utf8',env:{...process.env,SQUIRREL_DB_DRIVER:'sqlite',SQUIRREL_DB_PATH:dbPath,SQUIRREL_RESET_CODE_DIR:dir}});
  const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
  return {app,connect,issue,renew,count,setup,original,db};
}

test('after reset localhost cannot bootstrap without the operator code and only one replica succeeds',async t=>{
  const f=await fixture(t);
  const state=(await f.app.inject('/api/v1/auth/status')).json();
  assert.equal(state.bootstrapTokenRequired,true);
  assert.equal(state.resetSetupRequired,true);
  assert.equal(state.sampleDataDefault,false);
  assert.equal((await f.setup()).statusCode,403);
  assert.notEqual(f.renew().status,0);
  const code=await f.issue();
  const row=f.db.prepare('SELECT * FROM pending_reset_setup').get();
  assert.ok(!JSON.stringify(row).includes(code));
  assert.equal((await f.setup()).statusCode,403);
  const replica=f.connect();
  const attempts=await Promise.all([f.setup(code),f.setup(code,{},replica)]);
  assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[201,409]);
  assert.equal(f.count('pending_reset_setup'),0);
  assert.equal(f.count('user_accounts'),1);
  assert.equal(f.count('products'),0);
  assert.equal(f.count('warehouses'),0);
  assert.equal((await f.setup(code)).statusCode,409);
  assert.notEqual(f.renew().status,0);
  assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM audit_log').all()).includes(code));
  assert.ok(attempts.every(res=>!res.body.includes(code)));
});

test('all four offline routes reject stale generations even with a valid new session and CSRF token',async t=>{
  const f=await fixture(t);
  const created=await f.setup(await f.issue(),{sampleData:true});
  assert.equal(created.statusCode,201);
  assert.equal(created.json().user.generation,1);
  const headers={cookie:created.headers['set-cookie'].split(';')[0],'x-csrf-token':created.json().csrfToken};
  const me=await f.app.inject({url:'/api/v1/auth/me',headers});
  assert.equal(me.json().user.generation,1);
  for(const path of ['counts','orders/example/pick','purchase-orders/example/lines/item/receive','putaway-tasks/item/complete']){
    const send=g=>f.app.inject({method:'POST',url:'/api/v1/'+path,payload:{},
      headers:{...headers,...(g===undefined?{}:{'x-squirrel-generation':g})}});
    for(const g of [undefined,'0','2','01']){
      const stale=await send(g);
      assert.equal(stale.statusCode,409,path);
      assert.equal(stale.json().error.code,'OFFLINE_GENERATION_CHANGED');
    }
    // Current scope passes through to domain validation of the empty body.
    assert.ok([400,404].includes((await send('1')).statusCode),path);
  }
  const lot=f.db.prepare("SELECT lot_id,version FROM lot_balances WHERE location_id='loc-a02' AND product_id='product-moss'").get();
  const count=g=>f.app.inject({method:'POST',url:'/api/v1/counts',
    headers:{...headers,'idempotency-key':'restore-generation-test','x-squirrel-generation':g},
    payload:{sku:'MOSS-001',locationId:'loc-a02',lotId:lot.lot_id,locationScanCode:'A-02-01',
      expectedBalanceVersion:lot.version,countedQuantity:'10',reason:'Generation test'}});
  assert.equal((await count('0')).statusCode,409);
  assert.equal(f.count('cycle_count_adjustments'),0);
  const accepted=await count('1');
  assert.equal(accepted.statusCode,201,accepted.body);
  assert.equal(f.count('cycle_count_adjustments'),1);
});

test('operator renewal rejects stale scope and expired codes and preserves mandatory MFA',async t=>{
  const f=await fixture(t,true);
  const code=await f.issue();
  assert.equal((await f.setup(f.original)).statusCode,403);
  f.db.exec('UPDATE tenants SET reset_generation=2');
  assert.equal((await f.setup(code)).statusCode,403);
  assert.notEqual(f.renew(tenantId,'2').status,0);
  f.db.exec('UPDATE tenants SET reset_generation=1; UPDATE pending_reset_setup SET expires_ms=1');
  assert.equal((await f.setup(code)).statusCode,403);
  assert.notEqual(f.renew('wrong-tenant').status,0);
  const renewed=f.renew();
  assert.equal(renewed.status,0,renewed.stderr);
  const {file}=JSON.parse(renewed.stdout);
  const fresh=JSON.parse(await readFile(file,'utf8')).code;
  assert.ok(!renewed.stdout.includes(fresh) && !renewed.stderr.includes(fresh));
  assert.notEqual(code,fresh);
  assert.equal((await f.setup(code)).statusCode,403);
  const result=await f.setup(fresh,{sampleData:true});
  assert.equal(result.statusCode,202,result.body);
  assert.ok(result.json().enrollment);
  assert.equal(result.headers['set-cookie'],undefined);
  assert.equal(f.count('auth_sessions'),0);
  assert.equal(f.count('pending_reset_setup'),0);
  assert.equal(f.count('products'),4);
});

test('failed setup retains its one-time code and rolls back seeded data',async t=>{
  const f=await fixture(t);
  const code=await f.issue();
  f.db.exec("CREATE TRIGGER reject_setup BEFORE INSERT ON orders BEGIN SELECT RAISE(ABORT,'test fault'); END");
  assert.equal((await f.setup(code,{sampleData:true})).statusCode,500);
  assert.equal(f.count('pending_reset_setup'),1);
  assert.equal(f.count('products'),0);
  assert.equal(f.count('user_accounts'),0);
  f.db.exec('DROP TRIGGER reject_setup');
  assert.equal((await f.setup(code,{sampleData:true})).statusCode,201);
  assert.equal(f.count('pending_reset_setup'),0);
});
