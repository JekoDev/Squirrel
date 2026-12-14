import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {buildServer} from '../apps/api/src/server.ts';
import {generateOpenApi} from '../scripts/generate-openapi.mjs';

const contract=JSON.parse(await readFile(new URL('../docs/openapi.json',import.meta.url),'utf8'));
const operations=Object.entries(contract.paths).flatMap(([path,methods])=>Object.entries(methods).map(([method,spec])=>({
  method:method.toUpperCase(),path,spec,
})));

test('checked-in OpenAPI covers every v1 request schema and route permission',async()=>{
  assert.deepEqual(operations.filter(({spec})=>spec.parameters.some(p=>p.name==='X-Squirrel-Generation'))
    .map(({method,path})=>method+' '+path).sort(),[
      'POST /api/v1/bridge/connector-runs/dead-letters/{runId}/replay',
      'POST /api/v1/counts','POST /api/v1/orders/{orderId}/pick',
      'POST /api/v1/purchase-orders/{purchaseOrderId}/lines/{lineId}/receive',
      'POST /api/v1/putaway-tasks/{taskId}/complete',
    ]);
  assert.deepEqual(contract,JSON.parse(JSON.stringify(await generateOpenApi())),'Regenerate with pnpm docs:api');
  assert.equal(new Set(operations.map(({spec})=>spec.operationId)).size,operations.length);
  assert.deepEqual(operations.filter(({spec})=>!spec.security.length).map(({method,path})=>method+' '+path).sort(),[
    'GET /api/v1/auth/status','GET /api/v1/health','POST /api/v1/auth/bootstrap','POST /api/v1/auth/login',
    'POST /api/v1/auth/qr/desktop','POST /api/v1/auth/qr/start','POST /api/v1/auth/recover',
  ]);
  for (const {method,path,spec} of operations) {
    if (method!=='GET' && path!=='/api/v1/auth/logout') assert.ok(spec.requestBody?.content['application/json'].schema,path);
    if (spec.security.length) assert.ok(spec['x-squirrel-roles'].includes('admin'),path);
    for (const [,name] of path.matchAll(/\{(\w+)\}/g))
      assert.ok(spec.parameters.some(p=>p.in==='path' && p.name===name && p.required),path);
  }
  assert.ok(contract.paths['/api/v1/receipts'].post.parameters.some(p=>p.name==='Idempotency-Key' && p.required));
});

test('each documented method passes the actual session, role and CSRF checks before validation',async t=>{
  const app=buildServer({dbPath:':memory:',logger:false,containerMode:false,mfaPolicy:'optional',bootstrapToken:''});
  t.after(()=>app.close());
  let probing=false;
  // Stop before validation, business logic and side effects. Authentication is an onRequest hook.
  app.addHook('preValidation',async (request,reply)=>{
    if (probing) return reply.code(204).send();
  });
  const session=response=>({
    cookie:response.headers['set-cookie'].split(';')[0],'x-csrf-token':response.json().csrfToken,
  });
  const post=(path,payload,headers={})=>app.inject({method:'POST',url:'/api/v1/'+path,payload,headers});
  const password=randomUUID();
  const setup=await post('auth/bootstrap',{username:'contract-admin',displayName:'Contract admin',password});
  assert.equal(setup.statusCode,201,setup.body);
  const sessions={admin:session(setup)};
  for (const role of ['warehouse_manager','operator','viewer']) {
    const username='access-'+role;
    const user=await post('users',{username,displayName:username,role,password},sessions.admin);
    assert.equal(user.statusCode,201,user.body);
    const login=await post('auth/login',{username,password});
    assert.equal(login.statusCode,200,login.body);
    sessions[role]=session(login);
  }
  probing=true;
  for (const {method,path,spec} of operations) {
    const url=path.replace(/\{\w+\}/g,'contract-item');
    const check=async(headers,expected,context)=>{
      const r=await app.inject({method,url,headers});
      assert.equal(r.statusCode,expected,method+' '+path+' '+context+' '+r.body);
    };
    if (!spec.security.length) {
      await check({},204,'public');
      continue;
    }
    await check({},401,'anonymous');
    for (const [role,headers] of Object.entries(sessions)) {
      await check(headers,spec['x-squirrel-roles'].includes(role)?204:403,role);
    }
    const {cookie}=sessions.admin;
    await check({cookie},spec.security[0].csrf?403:204,'no CSRF token');
    await check({cookie,'x-csrf-token':'mismatch'},403,'invalid CSRF token');
  }
});
