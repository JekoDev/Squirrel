import assert from 'node:assert/strict';
import {request} from 'node:https';
import {createSecureContext} from 'node:tls';
import {X509Certificate} from 'node:crypto';

export function loopbackHttps(host,port,ca){
  const certificate=new X509Certificate(ca);
  assert.ok(certificate.ca,'Expected the temporary test CA');
  const secureContext=createSecureContext({ca:certificate.toString()});
  return (path,body,headers={})=>new Promise((resolve,reject)=>{
    assert.match(path,/^\/api\/v1\/auth\/(?:login|logout|qr\/(?:start|desktop|approve))$/);
    const client=request({host:'127.0.0.1',port,servername:host,secureContext,path,
      method:'POST',agent:false,signal:AbortSignal.timeout(10000),
      headers:{...headers,host,origin:'https://'+host,'content-type':'application/json'}},
      async res=>{
        try {
          let text='';
          for await(const part of res) text+=part;
          resolve({status:res.statusCode,headers:res.headers,text});
        } catch(error){reject(error);}
      });
    client.on('error',reject);
    client.end(JSON.stringify(body));
  });
}

// Only pass synthetic accounts from an isolated test server. Keep cookie values out of errors.
export async function verifyQrHttps(send,tenantId,signed){
  const cookie=signed.headers['set-cookie'][0].split(';')[0];
  const qr='/api/v1/auth/qr/';
  const first=await send(qr+'start',{tenantId});
  assert.equal(first.status,200);
  const binding=first.headers['set-cookie'][0];
  assert.ok(/^squirrel_qr_[a-f0-9]{32}=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/api\/v1\/auth\/qr; Max-Age=90; Secure$/.test(binding));
  const previous={cookie:binding.split(';')[0]};
  const second=await send(qr+'start',{tenantId},previous);
  assert.equal(second.status,200);
  assert.equal(second.headers['set-cookie'].length,2);
  const [expired,fresh]=second.headers['set-cookie'];
  assert.ok(expired===binding.replace(/=[A-Za-z0-9_-]{43};/,'=;').replace('Max-Age=90','Max-Age=0'));
  assert.notEqual(fresh.split('=')[0],binding.split('=')[0]);
  const stale=await send(qr+'desktop',{id:JSON.parse(first.text).id,action:'cancel'},previous);
  assert.equal(stale.status,410);
  assert.ok(!stale.headers['set-cookie']);
  const {id,code}=JSON.parse(second.text);
  const browser={cookie:fresh.split(';')[0]};
  const poll=await send(qr+'desktop',{id,action:'poll'},browser);
  assert.equal(poll.status,200);
  assert.equal(JSON.parse(poll.text).status,'pending');
  assert.ok(!poll.headers['set-cookie']);
  assert.equal((await send(qr+'approve',{id,code},{cookie,'x-csrf-token':JSON.parse(signed.text).csrfToken})).status,200);
  const finish=await send(qr+'desktop',{id,action:'finish'},browser);
  assert.equal(finish.status,200);
  const cookies=finish.headers['set-cookie'];
  assert.equal(cookies.length,2);
  assert.ok(cookies.includes(fresh.replace(/=[A-Za-z0-9_-]{43};/,'=;').replace('Max-Age=90','Max-Age=0')));
  assert.ok(cookies.some(value=>/^squirrel_session=.*; HttpOnly; SameSite=Strict; Path=\/api\/v1; Max-Age=43200; Secure$/.test(value)));
  const desktopCookie=cookies.find(value=>value.startsWith('squirrel_session=')).split(';')[0];
  assert.ok(desktopCookie!==cookie);
  assert.equal((await send(qr+'desktop',{id,action:'finish'},browser)).status,410);
  const logout=await send('/api/v1/auth/logout',{},{cookie:desktopCookie,'x-csrf-token':JSON.parse(finish.text).csrfToken});
  assert.equal(logout.status,200);
}
