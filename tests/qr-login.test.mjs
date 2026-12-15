import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import { test } from 'node:test';
import { buildServer } from '../apps/api/src/server.ts';
import { QrLogins } from '../apps/api/src/qr-login.ts';

test('QR requires a real local connection or HTTPS and ignores untrusted forwarding headers',async t=>{
  const app=buildServer({dbPath:':memory:',logger:false,containerMode:false,mfaPolicy:'optional',bootstrapToken:'',
    allowedHostnames:['localhost','warehouse.test'],trustedProxyIps:[],allowedOrigins:[]});
  t.after(()=>app.close());
  const local={remoteAddress:'127.0.0.1',headers:{host:'localhost'}};
  const setup=await app.inject({...local,method:'POST',url:'/api/v1/auth/bootstrap',
    payload:{username:'admin',displayName:'Admin',password:randomUUID()}});
  assert.equal(setup.statusCode,201);
  const start={method:'POST',url:'/api/v1/auth/qr/start',payload:{tenantId:'demo-leafypaw'}};
  assert.equal((await app.inject({...local,...start})).statusCode,200);
  for(const [remoteAddress,host] of [['192.0.2.2','localhost'],['127.0.0.1','warehouse.test'],['192.0.2.2','warehouse.test']]){
    const connection={remoteAddress,headers:{host,'x-forwarded-proto':'https'}};
    const status=await app.inject({...connection,url:'/api/v1/auth/status'});
    assert.equal(status.json().qrLoginEnabled,false);
    for(const action of ['start','desktop','inspect','approve']){
      const denied=await app.inject({...connection,...start,url:'/api/v1/auth/qr/'+action});
      assert.equal(denied.statusCode,403);
      assert.equal(denied.json().error.code,'QR_HTTPS_REQUIRED');
      assert.equal(denied.headers['set-cookie'],undefined);
    }
  }
});

test('only admins can change persistent QR policy, and re-enabling never revives older approvals',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'squirrel-qr-'));
  const dbPath=join(dir,'test.sqlite');
  const open=()=>buildServer({dbPath,logger:false,containerMode:false,mfaPolicy:'optional',bootstrapToken:''});
  let app=open();
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
  const tenantId='demo-leafypaw',password=randomUUID(),username='hazel';
  const post=(path,payload,headers={})=>app.inject({method:'POST',url:'/api/v1/'+path,payload,headers});
  const session=r=>({cookie:r.headers['set-cookie'].split(';')[0],'x-csrf-token':r.json().csrfToken});
  const admin=session(await post('auth/bootstrap',{username,displayName:'Hazel',password}));
  const setupDb=new DatabaseSync(dbPath);
  try{
    setupDb.prepare("INSERT INTO tenants(id,name,created_at) VALUES('other','Other',?)").run(new Date().toISOString());
  }finally{setupDb.close();}
  assert.equal((await post('auth/bootstrap',{tenantId:'other',username,displayName:'Other',password})).statusCode,201);
  const url='/api/v1/admin/qr-login';
  const change=(enabled,revision,headers=admin)=>app.inject({method:'PUT',url,payload:{enabled,revision},headers});
  const policy=async()=> (await app.inject({url,headers:admin})).json();
  const start=()=>post('auth/qr/start',{tenantId});
  const ready=await start(), pending=await start();
  const {id,code}=ready.json();
  const browser={cookie:ready.headers['set-cookie'].split(';')[0]};
  assert.equal((await post('auth/qr/approve',{id,code},admin)).statusCode,200);
  const initial=await policy();
  assert.equal(initial.enabled,true);
  assert.equal((await change(false,initial.revision,{cookie:admin.cookie})).statusCode,403);
  assert.equal((await post('users',{username:'viewer',displayName:'Test',role:'viewer',password},admin)).statusCode,201);
  const viewer=session(await post('auth/login',{username:'viewer',password}));
  assert.equal((await change(false,initial.revision,viewer)).statusCode,403);
  assert.equal((await app.inject({url,headers:viewer})).statusCode,403);
  const disabled=await change(false,initial.revision);
  assert.equal(disabled.statusCode,200);
  assert.equal((await start()).statusCode,410);
  assert.equal((await post('auth/qr/start',{tenantId:'other'})).statusCode,200);
  assert.equal((await app.inject('/api/v1/auth/status')).json().qrLoginEnabled,false);
  assert.equal((await post('auth/qr/inspect',{id:pending.json().id},admin)).statusCode,410);
  assert.equal((await post('auth/qr/desktop',{id,action:'poll'},browser)).statusCode,410);
  assert.equal((await change(true,initial.revision)).statusCode,409);
  assert.equal((await change(true,disabled.json().revision)).statusCode,200);
  assert.equal((await post('auth/qr/desktop',{id,action:'finish'},browser)).statusCode,410);
  assert.equal((await post('auth/qr/approve',{id:pending.json().id,code:pending.json().code},admin)).statusCode,410);
  assert.equal((await start()).statusCode,200);
  assert.equal((await change(false,(await policy()).revision)).statusCode,200);
  await app.close();
  app=open();
  assert.equal((await start()).statusCode,410);
  assert.equal((await post('auth/login',{username,password})).statusCode,200);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='auth.qr_login_setting'").get().n,3);
  }finally{db.close();}
});

