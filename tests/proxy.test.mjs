import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as upstream } from 'node:http';
import { createServer, request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseProxyPeers } from '../apps/api/src/request-origin.ts';
import { buildServer } from '../apps/api/src/server.ts';

const host = 'warehouse.example.test';
const origin = 'https://'+host;
const allowedHostnames = ['127.0.0.1',host];
const allowedOrigins = [origin];
const login = '/api/v1/auth/login';
const credentials = {username:'admin',password:randomUUID()};
const bootstrap = {...credentials,displayName:'Test Admin'};

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'squirrel-test-proxy-'));
  const cleanup=[];
  t.after(async()=>{
    for (const close of cleanup.reverse()) await close();
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const settings = {dbPath:join(dir,'test.sqlite'),logger:false,bootstrapToken:'',containerMode:false,
    allowedHostnames,allowedOrigins,mfaPolicy:'optional',trustedProxyIps:[]};
  const initial = buildServer(settings);
  try {
    const response = await initial.inject({method:'POST',url:'/api/v1/auth/bootstrap',
      headers:{host:'127.0.0.1'},payload:bootstrap});
    assert.equal(response.statusCode,201);
  } finally {await initial.close();}
  return {dir,settings,cleanup};
}

test('proxy peers are exact IPs and proxy mode requires explicit HTTPS origins',async t=>{
  for (const list of ['*','localhost','10.0.0.0/8','fe80::1%eth0','127.0.0.1,','0.0.0.0','::','::ffff:0.0.0.0']) {
    assert.throws(()=>parseProxyPeers(list),/exact proxy IP/);
  }
  assert.deepEqual([...parseProxyPeers('::ffff:127.0.0.1, 127.0.0.1,2001:0db8::1')],['127.0.0.1','2001:db8::1']);
  const {settings}=await fixture(t);
  for (const origins of [[],['http://'+host],[origin,'http://'+host]]) {
    assert.throws(()=>buildServer({...settings,trustedProxyIps:['127.0.0.1'],allowedOrigins:origins}),/HTTPS origins/);
  }
});

test('direct mode ignores arbitrary forwarding headers for address limits',async t=>{
  const {settings,cleanup}=await fixture(t);
  const app=buildServer(settings);
  cleanup.push(()=>app.close());
  for(let i=0;i<6;i++) {
    const response=await app.inject({url:login,method:'POST',remoteAddress:'192.0.2.1',
      headers:{host,'x-forwarded-for':'192.0.2.'+(i+2),'x-forwarded-host':'other.example'},
      payload:{username:'test-'+i,password:randomUUID()}});
    assert.equal(response.statusCode,i===5?429:401);
  }
});

test('proxy mode rejects ambiguous addresses, direct access, bootstrap and mismatched origins',async t=>{
  const {settings,cleanup}=await fixture(t);
  const app=buildServer({...settings,trustedProxyIps:['192.0.2.2']});
  cleanup.push(()=>app.close());
  const call=(ip,headers={},remoteAddress='::ffff:192.0.2.2',url='/api/v1/auth/status')=>app.inject({
    url,remoteAddress,headers:{host,origin,...(ip===undefined?{}:{'x-forwarded-for':ip}),...headers},
  });
  assert.equal((await call('2001:db8::1')).statusCode,200);
  assert.equal((await call('192.0.2.4',{},'192.0.2.3')).statusCode,403);
  for(const ip of [undefined,'unknown','192.0.2.4, 192.0.2.5','192.0.2.4:20','fe80::1%3','[::1]']) {
    assert.equal((await call(ip)).statusCode,400);
  }
  for(const headers of [{origin:'http://'+host},{host:host+':8080'},{host:'bad.example','x-forwarded-host':host}]) {
    assert.equal((await call('192.0.2.4',headers)).statusCode,403);
  }
  const setup=await app.inject({method:'POST',remoteAddress:'192.0.2.2',url:'/api/v1/auth/bootstrap',
    headers:{host,origin,'x-forwarded-for':'127.0.0.1'},payload:bootstrap});
  assert.equal(setup.json().error.code,'BOOTSTRAP_LOCAL_ONLY');
  assert.equal((await app.inject({url:'/api/v1/health',headers:{host:'127.0.0.1'}})).statusCode,200);
  for (let i=0;i<6;i++) {
    const response=await app.inject({method:'POST',url:login,remoteAddress:'192.0.2.2',
      headers:{host,origin,'x-forwarded-for':i%2?'2001:db8::1':'2001:0db8:0:0:0:0:0:1'},
      payload:{username:'test-'+i,password:randomUUID()}});
    assert.equal(response.statusCode,i===5?429:401);
  }
  const other=await app.inject({method:'POST',url:login,remoteAddress:'192.0.2.2',
    headers:{host,origin,'x-forwarded-for':'2001:db8::2'},payload:credentials});
  assert.equal(other.statusCode,200);
});

test('login request limits precede body and workspace checks and isolate proxy clients',async t=>{
  const {settings,cleanup}=await fixture(t);
  const app=buildServer({...settings,trustedProxyIps:['192.0.2.2']});
  cleanup.push(()=>app.close());
  const attempt=(ip,payload)=>app.inject({method:'POST',url:login,remoteAddress:'192.0.2.2',
    headers:{host,origin,'x-forwarded-for':ip},payload});
  for(let i=0;i<60;i++){
    const response=await attempt(i%2?'::ffff:192.0.2.9':'192.0.2.9',i%2?{}:{...credentials,tenantId:'missing'});
    assert.equal(response.statusCode,i%2?400:404);
  }
  const limited=await attempt('192.0.2.9',credentials);
  assert.equal(limited.statusCode,429);
  assert.equal(limited.json().error.code,'LOGIN_RATE_LIMITED');
  assert.ok(Number(limited.headers['retry-after'])>0 && Number(limited.headers['retry-after'])<=60);
  assert.equal((await attempt('192.0.2.10',credentials)).statusCode,200);
});

test('local HTTPS reverse proxy overwrites client headers and preserves Secure cookies, CSRF and throttling',async t=>{
  const {dir,settings,cleanup}=await fixture(t);
  const keyFile=join(dir,'tls.key'), certFile=join(dir,'tls.crt');
  const config=join(dir,'openssl.cnf');
  await writeFile(config,'[req]\ndistinguished_name=dn\n[dn]\n');
  execFileSync('openssl',['req','-config',config,'-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host,'-keyout',keyFile,'-out',certFile],
    {windowsHide:true,stdio:'pipe',timeout:15000});
  const cert=await readFile(certFile);
  const app=buildServer({...settings,trustedProxyIps:['127.0.0.1']});
  cleanup.push(()=>app.close());
  const base=await app.listen({host:'127.0.0.1',port:0});
  const edge=createServer({key:await readFile(keyFile),cert},(req,res)=>{
    const target=upstream(base+req.url,{method:req.method,headers:{
      ...req.headers,host,'x-forwarded-for':req.socket.remoteAddress,connection:'close',
    }},reply=>{
      res.writeHead(reply.statusCode,reply.headers);
      reply.pipe(res);
    });
    target.on('error',()=>{res.writeHead(502);res.end();});
    req.pipe(target);
  });
  edge.listen(0,'127.0.0.1');
  await once(edge,'listening');
  cleanup.push(()=>new Promise(resolve=>edge.close(resolve)));
  const send=(path,body,headers={})=>new Promise((resolve,reject)=>{
    const client=request({host:'127.0.0.1',port:edge.address().port,servername:host,ca:cert,path,
      method:'POST',agent:false,signal:AbortSignal.timeout(8000),headers:{host,origin,'content-type':'application/json',...headers}},
      async res=>{
        let text='';
        for await(const part of res) text+=part;
        resolve({status:res.statusCode,headers:res.headers,text});
      });
    client.on('error',reject);
    client.end(JSON.stringify(body));
  });
  const signed=await send(login,credentials,{'x-forwarded-proto':'http'});
  assert.equal(signed.status,200);
  const session=signed.headers['set-cookie'][0];
  assert.match(session,/; Secure/);
  assert.match(session,/; HttpOnly/);
  const cookie=session.split(';')[0];
  const logout='/api/v1/auth/logout';
  assert.equal((await send(logout,{},{cookie})).status,403);
  const result=await send(logout,{},{cookie,'x-csrf-token':JSON.parse(signed.text).csrfToken});
  assert.equal(result.status,200);
  assert.match(result.headers['set-cookie'][0],/; Secure/);
  for(let i=0;i<6;i++) {
    const response=await send(login,{username:'test-'+i,password:randomUUID()},{'x-forwarded-for':'192.0.2.'+(i+1)});
    assert.equal(response.status,i===5?429:401);
  }
});
