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
  const cookie=r=>r.headers['set-cookie'].split(';')[0];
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
    return {id,code,desktop:(action,browser=cookie(r))=>post('qr/desktop',{id,action},{cookie:browser}),
      approve:(digits=code,headers=phone)=>post('qr/approve',{id,code:digits},headers)};
  }
  const cancelled=await start();
  assert.equal((await cancelled.desktop('cancel')).statusCode,200);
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
  assert.equal((await pair.desktop('finish','squirrel_qr='+pair.id)).statusCode,410);
  assert.deepEqual((await pair.desktop('poll')).json(),{status:'approved',username:'hazel'});
  const responses=await Promise.all([pair.desktop('finish'),pair.desktop('finish')]);
  assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,410]);
  const signed=responses.find(r=>r.statusCode===200);
  assert.notEqual(cookie(signed),phone.cookie);
  const me=await app.inject({url:'/api/v1/auth/me',headers:{cookie:cookie(signed)}});
  assert.equal(me.json().user.username,'hazel');
  const revoked=await start();
  assert.equal((await revoked.approve()).statusCode,200);
  assert.equal((await post('logout',{},phone)).statusCode,200);
  assert.equal((await revoked.desktop('finish')).statusCode,410);
  assert.equal((await post('login',{username:'hazel',password})).statusCode,200);
});
