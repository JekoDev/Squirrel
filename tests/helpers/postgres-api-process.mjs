import {checkPythonClient} from './python-client.mjs';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile,mkdtemp,rm } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {issuePostgresSetup} from '../../scripts/reset-setup.mjs';
import {resetSetupDigest} from '../../packages/db/src/reset-setup.ts';
import {withPostgresTenantTransaction} from '../../packages/db/src/postgres-tenant-transaction.ts';
import { promisify } from 'node:util';
import { verifyStockContention } from './postgres-stock-contention.mjs';
import { verifyReceiptCrash } from './postgres-receipt-crash.mjs';

export async function verifyApiProcess(owner, adminUrl, runtimeUrl) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SQUIRREL_')));
  const tenantId = 'api-process';
  const run = (file, env, ...args) => promisify(execFile)(process.execPath,
    ['--import','tsx','apps/api/src/' + file + '.ts', ...args], {env, timeout:20000, windowsHide:true});
  const init = { ...clean, SQUIRREL_TENANT_ID:tenantId, SQUIRREL_MIGRATOR_DATABASE_URL:adminUrl, SQUIRREL_TENANT_NAME:'Process' };
  assert.match((await run('postgres-init',init)).stdout,/Tenant created/);
  assert.match((await run('postgres-init',{...init,SQUIRREL_TENANT_NAME:'Changed'})).stdout,/unchanged/);
  assert.equal((await owner.query('SELECT name FROM public.tenants WHERE id=$1',[tenantId])).rows[0].name,'Process');
  const sampleTenant = 'api-process-samples';
  assert.match((await run('postgres-init',{...init,SQUIRREL_TENANT_ID:sampleTenant})).stdout,/Tenant created/);
  const env = {...clean, NODE_ENV:'test', SQUIRREL_HOST:'127.0.0.1', SQUIRREL_PORT:'0',
    SQUIRREL_DB_DRIVER:'postgres', SQUIRREL_TENANT_ID:tenantId, SQUIRREL_RUNTIME_DATABASE_URL:runtimeUrl,
    SQUIRREL_BOOTSTRAP_TOKEN:randomUUID(), SQUIRREL_TENANT_PROVISIONER_IDS:tenantId };
  await owner.query('ALTER TABLE public.products NO FORCE ROW LEVEL SECURITY');
  try {
    await assert.rejects(run('server',env), e => e.code===1 && /forced row security/.test(e.stderr));
  } finally {
    await owner.query('ALTER TABLE public.products FORCE ROW LEVEL SECURITY');
  }
  await owner.query(await readFile('scripts/postgres-enable-tenant-provisioning.sql','utf8'));
  const replicas = [];
  function startReplica() {
    const child = spawn(process.execPath,['--import','tsx','apps/api/src/server.ts'],
      {env, windowsHide:true, stdio:['ignore','pipe','pipe']});
    const instance = {child,closed:once(child,'close'),log:''};
    replicas.push(instance);
    child.stderr.on('data', data => { instance.log += data; });
    let timer;
    return new Promise((resolve,reject) => {
      timer = setTimeout(()=>reject(new Error('API startup timeout')),20000);
      child.once('error',reject);
      child.once('exit',()=>reject(new Error('API exited before listening')));
      child.stdout.on('data',data=>{
        instance.log += data;
        const match = instance.log.match(/Squirrel API listening at (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) resolve(match[1]);
      });
    }).finally(()=>clearTimeout(timer));
  }
  try {
    const base = await startReplica();
    let auth = {};
    async function request(path, data, status = data ? 201 : 200) {
      const response = await fetch(base + '/api/v1/' + path,{
        method:data ? 'POST':'GET', signal:AbortSignal.timeout(10000),redirect:'error',
        headers:{...auth,...(data ? {'content-type':'application/json','idempotency-key':randomUUID()} : {})},
        body:JSON.stringify(data),
      });
      const body = await response.json();
      assert.equal(response.status,status,path+' returned '+response.status+' '+(body.message ?? ''));
      if (path==='auth/login') auth = {cookie:response.headers.get('set-cookie').split(';')[0],'x-csrf-token':body.csrfToken};
      return body;
    }
    assert.equal((await request('health')).database,'postgres');
    const credentials = {username:'admin',password:randomUUID()};
    const bootstrap = {...credentials,displayName:'Admin'};
    const resetDir=await mkdtemp(join(tmpdir(),'squirrel-pg-reset-'));
    try {
      const workspace='reset-wizard';
      await owner.query("INSERT INTO public.tenants (id,name,created_at,reset_generation) VALUES ($1,'Reset wizard',now(),2)",[workspace]);
      const rights=await owner.query(`SELECT has_table_privilege('squirrel_runtime','public.pending_reset_setup','INSERT') AS mint,
        has_table_privilege('squirrel_runtime','public.pending_reset_setup','UPDATE') AS renew`);
      assert.deepEqual(rights.rows,[{mint:false,renew:false}]);
      const status=await request('auth/status?tenantId='+workspace);
      assert.equal(status.resetSetupRequired,true);
      assert.equal(status.sampleDataDefault,false);
      const data={...bootstrap,tenantId:workspace};
      const old={...data,bootstrapToken:env.SQUIRREL_BOOTSTRAP_TOKEN};
      await request('auth/bootstrap',old,403);
      const issue=async rotate=>{
        const receipt=await withPostgresTenantTransaction(owner,workspace,client=>issuePostgresSetup(client,
          {tenantId:workspace,generation:2,dir:resetDir},rotate));
        const record=JSON.parse(await readFile(receipt.file,'utf8'));
        const {code}=record;
        if(record.tenantId!==workspace||record.generation!==2||typeof code!=='string'||!/^[0-9a-f]{64}$/.test(code))
          throw Error('Invalid setup handoff');
        const proof=await owner.query(`SELECT 1 FROM public.pending_reset_setup
          WHERE tenant_id=$1 AND generation=2 AND code_hash=$2`,[workspace,resetSetupDigest(workspace,2,code)]);
        assert.equal(proof.rowCount,1,'Only submit the setup code issued for this test workspace');
        return code;
      };
      const first=await issue(false);
      await request('auth/bootstrap',old,403);
      await owner.query('UPDATE public.pending_reset_setup SET expires_ms=1 WHERE tenant_id=$1',[workspace]);
      await request('auth/bootstrap',{...data,bootstrapToken:first},403);
      const code=await issue(true);
      await request('auth/bootstrap',{...data,bootstrapToken:first},403);
      const attempt=()=>fetch(base+'/api/v1/auth/bootstrap',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/json'},
        body:JSON.stringify({...data,bootstrapToken:code})}).then(async response=>{
          assert.ok(!(await response.text()).includes(code));
          return response.status;
        });
      assert.deepEqual((await Promise.all([attempt(),attempt()])).sort(),[201,409]);
      const restored=await request('auth/login',{...credentials,tenantId:workspace},200);
      assert.equal(restored.user.generation,2);
      assert.equal((await request('auth/me')).user.generation,2);
      assert.equal((await request('counts',{},409)).error.code,'OFFLINE_GENERATION_CHANGED');
      auth['x-squirrel-generation']='1';
      assert.equal((await request('counts',{},409)).error.code,'OFFLINE_GENERATION_CHANGED');
      auth['x-squirrel-generation']='2';
      await request('counts',{},400);
      auth={};
      for(const table of ['pending_reset_setup','warehouses','products']){
        assert.equal((await owner.query('SELECT FROM public.'+table+' WHERE tenant_id=$1',[workspace])).rowCount,0);
      }
      assert.equal((await owner.query("SELECT FROM public.user_accounts WHERE role='admin' AND tenant_id=$1",[workspace])).rowCount,1);
      for(const {log} of replicas) assert.ok(!log.includes(first) && !log.includes(code));
      console.log('PostgreSQL one-time setup after reset verified');
    } finally {await rm(resetDir,{recursive:true,force:true});}
    assert.equal((await request('auth/status')).sampleDataDefault,false);
    const samples = {...bootstrap,tenantId:sampleTenant,sampleData:true,bootstrapToken:env.SQUIRREL_BOOTSTRAP_TOKEN};
    await request('auth/bootstrap',samples);
    await request('auth/bootstrap',samples,409);
    await request('auth/login',{tenantId:sampleTenant,...credentials},200);
    assert.equal((await request('catalog')).products.length,4);
    const opening = await request('inventory');
    assert.equal(opening.filter(row=>Number(row.onHand)>0).length,8);
    assert.equal(opening.reduce((n,row)=>n+Number(row.onHand),0),123);
    assert.equal(opening.reduce((n,row)=>n+Number(row.reserved),0),3);
    assert.equal((await request('orders')).length,1);
    const samplePreview=await request('admin/workspace/reset-preview');
    assert.equal(samplePreview.tenantId,sampleTenant);
    assert.equal(samplePreview.status,'preview_only');
    assert.equal(samplePreview.canReset,false);
    assert.equal(samplePreview.counts.find(row=>row.name==='products').records,4);
    assert.equal(samplePreview.counts.find(row=>row.name==='orders').outstanding,1);
    const authorize='admin/workspace/reset-authorize';
    const cancel='admin/workspace/reset-cancel';
    const preview='admin/workspace/reset-preview';
    await request(authorize,{currentPassword:randomUUID(),previewId:samplePreview.previewId},403);
    const fresh=await request(preview);
    const grant=await request(authorize,{currentPassword:credentials.password,previewId:fresh.previewId},200);
    assert.equal(grant.canReset,false);
    assert.equal((await request(cancel,{proof:grant.proof},200)).cancelled,true);
    await request(cancel,{proof:grant.proof},409);
    assert.equal((await request('orders')).length,1);
    await owner.query('UPDATE public.tenants SET reset_generation=2 WHERE id=$1',[sampleTenant]);
    await checkPythonClient(base,{recovered:{...credentials,tenant_id:sampleTenant},generation:2});
    assert.equal((await owner.query('SELECT FROM public.cycle_count_adjustments WHERE tenant_id=$1',[sampleTenant])).rowCount,1);
    auth={};
    await request('auth/bootstrap',bootstrap,403);
    await request('auth/bootstrap',{...bootstrap,bootstrapToken:env.SQUIRREL_BOOTSTRAP_TOKEN});
    const login = await request('auth/login',{tenantId,...credentials},200);
    assert.equal((await request('catalog')).products.length,0);
    assert.equal((await request('inventory')).length,0);
    const emptyPreview=await request('admin/workspace/reset-preview');
    assert.equal(emptyPreview.tenantId,tenantId);
    assert.equal(emptyPreview.counts.find(row=>row.name==='products').records,0);
    await request(authorize,{currentPassword:credentials.password,previewId:samplePreview.previewId},409);
    assert.ok(Date.parse(login.expiresAt)>Date.now());
    assert.equal((await request('auth/me')).expiresAt,login.expiresAt);
    const warehouse = await request('warehouses',{code:'WH',name:'Warehouse',timezone:'UTC'});
    const location = await request('locations',{warehouseId:warehouse.id,code:'IN',name:'Receiving',kind:'receiving'});
    const sku = 'TEST-SKU';
    await request('products',{sku,name:'Process',category:'Tests',uom:'pcs',reorderPoint:'0',trackingMode:'lot'});
    await request('receipts',{sku,locationId:location.id,locationScanCode:'IN',quantity:'2',lotCode:'TEST'});
    const trace = await request('reports/recall-trace?sku=TEST-SKU&lotCode=TEST');
    assert.equal(trace.stockTotals.onHand,'2');
    assert.equal(trace.stockTotals.pendingInspection,'2');
    const events = async () => (await owner.query('SELECT status FROM public.event_outbox WHERE tenant_id=$1',[tenantId])).rows;
    assert.ok((await events()).some(row=>row.status==='pending'));
    await run('worker',env,'--once');
    const processed = await events();
    assert.ok(processed.length && processed.every(row=>row.status==='delivered'));
    await request('workflows',{active:true,definition:{
      schemaVersion:1,id:'receipt-crash-notice',name:'Receipt notification',trigger:{eventType:'inventory.receipt.post'},
      steps:[{id:'notice',kind:'notification',title:'Receipt',message:'Review incoming stock',severity:'info'}],
    }});
    await verifyReceiptCrash({owner,env,base,auth,locationId:location.id,runWorker:()=>run('worker',env,'--once')});
    const password = randomUUID();
    const parentAuth = auth;
    await request('admin/tenants',{tenantId:'api-child',name:'Child',adminUsername:'child',adminDisplayName:'New Owner',adminPassword:password});
    auth = {};
    await request('auth/login',{tenantId:'api-child',username:'child',password},200);
    assert.deepEqual(await request('products'),[]);
    await checkPythonClient(base,{parent:credentials,child:{username:'child',password}});
    for (const path of ['workflow-runs','outbox/dead-letters','bridge/connector-runs/dead-letters','dashboard/layout/editor']) {
      await request(path);
    }
    const second = await startReplica();
    assert.notEqual(base,second);
    await verifyStockContention({owner,tenantId,warehouseId:warehouse.id,receivingId:location.id,
      origins:[base,second],auth:parentAuth,otherAuth:auth});
    const attempt = async (origin,body)=>{
      const response = await fetch(origin+'/api/v1/auth/login',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
        signal:AbortSignal.timeout(10000),redirect:'error',
      });
      await response.json();
      if (!response.ok) assert.equal(response.headers.get('set-cookie'),null);
      return response.status;
    };
    const results=await Promise.all(Array.from({length:10},(_,i)=>attempt(i%2 ? base : second,
      {tenantId,username:'test-user-'+i,password:randomUUID()})));
    assert.deepEqual(results.sort(),[401,401,401,401,401,429,429,429,429,429]);
    for (const origin of [base,second]) {
      assert.equal(await attempt(origin,{tenantId,...credentials}),429);
    }
    assert.equal(await attempt(second,{tenantId:'api-child',username:'child',password}),200);
    await owner.query(`UPDATE public.login_rate_limits SET window_started_at_ms=window_started_at_ms-960000
      WHERE tenant_id=$1`,[tenantId]);
    assert.equal(await attempt(second,{tenantId,...credentials}),200);
  } finally {
    for (const {child} of replicas) if (child.exitCode===null && child.signalCode===null) child.kill();
    await Promise.all(replicas.map(instance=>instance.closed));
    await owner.query('REVOKE INSERT (id,name,locale,timezone,created_at) ON public.tenants FROM squirrel_runtime');
    for (const {log} of replicas) assert.ok(!log.includes(new URL(runtimeUrl).password) && !log.includes(env.SQUIRREL_BOOTSTRAP_TOKEN));
  }
}
