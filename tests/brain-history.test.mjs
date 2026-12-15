import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {DEMO_TENANT_ID} from '../packages/db/src/index.ts';
import {buildServer} from '../apps/api/src/server.ts';
import {createBrainHistory,redactHistory,sqliteHistory} from '../apps/api/src/brain-history.ts';
import {verifyHistory} from './helpers/brain-history.mjs';

test('history rejects missing keys, excessive retention and credential-bearing content',()=>{
  const config={SQUIRREL_AI_HISTORY_TENANTS:'workspace'};
  assert.throws(()=>createBrainHistory(null,config),/32-byte/);
  for(const days of ['0','31','2.1','invalid'])assert.throws(()=>createBrainHistory(null,
    {...config,SQUIRREL_AI_HISTORY_DAYS:days,SQUIRREL_AI_HISTORY_KEY:randomBytes(32).toString('base64')}),/retention/);
  for(const value of ['API key: foo','Passwort xyz','Bearer test','<think>private','token = private'])
    assert.equal(redactHistory(value),'[redacted]');
});

test('external history is opt-in, encrypted, redacted, audited and inaccessible to other roles',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'brain-history-'));
  const dbPath=join(dir,'test.sqlite');
  const original=process.env;
  process.env={...original};
  for(const name of Object.keys(process.env))if(name.startsWith('SQUIRREL_'))delete process.env[name];
  const ephemeral=randomBytes(24).toString('hex');
  Object.assign(process.env,{SQUIRREL_AI_REMOTE_ENABLED:'true',SQUIRREL_AI_PROVIDER:'openai-compatible',
    SQUIRREL_AI_BASE_URL:'https://test.invalid/v1',SQUIRREL_AI_MODEL:'test-model',SQUIRREL_AI_API_KEY:ephemeral,
    SQUIRREL_AI_HISTORY_TENANTS:DEMO_TENANT_ID,SQUIRREL_AI_HISTORY_KEY:randomBytes(32).toString('base64')});
  const app=buildServer({dbPath,logger:false});
  t.after(async()=>{process.env=original;await app.close();await rm(dir,{recursive:true,force:true});});
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{
    calls++;
    return Response.json({choices:[{message:{role:'assistant',content:'Reply to test@example.com'}}]});
  });
  const password=randomBytes(24).toString('hex');
  const session=res=>({cookie:String(res.headers['set-cookie']).split(';')[0],'x-csrf-token':res.json().csrfToken});
  const admin=session(await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{username:'admin',displayName:'Admin',password}}));
  const created=await app.inject({method:'POST',url:'/api/v1/users',headers:admin,payload:{username:'reader',displayName:'Reader',password,role:'viewer'}});
  assert.equal(created.statusCode,201,created.body);
  const reader=session(await app.inject({method:'POST',url:'/api/v1/auth/login',payload:{username:'reader',password}}));
  const get=(path,headers=admin)=>app.inject({headers,url:'/api/v1/brain/'+path});
  const db=new DatabaseSync(dbPath);
  try{
    await verifyHistory(sqliteHistory(db),DEMO_TENANT_ID,created.json().id,'other');
    const {destination,historyDays}=(await get('status',reader)).json();
    assert.equal(historyDays,7);
    const ask=payload=>app.inject({headers:reader,method:'POST',url:'/api/v1/brain/assist',payload:{message:'Hello forest',destination,...payload}});
    assert.equal((await ask({})).statusCode,409);
    assert.equal((await ask({historyDays:1})).statusCode,409);
    assert.equal(calls,0);
    const userId=created.json().id;
    const grant=(dailyLimit,headers=admin,overrides={})=>app.inject({method:'PUT',url:'/api/v1/brain/quotas',
      headers,payload:{userId,dailyLimit,destination,...overrides}});
    assert.equal((await ask({historyDays})).statusCode,403);
    assert.equal((await grant(2000,reader)).statusCode,403);
    assert.equal((await grant(2000,admin,{destination:'f'.repeat(64)})).statusCode,409);
    assert.equal((await grant(2000,admin,{userId:'missing'})).statusCode,404);
    for(const bad of [false,null,'2000',-1,0.5,10000001]) assert.equal((await grant(bad)).statusCode,400);
    assert.equal((await grant(2)).json().remaining,2);
    assert.deepEqual((await get('quotas',reader)).json().accounts.map(a=>a.userId),[userId]);
    assert.equal((await ask({historyDays,history:[{role:'user',content:'More'}]})).statusCode,429);
    assert.equal(calls,0);
    const results=await Promise.all([ask({historyDays}),ask({historyDays})]);
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,429]);
    const reply=results.find(r=>r.statusCode===200);
    assert.equal((await grant(0)).json().used,2);
    assert.equal((await ask({historyDays})).statusCode,403);
    assert.equal((await grant(2000)).json().remaining,1998);
    db.prepare("UPDATE brain_remote_quotas SET usage_day='2001-01-01' WHERE user_id=?").run(userId);
    assert.equal((await get('quotas',reader)).json().accounts[0].remaining,2000);
    assert.equal((await grant(0)).json().dailyLimit,0);
    assert.equal(reply.statusCode,200,reply.body);
    assert.equal(calls,1);
    const local=await ask({message:'How do I add a user?',localOnly:true});
    assert.equal(local.statusCode,200,local.body);
    assert.equal(calls,1);
    const result=await get('history');
    assert.equal(result.headers['cache-control'],'no-store');
    assert.equal(result.json().items.length,1);
    const [item]=result.json().items;
    assert.equal(item.username,'reader');
    const path='history/'+item.id;
    assert.equal((await get('history',reader)).statusCode,403);
    assert.equal((await get(path,reader)).statusCode,403);
    assert.deepEqual((await get(path)).json(),{prompt:'Hello forest',answer:'Reply to [email]'});
    const audit=db.prepare("SELECT action,details_json FROM audit_log WHERE action LIKE 'brain.history.%'").all();
    assert.deepEqual(audit.map(r=>r.action).sort(),['brain.history.list','brain.history.open']);
    for(const table of ['brain_external_history','audit_log','event_outbox']){
      assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM '+table).all()),/Hello forest|Reply to|test@example.com/);
    }
    db.prepare("UPDATE brain_external_history SET model='different' WHERE id=?").run(item.id);
    assert.equal((await get(path)).statusCode,503);
  }finally{db.close();}
});
