import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/api/src/server.ts';
import { QrLogins } from '../apps/api/src/qr-login.ts';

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