test('QR polling limits apply only to the bound challenge and allow finish or cancellation',()=>{
  let now=0;
  const qr=new QrLogins(()=>now);
  const {id,secret,code}=qr.start('a','ip',null);
  const other=qr.start('a','ip',null);
  const poll=()=>qr.desktop(id,secret,'poll');
  for(let i=0;i<6;i++)assert.throws(()=>qr.desktop(id,other.secret,'poll'),{code:'QR_UNAVAILABLE'});
  for(let i=0;i<5;i++)poll();
  assert.throws(poll,{code:'QR_LIMIT'});
  now=999;
  assert.throws(poll,{code:'QR_LIMIT'});
  now=1000;
  poll();
  assert.throws(poll,{code:'QR_LIMIT'});
  for(let i=0;i<5;i++)qr.desktop(other.id,other.secret,'poll');
  qr.desktop(other.id,other.secret,'cancel');
  qr.approve(id,'a',code,{userId:'a',sessionId:'s',username:'u'});
  assert.equal(qr.desktop(id,secret,'finish').approval.userId,'a');
  assert.throws(poll,{code:'QR_UNAVAILABLE'});
  const regular=qr.start('a','ip',null);
  for(let i=0;i<89;i++){
    now+=1000;
    qr.desktop(regular.id,regular.secret,'poll');
  }
});

test('QR grants expire at 90 seconds, stay tenant-bound and throttle starts', () => {
  let now=0;
  const qr=new QrLogins(()=>now);
  const {id,secret,code}=qr.start('a','ip',null);
  assert.throws(()=>qr.phone(id,'b'),{code:'QR_UNAVAILABLE'});
  qr.approve(id,'a',code,{userId:'a',sessionId:'s',username:'u'});
  now=90000;
  assert.throws(()=>qr.desktop(id,secret,'finish'),{code:'QR_UNAVAILABLE'});
  for(let i=0;i<30;i++) qr.start('a','ip',null);
  assert.throws(()=>qr.start('b','ip',null),{code:'QR_LIMIT'});
  now+=60001;
  qr.start('a','ip',null);
});

test('QR requires a browser cookie, CSRF, matching digits and live phone session, then signs in once',async t=>{
  const app=buildServer({dbPath:':memory:',logger:false,containerMode:false,mfaPolicy:'optional',bootstrapToken:'',secureCookies:true});
  t.after(()=>app.close());
  const post=(path,payload,headers={})=>app.inject({method:'POST',url:'/api/v1/auth/'+path,payload,headers});
  const cookie=(r,prefix='squirrel_session=')=>[r.headers['set-cookie']].flat().find(v=>v.startsWith(prefix)).split(';')[0];
  const cleared=(response,pair)=>assert.ok([response.headers['set-cookie']].flat().includes(
    pair.name+'=; HttpOnly; SameSite=Strict; Path=/api/v1/auth/qr; Max-Age=0; Secure'));
  const password=randomUUID();
  const setup=await post('bootstrap',{username:'hazel',displayName:'Hazel',password});
  assert.equal(setup.statusCode,201);
  const phone={cookie:cookie(setup),'x-csrf-token':setup.json().csrfToken};
  async function start() {
    const r=await post('qr/start',{tenantId:'demo-leafypaw'},{'user-agent':'Windows Chrome/125'});
    assert.equal(r.statusCode,200,r.body);
    assert.match(r.headers['set-cookie'],/HttpOnly; SameSite=Strict; Path=\/api\/v1\/auth\/qr; Max-Age=90; Secure/);
    assert.equal(r.headers['cache-control'],'no-store');
    const {id,code}=r.json();
    assert.deepEqual(Object.keys(r.json()).sort(),['code','expiresIn','id']);
    const binding=cookie(r,'squirrel_qr_');
    const name=binding.split('=')[0];
    assert.match(name,/^squirrel_qr_[a-f0-9]{32}$/);
    return {id,code,name,binding,desktop:(action,browser=binding)=>post('qr/desktop',{id,action},{cookie:browser}),
      approve:(digits=code,headers=phone)=>post('qr/approve',{id,code:digits},headers)};
  }
  const cancelled=await start();
  const cancellation=await cancelled.desktop('cancel');
  assert.equal(cancellation.statusCode,200);
  cleared(cancellation,cancelled);
  assert.equal((await cancelled.approve()).statusCode,410);
  const wrong=await start();
  assert.equal((await wrong.approve(wrong.code==='000000'?'111111':'000000')).statusCode,410);
  assert.equal((await wrong.approve()).statusCode,410);
  const pair=await start();
  assert.equal((await pair.desktop('finish')).statusCode,410);
  assert.equal((await pair.approve(pair.code,{})).statusCode,401);
  assert.equal((await pair.approve(pair.code,{cookie:phone.cookie})).statusCode,403);
  assert.deepEqual((await post('qr/inspect',{id:pair.id},phone)).json(),{client:'Chrome · Windows'});
  assert.deepEqual((await pair.desktop('poll')).json(),{status:'pending'});
  assert.equal((await pair.approve()).statusCode,200);
  assert.equal((await pair.approve()).statusCode,410);
  assert.notEqual(pair.name,cancelled.name);
  assert.equal((await pair.desktop('finish',pair.name+'='+pair.id)).statusCode,410);
  assert.equal((await pair.desktop('finish',pair.binding+'; '+pair.binding)).statusCode,410);
  assert.deepEqual((await pair.desktop('poll')).json(),{status:'approved',username:'hazel'});
  const responses=await Promise.all([pair.desktop('finish'),pair.desktop('finish')]);
  assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,410]);
  const signed=responses.find(r=>r.statusCode===200);
  cleared(signed,pair);
  assert.notEqual(cookie(signed),phone.cookie);
  const me=await app.inject({url:'/api/v1/auth/me',headers:{cookie:cookie(signed)}});
  assert.equal(me.json().user.username,'hazel');
  const revoked=await start();
  assert.equal((await revoked.approve()).statusCode,200);
  assert.equal((await post('logout',{},phone)).statusCode,200);
  const denied=await revoked.desktop('finish');
  assert.equal(denied.statusCode,410);
  cleared(denied,revoked);
  assert.equal((await post('login',{username:'hazel',password})).statusCode,200);
});
