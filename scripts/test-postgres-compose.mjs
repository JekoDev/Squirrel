import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

if (process.env.SQUIRREL_TEST_COMPOSE_DISPOSABLE !== 'true') throw new Error('Requires a fresh disposable Compose project.');
const base = 'http://127.0.0.1:33197';
const bootstrapToken = process.env.SQUIRREL_BOOTSTRAP_TOKEN;
assert.ok(bootstrapToken && bootstrapToken.length === 64);
let auth = {};
async function api(path, data, status = data ? 201 : 200) {
  const response = await fetch(base + '/api/v1/' + path, {
    method:data ? 'POST':'GET', redirect:'error', signal:AbortSignal.timeout(8000),
    headers:{...auth,connection:'close',...(data ? {'content-type':'application/json','idempotency-key':randomUUID()} : {})},
    body:JSON.stringify(data),
  });
  assert.equal(response.status,status,path);
  const body = await response.json();
  if (response.ok && (path==='auth/login'||(path==='auth/authenticator' && data?.action==='enable'))) {
    auth = {cookie:response.headers.get('set-cookie').split(';')[0],'x-csrf-token':body.csrfToken};
  }
  return body;
}
async function waitForApi() {
  for (let i=0;i<60;i++) {
    try {
      if ((await api('health')).database==='postgres') return;
    } catch {}
    await sleep(1000);
  }
  throw new Error('PostgreSQL API did not become reachable through the published port.');
}
await waitForApi();
assert.match(await (await fetch(base+'/',{redirect:'error'})).text(),/id="root"/);
await api('inventory',undefined,401);
const status = await api('auth/status');
assert.equal(status.tenantId,'compose-test');
assert.equal(status.bootstrapTokenRequired,true);
if (process.argv.includes('--after-restart')) {
  assert.equal(status.bootstrapRequired,false);
  console.info('Existing tenant retained after restart.');
} else {
  assert.equal(status.bootstrapRequired,true);
  const credentials = {username:'admin',password:randomUUID()};
  const admin = {...credentials,displayName:'Test Admin'};
  await api('auth/bootstrap',admin,403);
  await api('auth/bootstrap',{...admin,bootstrapToken});
  await api('auth/login',credentials,200);
  const warehouse = await api('warehouses',{code:'WH',name:'Warehouse',timezone:'UTC'});
  const location = await api('locations',{warehouseId:warehouse.id,code:'IN',name:'Receiving',kind:'receiving'});
  const sku = 'COMPOSE-SKU';
  await api('products',{sku,name:'Container test',category:'Tests',uom:'pcs',reorderPoint:'0',trackingMode:'lot'});
  await api('receipts',{sku,locationId:location.id,locationScanCode:'IN',quantity:'2',lotCode:'TEST'});
  const trace = await api('reports/recall-trace?sku=COMPOSE-SKU&lotCode=TEST');
  assert.equal(trace.stockTotals.onHand,'2');
  assert.equal(trace.stockTotals.pendingInspection,'2');
  console.info('Compose UI, bootstrap, login and receipt verified.');
  if (process.argv.includes('--cutover')) {
    const { verifyCutover } = await import('./test-postgres-cutover.mjs');
    await verifyCutover({api, waitForApi, credentials, warehouseId:warehouse.id, locationId:location.id, sku});
  }
}
