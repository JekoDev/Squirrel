import {checkMessages} from './helpers/messages.mjs';
import {lowStockProducts} from '../apps/web/src/stock-status.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertSafeBindConfiguration, buildServer } from '../apps/api/src/server.ts';
import { runWorkerBatch } from '../apps/api/src/workflow-worker.ts';
import { sqliteReorders, tickReorders } from '../apps/api/src/reorders.ts';
import { SqliteWorkflowRuntimeRepository } from '../apps/api/src/workflow-runtime-repository.ts';
import { SqliteWorkflowQueueRepository } from '../apps/api/src/workflow-queue-repository.ts';
import { SqliteTenantProvisioningRepository } from '../apps/api/src/tenant-provisioning-repository.ts';
import { createOfflinePickEntry, syncOfflinePicks, toOfflinePickOrders } from '../apps/web/src/offline-sync.ts';
import { appendAuditEvent, claimConnectorRuns, completeConnectorRun, createDatabase, DEMO_TENANT_ID, enqueueConnectorRun, failConnectorRun, SqliteAuditEventRepository } from '../packages/db/src/index.ts';

async function createApp(t, serverOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-api-'));
  const dbPath = join(dir, 'test.sqlite');
  const server = buildServer({ ...serverOptions, dbPath, logger: false });
  const rawInject = server.inject.bind(server);
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const setup = await rawInject({
    method: 'POST',
    url: '/api/v1/auth/bootstrap',
    payload: {
      username: 'admin', displayName: 'Demo Admin', password: 'Local-test-pass-42',
      ...(serverOptions.bootstrapToken ? { bootstrapToken: serverOptions.bootstrapToken } : {}),
    },
  });
  assert.equal(setup.statusCode, 201);
  const cookieHeader = setup.headers['set-cookie'];
  const setCookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
  const cookie = (Array.isArray(cookieHeader) ? cookieHeader : [cookieHeader])
    .filter(Boolean).map((value) => String(value).split(';')[0]).join('; ');
  const csrfToken = setup.json().csrfToken;
  assert.ok(cookie.includes('squirrel_session='));
  assert.ok(csrfToken);
  return {
    session: { cookie, csrfToken, setCookie: String(setCookie ?? '') },
    dbPath,
    rawInject,
    close: () => server.close(),
    inject(options) {
      const request = typeof options === 'string' ? { method: 'GET', url: options } : options;
      return rawInject({
        ...request,
        headers: { ...(request.headers ?? {}), cookie, 'x-csrf-token': csrfToken },
      });
    },
  };
}

test('only warehouse editors can issue a confirmation, and unissued cancelled orders stay unconfirmed',async t=>{
  const app=await createApp(t);
  const [order]=(await app.inject('/api/v1/orders')).json();
  const url='/api/v1/orders/'+order.id+'/confirmation';
  const credentials={username:'reader-confirm',password:'Confirm-reader-1234'};
  const created=await app.inject({method:'POST',url:'/api/v1/users',payload:{...credentials,role:'viewer',displayName:'Reader',
    warehouseGrants:[{warehouseId:order.warehouseId,accessLevel:'view'}]}});
  assert.equal(created.statusCode,201,created.body);
  const login=await app.rawInject({method:'POST',url:'/api/v1/auth/login',payload:credentials});
  const headers={cookie:String(login.headers['set-cookie']).split(';')[0],'x-csrf-token':login.json().csrfToken};
  assert.equal((await app.rawInject({method:'POST',url,headers,payload:{locale:'en'}})).statusCode,403);
  assert.deepEqual((await app.rawInject({url,headers})).json(),{document:null});
  const db=new DatabaseSync(app.dbPath);
  try{
    db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(order.id);
    assert.equal((await app.inject({method:'POST',url,payload:{locale:'de'}})).statusCode,409);
    assert.equal(db.prepare("SELECT count(*) n FROM order_confirmations").get().n,0);
    db.prepare("UPDATE orders SET status='reserved' WHERE id=?").run(order.id);
    db.prepare('UPDATE order_lines SET tax_rate_bps=NULL WHERE order_id=?').run(order.id);
    const issued=await app.inject({method:'POST',url,payload:{locale:'en'}});
    assert.equal(issued.statusCode,200,issued.body);
    assert.equal(issued.json().document.totals,null);
    assert.deepEqual((await app.rawInject({url,headers})).json(),issued.json());
  }finally{db.close();}
});

test('order confirmations freeze order data, number and language across concurrent retries and cancellation',async t=>{
  const app=await createApp(t);
  const [order]=(await app.inject('/api/v1/orders')).json();
  const url='/api/v1/orders/'+order.id+'/confirmation';
  const issue=locale=>app.inject({method:'POST',url,payload:{locale}});
  assert.deepEqual((await app.inject(url)).json(),{document:null});
  assert.equal((await issue('unsupported')).statusCode,400);
  const responses=await Promise.all([issue('de'),issue('en')]);
  for(const response of responses)assert.equal(response.statusCode,200,response.body);
  assert.deepEqual(responses[0].json(),responses[1].json());
  const {document}=responses[0].json();
  assert.match(document.documentNumber,/^AB-\d{4}-[A-F0-9-]{36}$/);
  assert.equal(document.customer,order.customerName);
  assert.equal(document.orderNumber,order.orderNumber);
  assert.equal(document.lines.length,order.lines.length);
  const db=new DatabaseSync(app.dbPath);
  try{
    db.prepare("UPDATE products SET name='Changed after issue' WHERE id=?").run(order.lines[0].productId);
    db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(order.id);
    assert.deepEqual((await issue('en')).json(),{document});
    assert.deepEqual((await app.inject(url)).json(),{document});
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='order.confirmation.issued'").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM order_confirmations").get().n,1);
  }finally{db.close();}
});

test('messages isolate direct mail, admin announcements and explicit confirmations',async t=>{
  const app=await createApp(t);
  const admin={cookie:app.session.cookie,'x-csrf-token':app.session.csrfToken};
  async function add(username,role){
    const credentials={username,password:'Local-test-pass-42'};
    const response=await app.inject({method:'POST',url:'/api/v1/users',payload:{...credentials,displayName:username,role,
      warehouseGrants:[{warehouseId:'warehouse-main',accessLevel:'view'}]}});
    assert.equal(response.statusCode,201,response.body);
    const login=await app.rawInject({method:'POST',url:'/api/v1/auth/login',payload:credentials});
    return {id:response.json().id,headers:{cookie:String(login.headers['set-cookie']).split(';')[0],'x-csrf-token':login.json().csrfToken}};
  }
  const manager=await add('mail-manager','warehouse_manager'),reader=await add('mail-reader','viewer');
  await checkMessages(app.rawInject,admin,manager.headers,reader.headers,manager.id,reader.id);
  const late=await add('later','operator');
  assert.deepEqual((await app.rawInject({url:'/api/v1/messages',headers:late.headers})).json(),[]);
  assert.equal((await app.inject({method:'PATCH',url:'/api/v1/users/'+late.id,payload:{active:false}})).statusCode,200);
  const people=await app.inject('/api/v1/messages/recipients');
  assert.equal(people.json().some(user=>user.id===late.id),false);
  const payload={key:crypto.randomUUID(),text:'Inactive',kind:'emergency',confirmation:true,audience:'selected',recipients:[manager.id,late.id]};
  assert.equal((await app.inject({method:'POST',url:'/api/v1/messages/broadcast',payload})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/v1/messages/direct',payload:{key:crypto.randomUUID(),text:'Inactive',recipient:late.id}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/v1/messages/broadcast',payload:{...payload,audience:'all'}})).statusCode,400);
  const db=new DatabaseSync(app.dbPath,{readOnly:true});
  try{
    const log=db.prepare("SELECT * FROM audit_log WHERE action='messages.broadcast'").all();
    assert.equal(log.length,2);
    assert.doesNotMatch(JSON.stringify(log),/East maintenance|Team news|Private message/);
  }finally{db.close();}
});

test('context notes preserve scope, reject lost updates and audit revisions without copying text',async t=>{
  const app=await createApp(t);
  const rows=async()=> (await app.inject('/api/v1/inventory')).json();
  const r=(await rows()).find(r=>r.lots.length);
  const write=(target,id,text,version=0)=>app.inject({method:'PUT',url:'/api/v1/inventory/note',payload:{target,id,text,version}});
  assert.equal((await write('product',r.productId,'x'.repeat(1001))).statusCode,400);
  assert.equal((await write('location','missing','text')).statusCode,404);
  assert.equal((await write('users',r.productId,'text')).statusCode,400);
  for(const [target,id] of [['product',r.productId],['lot',r.lots[0].id],['location',r.locationId]]){
    const text='Note for '+target;
    const response=await write(target,id,'  '+text+'  ');
    assert.equal(response.statusCode,200,response.body);
    const saved=response.json();
    assert.ok(saved.author && Date.parse(saved.updatedAt));
    assert.equal(saved.text,text);
    assert.equal(saved.version,1);
    assert.deepEqual((await write(target,id,text,1)).json(),saved);
    assert.equal((await write(target,id,'conflict')).statusCode,409);
  }
  for(const row of await rows()){
    assert.equal(row.productNote?.text,row.productId===r.productId?'Note for product':undefined);
    assert.equal(row.locationNote?.text,row.locationId===r.locationId?'Note for location':undefined);
    for(const lot of row.lots) assert.equal(lot.note?.text,lot.id===r.lots[0].id?'Note for lot':undefined);
  }
  assert.equal((await write('product',r.productId,'',1)).json().version,2);
  assert.equal((await write('product',r.productId,'overwrite')).statusCode,409);
  const db=new DatabaseSync(app.dbPath,{readOnly:true});
  try{
    const events=db.prepare("SELECT * FROM audit_log WHERE action='catalog.note.update'").all();
    assert.equal(events.length,4);
    assert.doesNotMatch(JSON.stringify(events),/Note for/);
  }finally{db.close();}
});

test('receiving queue tracks split receipts without sending notes or changing stock',async t=>{
  const app=await createApp(t);
  const warehouse=(await app.inject('/api/v1/warehouses')).json().find(w=>w.id==='warehouse-main').code;
  const ask=async(message,locale='en')=>{
    const r=await app.inject({method:'POST',url:'/api/v1/brain/assist',payload:{message,locale,localOnly:true}});
    assert.equal(r.statusCode,200,r.body);
    assert.equal(r.json().providerId,'squirrel-local');
    return r.json();
  };
  const queue=async()=>{
    const r=await app.inject({method:'POST',url:'/api/v1/agent/invoke',
      payload:{version:1,tool:'receiving.queue',arguments:{warehouseCode:warehouse}}});
    assert.equal(r.statusCode,200,r.body);
    return r.json().result;
  };
  const receipt=await post(app,'/api/v1/receipts',{sku:'MOSS-001',locationId:'loc-receiving',quantity:'6',lotCode:'QUEUE-001'},'queue-receipt');
  assert.equal(receipt.statusCode,201,receipt.body);
  const first=await ask('Offene Wareneingänge Lager '+warehouse,'de');
  assert.deepEqual(first.usedTools,['receiving.queue']);
  assert.match(first.answer,/Prüfung ausstehend · 1/);
  assert.match(first.answer,/MOSS-001 \/ QUEUE-001 \/ 6/);
  const ambiguous=await ask('Receiving queue warehouse A or B');
  assert.deepEqual(ambiguous.usedTools,[]);
  assert.doesNotMatch(ambiguous.answer,/QUEUE-001/);
  assert.deepEqual((await queue()).map(g=>g.count),[1,0,0,0]);
  const split=await post(app,'/api/v1/quality-inspections/'+receipt.json().qualityInspectionId+'/inspect',{
    acceptedQuantity:'3',heldQuantity:'2',rejectedQuantity:'1',quarantineLocationId:'loc-quarantine',reason:'Private inspection notes',
  },'queue-inspect');
  assert.equal(split.statusCode,201,split.body);
  const after=await queue();
  assert.deepEqual(after.map(g=>g.count),[0,1,1,1]);
  assert.deepEqual(after.flatMap(g=>g.items.map(i=>i.quantity)),['2','1','3']);
  const summary=await ask('Open receiving tasks');
  assert.match(summary.answer,/Awaiting putaway · 1/);
  assert.doesNotMatch(summary.answer,/Private inspection notes|loc-receiving/);
  assert.deepEqual(await queue(),after);
  for(let i=1;i<=101;i++){
    const r=await post(app,'/api/v1/receipts',{sku:'MOSS-001',locationId:'loc-receiving',quantity:'1',lotCode:'PAGE-'+i},'queue-page-'+i);
    assert.equal(r.statusCode,201,r.body);
  }
  const pageOne=await queue();
  assert.deepEqual(pageOne.map(g=>g.count),[101,1,1,1]);
  assert.equal(pageOne[0].items.length,5);
  const pageTwo=await ask('Offene Wareneingänge Lager '+warehouse+' Seite 2','de');
  assert.match(pageTwo.answer,/Seite 2 \/ 21/);
  assert.match(pageTwo.answer,/Prüfung ausstehend · 101/);
  const secondLots=pageTwo.answer.match(/PAGE-\d+/g);
  assert.equal(secondLots.length,5);
  assert.ok(pageOne[0].items.every(item=>!secondLots.includes(item.lot)));
  assert.doesNotMatch(pageTwo.answer,/QUEUE-001/);
  assert.equal((await ask('Receiving queue page 21')).answer.match(/PAGE-\d+/g).length,1);
  assert.deepEqual((await ask('Receiving queue page 0')).usedTools,[]);
  const load=async path=>{
    const r=await app.inject('/api/v1/'+path);
    assert.equal(r.statusCode,200,r.body);
    return r.json();
  };
  const recent=await load('quality-inspections');
  assert.equal(recent.length,100);
  assert.ok(!recent.some(row=>row.lotCode==='QUEUE-001'));
  const seen=new Set();
  for(let page=1;page<=5;page++){
    const result=await load('quality-inspections?page='+page+'&openOnly=true');
    assert.equal(result.page,page);
    assert.equal(result.hasMore,page<5);
    assert.equal(result.items.length,page===5?2:25);
    for(const row of result.items)seen.add(row.id);
  }
  assert.equal(seen.size,102);
  assert.ok(seen.has(receipt.json().qualityInspectionId));
  for(const name of ['quality-inspections','putaway-tasks']){
    const result=await load(name+'?page=1&lotCode=QUEUE-001&openOnly=true');
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].lotCode,'QUEUE-001');
    assert.equal(result.hasMore,false);
    assert.deepEqual((await load(name+'?page=1&lotCode=QUEUE')).items,[]);
    for(const query of ['page=0','page=1&page=2','page=1&openOnly=maybe','page=1&lotCode=','page=1&warehouseId=other']){
      assert.equal((await app.inject('/api/v1/'+name+'?'+query)).statusCode,400);
    }
  }
});

test('Brain handling markers stay local and require explicit, versioned confirmation',async t=>{
  const app=await createApp(t);
  const read=async()=> (await app.inject('/api/v1/inventory')).json().find(r=>r.sku==='MOSS-001'&&r.lots.length);
  const lot=(await read()).lots[0];
  const ask=async(message,locale='en')=>{
    const response=await app.inject({method:'POST',url:'/api/v1/brain/assist',payload:{message,locale,localOnly:true}});
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.json().providerId,'squirrel-local');
    return response.json().handlingProposal;
  };
  for(const text of ['Mark SKU MOSS-001 as fragile and corrosive','Mark SKU MOSS-001 as constructor',
    'Markiere SKU MOSS-001 nicht als zerbrechlich','Mark SKU MOSS-001 lot missing as fragile',
    'Mark SKU moss-001 as fragile','Remove fragile from SKU MOSS-001'])assert.equal(await ask(text),undefined);
  const message='Markiere SKU MOSS-001 Charge '+lot.lotCode+' als zerbrechlich';
  const draft=await ask(message,'de');
  assert.equal(draft.lotId,lot.id);
  assert.deepEqual(draft.markers,['fragile']);
  assert.deepEqual((await read()).lots[0].markers,[]);
  const save=()=>app.inject({method:'PUT',url:'/api/v1/products/'+draft.productId+'/handling',
    payload:{lotId:draft.lotId,markerVersion:draft.expectedVersion,markers:draft.markers}});
  assert.equal((await save()).statusCode,200);
  assert.equal((await save()).statusCode,409);
  assert.equal(await ask(message,'de'),undefined);
  assert.deepEqual((await read()).markers,[]);
  assert.deepEqual((await ask('Remove fragile from SKU MOSS-001 lot '+lot.lotCode)).markers,[]);
  assert.deepEqual((await read()).lots[0].markers,['fragile']);
});

test('handling markers are versioned separately on products and lots, audited and scoped',async t=>{
  const app=await createApp(t);
  const read=async()=> (await app.inject('/api/v1/inventory')).json();
  const row=(await read()).find(r=>r.sku==='MOSS-001' && r.lots.length);
  const lot=row.lots[0];
  const write=(payload,id=row.productId)=>app.inject({method:'PUT',url:'/api/v1/products/'+id+'/handling',payload});
  assert.deepEqual(row.markers,[]);
  assert.deepEqual(lot.markers,[]);
  const product={markers:['fragile'],markerVersion:1};
  const batch={markers:['radioactive','corrosive'],markerVersion:1,lotId:lot.id};
  assert.equal((await write(batch,'product-soil')).statusCode,404);
  for(const markers of [['unknown'],['fragile','fragile']]){
    assert.equal((await write({...product,markers})).statusCode,400);
  }
  assert.deepEqual((await write(product)).json(),{markers:['fragile'],markerVersion:2});
  assert.deepEqual((await write(batch)).json(),{markers:['corrosive','radioactive'],markerVersion:2});
  assert.equal((await write({...batch,markers:[]})).statusCode,409);
  const marked=(await read()).filter(r=>r.sku===row.sku && r.lots.some(l=>l.id===lot.id));
  assert.equal(marked.length,2);
  const ask=async(message,locale='de',prompt)=>{
    const r=await app.inject({method:'POST',url:'/api/v1/brain/assist',
      payload:{message,locale,localOnly:true,history:prompt?[{role:'assistant',content:prompt}]:[]}});
    assert.equal(r.statusCode,200,r.body);
    assert.equal(r.json().providerId,'squirrel-local');
    assert.deepEqual(r.json().usedTools,['inventory.handling']);
    return r.json().answer;
  };
  const answer=await ask('Gefahrenmarker für SKU MOSS-001');
  assert.match(answer,/Artikel · Zerbrechlich/);
  assert.match(answer,/Sichtbare Chargen · 1/);
  assert.equal(answer.split('Ätzend, Radioaktiv').length,2);
  const prompt=await ask('Marker Artikel 0');
  assert.match(prompt,/Welche Markierungen/);
  const choice=prompt.match(/(\d)\) MOSS-001/)[1];
  assert.equal(await ask(choice,'de',prompt),answer);
  assert.equal(await ask(choice,'de',prompt.replace('MOSS-001','FAKE-001')),prompt);
  assert.match(await ask('Handling markers for SKU MOSS-001','en'),/Product · Fragile[\s\S]*Corrosive, Radioactive/);
  for(const r of marked){
    assert.deepEqual(r.markers,['fragile']);
    assert.deepEqual(r.lots[0].markers,['corrosive','radioactive']);
  }
  assert.deepEqual((await write({...batch,markerVersion:2,markers:[]})).json(),{markers:[],markerVersion:3});
  assert.match(await ask('Marker SKU MOSS-001'),/Keine Chargenmarkierungen/);
  assert.deepEqual((await write({...product,markerVersion:2})).json(),{markers:['fragile'],markerVersion:2});
  const db=new DatabaseSync(app.dbPath,{readOnly:true});
  try{
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='catalog.handling.update'").get().n,3);
  }finally{db.close();}
});

test('tenant provisioning is disabled by default and creates an isolated tenant with its first admin when allowlisted', async (t) => {
  const disabled = await createApp(t, { tenantProvisionerTenantIds: [] });
  const disabledStatus = await disabled.inject('/api/v1/admin/tenants/provisioning');
  assert.deepEqual(disabledStatus.json(), { enabled: false });
  const denied = await disabled.inject({
    method: 'POST', url: '/api/v1/admin/tenants',
    payload: {
      tenantId: 'squirrel-provision-disabled', name: 'Disabled Workspace',
      adminUsername: 'owner', adminDisplayName: 'Workspace Owner', adminPassword: 'Provision-pass-42',
    },
  });
  assert.equal(denied.statusCode, 403);

  const enabled = await createApp(t, { tenantProvisionerTenantIds: [DEMO_TENANT_ID] });
  const enabledStatus = await enabled.inject('/api/v1/admin/tenants/provisioning');
  assert.deepEqual(enabledStatus.json(), { enabled: true });
  const created = await enabled.inject({
    method: 'POST', url: '/api/v1/admin/tenants',
    payload: {
      tenantId: 'squirrel-provision-test', name: 'Provisioned Workspace', locale: 'de', timezone: 'Europe/Berlin',
      adminUsername: 'owner', adminDisplayName: 'Workspace Owner', adminPassword: 'Provision-pass-42',
    },
  });
  assert.equal(created.statusCode, 201);
  assert.deepEqual(created.json(), { tenantId: 'squirrel-provision-test', name: 'Provisioned Workspace', adminUsername: 'owner' });

  const login = await enabled.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { tenantId: 'squirrel-provision-test', username: 'owner', password: 'Provision-pass-42' },
  });
  assert.equal(login.statusCode, 200);
  const cookie = String(login.headers['set-cookie']).split(';')[0];
  const me = await enabled.rawInject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().tenantId, 'squirrel-provision-test');
  assert.ok(Date.parse(me.json().expiresAt)>Date.now());
  assert.equal(me.json().expiresAt,login.json().expiresAt);
  assert.equal(me.json().user.role, 'admin');
  const layout = await enabled.rawInject({ method: 'GET', url: '/api/v1/dashboard/layout', headers: { cookie } });
  assert.equal(layout.statusCode, 200);
});

test('tenant provisioning rolls back the tenant, first admin, dashboard state and earlier audit event on failure', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-tenant-provision-rollback-'));
  const db = createDatabase(join(dir, 'tenant.sqlite'));
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const auditEvents = {
    async append(event) {
      if (event.action === 'tenant.bootstrap') throw new Error('forced audit failure');
      appendAuditEvent(db, event);
    },
  };
  const repository = new SqliteTenantProvisioningRepository(db, auditEvents, (tenantId) => {
    db.prepare('INSERT INTO dashboard_layout_state (tenant_id, current_version, published_revision_id, draft_revision_id, updated_at) VALUES (?, 0, NULL, NULL, ?)')
      .run(tenantId, new Date().toISOString());
  });

  db.prepare(`INSERT INTO user_accounts
    (id, tenant_id, username, username_key, display_name, password_hash, role, active, created_at)
    VALUES ('test-actor', ?, 'source', 'source', 'Source Admin', 'test-hash', 'admin', 1, ?)`)
    .run(DEMO_TENANT_ID, new Date().toISOString());
  await assert.rejects(repository.createTenant({ actorTenantId: DEMO_TENANT_ID, actorId: 'test-actor' }, {
    tenantId: 'squirrel-provision-rollback', name: 'Rollback Workspace', locale: 'en', timezone: 'Europe/Berlin',
    admin: { id: 'initial-admin-id', username: 'owner', usernameKey: 'owner', displayName: 'Owner', passwordHash: 'test-hash' },
  }), /forced audit failure/);
  assert.equal(db.prepare('SELECT id FROM tenants WHERE id = ?').get('squirrel-provision-rollback'), undefined);
  assert.equal(db.prepare('SELECT id FROM user_accounts WHERE id = ?').get('initial-admin-id'), undefined);
  assert.equal(db.prepare('SELECT tenant_id FROM dashboard_layout_state WHERE tenant_id = ?').get('squirrel-provision-rollback'), undefined);
  assert.equal(db.prepare("SELECT id FROM audit_log WHERE action = 'tenant.provision' AND resource_id = ?").get('squirrel-provision-rollback'), undefined);
});

test('API rejects unapproved Host and Origin values while allowing local and explicitly configured origins', async (t) => {
  const app = await createApp(t);
  const hostileHost = await app.rawInject({ url: '/api/v1/health', headers: { host: 'attacker.example' } });
  assert.equal(hostileHost.statusCode, 403);
  assert.equal(hostileHost.json().error.code, 'HOST_NOT_ALLOWED');

  const mismatchedOrigin = await app.rawInject({
    url: '/api/v1/auth/me',
    headers: { cookie: app.session.cookie, origin: 'https://attacker.example' },
  });
  assert.equal(mismatchedOrigin.statusCode, 403);
  assert.equal(mismatchedOrigin.json().error.code, 'ORIGIN_NOT_ALLOWED');

  const sameOrigin = await app.rawInject({
    url: '/api/v1/auth/me',
    headers: { cookie: app.session.cookie, origin: 'http://localhost' },
  });
  assert.equal(sameOrigin.statusCode, 200);
  const mismatchedScheme = await app.rawInject({
    url: '/api/v1/auth/me',
    headers: { cookie: app.session.cookie, origin: 'https://localhost' },
  });
  assert.equal(mismatchedScheme.statusCode, 403);
  assert.equal(mismatchedScheme.json().error.code, 'ORIGIN_NOT_ALLOWED');

  const configured = await createApp(t, {
    allowedHostnames: ['localhost'],
    allowedOrigins: ['https://app.example.test'],
  });
  assert.match(configured.session.setCookie, /;\s*Secure(?:;|$)/i);
  const login = await configured.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    headers: { origin: 'https://app.example.test', 'x-forwarded-proto': 'http' },
    payload: { username: 'admin', password: 'Local-test-pass-42' },
  });
  assert.equal(login.statusCode, 200);
  assert.match(login.headers['set-cookie'], /;\s*Secure(?:;|$)/i);
  const explicitlyAllowed = await configured.rawInject({
    url: '/api/v1/auth/me',
    headers: { cookie: configured.session.cookie, origin: 'https://app.example.test' },
  });
  assert.equal(explicitlyAllowed.statusCode, 200);
});

test('first-admin bootstrap is rejected on an exposed host', async (t) => {
  const app = await createApp(t, { allowedHostnames: ['localhost', 'app.example.test'] });
  const db = new DatabaseSync(app.dbPath);
  db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)')
    .run('exposed-bootstrap-test', 'Exposed Bootstrap Test', new Date().toISOString());
  db.close();

  const response = await app.rawInject({
    method: 'POST',
    url: '/api/v1/auth/bootstrap',
    headers: { host: 'app.example.test' },
    payload: {
      tenantId: 'exposed-bootstrap-test', username: 'owner', displayName: 'Owner', password: 'Local-test-pass-42',
    },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, 'BOOTSTRAP_LOCAL_ONLY');
});

test('a remote peer cannot bootstrap by spoofing a loopback Host header', async (t) => {
  const app = await createApp(t);
  const db = new DatabaseSync(app.dbPath);
  db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)')
    .run('remote-bootstrap-test', 'Remote Bootstrap Test', new Date().toISOString());
  db.close();

  const response = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/bootstrap', remoteAddress: '203.0.113.10',
    headers: { host: 'localhost' },
    payload: {
      tenantId: 'remote-bootstrap-test', username: 'owner', displayName: 'Owner', password: 'Local-test-pass-42',
    },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, 'BOOTSTRAP_LOCAL_ONLY');
});

test('container bootstrap requires its operator token while health remains available without one', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-container-bootstrap-'));
  const fixture_token = 'fixture-token-0123456789abcdef0123456789abcdef';
  const server = buildServer({ dbPath: join(dir, 'test.sqlite'), logger: false, containerMode: true, bootstrapToken: fixture_token });
  let noTokenServer;
  t.after(async () => {
    await server.close();
    if (noTokenServer) await noTokenServer.close();
    await rm(dir, { recursive: true, force: true });
  });

  const health = await server.inject('/api/v1/health');
  assert.equal(health.statusCode, 200);
  const status = await server.inject('/api/v1/auth/status');
  assert.equal(status.statusCode, 200);
  assert.equal(status.json().bootstrapRequired, true);
  assert.equal(status.json().bootstrapTokenRequired, true);
  assert.equal(JSON.stringify(status.json()).includes(fixture_token), false);

  const withoutToken = await server.inject({
    method: 'POST', url: '/api/v1/auth/bootstrap',
    payload: { username: 'admin', displayName: 'Demo Admin', password: 'Local-test-pass-42' },
  });
  assert.equal(withoutToken.statusCode, 403);
  assert.equal(withoutToken.json().error.code, 'BOOTSTRAP_TOKEN_INVALID');

  const withToken = await server.inject({
    method: 'POST', url: '/api/v1/auth/bootstrap', remoteAddress: '172.20.0.1',
    headers: { host: 'localhost' },
    payload: { username: 'admin', displayName: 'Demo Admin', password: 'Local-test-pass-42', bootstrapToken: fixture_token },
  });
  assert.equal(withToken.statusCode, 201);
  assert.equal(JSON.stringify(withToken.json()).includes(fixture_token), false);
  assert.equal(JSON.stringify(withToken.headers).includes(fixture_token), false);

  noTokenServer = buildServer({ dbPath: join(dir, 'missing-token.sqlite'), logger: false, containerMode: true });
  const noTokenHealth = await noTokenServer.inject('/api/v1/health');
  assert.equal(noTokenHealth.statusCode, 200);
  const noTokenStatus = await noTokenServer.inject('/api/v1/auth/status');
  assert.equal(noTokenStatus.json().bootstrapTokenRequired, true);
  const disabledBootstrap = await noTokenServer.inject({
    method: 'POST', url: '/api/v1/auth/bootstrap',
    payload: { username: 'admin', displayName: 'Demo Admin', password: 'Local-test-pass-42' },
  });
  assert.equal(disabledBootstrap.statusCode, 403);
  assert.equal(disabledBootstrap.json().error.code, 'BOOTSTRAP_TOKEN_INVALID');
});

test('API responses carry a restrictive browser security-header baseline', async (t) => {
  const app = await createApp(t);
  const response = await app.rawInject({ url: '/api/v1/health' });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-security-policy'], /default-src 'self'/);
  assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(response.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['x-frame-options'], 'DENY');
  assert.equal(response.headers['permissions-policy'], 'camera=(self), geolocation=(), microphone=()');
  assert.equal(response.headers['strict-transport-security'], undefined);
});

test('one API instance resolves tenant-scoped sessions and isolates tenant data APIs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-tenant-'));
  const dbPath = join(dir, 'tenant.sqlite');
  const tenantId = 'leafypaw-isolated-test';
  const setupDb = createDatabase(dbPath);
  setupDb.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)')
    .run(tenantId, 'Isolated Test Tenant', new Date().toISOString());
  setupDb.close();

  const server = buildServer({ dbPath, logger: false });
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const tenantStatus = await server.inject({ method: 'GET', url: `/api/v1/auth/status?tenantId=${tenantId}` });
  assert.equal(tenantStatus.statusCode, 200);
  assert.deepEqual(tenantStatus.json(), { tenantId, bootstrapRequired: true, bootstrapTokenRequired: false });
  const unknownTenant = await server.inject({ method: 'GET', url: '/api/v1/auth/status?tenantId=missing-tenant' });
  assert.equal(unknownTenant.statusCode, 404);

  const tenantSetup = await server.inject({
    method: 'POST',
    url: '/api/v1/auth/bootstrap',
    payload: { tenantId, username: 'admin', displayName: 'Isolated Admin', password: 'Local-test-pass-42' },
  });
  assert.equal(tenantSetup.statusCode, 201);
  const tenantCookieHeader = tenantSetup.headers['set-cookie'];
  const tenantCookie = (Array.isArray(tenantCookieHeader) ? tenantCookieHeader : [tenantCookieHeader])
    .filter(Boolean).map((value) => String(value).split(';')[0]).join('; ');
  const demoSetup = await server.inject({
    method: 'POST',
    url: '/api/v1/auth/bootstrap',
    payload: { username: 'admin', displayName: 'Demo Admin', password: 'Local-test-pass-42' },
  });
  assert.equal(demoSetup.statusCode, 201);
  const demoCookie = String(demoSetup.headers['set-cookie']).split(';')[0];

  const demoMail={cookie:demoCookie,'x-csrf-token':demoSetup.json().csrfToken};
  const foreignMail={cookie:tenantCookie,'x-csrf-token':tenantSetup.json().csrfToken};
  const key=crypto.randomUUID();
  const cross=await server.inject({method:'POST',url:'/api/v1/messages/direct',headers:demoMail,
    payload:{key,text:'Should never arrive',recipient:tenantSetup.json().user.id}});
  assert.equal(cross.statusCode,400);
  const local=await server.inject({method:'POST',url:'/api/v1/messages/broadcast',headers:demoMail,
    payload:{key,text:'Local only',kind:'emergency',confirmation:true,audience:'all',recipients:[]}});
  assert.equal(local.statusCode,200,local.body);
  assert.deepEqual((await server.inject({url:'/api/v1/messages',headers:foreignMail})).json(),[]);
  assert.equal((await server.inject({url:'/api/v1/messages/'+local.json().id+'/receipts',headers:foreignMail})).statusCode,404);
  assert.equal((await server.inject({method:'PUT',url:'/api/v1/messages/'+local.json().id+'/read',headers:foreignMail,payload:{confirm:true}})).statusCode,404);

  const tenantScopedReadPaths = [
    '/api/v1/products', '/api/v1/warehouses', '/api/v1/locations', '/api/v1/customers',
    '/api/v1/suppliers', '/api/v1/purchase-orders', '/api/v1/quality-inspections',
    '/api/v1/putaway-tasks', '/api/v1/cycle-count-adjustments',
    '/api/v1/warehouse-access-requests', '/api/v1/workflows', '/api/v1/workflow-runs',
    '/api/v1/workflow-approvals', '/api/v1/workflow-notifications',
    '/api/v1/outbox/dead-letters', '/api/v1/background-jobs/dead-letters',
    '/api/v1/bridge/connector-runs/dead-letters', '/api/v1/bridge/connector-runs/outcome-unknown',
    '/api/v1/bridge/connector-staging/batches',
  ];
  const [health, tenantInventory, demoInventory, tenantOrders, tenantDashboard, demoDashboard, tenantLayout, tenantMe, demoMe, tenantUsers, demoUsers, tenantScopedReads, demoProducts] = await Promise.all([
    server.inject({ method: 'GET', url: '/api/v1/health' }),
    server.inject({ method: 'GET', url: '/api/v1/inventory', headers: { cookie: tenantCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/inventory', headers: { cookie: demoCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/orders', headers: { cookie: tenantCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/dashboard', headers: { cookie: tenantCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/dashboard', headers: { cookie: demoCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/dashboard/layout', headers: { cookie: tenantCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: tenantCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: demoCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/users', headers: { cookie: tenantCookie } }),
    server.inject({ method: 'GET', url: '/api/v1/users', headers: { cookie: demoCookie } }),
    Promise.all(tenantScopedReadPaths.map((url) => server.inject({ method: 'GET', url, headers: { cookie: tenantCookie } }))),
    server.inject({ method: 'GET', url: '/api/v1/products', headers: { cookie: demoCookie } }),
  ]);
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().mode, 'tenant-scoped-local-sqlite');
  assert.equal(tenantInventory.statusCode, 200);
  assert.deepEqual(tenantInventory.json(), []);
  assert.equal(demoInventory.statusCode, 200);
  assert.ok(demoInventory.json().length > 0);
  assert.equal(tenantOrders.statusCode, 200);
  assert.deepEqual(tenantOrders.json(), []);
  assert.equal(tenantDashboard.statusCode, 200);
  assert.equal(tenantDashboard.json().productCount, 0);
  assert.equal(tenantDashboard.json().warehouseCount, 0);
  assert.ok(demoDashboard.json().productCount > 0);
  assert.equal(tenantLayout.statusCode, 200);
  assert.equal(tenantMe.json().tenantId, tenantId);
  assert.equal(demoMe.json().tenantId, 'demo-leafypaw');
  assert.deepEqual(tenantUsers.json().map((user) => user.displayName), ['Isolated Admin']);
  assert.deepEqual(demoUsers.json().map((user) => user.displayName), ['Demo Admin']);
  assert.ok(demoProducts.json().length > 0);
  for (const [index, response] of tenantScopedReads.entries()) {
    assert.equal(response.statusCode, 200, `${tenantScopedReadPaths[index]}: ${response.body}`);
    assert.deepEqual(response.json(), [], `${tenantScopedReadPaths[index]} crossed tenant scope`);
  }
  const foreignProduct = demoProducts.json()[0];
  const foreignProductUpdate = await server.inject({
    method: 'PATCH',
    url: `/api/v1/products/${foreignProduct.id}`,
    headers: { cookie: tenantCookie, 'x-csrf-token': tenantSetup.json().csrfToken },
    payload: { version: foreignProduct.version ?? 1, name: 'Must not cross tenant boundary' },
  });
  assert.equal(foreignProductUpdate.statusCode, 404, JSON.stringify(foreignProductUpdate.json()));
  const savedLayout = await server.inject({
    method: 'PUT',
    url: '/api/v1/dashboard/layout',
    headers: { cookie: tenantCookie, 'x-csrf-token': tenantSetup.json().csrfToken },
    payload: { expectedVersion: 0, layout: { ...tenantLayout.json().layout, widgets: [] } },
  });
  assert.equal(savedLayout.statusCode, 201, JSON.stringify(savedLayout.json()));

  const checkDb = new DatabaseSync(dbPath);
  try {
    assert.ok(Number(checkDb.prepare('SELECT COUNT(*) AS count FROM products WHERE tenant_id = ?').get('demo-leafypaw').count) > 0);
    assert.equal(Number(checkDb.prepare('SELECT COUNT(*) AS count FROM products WHERE tenant_id = ?').get(tenantId).count), 0);
    assert.equal(checkDb.prepare('SELECT tenant_id FROM user_accounts WHERE tenant_id = ? AND username_key = ?').get(tenantId, 'admin').tenant_id, tenantId);
    assert.deepEqual(checkDb.prepare(`SELECT tenant_id FROM audit_log WHERE action = 'dashboard.layout.draft.save'`).all().map((row) => row.tenant_id), [tenantId]);
  } finally {
    checkDb.close();
  }
});

test('SQLite listener rejects network binds except explicit loopback-published container mode', () => {
  assert.doesNotThrow(() => assertSafeBindConfiguration('127.0.0.1', false));
  assert.doesNotThrow(() => assertSafeBindConfiguration('::1', false));
  assert.throws(() => assertSafeBindConfiguration('0.0.0.0', false), /SQUIRREL_CONTAINER_MODE/);
  assert.doesNotThrow(() => assertSafeBindConfiguration('0.0.0.0', true));
  assert.throws(() => assertSafeBindConfiguration('192.168.1.10', true), /localhost/);
});

async function post(app, url, payload, key) {
  const body = { ...payload };
  if (!Object.hasOwn(body, 'locationScanCode') || !Object.hasOwn(body, 'sourceLocationScanCode')
    || !Object.hasOwn(body, 'locationScans')) {
    const db = new DatabaseSync(app.dbPath);
    try {
      const locationCode = (locationId) => typeof locationId === 'string'
        ? db.prepare('SELECT code FROM locations WHERE tenant_id = ? AND id = ?').get('demo-leafypaw', locationId)?.code
        : null;
      const putawayId = url.match(/\/putaway-tasks\/([^/]+)\/complete$/)?.[1];
      const inspectionId = url.match(/\/quality-inspections\/([^/]+)\/(inspect|release)$/)?.[1];
      const orderId = url.match(/\/orders\/([^/]+)\/pick$/)?.[1];
      const isReceipt = url === '/api/v1/receipts' || /\/purchase-orders\/[^/]+\/lines\/[^/]+\/receive$/.test(url);
      if (isReceipt || url.endsWith('/counts')) {
        if (!Object.hasOwn(body, 'locationScanCode')) body.locationScanCode = locationCode(body.locationId);
      }
      if (url.endsWith('/counts') && !Object.hasOwn(body, 'expectedBalanceVersion')) {
        body.expectedBalanceVersion = db.prepare(`SELECT lb.version FROM lot_balances lb
          JOIN products ON products.tenant_id = lb.tenant_id AND products.id = lb.product_id
          WHERE lb.tenant_id = ? AND products.sku = ? AND lb.location_id = ? AND lb.lot_id = ?`)
          .get('demo-leafypaw', body.sku, body.locationId, body.lotId)?.version;
      }
      if (url === '/api/v1/transfers' || putawayId) {
        const sourceId = putawayId
          ? db.prepare('SELECT source_location_id FROM putaway_tasks WHERE tenant_id = ? AND id = ?').get('demo-leafypaw', putawayId)?.source_location_id
          : body.sourceLocationId;
        if (!Object.hasOwn(body, 'sourceLocationScanCode')) body.sourceLocationScanCode = locationCode(sourceId);
        if (!Object.hasOwn(body, 'locationScanCode')) body.locationScanCode = locationCode(body.destinationLocationId);
      }
      if (inspectionId) {
        const inspection = db.prepare(`SELECT receipt_location_id, quarantine_location_id FROM quality_inspections
          WHERE tenant_id = ? AND id = ?`).get('demo-leafypaw', inspectionId);
        const sourceId = url.endsWith('/inspect') ? inspection?.receipt_location_id : inspection?.quarantine_location_id;
        const destinationId = url.endsWith('/inspect') ? body.quarantineLocationId : body.receivingLocationId;
        if (!Object.hasOwn(body, 'sourceLocationScanCode')) body.sourceLocationScanCode = locationCode(sourceId);
        if (!Object.hasOwn(body, 'locationScanCode') && destinationId) body.locationScanCode = locationCode(destinationId);
      }
      if (orderId && !Object.hasOwn(body, 'locationScans')) {
        const sourceIds = db.prepare(`SELECT DISTINCT r.location_id FROM reservations r
          JOIN locations ON locations.tenant_id = r.tenant_id AND locations.id = r.location_id
          WHERE r.tenant_id = ? AND r.status = 'active' AND r.order_line_id IN
            (SELECT id FROM order_lines WHERE tenant_id = ? AND order_id = ?)
            AND locations.kind IN ('storage', 'pick-face')
            AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
            AND r.quantity_milli > COALESCE((SELECT SUM(pc.quantity_milli) FROM pick_confirmations pc
              WHERE pc.tenant_id = r.tenant_id AND pc.reservation_id = r.id), 0)`)
          .all('demo-leafypaw', 'demo-leafypaw', orderId).map((row) => row.location_id);
        const destination = db.prepare(`SELECT id FROM locations WHERE tenant_id = ? AND warehouse_id =
            (SELECT warehouse_id FROM orders WHERE tenant_id = ? AND id = ?) AND kind = 'shipping' AND active = 1
            AND NOT EXISTS (SELECT 1 FROM locations child WHERE child.tenant_id = locations.tenant_id AND child.parent_id = locations.id)
          ORDER BY code LIMIT 1`).get('demo-leafypaw', 'demo-leafypaw', orderId)?.id;
        const scanIds = [...new Set([...sourceIds, destination].filter((id) => typeof id === 'string'))];
        body.locationScans = scanIds.map((locationId) => ({ locationId, locationScanCode: locationCode(locationId) }));
      }
    } finally {
      db.close();
    }
  }
  return app.inject({ method: 'POST', url, payload: body, headers: key ? { 'idempotency-key': key } : {} });
}

function inventoryRow(rows, sku, locationCode) {
  const row = rows.find((item) => item.sku === sku && item.locationCode === locationCode);
  assert.ok(row, 'missing inventory row ' + sku + ' at ' + locationCode);
  return row;
}

async function receiveAndAccept(app, { sku, quantity, lotCode, expiryDate, destinationLocationId, key }) {
  const receipt = await post(app, '/api/v1/receipts', {
    sku, locationId: 'loc-receiving', quantity, lotCode, ...(expiryDate ? { expiryDate } : {}),
  }, `${key}-receipt`);
  assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));
  const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: quantity, heldQuantity: '0', rejectedQuantity: '0', reason: 'Routine incoming inspection passed',
  }, `${key}-inspect`);
  assert.equal(inspection.statusCode, 201, JSON.stringify(inspection.json()));
  assert.equal(inspection.json().status, 'accepted');

  let transfer = null;
  if (destinationLocationId && destinationLocationId !== 'loc-receiving') {
    const tasks = await app.inject('/api/v1/putaway-tasks');
    const task = tasks.json().find((item) => item.qualityInspectionId === receipt.json().qualityInspectionId);
    assert.ok(task, 'accepted receipt should create a putaway task');
    transfer = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, { destinationLocationId, quantity }, `${key}-putaway`);
    assert.equal(transfer.statusCode, 201, JSON.stringify(transfer.json()));
  }
  return { receipt, inspection, transfer };
}

async function receiveSerialAndPutaway(app, { sku, serialNumbers, lotCode, destinationLocationId = 'loc-a01', key }) {
  const quantity = String(serialNumbers.length);
  const receipt = await post(app, '/api/v1/receipts', {
    sku, locationId: 'loc-receiving', quantity, lotCode, serialNumbers,
  }, `${key}-receipt`);
  assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));
  const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: quantity, heldQuantity: '0', rejectedQuantity: '0', acceptedSerialNumbers: serialNumbers,
    reason: 'Serial units passed incoming inspection',
  }, `${key}-inspect`);
  assert.equal(inspection.statusCode, 201, JSON.stringify(inspection.json()));
  const task = (await app.inject('/api/v1/putaway-tasks')).json()
    .find((item) => item.qualityInspectionId === receipt.json().qualityInspectionId);
  assert.ok(task, 'accepted serial receipt should create a putaway task');
  const putaway = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId, quantity, serialNumbers,
  }, `${key}-putaway`);
  assert.equal(putaway.statusCode, 201, JSON.stringify(putaway.json()));
  return { receipt, inspection, putaway };
}

function locationCodeForTest(app, locationId) {
  const db = new DatabaseSync(app.dbPath);
  try {
    return db.prepare('SELECT code FROM locations WHERE tenant_id = ? AND id = ?')
      .get('demo-leafypaw', locationId)?.code;
  } finally { db.close(); }
}

async function createOrderPackage(app, orderId, packageCode, lines, key) {
  return post(app, `/api/v1/orders/${orderId}/packages`, { packageCode, lines }, key);
}

function futureDate(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test('health and seeded inventory are available in the local demo', async (t) => {
  const app = await createApp(t);
  const health = await app.inject('/api/v1/health');
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().mode, 'tenant-scoped-local-sqlite');
  assert.equal(health.json().aiProvider, undefined);

  const inventory = await app.inject('/api/v1/inventory');
  assert.equal(inventory.statusCode, 200, JSON.stringify(inventory.json()));
  const rows = inventory.json();
  assert.equal(inventoryRow(rows, 'MOSS-001', 'A-02-01').onHand, '11');
  assert.equal(inventoryRow(rows, 'MOSS-001', 'A-02-01').reserved, '3');
  assert.equal(inventoryRow(rows, 'MOSS-001', 'A-02-01').available, '8');
});

test('replenishment suggestions account for usable stock and inbound supply across receiving states', async (t) => {
  const app = await createApp(t);
  const createdProduct = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
    sku: 'REPLENISH-01', name: 'Replenishment test item', category: 'Test goods', uom: 'each', reorderPoint: '10', safetyStock: '4', maxStock: '30',
  } });
  assert.equal(createdProduct.statusCode, 201, JSON.stringify(createdProduct.json()));
  const product = createdProduct.json();
  await receiveAndAccept(app, {
    sku: product.sku, quantity: '2', lotCode: 'REPLENISH-STOCK', destinationLocationId: 'loc-a01', key: 'replenish-stock',
  });

  const supplier = await post(app, '/api/v1/suppliers', { name: 'Replenishment supplier' }, 'replenish-supplier');
  assert.equal(supplier.statusCode, 201, JSON.stringify(supplier.json()));
  const order = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id, lines: [{ sku: product.sku, quantity: '3' }],
  }, 'replenish-order');
  assert.equal(order.statusCode, 201, JSON.stringify(order.json()));

  const recommendation = async () => {
    const dashboard = await app.inject('/api/v1/dashboard');
    assert.equal(dashboard.statusCode, 200, JSON.stringify(dashboard.json()));
    const item = dashboard.json().replenishmentSuggestions.find((candidate) => candidate.productId === product.id);
    assert.ok(item, 'the product should have a replenishment suggestion');
    return item;
  };
  assert.equal((await recommendation()).available, '2');
  assert.equal((await recommendation()).incoming, '3');
  assert.equal((await recommendation()).safetyStock, '4');
  assert.equal((await recommendation()).maxStock, '30');
  assert.equal((await recommendation()).targetQuantity, '30');
  assert.equal((await recommendation()).suggestedQuantity, '25');

  const line = order.json().lines[0];
  const receipt = await post(app, `/api/v1/purchase-orders/${order.json().id}/lines/${line.id}/receive`, {
    locationId: 'loc-receiving', quantity: '2', lotCode: 'REPLENISH-PO-LOT',
  }, 'replenish-order-receipt');
  assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));
  assert.equal((await recommendation()).incoming, '3', 'pending inspection remains part of expected inbound stock');

  const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: '2', heldQuantity: '0', rejectedQuantity: '0', reason: 'Routine quality inspection passed',
  }, 'replenish-inspection');
  assert.equal(inspection.statusCode, 201, JSON.stringify(inspection.json()));
  assert.equal((await recommendation()).incoming, '3', 'accepted goods waiting for putaway remain part of expected supply');
  assert.equal((await recommendation()).suggestedQuantity, '25');

  const tasks = await app.inject('/api/v1/putaway-tasks');
  const task = tasks.json().find((candidate) => candidate.qualityInspectionId === receipt.json().qualityInspectionId);
  assert.ok(task);
  const putaway = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-a01', quantity: '2',
  }, 'replenish-putaway');
  assert.equal(putaway.statusCode, 201, JSON.stringify(putaway.json()));
  const finalRecommendation = await recommendation();
  assert.equal(finalRecommendation.available, '4');
  assert.equal(finalRecommendation.incoming, '1');
  assert.equal(finalRecommendation.targetQuantity, '30');
  assert.equal(finalRecommendation.suggestedQuantity, '25');
});

test('scheduled reorders guard limits, stale terms, decisions and duplicate purchase approvals',async t=>{
  const app=await createApp(t);
  const db=new DatabaseSync(app.dbPath);
  try {
    const warehouseId=db.prepare("SELECT warehouse_id FROM locations WHERE kind='receiving' LIMIT 1").get().warehouse_id;
    const url='/api/v1/warehouses/'+warehouseId+'/reorder-schedule';
    const create=await app.inject({method:'POST',url:'/api/v1/products',payload:{
      sku:'R-TEST',name:'Test item',category:'Tests',uom:'each',reorderPoint:'10',safetyStock:'0',maxStock:'20'
    }});
    const product=create.json();
    const supplierId=(await post(app,'/api/v1/suppliers',{name:'Scheduled Supplier'},'scheduled-supplier')).json().id;
    const link=await app.inject({method:'PUT',url:'/api/v1/products/'+product.id+'/suppliers',payload:{
      expectedVersion:product.version,suppliers:[{supplierId,unitCost:'2.25',currencyCode:'EUR',orderMultiple:'2',
        minimumOrderQuantity:'2',leadTimeDays:4,preferred:true}]
    }});
    assert.equal(link.statusCode,200,link.body);
    assert.match(link.headers['content-type'],/^application\/json\b/);
    assert.equal(link.headers['x-content-type-options'],'nosniff');
    const save=(revision,limit,intervalMinutes=10)=>app.inject({method:'PUT',url,payload:{revision,intervalMinutes,limit}});
    const first=await save('','19');
    assert.equal(first.statusCode,200,first.body);
    const item=batch=>batch.entries.find(e=>e.productId===product.id);
    assert.equal(item(first.json()).status,'limit');
    assert.equal((await save('','20')).statusCode,409);
    const second=(await save(first.json().revision,'20')).json();
    assert.equal(item(second).status,'pending');
    const ref=batch=>({batchId:batch.batchId,productId:product.id});
    const approve=(batch,key)=>post(app,'/api/v1/purchase-orders',{
      warehouseId,supplierId,lines:[{sku:product.sku,quantity:'20'}],reorderApproval:ref(batch)
    },key);
    assert.equal((await approve(first.json(),'expired-schedule')).statusCode,409);
    const reject=await app.inject({method:'POST',url:url+'/reject',payload:ref(second)});
    assert.equal(item(reject.json()).status,'rejected');
    assert.equal((await approve(second,'rejected-order')).statusCode,409);
    const tick=async batch=>{
      const store=sqliteReorders(db);
      const due=new Date(batch.nextAt);
      assert.equal(await tickReorders(store,DEMO_TENANT_ID,new Date(due.getTime()-1)),false);
      assert.equal(await tickReorders(store,DEMO_TENANT_ID,due),true);
      assert.equal(await tickReorders(store,DEMO_TENANT_ID,due),false);
      return (await app.inject(url)).json();
    };
    const third=await tick(second);
    db.prepare('UPDATE product_suppliers SET unit_cost_minor=235 WHERE product_id=?').run(product.id);
    assert.equal((await approve(third,'old-supplier-terms')).statusCode,409);
    assert.equal(item((await app.inject(url)).json()).status,'pending');
    const fresh=await tick(third);
    assert.equal(item(fresh).unitCostMinor,'235');
    const keys=['approval-one','approval-two'];
    const results=await Promise.all(keys.map(key=>approve(fresh,key)));
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[201,409],results.map(r=>r.body).join(' '));
    const winner=results.findIndex(r=>r.statusCode===201);
    const retry=await approve(fresh,keys[winner]);
    assert.equal(retry.headers['idempotency-replayed'],'true');
    assert.equal(retry.json().id,results[winner].json().id);
    assert.equal(item((await app.inject(url)).json()).status,'approved');
    assert.equal(item(await tick(fresh)),undefined);
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='procurement.reorder.approved'").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='procurement.reorder.rejected'").get().n,1);
    const stopped=await save(fresh.revision,'20',0);
    assert.equal(stopped.json().nextAt,null);
    assert.equal(await tickReorders(sqliteReorders(db),DEMO_TENANT_ID,new Date('2099-01-01')),false);
  } finally {db.close();}
});

test('preferred product suppliers round replenishment suggestions and purchase orders enforce access and supplier terms', async (t) => {
  const app = await createApp(t);
  const productResponse = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
    sku: 'SUPPLIER-REORDER-01', name: 'Pack-aware reorder item', category: 'Test goods', uom: 'each',
    reorderPoint: '10', safetyStock: '0', maxStock: '20',
  } });
  assert.equal(productResponse.statusCode, 201, JSON.stringify(productResponse.json()));
  const product = productResponse.json();
  const preferred = await post(app, '/api/v1/suppliers', {
    name: 'Preferred Reorder Supplier', email: 'orders@preferred.example.test', phone: '+49 30 555 0100',
  }, 'reorder-pref-supplier');
  const alternate = await post(app, '/api/v1/suppliers', { name: 'Alternate Reorder Supplier' }, 'reorder-alt-supplier');
  const unlinked = await post(app, '/api/v1/suppliers', { name: 'Unlinked Reorder Supplier' }, 'reorder-unlinked-supplier');
  const association = await app.inject({ method: 'PUT', url: `/api/v1/products/${product.id}/suppliers`, payload: {
    expectedVersion: product.version,
    suppliers: [
      { supplierId: preferred.json().id, supplierSku: 'PACK-20', unitCost: '2.25', currencyCode: 'EUR', orderMultiple: '3', minimumOrderQuantity: '5', leadTimeDays: 4, preferred: true },
      { supplierId: alternate.json().id, supplierSku: 'PACK<ALT>&', unitCost: '2.10', currencyCode: 'EUR', orderMultiple: '2', minimumOrderQuantity: '2' },
    ],
  } });
  assert.equal(association.statusCode, 200, JSON.stringify(association.json()));
  assert.equal(association.json().suppliers.length, 2);
  assert.match(association.headers['content-type'],/^application\/json/);
  assert.doesNotMatch(association.body,/[<>&]/);
  assert.equal(association.json().suppliers.find(item=>item.supplierId===alternate.json().id).supplierSku,'PACK<ALT>&');
  assert.equal(association.json().productVersion, product.version + 1);

  const offers = await app.inject(`/api/v1/products/${product.id}/suppliers`);
  assert.equal(offers.statusCode, 200);
  assert.equal(offers.json().find((item) => item.preferred).supplierId, preferred.json().id);
  assert.equal(offers.json().find((item) => item.preferred).unitCost, '2.25');

  const dashboard = await app.inject('/api/v1/dashboard');
  const suggestion = dashboard.json().replenishmentSuggestions.find((item) => item.productId === product.id);
  assert.equal(suggestion.supplierId, preferred.json().id);
  assert.equal(suggestion.supplierName, 'Preferred Reorder Supplier');
  assert.equal(suggestion.suggestedQuantity, '20');
  assert.equal(suggestion.orderQuantity, '21', '20 target units are rounded up to the supplier pack size of 3');
  const site=(await app.inject('/api/v1/dashboard')).json().inventory[0].warehouseId;
  const limited=await app.inject({method:'PUT',url:'/api/v1/warehouses/'+site+'/reorder-schedule',
    payload:{revision:'',intervalMinutes:60,limit:'1000'}});
  assert.equal(limited.json().entries.find(entry=>entry.productId===product.id).status,'limit');
  assert.equal(Object.hasOwn(suggestion, 'unitCost'), false, 'stock-read dashboard suggestions do not expose buying costs');

  const invalidPackOrder = await post(app, '/api/v1/purchase-orders', {
    supplierId: preferred.json().id, lines: [{ sku: product.sku, quantity: '20' }],
  }, 'reorder-invalid-pack');
  assert.equal(invalidPackOrder.statusCode, 400);
  assert.equal(invalidPackOrder.json().error.code, 'SUPPLIER_ORDER_QUANTITY_INVALID');
  const invalidSupplierOrder = await post(app, '/api/v1/purchase-orders', {
    supplierId: unlinked.json().id, lines: [{ sku: product.sku, quantity: '21' }],
  }, 'reorder-invalid-supplier');
  assert.equal(invalidSupplierOrder.statusCode, 409);
  assert.equal(invalidSupplierOrder.json().error.code, 'PRODUCT_SUPPLIER_REQUIRED');
  const createdOrder = await post(app, '/api/v1/purchase-orders', {
    supplierId: preferred.json().id, lines: [{ sku: product.sku, quantity: suggestion.orderQuantity }],
  }, 'reorder-valid-supplier');
  assert.equal(createdOrder.statusCode, 201, JSON.stringify(createdOrder.json()));
  const db = new DatabaseSync(app.dbPath);
  try {
    const snapshot = db.prepare(`SELECT supplier_sku_snapshot, supplier_unit_cost_minor FROM purchase_order_lines
      WHERE tenant_id = ? AND purchase_order_id = ?`).get(DEMO_TENANT_ID, createdOrder.json().id);
    assert.deepEqual({ ...snapshot }, { supplier_sku_snapshot: 'PACK-20', supplier_unit_cost_minor: 225 });
  } finally { db.close(); }

  const manager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'supplier-view.manager', displayName: 'Supplier View Manager', password: 'test-supplier-manager-pass-42', role: 'warehouse_manager',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
  } });
  assert.equal(manager.statusCode, 201, JSON.stringify(manager.json()));
  const managerLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'supplier-view.manager', password: 'test-supplier-manager-pass-42',
  } });
  const managerHeaders = { cookie: String(managerLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': managerLogin.json().csrfToken };
  const managerCanReadOffers = await app.rawInject({ url: `/api/v1/products/${product.id}/suppliers`, headers: managerHeaders });
  assert.equal(managerCanReadOffers.statusCode, 200);
  const managerSuppliers = await app.rawInject({ url: '/api/v1/suppliers', headers: managerHeaders });
  assert.equal(managerSuppliers.statusCode, 200);
  const viewOnlyManagerSupplier = managerSuppliers.json().find((supplier) => supplier.id === preferred.json().id);
  assert.equal(viewOnlyManagerSupplier.email, null, 'a manager without an editable warehouse does not receive supplier contact data');
  assert.equal(viewOnlyManagerSupplier.phone, null);
  const adminSuppliers = await app.inject('/api/v1/suppliers');
  assert.deepEqual(
    adminSuppliers.json().find((supplier) => supplier.id === preferred.json().id),
    preferred.json(),
    'tenant administrators can see supplier contact details',
  );
  const managerCannotChangeOffers = await app.rawInject({ method: 'PUT', url: `/api/v1/products/${product.id}/suppliers`, headers: managerHeaders,
    payload: { expectedVersion: association.json().productVersion, suppliers: association.json().suppliers.map((offer) => ({
      supplierId: offer.supplierId, supplierSku: offer.supplierSku, unitCost: offer.unitCost, currencyCode: offer.currencyCode,
      orderMultiple: offer.orderMultiple, minimumOrderQuantity: offer.minimumOrderQuantity, leadTimeDays: offer.leadTimeDays, preferred: offer.preferred,
    })) },
  });
  assert.equal(managerCannotChangeOffers.statusCode, 403);
  assert.equal(managerCannotChangeOffers.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const customerResponse = await post(app, '/api/v1/customers', {
    name: 'Customer Privacy Shop', email: 'buyer@customer.example.test', phone: '+49 30 555 0200',
    addressLine1: 'Example Street 1', postalCode: '10115', city: 'Berlin', country: 'Germany',
  }, 'supplier-privacy-customer');
  assert.equal(customerResponse.statusCode, 201, JSON.stringify(customerResponse.json()));
  const customerOrderResponse = await post(app, '/api/v1/orders', {
    customerId: customerResponse.json().id, customerName: customerResponse.json().name, warehouseId: 'warehouse-main',
    lines: [{ sku: product.sku, quantity: '1' }], allowBackorder: true,
  }, 'supplier-privacy-customer-order');
  assert.equal(customerOrderResponse.statusCode, 201, JSON.stringify(customerOrderResponse.json()));
  const managerCustomers = await app.rawInject({ url: '/api/v1/customers', headers: managerHeaders });
  assert.equal(managerCustomers.statusCode, 200);
  const readOnlyManagerCustomer = managerCustomers.json().find((customer) => customer.id === customerResponse.json().id);
  assert.equal(readOnlyManagerCustomer.email, null, 'a manager without an editable warehouse does not receive customer contact data');
  assert.equal(readOnlyManagerCustomer.addressLine1, null);

  const viewer = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'supplier.viewer', displayName: 'Supplier Viewer', password: 'test-supplier-viewer-pass-42', role: 'viewer',
  } });
  assert.equal(viewer.statusCode, 201, JSON.stringify(viewer.json()));
  const viewerLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'supplier.viewer', password: 'test-supplier-viewer-pass-42',
  } });
  const viewerOffers = await app.rawInject({ url: `/api/v1/products/${product.id}/suppliers`, headers: {
    cookie: String(viewerLogin.headers['set-cookie']).split(';')[0],
  } });
  assert.equal(viewerOffers.statusCode, 403);
  const valuationUrl='/api/v1/reports/valuation?warehouseId=warehouse-main';
  assert.equal((await app.rawInject({url:valuationUrl,headers:{
    cookie:String(viewerLogin.headers['set-cookie']).split(';')[0],
  }})).statusCode,403);
  const po=createdOrder.json();
  const inbound=await post(app,'/api/v1/purchase-orders/'+po.id+'/lines/'+po.lines[0].id+'/receive',{
    locationId:'loc-receiving',quantity:'1.5',lotCode:'COST-TEST',
  },'valuation-partial');
  assert.equal(inbound.statusCode,201,inbound.body);
  const valuation=await app.rawInject({url:valuationUrl,headers:managerHeaders});
  assert.equal(valuation.statusCode,200,valuation.body);
  assert.equal(valuation.headers['cache-control'],'no-store');
  const priced=valuation.json().lines.find(line=>line.sku===product.sku);
  assert.equal(priced.unitCostMinor,'225');
  assert.equal(priced.valueMinor,'338');
  assert.equal(priced.source.order,po.orderNumber);
  const atDate=asOf=>app.rawInject({url:valuationUrl+'&asOf='+asOf,headers:managerHeaders});
  for (const date of ['2025-02-29','0000-01-01','9999-12-31',new Date().toISOString().slice(0,10)])
    assert.equal((await atDate(date)).statusCode,400);
  const history=await atDate('2000-02-29');
  assert.equal(history.statusCode,200,history.body);
  assert.deepEqual(history.json().lines,[]);
  const askValuation=(message,headers,history=[])=>app.rawInject({method:'POST',url:'/api/v1/brain/assist',
    headers,payload:{message,locale:'de',localOnly:true,history}});
  const estimate=await askValuation('Wie hoch ist der Lagerwert im Lager WH-MAIN?',managerHeaders);
  assert.equal(estimate.statusCode,200,estimate.body);
  assert.deepEqual(estimate.json().usedTools,['reports.valuation']);
  assert.match(estimate.json().answer,/3,38/);
  assert.ok(!estimate.json().answer.includes(po.orderNumber));
  const historical=await askValuation('Wie hoch war der Lagerwert im Lager WH-MAIN am 2000-02-29?',managerHeaders);
  assert.match(historical.json().answer,/WH-MAIN.*\nTagesende 2000-02-29 UTC[\s\S]*Bewertete Positionen 0/);
  assert.deepEqual((await askValuation('Lagerwert Lager A und Lager B',managerHeaders)).json().usedTools,[]);
  const which='Lagerwert Lager WH-UNKNOWN oder Lager WH-MAIN am 29.02.2000';
  const clarify=(await askValuation(which,managerHeaders)).json();
  assert.deepEqual(clarify.usedTools,[]);
  const selection=[{role:'user',content:which},{role:'assistant',content:clarify.answer}];
  const scoped=await askValuation('2',managerHeaders,selection);
  assert.equal(scoped.json().providerId,'squirrel-local');
  assert.match(scoped.json().answer,/WH-MAIN.*\nTagesende 2000-02-29 UTC/);
  assert.equal((await askValuation('1',managerHeaders,selection)).statusCode,403);
  assert.equal((await askValuation('Lagerwert',{
    cookie:String(viewerLogin.headers['set-cookie']).split(';')[0],'x-csrf-token':viewerLogin.json().csrfToken,
  })).statusCode,403);
  const viewerSuppliers = await app.rawInject({ url: '/api/v1/suppliers', headers: {
    cookie: String(viewerLogin.headers['set-cookie']).split(';')[0],
  } });
  assert.equal(viewerSuppliers.statusCode, 200);
  const viewerSupplier = viewerSuppliers.json().find((supplier) => supplier.id === preferred.json().id);
  assert.equal(viewerSupplier.name, 'Preferred Reorder Supplier');
  assert.equal(viewerSupplier.email, null);
  assert.equal(viewerSupplier.phone, null);
  assert.notEqual(viewerSupplier.email, 'orders@preferred.example.test');
  assert.notEqual(viewerSupplier.phone, '+49 30 555 0100');
  const viewerCustomers = await app.rawInject({ url: '/api/v1/customers', headers: {
    cookie: String(viewerLogin.headers['set-cookie']).split(';')[0],
  } });
  assert.equal(viewerCustomers.statusCode, 200);
  assert.equal(viewerCustomers.json().some((customer) => customer.id === customerResponse.json().id), false,
    'a viewer without warehouse access does not receive another warehouse’s customer directory entry');

  const operator = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'supplier-privacy.operator', displayName: 'Supplier Privacy Operator', password: 'test-supplier-privacy-pass-42', role: 'operator',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
  } });
  assert.equal(operator.statusCode, 201, JSON.stringify(operator.json()));
  const operatorLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'supplier-privacy.operator', password: 'test-supplier-privacy-pass-42',
  } });
  assert.equal(operatorLogin.statusCode, 200, JSON.stringify(operatorLogin.json()));
  const operatorCustomers = await app.rawInject({ url: '/api/v1/customers', headers: {
    cookie: String(operatorLogin.headers['set-cookie']).split(';')[0],
  } });
  assert.equal(operatorCustomers.statusCode, 200);
  const writableOperatorCustomer = operatorCustomers.json().find((customer) => customer.id === customerResponse.json().id);
  assert.equal(writableOperatorCustomer.email, 'buyer@customer.example.test');
  assert.equal(writableOperatorCustomer.addressLine1, 'Example Street 1');
});

test('min/max replenishment waits until projected stock falls below the trigger and validates the ceiling', async (t) => {
  const app = await createApp(t);
  const created = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
    sku: 'MIN-MAX-01', name: 'Min max item', category: 'Test goods', uom: 'each',
    reorderPoint: '10', safetyStock: '2', maxStock: '20',
  } });
  assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
  const product = created.json();
  let dashboard = await app.inject('/api/v1/dashboard');
  let suggestion = dashboard.json().replenishmentSuggestions.find((item) => item.productId === product.id);
  assert.equal(suggestion.targetQuantity, '20');
  assert.equal(suggestion.suggestedQuantity, '20');

  const supplier = await post(app, '/api/v1/suppliers', { name: 'Min max supplier' }, 'min-max-supplier');
  const order = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id, lines: [{ sku: product.sku, quantity: '12' }],
  }, 'min-max-order');
  assert.equal(order.statusCode, 201, JSON.stringify(order.json()));
  dashboard = await app.inject('/api/v1/dashboard');
  suggestion = dashboard.json().replenishmentSuggestions.find((item) => item.productId === product.id);
  assert.equal(suggestion, undefined, 'incoming supply at the minimum-plus-safety threshold prevents a reorder proposal');

  const invalidCreate = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
    sku: 'MIN-MAX-02', name: 'Invalid min max', category: 'Test goods', uom: 'each',
    reorderPoint: '10', safetyStock: '2', maxStock: '11.999',
  } });
  assert.equal(invalidCreate.statusCode, 400);
  const invalidUpdate = await app.inject({ method: 'PATCH', url: `/api/v1/products/${encodeURIComponent(product.id)}`, payload: {
    version: product.version, maxStock: '11.999',
  } });
  assert.equal(invalidUpdate.statusCode, 400);
});

test('direct receipt and putaway require exact location scans before posting stock movements', async (t) => {
  const app = await createApp(t);
  const receiptBody = { sku: 'MOSS-001', locationId: 'loc-receiving', quantity: '1', lotCode: 'LOCATION-SCAN-LOT' };
  const missingReceiptScan = await app.inject({ method: 'POST', url: '/api/v1/receipts', payload: receiptBody,
    headers: { 'idempotency-key': 'location-scan-receipt-missing' } });
  assert.equal(missingReceiptScan.statusCode, 400);
  assert.equal(missingReceiptScan.json().error.code, 'LOCATION_SCAN_REQUIRED');
  const wrongReceiptScan = await app.inject({ method: 'POST', url: '/api/v1/receipts',
    payload: { ...receiptBody, locationScanCode: 'A-01-01' }, headers: { 'idempotency-key': 'location-scan-receipt-wrong' } });
  assert.equal(wrongReceiptScan.statusCode, 409);
  assert.equal(wrongReceiptScan.json().error.code, 'LOCATION_SCAN_MISMATCH');

  const db = new DatabaseSync(app.dbPath);
  try {
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM lots WHERE tenant_id = ? AND lot_code = ?')
      .get('demo-leafypaw', 'LOCATION-SCAN-LOT').count), 0);

    const receipt = await app.inject({ method: 'POST', url: '/api/v1/receipts',
      payload: { ...receiptBody, locationScanCode: 'RCV-01' }, headers: { 'idempotency-key': 'location-scan-receipt-correct' } });
    assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));
    const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
      acceptedQuantity: '1', heldQuantity: '0', rejectedQuantity: '0', reason: 'Location scan test accepted',
    }, 'location-scan-inspect');
    assert.equal(inspection.statusCode, 201);
    const task = (await app.inject('/api/v1/putaway-tasks')).json()
      .find((item) => item.qualityInspectionId === receipt.json().qualityInspectionId);
    assert.ok(task);

    const putawayUrl = `/api/v1/putaway-tasks/${task.id}/complete`;
    const putawayBody = { destinationLocationId: 'loc-a01', sourceLocationScanCode: 'RCV-01', quantity: '1' };
    const missingPutawaySourceScan = await app.inject({ method: 'POST', url: putawayUrl,
      payload: { ...putawayBody, sourceLocationScanCode: undefined, locationScanCode: 'A-01-01' },
      headers: { 'idempotency-key': 'location-scan-putaway-source-missing' } });
    assert.equal(missingPutawaySourceScan.statusCode, 400);
    assert.equal(missingPutawaySourceScan.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const wrongPutawaySourceScan = await app.inject({ method: 'POST', url: putawayUrl,
      payload: { ...putawayBody, sourceLocationScanCode: 'RCV-02', locationScanCode: 'A-01-01' },
      headers: { 'idempotency-key': 'location-scan-putaway-source-wrong' } });
    assert.equal(wrongPutawaySourceScan.statusCode, 409);
    assert.equal(wrongPutawaySourceScan.json().error.code, 'LOCATION_SCAN_MISMATCH');
    const missingPutawayScan = await app.inject({ method: 'POST', url: putawayUrl, payload: putawayBody,
      headers: { 'idempotency-key': 'location-scan-putaway-missing' } });
    assert.equal(missingPutawayScan.statusCode, 400);
    assert.equal(missingPutawayScan.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const wrongPutawayScan = await app.inject({ method: 'POST', url: putawayUrl,
      payload: { ...putawayBody, locationScanCode: 'RCV-01' }, headers: { 'idempotency-key': 'location-scan-putaway-wrong' } });
    assert.equal(wrongPutawayScan.statusCode, 409);
    assert.equal(wrongPutawayScan.json().error.code, 'LOCATION_SCAN_MISMATCH');

    const movementCountBefore = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE reference = ?')
      .get(`putaway:${task.id}`).count);
    const putaway = await app.inject({ method: 'POST', url: putawayUrl,
      payload: { ...putawayBody, locationScanCode: 'A-01-01' }, headers: { 'idempotency-key': 'location-scan-putaway-correct' } });
    assert.equal(putaway.statusCode, 201, JSON.stringify(putaway.json()));
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE reference = ?')
      .get(`putaway:${task.id}`).count), movementCountBefore + 1);
    const movementAudit = db.prepare(`SELECT details_json FROM audit_log
      WHERE action = 'inventory.putaway.complete' AND resource_id = ? ORDER BY created_at DESC LIMIT 1`).get(task.id);
    assert.ok(movementAudit);
    assert.equal(JSON.parse(movementAudit.details_json).locationScanCode, 'A-01-01');
    assert.equal(JSON.parse(movementAudit.details_json).sourceLocationScanCode, 'RCV-01');

    const transferBody = { sku: 'MOSS-001', sourceLocationId: 'loc-a01', sourceLocationScanCode: 'A-01-01', destinationLocationId: 'loc-a02', quantity: '1' };
    const transferCountBefore = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE kind = ?')
      .get('transfer').count);
    const missingTransferScan = await app.inject({ method: 'POST', url: '/api/v1/transfers', payload: transferBody,
      headers: { 'idempotency-key': 'location-scan-transfer-missing' } });
    assert.equal(missingTransferScan.statusCode, 400);
    assert.equal(missingTransferScan.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const missingTransferSourceScan = await app.inject({ method: 'POST', url: '/api/v1/transfers',
      payload: { sku: transferBody.sku, sourceLocationId: transferBody.sourceLocationId, destinationLocationId: transferBody.destinationLocationId, locationScanCode: 'A-02-01', quantity: '1' },
      headers: { 'idempotency-key': 'location-scan-transfer-source-missing' } });
    assert.equal(missingTransferSourceScan.statusCode, 400);
    assert.equal(missingTransferSourceScan.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const wrongTransferSourceScan = await app.inject({ method: 'POST', url: '/api/v1/transfers',
      payload: { ...transferBody, sourceLocationScanCode: 'A-01-02', locationScanCode: 'A-02-01' },
      headers: { 'idempotency-key': 'location-scan-transfer-source-wrong' } });
    assert.equal(wrongTransferSourceScan.statusCode, 409);
    assert.equal(wrongTransferSourceScan.json().error.code, 'LOCATION_SCAN_MISMATCH');
    const wrongTransferScan = await app.inject({ method: 'POST', url: '/api/v1/transfers',
      payload: { ...transferBody, locationScanCode: 'A-01-01' }, headers: { 'idempotency-key': 'location-scan-transfer-wrong' } });
    assert.equal(wrongTransferScan.statusCode, 409);
    assert.equal(wrongTransferScan.json().error.code, 'LOCATION_SCAN_MISMATCH');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE kind = ?')
      .get('transfer').count), transferCountBefore);
    const sameLocationTransfer = await post(app, '/api/v1/transfers', {
      sku: transferBody.sku, sourceLocationId: transferBody.sourceLocationId,
      destinationLocationId: transferBody.sourceLocationId, quantity: '1',
    }, 'location-scan-transfer-same-location');
    assert.equal(sameLocationTransfer.statusCode, 400);
    assert.equal(sameLocationTransfer.json().error.code, 'TRANSFER_SAME_LOCATION');
    const transfer = await app.inject({ method: 'POST', url: '/api/v1/transfers',
      payload: { ...transferBody, locationScanCode: 'A-02-01' }, headers: { 'idempotency-key': 'location-scan-transfer-correct' } });
    assert.equal(transfer.statusCode, 201, JSON.stringify(transfer.json()));
    const transferAudit = db.prepare(`SELECT details_json FROM audit_log
      WHERE action = 'inventory.transfer.post' AND resource_id = ?`).get(transfer.json().movementId);
    assert.ok(transferAudit);
    assert.equal(JSON.parse(transferAudit.details_json).locationScanCode, 'A-02-01');
    assert.equal(JSON.parse(transferAudit.details_json).sourceLocationScanCode, 'A-01-01');
  } finally {
    db.close();
  }
});

test('cycle count and QC disposition require exact source and destination location scans', async (t) => {
  const app = await createApp(t);
  const db = new DatabaseSync(app.dbPath);
  const locationCode = (locationId) => String(db.prepare('SELECT code FROM locations WHERE tenant_id = ? AND id = ?')
    .get('demo-leafypaw', locationId).code);
  try {
    const inventory = (await app.inject('/api/v1/inventory')).json();
    const row = inventoryRow(inventory, 'MOSS-001', 'A-01-01');
    const lot = row.lots[0];
    assert.ok(lot);
    const countBody = {
      sku: row.sku, locationId: row.locationId, lotId: lot.id,
      countedQuantity: String(Number(lot.onHand) + 1), reason: 'Location scan cycle count',
      expectedBalanceVersion: lot.version,
    };
    const countsBefore = Number(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE kind = 'count_adjustment'").get().count);
    const missingCountScan = await app.inject({ method: 'POST', url: '/api/v1/counts', payload: countBody,
      headers: { 'idempotency-key': 'location-scan-count-missing' } });
    assert.equal(missingCountScan.statusCode, 400);
    assert.equal(missingCountScan.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const wrongCountScan = await app.inject({ method: 'POST', url: '/api/v1/counts',
      payload: { ...countBody, locationScanCode: 'NOT-A-LOCATION' },
      headers: { 'idempotency-key': 'location-scan-count-wrong' } });
    assert.equal(wrongCountScan.statusCode, 409);
    assert.equal(wrongCountScan.json().error.code, 'LOCATION_SCAN_MISMATCH');
    const count = await app.inject({ method: 'POST', url: '/api/v1/counts',
      payload: { ...countBody, locationScanCode: locationCode(row.locationId) },
      headers: { 'idempotency-key': 'location-scan-count-correct' } });
    assert.equal(count.statusCode, 201, JSON.stringify(count.json()));
    assert.equal(count.json().status, 'pending_review');
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE kind = 'count_adjustment'").get().count), countsBefore);
    const approval = await post(app, `/api/v1/cycle-count-adjustments/${count.json().countId}/decision`, {
      decision: 'approved',
    }, 'location-scan-count-approval');
    assert.equal(approval.statusCode, 200, JSON.stringify(approval.json()));
    assert.equal(approval.json().status, 'approved');
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE kind = 'count_adjustment'").get().count), countsBefore + 1);
    const countAudit = db.prepare("SELECT details_json FROM audit_log WHERE action = 'inventory.count.post' AND resource_id = ?")
      .get(approval.json().movementId);
    assert.equal(JSON.parse(countAudit.details_json).locationScanCode, locationCode(row.locationId));

    const receipt = await post(app, '/api/v1/receipts', {
      sku: 'MOSS-001', locationId: 'loc-receiving', quantity: '1', lotCode: 'LOCATION-SCAN-QC',
    }, 'location-scan-qc-receipt');
    assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));
    const inspectionId = receipt.json().qualityInspectionId;
    const quarantineCode = locationCode('loc-quarantine');
    const receiptCode = locationCode('loc-receiving');
    const inspectUrl = `/api/v1/quality-inspections/${inspectionId}/inspect`;
    const inspectBody = {
      acceptedQuantity: '0', heldQuantity: '1', rejectedQuantity: '0', reason: 'Verify quarantine scans',
      quarantineLocationId: 'loc-quarantine',
    };
    const movementsBeforeInspect = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count);
    const missingInspectSource = await app.inject({ method: 'POST', url: inspectUrl,
      payload: { ...inspectBody, locationScanCode: quarantineCode },
      headers: { 'idempotency-key': 'location-scan-qc-source-missing' } });
    assert.equal(missingInspectSource.statusCode, 400);
    assert.equal(missingInspectSource.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const wrongInspectSource = await app.inject({ method: 'POST', url: inspectUrl,
      payload: { ...inspectBody, sourceLocationScanCode: 'WRONG-SOURCE', locationScanCode: quarantineCode },
      headers: { 'idempotency-key': 'location-scan-qc-source-wrong' } });
    assert.equal(wrongInspectSource.statusCode, 409);
    assert.equal(wrongInspectSource.json().error.code, 'LOCATION_SCAN_MISMATCH');
    const missingInspectDestination = await app.inject({ method: 'POST', url: inspectUrl,
      payload: { ...inspectBody, sourceLocationScanCode: receiptCode },
      headers: { 'idempotency-key': 'location-scan-qc-destination-missing' } });
    assert.equal(missingInspectDestination.statusCode, 400);
    assert.equal(missingInspectDestination.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const wrongInspectDestination = await app.inject({ method: 'POST', url: inspectUrl,
      payload: { ...inspectBody, sourceLocationScanCode: receiptCode, locationScanCode: 'WRONG-DESTINATION' },
      headers: { 'idempotency-key': 'location-scan-qc-destination-wrong' } });
    assert.equal(wrongInspectDestination.statusCode, 409);
    assert.equal(wrongInspectDestination.json().error.code, 'LOCATION_SCAN_MISMATCH');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count), movementsBeforeInspect);
    const inspection = await app.inject({ method: 'POST', url: inspectUrl,
      payload: { ...inspectBody, sourceLocationScanCode: receiptCode, locationScanCode: quarantineCode },
      headers: { 'idempotency-key': 'location-scan-qc-correct' } });
    assert.equal(inspection.statusCode, 201, JSON.stringify(inspection.json()));
    assert.equal(inspection.json().status, 'held');

    const releaseUrl = `/api/v1/quality-inspections/${inspectionId}/release`;
    const releaseBody = { acceptedQuantity: '1', rejectedQuantity: '0', reason: 'Release after scan', receivingLocationId: 'loc-receiving' };
    const movementsBeforeRelease = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count);
    const missingReleaseSource = await app.inject({ method: 'POST', url: releaseUrl,
      payload: { ...releaseBody, locationScanCode: receiptCode },
      headers: { 'idempotency-key': 'location-scan-release-source-missing' } });
    assert.equal(missingReleaseSource.statusCode, 400);
    assert.equal(missingReleaseSource.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const missingReleaseDestination = await app.inject({ method: 'POST', url: releaseUrl,
      payload: { ...releaseBody, sourceLocationScanCode: quarantineCode },
      headers: { 'idempotency-key': 'location-scan-release-destination-missing' } });
    assert.equal(missingReleaseDestination.statusCode, 400);
    assert.equal(missingReleaseDestination.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const wrongReleaseSource = await app.inject({ method: 'POST', url: releaseUrl,
      payload: { ...releaseBody, sourceLocationScanCode: 'WRONG-SOURCE', locationScanCode: receiptCode },
      headers: { 'idempotency-key': 'location-scan-release-source-wrong' } });
    assert.equal(wrongReleaseSource.statusCode, 409);
    assert.equal(wrongReleaseSource.json().error.code, 'LOCATION_SCAN_MISMATCH');
    const wrongReleaseDestination = await app.inject({ method: 'POST', url: releaseUrl,
      payload: { ...releaseBody, sourceLocationScanCode: quarantineCode, locationScanCode: 'WRONG-DESTINATION' },
      headers: { 'idempotency-key': 'location-scan-release-destination-wrong' } });
    assert.equal(wrongReleaseDestination.statusCode, 409);
    assert.equal(wrongReleaseDestination.json().error.code, 'LOCATION_SCAN_MISMATCH');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count), movementsBeforeRelease);
    const release = await app.inject({ method: 'POST', url: releaseUrl,
      payload: { ...releaseBody, sourceLocationScanCode: quarantineCode, locationScanCode: receiptCode },
      headers: { 'idempotency-key': 'location-scan-release-correct' } });
    assert.equal(release.statusCode, 201, JSON.stringify(release.json()));
    const inspectAudit = db.prepare("SELECT details_json FROM audit_log WHERE action = 'inventory.quality.inspect' AND resource_id = ?")
      .get(inspectionId);
    const releaseAudit = db.prepare("SELECT details_json FROM audit_log WHERE action = 'inventory.quality.release' AND resource_id = ?")
      .get(inspectionId);
    assert.equal(JSON.parse(inspectAudit.details_json).sourceLocationScanCode, receiptCode);
    assert.equal(JSON.parse(inspectAudit.details_json).locationScanCode, quarantineCode);
    assert.equal(JSON.parse(releaseAudit.details_json).sourceLocationScanCode, quarantineCode);
    assert.equal(JSON.parse(releaseAudit.details_json).locationScanCode, receiptCode);
  } finally {
    db.close();
  }
});

test('order picking requires scans for every used source bin and the shipping location', async (t) => {
  const app = await createApp(t);
  const db = new DatabaseSync(app.dbPath);
  try {
    const created = await post(app, '/api/v1/orders', {
      customerName: 'Pick scan test', lines: [{ sku: 'MOSS-001', quantity: '1' }],
    }, 'location-scan-pick-order');
    assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
    const orderId = created.json().orderId;
    const order = (await app.inject('/api/v1/orders')).json().find((item) => item.id === orderId);
    assert.ok(order);
    const sourceIds = [...new Set(order.lines.flatMap((line) => line.pickSources.map((source) => source.locationId)))];
    assert.ok(sourceIds.length > 0);
    assert.ok(order.pickDestinationId);
    const locationCode = (locationId) => String(db.prepare('SELECT code FROM locations WHERE tenant_id = ? AND id = ?')
      .get('demo-leafypaw', locationId).code);
    const locationScans = [...new Set([...sourceIds, order.pickDestinationId])]
      .map((locationId) => ({ locationId, locationScanCode: locationCode(locationId) }));
    const pickUrl = `/api/v1/orders/${orderId}/pick`;
    const movementsBefore = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count);
    const missingPickScans = await app.inject({ method: 'POST', url: pickUrl, payload: {},
      headers: { 'idempotency-key': 'location-scan-pick-missing' } });
    assert.equal(missingPickScans.statusCode, 400);
    assert.equal(missingPickScans.json().error.code, 'LOCATION_SCAN_REQUIRED');
    const wrongSourceScans = locationScans.map((scan) => ({ ...scan }));
    wrongSourceScans.find((scan) => scan.locationId === sourceIds[0]).locationScanCode = 'WRONG-SOURCE';
    const wrongSource = await app.inject({ method: 'POST', url: pickUrl, payload: { locationScans: wrongSourceScans },
      headers: { 'idempotency-key': 'location-scan-pick-source-wrong' } });
    assert.equal(wrongSource.statusCode, 409);
    assert.equal(wrongSource.json().error.code, 'LOCATION_SCAN_MISMATCH');
    const wrongDestinationScans = locationScans.map((scan) => scan.locationId === order.pickDestinationId
      ? { ...scan, locationScanCode: 'WRONG-DESTINATION' } : scan);
    const wrongDestination = await app.inject({ method: 'POST', url: pickUrl, payload: { locationScans: wrongDestinationScans },
      headers: { 'idempotency-key': 'location-scan-pick-destination-wrong' } });
    assert.equal(wrongDestination.statusCode, 409);
    assert.equal(wrongDestination.json().error.code, 'LOCATION_SCAN_MISMATCH');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count), movementsBefore);
    const picked = await app.inject({ method: 'POST', url: pickUrl, payload: { locationScans },
      headers: { 'idempotency-key': 'location-scan-pick-correct' } });
    assert.equal(picked.statusCode, 200, JSON.stringify(picked.json()));
    const audit = db.prepare("SELECT details_json FROM audit_log WHERE action = 'inventory.pick.post' ORDER BY created_at DESC LIMIT 1").get();
    const details = JSON.parse(audit.details_json);
    assert.equal(details.locationScanCode, locationCode(order.pickDestinationId));
    assert.equal(details.sourceLocationScanCode, locationCode(details.from));
  } finally {
    db.close();
  }
});

test('pick tasks can be assigned with warehouse scope, version checks and assignee-only picking', async (t) => {
  const app = await createApp(t);
  const createdPicker = await app.inject({
    method: 'POST', url: '/api/v1/users', payload: {
      username: 'picker-one', displayName: 'Picker One', password: 'Local-picker-pass-42', role: 'operator',
      warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
    },
  });
  assert.equal(createdPicker.statusCode, 201, JSON.stringify(createdPicker.json()));
  const pickerId = createdPicker.json().id;
  const createdOrder = await post(app, '/api/v1/orders', {
    customerName: 'Assigned picking test', lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'pick-task-assigned-order');
  assert.equal(createdOrder.statusCode, 201, JSON.stringify(createdOrder.json()));
  const orderId = createdOrder.json().orderId;
  const beforeAssignment = (await app.inject('/api/v1/orders')).json().find((item) => item.id === orderId);
  assert.equal(beforeAssignment.pickTask.status, 'open');
  assert.equal(beforeAssignment.pickTask.assignedUserId, null);

  const candidates = await app.inject('/api/v1/warehouses/warehouse-main/pick-assignees');
  assert.equal(candidates.statusCode, 200);
  assert.ok(candidates.json().some((user) => user.id === pickerId && user.displayName === 'Picker One'));
  const assigned = await app.inject({
    method: 'PATCH', url: `/api/v1/orders/${orderId}/pick-task`,
    payload: { assignedUserId: pickerId, expectedVersion: beforeAssignment.pickTask.version },
  });
  assert.equal(assigned.statusCode, 200, JSON.stringify(assigned.json()));
  assert.equal(assigned.json().status, 'assigned');
  assert.equal(assigned.json().version, beforeAssignment.pickTask.version + 1);
  const staleAssignment = await app.inject({
    method: 'PATCH', url: `/api/v1/orders/${orderId}/pick-task`,
    payload: { assignedUserId: null, expectedVersion: beforeAssignment.pickTask.version },
  });
  assert.equal(staleAssignment.statusCode, 409);
  assert.equal(staleAssignment.json().error.code, 'PICK_TASK_VERSION_CONFLICT');

  const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'picker-one', password: 'Local-picker-pass-42',
  } });
  assert.equal(login.statusCode, 200);
  const cookieHeader = login.headers['set-cookie'];
  const pickerCookie = (Array.isArray(cookieHeader) ? cookieHeader : [cookieHeader])
    .filter(Boolean).map((value) => String(value).split(';')[0]).join('; ');
  const pickerHeaders = { cookie: pickerCookie, 'x-csrf-token': login.json().csrfToken };
  const cannotAssign = await app.rawInject({
    method: 'PATCH', url: `/api/v1/orders/${orderId}/pick-task`, headers: pickerHeaders,
    payload: { assignedUserId: null, expectedVersion: assigned.json().version },
  });
  assert.equal(cannotAssign.statusCode, 403);
  assert.equal(cannotAssign.json().error.code, 'FORBIDDEN');

  const otherPickerAttempt = await post(app, `/api/v1/orders/${orderId}/pick`, {}, 'pick-task-wrong-picker');
  assert.equal(otherPickerAttempt.statusCode, 403);
  assert.equal(otherPickerAttempt.json().error.code, 'PICK_TASK_ASSIGNED_TO_OTHER');

  const listedForPicker = await app.rawInject({ method: 'GET', url: '/api/v1/orders', headers: pickerHeaders });
  const pickerOrder = listedForPicker.json().find((item) => item.id === orderId);
  assert.equal(pickerOrder.pickTask.assignedUserName, 'Picker One');
  const db = new DatabaseSync(app.dbPath);
  try {
    const locationIds = new Set([
      ...pickerOrder.lines.flatMap((line) => line.pickSources.map((source) => source.locationId)),
      pickerOrder.pickDestinationId,
    ]);
    const locationScans = [...locationIds].map((locationId) => ({
      locationId,
      locationScanCode: String(db.prepare('SELECT code FROM locations WHERE tenant_id = ? AND id = ?')
        .get('demo-leafypaw', locationId).code),
    }));
    const picked = await app.rawInject({
      method: 'POST', url: `/api/v1/orders/${orderId}/pick`, headers: { ...pickerHeaders, 'idempotency-key': 'pick-task-correct-picker' },
      payload: { locationScans },
    });
    assert.equal(picked.statusCode, 200, JSON.stringify(picked.json()));
    const afterPicking = await app.rawInject({ method: 'GET', url: '/api/v1/orders', headers: pickerHeaders });
    const completedTask = afterPicking.json().find((item) => item.id === orderId).pickTask;
    assert.equal(completedTask.status, 'completed');
    assert.equal(completedTask.assignedUserId, pickerId);
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action IN ('orders.pick_task.assign', 'orders.pick.confirm')").get().count), 2);
  } finally {
    db.close();
  }
});

test('purchase orders accept partial supplier receipts atomically and reject over-receipt', async (t) => {
  const app = await createApp(t);
  const supplierResponse = await post(app, '/api/v1/suppliers', {
    name: 'Fern & Finch Supply', email: 'receiving@example.test', phone: '555-0199',
  }, 'supplier-create-api-0001');
  assert.equal(supplierResponse.statusCode, 201, JSON.stringify(supplierResponse.json()));
  const supplier = supplierResponse.json();
  const supplierReplay = await post(app, '/api/v1/suppliers', {
    name: 'Fern & Finch Supply', email: 'receiving@example.test', phone: '555-0199',
  }, 'supplier-create-api-0001');
  assert.equal(supplierReplay.headers['idempotency-replayed'], 'true');
  assert.equal(supplierReplay.json().id, supplier.id);

  const orderResponse = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.id,
    expectedDate: futureDate(10),
    lines: [{ sku: 'MOSS-001', quantity: '5' }, { sku: 'SPROUT-024', quantity: '2' }],
  }, 'purchase-create-api-0001');
  assert.equal(orderResponse.statusCode, 201, JSON.stringify(orderResponse.json()));
  const order = orderResponse.json();
  assert.equal(order.status, 'open');
  assert.equal(order.lines.length, 2);
  assert.equal(order.warehouseCode, 'WH-MAIN');

  const firstLine = order.lines[0];
  const firstReceiptUrl = `/api/v1/purchase-orders/${order.id}/lines/${firstLine.id}/receive`;
  const firstReceiptBody = { locationId: 'loc-receiving', quantity: '2', lotCode: 'PO-LOT-MOSS' };
  const wrongLocationReceipt = await post(app, firstReceiptUrl, {
    ...firstReceiptBody, locationScanCode: 'A-01-01',
  }, 'purchase-receipt-api-wrong-location');
  assert.equal(wrongLocationReceipt.statusCode, 409);
  assert.equal(wrongLocationReceipt.json().error.code, 'LOCATION_SCAN_MISMATCH');
  const firstReceipt = await post(app, firstReceiptUrl, firstReceiptBody, 'purchase-receipt-api-0001');
  assert.equal(firstReceipt.statusCode, 201, JSON.stringify(firstReceipt.json()));
  assert.equal(firstReceipt.json().received, '2');
  assert.equal(firstReceipt.json().outstanding, '3');
  assert.equal(firstReceipt.json().purchaseOrderStatus, 'partially_received');
  assert.equal(firstReceipt.json().qualityStatus, 'pending');
  assert.ok(firstReceipt.json().qualityInspectionId);
  const replayedReceipt = await post(app, firstReceiptUrl, firstReceiptBody, 'purchase-receipt-api-0001');
  assert.equal(replayedReceipt.headers['idempotency-replayed'], 'true');
  const firstReceivedRow = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'MOSS-001', 'RCV-01');
  assert.equal(firstReceivedRow.onHand, '2');
  assert.equal(firstReceivedRow.available, '0');
  assert.equal(firstReceivedRow.lots.find((lot) => lot.lotCode === 'PO-LOT-MOSS').pendingInspection, '2');

  const remainingReceipt = await post(app, firstReceiptUrl, {
    locationId: 'loc-receiving', quantity: '3', lotCode: 'PO-LOT-MOSS',
  }, 'purchase-receipt-api-0002');
  assert.equal(remainingReceipt.statusCode, 201);
  assert.equal(remainingReceipt.json().outstanding, '0');
  assert.equal(remainingReceipt.json().purchaseOrderStatus, 'partially_received');
  const secondLine = order.lines[1];
  const completedReceipt = await post(app, `/api/v1/purchase-orders/${order.id}/lines/${secondLine.id}/receive`, {
    locationId: 'loc-receiving', quantity: '2', lotCode: 'PO-LOT-SPROUT',
  }, 'purchase-receipt-api-0003');
  assert.equal(completedReceipt.statusCode, 201);
  assert.equal(completedReceipt.json().purchaseOrderStatus, 'received');

  const listed = await app.inject('/api/v1/purchase-orders');
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().find((item) => item.id === order.id).status, 'received');
  const movements = await app.inject('/api/v1/movements');
  assert.equal(movements.json().filter((item) => String(item.reference).startsWith(order.orderNumber)).length, 3);

  const limitedOrder = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.id, lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'purchase-create-api-0002');
  const limitedLine = limitedOrder.json().lines[0];
  const overReceipt = await post(app, `/api/v1/purchase-orders/${limitedOrder.json().id}/lines/${limitedLine.id}/receive`, {
    locationId: 'loc-receiving', quantity: '1.001', lotCode: 'PO-LOT-OVER',
  }, 'purchase-receipt-api-over-0001');
  assert.equal(overReceipt.statusCode, 409);
  assert.equal(overReceipt.json().error.code, 'RECEIPT_EXCEEDS_ORDERED');
  assert.equal(inventoryRow((await app.inject('/api/v1/inventory')).json(), 'MOSS-001', 'RCV-01').onHand, '5');
});

test('purchase-order discrepancy API is idempotent, audited and separate from stock receiving', async (t) => {
  const app = await createApp(t);
  const supplier = await post(app, '/api/v1/suppliers', { name: 'Discrepancy API Supply' }, 'po-discrepancy-supplier-0001');
  assert.equal(supplier.statusCode, 201);
  const orderResponse = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id, warehouseId: 'warehouse-main', lines: [{ sku: 'MOSS-001', quantity: '4' }],
  }, 'po-discrepancy-order-0001');
  assert.equal(orderResponse.statusCode, 201, JSON.stringify(orderResponse.json()));
  const order = orderResponse.json();
  const line = order.lines[0];
  const beforeDb = new DatabaseSync(app.dbPath);
  const movementsBefore = Number(beforeDb.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
    .get(DEMO_TENANT_ID).count);
  beforeDb.close();
  const reportUrl = `/api/v1/purchase-orders/${order.id}/lines/${line.id}/discrepancies`;
  const reportBody = { kind: 'shortage', observedQuantity: '0', note: 'Supplier confirms no units arrived' };
  const report = await post(app, reportUrl, reportBody, 'po-discrepancy-report-0001');
  assert.equal(report.statusCode, 201, JSON.stringify(report.json()));
  assert.equal(report.json().expectedAtReport, '4');
  assert.equal(report.json().observedQuantity, '0');
  assert.equal(report.json().status, 'open');
  const replay = await post(app, reportUrl, reportBody, 'po-discrepancy-report-0001');
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), report.json());

  const listed = await app.inject('/api/v1/purchase-order-discrepancies');
  assert.equal(listed.statusCode, 200);
  assert.deepEqual(listed.json().map(({ id }) => id), [report.json().id]);
  const resolutionUrl = `/api/v1/purchase-orders/${order.id}/discrepancies/${report.json().id}/resolve`;
  const resolutionBody = { expectedVersion: 1, resolutionNote: 'Supplier issued a replacement shipment', resolutionAction: 'replacement' };
  const resolved = await post(app, resolutionUrl, resolutionBody, 'po-discrepancy-resolve-0001');
  assert.equal(resolved.statusCode, 200, JSON.stringify(resolved.json()));
  assert.equal(resolved.json().status, 'resolved');
  assert.equal(resolved.json().version, 2);
  assert.equal(resolved.json().resolutionAction, 'replacement');
  const resolvedReplay = await post(app, resolutionUrl, resolutionBody, 'po-discrepancy-resolve-0001');
  assert.equal(resolvedReplay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(resolvedReplay.json(), resolved.json());

  const orders = await app.inject('/api/v1/purchase-orders');
  const unchanged = orders.json().find((candidate) => candidate.id === order.id);
  assert.deepEqual(unchanged.lines.map(({ ordered, received, outstanding }) => ({ ordered, received, outstanding })), [
    { ordered: '4', received: '0', outstanding: '4' },
  ]);
  const db = new DatabaseSync(app.dbPath);
  try {
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?').get(DEMO_TENANT_ID).count), movementsBefore);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM purchase_receipt_lines WHERE tenant_id = ?').get(DEMO_TENANT_ID).count), 0);
    assert.equal(Number(db.prepare(`SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND resource_id = ?
      AND action LIKE 'procurement.purchase_order.discrepancy.%'`).get(DEMO_TENANT_ID, report.json().id).count), 2);
    const resolveAudit = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND resource_id = ?
      AND action = 'procurement.purchase_order.discrepancy.resolve'`).get(DEMO_TENANT_ID, report.json().id);
    assert.equal(JSON.parse(resolveAudit.details_json).resolutionAction, 'replacement');
  } finally {
    db.close();
  }
});

test('ASN API scopes warehouse access, replays transitions, and has no stock or receipt effects', async (t) => {
  const app = await createApp(t);
  const supplier = await post(app, '/api/v1/suppliers', { name: 'ASN API Supply' }, 'asn-api-supplier');
  const orderResponse = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id, warehouseId: 'warehouse-main', lines: [{ sku: 'MOSS-001', quantity: '4' }],
  }, 'asn-api-po');
  assert.equal(orderResponse.statusCode, 201);
  const order = orderResponse.json();
  const line = order.lines[0];
  const db = new DatabaseSync(app.dbPath);
  const movementsBefore = Number(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?').get(DEMO_TENANT_ID).count);
  db.close();
  const createUrl = `/api/v1/purchase-orders/${order.id}/advance-shipment-notices`;
  const body = { expectedArrival: '2026-12-24', trackingReference: 'DELIVERY-42', lines: [{ purchaseOrderLineId: line.id, expectedQuantity: '2' }] };
  const announced = await post(app, createUrl, body, 'asn-api-create');
  assert.equal(announced.statusCode, 201, JSON.stringify(announced.json()));
  assert.equal(announced.json().status, 'announced');
  const replay = await post(app, createUrl, body, 'asn-api-create');
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), announced.json());
  assert.equal((await app.inject('/api/v1/advance-shipment-notices')).json()[0].id, announced.json().id);

  const viewUser = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'asn.view.manager', displayName: 'ASN View Manager', password: 'ASN-access-test-42', role: 'warehouse_manager',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
  } });
  assert.equal(viewUser.statusCode, 201);
  const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'asn.view.manager', password: 'ASN-access-test-42' } });
  const viewHeaders = { cookie: String(login.headers['set-cookie']).split(';')[0], 'x-csrf-token': login.json().csrfToken };
  const visibleNotices = await app.rawInject({ method: 'GET', url: '/api/v1/advance-shipment-notices', headers: viewHeaders });
  assert.equal(visibleNotices.statusCode, 200);
  assert.deepEqual(visibleNotices.json().map((notice) => notice.id), [announced.json().id]);
  const forbidden = await app.rawInject({ method: 'POST', url: `/api/v1/advance-shipment-notices/${announced.json().id}/arrive`,
    headers: { ...viewHeaders, 'idempotency-key': 'asn-view-arrive' }, payload: { expectedVersion: 1 } });
  assert.equal(forbidden.statusCode, 403);
  assert.equal(forbidden.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const arriveUrl = `/api/v1/advance-shipment-notices/${announced.json().id}/arrive`;
  const arrived = await post(app, arriveUrl, { expectedVersion: 1 }, 'asn-api-arrive');
  assert.equal(arrived.statusCode, 200);
  assert.equal(arrived.json().status, 'arrived');
  const arrivedReplay = await post(app, arriveUrl, { expectedVersion: 1 }, 'asn-api-arrive');
  assert.equal(arrivedReplay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(arrivedReplay.json(), arrived.json());
  const finalDb = new DatabaseSync(app.dbPath);
  try {
    assert.equal(Number(finalDb.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?').get(DEMO_TENANT_ID).count), movementsBefore);
    assert.equal(Number(finalDb.prepare('SELECT COUNT(*) AS count FROM purchase_receipt_lines WHERE tenant_id = ?').get(DEMO_TENANT_ID).count), 0);
    assert.equal(Number(finalDb.prepare('SELECT received_milli FROM purchase_order_lines WHERE tenant_id = ? AND id = ?').get(DEMO_TENANT_ID, line.id).received_milli), 0);
  } finally { finalDb.close(); }
});

test('purchase-order discrepancy API enforces warehouse access for reporting, listing and resolution', async (t) => {
  const app = await createApp(t);
  const supplier = await post(app, '/api/v1/suppliers', { name: 'Discrepancy Access Supply' }, 'po-discrepancy-access-supplier');
  assert.equal(supplier.statusCode, 201, JSON.stringify(supplier.json()));
  const orderResponse = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id, warehouseId: 'warehouse-main', lines: [{ sku: 'MOSS-001', quantity: '2' }],
  }, 'po-discrepancy-access-order');
  assert.equal(orderResponse.statusCode, 201, JSON.stringify(orderResponse.json()));
  const order = orderResponse.json();
  const line = order.lines[0];
  const reportUrl = `/api/v1/purchase-orders/${order.id}/lines/${line.id}/discrepancies`;
  const report = await post(app, reportUrl, {
    kind: 'shortage', observedQuantity: '0', note: 'Supplier confirms missing units',
  }, 'po-discrepancy-access-report');
  assert.equal(report.statusCode, 201, JSON.stringify(report.json()));
  const resolveUrl = `/api/v1/purchase-orders/${order.id}/discrepancies/${report.json().id}/resolve`;

  const createAndLogin = async (username, role, warehouseGrants) => {
    const password = 'Discrepancy-access-test-42';
    const created = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
      username, displayName: username, password, role, warehouseGrants,
    } });
    assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
    const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    assert.equal(login.statusCode, 200, JSON.stringify(login.json()));
    return {
      cookie: String(login.headers['set-cookie']).split(';')[0],
      csrfToken: login.json().csrfToken,
    };
  };
  const viewOperator = await createAndLogin('discrepancy.view.operator', 'operator', [
    { warehouseId: 'warehouse-main', accessLevel: 'view' },
  ]);
  const noAccessOperator = await createAndLogin('discrepancy.noaccess.operator', 'operator', []);
  const viewManager = await createAndLogin('discrepancy.view.manager', 'warehouse_manager', [
    { warehouseId: 'warehouse-main', accessLevel: 'view' },
  ]);

  const viewList = await app.rawInject({ url: '/api/v1/purchase-order-discrepancies', headers: viewOperator });
  assert.equal(viewList.statusCode, 200);
  assert.deepEqual(viewList.json().map(({ id }) => id), [report.json().id]);
  const viewCannotReport = await app.rawInject({
    method: 'POST', url: reportUrl,
    headers: { ...viewOperator, 'x-csrf-token': viewOperator.csrfToken, 'idempotency-key': 'view-operator-discrepancy-report' },
    payload: { kind: 'shortage', observedQuantity: '0', note: 'Operator cannot report from a view grant' },
  });
  assert.equal(viewCannotReport.statusCode, 403);
  assert.equal(viewCannotReport.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const noAccessList = await app.rawInject({ url: '/api/v1/purchase-order-discrepancies', headers: noAccessOperator });
  assert.equal(noAccessList.statusCode, 200);
  assert.deepEqual(noAccessList.json(), []);
  const noAccessCannotReport = await app.rawInject({
    method: 'POST', url: reportUrl,
    headers: { ...noAccessOperator, 'x-csrf-token': noAccessOperator.csrfToken, 'idempotency-key': 'unassigned-operator-discrepancy-report' },
    payload: { kind: 'shortage', observedQuantity: '0', note: 'Operator lacks warehouse access' },
  });
  assert.equal(noAccessCannotReport.statusCode, 403);
  assert.equal(noAccessCannotReport.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const managerCannotResolve = await app.rawInject({
    method: 'POST', url: resolveUrl,
    headers: { ...viewManager, 'x-csrf-token': viewManager.csrfToken, 'idempotency-key': 'view-manager-discrepancy-resolve' },
    payload: { expectedVersion: 1, resolutionNote: 'Manager cannot resolve with a view grant', resolutionAction: 'no_action' },
  });
  assert.equal(managerCannotResolve.statusCode, 403);
  assert.equal(managerCannotResolve.json().error.code, 'WAREHOUSE_ACCESS_DENIED');
  const remainsOpen = await app.inject('/api/v1/purchase-order-discrepancies');
  assert.equal(remainsOpen.json().find(({ id }) => id === report.json().id).status, 'open');
});

test('purchase-order cancellation retains receipts, removes the PO from open metrics and blocks later receiving', async (t) => {
  const app = await createApp(t);
  const supplier = await post(app, '/api/v1/suppliers', { name: 'Cancellation API Supply' }, 'cancel-api-supplier');
  assert.equal(supplier.statusCode, 201, JSON.stringify(supplier.json()));
  const created = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id, lines: [{ sku: 'MOSS-001', quantity: '4' }],
  }, 'cancel-api-po-create');
  assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
  const purchaseOrder = created.json();
  const line = purchaseOrder.lines[0];
  const receiptUrl = `/api/v1/purchase-orders/${purchaseOrder.id}/lines/${line.id}/receive`;
  const receipt = await post(app, receiptUrl, {
    locationId: 'loc-receiving', quantity: '1', lotCode: 'CANCEL-API-LOT',
  }, 'cancel-api-po-receipt');
  assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));

  const openCountBeforeCancel = (await app.inject('/api/v1/dashboard')).json().openPurchaseOrderCount;
  const cancelUrl = `/api/v1/purchase-orders/${purchaseOrder.id}/cancel`;
  const updatedPurchaseOrder = (await app.inject('/api/v1/purchase-orders')).json().find(({ id }) => id === purchaseOrder.id);
  const staleCancellation = await post(app, cancelUrl, { expectedVersion: purchaseOrder.version }, 'cancel-api-po-stale-command');
  assert.equal(staleCancellation.statusCode, 409);
  assert.equal(staleCancellation.json().error.code, 'PURCHASE_ORDER_VERSION_CONFLICT');
  const stillOpen = (await app.inject('/api/v1/purchase-orders')).json().find(({ id }) => id === purchaseOrder.id);
  assert.equal(stillOpen.status, 'partially_received');
  const cancelPayload = { expectedVersion: updatedPurchaseOrder.version };
  const cancelled = await post(app, cancelUrl, cancelPayload, 'cancel-api-po-command');
  assert.equal(cancelled.statusCode, 200, JSON.stringify(cancelled.json()));
  assert.equal(cancelled.json().status, 'cancelled');
  assert.equal(cancelled.json().lines[0].received, '1');
  assert.equal(cancelled.json().lines[0].outstanding, '3');
  assert.equal((await app.inject('/api/v1/dashboard')).json().openPurchaseOrderCount, openCountBeforeCancel - 1);

  const replay = await post(app, cancelUrl, cancelPayload, 'cancel-api-po-command');
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), cancelled.json());

  const laterReceipt = await post(app, receiptUrl, {
    locationId: 'loc-receiving', quantity: '1', lotCode: 'CANCEL-API-LATER-LOT',
  }, 'cancel-api-po-receipt-after-cancel');
  assert.equal(laterReceipt.statusCode, 409);
  assert.equal(laterReceipt.json().error.code, 'PURCHASE_ORDER_CANCELLED');
  assert.equal(inventoryRow((await app.inject('/api/v1/inventory')).json(), 'MOSS-001', 'RCV-01').onHand, '1');
  const listed = (await app.inject('/api/v1/purchase-orders')).json().find((item) => item.id === purchaseOrder.id);
  assert.equal(listed.status, 'cancelled');
});

test('purchase-order API edits validate the version, update line snapshots and replay idempotently', async (t) => {
  const app = await createApp(t);
  const supplier = await post(app, '/api/v1/suppliers', { name: 'Edit API Supply' }, 'edit-api-supplier');
  assert.equal(supplier.statusCode, 201);
  const created = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id,
    lines: [{ sku: 'MOSS-001', quantity: '4' }, { sku: 'SPROUT-024', quantity: '2' }],
  }, 'edit-api-po-create');
  assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
  const purchaseOrder = created.json();
  const [firstLine] = purchaseOrder.lines;
  const url = `/api/v1/purchase-orders/${purchaseOrder.id}`;
  const payload = {
    expectedVersion: 1, supplierId: supplier.json().id, warehouseId: purchaseOrder.warehouseId, expectedDate: null,
    lines: [{ lineId: firstLine.id, sku: 'MOSS-001', quantity: '6' }, { sku: 'SPROUT-024', quantity: '3' }],
  };
  const updated = await app.inject({ method: 'PATCH', url, payload, headers: { 'idempotency-key': 'edit-api-po-command' } });
  assert.equal(updated.statusCode, 200, JSON.stringify(updated.json()));
  assert.equal(updated.json().version, 2);
  assert.equal(updated.json().expectedDate, null);
  assert.deepEqual(updated.json().lines.map(({ sku, ordered }) => ({ sku, ordered })), [
    { sku: 'MOSS-001', ordered: '6' }, { sku: 'SPROUT-024', ordered: '3' },
  ]);
  const replay = await app.inject({ method: 'PATCH', url, payload, headers: { 'idempotency-key': 'edit-api-po-command' } });
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), updated.json());
  const stale = await app.inject({ method: 'PATCH', url, payload, headers: { 'idempotency-key': 'edit-api-po-stale-command' } });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error.code, 'PURCHASE_ORDER_VERSION_CONFLICT');
});

test('help provides local bilingual instructions scoped to the signed-in role',async t=>{
  const app=await createApp(t);
  const {searchGuides}=await import('../apps/web/src/help-search.ts');
  assert.equal((await app.rawInject({url:'/api/v1/help'})).statusCode,401);
  const response=await app.inject('/api/v1/help?locale=de');
  assert.equal(response.statusCode,200,response.body);
  assert.match(response.headers['cache-control'],/no-store/);
  const guides=response.json();
  const [user]=searchGuides(guides,'Wo kann ich einen Nutzer hinzufügen?');
  assert.equal(user.id,'users');
  assert.equal(user.allowed,true);
  assert.match(user.instruction,/Benutzer anlegen/);
  assert.equal(searchGuides(guides,'Buchungsentwurf')[0].id,'shipment-journal');
  assert.equal(searchGuides(guides,'Datenumfang prüfen')[0].id,'reset-preview');
  assert.equal(searchGuides(guides,'Promptverlauf')[0].id,'brain-history');
  assert.equal(searchGuides(guides,'Auftragsbestätigung')[0].id,'order-confirmation');
  assert.equal(searchGuides(guides,'Modell wechseln')[0].id,'brain-provider');
  assert.equal(searchGuides(guides,'Notfallmeldung')[0].id,'broadcasts');
  assert.equal(searchGuides(guides,'Privatnachricht')[0].id,'messages');
  assert.equal(searchGuides(guides,'Lagerplatznotiz')[0].id,'context-notes');
  assert.equal(searchGuides(guides,'Etikettenbogen')[0].id,'barcode-labels');
  assert.equal(searchGuides(guides,'zerbrechlich')[0].id,'handling-markers');
  assert.equal(searchGuides(guides,'Beispieldaten')[0].id,'initial-samples');
  assert.equal(searchGuides(guides,'Wie kann ich mich abmelden?')[0].id,'shared-device-logout');
  assert.deepEqual(searchGuides(guides,'nosuchword'),[]);
  assert.equal((await app.inject('/api/v1/help?locale=zz')).statusCode,400);
  const credentials={username:'help.viewer',password:crypto.randomUUID()};
  const created=await app.inject({method:'POST',url:'/api/v1/users',payload:{...credentials,displayName:'Help Viewer',role:'viewer'}});
  assert.equal(created.statusCode,201);
  const login=await app.rawInject({method:'POST',url:'/api/v1/auth/login',payload:credentials});
  const headers={cookie:login.headers['set-cookie'].split(';')[0]};
  const viewer=await app.rawInject({url:'/api/v1/help?locale=en',headers});
  assert.equal(viewer.statusCode,200);
  const [logout]=searchGuides(viewer.json(),'Sign out on shared device');
  assert.equal(logout.id,'shared-device-logout');
  assert.equal(logout.allowed,true);
  assert.match(logout.instruction,/unsent tasks/);
  const [restricted]=searchGuides(viewer.json(),'How do I add a user?');
  assert.equal(restricted.id,'users');
  assert.equal(restricted.allowed,false);
  assert.match(restricted.instruction,/Ask a workspace administrator/);
  assert.doesNotMatch(restricted.instruction,/choose Add user/);
  assert.equal(viewer.json().find(item=>item.id==='change-password').allowed,true);
  assert.equal(viewer.json().find(item=>item.id==='reset-preview').allowed,false);
  assert.equal(viewer.json().find(item=>item.id==='brain-history').allowed,false);
  assert.equal(viewer.json().find(item=>item.id==='brain-provider').allowed,false);
  assert.equal(viewer.json().find(item=>item.id==='broadcasts').allowed,false);
  assert.equal(viewer.json().find(item=>item.id==='messages').allowed,true);
  assert.equal(viewer.json().find(item=>item.id==='handling-markers').allowed,false);
  const assistUrl='/api/v1/brain/assist';
  const payload={locale:'de',message:'Wo kann ich einen Nutzer hinzufügen?',localOnly:true};
  const answer=await app.inject({method:'POST',url:assistUrl,payload});
  assert.equal(answer.statusCode,200,answer.body);
  assert.deepEqual(answer.json().usedTools,['help.search']);
  assert.equal(answer.json().providerId,'squirrel-local');
  assert.match(answer.json().answer,/Benutzer anlegen/);
  assert.equal(answer.json().userProposal,undefined);
  const resetInfo=await app.inject({method:'POST',url:assistUrl,payload:{...payload,message:'Wie kann ich den Arbeitsbereich zurücksetzen?'}});
  assert.deepEqual(resetInfo.json().usedTools,['help.search']);
  assert.match(resetInfo.json().answer,/Vorschau löscht keine Daten/);
  const samplesInfo=await app.inject({method:'POST',url:assistUrl,payload:{...payload,locale:'en',message:'Help: sample data'}});
  assert.match(samplesInfo.json().answer,/Include sample data/);
  const restrictedAnswer=await app.rawInject({method:'POST',url:assistUrl,
    headers:{...headers,'x-csrf-token':login.json().csrfToken},payload});
  assert.equal(restrictedAnswer.statusCode,200,restrictedAnswer.body);
  assert.match(restrictedAnswer.json().answer,/Bitte einen Admin/);
  assert.doesNotMatch(restrictedAnswer.json().answer,/Benutzer anlegen/);
  const missing=await app.inject({method:'POST',url:assistUrl,payload:{...payload,message:'Hilfe: Unbekanntxyz'}});
  assert.match(missing.json().answer,/Kein passendes Hilfethema/);

});

test('order workflows turn real sales and purchase events into separate pending drafts exactly once', async t => {
  const sent=[];
  const app=await createApp(t,{mailRelay:{allows:()=>true,submit:async request=>{sent.push(request);}}});
  for(const [id,eventType] of [['sales','orders.create_and_reserve'],['purchase','procurement.purchase_order.create']]){
    const definition={schemaVersion:1,id,name:id,trigger:{eventType},steps:[
      {id:'warehouse',kind:'condition',field:'event.payload.details.warehouseCode',operator:'equals',value:'WH-MAIN'},
      {id:'draft',kind:'email_draft',recipient:id+'@example.test',subject:'Review {{orderNumber}}',
        message:'Warehouse {{warehouseCode}}'+(id==='sales'?' · {{backorderedQuantity}}':'')},
      {id:'send',kind:'email_send'},
    ]};
    const saved=await app.inject({method:'POST',url:'/api/v1/workflows',payload:{definition,active:true}});
    assert.equal(saved.statusCode,201,saved.body);
  }
  const supplier=await post(app,'/api/v1/suppliers',{name:'Workflow supplier'},'flow-supplier');
  assert.equal(supplier.statusCode,201,supplier.body);
  const lines=[{sku:'MOSS-001',quantity:'1'}];
  const purchase=await post(app,'/api/v1/purchase-orders',{supplierId:supplier.json().id,lines},'flow-purchase');
  const sales=await post(app,'/api/v1/orders',{customerName:'Workflow customer',lines},'flow-sales');
  for(const response of [purchase,sales]){
    assert.equal(response.statusCode,201,response.body);
    assert.ok(response.json().orderNumber);
  }
  const db=new DatabaseSync(app.dbPath);
  try {
    const queue=new SqliteWorkflowQueueRepository(db);
    const runtime=new SqliteWorkflowRuntimeRepository(db,new SqliteAuditEventRepository(db),queue);
    for(let i=0;i<2;i++){
      await runWorkerBatch(queue,runtime,'order-test',{limit:100});
      const drafts=await app.inject('/api/v1/workflow-email-drafts');
      assert.equal(drafts.statusCode,200,drafts.body);
      assert.deepEqual(drafts.json().map(d=>[d.recipient,d.subject,d.message,d.delivery]).sort(),[
        ['purchase@example.test','Review '+purchase.json().orderNumber,'Warehouse WH-MAIN','pending'],
        ['sales@example.test','Review '+sales.json().orderNumber,'Warehouse WH-MAIN · 0','pending'],
      ]);
      assert.deepEqual(sent,[]);
    }
  } finally {db.close();}
});

test('workflow product preview matches real product events without sending duplicate notifications', async t => {
  const sent=[];
  let enabled=false;
  const app = await createApp(t,{mailRelay:{
    allows:()=>enabled,submit:async request=>{sent.push(request);if(request.subject==='New UNKNOWN')throw new Error('test timeout');},
  }});
  const productFlow = {
    schemaVersion: 1, id: 'product-alert', name: 'New plants', trigger: {eventType:'catalog.product.create'},
    steps: [
      {id:'type',kind:'condition',field:'event.aggregateType',operator:'equals',value:'product'},
      {id:'category',kind:'condition',field:'event.payload.details.category',operator:'equals',value:'Plants'},
      {id:'notify',kind:'notification',severity:'info',title:'New plant',message:'Check the new plant.'},
      {id:'draft',kind:'email_draft',recipient:'team@example.test',subject:'New {{sku}}',message:'Review {{category}}'},
      {id:'rewrite',kind:'brain_rewrite',tone:'friendly'},
      {id:'request',kind:'email_send'},
    ],
  };
  const saved = await app.inject({method:'POST',url:'/api/v1/workflows',payload:{definition:productFlow,active:true}});
  assert.equal(saved.statusCode,201,saved.body);
  const notifications = async () => (await app.inject({url:'/api/v1/workflow-notifications'})).json();
  for (const category of ['Plants','Tools']) {
    const preview = await app.inject({method:'POST',url:'/api/v1/workflows/dry-run/sample',payload:{definition:productFlow,details:{category,sku:'FLOW-'+category.toUpperCase()}}});
    assert.equal(preview.statusCode,200,preview.body);
    assert.equal(preview.json().plan.status,category==='Plants'?'completed':'skipped');
    const product = await app.inject({method:'POST',url:'/api/v1/products',payload:{
      sku:'FLOW-'+category.toUpperCase(),name:'Test '+category,category,uom:'each',reorderPoint:'0',
    }});
    assert.equal(product.statusCode,201,product.body);
  }
  assert.deepEqual(await notifications(),[]);
  const db = new DatabaseSync(app.dbPath);
  try {
    const queue = new SqliteWorkflowQueueRepository(db);
    const runtime = new SqliteWorkflowRuntimeRepository(db,new SqliteAuditEventRepository(db),queue);
    for (let i=0;i<2;i++) {
      await runWorkerBatch(queue,runtime,'product-test',{limit:100});
      assert.deepEqual((await notifications()).map(n=>n.title),['New plant']);
      const drafts = await app.inject({url:'/api/v1/workflow-email-drafts'});
      assert.equal(drafts.statusCode,200,drafts.body);
      assert.deepEqual(drafts.json().map(d=>[d.recipient,d.subject,d.message,d.workflowVersion]),[['team@example.test','New FLOW-PLANTS','Review Plants',1]]);
    }
    const readDrafts=async()=> (await app.inject('/api/v1/workflow-email-drafts')).json();
    const [draft]=await readDrafts();
    assert.equal(draft.delivery,'pending');
    assert.equal(sent.length,0);
    const decide=(item,decision='send')=>app.inject({method:'POST',url:'/api/v1/workflow-email-drafts/'+item.id+'/decision',
      payload:{decision,actionDigest:item.actionDigest}});
    assert.equal((await decide({...draft,actionDigest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await decide(draft)).statusCode,409);
    assert.equal(sent.length,0);
    enabled=true;
    const requests=[];
    t.mock.method(globalThis,'fetch',async (url,options)=>{
      requests.push(JSON.parse(options.body));
      return Response.json({choices:[{message:{content:'Please review Plants.'}}]});
    });
    const configure=await app.inject({method:'PUT',url:'/api/v1/brain/configuration/local',
      payload:{providerKind:'openai-compatible',baseUrl:'http://127.0.0.1:1234/v1',model:'local-test-model'}});
    assert.equal(configure.statusCode,200,configure.body);
    const rewrite=(item,decision)=>app.inject({method:'POST',url:'/api/v1/workflow-email-drafts/'+item.id+'/rewrite',
      payload:{decision,actionDigest:item.actionDigest}});
    assert.equal(draft.brainTone,'friendly');
    const proposed=await rewrite(draft,'suggest');
    assert.equal(proposed.statusCode,200,proposed.body);
    assert.equal(requests.length,1);
    assert.equal(requests[0].messages[1].content,'Review Plants');
    assert.equal(requests[0].tools,undefined);
    assert.ok(!JSON.stringify(requests).includes('team@example.test'));
    const [review]=await readDrafts();
    assert.equal(review.message,draft.message);
    assert.equal(review.suggestion,'Please review Plants.');
    assert.equal((await decide(review)).statusCode,409);
    assert.equal((await rewrite(draft,'apply')).statusCode,409);
    assert.equal((await rewrite(review,'apply')).statusCode,200);
    const [approved]=await readDrafts();
    assert.equal(approved.originalMessage,draft.message);
    assert.equal(approved.suggestion,null);
    assert.equal((await decide(draft)).statusCode,409);
    assert.equal(sent.length,0);
    const attempts=await Promise.all([decide(approved),decide(approved)]);
    assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409],attempts.map(r=>r.body).join(' '));
    assert.deepEqual(sent.map(r=>[r.subject,r.recipient,r.message,r.idempotencyKey]),[['New FLOW-PLANTS','team@example.test','Please review Plants.',approved.actionDigest]]);
    assert.equal((await readDrafts())[0].delivery,'accepted');
    for (const sku of ['CANCEL','UNKNOWN','ARCHIVED']) {
      const created=await app.inject({method:'POST',url:'/api/v1/products',payload:{sku,name:sku,category:'Plants',uom:'each',reorderPoint:'0'}});
      assert.equal(created.statusCode,201,created.body);
      await runWorkerBatch(queue,runtime,'product-test',{limit:100});
      const item=(await readDrafts()).find(d=>d.subject==='New '+sku);
      if (sku==='ARCHIVED') {
        const archive=await app.inject({method:'POST',url:'/api/v1/workflows/product-alert/archive',payload:{expectedVersion:1,confirmArchive:true}});
        assert.equal(archive.statusCode,200,archive.body);
      } else {
        const result=await decide(item,sku==='CANCEL'?'reject':'send');
        assert.equal(result.json().delivery,sku==='CANCEL'?'rejected':'unknown',result.body);
      }
      assert.equal((await decide(item)).statusCode,409);
    }
    assert.equal(sent.length,2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='workflow.email.sending'").get().n,2);
  } finally { db.close(); }
});

test('workflow API versions safe definitions, runs a side-effect-free dry-run and enforces workflow permissions', async (t) => {
  const app = await createApp(t);
  const definition = {
    schemaVersion: 1, id: 'inventory.review-variance', name: 'Review count variance',
    trigger: { eventType: 'inventory.count.post' },
    steps: [
      { id: 'variance', kind: 'condition', field: 'event.payload.details.variance', operator: 'not_equals', value: '0' },
      { id: 'approval', kind: 'approval', message: 'Review this count adjustment.', expiresAfterMinutes: 60 },
      { id:'review-mail', kind:'email_draft', recipient:'counts@example.test', subject:'Count {{sku}}', message:'Variance {{variance}}' },
      { id: 'notify', kind: 'notification', severity: 'warning', title: 'Adjustment approved', message: 'Follow up on the count.' },
    ],
  };
  const sampleEvent = {
    id: 'sample-event-1', tenantId: 'demo-leafypaw', eventType: 'inventory.count.post',
    aggregateType: 'inventory_movement', aggregateId: 'movement-sample',
    payload: { actorId: 'demo-admin', details: { variance: '-2' } }, occurredAt: '2026-12-03T10:00:00.000Z',
  };

  const db = new DatabaseSync(app.dbPath);
  const outboxBefore = Number(db.prepare('SELECT COUNT(*) AS count FROM event_outbox').get().count);
  const dryRun = await app.inject({ method: 'POST', url: '/api/v1/workflows/dry-run', payload: { definition, event: sampleEvent } });
  assert.equal(dryRun.statusCode, 200, JSON.stringify(dryRun.json()));
  assert.equal(dryRun.json().status, 'dry_run');
  assert.equal(dryRun.json().plan.status, 'waiting_approval');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM event_outbox').get().count), outboxBefore, 'dry run must not create outbox events');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM workflow_runs').get().count), 0);

  const unsafeDefinition = structuredClone(definition);
  unsafeDefinition.steps[0].expression = 'process.env';
  const rejected = await app.inject({ method: 'POST', url: '/api/v1/workflows/dry-run', payload: { definition: unsafeDefinition, event: sampleEvent } });
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.json().error.code, 'WORKFLOW_DEFINITION_INVALID');

  const created = await app.inject({ method: 'POST', url: '/api/v1/workflows', payload: { definition } });
  assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
  assert.equal(created.json().active, false, 'new workflows default to inactive');
  assert.equal(created.json().version, 1);
  const updated = await app.inject({ method: 'PUT', url: '/api/v1/workflows/inventory.review-variance', payload: {
    expectedVersion: 1, definition, active: true,
  } });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().version, 2);
  assert.equal(updated.json().active, true);
  const stale = await app.inject({ method: 'PUT', url: '/api/v1/workflows/inventory.review-variance', payload: {
    expectedVersion: 1, definition, active: false,
  } });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error.code, 'WORKFLOW_VERSION_CONFLICT');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM workflow_definition_versions WHERE workflow_id = ?')
    .get('inventory.review-variance').count), 2);
  assert.equal(db.prepare('SELECT status FROM event_outbox WHERE event_type = ? ORDER BY occurred_at DESC LIMIT 1')
    .get('workflow.definition.update').status, 'pending');

  const manager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'warehouse-manager', displayName: 'Warehouse Manager', password: 'Manager-test-pass-42', role: 'warehouse_manager',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
  } });
  assert.equal(manager.statusCode, 201);
  const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'warehouse-manager', password: 'Manager-test-pass-42',
  } });
  assert.equal(login.statusCode, 200);
  const setCookie = login.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie : [setCookie]).filter(Boolean).map((value) => String(value).split(';')[0]).join('; ');
  const managerHeaders = { cookie, 'x-csrf-token': login.json().csrfToken };
  const readable = await app.rawInject({ method: 'GET', url: '/api/v1/workflows', headers: managerHeaders });
  assert.equal(readable.statusCode, 200);
  assert.equal(readable.json().length, 1);
  const approvals = await app.rawInject({ method: 'GET', url: '/api/v1/workflow-approvals', headers: managerHeaders });
  assert.equal(approvals.statusCode, 200);
  assert.deepEqual(approvals.json(), []);

  const inventory = await app.inject('/api/v1/inventory');
  const countTarget = inventoryRow(inventory.json(), 'MOSS-001', 'A-02-01');
  const count = await post(app, '/api/v1/counts', {
    sku: 'MOSS-001', locationId: 'loc-a02', lotId: countTarget.lots[0].id,
    countedQuantity: '10', reason: 'Workflow approval integration check',
  }, 'workflow-approval-integration-count');
  assert.equal(count.statusCode, 201, JSON.stringify(count.json()));
  assert.equal(count.json().variance, '-1');
  const countDecision = await app.rawInject({
    method: 'POST', url: `/api/v1/cycle-count-adjustments/${count.json().countId}/decision`,
    headers: { ...managerHeaders, 'idempotency-key': 'workflow-approval-integration-count-approve' },
    payload: { decision: 'approved' },
  });
  assert.equal(countDecision.statusCode, 200, JSON.stringify(countDecision.json()));
  const workflowQueue = new SqliteWorkflowQueueRepository(db);
  const workflowRepository = new SqliteWorkflowRuntimeRepository(db, new SqliteAuditEventRepository(db), workflowQueue);
  const workerResult = await runWorkerBatch(workflowQueue, workflowRepository, 'workflow-api-integration', { limit: 100 });
  assert.equal(workerResult.runsCreated, 1);

  const pending = await app.rawInject({ method: 'GET', url: '/api/v1/workflow-approvals', headers: managerHeaders });
  assert.equal(pending.statusCode, 200);
  assert.equal(pending.json().length, 1);
  const approval = pending.json()[0];
  const draftsUrl='/api/v1/workflow-email-drafts';
  assert.deepEqual((await app.inject(draftsUrl)).json(),[]);
  assert.equal((await app.rawInject({method:'GET',url:draftsUrl,headers:managerHeaders})).statusCode,403);
  const archiveUrl='/api/v1/workflows/inventory.review-variance/archive';
  const archive=(expectedVersion,confirmArchive=true)=>app.inject({method:'POST',url:archiveUrl,payload:{expectedVersion,confirmArchive}});
  const restricted=await app.rawInject({method:'POST',url:archiveUrl,headers:managerHeaders,payload:{expectedVersion:2,confirmArchive:true}});
  assert.equal(restricted.statusCode,403);
  assert.equal((await archive(2,false)).statusCode,400);
  assert.equal((await archive(1)).statusCode,409);
  assert.equal((await archive(2)).statusCode,200);
  assert.equal((await archive(2)).statusCode,404);
  assert.deepEqual((await app.inject('/api/v1/workflows')).json(),[]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_log WHERE action='workflow.definition.archive'").get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM workflow_definition_versions WHERE workflow_id=?').get(definition.id).n,2);
  assert.equal((await app.inject({method:'PUT',url:'/api/v1/workflows/'+definition.id,payload:{definition,expectedVersion:2,active:true}})).statusCode,404);
  assert.equal((await app.inject({method:'POST',url:'/api/v1/workflows',payload:{definition}})).statusCode,409);
  const staleDigest = await app.rawInject({ method: 'POST', url: `/api/v1/workflow-approvals/${approval.id}`, headers: managerHeaders,
    payload: { decision: 'approve', actionDigest: '0'.repeat(64) } });
  assert.equal(staleDigest.statusCode, 409);
  assert.equal(staleDigest.json().error.code, 'WORKFLOW_APPROVAL_DIGEST_MISMATCH');
  const decision = await app.rawInject({ method: 'POST', url: `/api/v1/workflow-approvals/${approval.id}`, headers: managerHeaders,
    payload: { decision: 'approve', actionDigest: approval.actionDigest } });
  assert.equal(decision.statusCode, 200, JSON.stringify(decision.json()));
  assert.equal(decision.json().status, 'approved');

  const runs = await app.rawInject({ method: 'GET', url: '/api/v1/workflow-runs', headers: managerHeaders });
  assert.equal(runs.statusCode, 200);
  assert.equal(runs.json().length, 1);
  assert.equal(runs.json()[0].status, 'completed');
  const notifications = await app.rawInject({ method: 'GET', url: '/api/v1/workflow-notifications', headers: managerHeaders });
  assert.equal(notifications.statusCode, 200);
  assert.equal(notifications.json().length, 1);
  assert.equal(notifications.json()[0].title, 'Adjustment approved');
  const approvedDrafts = (await app.inject(draftsUrl)).json();
  assert.deepEqual(approvedDrafts.map(d=>[d.workflowVersion,d.subject,d.message]),[[2,'Count MOSS-001','Variance -1']]);

  const managerCreate = await app.rawInject({ method: 'POST', url: '/api/v1/workflows', headers: managerHeaders, payload: { definition } });
  assert.equal(managerCreate.statusCode, 403);
  db.close();
});

test('outbox dead letters are admin-only and replay once with a reason audit', async (t) => {
  const app = await createApp(t);
  const db = new DatabaseSync(app.dbPath);
  try {
    const eventId = appendAuditEvent(db, {
      tenantId: 'demo-leafypaw', actorId: 'test-actor', action: 'test.dead-letter',
      resourceType: 'order', resourceId: 'order-dead-letter',
    });
    db.prepare(`UPDATE event_outbox SET status = 'dead_lettered', attempts = 4, last_error = 'Handler failed'
      WHERE tenant_id = ? AND id = ?`).run('demo-leafypaw', eventId);

    const listed = await app.inject('/api/v1/outbox/dead-letters');
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(listed.json().find((event) => event.id === eventId), {
      id: eventId, eventType: 'test.dead-letter', aggregateType: 'order', aggregateId: 'order-dead-letter',
      attempts: 4, lastError: 'Handler failed', occurredAt: listed.json().find((event) => event.id === eventId).occurredAt,
    });

    const createdManager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
      username: 'outbox-manager', displayName: 'Outbox Manager', password: 'Manager-test-pass-42', role: 'warehouse_manager',
    } });
    assert.equal(createdManager.statusCode, 201);
    const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
      username: 'outbox-manager', password: 'Manager-test-pass-42',
    } });
    assert.equal(login.statusCode, 200);
    const managerHeaders = {
      cookie: String(login.headers['set-cookie']).split(';')[0], 'x-csrf-token': login.json().csrfToken,
    };
    const deniedList = await app.rawInject({ method: 'GET', url: '/api/v1/outbox/dead-letters', headers: managerHeaders });
    assert.equal(deniedList.statusCode, 403);
    const deniedReplay = await app.rawInject({ method: 'POST', url: `/api/v1/outbox/dead-letters/${eventId}/replay`,
      headers: managerHeaders, payload: { reason: 'Retry after the fix' } });
    assert.equal(deniedReplay.statusCode, 403);

    const blankReason = await app.inject({ method: 'POST', url: `/api/v1/outbox/dead-letters/${eventId}/replay`,
      payload: { reason: '   ' } });
    assert.equal(blankReason.statusCode, 400);
    assert.equal(blankReason.json().error.code, 'OUTBOX_REPLAY_REASON_INVALID');
    const replay = await app.inject({ method: 'POST', url: `/api/v1/outbox/dead-letters/${eventId}/replay`,
      payload: { reason: 'Handler configuration corrected' } });
    assert.equal(replay.statusCode, 200, JSON.stringify(replay.json()));
    assert.equal(replay.json().status, 'pending');
    assert.equal(replay.json().previousAttempts, 4);
    const state = db.prepare('SELECT status, attempts, last_error FROM event_outbox WHERE id = ?').get(eventId);
    assert.deepEqual({ ...state }, { status: 'pending', attempts: 0, last_error: null });
    const audit = db.prepare(`SELECT action, details_json FROM audit_log WHERE resource_id = ? AND action = 'system.outbox.dead_letter.replay'`)
      .get(eventId);
    assert.ok(audit);
    assert.deepEqual(JSON.parse(audit.details_json), {
      reason: 'Handler configuration corrected', previousAttempts: 4, previousError: 'Handler failed',
    });
    const duplicate = await app.inject({ method: 'POST', url: `/api/v1/outbox/dead-letters/${eventId}/replay`,
      payload: { reason: 'Retry after the fix' } });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json().error.code, 'OUTBOX_EVENT_NOT_DEAD_LETTERED');
  } finally {
    db.close();
  }
});

test('scheduled-job dead letters are admin-only and replay once with a reason audit', async (t) => {
  const app = await createApp(t);
  const db = new DatabaseSync(app.dbPath);
  try {
    const queue = new SqliteWorkflowQueueRepository(db);
    const queued = await queue.enqueueApprovalExpiry({
      tenantId: 'demo-leafypaw', approvalId: 'approval-job-dead-letter',
      scheduledAt: '2026-12-03T11:00:00.000Z', createdAt: '2026-12-03T10:00:00.000Z',
    });
    db.prepare(`UPDATE background_jobs SET status = 'dead_lettered', attempts = 4, last_error = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ?`).run('Expiry handler failed', '2026-12-03T10:30:00.000Z', 'demo-leafypaw', queued.jobId);

    const listed = await app.inject('/api/v1/background-jobs/dead-letters');
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(listed.json().find((job) => job.id === queued.jobId), {
      id: queued.jobId, jobType: 'workflow.approval.expire', targetId: 'approval-job-dead-letter',
      workflowVersion: null, scheduledAt: '2026-12-03T11:00:00.000Z', attempts: 4,
      lastError: 'Expiry handler failed', failedAt: '2026-12-03T10:30:00.000Z',
    });

    const createdManager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
      username: 'job-manager', displayName: 'Job Manager', password: 'Manager-test-pass-42', role: 'warehouse_manager',
    } });
    assert.equal(createdManager.statusCode, 201);
    const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
      username: 'job-manager', password: 'Manager-test-pass-42',
    } });
    assert.equal(login.statusCode, 200);
    const managerHeaders = {
      cookie: String(login.headers['set-cookie']).split(';')[0], 'x-csrf-token': login.json().csrfToken,
    };
    const deniedList = await app.rawInject({ method: 'GET', url: '/api/v1/background-jobs/dead-letters', headers: managerHeaders });
    assert.equal(deniedList.statusCode, 403);
    const deniedReplay = await app.rawInject({ method: 'POST', url: `/api/v1/background-jobs/dead-letters/${queued.jobId}/replay`,
      headers: managerHeaders, payload: { reason: 'Retry after the fix' } });
    assert.equal(deniedReplay.statusCode, 403);

    const blankReason = await app.inject({ method: 'POST', url: `/api/v1/background-jobs/dead-letters/${queued.jobId}/replay`,
      payload: { reason: '   ' } });
    assert.equal(blankReason.statusCode, 400);
    assert.equal(blankReason.json().error.code, 'BACKGROUND_JOB_REPLAY_REASON_INVALID');
    const replay = await app.inject({ method: 'POST', url: `/api/v1/background-jobs/dead-letters/${queued.jobId}/replay`,
      payload: { reason: 'Expiry handler configuration corrected' } });
    assert.equal(replay.statusCode, 200, JSON.stringify(replay.json()));
    assert.equal(replay.json().status, 'pending');
    assert.equal(replay.json().previousAttempts, 4);
    const state = db.prepare('SELECT status, attempts, last_error FROM background_jobs WHERE id = ?').get(queued.jobId);
    assert.deepEqual({ ...state }, { status: 'pending', attempts: 0, last_error: null });
    const audit = db.prepare(`SELECT action, details_json FROM audit_log
      WHERE resource_id = ? AND action = 'system.background_job.dead_letter.replay'`).get(queued.jobId);
    assert.ok(audit);
    assert.deepEqual(JSON.parse(audit.details_json), {
      reason: 'Expiry handler configuration corrected', jobType: 'workflow.approval.expire',
      targetId: 'approval-job-dead-letter', workflowVersion: null,
      scheduledAt: '2026-12-03T11:00:00.000Z', previousAttempts: 4, previousError: 'Expiry handler failed',
    });
    const duplicate = await app.inject({ method: 'POST', url: `/api/v1/background-jobs/dead-letters/${queued.jobId}/replay`,
      payload: { reason: 'Retry after the fix' } });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json().error.code, 'BACKGROUND_JOB_NOT_DEAD_LETTERED');
  } finally {
    db.close();
  }
});

test('connector staging and dead-letter routes are tenant-scoped and admin-only', async (t) => {
  const app = await createApp(t);
  const db = new DatabaseSync(app.dbPath);
  try {
    const actor = db.prepare("SELECT id FROM user_accounts WHERE tenant_id = ? AND username_key = 'admin'")
      .get(DEMO_TENANT_ID).id;
    const createdAt = new Date().toISOString();
    const request = (idempotencyKey) => ({
      tenantId: DEMO_TENANT_ID, connectorId: 'bridge-api-test', direction: 'inbound',
      objectType: 'products', mappingVersion: 'v1', idempotencyKey,
    });
    const stagedRequest = request('bridge-api-stage-01');
    const staged = enqueueConnectorRun(db, {
      tenantId: DEMO_TENANT_ID, connectorId: stagedRequest.connectorId, actorId: actor,
      request: stagedRequest, idempotencyKey: stagedRequest.idempotencyKey, createdAt,
    });
    claimConnectorRuns(db, 'bridge-api-test-worker', { now: createdAt });
    assert.equal(completeConnectorRun(db, {
      runId: staged.runId, workerId: 'bridge-api-test-worker', completedAt: new Date(Date.parse(createdAt) + 1).toISOString(),
      result: { status: 'succeeded', records: [{
        sku: 'PINE-STAGE-01', name: 'Pine planter', category: 'Planters', uom: 'each', reorderPoint: '2',
      }], issues: [], nextCursor: null,
        receipt: { receiptId: 'api-receipt-1', outcome: 'confirmed', remoteVersion: 'catalog-v1' } },
    }), 'succeeded');

    const deadRequest = request('bridge-api-dead-01');
    const dead = enqueueConnectorRun(db, {
      tenantId: DEMO_TENANT_ID, connectorId: deadRequest.connectorId, actorId: actor,
      request: deadRequest, idempotencyKey: deadRequest.idempotencyKey, createdAt,
    });
    claimConnectorRuns(db, 'bridge-api-dead-worker', { now: createdAt });
    assert.equal(failConnectorRun(db, {
      runId: dead.runId, workerId: 'bridge-api-dead-worker', errorCode: 'CONNECTOR_REMOTE_AUTH_FAILED',
      errorMessage: 'Remote authentication failed.', retryable: false, retryAt: createdAt, failedAt: createdAt,
    }), 'dead_lettered');

    const batches = await app.inject('/api/v1/bridge/connector-staging/batches');
    assert.equal(batches.statusCode, 200);
    assert.equal(batches.json().length, 1);
    assert.equal(batches.json()[0].runId, staged.runId);
    const rows = await app.inject(`/api/v1/bridge/connector-staging/batches/${batches.json()[0].id}/rows`);
    assert.equal(rows.statusCode, 200);
    assert.equal(rows.json()[0].record.sku, 'PINE-STAGE-01');
    const batchId = batches.json()[0].id;
    const mapping = { sku: 'sku', name: 'name', category: 'category', uom: 'uom', reorderPoint: 'reorderPoint', barcode: '', unitVolumeCm3: '' };
    const invalidMapping = await app.inject({
      method: 'POST', url: `/api/v1/bridge/connector-staging/batches/${batchId}/preview`,
      payload: { ...mapping, sku: 'not.present' },
    });
    assert.equal(invalidMapping.statusCode, 200);
    assert.equal(invalidMapping.json().valid, false);
    assert.equal(invalidMapping.json().invalidRows, 1);
    const preview = await app.inject({
      method: 'POST', url: `/api/v1/bridge/connector-staging/batches/${batchId}/preview`, payload: mapping,
    });
    assert.equal(preview.statusCode, 200, JSON.stringify(preview.json()));
    assert.equal(preview.json().valid, true);
    assert.equal(preview.json().validRows, 1);
    db.exec(`CREATE TRIGGER reject_connector_staging_commit_audit BEFORE INSERT ON audit_log
      WHEN NEW.action = 'bridge.connector.staging.commit'
      BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
    const failedCommit = await app.inject({
      method: 'POST', url: `/api/v1/bridge/connector-staging/batches/${batchId}/commit`, payload: mapping,
    });
    assert.equal(failedCommit.statusCode, 500);
    db.exec('DROP TRIGGER reject_connector_staging_commit_audit');
    assert.equal(db.prepare('SELECT status FROM connector_staging_batches WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, batchId).status, 'pending_review');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'PINE-STAGE-01').count), 0);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM idempotency_records WHERE tenant_id = ? AND idempotency_key = ?')
      .get(DEMO_TENANT_ID, `connector.staging.commit:${batchId}`).count), 0);
    const commit = await app.inject({
      method: 'POST', url: `/api/v1/bridge/connector-staging/batches/${batchId}/commit`, payload: mapping,
    });
    assert.equal(commit.statusCode, 201, JSON.stringify(commit.json()));
    assert.equal(commit.json().imported, 1);
    assert.equal(commit.json().replayed, false);
    assert.equal(db.prepare('SELECT status FROM connector_staging_batches WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, batchId).status, 'committed');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'PINE-STAGE-01').count), 1);
    const duplicateCommit = await app.inject({
      method: 'POST', url: `/api/v1/bridge/connector-staging/batches/${batchId}/commit`, payload: mapping,
    });
    assert.equal(duplicateCommit.statusCode, 200, JSON.stringify(duplicateCommit.json()));
    assert.equal(duplicateCommit.json().replayed, true);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'PINE-STAGE-01').count), 1);
    const changedMappingCommit = await app.inject({
      method: 'POST', url: `/api/v1/bridge/connector-staging/batches/${batchId}/commit`,
      payload: { ...mapping, barcode: 'missingBarcode' },
    });
    assert.equal(changedMappingCommit.statusCode, 409);
    assert.equal(changedMappingCommit.json().error.code, 'CONNECTOR_STAGING_COMMIT_MAPPING_CONFLICT');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'PINE-STAGE-01').count), 1);
    const deadLetters = await app.inject('/api/v1/bridge/connector-runs/dead-letters');
    assert.equal(deadLetters.statusCode, 200);
    assert.equal(deadLetters.json()[0].runId, dead.runId);

    const replay = await app.inject({
      method: 'POST', url: `/api/v1/bridge/connector-runs/dead-letters/${dead.runId}/replay`,
      payload: { reason: 'Remote credentials were rotated.' },
    });
    assert.equal(replay.statusCode, 200, JSON.stringify(replay.json()));
    assert.equal(replay.json().status, 'pending');

    const createdManager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
      username: 'bridge-manager', displayName: 'Bridge Manager', password: 'Manager-test-pass-42', role: 'warehouse_manager',
    } });
    assert.equal(createdManager.statusCode, 201);
    const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
      username: 'bridge-manager', password: 'Manager-test-pass-42',
    } });
    const managerHeaders = {
      cookie: String(login.headers['set-cookie']).split(';')[0], 'x-csrf-token': login.json().csrfToken,
    };
    const deniedBatches = await app.rawInject({ method: 'GET', url: '/api/v1/bridge/connector-staging/batches', headers: managerHeaders });
    assert.equal(deniedBatches.statusCode, 403);
    const deniedPreview = await app.rawInject({
      method: 'POST', url: `/api/v1/bridge/connector-staging/batches/${batchId}/preview`,
      headers: managerHeaders, payload: mapping,
    });
    assert.equal(deniedPreview.statusCode, 403);
    const deniedCommit = await app.rawInject({
      method: 'POST', url: `/api/v1/bridge/connector-staging/batches/${batchId}/commit`,
      headers: managerHeaders, payload: mapping,
    });
    assert.equal(deniedCommit.statusCode, 403);
    const deniedReplay = await app.rawInject({
      method: 'POST', url: `/api/v1/bridge/connector-runs/dead-letters/${dead.runId}/replay`,
      headers: managerHeaders, payload: { reason: 'Retry the import after the configuration fix.' },
    });
    assert.equal(deniedReplay.statusCode, 403);
  } finally {
    db.close();
  }
});

test('the module registry exposes a declarative visual module backed by an authorized logic action', async (t) => {
  const app = await createApp(t);
  const modules = await app.inject('/api/v1/modules');
  assert.equal(modules.statusCode, 200);
  const visual = modules.json().find((module) => module.moduleId === 'leafypaw.inventory.stock-overview');
  assert.equal(visual.kind, 'visual');
  assert.equal(visual.renderer.component, 'metric-card');
  assert.equal(visual.renderer.config.valueKey, 'unitsOnHand');
  assert.equal(modules.json().find((module) => module.moduleId === 'leafypaw.inventory.stock-data').kind, 'logic');

  const rendered = await app.inject('/api/v1/modules/leafypaw.inventory.stock-overview/data');
  assert.equal(rendered.statusCode, 200);
  const dashboard = (await app.inject('/api/v1/dashboard')).json();
  assert.equal(rendered.json().activeSkus, dashboard.productCount);
  assert.equal(rendered.json().unitsOnHand, dashboard.onHand);
  assert.equal(rendered.json().lowStockCount, dashboard.lowStockCount);

  const missing = await app.inject('/api/v1/modules/leafypaw.unknown.module/data');
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, 'MODULE_NOT_FOUND');
  const db = new DatabaseSync(app.dbPath);
  try {
    const events = db.prepare("SELECT tenant_id, resource_id FROM audit_log WHERE action = 'module.action.invoke'").all();
    assert.equal(events.length, 1);
    assert.equal(events[0].tenant_id, DEMO_TENANT_ID);
    assert.equal(events[0].resource_id, visual.moduleId);
  } finally {
    db.close();
  }
});

test('module lifecycle is admin-managed, dependency-safe and enforced by dashboard and data routes', async (t) => {
  const app = await createApp(t);
  const initialModules = await app.inject('/api/v1/modules');
  assert.equal(initialModules.statusCode, 200);
  const visual = initialModules.json().find((module) => module.moduleId === 'leafypaw.inventory.stock-overview');
  const logic = initialModules.json().find((module) => module.moduleId === 'leafypaw.inventory.stock-data');
  assert.equal(visual.enabled, true);
  assert.equal(visual.inUse, true);
  assert.equal(logic.enabled, true);
  assert.equal(logic.requiredByEnabledModule, true);

  const dependencyGuard = await app.inject({
    method: 'PATCH', url: `/api/v1/modules/${logic.moduleId}/lifecycle`,
    payload: { enabled: false, expectedVersion: logic.stateVersion },
  });
  assert.equal(dependencyGuard.statusCode, 409);
  assert.equal(dependencyGuard.json().error.code, 'MODULE_REQUIRED_BY_ENABLED_MODULE');
  const dashboardGuard = await app.inject({
    method: 'PATCH', url: `/api/v1/modules/${visual.moduleId}/lifecycle`,
    payload: { enabled: false, expectedVersion: visual.stateVersion },
  });
  assert.equal(dashboardGuard.statusCode, 409);
  assert.equal(dashboardGuard.json().error.code, 'MODULE_IN_USE');

  const createdViewer = await app.inject({
    method: 'POST', url: '/api/v1/users',
    payload: { username: 'module.viewer', displayName: 'Module Viewer', password: 'Module-view-pass-43', role: 'viewer' },
  });
  assert.equal(createdViewer.statusCode, 201);
  const viewerLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'module.viewer', password: 'Module-view-pass-43' },
  });
  assert.equal(viewerLogin.statusCode, 200);
  const viewerCookie = String(viewerLogin.headers['set-cookie']).split(';')[0];
  const viewerToggle = await app.rawInject({
    method: 'PATCH', url: `/api/v1/modules/${visual.moduleId}/lifecycle`,
    headers: { cookie: viewerCookie, 'x-csrf-token': viewerLogin.json().csrfToken },
    payload: { enabled: false, expectedVersion: visual.stateVersion },
  });
  assert.equal(viewerToggle.statusCode, 403);

  const originalLayout = (await app.inject('/api/v1/dashboard/layout')).json().layout;
  const savedEmpty = await app.inject({
    method: 'PUT', url: '/api/v1/dashboard/layout',
    payload: { expectedVersion: 0, layout: { ...originalLayout, widgets: [] } },
  });
  assert.equal(savedEmpty.statusCode, 201, JSON.stringify(savedEmpty.json()));
  const publishedEmpty = await app.inject({
    method: 'POST', url: '/api/v1/dashboard/layout/publish',
    payload: { expectedVersion: savedEmpty.json().version, draftRevisionId: savedEmpty.json().revisionId },
  });
  assert.equal(publishedEmpty.statusCode, 201, JSON.stringify(publishedEmpty.json()));

  const disabledVisual = await app.inject({
    method: 'PATCH', url: `/api/v1/modules/${visual.moduleId}/lifecycle`,
    payload: { enabled: false, expectedVersion: visual.stateVersion },
  });
  assert.equal(disabledVisual.statusCode, 200, JSON.stringify(disabledVisual.json()));
  assert.equal(disabledVisual.json().enabled, false);
  assert.equal(disabledVisual.json().inUse, false);
  const cannotRepublishDisabledModule = await app.inject({
    method: 'PUT', url: '/api/v1/dashboard/layout',
    payload: { expectedVersion: publishedEmpty.json().version, layout: originalLayout },
  });
  assert.equal(cannotRepublishDisabledModule.statusCode, 409);
  assert.equal(cannotRepublishDisabledModule.json().error.code, 'MODULE_NOT_ENABLED');

  const disabledLogic = await app.inject({
    method: 'PATCH', url: `/api/v1/modules/${logic.moduleId}/lifecycle`,
    payload: { enabled: false, expectedVersion: logic.stateVersion },
  });
  assert.equal(disabledLogic.statusCode, 200, JSON.stringify(disabledLogic.json()));
  const blockedData = await app.inject(`/api/v1/modules/${logic.moduleId}/data`);
  assert.equal(blockedData.statusCode, 403);
  assert.equal(blockedData.json().error.code, 'MODULE_NOT_ENABLED');
});

test('dashboard layouts support validated drafts, publication, breakpoints and restore-as-draft', async (t) => {
  const app = await createApp(t);
  const current = await app.inject('/api/v1/dashboard/layout');
  assert.equal(current.statusCode, 200);
  assert.equal(current.json().version, 0);
  assert.equal(current.json().status, 'default');
  assert.equal(current.json().layout.schemaVersion, 2);
  assert.equal(current.json().layout.widgets.length, 1);
  const editor = await app.inject('/api/v1/dashboard/layout/editor');
  assert.equal(editor.json().currentVersion, 0);
  assert.equal(editor.json().published.status, 'default');
  assert.equal(editor.json().draft, null);

  const firstLayout = structuredClone(current.json().layout);
  firstLayout.widgets.push({ ...firstLayout.widgets[0], instanceId: 'second-card', x: 6 });
  const saved = await app.inject({
    method: 'PUT', url: '/api/v1/dashboard/layout', payload: { expectedVersion: 0, layout: firstLayout },
  });
  assert.equal(saved.statusCode, 201, JSON.stringify(saved.json()));
  assert.equal(saved.json().version, 1);
  assert.equal(saved.json().status, 'draft');
  const firstRevisionId = saved.json().revisionId;
  const stillPublished = await app.inject('/api/v1/dashboard/layout');
  assert.equal(stillPublished.json().status, 'default');
  assert.equal(stillPublished.json().layout.widgets.length, 1);

  const staleWrite = await app.inject({
    method: 'PUT', url: '/api/v1/dashboard/layout', payload: { expectedVersion: 0, layout: firstLayout },
  });
  assert.equal(staleWrite.statusCode, 409);
  assert.equal(staleWrite.json().error.code, 'LAYOUT_VERSION_CONFLICT');

  const overlapping = structuredClone(firstLayout);
  overlapping.widgets[1].x = 5;
  const rejected = await app.inject({
    method: 'PUT', url: '/api/v1/dashboard/layout', payload: { expectedVersion: 1, layout: overlapping },
  });
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.json().error.code, 'LAYOUT_WIDGET_OVERLAP');

  const firstPublished = await app.inject({
    method: 'POST', url: '/api/v1/dashboard/layout/publish', payload: { expectedVersion: 1, draftRevisionId: firstRevisionId },
  });
  assert.equal(firstPublished.statusCode, 201, JSON.stringify(firstPublished.json()));
  assert.equal(firstPublished.json().version, 2);
  assert.equal(firstPublished.json().status, 'published');
  assert.equal((await app.inject('/api/v1/dashboard/layout')).json().revisionId, firstPublished.json().revisionId);

  const secondLayout = { ...firstLayout, widgets: firstLayout.widgets.slice(0, 1) };
  const second = await app.inject({
    method: 'PUT', url: '/api/v1/dashboard/layout', payload: { expectedVersion: 2, layout: secondLayout },
  });
  assert.equal(second.statusCode, 201);
  assert.equal(second.json().version, 3);
  assert.equal((await app.inject('/api/v1/dashboard/layout')).json().layout.widgets.length, 2);

  const restored = await app.inject({
    method: 'POST', url: `/api/v1/dashboard/layout/restore/${firstPublished.json().revisionId}`, payload: { expectedVersion: 3 },
  });
  assert.equal(restored.statusCode, 201, JSON.stringify(restored.json()));
  assert.equal(restored.json().version, 4);
  assert.equal(restored.json().status, 'draft');
  assert.equal(restored.json().layout.widgets.length, 2);
  assert.equal((await app.inject('/api/v1/dashboard/layout')).json().revisionId, firstPublished.json().revisionId);

  const publishRestored = await app.inject({
    method: 'POST', url: '/api/v1/dashboard/layout/publish', payload: { expectedVersion: 4, draftRevisionId: restored.json().revisionId },
  });
  assert.equal(publishRestored.statusCode, 201);
  assert.equal(publishRestored.json().version, 5);
  assert.equal(publishRestored.json().status, 'published');

  const history = await app.inject('/api/v1/dashboard/layout/history');
  assert.equal(history.statusCode, 200);
  assert.deepEqual(history.json().map((entry) => entry.version), [5, 4, 3, 2, 1]);
  assert.deepEqual(history.json().map((entry) => entry.status), ['published', 'draft', 'draft', 'published', 'draft']);
  const latest = await app.inject('/api/v1/dashboard/layout');
  assert.equal(latest.json().revisionId, publishRestored.json().revisionId);
});

test('purging requires an archived product, matching SKU, current version and no references', async t=>{
  const app=await createApp(t);
  const create=()=>app.inject({method:'POST',url:'/api/v1/products',
    payload:{sku:'UNUSED-01',name:'Unused',category:'Test',uom:'pcs',reorderPoint:'0'}});
  const {id,sku,version}=(await create()).json();
  const url='/api/v1/products/'+id;
  const purge=(v,confirmSku)=>app.inject({method:'POST',url:url+'/purge',payload:{version:v,confirmSku}});
  assert.equal((await purge(version,sku)).statusCode,409);
  const archived=(await app.inject({method:'PATCH',url,payload:{version,active:false}})).json();
  assert.equal((await purge(archived.version,'WRONG')).statusCode,409);
  assert.equal((await purge(version,sku)).statusCode,409);
  assert.equal((await purge(archived.version,sku)).statusCode,200);
  assert.equal((await purge(archived.version,sku)).statusCode,404);
  const replacement=await create();
  assert.equal(replacement.statusCode,201);
  const product=replacement.json();
  const supplierId=(await post(app,'/api/v1/suppliers',{name:'Archive Supplier'},'archive-supplier')).json().id;
  const linkedUrl='/api/v1/products/'+product.id;
  const link=await app.inject({method:'PUT',url:linkedUrl+'/suppliers',payload:{
    expectedVersion:product.version,suppliers:[{supplierId,unitCost:'2.25',currencyCode:'EUR',orderMultiple:'2',
      minimumOrderQuantity:'2',leadTimeDays:4,preferred:true}]}});
  assert.equal(link.statusCode,200,link.body);
  const current=(await app.inject('/api/v1/catalog')).json().products.find(p=>p.id===product.id);
  const inactive=await app.inject({method:'PATCH',url:linkedUrl,payload:{version:current.version,active:false}});
  assert.equal(inactive.statusCode,200,inactive.body);
  const denied=await app.inject({method:'POST',url:linkedUrl+'/purge',payload:{version:inactive.json().version,confirmSku:sku}});
  assert.equal(denied.statusCode,409,denied.body);
  assert.equal(denied.json().error.code,'PRODUCT_IN_USE');
  assert.ok((await app.inject('/api/v1/catalog')).json().products.some(p=>p.id===product.id&&!p.active));
});

test('catalog management creates and versions products and locations without hiding live stock', async (t) => {
  const app = await createApp(t);
  const initialCatalog = await app.inject('/api/v1/catalog');
  assert.equal(initialCatalog.statusCode, 200);
  const stockedProduct = initialCatalog.json().products.find((item) => item.sku === 'MOSS-001');
  assert.ok(stockedProduct?.active);
  const blockedProductDisable = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${stockedProduct.id}`, payload: { version: stockedProduct.version, active: false },
  });
  assert.equal(blockedProductDisable.statusCode, 409);
  assert.equal(blockedProductDisable.json().error.code, 'PRODUCT_HAS_STOCK');

  const createdProduct = await app.inject({
    method: 'POST', url: '/api/v1/products',
    payload: { sku: 'demo-new-01', name: 'New test item', category: 'Test goods', tags: ['fragile', 'keep dry'], uom: 'pcs', reorderPoint: '1.25', safetyStock: '0.75', rotationPolicy: 'fifo' },
  });
  assert.equal(createdProduct.statusCode, 201, JSON.stringify(createdProduct.json()));
  assert.equal(createdProduct.json().sku, 'DEMO-NEW-01');
  assert.equal(createdProduct.json().reorderPoint, '1.25');
  assert.equal(createdProduct.json().safetyStock, '0.75');
  assert.equal(createdProduct.json().rotationPolicy, 'fifo');
  assert.deepEqual(createdProduct.json().tags, ['fragile', 'keep dry']);
  assert.equal(createdProduct.json().version, 1);

  const duplicateSku = await app.inject({
    method: 'POST', url: '/api/v1/products',
    payload: { sku: 'DEMO-NEW-01', name: 'Duplicate', category: 'Test goods', uom: 'pcs', reorderPoint: '0' },
  });
  assert.equal(duplicateSku.statusCode, 409);
  assert.equal(duplicateSku.json().error.code, 'SKU_TAKEN');

  const updatedProduct = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${createdProduct.json().id}`,
    payload: { version: 1, name: 'Renamed test item', reorderPoint: '2', safetyStock: '1', rotationPolicy: 'lifo', tags: ['radioactive'] },
  });
  assert.equal(updatedProduct.statusCode, 200);
  assert.equal(updatedProduct.json().name, 'Renamed test item');
  assert.equal(updatedProduct.json().safetyStock, '1');
  assert.equal(updatedProduct.json().rotationPolicy, 'lifo');
  assert.deepEqual(updatedProduct.json().tags, ['radioactive']);
  assert.equal(updatedProduct.json().version, 2);
  const invalidProductTags = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${createdProduct.json().id}`,
    payload: { version: 2, tags: ['bad,tag'] },
  });
  assert.equal(invalidProductTags.statusCode, 400);
  assert.equal(invalidProductTags.json().error.code, 'INVALID_PRODUCT_TAGS');
  const staleProduct = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${createdProduct.json().id}`,
    payload: { version: 1, name: 'Stale name' },
  });
  assert.equal(staleProduct.statusCode, 409);
  assert.equal(staleProduct.json().error.code, 'CATALOG_VERSION_CONFLICT');

  const deactivatedProduct = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${createdProduct.json().id}`,
    payload: { version: 2, active: false },
  });
  assert.equal(deactivatedProduct.statusCode, 200);
  assert.equal(deactivatedProduct.json().active, false);
  assert.ok(!(await app.inject('/api/v1/products')).json().some((item) => item.sku === 'DEMO-NEW-01'));
  const reactivatedProduct = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${createdProduct.json().id}`,
    payload: { version: 3, active: true },
  });
  assert.equal(reactivatedProduct.statusCode, 200);
  assert.equal(reactivatedProduct.json().version, 4);

  const createdLocation = await app.inject({
    method: 'POST', url: '/api/v1/locations', payload: { code: 'z-99', name: 'Overflow rack', kind: 'storage' },
  });
  assert.equal(createdLocation.statusCode, 201, JSON.stringify(createdLocation.json()));
  assert.equal(createdLocation.json().code, 'Z-99');
  assert.equal(createdLocation.json().version, 1);
  const duplicateCode = await app.inject({
    method: 'POST', url: '/api/v1/locations', payload: { code: 'Z-99', name: 'Duplicate location', kind: 'storage' },
  });
  assert.equal(duplicateCode.statusCode, 409);

  const receipt = await post(app, '/api/v1/receipts', {
    sku: 'MOSS-001', locationId: 'loc-receiving', quantity: '1', lotCode: 'CATALOG-LOCATION-LOT-1',
  }, 'catalog-location-receipt-1');
  assert.equal(receipt.statusCode, 201);
  const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: '1', heldQuantity: '0', rejectedQuantity: '0', reason: 'Location test stock passed QC',
  }, 'catalog-location-inspect-1');
  assert.equal(inspection.statusCode, 201);
  const initialPutaway = await post(app, '/api/v1/transfers', {
    sku: 'MOSS-001', sourceLocationId: 'loc-receiving', destinationLocationId: createdLocation.json().id, quantity: '1',
  }, 'catalog-location-putaway-1');
  assert.equal(initialPutaway.statusCode, 201);
  const blockedLocationDisable = await app.inject({
    method: 'PATCH', url: `/api/v1/locations/${createdLocation.json().id}`, payload: { version: 1, active: false },
  });
  assert.equal(blockedLocationDisable.statusCode, 409);
  assert.equal(blockedLocationDisable.json().error.code, 'LOCATION_HAS_STOCK');

  const transfer = await post(app, '/api/v1/transfers', {
    sku: 'MOSS-001', sourceLocationId: createdLocation.json().id, destinationLocationId: 'loc-shipping', quantity: '1',
  }, 'catalog-location-transfer-1');
  assert.equal(transfer.statusCode, 201);
  const deactivatedLocation = await app.inject({
    method: 'PATCH', url: `/api/v1/locations/${createdLocation.json().id}`, payload: { version: 1, active: false },
  });
  assert.equal(deactivatedLocation.statusCode, 200);
  assert.equal(deactivatedLocation.json().version, 2);
  assert.ok(!(await app.inject('/api/v1/locations')).json().some((item) => item.code === 'Z-99'));
  assert.ok(!(await app.inject('/api/v1/inventory')).json().some((row) => row.locationCode === 'Z-99'));

  const hierarchyParent = await app.inject({
    method: 'POST', url: '/api/v1/locations', payload: { code: 'Z-100', name: 'Zone 100', kind: 'storage' },
  });
  assert.equal(hierarchyParent.statusCode, 201, JSON.stringify(hierarchyParent.json()));
  const hierarchyChild = await app.inject({
    method: 'POST', url: '/api/v1/locations',
    payload: { code: 'Z-101', name: 'Bin 101', kind: 'storage', parentId: hierarchyParent.json().id },
  });
  assert.equal(hierarchyChild.statusCode, 201, JSON.stringify(hierarchyChild.json()));
  assert.equal(hierarchyChild.json().path, 'Z-100 / Z-101');
  const operationalLocations = (await app.inject('/api/v1/locations')).json();
  assert.ok(!operationalLocations.some((item) => item.id === hierarchyParent.json().id));
  assert.ok(operationalLocations.some((item) => item.id === hierarchyChild.json().id));
  const parentTransfer = await post(app, '/api/v1/transfers', {
    sku: 'MOSS-001', sourceLocationId: 'loc-receiving', destinationLocationId: hierarchyParent.json().id, quantity: '1',
  }, 'catalog-parent-location-transfer');
  assert.equal(parentTransfer.statusCode, 409);
  assert.equal(parentTransfer.json().error.code, 'LOCATION_NOT_LEAF');
  const parentDeactivation = await app.inject({
    method: 'PATCH', url: `/api/v1/locations/${hierarchyParent.json().id}`,
    payload: { version: hierarchyParent.json().version, active: false },
  });
  assert.equal(parentDeactivation.statusCode, 409);
  assert.equal(parentDeactivation.json().error.code, 'LOCATION_HAS_ACTIVE_CHILDREN');
  const cycle = await app.inject({
    method: 'PATCH', url: `/api/v1/locations/${hierarchyParent.json().id}`,
    payload: { version: hierarchyParent.json().version, parentId: hierarchyChild.json().id },
  });
  assert.equal(cycle.statusCode, 409);
  assert.equal(cycle.json().error.code, 'LOCATION_PARENT_CYCLE');
  const detachedLocation = await app.inject({
    method: 'PATCH', url: `/api/v1/locations/${hierarchyChild.json().id}`,
    payload: { version: hierarchyChild.json().version, parentId: null },
  });
  assert.equal(detachedLocation.statusCode, 200, JSON.stringify(detachedLocation.json()));
  assert.equal(detachedLocation.json().parentId, null);
  assert.equal(detachedLocation.json().path, 'Z-101');

  const lastReceiving = await app.inject({
    method: 'PATCH', url: '/api/v1/locations/loc-receiving', payload: { version: 1, active: false },
  });
  assert.equal(lastReceiving.statusCode, 409);
  assert.equal(lastReceiving.json().error.code, 'LAST_REQUIRED_LOCATION');
});

test('warehouse paths and fulfillment stay scoped while authorized users can transfer stock between warehouses', async (t) => {
  const app = await createApp(t);
  const listedBefore = await app.inject('/api/v1/warehouses');
  assert.equal(listedBefore.statusCode, 200);
  assert.equal(listedBefore.json()[0].code, 'WH-MAIN');

  const warehouseResponse = await app.inject({
    method: 'POST', url: '/api/v1/warehouses',
    payload: { code: 'wh-north', name: 'North warehouse', timezone: 'Europe/Berlin' },
  });
  assert.equal(warehouseResponse.statusCode, 201, JSON.stringify(warehouseResponse.json()));
  const warehouse = warehouseResponse.json();
  assert.equal(warehouse.code, 'WH-NORTH');
  const duplicateWarehouse = await app.inject({
    method: 'POST', url: '/api/v1/warehouses', payload: { code: 'WH-NORTH', name: 'Duplicate', timezone: 'Europe/Berlin' },
  });
  assert.equal(duplicateWarehouse.statusCode, 409);
  const invalidTimezone = await app.inject({
    method: 'POST', url: '/api/v1/warehouses', payload: { code: 'WH-INVALID', name: 'Invalid', timezone: 'Mars/Olympus' },
  });
  assert.equal(invalidTimezone.statusCode, 400);
  assert.equal(invalidTimezone.json().error.code, 'INVALID_TIMEZONE');

  const createLocation = async (code, kind, parentId = null) => {
    const result = await app.inject({
      method: 'POST', url: '/api/v1/locations',
      payload: { code, name: code, kind, warehouseId: warehouse.id, parentId },
    });
    assert.equal(result.statusCode, 201, JSON.stringify(result.json()));
    return result.json();
  };
  const zone = await createLocation('N-ZONE', 'zone');
  const aisle = await createLocation('N-AISLE', 'aisle', zone.id);
  const rack = await createLocation('N-RACK', 'rack', aisle.id);
  const bin = await createLocation('N-BIN-01', 'storage', rack.id);
  const receiving = await createLocation('N-RECEIVING', 'receiving');
  const shipping = await createLocation('N-SHIPPING', 'shipping');
  const quarantine = await createLocation('N-QUARANTINE', 'quarantine');
  assert.equal(bin.path, 'N-ZONE / N-AISLE / N-RACK / N-BIN-01');

  const catalog = await app.inject('/api/v1/catalog');
  assert.equal(catalog.statusCode, 200);
  assert.ok(catalog.json().warehouses.some((item) => item.id === warehouse.id));
  assert.ok(catalog.json().locations.some((item) => item.id === zone.id && item.hasChildren));
  const operationalLocations = (await app.inject('/api/v1/locations')).json();
  assert.ok(!operationalLocations.some((item) => [zone.id, aisle.id, rack.id].includes(item.id)));
  assert.ok(operationalLocations.some((item) => item.id === bin.id && item.warehouseCode === warehouse.code));

  const blockedCrossWarehouseReservation = await post(app, '/api/v1/orders', {
    customerName: 'North warehouse without stock', warehouseId: warehouse.id, lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'north-warehouse-empty-order');
  assert.equal(blockedCrossWarehouseReservation.statusCode, 409);
  assert.equal(blockedCrossWarehouseReservation.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');

  const receipt = await post(app, '/api/v1/receipts', {
    sku: 'MOSS-001', locationId: receiving.id, quantity: '2', lotCode: 'NORTH-WAREHOUSE-LOT',
  }, 'north-warehouse-receipt');
  assert.equal(receipt.statusCode, 201);
  const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: '2', heldQuantity: '0', rejectedQuantity: '0', reason: 'North warehouse receipt passed inspection',
  }, 'north-warehouse-inspect');
  assert.equal(inspection.statusCode, 201);
  const crossWarehouseTransfer = await post(app, '/api/v1/transfers', {
    sku: 'MOSS-001', sourceLocationId: receiving.id, destinationLocationId: 'loc-a01', quantity: '1',
  }, 'north-warehouse-cross-transfer');
  assert.equal(crossWarehouseTransfer.statusCode, 409);
  assert.equal(crossWarehouseTransfer.json().error.code, 'CROSS_WAREHOUSE_TRANSFER_FROM_RECEIVING');
  const task = (await app.inject('/api/v1/putaway-tasks')).json()
    .find((item) => item.qualityInspectionId === receipt.json().qualityInspectionId);
  assert.ok(task);
  const crossWarehousePutaway = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-a01', quantity: '1',
  }, 'north-warehouse-cross-putaway');
  assert.equal(crossWarehousePutaway.statusCode, 409);
  assert.equal(crossWarehousePutaway.json().error.code, 'PUTAWAY_WAREHOUSE_MISMATCH');
  const putaway = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: bin.id, quantity: '2',
  }, 'north-warehouse-putaway');
  assert.equal(putaway.statusCode, 201, JSON.stringify(putaway.json()));

  const inventoryBeforeTransfer = (await app.inject('/api/v1/inventory')).json();
  const sourceBeforeTransfer = Number(inventoryRow(inventoryBeforeTransfer, 'MOSS-001', bin.code).onHand);
  const destinationBeforeTransfer = Number(inventoryRow(inventoryBeforeTransfer, 'MOSS-001', 'A-01-01').onHand);
  const transferBody = {
    sku: 'MOSS-001', sourceLocationId: bin.id, destinationLocationId: 'loc-a01', quantity: '1',
    reason: 'Rebalance stock between warehouses',
  };
  const transfer = await post(app, '/api/v1/transfers', transferBody, 'north-to-main-transfer');
  assert.equal(transfer.statusCode, 201, JSON.stringify(transfer.json()));
  assert.equal(transfer.json().sourceWarehouseCode, warehouse.code);
  const mainWarehouse = (await app.inject('/api/v1/warehouses')).json().find((item) => item.id === 'warehouse-main');
  assert.ok(mainWarehouse);
  assert.equal(transfer.json().destinationWarehouseCode, mainWarehouse.code);
  assert.equal(transfer.json().quantity, '1');
  assert.deepEqual(transfer.json().lots.map((lot) => [lot.lotCode, lot.quantity]), [['NORTH-WAREHOUSE-LOT', '1']]);

  const replay = await post(app, '/api/v1/transfers', transferBody, 'north-to-main-transfer');
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.equal(replay.json().movementId, transfer.json().movementId);
  const inventoryAfterTransfer = (await app.inject('/api/v1/inventory')).json();
  assert.equal(Number(inventoryRow(inventoryAfterTransfer, 'MOSS-001', bin.code).onHand), sourceBeforeTransfer - 1);
  assert.equal(Number(inventoryRow(inventoryAfterTransfer, 'MOSS-001', 'A-01-01').onHand), destinationBeforeTransfer + 1);
  const transferMovement = (await app.inject('/api/v1/movements')).json()
    .find((movement) => movement.id === transfer.json().movementId);
  assert.equal(transferMovement.sourceWarehouseCode, warehouse.code);
  assert.equal(transferMovement.destinationWarehouseCode, mainWarehouse.code);

  const auditDb = new DatabaseSync(app.dbPath);
  try {
    const audit = auditDb.prepare(`SELECT details_json FROM audit_log
      WHERE action = 'inventory.transfer.post' AND resource_id = ?`).get(transfer.json().movementId);
    assert.ok(audit);
    const details = JSON.parse(audit.details_json);
    assert.equal(details.transferScope, 'between_warehouses');
    assert.equal(details.sourceWarehouseCode, warehouse.code);
    assert.equal(details.destinationWarehouseCode, mainWarehouse.code);
  } finally {
    auditDb.close();
  }

  const order = await post(app, '/api/v1/orders', {
    customerName: 'North customer', warehouseId: warehouse.id, lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'north-warehouse-order');
  assert.equal(order.statusCode, 201, JSON.stringify(order.json()));
  assert.equal(order.json().warehouseCode, warehouse.code);
  assert.equal(order.json().reservations[0].location, bin.code);
  const listedOrder = (await app.inject('/api/v1/orders')).json().find((item) => item.id === order.json().orderId);
  assert.equal(listedOrder.warehouseCode, warehouse.code);
  const pick = await post(app, `/api/v1/orders/${order.json().orderId}/pick`, {}, 'north-warehouse-pick');
  assert.equal(pick.statusCode, 200, JSON.stringify(pick.json()));
  assert.equal(pick.json().picks[0].locationId, shipping.id);
  const packageResult = await createOrderPackage(app, order.json().orderId, 'NORTH-ORDER-P1', [
    { lineId: listedOrder.lines[0].id, quantity: '1' },
  ], 'north-warehouse-pack');
  assert.equal(packageResult.statusCode, 201, JSON.stringify(packageResult.json()));
  const shipment = await post(app, `/api/v1/orders/${order.json().orderId}/ship`, { packageIds: [packageResult.json().id] }, 'north-warehouse-ship');
  assert.equal(shipment.statusCode, 200, JSON.stringify(shipment.json()));

  const supplier = await post(app, '/api/v1/suppliers', { name: 'North facility supply' }, 'north-po-supplier');
  assert.equal(supplier.statusCode, 201);
  const purchaseOrder = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id, warehouseId: warehouse.id, lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'north-po-create');
  assert.equal(purchaseOrder.statusCode, 201, JSON.stringify(purchaseOrder.json()));
  assert.equal(purchaseOrder.json().warehouseCode, warehouse.code);
  const purchaseLine = purchaseOrder.json().lines[0];
  const wrongWarehouseReceipt = await post(app, `/api/v1/purchase-orders/${purchaseOrder.json().id}/lines/${purchaseLine.id}/receive`, {
    locationId: 'loc-receiving', quantity: '1', lotCode: 'WRONG-WAREHOUSE-PO-LOT',
  }, 'north-po-wrong-location');
  assert.equal(wrongWarehouseReceipt.statusCode, 409);
  assert.equal(wrongWarehouseReceipt.json().error.code, 'PURCHASE_ORDER_WAREHOUSE_MISMATCH');
  const correctWarehouseReceipt = await post(app, `/api/v1/purchase-orders/${purchaseOrder.json().id}/lines/${purchaseLine.id}/receive`, {
    locationId: receiving.id, quantity: '1', lotCode: 'NORTH-WAREHOUSE-PO-LOT',
  }, 'north-po-correct-location');
  assert.equal(correctWarehouseReceipt.statusCode, 201, JSON.stringify(correctWarehouseReceipt.json()));
  assert.equal(correctWarehouseReceipt.json().location, receiving.code);
  const wrongWarehouseInspection = await post(app, `/api/v1/quality-inspections/${correctWarehouseReceipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: '0', heldQuantity: '1', rejectedQuantity: '0', reason: 'Quarantine in wrong warehouse', quarantineLocationId: 'loc-quarantine',
  }, 'north-po-wrong-quarantine');
  assert.equal(wrongWarehouseInspection.statusCode, 409);
  assert.equal(wrongWarehouseInspection.json().error.code, 'QUALITY_QUARANTINE_WAREHOUSE_MISMATCH');
  const correctWarehouseInspection = await post(app, `/api/v1/quality-inspections/${correctWarehouseReceipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: '0', heldQuantity: '1', rejectedQuantity: '0', reason: 'Hold in assigned warehouse', quarantineLocationId: quarantine.id,
  }, 'north-po-correct-quarantine');
  assert.equal(correctWarehouseInspection.statusCode, 201, JSON.stringify(correctWarehouseInspection.json()));
  const wrongWarehouseRelease = await post(app, `/api/v1/quality-inspections/${correctWarehouseReceipt.json().qualityInspectionId}/release`, {
    acceptedQuantity: '1', rejectedQuantity: '0', reason: 'Return to wrong warehouse', receivingLocationId: 'loc-receiving',
  }, 'north-po-wrong-release-location');
  assert.equal(wrongWarehouseRelease.statusCode, 409);
  assert.equal(wrongWarehouseRelease.json().error.code, 'QUALITY_RELEASE_WAREHOUSE_MISMATCH');
  const correctWarehouseRelease = await post(app, `/api/v1/quality-inspections/${correctWarehouseReceipt.json().qualityInspectionId}/release`, {
    acceptedQuantity: '1', rejectedQuantity: '0', reason: 'Return to assigned warehouse', receivingLocationId: receiving.id,
  }, 'north-po-correct-release-location');
  assert.equal(correctWarehouseRelease.statusCode, 201, JSON.stringify(correctWarehouseRelease.json()));
  const listedPurchaseOrder = (await app.inject('/api/v1/purchase-orders')).json()
    .find((item) => item.id === purchaseOrder.json().id);
  assert.equal(listedPurchaseOrder.warehouseId, warehouse.id);

  const invalidOrder = await post(app, '/api/v1/orders', {
    customerName: 'Cross tenant warehouse', warehouseId: 'warehouse-other-tenant', lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'warehouse-order-invalid-tenant');
  assert.equal(invalidOrder.statusCode, 404);
});

test('warehouse view and edit grants scope reads and reject receiving in an unassigned or view-only warehouse', async (t) => {
  const app = await createApp(t);
  const northResponse = await app.inject({ method: 'POST', url: '/api/v1/warehouses', payload: {
    code: 'wh-security', name: 'Security warehouse', timezone: 'Europe/Berlin',
  } });
  assert.equal(northResponse.statusCode, 201, JSON.stringify(northResponse.json()));
  const north = northResponse.json();
  const northReceiving = await app.inject({ method: 'POST', url: '/api/v1/locations', payload: {
    code: 'SEC-RCV', name: 'Security receiving', kind: 'receiving', warehouseId: north.id,
  } });
  assert.equal(northReceiving.statusCode, 201, JSON.stringify(northReceiving.json()));
  const northStorage = await app.inject({ method: 'POST', url: '/api/v1/locations', payload: {
    code: 'SEC-BIN', name: 'Security storage', kind: 'storage', warehouseId: north.id,
  } });
  assert.equal(northStorage.statusCode, 201, JSON.stringify(northStorage.json()));
  const northShipping = await app.inject({ method: 'POST', url: '/api/v1/locations', payload: {
    code: 'SEC-SHIP', name: 'Security shipping', kind: 'shipping', warehouseId: north.id,
  } });
  assert.equal(northShipping.statusCode, 201, JSON.stringify(northShipping.json()));

  const createWorker = async (username, accessLevel) => {
    const created = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
      username, displayName: username, password: 'Warehouse-access-test-42', role: 'operator',
      warehouseGrants: [{ warehouseId: accessLevel === 'edit' ? 'warehouse-main' : north.id, accessLevel }],
    } });
    assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
    const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
      username, password: 'Warehouse-access-test-42',
    } });
    assert.equal(login.statusCode, 200);
    return {
      id: created.json().id,
      headers: {
        cookie: String(login.headers['set-cookie']).split(';')[0],
        'x-csrf-token': login.json().csrfToken,
        'idempotency-key': `access-${username}-receive`,
      },
    };
  };

  const mainWorker = await createWorker('main.worker', 'edit');
  const mainWarehouses = await app.rawInject({ url: '/api/v1/warehouses', headers: mainWorker.headers });
  assert.deepEqual(mainWarehouses.json().map((warehouse) => warehouse.id), ['warehouse-main']);
  const mainInventory = await app.rawInject({ url: '/api/v1/inventory', headers: mainWorker.headers });
  assert.ok(mainInventory.json().length > 0);
  assert.ok(mainInventory.json().every((row) => row.warehouseId === 'warehouse-main'));
  const deniedUnassigned = await app.rawInject({
    method: 'POST', url: '/api/v1/receipts', headers: mainWorker.headers,
    payload: { sku: 'MOSS-001', locationId: northReceiving.json().id, locationScanCode: 'SEC-RCV', quantity: '1', lotCode: 'NO-ACCESS-LOT' },
  });
  assert.equal(deniedUnassigned.statusCode, 403);
  assert.equal(deniedUnassigned.json().error.code, 'WAREHOUSE_ACCESS_DENIED');
  const deniedCrossWarehouseTransfer = await app.rawInject({
    method: 'POST', url: '/api/v1/transfers',
    headers: { ...mainWorker.headers, 'idempotency-key': 'main-worker-cross-warehouse-transfer' },
    payload: {
      sku: 'MOSS-001', sourceLocationId: 'loc-a01', sourceLocationScanCode: 'A-01-01',
      destinationLocationId: northStorage.json().id, locationScanCode: 'SEC-BIN', quantity: '1',
    },
  });
  assert.equal(deniedCrossWarehouseTransfer.statusCode, 403);
  assert.equal(deniedCrossWarehouseTransfer.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const viewWorker = await createWorker('view.worker', 'view');
  const sharedUser = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'shared.worker', displayName: 'Shared Warehouse Worker', password: 'Warehouse-access-test-42', role: 'operator',
    warehouseGrants: [
      { warehouseId: 'warehouse-main', accessLevel: 'view' },
      { warehouseId: north.id, accessLevel: 'edit' },
    ],
  } });
  assert.equal(sharedUser.statusCode, 201, JSON.stringify(sharedUser.json()));
  const scopedReceipt = await post(app, '/api/v1/receipts', {
    sku: 'MOSS-001', locationId: northReceiving.json().id, locationScanCode: 'SEC-RCV',
    quantity: '1', lotCode: 'SCOPED-QUEUE-LOT',
  }, 'scoped-queue-receipt');
  assert.equal(scopedReceipt.statusCode, 201, JSON.stringify(scopedReceipt.json()));
  const scopedInspectionId = scopedReceipt.json().qualityInspectionId;
  const scopedInspection = await post(app, `/api/v1/quality-inspections/${scopedInspectionId}/inspect`, {
    acceptedQuantity: '1', heldQuantity: '0', rejectedQuantity: '0', reason: 'Release for scoped queue check',
  }, 'scoped-queue-inspect');
  assert.equal(scopedInspection.statusCode, 201, JSON.stringify(scopedInspection.json()));
  const mainWorkerQuality = await app.rawInject({ url: '/api/v1/quality-inspections', headers: mainWorker.headers });
  assert.equal(mainWorkerQuality.statusCode, 200);
  assert.ok(!mainWorkerQuality.json().some((inspection) => inspection.id === scopedInspectionId));
  const viewWorkerQuality = await app.rawInject({ url: '/api/v1/quality-inspections', headers: viewWorker.headers });
  assert.equal(viewWorkerQuality.statusCode, 200);
  assert.ok(viewWorkerQuality.json().some((inspection) => inspection.id === scopedInspectionId));
  const mainWorkerPutaway = await app.rawInject({ url: '/api/v1/putaway-tasks', headers: mainWorker.headers });
  assert.equal(mainWorkerPutaway.statusCode, 200);
  assert.ok(!mainWorkerPutaway.json().some((task) => task.qualityInspectionId === scopedInspectionId));
  const viewWorkerPutaway = await app.rawInject({ url: '/api/v1/putaway-tasks', headers: viewWorker.headers });
  assert.equal(viewWorkerPutaway.statusCode, 200);
  const scopedTask = viewWorkerPutaway.json().find((task) => task.qualityInspectionId === scopedInspectionId);
  assert.ok(scopedTask);
  const scopedPutaway = await post(app, `/api/v1/putaway-tasks/${scopedTask.id}/complete`, {
    destinationLocationId: northStorage.json().id, sourceLocationScanCode: 'SEC-RCV', locationScanCode: 'SEC-BIN', quantity: '1',
  }, 'scoped-queue-putaway');
  assert.equal(scopedPutaway.statusCode, 201, JSON.stringify(scopedPutaway.json()));
  const scopedBalance = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'MOSS-001', 'SEC-BIN');
  const scopedLot = scopedBalance.lots.find((lot) => lot.lotCode === 'SCOPED-QUEUE-LOT');
  assert.ok(scopedLot);
  const scopedCount = await post(app, '/api/v1/counts', {
    sku: 'MOSS-001', locationId: northStorage.json().id, locationScanCode: 'SEC-BIN', lotId: scopedLot.id,
    countedQuantity: '2', reason: 'Warehouse scoped count queue check', expectedBalanceVersion: scopedLot.version,
  }, 'scoped-queue-count');
  assert.equal(scopedCount.statusCode, 201, JSON.stringify(scopedCount.json()));
  const northCustomer = await post(app, '/api/v1/customers', {
    name: 'North-only customer', email: 'north@customer.example.test', phone: '+49 40 555 0300',
    addressLine1: 'North Street 8', city: 'Hamburg', country: 'Germany',
  }, 'north-warehouse-customer');
  assert.equal(northCustomer.statusCode, 201, JSON.stringify(northCustomer.json()));
  const northCustomerOrder = await post(app, '/api/v1/orders', {
    customerId: northCustomer.json().id, customerName: northCustomer.json().name,
    warehouseId: north.id, lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'north-warehouse-customer-order');
  assert.equal(northCustomerOrder.statusCode, 201, JSON.stringify(northCustomerOrder.json()));
  const mainWorkerCustomers = await app.rawInject({ url: '/api/v1/customers', headers: mainWorker.headers });
  assert.equal(mainWorkerCustomers.statusCode, 200);
  const northOnlyCustomerFromMain = mainWorkerCustomers.json().find((customer) => customer.id === northCustomer.json().id);
  assert.equal(northOnlyCustomerFromMain.name, 'North-only customer', 'order writers can search the tenant-wide customer directory by name');
  for (const field of ['email', 'phone', 'addressLine1', 'addressLine2', 'postalCode', 'city', 'region', 'country']) {
    assert.equal(northOnlyCustomerFromMain[field], null,
      `an editable main-warehouse operator cannot read customer field ${field} tied only to the north warehouse`);
  }
  const viewWorkerCustomers = await app.rawInject({ url: '/api/v1/customers', headers: viewWorker.headers });
  assert.equal(viewWorkerCustomers.statusCode, 200);
  const northCustomerForViewWorker = viewWorkerCustomers.json().find((customer) => customer.id === northCustomer.json().id);
  assert.equal(northCustomerForViewWorker.name, 'North-only customer');
  for (const field of ['email', 'phone', 'addressLine1', 'addressLine2', 'postalCode', 'city', 'region', 'country']) {
    assert.equal(northCustomerForViewWorker[field], null, `view-only access does not reveal customer field ${field}`);
  }
  const northEditor = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'north.editor', displayName: 'North Warehouse Editor', password: 'Warehouse-access-test-42', role: 'operator',
    warehouseGrants: [{ warehouseId: north.id, accessLevel: 'edit' }],
  } });
  assert.equal(northEditor.statusCode, 201, JSON.stringify(northEditor.json()));
  const northEditorLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'north.editor', password: 'Warehouse-access-test-42',
  } });
  assert.equal(northEditorLogin.statusCode, 200);
  const northEditorCustomers = await app.rawInject({ url: '/api/v1/customers', headers: {
    cookie: String(northEditorLogin.headers['set-cookie']).split(';')[0],
  } });
  const northEditorCustomer = northEditorCustomers.json().find((customer) => customer.id === northCustomer.json().id);
  assert.equal(northEditorCustomer.email, 'north@customer.example.test');
  assert.equal(northEditorCustomer.addressLine1, 'North Street 8');
  const mainWorkerCounts = await app.rawInject({ url: '/api/v1/cycle-count-adjustments', headers: mainWorker.headers });
  assert.equal(mainWorkerCounts.statusCode, 200);
  assert.ok(!mainWorkerCounts.json().some((count) => count.id === scopedCount.json().countId));
  const viewWorkerCounts = await app.rawInject({ url: '/api/v1/cycle-count-adjustments', headers: viewWorker.headers });
  assert.equal(viewWorkerCounts.statusCode, 200);
  assert.ok(viewWorkerCounts.json().some((count) => count.id === scopedCount.json().countId));
  const viewWarehouses = await app.rawInject({ url: '/api/v1/warehouses', headers: viewWorker.headers });
  assert.deepEqual(viewWarehouses.json().map((warehouse) => warehouse.id), [north.id]);
  const viewLocations = await app.rawInject({ url: '/api/v1/locations', headers: viewWorker.headers });
  assert.ok(viewLocations.json().length > 0);
  assert.ok(viewLocations.json().every((location) => location.warehouseId === north.id));
  const mainDashboard = await app.rawInject({ url: '/api/v1/dashboard', headers: mainWorker.headers });
  assert.equal(mainDashboard.statusCode, 200);
  assert.equal(mainDashboard.json().warehouseCount, 1);
  assert.ok(mainDashboard.json().inventory.every((row) => row.warehouseId === 'warehouse-main'));
  const viewDashboard = await app.rawInject({ url: '/api/v1/dashboard', headers: viewWorker.headers });
  assert.equal(viewDashboard.statusCode, 200);
  assert.equal(viewDashboard.json().warehouseCount, 1);
  assert.ok(viewDashboard.json().inventory.every((row) => row.warehouseId === north.id));
  for (const [worker, summary] of [[mainWorker, mainDashboard.json()], [viewWorker, viewDashboard.json()]]) {
    const read = async path => {
      const response = await app.rawInject({ url: '/api/v1/' + path, headers: worker.headers });
      assert.equal(response.statusCode, 200, path);
      return response.json();
    };
    const stock = await read('inventory');
    assert.equal(summary.productCount, new Set(stock.map(row => row.productId)).size);
    assert.equal(summary.lowStockCount, lowStockProducts(stock).size);
    for (const key of ['onHand', 'reserved']) {
      assert.equal(Number(summary[key]), stock.reduce((total,row) => total + Number(row[key]), 0));
    }
    assert.equal(summary.warehouseCount, (await read('warehouses')).length);
    assert.equal(summary.openOrderCount, (await read('orders')).filter(order => order.status === 'reserved').length);
    assert.equal(summary.openPurchaseOrderCount, (await read('purchase-orders')).filter(order =>
      ['open','partially_received'].includes(order.status)).length);
    assert.equal(summary.pendingQualityCount, (await read('quality-inspections')).filter(row => Number(row.pending) > 0).length);
  }
  assert.equal(viewDashboard.json().customerCount, 1, 'only the north customer has ordered at this site');
  const deniedViewOnly = await app.rawInject({
    method: 'POST', url: '/api/v1/receipts', headers: viewWorker.headers,
    payload: { sku: 'MOSS-001', locationId: northReceiving.json().id, locationScanCode: 'SEC-RCV', quantity: '1', lotCode: 'VIEW-ONLY-LOT' },
  });
  assert.equal(deniedViewOnly.statusCode, 403);
  assert.equal(deniedViewOnly.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const users = await app.inject('/api/v1/users');
  const viewUser = users.json().find((user) => user.id === viewWorker.id);
  assert.deepEqual(viewUser.warehouseGrants, [{ warehouseId: north.id, accessLevel: 'view' }]);

  const narrowManager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'narrow.manager', displayName: 'Narrow Manager', password: 'Warehouse-access-test-42', role: 'warehouse_manager',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
  } });
  assert.equal(narrowManager.statusCode, 201);
  const managerLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'narrow.manager', password: 'Warehouse-access-test-42',
  } });
  assert.equal(managerLogin.statusCode, 200);
  const managerHeaders = { cookie: String(managerLogin.headers['set-cookie']).split(';')[0] };
  const managerUsers = await app.rawInject({ url: '/api/v1/users', headers: managerHeaders });
  assert.equal(managerUsers.statusCode, 200);
  assert.equal(managerUsers.json().some((user) => user.id === viewWorker.id), false,
    'a manager cannot enumerate an account assigned only to another warehouse');
  const sharedUserForManager = managerUsers.json().find((user) => user.id === sharedUser.json().id);
  assert.ok(sharedUserForManager);
  assert.deepEqual(sharedUserForManager.warehouseGrants, [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
    'a shared account exposes only grants for the manager’s warehouses');
  const globalCatalogWrite = await app.rawInject({
    method: 'POST', url: '/api/v1/products',
    headers: { cookie: String(managerLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': managerLogin.json().csrfToken },
    payload: { sku: 'GLOBAL-01', name: 'Global shared item', category: 'Tests', uom: 'each', reorderPoint: '0' },
  });
  assert.equal(globalCatalogWrite.statusCode, 403);
  assert.equal(globalCatalogWrite.json().error.code, 'WAREHOUSE_ACCESS_DENIED');
});

test('warehouse access requests are reviewed only by assigned leaders and approval activates the grant', async (t) => {
  const app = await createApp(t);
  const warehouseResponse = await app.inject({ method: 'POST', url: '/api/v1/warehouses', payload: {
    code: 'wh-approval', name: 'Approval warehouse', timezone: 'Europe/Berlin',
  } });
  assert.equal(warehouseResponse.statusCode, 201, JSON.stringify(warehouseResponse.json()));
  const warehouse = warehouseResponse.json();

  const createAndLogin = async (username, role, warehouseGrants = []) => {
    const created = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
      username, displayName: username, password: 'Access-request-test-42', role, warehouseGrants,
    } });
    assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
    const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
      username, password: 'Access-request-test-42',
    } });
    assert.equal(login.statusCode, 200);
    return {
      id: created.json().id,
      headers: {
        cookie: String(login.headers['set-cookie']).split(';')[0],
        'x-csrf-token': login.json().csrfToken,
      },
    };
  };

  const requester = await createAndLogin('access.requester', 'operator');
  const assignedLeader = await createAndLogin('access.leader', 'warehouse_manager', [
    { warehouseId: warehouse.id, accessLevel: 'edit' },
  ]);
  const unrelatedLeader = await createAndLogin('unrelated.leader', 'warehouse_manager', [
    { warehouseId: 'warehouse-main', accessLevel: 'edit' },
  ]);

  const request = await app.rawInject({
    method: 'POST',
    url: '/api/v1/warehouse-access-requests',
    headers: requester.headers,
    payload: { warehouseId: warehouse.id, accessLevel: 'edit', note: 'I need to receive stock here.' },
  });
  assert.equal(request.statusCode, 201, JSON.stringify(request.json()));
  assert.equal(request.json().status, 'pending');

  const duplicate = await app.rawInject({
    method: 'POST',
    url: '/api/v1/warehouse-access-requests',
    headers: requester.headers,
    payload: { warehouseId: warehouse.id, accessLevel: 'view' },
  });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.json().error.code, 'ACCESS_REQUEST_ALREADY_PENDING');

  const requesterQueue = await app.rawInject({ url: '/api/v1/warehouse-access-requests', headers: requester.headers });
  assert.deepEqual(requesterQueue.json().map((item) => item.id), [request.json().id]);
  const directory = await app.rawInject({ url: '/api/v1/warehouse-access-requests/warehouses', headers: requester.headers });
  assert.ok(directory.json().some((item) => item.id === warehouse.id));
  const warehouseData = await app.rawInject({ url: '/api/v1/warehouses', headers: requester.headers });
  assert.ok(!warehouseData.json().some((item) => item.id === warehouse.id));

  const unrelatedQueue = await app.rawInject({ url: '/api/v1/warehouse-access-requests', headers: unrelatedLeader.headers });
  assert.ok(!unrelatedQueue.json().some((item) => item.id === request.json().id));
  const requestDecisionUrl = '/api/v1/warehouse-access-requests/' + request.json().id + '/decision';
  const unrelatedDecision = await app.rawInject({
    method: 'POST',
    url: requestDecisionUrl,
    headers: unrelatedLeader.headers,
    payload: { decision: 'approved' },
  });
  assert.equal(unrelatedDecision.statusCode, 404);

  const selfLeader = await createAndLogin('self.leader', 'warehouse_manager', [
    { warehouseId: 'warehouse-main', accessLevel: 'edit' },
  ]);
  const selfRequest = await app.rawInject({
    method: 'POST',
    url: '/api/v1/warehouse-access-requests',
    headers: selfLeader.headers,
    payload: { warehouseId: warehouse.id, accessLevel: 'view' },
  });
  assert.equal(selfRequest.statusCode, 201);
  const assignedSelfLeader = await app.inject({
    method: 'PATCH',
    url: '/api/v1/users/' + selfLeader.id,
    payload: { warehouseGrants: [
      { warehouseId: 'warehouse-main', accessLevel: 'edit' },
      { warehouseId: warehouse.id, accessLevel: 'edit' },
    ] },
  });
  assert.equal(assignedSelfLeader.statusCode, 200);
  const selfLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'self.leader', password: 'Access-request-test-42',
  } });
  const selfHeaders = {
    cookie: String(selfLogin.headers['set-cookie']).split(';')[0],
    'x-csrf-token': selfLogin.json().csrfToken,
  };
  const selfDecision = await app.rawInject({
    method: 'POST',
    url: '/api/v1/warehouse-access-requests/' + selfRequest.json().id + '/decision',
    headers: selfHeaders,
    payload: { decision: 'approved' },
  });
  assert.equal(selfDecision.statusCode, 403);
  assert.equal(selfDecision.json().error.code, 'ACCESS_REQUEST_SELF_DECISION');

  const leaderQueue = await app.rawInject({ url: '/api/v1/warehouse-access-requests', headers: assignedLeader.headers });
  assert.ok(leaderQueue.json().some((item) => item.id === request.json().id));
  const approval = await app.rawInject({
    method: 'POST',
    url: requestDecisionUrl,
    headers: assignedLeader.headers,
    payload: { decision: 'approved' },
  });
  assert.equal(approval.statusCode, 200, JSON.stringify(approval.json()));
  assert.equal(approval.json().status, 'approved');
  assert.equal(approval.json().decisionByName, 'access.leader');

  const revokedSession = await app.rawInject({ url: '/api/v1/warehouses', headers: requester.headers });
  assert.equal(revokedSession.statusCode, 401, 'approval revokes the requesters old session');
  const requesterLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'access.requester', password: 'Access-request-test-42',
  } });
  assert.equal(requesterLogin.statusCode, 200);
  const newHeaders = {
    cookie: String(requesterLogin.headers['set-cookie']).split(';')[0],
    'x-csrf-token': requesterLogin.json().csrfToken,
  };
  const newlyGranted = await app.rawInject({ url: '/api/v1/warehouses', headers: newHeaders });
  assert.ok(newlyGranted.json().some((item) => item.id === warehouse.id && item.accessLevel === 'edit'));

  const db = new DatabaseSync(app.dbPath);
  try {
    const audits = db.prepare("SELECT action FROM audit_log WHERE resource_type = 'warehouse_access_request' AND resource_id = ? ORDER BY created_at")
      .all(request.json().id);
    assert.deepEqual(audits.map((item) => item.action).sort(), ['warehouse_access.approve', 'warehouse_access.request']);
  } finally {
    db.close();
  }
});

test('warehouse access denial requires a reason and does not create a grant', async (t) => {
  const app = await createApp(t);
  const warehouseResponse = await app.inject({ method: 'POST', url: '/api/v1/warehouses', payload: {
    code: 'wh-denied', name: 'Denied warehouse', timezone: 'Europe/Berlin',
  } });
  assert.equal(warehouseResponse.statusCode, 201);
  const warehouse = warehouseResponse.json();
  const created = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'access.denied', displayName: 'Access Denied', password: 'Access-denial-test-42', role: 'viewer',
  } });
  assert.equal(created.statusCode, 201);
  const requesterLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'access.denied', password: 'Access-denial-test-42',
  } });
  const requesterHeaders = {
    cookie: String(requesterLogin.headers['set-cookie']).split(';')[0],
    'x-csrf-token': requesterLogin.json().csrfToken,
  };
  const request = await app.rawInject({ method: 'POST', url: '/api/v1/warehouse-access-requests', headers: requesterHeaders,
    payload: { warehouseId: warehouse.id, accessLevel: 'view' } });
  assert.equal(request.statusCode, 201);
  const requestDecisionUrl = '/api/v1/warehouse-access-requests/' + request.json().id + '/decision';

  const missingReason = await app.inject({
    method: 'POST', url: requestDecisionUrl, payload: { decision: 'denied' },
  });
  assert.equal(missingReason.statusCode, 400);
  assert.equal(missingReason.json().error.code, 'ACCESS_REQUEST_REASON_REQUIRED');

  const denied = await app.inject({
    method: 'POST', url: requestDecisionUrl,
    payload: { decision: 'denied', reason: 'The current team does not need access.' },
  });
  assert.equal(denied.statusCode, 200, JSON.stringify(denied.json()));
  assert.equal(denied.json().status, 'denied');
  assert.equal(denied.json().decisionReason, 'The current team does not need access.');

  const user = (await app.inject('/api/v1/users')).json().find((item) => item.id === created.json().id);
  assert.deepEqual(user.warehouseGrants, []);
  const history = await app.rawInject({ url: '/api/v1/warehouse-access-requests', headers: requesterHeaders });
  assert.equal(history.json()[0].status, 'denied');
});

test('receipt is atomic and idempotent; reusing its key for another body conflicts', async (t) => {
  const app = await createApp(t);
  const body = { sku: 'MOSS-001', locationId: 'loc-receiving', quantity: '2.5', lotCode: 'MOSS-LOT-001', expiryDate: '2028-12-31', reason: 'Supplier receipt' };
  const first = await post(app, '/api/v1/receipts', body, 'test-receipt-001');
  const replay = await post(app, '/api/v1/receipts', body, 'test-receipt-001');
  assert.equal(first.statusCode, 201);
  assert.equal(first.json().status, 'committed');
  assert.equal(first.json().lotCode, 'MOSS-LOT-001');
  assert.equal(first.json().expiryDate, '2028-12-31');
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.equal(replay.json().movementId, first.json().movementId);
  const db = new DatabaseSync(app.dbPath);
  try {
    const queued = db.prepare(`SELECT outbox.status, outbox.event_type, outbox.source_audit_id, audit.action, audit.resource_id
      FROM event_outbox AS outbox
      JOIN audit_log AS audit ON audit.tenant_id = outbox.tenant_id AND audit.id = outbox.source_audit_id
      WHERE outbox.event_type = 'inventory.receipt.post' AND outbox.aggregate_id = ?`)
      .all(first.json().movementId);
    assert.equal(queued.length, 1, 'an idempotent retry must not enqueue another event');
    assert.deepEqual({
      status: queued[0].status,
      action: queued[0].action,
      resourceId: queued[0].resource_id,
    }, { status: 'pending', action: 'inventory.receipt.post', resourceId: first.json().movementId });
  } finally {
    db.close();
  }
  const movementRows = (await app.inject('/api/v1/movements')).json();
  assert.equal(movementRows.find((movement) => movement.id === first.json().movementId).actorName, 'Demo Admin');

  const conflict = await post(app, '/api/v1/receipts', { ...body, quantity: '3' }, 'test-receipt-001');
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error.code, 'IDEMPOTENCY_KEY_REUSED');
  const rows = (await app.inject('/api/v1/inventory')).json();
  assert.equal(inventoryRow(rows, 'MOSS-001', 'RCV-01').onHand, '2.5');
  assert.equal(inventoryRow(rows, 'MOSS-001', 'RCV-01').lots.find((lot) => lot.lotCode === 'MOSS-LOT-001').onHand, '2.5');
});

test('configured product barcodes are unique and must match direct and purchase-order receipt scans', async (t) => {
  const app = await createApp(t);
  const product = await post(app, '/api/v1/products', {
    sku: 'BARCODE-ITEM', name: 'Scannable item', category: 'Test goods', uom: 'each', reorderPoint: '0', barcode: ' 00012345 ',
  });
  assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
  assert.equal(product.json().barcode, '00012345');
  const otherProduct = await post(app, '/api/v1/products', {
    sku: 'BARCODE-OTHER', name: 'Other item', category: 'Test goods', uom: 'each', reorderPoint: '0',
  });
  assert.equal(otherProduct.statusCode, 201);
  const duplicateUpdate = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${otherProduct.json().id}`, payload: { version: 1, barcode: '00012345' },
  });
  assert.equal(duplicateUpdate.statusCode, 409);
  assert.equal(duplicateUpdate.json().error.code, 'BARCODE_TAKEN');
  assert.equal((await app.inject('/api/v1/products')).json().find((item) => item.id === product.json().id).barcode, '00012345');

  const directUrl = '/api/v1/receipts';
  const direct = { sku: 'BARCODE-ITEM', locationId: 'loc-receiving', quantity: '1', lotCode: 'BARCODE-DIRECT' };
  const missingDirectBarcode = await post(app, directUrl, direct, 'barcode-direct-missing');
  assert.equal(missingDirectBarcode.statusCode, 400);
  assert.equal(missingDirectBarcode.json().error.code, 'BARCODE_REQUIRED');
  const wrongDirectBarcode = await post(app, directUrl, { ...direct, barcode: '00012346' }, 'barcode-direct-wrong');
  assert.equal(wrongDirectBarcode.statusCode, 409);
  assert.equal(wrongDirectBarcode.json().error.code, 'BARCODE_MISMATCH');
  const validDirect = await post(app, directUrl, { ...direct, barcode: ' 00012345 ' }, 'barcode-direct-valid');
  assert.equal(validDirect.statusCode, 201, JSON.stringify(validDirect.json()));

  const supplier = await post(app, '/api/v1/suppliers', { name: 'Barcode supplier' }, 'barcode-supplier-create');
  assert.equal(supplier.statusCode, 201);
  const order = await post(app, '/api/v1/purchase-orders', {
    supplierId: supplier.json().id, lines: [{ sku: 'BARCODE-ITEM', quantity: '2' }],
  }, 'barcode-purchase-create');
  assert.equal(order.statusCode, 201);
  const line = order.json().lines[0];
  const receiveUrl = `/api/v1/purchase-orders/${order.json().id}/lines/${line.id}/receive`;
  const purchaseReceipt = { locationId: 'loc-receiving', quantity: '2', lotCode: 'BARCODE-PO' };
  const missingPurchaseBarcode = await post(app, receiveUrl, purchaseReceipt, 'barcode-po-missing');
  assert.equal(missingPurchaseBarcode.statusCode, 400);
  assert.equal(missingPurchaseBarcode.json().error.code, 'BARCODE_REQUIRED');
  const wrongPurchaseBarcode = await post(app, receiveUrl, { ...purchaseReceipt, barcode: '00012346' }, 'barcode-po-wrong');
  assert.equal(wrongPurchaseBarcode.statusCode, 409);
  assert.equal(wrongPurchaseBarcode.json().error.code, 'BARCODE_MISMATCH');
  const validPurchaseReceipt = await post(app, receiveUrl, { ...purchaseReceipt, barcode: '00012345' }, 'barcode-po-valid');
  assert.equal(validPurchaseReceipt.statusCode, 201, JSON.stringify(validPurchaseReceipt.json()));
  assert.equal(validPurchaseReceipt.json().received, '2');
});

test('location capacity is exposed by the API and enforced for full and partial putaway', async (t) => {
  const app = await createApp(t);
  const product = await post(app, '/api/v1/products', {
    sku: 'CAPACITY-API', name: 'Capacity test item', category: 'Test goods', uom: 'each', reorderPoint: '0', unitVolumeCm3: 400,
  });
  assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
  const location = await post(app, '/api/v1/locations', {
    code: 'CAPACITY-API-BIN', name: 'Capacity bin', kind: 'storage', capacityCm3: 800,
  });
  assert.equal(location.statusCode, 201, JSON.stringify(location.json()));
  assert.equal(location.json().capacityCm3, 800);
  const catalog = await app.inject('/api/v1/catalog');
  assert.equal(catalog.json().products.find((item) => item.id === product.json().id).unitVolumeCm3, 400);

  const receipt = await post(app, '/api/v1/receipts', {
    sku: 'CAPACITY-API', locationId: 'loc-receiving', quantity: '3', lotCode: 'CAPACITY-API-LOT',
  }, 'capacity-api-receipt');
  assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));
  const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: '3', heldQuantity: '0', rejectedQuantity: '0', reason: 'Capacity check',
  }, 'capacity-api-inspect');
  assert.equal(inspection.statusCode, 201);
  const task = (await app.inject('/api/v1/putaway-tasks')).json()
    .find((item) => item.qualityInspectionId === receipt.json().qualityInspectionId);
  assert.equal(task.suggestedDestinationId, 'loc-a01');
  assert.equal(task.suggestionType, 'least_mixed');

  const fullTask = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: location.json().id, quantity: '3',
  }, 'capacity-api-full-task');
  assert.equal(fullTask.statusCode, 409);
  assert.equal(fullTask.json().error.code, 'LOCATION_CAPACITY_EXCEEDED');
  const partialTask = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: location.json().id, quantity: '2',
  }, 'capacity-api-partial-task');
  assert.equal(partialTask.statusCode, 201, JSON.stringify(partialTask.json()));

  const tooSmall = await app.inject({
    method: 'PATCH', url: `/api/v1/locations/${location.json().id}`, payload: { version: 1, capacityCm3: 700 },
  });
  assert.equal(tooSmall.statusCode, 409);
  assert.equal(tooSmall.json().error.code, 'LOCATION_CAPACITY_BELOW_STOCK');
  const tooLargeProduct = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${product.json().id}`, payload: { version: 1, unitVolumeCm3: 500 },
  });
  assert.equal(tooLargeProduct.statusCode, 409);
  assert.equal(tooLargeProduct.json().error.code, 'PRODUCT_VOLUME_EXCEEDS_LOCATION_CAPACITY');
});

test('quality inspection gates transfer and reservation, enforces reviewer permission and quarantines dispositions', async (t) => {
  const app = await createApp(t);
  const product = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
    sku: 'QC-ONLY-01', name: 'Quality gated item', category: 'Test goods', uom: 'each', reorderPoint: '0',
  } });
  assert.equal(product.statusCode, 201, JSON.stringify(product.json()));

  const receipt = await post(app, '/api/v1/receipts', {
    sku: 'QC-ONLY-01', locationId: 'loc-receiving', quantity: '2', lotCode: 'QC-ONLY-LOT-1',
  }, 'quality-gate-receipt-1');
  assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));
  assert.equal(receipt.json().qualityStatus, 'pending');
  const inspections = await app.inject('/api/v1/quality-inspections');
  const inspection = inspections.json().find((item) => item.id === receipt.json().qualityInspectionId);
  assert.equal(inspection.status, 'pending');
  assert.equal(inspection.pending, '2');

  const receiving = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'QC-ONLY-01', 'RCV-01');
  assert.equal(receiving.onHand, '2');
  assert.equal(receiving.available, '0');
  assert.equal(receiving.lots.find((lot) => lot.lotCode === 'QC-ONLY-LOT-1').pendingInspection, '2');
  const blockedTransfer = await post(app, '/api/v1/transfers', {
    sku: 'QC-ONLY-01', sourceLocationId: 'loc-receiving', destinationLocationId: 'loc-a01', quantity: '1',
  }, 'quality-gate-transfer-before-inspection');
  assert.equal(blockedTransfer.statusCode, 409);
  assert.equal(blockedTransfer.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');
  const blockedOrder = await post(app, '/api/v1/orders', {
    customerName: 'QC Pending Shop', lines: [{ sku: 'QC-ONLY-01', quantity: '1' }],
  }, 'quality-gate-order-before-inspection');
  assert.equal(blockedOrder.statusCode, 409);
  assert.equal(blockedOrder.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');

  const operator = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'qc.operator', displayName: 'QC Operator', password: 'QC-operator-pass-42', role: 'operator',
  } });
  assert.equal(operator.statusCode, 201);
  const operatorLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'qc.operator', password: 'QC-operator-pass-42',
  } });
  assert.equal(operatorLogin.statusCode, 200);
  const operatorHeaders = {
    cookie: String(operatorLogin.headers['set-cookie']).split(';')[0],
    'x-csrf-token': operatorLogin.json().csrfToken,
    'idempotency-key': 'quality-gate-operator-inspect',
  };
  const deniedReview = await app.rawInject({ method: 'POST',
    url: `/api/v1/quality-inspections/${inspection.id}/inspect`, headers: operatorHeaders,
    payload: { acceptedQuantity: '2', heldQuantity: '0', rejectedQuantity: '0', reason: 'Not allowed' },
  });
  assert.equal(deniedReview.statusCode, 403);
  const mismatchedSplit = await post(app, `/api/v1/quality-inspections/${inspection.id}/inspect`, {
    acceptedQuantity: '1', heldQuantity: '0', rejectedQuantity: '0', reason: 'Incomplete split',
  }, 'quality-gate-invalid-split');
  assert.equal(mismatchedSplit.statusCode, 400);
  assert.equal(mismatchedSplit.json().error.code, 'QUALITY_QUANTITY_MISMATCH');

  const manager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'qc.manager', displayName: 'QC Manager', password: 'QC-manager-pass-42', role: 'warehouse_manager',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
  } });
  assert.equal(manager.statusCode, 201);
  const managerLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'qc.manager', password: 'QC-manager-pass-42',
  } });
  assert.equal(managerLogin.statusCode, 200);
  const managerHeaders = {
    cookie: String(managerLogin.headers['set-cookie']).split(';')[0],
    'x-csrf-token': managerLogin.json().csrfToken,
    'idempotency-key': 'quality-gate-manager-decision',
  };

  const decisionBody = {
    acceptedQuantity: '1', heldQuantity: '0.5', rejectedQuantity: '0.5',
    reason: 'Separate one unit for follow-up', sourceLocationScanCode: 'RCV-01',
    quarantineLocationId: 'loc-quarantine', locationScanCode: 'QA-01',
  };
  const decision = await app.rawInject({ method: 'POST',
    url: `/api/v1/quality-inspections/${inspection.id}/inspect`, headers: managerHeaders, payload: decisionBody,
  });
  assert.equal(decision.statusCode, 201, JSON.stringify(decision.json()));
  assert.equal(decision.json().status, 'held');
  assert.equal(decision.json().accepted, '1');
  assert.equal(decision.json().held, '0.5');
  assert.equal(decision.json().rejected, '0.5');
  let putawayTasks = (await app.inject('/api/v1/putaway-tasks')).json()
    .filter((task) => task.qualityInspectionId === inspection.id);
  assert.equal(putawayTasks.length, 1);
  assert.equal(putawayTasks[0].quantity, '1');
  assert.equal(putawayTasks[0].status, 'open');

  const quarantined = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'QC-ONLY-01', 'QA-01');
  assert.equal(quarantined.onHand, '1');
  assert.equal(quarantined.available, '0');
  assert.equal(quarantined.lots.find((item) => item.lotCode === 'QC-ONLY-LOT-1').available, '0');
  const lot = quarantined.lots.find((item) => item.lotCode === 'QC-ONLY-LOT-1');
  const lockedCount = await post(app, '/api/v1/counts', {
    sku: 'QC-ONLY-01', locationId: 'loc-quarantine', lotId: lot.id,
    countedQuantity: '0', reason: 'Count quarantined stock',
  }, 'quality-gate-count-locked');
  assert.equal(lockedCount.statusCode, 409);
  assert.equal(lockedCount.json().error.code, 'QUALITY_QUARANTINE_LOCKED');

  const releaseBody = { acceptedQuantity: '0.25', rejectedQuantity: '0.25', reason: 'Review complete', receivingLocationId: 'loc-receiving' };
  const release = await post(app, `/api/v1/quality-inspections/${inspection.id}/release`, releaseBody, 'quality-gate-release');
  assert.equal(release.statusCode, 201, JSON.stringify(release.json()));
  assert.equal(release.json().status, 'mixed');
  assert.equal(release.json().accepted, '1.25');
  assert.equal(release.json().held, '0');
  assert.equal(release.json().rejected, '0.75');
  putawayTasks = (await app.inject('/api/v1/putaway-tasks')).json()
    .filter((task) => task.qualityInspectionId === inspection.id);
  assert.deepEqual(putawayTasks.map((task) => task.quantity).sort(), ['0.25', '1']);
  const releaseReplay = await post(app, `/api/v1/quality-inspections/${inspection.id}/release`, releaseBody, 'quality-gate-release');
  assert.equal(releaseReplay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(releaseReplay.json(), release.json());

  const finalQuarantine = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'QC-ONLY-01', 'QA-01');
  assert.equal(finalQuarantine.onHand, '0.75');
  assert.equal(finalQuarantine.available, '0');
  assert.equal(finalQuarantine.lots.find((item) => item.lotCode === 'QC-ONLY-LOT-1').onHand, '0.75');
  assert.equal(finalQuarantine.lots.find((item) => item.lotCode === 'QC-ONLY-LOT-1').available, '0');
});

test('putaway task recommendations can be overridden and completions support partial quantities with idempotent replay', async (t) => {
  const app = await createApp(t);
  const product = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
    sku: 'PUTAWAY-TASK-01', name: 'Putaway task item', category: 'Test goods', uom: 'each', reorderPoint: '0',
  } });
  assert.equal(product.statusCode, 201);
  const receipt = await post(app, '/api/v1/receipts', {
    sku: 'PUTAWAY-TASK-01', locationId: 'loc-receiving', quantity: '2', lotCode: 'PUTAWAY-TASK-LOT',
  }, 'putaway-task-receipt');
  assert.equal(receipt.statusCode, 201);
  assert.equal((await app.inject('/api/v1/putaway-tasks')).json().length, 0);

  const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: '2', heldQuantity: '0', rejectedQuantity: '0', reason: 'Inspection passed',
  }, 'putaway-task-inspect');
  assert.equal(inspection.statusCode, 201);
  const task = (await app.inject('/api/v1/putaway-tasks')).json()[0];
  assert.equal(task.suggestedDestinationId, 'loc-a01');
  assert.equal(task.remaining, '2');

  const firstMove = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-a02', quantity: '0.75', reason: 'Place close to pick route',
  }, 'putaway-task-partial');
  assert.equal(firstMove.statusCode, 201, JSON.stringify(firstMove.json()));
  assert.equal(firstMove.json().task.completed, '0.75');
  assert.equal(firstMove.json().task.remaining, '1.25');
  assert.equal(firstMove.json().task.status, 'open');
  const replay = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-a02', quantity: '0.75', reason: 'Place close to pick route',
  }, 'putaway-task-partial');
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), firstMove.json());

  const finish = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-a02', quantity: '1.25',
  }, 'putaway-task-finish');
  assert.equal(finish.statusCode, 201);
  assert.equal(finish.json().task.status, 'completed');
  const finishReplay = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-a02', quantity: '1.25',
  }, 'putaway-task-finish');
  assert.equal(finishReplay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(finishReplay.json(), finish.json());
  const remaining = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-a02', quantity: '0.001',
  }, 'putaway-task-after-complete');
  assert.equal(remaining.statusCode, 409);
  assert.equal(remaining.json().error.code, 'PUTAWAY_TASK_COMPLETE');
  const rows = (await app.inject('/api/v1/inventory')).json();
  assert.equal(inventoryRow(rows, 'PUTAWAY-TASK-01', 'RCV-01').onHand, '0');
  assert.equal(inventoryRow(rows, 'PUTAWAY-TASK-01', 'A-02-01').onHand, '2');
});

test('expired accepted stock recommends quarantine and cannot be put away into storage', async (t) => {
  const app = await createApp(t);
  const receipt = await post(app, '/api/v1/receipts', {
    sku: 'MOSS-001', locationId: 'loc-receiving', quantity: '1', lotCode: 'PUTAWAY-EXPIRED-LOT', expiryDate: '2000-01-01',
  }, 'putaway-expired-receipt');
  assert.equal(receipt.statusCode, 201);
  const inspection = await post(app, `/api/v1/quality-inspections/${receipt.json().qualityInspectionId}/inspect`, {
    acceptedQuantity: '1', heldQuantity: '0', rejectedQuantity: '0', reason: 'Expired on arrival',
  }, 'putaway-expired-inspect');
  assert.equal(inspection.statusCode, 201);
  const task = (await app.inject('/api/v1/putaway-tasks')).json().find((item) => item.qualityInspectionId === inspection.json().id);
  assert.equal(task.expired, true);
  assert.equal(task.suggestedDestinationId, 'loc-quarantine');
  const blocked = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-a01', quantity: '1',
  }, 'putaway-expired-blocked');
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().error.code, 'EXPIRED_PUTAWAY_REQUIRES_QUARANTINE');
  const quarantined = await post(app, `/api/v1/putaway-tasks/${task.id}/complete`, {
    destinationLocationId: 'loc-quarantine', quantity: '1',
  }, 'putaway-expired-quarantine');
  assert.equal(quarantined.statusCode, 201, JSON.stringify(quarantined.json()));
  assert.equal(quarantined.json().task.status, 'completed');
});

test('a batch code cannot be reused with another expiry date and invalid calendar dates are rejected', async (t) => {
  const app = await createApp(t);
  const first = await post(app, '/api/v1/receipts', {
    sku: 'SPROUT-024', locationId: 'loc-receiving', quantity: '1', lotCode: 'SPROUT-BATCH-1', expiryDate: '2028-06-30',
  }, 'test-lot-expiry-first');
  assert.equal(first.statusCode, 201);

  const mismatch = await post(app, '/api/v1/receipts', {
    sku: 'SPROUT-024', locationId: 'loc-receiving', quantity: '1', lotCode: 'SPROUT-BATCH-1', expiryDate: '2029-06-30',
  }, 'test-lot-expiry-mismatch');
  assert.equal(mismatch.statusCode, 409);
  assert.equal(mismatch.json().error.code, 'LOT_EXPIRY_CONFLICT');

  const invalidDate = await post(app, '/api/v1/receipts', {
    sku: 'SPROUT-024', locationId: 'loc-receiving', quantity: '1', lotCode: 'SPROUT-BAD-DATE', expiryDate: '2028-02-30',
  }, 'test-lot-invalid-date');
  assert.equal(invalidDate.statusCode, 400);
  assert.equal(invalidDate.json().error.code, 'INVALID_EXPIRY_DATE');
});

test('FEFO reserves the earliest unexpired batches and carries their identity through pick and ship', async (t) => {
  const app = await createApp(t);
  const early = futureDate(30);
  const later = futureDate(120);
  const expired = '2000-01-01';
  const receiptA = await receiveAndAccept(app, {
    sku: 'MOSS-001', quantity: '1', lotCode: 'MOSS-FEFO-A', expiryDate: early,
    destinationLocationId: 'loc-a01', key: 'test-fefo-receipt-a',
  });
  const receiptB = await receiveAndAccept(app, {
    sku: 'MOSS-001', quantity: '1', lotCode: 'MOSS-FEFO-B', expiryDate: later,
    destinationLocationId: 'loc-a01', key: 'test-fefo-receipt-b',
  });
  const receiptExpired = await receiveAndAccept(app, {
    sku: 'MOSS-001', quantity: '5', lotCode: 'MOSS-EXPIRED', expiryDate: expired,
    key: 'test-fefo-receipt-expired',
  });
  assert.equal(receiptA.receipt.statusCode, 201);
  assert.equal(receiptB.receipt.statusCode, 201);
  assert.equal(receiptExpired.receipt.statusCode, 201);

  const created = await post(app, '/api/v1/orders', {
    customerName: 'FEFO Test Shop', lines: [{ sku: 'MOSS-001', quantity: '1.5' }],
  }, 'test-fefo-order-create');
  assert.equal(created.statusCode, 201);
  assert.deepEqual(created.json().reservations.map((item) => item.lotCode), ['MOSS-FEFO-A', 'MOSS-FEFO-B']);
  assert.equal(created.json().reservations[0].expiryDate, early);

  const orderId = created.json().orderId;
  const listedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.deepEqual(listedOrder.lines[0].lots.map((lot) => lot.lotCode), ['MOSS-FEFO-A', 'MOSS-FEFO-B']);
  const picked = await post(app, `/api/v1/orders/${orderId}/pick`, {}, 'test-fefo-order-pick');
  assert.equal(picked.statusCode, 200);
  assert.deepEqual(picked.json().picks.map((item) => item.lotCode), ['MOSS-FEFO-A', 'MOSS-FEFO-B']);
  const packageResult = await createOrderPackage(app, orderId, 'FEFO-ORDER-P1', [
    { lineId: listedOrder.lines[0].id, quantity: '1.5' },
  ], 'test-fefo-order-pack');
  assert.equal(packageResult.statusCode, 201, JSON.stringify(packageResult.json()));
  const shipped = await post(app, `/api/v1/orders/${orderId}/ship`, { packageIds: [packageResult.json().id] }, 'test-fefo-order-ship');
  assert.equal(shipped.statusCode, 200);
  assert.deepEqual(shipped.json().shipments.map((item) => item.lotCode), ['MOSS-FEFO-A', 'MOSS-FEFO-B']);

  const inventory = await app.inject('/api/v1/inventory');
  assert.equal(inventory.statusCode, 200, JSON.stringify(inventory.json()));
  const rows = inventory.json();
  for (const row of rows) {
    const lotOnHand = row.lots.reduce((sum, lot) => sum + Number(lot.onHand), 0);
    const lotReserved = row.lots.reduce((sum, lot) => sum + Number(lot.reserved), 0);
    assert.equal(lotOnHand, Number(row.onHand), `lot on-hand must reconcile for ${row.sku} at ${row.locationCode}`);
    assert.equal(lotReserved, Number(row.reserved), `lot reservations must reconcile for ${row.sku} at ${row.locationCode}`);
  }
});

test('FIFO and LIFO reserve lots by receipt chronology and keep existing reservation order after a policy change', async (t) => {
  const app = await createApp(t);
  for (const policy of ['fifo', 'lifo']) {
    const sku = `ROTATION-${policy.toUpperCase()}`;
    const createdProduct = await post(app, '/api/v1/products', {
      sku, name: `${policy.toUpperCase()} rotation test`, category: 'Test goods', uom: 'each', reorderPoint: '0', rotationPolicy: policy,
    });
    assert.equal(createdProduct.statusCode, 201, JSON.stringify(createdProduct.json()));
    assert.equal(createdProduct.json().rotationPolicy, policy);
    const firstLot = `${sku}-A`;
    const secondLot = `${sku}-B`;
    const firstExpiry = policy === 'fifo' ? futureDate(120) : futureDate(20);
    const secondExpiry = policy === 'fifo' ? futureDate(20) : futureDate(120);
    await receiveAndAccept(app, { sku, quantity: '1', lotCode: firstLot, expiryDate: firstExpiry, destinationLocationId: 'loc-a01', key: `${sku}-receipt-a` });
    await receiveAndAccept(app, { sku, quantity: '1', lotCode: secondLot, expiryDate: secondExpiry, destinationLocationId: 'loc-a01', key: `${sku}-receipt-b` });

    const db = new DatabaseSync(app.dbPath);
    try {
      db.prepare('UPDATE lots SET created_at = ? WHERE tenant_id = ? AND product_id = ? AND lot_code = ?')
        .run('2026-01-01T00:00:00.000Z', 'demo-leafypaw', createdProduct.json().id, firstLot);
      db.prepare('UPDATE lots SET created_at = ? WHERE tenant_id = ? AND product_id = ? AND lot_code = ?')
        .run('2026-02-01T00:00:00.000Z', 'demo-leafypaw', createdProduct.json().id, secondLot);
    } finally { db.close(); }

    const order = await post(app, '/api/v1/orders', {
      customerName: `${policy.toUpperCase()} rotation shop`, lines: [{ sku, quantity: '1.5' }],
    }, `${sku}-order`);
    assert.equal(order.statusCode, 201, JSON.stringify(order.json()));
    const expected = policy === 'fifo' ? [firstLot, secondLot] : [secondLot, firstLot];
    assert.deepEqual(order.json().reservations.map((item) => item.lotCode), expected);

    const changedPolicy = policy === 'fifo' ? 'lifo' : 'fifo';
    const changed = await app.inject({
      method: 'PATCH', url: `/api/v1/products/${createdProduct.json().id}`,
      payload: { version: createdProduct.json().version, rotationPolicy: changedPolicy },
    });
    assert.equal(changed.statusCode, 200, JSON.stringify(changed.json()));
    const picked = await post(app, `/api/v1/orders/${order.json().orderId}/pick`, {}, `${sku}-pick`);
    assert.equal(picked.statusCode, 200, JSON.stringify(picked.json()));
    assert.deepEqual(picked.json().picks.map((item) => item.lotCode), expected, 'saved reservations keep their original lot sequence');
  }
});

test('expired batches are excluded from available stock and order reservation', async (t) => {
  const app = await createApp(t);
  const expiredReceipt = await receiveAndAccept(app, {
    sku: 'TOOL-PRN-02', quantity: '2', lotCode: 'PRUNER-EXPIRED', expiryDate: '2000-01-01',
    key: 'test-expired-receipt',
  });
  assert.equal(expiredReceipt.receipt.statusCode, 201);
  const row = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'TOOL-PRN-02', 'RCV-01');
  assert.equal(row.onHand, '2');
  assert.equal(row.available, '0');
  assert.equal(row.lots.find((lot) => lot.lotCode === 'PRUNER-EXPIRED').expired, true);
  const blockedPutaway = await post(app, '/api/v1/transfers', {
    sku: 'TOOL-PRN-02', sourceLocationId: 'loc-receiving', destinationLocationId: 'loc-a01', quantity: '2',
  }, 'test-expired-putaway');
  assert.equal(blockedPutaway.statusCode, 409);
  assert.equal(blockedPutaway.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');

  const order = await post(app, '/api/v1/orders', {
    customerName: 'Expired Stock Test', lines: [{ sku: 'TOOL-PRN-02', quantity: '19' }],
  }, 'test-expired-order');
  assert.equal(order.statusCode, 409);
  assert.equal(order.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');
});

test('putaway splits a transfer by batch using FEFO and cycle counts target one batch', async (t) => {
  const app = await createApp(t);
  const first = await receiveAndAccept(app, {
    sku: 'SOIL-010', quantity: '1', lotCode: 'SOIL-EARLY', expiryDate: futureDate(20), key: 'test-transfer-fefo-a',
  });
  const second = await receiveAndAccept(app, {
    sku: 'SOIL-010', quantity: '1', lotCode: 'SOIL-LATE', expiryDate: futureDate(90), key: 'test-transfer-fefo-b',
  });
  const transfer = await post(app, '/api/v1/transfers', {
    sku: 'SOIL-010', sourceLocationId: 'loc-receiving', destinationLocationId: 'loc-a01', quantity: '1.5',
  }, 'test-transfer-fefo-split');
  assert.equal(first.receipt.statusCode, 201);
  assert.equal(second.receipt.statusCode, 201);
  assert.equal(transfer.statusCode, 201);
  assert.equal(transfer.json().movementIds.length, 2);
  assert.deepEqual(transfer.json().lots.map((item) => item.lotCode), ['SOIL-EARLY', 'SOIL-LATE']);
  assert.deepEqual(transfer.json().lots.map((item) => item.quantity), ['1', '0.5']);
  const remainingPutaway = await post(app, '/api/v1/transfers', {
    sku: 'SOIL-010', sourceLocationId: 'loc-receiving', destinationLocationId: 'loc-a01', quantity: '0.5',
  }, 'test-transfer-fefo-remainder');
  assert.equal(remainingPutaway.statusCode, 201);
  assert.deepEqual(remainingPutaway.json().lots.map((item) => item.lotCode), ['SOIL-LATE']);

  const countReceipt = await receiveAndAccept(app, {
    sku: 'SOIL-010', quantity: '5', lotCode: 'SOIL-COUNT-ONLY',
    destinationLocationId: 'loc-a01', key: 'test-count-lot-receipt',
  });
  assert.equal(countReceipt.receipt.statusCode, 201);
  const before = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'SOIL-010', 'A-01-01');
  const count = await post(app, '/api/v1/counts', {
    sku: 'SOIL-010', locationId: 'loc-a01', lotId: countReceipt.receipt.json().lotId, countedQuantity: '3', reason: 'Batch cycle count',
  }, 'test-count-one-lot');
  assert.equal(count.statusCode, 201);
  assert.equal(count.json().status, 'pending_review');
  const pending = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'SOIL-010', 'A-01-01');
  assert.equal(pending.onHand, before.onHand);
  const approved = await post(app, `/api/v1/cycle-count-adjustments/${count.json().countId}/decision`, {
    decision: 'approved',
  }, 'test-count-one-lot-approval');
  assert.equal(approved.statusCode, 200, JSON.stringify(approved.json()));
  const after = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'SOIL-010', 'A-01-01');
  assert.equal(after.onHand, String(Number(before.onHand) - 2));
  assert.equal(after.lots.find((lot) => lot.lotCode === 'SOIL-COUNT-ONLY').onHand, '3');
  assert.equal(after.lots.find((lot) => lot.lotCode === 'SOIL-EARLY').onHand, '1');
  assert.equal(after.lots.find((lot) => lot.lotCode === 'SOIL-LATE').onHand, '1');
});

test('FIFO and LIFO policies also determine lot order during quantity-based putaway transfers', async (t) => {
  const app = await createApp(t);
  for (const policy of ['fifo', 'lifo']) {
    const sku = `PUTAWAY-${policy.toUpperCase()}`;
    const product = await post(app, '/api/v1/products', {
      sku, name: `${policy.toUpperCase()} putaway test`, category: 'Test goods', uom: 'each', reorderPoint: '0', rotationPolicy: policy,
    });
    assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
    const firstLot = `${sku}-A`;
    const secondLot = `${sku}-B`;
    await receiveAndAccept(app, { sku, quantity: '1', lotCode: firstLot, expiryDate: futureDate(120), key: `${sku}-receive-a` });
    await receiveAndAccept(app, { sku, quantity: '1', lotCode: secondLot, expiryDate: futureDate(20), key: `${sku}-receive-b` });
    const db = new DatabaseSync(app.dbPath);
    try {
      db.prepare('UPDATE lots SET created_at = ? WHERE tenant_id = ? AND product_id = ? AND lot_code = ?')
        .run('2026-01-01T00:00:00.000Z', 'demo-leafypaw', product.json().id, firstLot);
      db.prepare('UPDATE lots SET created_at = ? WHERE tenant_id = ? AND product_id = ? AND lot_code = ?')
        .run('2026-02-01T00:00:00.000Z', 'demo-leafypaw', product.json().id, secondLot);
    } finally { db.close(); }
    const transfer = await post(app, '/api/v1/transfers', {
      sku, sourceLocationId: 'loc-receiving', destinationLocationId: 'loc-a01', quantity: '1.5',
    }, `${sku}-putaway`);
    assert.equal(transfer.statusCode, 201, JSON.stringify(transfer.json()));
    assert.deepEqual(transfer.json().lots.map((item) => item.lotCode), policy === 'fifo' ? [firstLot, secondLot] : [secondLot, firstLot]);
  }
});

test('reserved units cannot be moved; valid receiving putaway moves stock atomically', async (t) => {
  const app = await createApp(t);
  const blocked = await post(app, '/api/v1/transfers', {
    sku: 'MOSS-001', sourceLocationId: 'loc-a02', destinationLocationId: 'loc-a01', quantity: '9',
  }, 'test-transfer-blocked');
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');

  const receipt = await receiveAndAccept(app, {
    sku: 'SOIL-010', quantity: '4', lotCode: 'SOIL-LOT-001', key: 'test-putaway-rec',
  });
  assert.equal(receipt.receipt.statusCode, 201);
  const putaway = await post(app, '/api/v1/transfers', {
    sku: 'SOIL-010', sourceLocationId: 'loc-receiving', destinationLocationId: 'loc-a01', quantity: '4',
  }, 'test-putaway-move');
  assert.equal(putaway.statusCode, 201);
  const movementRows = (await app.inject('/api/v1/movements')).json();
  assert.equal(movementRows.find((movement) => movement.id === putaway.json().movementId).actorName, 'Demo Admin');
  const rows = (await app.inject('/api/v1/inventory')).json();
  assert.equal(inventoryRow(rows, 'SOIL-010', 'RCV-01').onHand, '0');
  assert.equal(inventoryRow(rows, 'SOIL-010', 'A-01-01').onHand, '33');
});

test('order creation reserves available stock and shipping consumes that reservation once', async (t) => {
  const app = await createApp(t);
  const create = await post(app, '/api/v1/orders', {
    customerName: 'Test Garden Shop', lines: [{ sku: 'MOSS-001', quantity: '2' }],
  }, 'test-order-create');
  assert.equal(create.statusCode, 201);
  assert.equal(create.json().status, 'reserved');

  const before = (await app.inject('/api/v1/inventory')).json();
  assert.equal(inventoryRow(before, 'MOSS-001', 'A-02-01').reserved, '5');
  const orderId = create.json().orderId;
  const shipBeforePick = await post(app, '/api/v1/orders/' + orderId + '/ship', {}, 'test-order-ship-before-pick');
  assert.equal(shipBeforePick.statusCode, 400);
  const picked = await post(app, '/api/v1/orders/' + orderId + '/pick', {}, 'test-order-pick');
  assert.equal(picked.statusCode, 200);
  assert.equal(picked.json().status, 'picked');
  const pickedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  const packageResult = await createOrderPackage(app, orderId, 'TEST-ORDER-P1', [
    { lineId: pickedOrder.lines[0].id, quantity: '2' },
  ], 'test-order-pack');
  assert.equal(packageResult.statusCode, 201, JSON.stringify(packageResult.json()));
  const shipped = await post(app, '/api/v1/orders/' + orderId + '/ship', { packageIds: [packageResult.json().id] }, 'test-order-ship');
  assert.equal(shipped.statusCode, 200);
  assert.equal(shipped.json().status, 'shipped');
  const after = (await app.inject('/api/v1/inventory')).json();
  assert.equal(inventoryRow(after, 'MOSS-001', 'A-02-01').onHand, '9');
  assert.equal(inventoryRow(after, 'MOSS-001', 'A-02-01').reserved, '3');
  const orders = (await app.inject('/api/v1/orders')).json();
  assert.equal(orders.find((order) => order.id === orderId).status, 'shipped');

  const repeatedShip = await post(app, '/api/v1/orders/' + orderId + '/ship', { packageIds: [packageResult.json().id] }, 'test-order-ship-again');
  assert.equal(repeatedShip.statusCode, 409);
  assert.equal(repeatedShip.json().error.code, 'ORDER_NOT_SHIPPABLE');
});


test('pick quantities constrain partial shipments and preserve the remaining reservation', async (t) => {
  const app = await createApp(t);
  const created = await post(app, '/api/v1/orders', {
    customerName: 'Partial Fulfillment Shop', lines: [{ sku: 'MOSS-001', quantity: '3' }],
  }, 'test-partial-order-create');
  assert.equal(created.statusCode, 201);
  const orderId = created.json().orderId;
  const initial = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  const lineId = initial.lines[0].id;

  const picked = await post(app, '/api/v1/orders/' + orderId + '/pick', {
    lines: [{ lineId, quantity: '2' }],
  }, 'test-partial-order-pick-two');
  assert.equal(picked.statusCode, 200);
  assert.equal(picked.json().status, 'partially_picked');
  const afterPickInventory = (await app.inject('/api/v1/inventory')).json();
  assert.equal(inventoryRow(afterPickInventory, 'MOSS-001', 'A-02-01').onHand, '9');
  assert.equal(inventoryRow(afterPickInventory, 'MOSS-001', 'A-02-01').reserved, '4');
  assert.equal(inventoryRow(afterPickInventory, 'MOSS-001', 'SHP-01').onHand, '2');
  assert.equal(inventoryRow(afterPickInventory, 'MOSS-001', 'SHP-01').reserved, '2');

  const overPick = await post(app, '/api/v1/orders/' + orderId + '/pick', {
    lines: [{ lineId, quantity: '2' }],
  }, 'test-partial-order-over-pick');
  assert.equal(overPick.statusCode, 409);
  assert.equal(overPick.json().error.code, 'PICK_QUANTITY_EXCEEDED');

  const beforeShipment = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(beforeShipment.lines[0].picked, '2');
  assert.equal(beforeShipment.lines[0].shippable, '2');
  assert.equal(beforeShipment.lines[0].reserved, '3');

  const overPack = await createOrderPackage(app, orderId, 'PARTIAL-ORDER-TOO-MUCH', [
    { lineId, quantity: '3' },
  ], 'test-partial-order-over-pack');
  assert.equal(overPack.statusCode, 409);
  assert.equal(overPack.json().error.code, 'PACKED_QUANTITY_EXCEEDED');

  const packageOne = await createOrderPackage(app, orderId, 'PARTIAL-ORDER-P1', [
    { lineId, quantity: '1' },
  ], 'test-partial-order-pack-one');
  assert.equal(packageOne.statusCode, 201, JSON.stringify(packageOne.json()));
  const packageTwo = await createOrderPackage(app, orderId, 'PARTIAL-ORDER-P2', [
    { lineId, quantity: '1' },
  ], 'test-partial-order-pack-two');
  assert.equal(packageTwo.statusCode, 201, JSON.stringify(packageTwo.json()));

  const firstShipment = await post(app, '/api/v1/orders/' + orderId + '/ship', {
    packageIds: [packageOne.json().id],
  }, 'test-partial-order-ship-one');
  assert.equal(firstShipment.statusCode, 200);
  assert.equal(firstShipment.json().status, 'partially_shipped');
  const afterFirst = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(afterFirst.status, 'partially_shipped');
  assert.equal(afterFirst.lines[0].shipped, '1');
  assert.equal(afterFirst.lines[0].reserved, '2');
  assert.equal(afterFirst.lines[0].shippable, '1');
  assert.deepEqual(afterFirst.packages.map((item) => item.status).sort(), ['packed', 'shipped']);

  const secondShipment = await post(app, '/api/v1/orders/' + orderId + '/ship', {
    packageIds: [packageTwo.json().id],
  }, 'test-partial-order-ship-two');
  assert.equal(secondShipment.statusCode, 200);
  assert.equal(secondShipment.json().status, 'partially_shipped');
  const afterSecond = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(afterSecond.lines[0].shipped, '2');
  assert.equal(afterSecond.lines[0].reserved, '1');

  const pickRemaining = await post(app, '/api/v1/orders/' + orderId + '/pick', {
    lines: [{ lineId, quantity: '1' }],
  }, 'test-partial-order-pick-last');
  assert.equal(pickRemaining.statusCode, 200);

  const packageThree = await createOrderPackage(app, orderId, 'PARTIAL-ORDER-P3', [
    { lineId, quantity: '1' },
  ], 'test-partial-order-pack-three');
  assert.equal(packageThree.statusCode, 201, JSON.stringify(packageThree.json()));
  const finalShipment = await post(app, '/api/v1/orders/' + orderId + '/ship', {
    packageIds: [packageThree.json().id],
  }, 'test-partial-order-ship-rest');
  assert.equal(finalShipment.statusCode, 200);
  assert.equal(finalShipment.json().status, 'shipped');
  const finalOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(finalOrder.status, 'shipped');
  assert.equal(finalOrder.lines[0].shipped, '3');
  assert.equal(finalOrder.lines[0].reserved, '0');
  assert.equal(finalOrder.lines[0].shippable, '0');
});

test('order packages are idempotent, can be voided and restore their picked quantity for repacking', async (t) => {
  const app = await createApp(t);
  const created = await post(app, '/api/v1/orders', {
    customerName: 'Package lifecycle shop', lines: [{ sku: 'MOSS-001', quantity: '2' }],
  }, 'package-lifecycle-order');
  assert.equal(created.statusCode, 201);
  const orderId = created.json().orderId;
  const beforePick = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  const lineId = beforePick.lines[0].id;
  const picked = await post(app, `/api/v1/orders/${orderId}/pick`, {}, 'package-lifecycle-pick');
  assert.equal(picked.statusCode, 200, JSON.stringify(picked.json()));

  const first = await createOrderPackage(app, orderId, 'PACKAGE-LIFECYCLE-P1', [{ lineId, quantity: '1' }], 'package-lifecycle-pack-one');
  assert.equal(first.statusCode, 201, JSON.stringify(first.json()));
  assert.equal(first.json().status, 'packed');
  const replay = await createOrderPackage(app, orderId, 'PACKAGE-LIFECYCLE-P1', [{ lineId, quantity: '1' }], 'package-lifecycle-pack-one');
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.headers['idempotency-replayed'], 'true');
  assert.deepEqual(replay.json(), first.json());

  const reusedCode = await createOrderPackage(app, orderId, 'PACKAGE-LIFECYCLE-P1', [{ lineId, quantity: '1' }], 'package-lifecycle-reused-code');
  assert.equal(reusedCode.statusCode, 409);
  assert.equal(reusedCode.json().error.code, 'PACKAGE_CODE_TAKEN');
  const tooMuch = await createOrderPackage(app, orderId, 'PACKAGE-LIFECYCLE-TOO-MUCH', [{ lineId, quantity: '2' }], 'package-lifecycle-too-much');
  assert.equal(tooMuch.statusCode, 409);
  assert.equal(tooMuch.json().error.code, 'PACKED_QUANTITY_EXCEEDED');

  const voided = await post(app, `/api/v1/orders/${orderId}/packages/${first.json().id}/void`, { reason: 'Carton damaged' }, 'package-lifecycle-void');
  assert.equal(voided.statusCode, 200, JSON.stringify(voided.json()));
  assert.equal(voided.json().status, 'void');
  const afterVoid = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(afterVoid.lines[0].packable, '2');
  assert.equal(afterVoid.packages[0].status, 'void');

  const replacement = await createOrderPackage(app, orderId, 'PACKAGE-LIFECYCLE-P2', [{ lineId, quantity: '2' }], 'package-lifecycle-pack-replacement');
  assert.equal(replacement.statusCode, 201, JSON.stringify(replacement.json()));
  const emptySelection = await post(app, `/api/v1/orders/${orderId}/ship`, { packageIds: [] }, 'package-lifecycle-empty-selection');
  assert.equal(emptySelection.statusCode, 400);
  const shipped = await post(app, `/api/v1/orders/${orderId}/ship`, { packageIds: [replacement.json().id] }, 'package-lifecycle-ship');
  assert.equal(shipped.statusCode, 200, JSON.stringify(shipped.json()));
  assert.equal(shipped.json().status, 'shipped');
});

test('short order reservation rolls back all rows and stock changes', async (t) => {
  const app = await createApp(t);
  const beforeOrders = (await app.inject('/api/v1/orders')).json().length;
  const beforeRows = (await app.inject('/api/v1/inventory')).json();
  const failed = await post(app, '/api/v1/orders', {
    customerName: 'Too Large Shop', lines: [{ sku: 'MOSS-001', quantity: '999' }],
  }, 'test-order-shortage');
  assert.equal(failed.statusCode, 409);
  assert.equal(failed.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');
  assert.equal((await app.inject('/api/v1/orders')).json().length, beforeOrders);
  const afterRows = (await app.inject('/api/v1/inventory')).json();
  assert.equal(inventoryRow(afterRows, 'MOSS-001', 'A-02-01').reserved, inventoryRow(beforeRows, 'MOSS-001', 'A-02-01').reserved);
});

test('competing order requests serialize stock reservations without overselling', async (t) => {
  const app = await createApp(t);
  const beforeInventory = (await app.inject('/api/v1/inventory')).json().filter((row) => row.sku === 'MOSS-001');
  const availableMilli = beforeInventory.reduce((sum, row) => sum + Math.round(Number(row.available) * 1000), 0);
  assert.ok(availableMilli > 2_000, 'fixture should have enough available stock for either request');
  const requestedMilli = Math.floor(availableMilli / 2) + 1;
  const quantity = (requestedMilli / 1000).toFixed(3).replace(/\.?0+$/, '');
  const beforeOrders = (await app.inject('/api/v1/orders')).json().length;

  const results = await Promise.all([
    post(app, '/api/v1/orders', { customerName: 'Concurrent Shop A', lines: [{ sku: 'MOSS-001', quantity }] }, 'concurrent-order-a'),
    post(app, '/api/v1/orders', { customerName: 'Concurrent Shop B', lines: [{ sku: 'MOSS-001', quantity }] }, 'concurrent-order-b'),
  ]);

  assert.deepEqual(results.map((result) => result.statusCode).sort(), [201, 409]);
  const rejected = results.find((result) => result.statusCode === 409);
  assert.equal(rejected.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');
  const accepted = results.find((result) => result.statusCode === 201);
  assert.equal(accepted.json().status, 'reserved');
  assert.equal((await app.inject('/api/v1/orders')).json().length, beforeOrders + 1);

  const afterInventory = (await app.inject('/api/v1/inventory')).json().filter((row) => row.sku === 'MOSS-001');
  const afterOnHandMilli = afterInventory.reduce((sum, row) => sum + Math.round(Number(row.onHand) * 1000), 0);
  const afterReservedMilli = afterInventory.reduce((sum, row) => sum + Math.round(Number(row.reserved) * 1000), 0);
  const beforeOnHandMilli = beforeInventory.reduce((sum, row) => sum + Math.round(Number(row.onHand) * 1000), 0);
  const beforeReservedMilli = beforeInventory.reduce((sum, row) => sum + Math.round(Number(row.reserved) * 1000), 0);
  assert.equal(afterOnHandMilli, beforeOnHandMilli);
  assert.equal(afterReservedMilli, beforeReservedMilli + requestedMilli);
  assert.ok(afterReservedMilli <= afterOnHandMilli, 'active reservations must remain within on-hand stock');
});

test('a count decision can return its record outside the latest 200 adjustments', async (t) => {
  const app = await createApp(t);
  const row = inventoryRow((await app.inject('/api/v1/inventory')).json(), 'MOSS-001', 'A-01-01');
  const lot = row.lots[0];
  const submitted = await post(app, '/api/v1/counts', {
    sku: row.sku, locationId: row.locationId, lotId: lot.id,
    countedQuantity: String(Number(lot.onHand) + 1), reason: 'Older cycle count',
  }, 'older-cycle-count');
  assert.equal(submitted.statusCode, 201, submitted.body);
  const id = submitted.json().countId;
  const db = new DatabaseSync(app.dbPath);
  try {
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<200)
      INSERT INTO cycle_count_adjustments (id,tenant_id,product_id,lot_id,location_id,expected_on_hand_milli,
        expected_balance_version,counted_milli,variance_milli,reason,location_scan_code,status,created_by,created_at)
      SELECT 'later-'||n.i,tenant_id,product_id,lot_id,location_id,expected_on_hand_milli,
        expected_balance_version,counted_milli,variance_milli,reason,location_scan_code,status,created_by,'2099-01-01T00:00:00.000Z'
      FROM cycle_count_adjustments CROSS JOIN n WHERE id=?`).run(id);
  } finally { db.close(); }
  const page = (await app.inject('/api/v1/cycle-count-adjustments')).json();
  assert.equal(page.length, 200);
  assert.equal(page.some(item => item.id === id), false);
  const result = await post(app, '/api/v1/cycle-count-adjustments/' + id + '/decision',
    { decision: 'rejected', reason: 'Superseded by recount' }, 'older-count-decision');
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().id, id);
  assert.equal(result.json().status, 'rejected');
});

test('cycle count variances need approval, are version guarded, and rejection preserves stock', async (t) => {
  const app = await createApp(t);
  const inventory = (await app.inject('/api/v1/inventory')).json();
  const row = inventoryRow(inventory, 'MOSS-001', 'A-01-01');
  const lot = row.lots[0];
  assert.ok(lot);
  const movementCount = async () => {
    const db = new DatabaseSync(app.dbPath);
    try { return Number(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE kind = 'count_adjustment'").get().count); }
    finally { db.close(); }
  };
  const beforeMovements = await movementCount();
  const noChange = await post(app, '/api/v1/counts', {
    sku: row.sku, locationId: row.locationId, lotId: lot.id,
    countedQuantity: lot.onHand, reason: 'Unchanged cycle count',
  }, 'cycle-count-no-change');
  assert.equal(noChange.statusCode, 201, JSON.stringify(noChange.json()));
  assert.equal(noChange.json().status, 'no_change');
  assert.equal((await movementCount()), beforeMovements);
  const first = await post(app, '/api/v1/counts', {
    sku: row.sku, locationId: row.locationId, lotId: lot.id,
    countedQuantity: String(Number(lot.onHand) + 1), reason: 'First cycle count',
  }, 'cycle-count-approval-first');
  const second = await post(app, '/api/v1/counts', {
    sku: row.sku, locationId: row.locationId, lotId: lot.id,
    countedQuantity: String(Number(lot.onHand) + 2), reason: 'Second cycle count',
  }, 'cycle-count-approval-second');
  assert.equal(first.statusCode, 201, JSON.stringify(first.json()));
  assert.equal(second.statusCode, 201, JSON.stringify(second.json()));
  assert.equal(first.json().status, 'pending_review');
  assert.equal(second.json().status, 'pending_review');
  assert.equal((await movementCount()), beforeMovements);

  const createdOperator = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'count-operator', displayName: 'Count Operator', password: 'Local-count-pass-42', role: 'operator',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
  } });
  assert.equal(createdOperator.statusCode, 201, JSON.stringify(createdOperator.json()));
  const operatorLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'count-operator', password: 'Local-count-pass-42',
  } });
  assert.equal(operatorLogin.statusCode, 200);
  const operatorCookie = (Array.isArray(operatorLogin.headers['set-cookie'])
    ? operatorLogin.headers['set-cookie'] : [operatorLogin.headers['set-cookie']])
    .filter(Boolean).map((value) => String(value).split(';')[0]).join('; ');
  const operatorDecision = await app.rawInject({
    method: 'POST', url: `/api/v1/cycle-count-adjustments/${first.json().countId}/decision`,
    headers: { cookie: operatorCookie, 'x-csrf-token': operatorLogin.json().csrfToken, 'idempotency-key': 'operator-count-decision' },
    payload: { decision: 'approved' },
  });
  assert.equal(operatorDecision.statusCode, 403);

  const missingReason = await post(app, `/api/v1/cycle-count-adjustments/${second.json().countId}/decision`, {
    decision: 'rejected',
  }, 'cycle-count-reject-missing-reason');
  assert.equal(missingReason.statusCode, 400);
  assert.equal(missingReason.json().error.code, 'CYCLE_COUNT_REJECTION_REASON_REQUIRED');

  const approved = await post(app, `/api/v1/cycle-count-adjustments/${first.json().countId}/decision`, {
    decision: 'approved',
  }, 'cycle-count-approve-first');
  assert.equal(approved.statusCode, 200, JSON.stringify(approved.json()));
  assert.equal(approved.json().status, 'approved');
  assert.equal((await movementCount()), beforeMovements + 1);
  const staleApproval = await post(app, `/api/v1/cycle-count-adjustments/${second.json().countId}/decision`, {
    decision: 'approved',
  }, 'cycle-count-approve-stale');
  assert.equal(staleApproval.statusCode, 409);
  assert.equal(staleApproval.json().error.code, 'CYCLE_COUNT_STALE');

  const rejected = await post(app, `/api/v1/cycle-count-adjustments/${second.json().countId}/decision`, {
    decision: 'rejected', reason: 'Recount did not match',
  }, 'cycle-count-reject-second');
  assert.equal(rejected.statusCode, 200, JSON.stringify(rejected.json()));
  assert.equal(rejected.json().status, 'rejected');
  assert.equal(rejected.json().decisionReason, 'Recount did not match');
  assert.equal((await movementCount()), beforeMovements + 1);
});

test('cycle count cannot reduce on-hand below active reservations and schema rejects bad input', async (t) => {
  const app = await createApp(t);
  const blocked = await post(app, '/api/v1/counts', {
    sku: 'MOSS-001', locationId: 'loc-a02', lotId: 'legacy-demo-leafypaw-product-moss', countedQuantity: '2', reason: 'Shelf count',
  }, 'test-count-below');
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().error.code, 'COUNT_BELOW_RESERVED');

  const invalid = await post(app, '/api/v1/receipts', { sku: 'MOSS-001', locationId: 'loc-receiving', quantity: '1.2345', lotCode: 'BAD-QTY-LOT' }, 'test-invalid-qty');
  assert.equal(invalid.statusCode, 400);
});

test('a cycle count cannot recover a serial scrapped during quality review', async (t) => {
  const app = await createApp(t);
  const sku = 'SCRAP-COUNT';
  const product = await post(app, '/api/v1/products', {
    sku, name: 'Disposal check', category: 'Tests', uom: 'each', trackingMode: 'serial', reorderPoint: '0',
  }, 'scrap-count-create');
  assert.equal(product.statusCode, 201);
  const receipt = await post(app, '/api/v1/receipts', {
    sku, locationId: 'loc-receiving', quantity: '1', lotCode: 'DISPOSE', serialNumbers: ['REJECT-1'],
  }, 'scrap-count-receive');
  assert.equal(receipt.statusCode, 201, receipt.body);
  const url = '/api/v1/quality-inspections/' + receipt.json().qualityInspectionId;
  const reject = await post(app, url + '/inspect', {
    acceptedQuantity: '0', heldQuantity: '0', rejectedQuantity: '1', rejectedSerialNumbers: ['REJECT-1'],
    quarantineLocationId: 'loc-quarantine', reason: 'Rejected at inspection',
  }, 'scrap-count-reject');
  assert.equal(reject.statusCode, 201, reject.body);
  const disposal = await post(app, url + '/dispose-rejected', {
    quantity: '1', serialNumbers: ['REJECT-1'], sourceLocationScanCode: 'QA-01', reason: 'Damaged beyond repair',
  }, 'scrap-count-dispose');
  assert.equal(disposal.statusCode, 201, disposal.body);
  const count = await post(app, '/api/v1/counts', {
    sku, locationId: 'loc-quarantine', lotId: receipt.json().lotId, countedQuantity: '1',
    serialNumbers: ['REJECT-1'], reason: 'Duplicate label',
  }, 'scrap-count-recover');
  assert.equal(count.statusCode, 409, count.body);
  assert.equal(count.json().error.code, 'SERIAL_LOCATION_CONFLICT');
});

test('serial cycle counts approve new and recovered identities with traceable gain and loss movements', async (t) => {
  const app = await createApp(t);
  const product = await post(app, '/api/v1/products', {
    sku: 'SERIAL-COUNT-01', name: 'Serial count item', category: 'Test goods', uom: 'each', reorderPoint: '0', trackingMode: 'serial',
  }, 'serial-count-product');
  assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
  await receiveSerialAndPutaway(app, {
    sku: 'SERIAL-COUNT-01', serialNumbers: ['COUNT-SN-A'], lotCode: 'SERIAL-COUNT-LOT', key: 'serial-count-stock',
  });
  const lotAtLocation = async () => inventoryRow((await app.inject('/api/v1/inventory')).json(), 'SERIAL-COUNT-01', 'A-01-01')
    .lots.find((lot) => lot.lotCode === 'SERIAL-COUNT-LOT');

  const firstLot = await lotAtLocation();
  assert.ok(firstLot);
  const firstCount = await post(app, '/api/v1/counts', {
    sku: 'SERIAL-COUNT-01', locationId: 'loc-a01', lotId: firstLot.id,
    countedQuantity: '2', serialNumbers: ['COUNT-SN-A', 'COUNT-SN-B'], reason: 'Found one extra unit',
    expectedBalanceVersion: firstLot.version,
  }, 'serial-count-first');
  assert.equal(firstCount.statusCode, 201, JSON.stringify(firstCount.json()));
  assert.equal(firstCount.json().status, 'pending_review');
  assert.deepEqual(firstCount.json().gainedSerialNumbers, ['COUNT-SN-B']);
  assert.deepEqual(firstCount.json().missingSerialNumbers, []);

  const firstApproval = await post(app, `/api/v1/cycle-count-adjustments/${firstCount.json().countId}/decision`, {
    decision: 'approved',
  }, 'serial-count-first-approval');
  assert.equal(firstApproval.statusCode, 200, JSON.stringify(firstApproval.json()));
  assert.equal(firstApproval.json().movementIds.length, 1);
  assert.deepEqual(firstApproval.json().gainedSerialNumbers, ['COUNT-SN-B']);
  assert.equal((await lotAtLocation()).onHand, '2');

  const secondLot = await lotAtLocation();
  const identityOnlyCount = await post(app, '/api/v1/counts', {
    sku: 'SERIAL-COUNT-01', locationId: 'loc-a01', lotId: secondLot.id,
    countedQuantity: '2', serialNumbers: ['COUNT-SN-A', 'COUNT-SN-C'], reason: 'Reconciled serial labels',
    expectedBalanceVersion: secondLot.version,
  }, 'serial-count-identity-only');
  assert.equal(identityOnlyCount.statusCode, 201, JSON.stringify(identityOnlyCount.json()));
  assert.equal(identityOnlyCount.json().variance, '0');
  assert.equal(identityOnlyCount.json().status, 'pending_review');
  assert.deepEqual(identityOnlyCount.json().missingSerialNumbers, ['COUNT-SN-B']);
  assert.deepEqual(identityOnlyCount.json().gainedSerialNumbers, ['COUNT-SN-C']);

  const identityApproval = await post(app, `/api/v1/cycle-count-adjustments/${identityOnlyCount.json().countId}/decision`, {
    decision: 'approved',
  }, 'serial-count-identity-approval');
  assert.equal(identityApproval.statusCode, 200, JSON.stringify(identityApproval.json()));
  assert.equal(identityApproval.json().movementIds.length, 2);
  assert.equal((await lotAtLocation()).onHand, '2');

  const order = await post(app, '/api/v1/orders', {
    customerName: 'Serial count customer', warehouseId: 'warehouse-main',
    lines: [{ sku: 'SERIAL-COUNT-01', quantity: '2' }],
  }, 'serial-count-reserve-approved-gains');
  assert.equal(order.statusCode, 201, JSON.stringify(order.json()));
  assert.equal(order.json().status, 'reserved');
});

test('serial transfers preserve the exact identity and reject a stale source location', async (t) => {
  const app = await createApp(t);
  const product = await post(app, '/api/v1/products', {
    sku: 'SERIAL-TRANSFER-01', name: 'Serial transfer item', category: 'Test goods', uom: 'each', reorderPoint: '0', trackingMode: 'serial',
  }, 'serial-transfer-product');
  assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
  await receiveSerialAndPutaway(app, {
    sku: 'SERIAL-TRANSFER-01', serialNumbers: ['TRANSFER-SN-A'], lotCode: 'SERIAL-TRANSFER-LOT', key: 'serial-transfer-stock',
  });

  const transferBody = {
    sku: 'SERIAL-TRANSFER-01', sourceLocationId: 'loc-a01', destinationLocationId: 'loc-a02',
    quantity: '1', serialNumbers: ['TRANSFER-SN-A'], reason: 'Move identified unit to the next bin',
  };
  const transfer = await post(app, '/api/v1/transfers', transferBody, 'serial-transfer-move');
  assert.equal(transfer.statusCode, 201, JSON.stringify(transfer.json()));
  assert.deepEqual(transfer.json().serialNumbers, ['TRANSFER-SN-A']);
  assert.equal(transfer.json().quantity, '1');
  assert.equal(transfer.json().source, 'A-01-01');
  assert.equal(transfer.json().destination, 'A-02-01');

  const db = new DatabaseSync(app.dbPath);
  try {
    const linkedSerials = db.prepare(`SELECT serial.serial_number FROM movement_serial_units link
      JOIN serial_units serial ON serial.tenant_id = link.tenant_id AND serial.id = link.serial_unit_id
      WHERE link.tenant_id = ? AND link.movement_id = ? ORDER BY serial.serial_key`)
      .all('demo-leafypaw', transfer.json().movementId).map((row) => row.serial_number);
    assert.deepEqual(linkedSerials, ['TRANSFER-SN-A']);
  } finally { db.close(); }

  const sourceRows = (await app.inject('/api/v1/inventory')).json();
  assert.equal(inventoryRow(sourceRows, 'SERIAL-TRANSFER-01', 'A-01-01').onHand, '0');
  assert.equal(inventoryRow(sourceRows, 'SERIAL-TRANSFER-01', 'A-02-01').onHand, '1');
  const staleSource = await post(app, '/api/v1/transfers', {
    ...transferBody, reason: 'Attempt to move from stale source scan',
  }, 'serial-transfer-stale-source');
  assert.equal(staleSource.statusCode, 409);
  assert.equal(staleSource.json().error.code, 'SERIAL_LOCATION_CONFLICT');
});

test('offline serial pick cache and replay preserve the assigned identity through the API', async (t) => {
  const app = await createApp(t);
  const product = await post(app, '/api/v1/products', {
    sku: 'SERIAL-OFFLINE-PICK-01', name: 'Offline serial pick item', category: 'Test goods', uom: 'each', reorderPoint: '0', trackingMode: 'serial',
  }, 'serial-offline-pick-product');
  assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
  await receiveSerialAndPutaway(app, {
    sku: 'SERIAL-OFFLINE-PICK-01', serialNumbers: ['OFFLINE-PICK-SN-A'], lotCode: 'SERIAL-OFFLINE-PICK-LOT', key: 'serial-offline-pick-stock',
  });
  const createdOrder = await post(app, '/api/v1/orders', {
    customerName: 'Offline serial picker', lines: [{ sku: 'SERIAL-OFFLINE-PICK-01', quantity: '1' }],
  }, 'serial-offline-pick-order');
  assert.equal(createdOrder.statusCode, 201, JSON.stringify(createdOrder.json()));
  const orderId = createdOrder.json().orderId;
  const currentUser = (await app.inject('/api/v1/auth/me')).json().user;
  const unassignedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  const assignment = await app.inject({
    method: 'PATCH', url: `/api/v1/orders/${orderId}/pick-task`,
    payload: { assignedUserId: currentUser.id, expectedVersion: unassignedOrder.pickTask.version },
  });
  assert.equal(assignment.statusCode, 200, JSON.stringify(assignment.json()));

  const assignedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  const cached = toOfflinePickOrders([assignedOrder], currentUser.id,(await app.inject('/api/v1/warehouses')).json());
  assert.equal(cached.length, 1);
  assert.deepEqual(cached[0].lines[0].pickSources[0].serialNumbers, ['OFFLINE-PICK-SN-A']);
  const sourceId = cached[0].lines[0].pickSources[0].locationId;
  const destinationId = cached[0].pickDestinationId;
  const body = {
    orderId,
    lines: [{ lineId: cached[0].lines[0].id, quantity: '1', serialNumbers: ['OFFLINE-PICK-SN-A'] }],
    locationScans: [
      { locationId: sourceId, locationScanCode: locationCodeForTest(app, sourceId) },
      { locationId: destinationId, locationScanCode: locationCodeForTest(app, destinationId) },
    ],
  };
  const entry = createOfflinePickEntry({
    tenantId: DEMO_TENANT_ID, userId: currentUser.id, orderNumber: cached[0].orderNumber,
    warehouseCode: cached[0].warehouseCode, body, idempotencyKey: 'offline-serial-pick-replay',
  });
  const saved = [];
  const submittedBodies = [];
  const result = await syncOfflinePicks([entry], async (queued) => {
    const requestBody = { lines: queued.body.lines, locationScans: queued.body.locationScans };
    submittedBodies.push(requestBody);
    const response = await post(app, `/api/v1/orders/${queued.body.orderId}/pick`, requestBody, queued.idempotencyKey);
    if (response.statusCode >= 400) {
      throw Object.assign(new Error(response.json().error.message), { status: response.statusCode });
    }
    return response.json();
  }, async (queued) => saved.push(queued));

  assert.deepEqual(result, { submitted: 1, needsReview: 0, unauthorized: false, retryLater: false });
  assert.deepEqual(submittedBodies[0].lines, body.lines);
  assert.deepEqual(saved[0].body.lines[0].serialNumbers, ['OFFLINE-PICK-SN-A']);
  assert.equal(saved[0].status, 'submitted');
  const finalOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(finalOrder.pickTask.status, 'completed');

  const db = new DatabaseSync(app.dbPath);
  try {
    const linkedSerials = db.prepare(`SELECT serial.serial_number FROM inventory_movements movement
      JOIN movement_serial_units link ON link.tenant_id = movement.tenant_id AND link.movement_id = movement.id
      JOIN serial_units serial ON serial.tenant_id = link.tenant_id AND serial.id = link.serial_unit_id
      WHERE movement.tenant_id = ? AND movement.reference = ? ORDER BY serial.serial_key`)
      .all(DEMO_TENANT_ID, createdOrder.json().orderNumber).map((row) => row.serial_number);
    assert.deepEqual(linkedSerials, ['OFFLINE-PICK-SN-A']);
  } finally { db.close(); }
});

test('serial customer returns accept only an unreturned serial from the matching shipped order line', async (t) => {
  const app = await createApp(t);
  const product = await post(app, '/api/v1/products', {
    sku: 'SERIAL-RETURN-01', name: 'Serial return item', category: 'Test goods', uom: 'each', reorderPoint: '0', trackingMode: 'serial',
  }, 'serial-return-product');
  assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
  await receiveSerialAndPutaway(app, {
    sku: 'SERIAL-RETURN-01', serialNumbers: ['RETURN-SN-A'], lotCode: 'SERIAL-RETURN-LOT', key: 'serial-return-stock',
  });
  const createdOrder = await post(app, '/api/v1/orders', {
    customerName: 'Serial return customer', warehouseId: 'warehouse-main',
    lines: [{ sku: 'SERIAL-RETURN-01', quantity: '1' }],
  }, 'serial-return-order');
  assert.equal(createdOrder.statusCode, 201, JSON.stringify(createdOrder.json()));
  const orderId = createdOrder.json().orderId;
  const beforePick = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  const line = beforePick.lines[0];
  assert.deepEqual(line.returnLots, []);
  const pick = await post(app, `/api/v1/orders/${orderId}/pick`, {
    lines: [{ lineId: line.id, quantity: '1', serialNumbers: ['RETURN-SN-A'] }],
  }, 'serial-return-pick');
  assert.equal(pick.statusCode, 200, JSON.stringify(pick.json()));
  const invalidPackageSerial = await createOrderPackage(app, orderId, 'SERIAL-RETURN-BAD', [
    { lineId: line.id, quantity: '1', serialNumbers: ['RETURN-SN-WRONG'] },
  ], 'serial-return-pack-wrong-serial');
  assert.equal(invalidPackageSerial.statusCode, 409);
  assert.equal(invalidPackageSerial.json().error.code, 'PACKAGE_SERIAL_NOT_AVAILABLE');
  const packageResult = await createOrderPackage(app, orderId, 'SERIAL-RETURN-P1', [
    { lineId: line.id, quantity: '1', serialNumbers: ['RETURN-SN-A'] },
  ], 'serial-return-pack');
  assert.equal(packageResult.statusCode, 201, JSON.stringify(packageResult.json()));
  const packedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.deepEqual(packedOrder.packages[0].lines[0].serialNumbers, ['RETURN-SN-A']);
  const shipment = await post(app, `/api/v1/orders/${orderId}/ship`, { packageIds: [packageResult.json().id] }, 'serial-return-ship');
  assert.equal(shipment.statusCode, 200, JSON.stringify(shipment.json()));

  const shippedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  const shippedLine = shippedOrder.lines[0];
  const returnLot = shippedLine.returnLots[0];
  assert.deepEqual(returnLot.serialNumbers, ['RETURN-SN-A']);
  const returnBody = {
    lineId: shippedLine.id, lotId: returnLot.lotId, locationId: 'loc-receiving',
    locationScanCode: locationCodeForTest(app, 'loc-receiving'), quantity: '1', reason: 'Customer sent unit back',
  };
  const wrongSerial = await post(app, `/api/v1/orders/${orderId}/returns`, {
    ...returnBody, serialNumbers: ['RETURN-SN-WRONG'],
  }, 'serial-return-wrong-identity');
  assert.equal(wrongSerial.statusCode, 409);
  assert.equal(wrongSerial.json().error.code, 'SERIAL_NOT_RETURNABLE');

  const returned = await post(app, `/api/v1/orders/${orderId}/returns`, {
    ...returnBody, serialNumbers: ['RETURN-SN-A'],
  }, 'serial-return-correct-identity');
  assert.equal(returned.statusCode, 201, JSON.stringify(returned.json()));
  const inspection = (await app.inject('/api/v1/quality-inspections')).json()
    .find((item) => item.id === returned.json().qualityInspectionId);
  assert.ok(inspection);
  assert.equal(inspection.status, 'pending');
  assert.deepEqual(inspection.serialUnits, [{ serialNumber: 'RETURN-SN-A', status: 'pending' }]);
  const afterReturn = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(afterReturn.lines[0].returnLots[0].returnable, '0');
  assert.deepEqual(afterReturn.lines[0].returnLots[0].serialNumbers, []);
  const day = new Date().toISOString().slice(0,10);
  const sales = await app.inject('/api/v1/reports/sales?from='+day+'&to='+day);
  assert.equal(sales.statusCode,200,sales.body);
  assert.deepEqual(sales.json().totals,[{currency:'EUR',missing:1,amounts:null}]);
  assert.equal(sales.json().lineCount,1);
  const draft = await app.inject('/api/v1/reports/sales/journal?from='+day+'&to='+day);
  assert.equal(draft.statusCode,409,draft.body);
  assert.equal(draft.json().error.code,'JOURNAL_INCOMPLETE');
  const askValues = (message, history=[]) => app.inject({method:'POST',url:'/api/v1/brain/assist',
    payload:{message,locale:'de',history}});
  const question = await askValues('Versandwerte Lager WH-MAIN');
  assert.equal(question.statusCode,200,question.body);
  assert.match(question.json().answer,/1\) Heute/);
  const local = await askValues('1',[{role:'user',content:'Versandwerte Lager WH-MAIN'},{role:'assistant',content:question.json().answer}]);
  assert.equal(local.statusCode,200,local.body);
  assert.deepEqual(local.json().usedTools,['reports.sales']);
  assert.match(local.json().answer,/WH-MAIN.*UTC[\s\S]*Keine Summe.*1/);
  assert.ok(!local.json().answer.includes(shippedOrder.orderNumber));
  const csv = await app.inject('/api/v1/reports/sales/export?from='+day+'&to='+day);
  assert.equal(csv.headers['cache-control'],'no-store');
  assert.ok(csv.body.includes('"0","1","1","0","EUR"') && csv.body.includes('"unpriced"'),csv.body);
  const serialNumbers = ['RETURN-SN-A'];
  const inspected = await post(app, '/api/v1/quality-inspections/'+inspection.id+'/inspect', {
    acceptedQuantity:'1',heldQuantity:'0',rejectedQuantity:'0',acceptedSerialNumbers:serialNumbers,
    reason:'Returned unit passed inspection',
  }, 'serial-return-reinspect');
  assert.equal(inspected.statusCode,201,inspected.body);
  const task = (await app.inject('/api/v1/putaway-tasks')).json().find(t=>t.qualityInspectionId===inspection.id);
  const putaway = await post(app,'/api/v1/putaway-tasks/'+task.id+'/complete',{
    destinationLocationId:'loc-a01',quantity:'1',serialNumbers,
  },'serial-return-restock');
  assert.equal(putaway.statusCode,201,putaway.body);
  const resale = await post(app,'/api/v1/orders',{customerName:'Next customer',warehouseId:'warehouse-main',
    lines:[{sku:'SERIAL-RETURN-01',quantity:'1'}]},'serial-return-resale');
  assert.equal(resale.statusCode,201,resale.body);
  const nextId = resale.json().orderId;
  const readOrder = async id => (await app.inject('/api/v1/orders')).json().find(order=>order.id===id);
  const nextLine = (await readOrder(nextId)).lines[0];
  assert.deepEqual(nextLine.pickSources[0].serialNumbers,serialNumbers);
  const lines = [{lineId:nextLine.id,quantity:'1',serialNumbers}];
  const nextPick = await post(app,'/api/v1/orders/'+nextId+'/pick',{lines},'serial-return-next-pick');
  assert.equal(nextPick.statusCode,200,nextPick.body);
  assert.deepEqual((await readOrder(nextId)).lines[0].packableSerialNumbers,serialNumbers);
  assert.deepEqual((await readOrder(orderId)).lines[0].packableSerialNumbers,[]);
  const nextPack = await createOrderPackage(app,nextId,'RESALE-BOX',lines,'serial-return-next-pack');
  assert.equal(nextPack.statusCode,201,nextPack.body);
  const nextShip = await post(app,'/api/v1/orders/'+nextId+'/ship',{packageIds:[nextPack.json().id]},'serial-return-next-ship');
  assert.equal(nextShip.statusCode,200,nextShip.body);
  assert.deepEqual((await readOrder(orderId)).packages[0].lines[0].serialNumbers,serialNumbers);
  assert.deepEqual((await readOrder(orderId)).lines[0].returnLots[0].serialNumbers,[]);
  assert.deepEqual((await readOrder(nextId)).lines[0].returnLots[0].serialNumbers,serialNumbers);
});

test('database rejects fractional or incomplete serial package allocations and excess assignments', async (t) => {
  const app = await createApp(t);
  const product = await post(app, '/api/v1/products', {
    sku: 'SERIAL-PACK-DB-01', name: 'Serial package invariant item', category: 'Test goods', uom: 'each', reorderPoint: '0', trackingMode: 'serial',
  }, 'serial-pack-db-product');
  assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
  await receiveSerialAndPutaway(app, {
    sku: 'SERIAL-PACK-DB-01', serialNumbers: ['PACK-DB-SN-A', 'PACK-DB-SN-B'], lotCode: 'SERIAL-PACK-DB-LOT', key: 'serial-pack-db-stock',
  });
  const createdOrder = await post(app, '/api/v1/orders', {
    customerName: 'Serial package invariant customer', warehouseId: 'warehouse-main',
    lines: [{ sku: 'SERIAL-PACK-DB-01', quantity: '2' }],
  }, 'serial-pack-db-order');
  assert.equal(createdOrder.statusCode, 201, JSON.stringify(createdOrder.json()));
  const orderId = createdOrder.json().orderId;
  const listedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  const lineId = listedOrder.lines[0].id;
  const picked = await post(app, `/api/v1/orders/${orderId}/pick`, {
    lines: [{ lineId, quantity: '2', serialNumbers: ['PACK-DB-SN-A', 'PACK-DB-SN-B'] }],
  }, 'serial-pack-db-pick');
  assert.equal(picked.statusCode, 200, JSON.stringify(picked.json()));

  const db = new DatabaseSync(app.dbPath);
  try {
    const pick = db.prepare('SELECT id FROM pick_confirmations WHERE tenant_id = ? AND order_line_id = ?')
      .get(DEMO_TENANT_ID, lineId);
    const serialIds = db.prepare(`SELECT serial_unit_id FROM pick_confirmation_serial_units
      WHERE tenant_id = ? AND pick_confirmation_id = ? ORDER BY serial_unit_id`)
      .all(DEMO_TENANT_ID, pick.id).map((row) => row.serial_unit_id);
    assert.equal(serialIds.length, 2);
    const creatorId = db.prepare("SELECT id FROM user_accounts WHERE tenant_id = ? AND role = 'admin' LIMIT 1")
      .get(DEMO_TENANT_ID).id;
    const createdAt = new Date().toISOString();
    const insertPackage = db.prepare(`INSERT INTO order_packages
      (id, tenant_id, order_id, package_code, status, created_by, created_at)
      VALUES (?, ?, ?, ?, 'packed', ?, ?)`);
    insertPackage.run('serial-pack-db-fractional', DEMO_TENANT_ID, orderId, 'SERIAL-PACK-DB-FRACTIONAL', creatorId, createdAt);
    insertPackage.run('serial-pack-db-one', DEMO_TENANT_ID, orderId, 'SERIAL-PACK-DB-ONE', creatorId, createdAt);
    insertPackage.run('serial-pack-db-two', DEMO_TENANT_ID, orderId, 'SERIAL-PACK-DB-TWO', creatorId, createdAt);
    const insertAllocation = db.prepare(`INSERT INTO order_package_allocations
      (id, tenant_id, package_id, order_line_id, pick_confirmation_id, quantity_milli, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    assert.throws(() => insertAllocation.run('serial-pack-db-fractional-allocation', DEMO_TENANT_ID,
      'serial-pack-db-fractional', lineId, pick.id, 500, createdAt), /serial package quantities must be whole units/);
    insertAllocation.run('serial-pack-db-allocation-one', DEMO_TENANT_ID, 'serial-pack-db-one', lineId, pick.id, 1000, createdAt);
    insertAllocation.run('serial-pack-db-allocation-two', DEMO_TENANT_ID, 'serial-pack-db-two', lineId, pick.id, 1000, createdAt);
    const insertSerial = db.prepare(`INSERT INTO order_package_serial_units
      (tenant_id, package_allocation_id, serial_unit_id, status, created_at) VALUES (?, ?, ?, 'assigned', ?)`);
    insertSerial.run(DEMO_TENANT_ID, 'serial-pack-db-allocation-one', serialIds[0], createdAt);
    assert.throws(() => insertSerial.run(DEMO_TENANT_ID, 'serial-pack-db-allocation-two', serialIds[0], createdAt),
      /serial already assigned to a packed package/);
    assert.throws(() => insertSerial.run(DEMO_TENANT_ID, 'serial-pack-db-allocation-one', serialIds[1], createdAt),
      /serial package assignments cannot exceed the allocated quantity/);
    const markShipped = db.prepare(`UPDATE order_packages SET status = 'shipped', shipped_at = ?
      WHERE tenant_id = ? AND id = ?`);
    assert.throws(() => markShipped.run(createdAt, DEMO_TENANT_ID, 'serial-pack-db-two'),
      /one assigned identity per unit before shipping/);
    insertSerial.run(DEMO_TENANT_ID, 'serial-pack-db-allocation-two', serialIds[1], createdAt);
    assert.equal(markShipped.run(createdAt, DEMO_TENANT_ID, 'serial-pack-db-two').changes, 1);
  } finally { db.close(); }
});


test('secure session cookies can be enforced when TLS terminates before the API', async (t) => {
  const app = await createApp(t, { secureCookies: true });
  assert.match(app.session.setCookie, /;\s*Secure(?:;|$)/i);

  const logout = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/logout',
    headers: { cookie: app.session.cookie, 'x-csrf-token': app.session.csrfToken },
  });
  assert.equal(logout.statusCode, 200);
  assert.match(logout.headers['set-cookie'], /;\s*Secure(?:;|$)/i);
  assert.match(logout.headers['set-cookie'], /Max-Age=0/);
});

test('administrator reset, key rotation and restart without the active key do not bypass TOTP',async t=>{
  const randomKey = () => crypto.randomUUID().replaceAll('-','') + crypto.randomUUID().replaceAll('-','');
  const key = randomKey();
  const app = await createApp(t,{totpKeyHex:key});
  const username = 'otp.viewer', password = crypto.randomUUID();
  const created = await app.inject({method:'POST',url:'/api/v1/users',payload:{
    username,password,role:'viewer',displayName:'Viewer',warehouseGrants:[],
  }});
  const first = await app.rawInject({method:'POST',url:'/api/v1/auth/login',payload:{username,password}});
  const headers = {cookie:first.headers['set-cookie'].split(';')[0],'x-csrf-token':first.json().csrfToken};
  const action = body => app.rawInject({method:'POST',url:'/api/v1/auth/authenticator',headers,payload:{currentPassword:password,...body}});
  const {secret,proof}=(await action({action:'begin'})).json();
  const {authenticatorCode}=await import('./helpers/authenticator.mjs');
  assert.equal((await action({action:'enable',proof,otp:authenticatorCode(secret,-1)})).statusCode,200);
  const newPassword=crypto.randomUUID();
  const reset=await app.inject({method:'POST',url:'/api/v1/users/'+created.json().id+'/password-reset',payload:{newPassword}});
  assert.equal(reset.statusCode,200,reset.body);
  await app.close();
  const nextKey = randomKey();
  const {spawnSync} = await import('node:child_process');
  const cli = (...args) => {
    const run = spawnSync(process.execPath,['--import','tsx','apps/api/src/rotate-authenticator-key.ts',...args],{
      env:{...process.env,SQUIRREL_DB_DRIVER:'sqlite',SQUIRREL_DB_PATH:app.dbPath,
        SQUIRREL_TOTP_KEY:key,SQUIRREL_NEXT_TOTP_KEY:nextKey,SQUIRREL_RUNTIME_DATABASE_URL:'',SQUIRREL_MIGRATOR_DATABASE_URL:''},
      encoding:'utf8',
    });
    assert.equal(run.status,0,run.stderr);
    assert.ok(![key,nextKey,secret].some(value=>(run.stdout+run.stderr).includes(value)));
    return JSON.parse(run.stdout);
  };
  const preview=cli();
  assert.equal(preview.count,1);
  assert.deepEqual(cli('--apply',preview.fingerprint),{status:'rotated',count:1});
  for(const totpKeyHex of ['',randomKey(),key,nextKey]) {
    const server=buildServer({dbPath:app.dbPath,logger:false,totpKeyHex});
    try {
      const login=otp=>server.inject({method:'POST',url:'/api/v1/auth/login',payload:{username,password:newPassword,otp}});
      const denied=await login();
      assert.equal(denied.json().error.code,totpKeyHex===nextKey?'TOTP_REQUIRED':'TOTP_UNAVAILABLE');
      assert.equal(denied.headers['set-cookie'],undefined);
      const result=await login(authenticatorCode(secret));
      assert.equal(result.statusCode,totpKeyHex===nextKey?200:503);
    } finally {await server.close();}
  }
});

test('authenticator enrollment rotates sessions and recovery never removes the second factor',async t=>{
  const app = await createApp(t,{totpKeyHex:crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','')});
  const currentPassword='Local-test-pass-42';
  const base='/api/v1/auth/';
  const manage = body=>app.inject({method:'POST',url:base+'authenticator',payload:{currentPassword,...body}});
  const recovery = await app.inject({method:'POST',url:base+'recovery-code',payload:{currentPassword,action:'issue'}});
  assert.equal((await manage({action:'begin',currentPassword:'wrong'})).statusCode,403);
  const challenge = await manage({action:'begin'});
  assert.equal(challenge.statusCode,200,challenge.body);
  const {secret,proof}=challenge.json();
  assert.equal(challenge.headers['cache-control'],'no-store');
  assert.equal((await app.inject(base+'authenticator')).json().enabled,false);
  const {authenticatorCode} = await import('./helpers/authenticator.mjs');
  const otp = authenticatorCode(secret,-1);
  const activated = await manage({action:'enable',proof,otp});
  assert.equal(activated.statusCode,200,activated.body);
  assert.equal((await app.inject(base+'me')).statusCode,401);
  const login = (password,otp)=>app.rawInject({method:'POST',url:base+'login',payload:{username:'admin',password,otp}});
  assert.equal((await login(currentPassword)).json().error.code,'TOTP_REQUIRED');
  assert.equal((await login(currentPassword,otp)).json().error.code,'TOTP_INVALID');
  const next=crypto.randomUUID();
  const reset=await app.rawInject({method:'POST',url:base+'recover',payload:{username:'admin',code:recovery.json().code,newPassword:next}});
  assert.equal(reset.statusCode,200,reset.body);
  assert.equal((await login(next)).json().error.code,'TOTP_REQUIRED');
  const signed=await login(next,authenticatorCode(secret));
  assert.equal(signed.statusCode,200,signed.body);
  const headers={cookie:signed.headers['set-cookie'].split(';')[0],'x-csrf-token':signed.json().csrfToken};
  const state=await app.rawInject({url:base+'authenticator',headers});
  assert.deepEqual(state.json(),{enabled:true,configured:true});
  const db=new DatabaseSync(app.dbPath);
  try {
    const row=db.prepare("SELECT totp_secret FROM user_accounts WHERE username='admin'").get();
    assert.ok(row.totp_secret && !row.totp_secret.includes(secret));
    const audit=JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
    for(const value of [secret,proof,row.totp_secret]) assert.ok(!audit.includes(value));
  } finally {db.close();}
  const disabled=await app.rawInject({method:'POST',url:base+'authenticator',headers,
    payload:{currentPassword:next,action:'disable',otp:authenticatorCode(secret,1)}});
  assert.equal(disabled.statusCode,200,disabled.body);
  assert.equal((await login(next)).statusCode,200);
});

test('saved recovery codes require reauthentication, rotate once, revoke sessions and stay out of audit', async t => {
  const app = await createApp(t);
  const old = 'Local-test-pass-42', next = crypto.randomUUID();
  const issue = (currentPassword, action='issue') => app.inject({method:'POST',url:'/api/v1/auth/recovery-code',payload:{currentPassword,action}});
  const recover = (code, username='admin', newPassword=next) => app.rawInject({
    method:'POST',url:'/api/v1/auth/recover',payload:{username,code,newPassword}});
  assert.equal((await issue('wrong')).statusCode,403);
  const first = await issue(old);
  assert.equal(first.statusCode,200,first.body);
  assert.equal(first.headers['cache-control'],'no-store');
  assert.match(first.json().code,/^[A-F0-9]{8}(-[A-F0-9]{8}){5}$/);
  assert.equal((await issue(old,'disable')).json().code,null);
  assert.equal((await recover(first.json().code)).json().error.code,'RECOVERY_FAILED');
  const stale = (await issue(old)).json().code;
  const code = (await issue(old)).json().code;
  assert.equal((await recover(stale)).json().error.code,'RECOVERY_FAILED');
  assert.equal((await recover(code,'unknown')).json().error.code,'RECOVERY_FAILED');
  const result = await recover(code.toLowerCase().replaceAll('-',''));
  assert.equal(result.statusCode,200,result.body);
  assert.equal(result.headers['cache-control'],'no-store');
  assert.equal(result.headers['set-cookie'],undefined);
  assert.notEqual(code,result.json().code);
  assert.equal((await app.inject('/api/v1/auth/me')).statusCode,401);
  assert.equal((await recover(code,'admin',old)).json().error.code,'RECOVERY_FAILED');
  const login = password=>app.rawInject({method:'POST',url:'/api/v1/auth/login',payload:{username:'admin',password}});
  assert.equal((await login(old)).statusCode,401);
  const access = await login(next);
  assert.equal(access.statusCode,200);
  const db = new DatabaseSync(app.dbPath);
  try {
    const row = db.prepare('SELECT recovery_hash FROM user_accounts WHERE username=?').get('admin');
    assert.match(row.recovery_hash,/^[0-9a-f]{64}$/);
    const audit = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
    for (const secret of [old,next,first.json().code,stale,code,result.json().code,row.recovery_hash]) assert.ok(!audit.includes(secret));
    assert.ok(audit.includes('auth.recovered'));
  } finally { db.close(); }
  const change = await app.rawInject({method:'POST',url:'/api/v1/auth/password',
    headers:{cookie:access.headers['set-cookie'].split(';')[0],'x-csrf-token':access.json().csrfToken},
    payload:{currentPassword:next,newPassword:old}});
  assert.equal(change.statusCode,200);
  assert.equal((await recover(result.json().code)).json().error.code,'RECOVERY_FAILED');
});

test('failed recovery attempts are throttled separately from ordinary login',async t=>{
  const app=await createApp(t);
  for (let i=0;i<6;i++) {
    const result=await app.rawInject({method:'POST',url:'/api/v1/auth/recover',
      payload:{username:'admin',code:'invalid',newPassword:crypto.randomUUID()}});
    assert.equal(result.statusCode,i===5?429:400);
  }
  assert.equal((await app.rawInject({method:'POST',url:'/api/v1/auth/login',
    payload:{username:'admin',password:'Local-test-pass-42'}})).statusCode,200);
});

test('account sessions show coarse client hints and only allow revoking another own session', async t => {
  const app = await createApp(t);
  const url = '/api/v1/auth/sessions';
  const signIn = async username => {
    const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login',
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) private-marker Chrome/138.0' },
      payload: { username, password:'Local-test-pass-42' } });
    assert.equal(login.statusCode, 200, login.body);
    return { cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken };
  };
  const create = await app.inject({ method:'POST',url:'/api/v1/users',payload:{
    username:'second', displayName:'Viewer', role:'viewer', password:'Local-test-pass-42', warehouseGrants:[],
  } });
  assert.equal(create.statusCode,201,create.body);
  const other = await signIn('second');
  const second = await signIn('admin');
  const list = await app.inject(url);
  assert.equal(list.statusCode,200,list.body);
  assert.equal(list.headers['cache-control'],'no-store');
  assert.equal(list.json().length,2);
  assert.equal(list.json().filter(row=>row.current).length,1);
  const remote = list.json().find(row=>!row.current);
  assert.deepEqual(Object.keys(remote).sort(),['clientLabel','createdAt','current','expiresAt','handle']);
  assert.equal(remote.clientLabel,'Chrome · Windows');
  const db = new DatabaseSync(app.dbPath);
  try {
    for (const row of db.prepare('SELECT id, csrf_token,session_token_hash,client_label FROM auth_sessions').all()) {
      for (const value of [row.id,row.csrf_token,row.session_token_hash,'private-marker']) assert.ok(!list.body.includes(value));
      assert.ok(!row.client_label?.includes('private-marker'));
    }
    const viewer = await app.rawInject({url,headers:other});
    assert.equal(viewer.json().length,1);
    const revoke = handle => app.inject({method:'POST',url:url+'/revoke',payload:{handle}});
    assert.equal((await revoke(viewer.json()[0].handle)).statusCode,404);
    assert.equal((await revoke(list.json().find(row=>row.current).handle)).statusCode,409);
    assert.equal((await app.rawInject({method:'POST',url:url+'/revoke',headers:{cookie:app.session.cookie},
      payload:{handle:remote.handle}})).statusCode,403);
    assert.equal((await revoke(remote.handle)).statusCode,200);
    assert.equal((await revoke(remote.handle)).statusCode,404);
    assert.equal((await app.rawInject({url,headers:second})).statusCode,401);
    assert.equal((await app.rawInject({url,headers:other})).statusCode,200);
    assert.equal((await app.inject(url)).json().length,1);
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='auth.session_revoke'").get().n,1);
  } finally { db.close(); }
});

test('local bootstrap creates a protected session and logout revokes it', async (t) => {
  const app = await createApp(t);
  assert.doesNotMatch(app.session.setCookie, /;\s*Secure(?:;|$)/i);
  const anonymous = await app.rawInject('/api/v1/inventory');
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json().error.code, 'UNAUTHENTICATED');

  const status = await app.rawInject('/api/v1/auth/status');
  assert.equal(status.json().bootstrapRequired, false);
  const secondBootstrap = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/bootstrap',
    payload: { username: 'second', displayName: 'Second Admin', password: 'Another-test-pass-48' },
  });
  assert.equal(secondBootstrap.statusCode, 409);
  assert.equal(secondBootstrap.json().error.code, 'BOOTSTRAP_COMPLETE');

  const me = await app.rawInject({ url: '/api/v1/auth/me', headers: { cookie: app.session.cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.username, 'admin');
  assert.equal(me.json().user.role, 'admin');
  assert.equal(me.json().csrfToken, app.session.csrfToken);

  const staleSessionRead = await app.rawInject({
    url: '/api/v1/inventory',
    headers: { cookie: app.session.cookie, 'x-csrf-token': 'fixture-token-stale-tab-session' },
  });
  assert.equal(staleSessionRead.statusCode, 403);
  assert.equal(staleSessionRead.json().error.code, 'CSRF_INVALID');

  const unsafe = await app.rawInject({
    method: 'POST', url: '/api/v1/receipts',
    headers: { cookie: app.session.cookie, 'idempotency-key': 'csrf-check-001' },
    payload: { sku: 'MOSS-001', locationId: 'loc-receiving', quantity: '1', lotCode: 'AUTH-LOT-001' },
  });
  assert.equal(unsafe.statusCode, 403);
  assert.equal(unsafe.json().error.code, 'CSRF_INVALID');

  const logout = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/logout',
    headers: { cookie: app.session.cookie, 'x-csrf-token': app.session.csrfToken },
  });
  assert.equal(logout.statusCode, 200);
  assert.match(logout.headers['set-cookie'], /Max-Age=0/);
  const revoked = await app.rawInject({ url: '/api/v1/inventory', headers: { cookie: app.session.cookie } });
  assert.equal(revoked.statusCode, 401);
});

test('authenticated API routes without an explicit permission mapping fail closed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-api-unmapped-route-'));
  const server = buildServer({ dbPath: join(dir, 'test.sqlite'), logger: false });
  server.get('/api/v1/test/unmapped-protected-route', async () => ({ status: 'should-not-be-reached' }));
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const anonymous = await server.inject('/api/v1/test/unmapped-protected-route');
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json().error.code, 'UNAUTHENTICATED');

  const setup = await server.inject({
    method: 'POST', url: '/api/v1/auth/bootstrap',
    payload: { username: 'admin', displayName: 'Demo Admin', password: 'Local-test-pass-42' },
  });
  assert.equal(setup.statusCode, 201);
  const cookie = String(setup.headers['set-cookie']).split(';')[0];
  const authenticated = await server.inject({
    url: '/api/v1/test/unmapped-protected-route', headers: { cookie },
  });
  assert.equal(authenticated.statusCode, 403);
  assert.equal(authenticated.json().error.code, 'FORBIDDEN');
});

test('users can change their password with the current password and keep one replacement session', async (t) => {
  const app = await createApp(t);
  const created = await post(app, '/api/v1/users', {
    username: 'password.owner', displayName: 'Password Owner', password: 'Viewer-pass-72', role: 'viewer',
  }, 'password-change-user-create');
  assert.equal(created.statusCode, 201);
  const login = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'password.owner', password: 'Viewer-pass-72' },
  });
  const userCookie = String(login.headers['set-cookie']).split(';')[0];
  const csrfToken = login.json().csrfToken;
  const wrongCurrent = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/password',
    headers: { cookie: userCookie, 'x-csrf-token': csrfToken },
    payload: { currentPassword: 'wrong-current-123', newPassword: 'New-local-pass-73' },
  });
  assert.equal(wrongCurrent.statusCode, 403);
  assert.equal(wrongCurrent.json().error.code, 'CURRENT_PASSWORD_INVALID');

  const changed = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/password',
    headers: { cookie: userCookie, 'x-csrf-token': csrfToken },
    payload: { currentPassword: 'Viewer-pass-72', newPassword: 'New-local-pass-73' },
  });
  assert.equal(changed.statusCode, 200, JSON.stringify(changed.json()));
  assert.ok(changed.json().csrfToken);
  const replacementCookie = String(changed.headers['set-cookie']).split(';')[0];
  assert.notEqual(replacementCookie, userCookie);
  const oldSession = await app.rawInject({ url: '/api/v1/auth/me', headers: { cookie: userCookie } });
  assert.equal(oldSession.statusCode, 401);
  const activeSession = await app.rawInject({ url: '/api/v1/auth/me', headers: { cookie: replacementCookie } });
  assert.equal(activeSession.statusCode, 200);

  const oldPassword = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'password.owner', password: 'Viewer-pass-72' },
  });
  const newPassword = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'password.owner', password: 'New-local-pass-73' },
  });
  assert.equal(oldPassword.statusCode, 401);
  assert.equal(newPassword.statusCode, 200);

  const db = new DatabaseSync(app.dbPath);
  try {
    const auditRows = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND action = 'auth.password_change' AND resource_id = ?`)
      .all('demo-leafypaw', created.json().id);
    assert.ok(auditRows.length > 0);
    const serialized = JSON.stringify(auditRows);
    assert.equal(serialized.includes('Local-test-pass-42'), false);
    assert.equal(serialized.includes('New-local-pass-73'), false);
  } finally { db.close(); }
});

test('admins can reset another account password and revoke every existing session', async (t) => {
  const app = await createApp(t);
  const created = await post(app, '/api/v1/users', {
    username: 'reset.target', displayName: 'Reset Target', password: 'Old-user-pass-73', role: 'viewer',
  }, 'password-reset-user-create');
  assert.equal(created.statusCode, 201);
  const userId = created.json().id;
  const login = async (password) => app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'reset.target', password },
  });
  const firstLogin = await login('Old-user-pass-73');
  const secondLogin = await login('Old-user-pass-73');
  const firstCookie = String(firstLogin.headers['set-cookie']).split(';')[0];
  const secondCookie = String(secondLogin.headers['set-cookie']).split(';')[0];
  const adminId = (await app.inject('/api/v1/auth/me')).json().user.id;

  const selfReset = await app.rawInject({
    method: 'POST', url: '/api/v1/users/' + adminId + '/password-reset',
    headers: { cookie: app.session.cookie, 'x-csrf-token': app.session.csrfToken },
    payload: { newPassword: 'Admin-reset-pass-74' },
  });
  assert.equal(selfReset.statusCode, 403);
  assert.equal(selfReset.json().error.code, 'SELF_PASSWORD_RESET');

  const viewerReset = await app.rawInject({
    method: 'POST', url: '/api/v1/users/' + userId + '/password-reset',
    headers: { cookie: firstCookie, 'x-csrf-token': firstLogin.json().csrfToken },
    payload: { newPassword: 'Viewer-forbidden-75' },
  });
  assert.equal(viewerReset.statusCode, 403);
  assert.equal(viewerReset.json().error.code, 'FORBIDDEN');

  const reset = await app.rawInject({
    method: 'POST', url: '/api/v1/users/' + userId + '/password-reset',
    headers: { cookie: app.session.cookie, 'x-csrf-token': app.session.csrfToken },
    payload: { newPassword: 'Admin-reset-pass-74' },
  });
  assert.equal(reset.statusCode, 200, JSON.stringify(reset.json()));
  assert.deepEqual(reset.json(), { id: userId, username: 'reset.target', status: 'password_reset' });
  for (const cookie of [firstCookie, secondCookie]) {
    const revoked = await app.rawInject({ url: '/api/v1/auth/me', headers: { cookie } });
    assert.equal(revoked.statusCode, 401);
  }
  assert.equal((await login('Old-user-pass-73')).statusCode, 401);
  assert.equal((await login('Admin-reset-pass-74')).statusCode, 200);

  const db = new DatabaseSync(app.dbPath);
  try {
    const row = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND action = 'users.password_reset' AND resource_id = ?`)
      .get('demo-leafypaw', userId);
    assert.ok(row);
    assert.equal(String(row.details_json).includes('Admin-reset-pass-74'), false);
  } finally { db.close(); }
});

test('roles are checked on the server and account credentials are never returned', async (t) => {
  const app = await createApp(t);
  const created = await post(app, '/api/v1/users', {
    username: 'viewer.one', displayName: 'Read Only', password: 'Viewer-test-pass-43', role: 'viewer',
  }, 'user-create-viewer-001');
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().role, 'viewer');

  const users = await app.inject('/api/v1/users');
  assert.equal(users.statusCode, 200);
  assert.equal(users.json().length, 2);
  assert.equal(JSON.stringify(users.json()).includes('password_hash'), false);

  const wrongExisting = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'admin', password: 'incorrect-password' },
  });
  const wrongMissing = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'nobody', password: 'incorrect-password' },
  });
  assert.equal(wrongExisting.statusCode, 401);
  assert.equal(wrongMissing.statusCode, 401);
  assert.equal(wrongExisting.json().error.code, 'AUTH_FAILED');
  assert.equal(wrongMissing.json().error.code, 'AUTH_FAILED');

  const login = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'viewer.one', password: 'Viewer-test-pass-43' },
  });
  assert.equal(login.statusCode, 200);
  assert.match(login.headers['set-cookie'], /HttpOnly/);
  assert.match(login.headers['set-cookie'], /SameSite=Strict/);
  const viewerCookie = String(login.headers['set-cookie']).split(';')[0];
  const viewerCsrf = login.json().csrfToken;

  const canRead = await app.rawInject({ url: '/api/v1/inventory', headers: { cookie: viewerCookie } });
  assert.equal(canRead.statusCode, 200);
  const canReadLayout = await app.rawInject({ url: '/api/v1/dashboard/layout', headers: { cookie: viewerCookie } });
  assert.equal(canReadLayout.statusCode, 200);
  const cannotReadLayoutHistory = await app.rawInject({ url: '/api/v1/dashboard/layout/history', headers: { cookie: viewerCookie } });
  assert.equal(cannotReadLayoutHistory.statusCode, 403);
  const cannotSaveLayout = await app.rawInject({
    method: 'PUT', url: '/api/v1/dashboard/layout', headers: { cookie: viewerCookie, 'x-csrf-token': viewerCsrf },
    payload: { expectedVersion: 0, layout: { schemaVersion: 2, pageId: 'overview', widgets: [] } },
  });
  assert.equal(cannotSaveLayout.statusCode, 403);
  const cannotReadUsers = await app.rawInject({ url: '/api/v1/users', headers: { cookie: viewerCookie } });
  assert.equal(cannotReadUsers.statusCode, 403);
  const cannotReadCatalog = await app.rawInject({ url: '/api/v1/catalog', headers: { cookie: viewerCookie } });
  assert.equal(cannotReadCatalog.statusCode, 403);
  const cannotCreateProduct = await app.rawInject({
    method: 'POST', url: '/api/v1/products', headers: { cookie: viewerCookie, 'x-csrf-token': viewerCsrf },
    payload: { sku: 'VIEWER-ITEM', name: 'Viewer item', category: 'Test', uom: 'pcs', reorderPoint: '0' },
  });
  assert.equal(cannotCreateProduct.statusCode, 403);
  const cannotCreateUsers = await app.rawInject({
    method: 'POST', url: '/api/v1/users',
    headers: { cookie: viewerCookie, 'x-csrf-token': viewerCsrf },
    payload: { username: 'operator.one', displayName: 'Operator', password: 'Operator-test-pass-55', role: 'operator' },
  });
  assert.equal(cannotCreateUsers.statusCode, 403);
  const cannotUpdateUsers = await app.rawInject({
    method: 'PATCH', url: '/api/v1/users/non-admin-target',
    headers: { cookie: viewerCookie, 'x-csrf-token': viewerCsrf },
    payload: { active: false },
  });
  assert.equal(cannotUpdateUsers.statusCode, 403);
  const cannotWrite = await app.rawInject({
    method: 'POST', url: '/api/v1/receipts',
    headers: { cookie: viewerCookie, 'x-csrf-token': viewerCsrf, 'idempotency-key': 'viewer-write-test-01' },
    payload: { sku: 'MOSS-001', locationId: 'loc-receiving', quantity: '1', lotCode: 'VIEWER-LOT-001' },
  });
  assert.equal(cannotWrite.statusCode, 403);
  assert.equal(cannotWrite.json().error.code, 'FORBIDDEN');
});

test('warehouse managers can manage catalog while operators stay read-only', async (t) => {
  const app = await createApp(t);
  const created = await app.inject({
    method: 'POST', url: '/api/v1/users',
    payload: { username: 'warehouse.manager', displayName: 'Warehouse Manager', password: 'Warehouse-test-pass-43', role: 'warehouse_manager',
      warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }] },
  });
  assert.equal(created.statusCode, 201);
  const login = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'warehouse.manager', password: 'Warehouse-test-pass-43' },
  });
  assert.equal(login.statusCode, 200);
  const managerCookie = String(login.headers['set-cookie']).split(';')[0];
  const managerHeaders = { cookie: managerCookie, 'x-csrf-token': login.json().csrfToken };
  const canReadCatalog = await app.rawInject({ url: '/api/v1/catalog', headers: managerHeaders });
  assert.equal(canReadCatalog.statusCode, 200);
  const canAddProduct = await app.rawInject({
    method: 'POST', url: '/api/v1/products', headers: managerHeaders,
    payload: { sku: 'MANAGER-ITEM', name: 'Manager item', category: 'Test', uom: 'pcs', reorderPoint: '0' },
  });
  assert.equal(canAddProduct.statusCode, 201);

  const operator = await app.inject({
    method: 'POST', url: '/api/v1/users',
    payload: { username: 'operator.one', displayName: 'Operator', password: 'Operator-test-pass-55', role: 'operator' },
  });
  assert.equal(operator.statusCode, 201);
  const operatorLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'operator.one', password: 'Operator-test-pass-55' },
  });
  const operatorCookie = String(operatorLogin.headers['set-cookie']).split(';')[0];
  const forbidden = await app.rawInject({ url: '/api/v1/catalog', headers: { cookie: operatorCookie } });
  assert.equal(forbidden.statusCode, 403);
});

test('sign-in is rate-limited after repeated failed credentials', async (t) => {
  const app = await createApp(t);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failed = await app.rawInject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'wrong-password-001' },
    });
    assert.equal(failed.statusCode, 401);
  }
  const limited = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'admin', password: 'Local-test-pass-42' },
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error.code, 'LOGIN_RATE_LIMITED');
});

test('sign-in rate limits persist across API restarts without storing raw account or network keys', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-auth-restart-'));
  const dbPath = join(dir, 'test.sqlite');
  let app = buildServer({ dbPath, logger: false });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  const setup = await app.inject({
    method: 'POST', url: '/api/v1/auth/bootstrap',
    payload: { username: 'admin', displayName: 'Demo Admin', password: 'Local-test-pass-42' },
  });
  assert.equal(setup.statusCode, 201);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failed = await app.inject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'wrong-password-001' },
    });
    assert.equal(failed.statusCode, 401);
  }

  const db = new DatabaseSync(dbPath);
  try {
    const limits = db.prepare('SELECT scope, key_hash, failures FROM login_rate_limits ORDER BY scope').all();
    assert.equal(limits.length, 3);
    assert.deepEqual(limits.map((row) => row.scope), ['account', 'account', 'network']);
    assert.equal(new Set(limits.map(row=>row.key_hash)).size,3);
    for (const row of limits) {
      assert.match(row.key_hash, /^[a-f0-9]{64}$/);
      assert.equal(row.failures, 5);
    }
  } finally {
    db.close();
  }

  await app.close();
  app = buildServer({ dbPath, logger: false });
  const limited = await app.inject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'admin', password: 'Local-test-pass-42' },
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json().error.code, 'LOGIN_RATE_LIMITED');
});

test('parallel sign-ins and account operations share per-action limits across addresses', async t=>{
  const app = await createApp(t,{totpKeyHex:'ab'.repeat(32)});
  for (const [path,body,status] of [
    ['login',{username:'ADMIN',password:'incorrect'},401],
    ['recover',{username:'admin',code:'invalid',newPassword:crypto.randomUUID()},400],
    ['password',{currentPassword:'incorrect',newPassword:crypto.randomUUID()},403],
    ['authenticator',{currentPassword:'incorrect',action:'begin'},403],
    ['recovery-code',{currentPassword:'incorrect',action:'issue'},403],
  ]) {
    const responses=await Promise.all(Array.from({length:8},(_,n)=>app.inject({
      method:'POST',url:'/api/v1/auth/'+path,payload:body,remoteAddress:'192.0.2.'+(n+1),
    })));
    assert.deepEqual(responses.map(r=>r.statusCode).sort(),[...Array(5).fill(status),429,429,429],path);
  }
  const db=new DatabaseSync(app.dbPath);
  try {
    db.prepare('UPDATE login_rate_limits SET window_started_at_ms=?').run(Date.now()-16*60*1000);
  } finally {db.close();}
  const signed=await app.rawInject({method:'POST',url:'/api/v1/auth/login',payload:{username:'admin',password:'Local-test-pass-42'}});
  assert.equal(signed.statusCode,200);
});

test('a successful sign-in clears account and network failure buckets', async (t) => {
  const app = await createApp(t);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const failed = await app.rawInject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'wrong-password-001' },
    });
    assert.equal(failed.statusCode, 401);
  }
  const successful = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'admin', password: 'Local-test-pass-42' },
  });
  assert.equal(successful.statusCode, 200);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const failed = await app.rawInject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'wrong-password-001' },
    });
    assert.equal(failed.statusCode, 401);
  }
});

test('admin role and activation changes revoke sessions and protect the current account', async (t) => {
  const app = await createApp(t);
  const created = await post(app, '/api/v1/users', {
    username: 'lifecycle.user', displayName: 'Lifecycle User', password: 'Lifecycle-test-pass-63', role: 'viewer',
  }, 'user-lifecycle-create-001');
  assert.equal(created.statusCode, 201);
  const userId = created.json().id;

  const firstLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'lifecycle.user', password: 'Lifecycle-test-pass-63' },
  });
  assert.equal(firstLogin.statusCode, 200);
  const firstCookie = String(firstLogin.headers['set-cookie']).split(';')[0];

  const roleChange = await app.inject({
    method: 'PATCH', url: '/api/v1/users/' + userId, payload: { role: 'operator' },
  });
  assert.equal(roleChange.statusCode, 200);
  assert.equal(roleChange.json().role, 'operator');
  const staleRoleSession = await app.rawInject({ url: '/api/v1/inventory', headers: { cookie: firstCookie } });
  assert.equal(staleRoleSession.statusCode, 401);

  const secondLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'lifecycle.user', password: 'Lifecycle-test-pass-63' },
  });
  assert.equal(secondLogin.statusCode, 200);
  const secondCookie = String(secondLogin.headers['set-cookie']).split(';')[0];

  const deactivation = await app.inject({
    method: 'PATCH', url: '/api/v1/users/' + userId, payload: { active: false },
  });
  assert.equal(deactivation.statusCode, 200);
  assert.equal(deactivation.json().active, false);
  const staleInactiveSession = await app.rawInject({ url: '/api/v1/inventory', headers: { cookie: secondCookie } });
  assert.equal(staleInactiveSession.statusCode, 401);
  const disabledLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'lifecycle.user', password: 'Lifecycle-test-pass-63' },
  });
  assert.equal(disabledLogin.statusCode, 401);
  assert.equal(disabledLogin.json().error.code, 'AUTH_FAILED');

  const adminMe = await app.inject('/api/v1/auth/me');
  const selfChange = await app.inject({
    method: 'PATCH', url: '/api/v1/users/' + adminMe.json().user.id, payload: { active: false },
  });
  assert.equal(selfChange.statusCode, 403);
  assert.equal(selfChange.json().error.code, 'SELF_ACCOUNT_CHANGE');
});

test('movement report applies UTC range and warehouse scope, separates units, and exports the same aggregates', async (t) => {
  const app = await createApp(t);
  const createProduct = async (sku, uom) => {
    const response = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
      sku, name: sku, category: 'Report test', uom, reorderPoint: '0',
    } });
    assert.equal(response.statusCode, 201, JSON.stringify(response.json()));
    return response.json();
  };
  await createProduct('REPORT-EACH', 'each');
  await createProduct('REPORT-KG', 'kg');
  await createProduct('REPORT-FORMULA-UNIT', '-EACH');

  const northResponse = await app.inject({ method: 'POST', url: '/api/v1/warehouses', payload: {
    code: 'wh-report', name: 'Report warehouse', timezone: 'Europe/Berlin',
  } });
  assert.equal(northResponse.statusCode, 201, JSON.stringify(northResponse.json()));
  const north = northResponse.json();
  const northReceiving = await app.inject({ method: 'POST', url: '/api/v1/locations', payload: {
    code: 'RPT-RCV', name: 'Report receiving', kind: 'receiving', warehouseId: north.id,
  } });
  assert.equal(northReceiving.statusCode, 201, JSON.stringify(northReceiving.json()));

  const reportDayDate = new Date();
  reportDayDate.setUTCFullYear(reportDayDate.getUTCFullYear() - 5);
  const start = reportDayDate.toISOString().slice(0, 10);
  const shiftDay = (date, offset) => {
    const shifted = new Date(`${date}T00:00:00.000Z`);
    shifted.setUTCDate(shifted.getUTCDate() + offset);
    return shifted.toISOString().slice(0, 10);
  };
  const before = shiftDay(start, -1);
  const next = shiftDay(start, 1);

  const receipts = [
    { key: 'movement-report-main-1', sku: 'REPORT-EACH', locationId: 'loc-receiving', quantity: '2', lotCode: 'RPT-MAIN-1', createdAt: `${start}T10:00:00.000Z` },
    { key: 'movement-report-main-2', sku: 'REPORT-EACH', locationId: 'loc-receiving', quantity: '3', lotCode: 'RPT-MAIN-2', createdAt: `${start}T11:00:00.000Z` },
    { key: 'movement-report-kg', sku: 'REPORT-KG', locationId: 'loc-receiving', quantity: '4', lotCode: 'RPT-KG-1', createdAt: `${start}T12:00:00.000Z` },
    { key: 'movement-report-formula-unit', sku: 'REPORT-FORMULA-UNIT', locationId: 'loc-receiving', quantity: '1', lotCode: 'RPT-FORMULA-1', createdAt: `${start}T13:00:00.000Z` },
    { key: 'movement-report-north', sku: 'REPORT-EACH', locationId: northReceiving.json().id, quantity: '99', lotCode: 'RPT-NORTH-1', createdAt: `${start}T14:00:00.000Z` },
    { key: 'movement-report-before', sku: 'REPORT-EACH', locationId: 'loc-receiving', quantity: '20', lotCode: 'RPT-BEFORE-1', createdAt: `${before}T23:59:59.999Z` },
    { key: 'movement-report-after', sku: 'REPORT-EACH', locationId: 'loc-receiving', quantity: '7', lotCode: 'RPT-AFTER-1', createdAt: `${next}T00:00:00.000Z` },
  ];
  for (const receipt of receipts) {
    const { key, createdAt, ...body } = receipt;
    const response = await post(app, '/api/v1/receipts', body, key);
    assert.equal(response.statusCode, 201, `${receipt.key}: ${JSON.stringify(response.json())}`);
  }
  const db = new DatabaseSync(app.dbPath);
  try {
    const setCreatedAt = db.prepare('UPDATE inventory_movements SET created_at = ? WHERE tenant_id = ? AND idempotency_key = ?');
    for (const receipt of receipts) {
      const result = setCreatedAt.run(receipt.createdAt, 'demo-leafypaw', receipt.key);
      assert.equal(Number(result.changes), 1, `missing movement for ${receipt.key}`);
    }
  } finally {
    db.close();
  }

  const end = start;
  const reportUrl = `/api/v1/reports/movements?from=${start}&to=${end}`;
  const anonymous = await app.rawInject({ url: reportUrl });
  assert.equal(anonymous.statusCode, 401);

  const allWarehouses = await app.inject(reportUrl);
  assert.equal(allWarehouses.statusCode, 200, JSON.stringify(allWarehouses.json()));
  assert.deepEqual(allWarehouses.json().daily, [
    { date: start, kind: 'receipt', uom: '-EACH', movementCount: 1, quantity: '1' },
    { date: start, kind: 'receipt', uom: 'each', movementCount: 3, quantity: '104' },
    { date: start, kind: 'receipt', uom: 'kg', movementCount: 1, quantity: '4' },
  ]);
  assert.deepEqual(allWarehouses.json().byKind, [
    { kind: 'receipt', uom: '-EACH', movementCount: 1, quantity: '1' },
    { kind: 'receipt', uom: 'each', movementCount: 3, quantity: '104' },
    { kind: 'receipt', uom: 'kg', movementCount: 1, quantity: '4' },
  ]);

  const mainOnly = await app.inject(`${reportUrl}&warehouseId=warehouse-main`);
  assert.equal(mainOnly.statusCode, 200);
  assert.deepEqual(mainOnly.json().byKind, [
    { kind: 'receipt', uom: '-EACH', movementCount: 1, quantity: '1' },
    { kind: 'receipt', uom: 'each', movementCount: 2, quantity: '5' },
    { kind: 'receipt', uom: 'kg', movementCount: 1, quantity: '4' },
  ]);

  const viewerCreate = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'movement.report.viewer', displayName: 'Movement report viewer', password: 'Movement-report-test-42', role: 'viewer',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
  } });
  assert.equal(viewerCreate.statusCode, 201, JSON.stringify(viewerCreate.json()));
  const viewerLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'movement.report.viewer', password: 'Movement-report-test-42',
  } });
  assert.equal(viewerLogin.statusCode, 200);
  const viewerHeaders = { cookie: String(viewerLogin.headers['set-cookie']).split(';')[0] };
  const viewerReport = await app.rawInject({ url: reportUrl, headers: viewerHeaders });
  for (const endpoint of ['sales','sales/export']) {
    const url = '/api/v1/reports/'+endpoint+'?from='+start+'&to='+end;
    assert.equal((await app.rawInject({url,headers:viewerHeaders})).statusCode,200);
    assert.equal((await app.rawInject({url:url+'&warehouseId='+north.id,headers:viewerHeaders})).statusCode,403);
  }
  assert.equal(viewerReport.statusCode, 200);
  assert.deepEqual(viewerReport.json().byKind, mainOnly.json().byKind);
  const inaccessibleWarehouse = await app.rawInject({ url: `${reportUrl}&warehouseId=${north.id}`, headers: viewerHeaders });
  assert.equal(inaccessibleWarehouse.statusCode, 403);
  assert.equal(inaccessibleWarehouse.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const nextDay = await app.inject(`/api/v1/reports/movements?from=${next}&to=${next}`);
  assert.deepEqual(nextDay.json().byKind, [
    { kind: 'receipt', uom: 'each', movementCount: 1, quantity: '7' },
  ], 'the end date is inclusive and the following day remains outside the one-day range');

  const csv = await app.inject(`/api/v1/reports/movements/export?from=${start}&to=${end}`);
  assert.equal(csv.statusCode, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.deepEqual(csv.body.trim().split('\r\n'), [
    '"date_utc","movement_kind","unit","movement_count","quantity"',
    `"${start}","receipt","\'-EACH","1","1"`,
    `"${start}","receipt","each","3","104"`,
    `"${start}","receipt","kg","1","4"`,
  ]);

  for (const [query, code] of [
    ['from=2026-02-30&to=2026-03-01', 'INVALID_REPORT_DATE'],
    ['from=2026-03-02&to=2026-03-01', 'INVALID_REPORT_RANGE'],
    ['from=2025-01-01&to=2026-01-02', 'REPORT_RANGE_TOO_LARGE'],
  ]) {
    const invalid = await app.inject(`/api/v1/reports/movements?${query}`);
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.json().error.code, code);
  }
});

test('advanced product edits distinguish missing prices, zero tax and cleared pricing',async t=>{
  const app=await createApp(t);
  let item=(await app.inject('/api/v1/catalog')).json().products.find(p=>p.sku==='MOSS-001');
  const update=async fields=>{
    const saved=await app.inject({method:'PATCH',url:'/api/v1/products/'+item.id,payload:{version:item.version,...fields}});
    assert.equal(saved.statusCode,200,saved.body);
    item=saved.json();
  };
  await update({safetyStock:'7',taxRateBps:null,salePrice:null,taxProfile:null,unitVolumeCm3:null});
  assert.equal(item.safetyStock,'7');
  assert.equal(item.taxRateBps,null);
  assert.equal(item.unitVolumeCm3,null);
  await update({taxRateBps:0,salePrice:'5.00'});
  assert.equal(item.taxRateBps,0);
  assert.equal(item.salePriceMinor,500);
  await update({taxRateBps:null,salePrice:null});
  assert.equal(item.salePriceMinor,null);
  assert.equal(item.taxRateBps,null);
});

test('product price and tax snapshots remain stable on orders', async (t) => {
  const app = await createApp(t);
  const product = (await app.inject('/api/v1/catalog')).json().products.find((item) => item.sku === 'MOSS-001');
  const configured = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${product.id}`,
    payload: { version: product.version, salePrice: '19.99', taxRateBps: 1900, taxProfile: { jurisdiction: 'DE', source: 'Internal rule', version: 'v1' } },
  });
  assert.equal(configured.statusCode, 200, JSON.stringify(configured.json()));
  assert.equal(configured.json().salePriceMinor, 1999);
  assert.equal(configured.json().taxRateBps, 1900);

  const created = await post(app, '/api/v1/orders', {
    customerName: 'Pricing snapshot test', lines: [{ sku: 'MOSS-001', quantity: '1.5' }],
  }, 'financial-snapshot-order-create');
  assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
  const orderId = created.json().orderId;
  const storedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(storedOrder.currencyCode, 'EUR');
  assert.equal(storedOrder.financialsConfigured, true);
  assert.equal(storedOrder.lines[0].unitPriceMinor, 1999);
  assert.equal(storedOrder.lines[0].taxRateBps, 1900);
  const profile = { jurisdiction: 'DE', source: 'Internal rule', version: 'v1' };
  assert.deepEqual(configured.json().taxProfile, profile);
  assert.deepEqual(storedOrder.lines[0].taxProfile, profile);
  for (const fields of [{ taxRateBps: 0 }, { taxProfile: { ...profile, source: 'Revision' } },
    { taxProfile: { ...profile, jurisdiction: '   ' } }, { taxProfile: { source: 'missing fields' } }]) {
    const invalid = await app.inject({ method: 'PATCH', url: '/api/v1/products/' + product.id,
      payload: { version: configured.json().version, ...fields } });
    assert.equal(invalid.statusCode, 400, invalid.body);
  }
  assert.equal(storedOrder.netMinor, 2999);
  assert.equal(storedOrder.taxMinor, 570);
  assert.equal(storedOrder.grossMinor, 3569);

  const changed = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${product.id}`,
    payload: { version: configured.json().version, salePrice: '24.50', taxRateBps: 0, taxProfile: { ...profile, version: 'v2' } },
  });
  assert.equal(changed.statusCode, 200, JSON.stringify(changed.json()));
  const afterProductChange = (await app.inject('/api/v1/orders')).json().find((order) => order.id === orderId);
  assert.equal(afterProductChange.lines[0].unitPriceMinor, 1999);
  assert.equal(afterProductChange.lines[0].taxRateBps, 1900);
  assert.equal(changed.json().taxProfile.version, 'v2');
  assert.deepEqual(afterProductChange.lines[0].taxProfile, profile);
  assert.equal(afterProductChange.grossMinor, 3569);
  const { orderPricing, pricingCsv } = await import('../apps/web/src/order-pricing.ts');
  const preview = orderPricing(afterProductChange, 'requested');
  assert.equal(preview.total.grossMinor, storedOrder.grossMinor);
  assert.equal(preview.lines[0].uom, product.uom);
  assert.match(pricingCsv(preview), /"1999","1900","DE","Internal rule","v1","line_half_up_v1","2999","570","3569"/);
  assert.equal(orderPricing(afterProductChange, 'shipped'), null);

  const unpriced = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
    sku: 'UNPRICED-01', name: 'Unpriced item', category: 'Test', uom: 'pcs', reorderPoint: '0',
  } });
  assert.equal(unpriced.statusCode, 201, JSON.stringify(unpriced.json()));
  const backorder = await post(app, '/api/v1/orders', {
    customerName: 'Unpriced snapshot test', lines: [{ sku: 'UNPRICED-01', quantity: '1' }], allowBackorder: true,
  }, 'financial-snapshot-unpriced-order');
  assert.equal(backorder.statusCode, 201, JSON.stringify(backorder.json()));
  const unpricedOrder = (await app.inject('/api/v1/orders')).json().find((order) => order.id === backorder.json().orderId);
  assert.equal(unpricedOrder.financialsConfigured, false);
  assert.equal(unpricedOrder.netMinor, null);
  assert.equal(unpricedOrder.taxMinor, null);
  assert.equal(unpricedOrder.grossMinor, null);
  assert.equal(unpricedOrder.lines[0].unitPriceMinor, null);

  const incompletePricing = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
    sku: 'PRICE-ONLY-01', name: 'Price only', category: 'Test', uom: 'pcs', reorderPoint: '0', salePrice: '5.00',
  } });
  assert.equal(incompletePricing.statusCode, 400);
  assert.equal(incompletePricing.json().error.code, 'INCOMPLETE_PRODUCT_PRICING');
});

test('Squirrel Brain asks which matching product to update before preparing an SKU-bound draft', async (t) => {
  const envKeys = ['SQUIRREL_AI_PROVIDER', 'SQUIRREL_AI_BASE_URL', 'SQUIRREL_AI_MODEL', 'SQUIRREL_AI_REMOTE_ENABLED'];
  const previousEnvironment = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.SQUIRREL_AI_PROVIDER = 'openai-compatible';
  process.env.SQUIRREL_AI_BASE_URL = 'http://127.0.0.1:1234/v1';
  process.env.SQUIRREL_AI_MODEL = 'clarification-test-model';
  process.env.SQUIRREL_AI_REMOTE_ENABLED = 'false';
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const providerRequests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(String(init.body));
    providerRequests.push(body);
    const availableTools = (body.tools ?? []).map((tool) => tool.function?.name);
    const toolName = availableTools.includes('product.propose_update') ? 'product.propose_update'
      : availableTools.includes('products.search') ? 'products.search' : undefined;
    const messages = body.messages ?? [];
    let response;
    if (toolName === 'products.search') {
      response = { choices: [{ message: { content: null, tool_calls: [{
        id: `clarification-search-${providerRequests.length}`, type: 'function',
        function: { name: toolName, arguments: JSON.stringify({ query: 'Moss Bolt' }) },
      }] } }] };
    } else if (toolName === 'product.propose_update') {
      const previousAssistant = [...messages].reverse().find((message) => message.role === 'assistant')?.content ?? '';
      const selectedSku = previousAssistant.match(/^1\.\s+SKU:\s*([A-Za-z0-9._/-]+)/mi)?.[1];
      response = { choices: [{ message: { content: null, tool_calls: [{
        id: `clarification-update-${providerRequests.length}`, type: 'function',
        function: { name: toolName, arguments: JSON.stringify({ sku: selectedSku, reorderPoint: '7' }) },
      }] } }] };
    } else {
      response = { choices: [{ message: { content:
        'I found two matching products. Which one do you mean?\n1. SKU: AMBIG-BOLT-01 — Moss Bolt\n2. SKU: AMBIG-BOLT-02 — Moss Bolt Large',
      } }] };
    }
    return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const app = await createApp(t);
  for (const product of [
    { sku: 'AMBIG-BOLT-01', name: 'Moss Bolt' },
    { sku: 'AMBIG-BOLT-02', name: 'Moss Bolt Large' },
  ]) {
    const created = await app.inject({ method: 'POST', url: '/api/v1/products', payload: {
      ...product, category: 'Fasteners', uom: 'pcs', reorderPoint: '1',
    } });
    assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
  }

  const prompt = 'Change the reorder point of the product named Moss Bolt to 7.';
  const firstTurn = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(firstTurn.statusCode, 200, JSON.stringify(firstTurn.json()));
  assert.equal(firstTurn.json().productUpdateProposal, undefined);
  assert.equal(firstTurn.json().usedTools.includes('products.search'), true,
    JSON.stringify({ answer: firstTurn.json().answer, usedTools: firstTurn.json().usedTools, tools: providerRequests[0]?.tools?.map((tool) => tool.function?.name) }));
  assert.match(firstTurn.json().answer, /Which one do you mean/);
  assert.equal(providerRequests[0].tools.some((tool) => tool.function?.name === 'product.propose_update'), false);

  const secondTurn = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: '1', locale: 'en', history: [
      { role: 'user', content: prompt },
      { role: 'assistant', content: firstTurn.json().answer },
    ],
  } });
  assert.equal(secondTurn.statusCode, 200, JSON.stringify(secondTurn.json()));
  assert.equal(secondTurn.json().productUpdateProposal.sku, 'AMBIG-BOLT-01');
  assert.deepEqual(secondTurn.json().productUpdateProposal.changes, { reorderPoint: '7' });
  assert.equal(providerRequests.at(-1).messages.at(-1).content, '1');
  assert.equal(providerRequests.at(-1).messages.some((message) => message.role === 'assistant' && message.content.includes('SKU: AMBIG-BOLT-01')), true);
  const db = new DatabaseSync(app.dbPath);
  try {
    const unchanged = db.prepare('SELECT reorder_point_milli, version FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'AMBIG-BOLT-01');
    assert.equal(unchanged.reorder_point_milli, 1_000);
    assert.equal(unchanged.version, 1);
  } finally { db.close(); }
});

test('admin Brain provider settings are tenant stored, local only, audited and require confirmation before resetting to a remote environment provider', async (t) => {
  const envKeys = ['SQUIRREL_AI_PROVIDER', 'SQUIRREL_AI_BASE_URL', 'SQUIRREL_AI_MODEL', 'SQUIRREL_AI_API_KEY', 'SQUIRREL_AI_REMOTE_ENABLED'];
  const previousEnvironment = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.SQUIRREL_AI_PROVIDER = 'openai-compatible';
  process.env.SQUIRREL_AI_BASE_URL = 'https://api.example.test/v1';
  process.env.SQUIRREL_AI_MODEL = 'environment-model';
  process.env.SQUIRREL_AI_API_KEY = 'test-secret-not-for-response';
  process.env.SQUIRREL_AI_REMOTE_ENABLED = 'true';
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const app = await createApp(t, { tenantProvisionerTenantIds: [DEMO_TENANT_ID] });
  const initial = await app.inject('/api/v1/brain/configuration');
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.json().source, 'environment');
  assert.equal(initial.json().environment.remote, true);
  assert.equal(JSON.stringify(initial.json()).includes('test-secret-not-for-response'), false);

  const saved = await app.inject({ method: 'PUT', url: '/api/v1/brain/configuration/local', payload: {
    providerKind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-test-model',
  } });
  assert.equal(saved.statusCode, 200, JSON.stringify(saved.json()));
  assert.equal(saved.json().source, 'tenant');
  assert.deepEqual(saved.json().localConfiguration, {
    providerKind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-test-model',
  });
  assert.equal(saved.json().active.remote, false);
  assert.equal(JSON.stringify(saved.json()).includes('test-secret-not-for-response'), false);

  const status = await app.inject('/api/v1/brain/status');
  assert.deepEqual(status.json(), { status: 'ready', providerId: 'openai-compatible', model: 'local-test-model', remote: false });

  const secondTenant = await app.inject({ method: 'POST', url: '/api/v1/admin/tenants', payload: {
    tenantId: 'brain-settings-secondary', name: 'Brain Settings Secondary', locale: 'en', timezone: 'Europe/Berlin',
    adminUsername: 'tenant.admin', adminDisplayName: 'Tenant Admin', adminPassword: 'Tenant-test-42',
  } });
  assert.equal(secondTenant.statusCode, 201, JSON.stringify(secondTenant.json()));
  const secondTenantLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    tenantId: 'brain-settings-secondary', username: 'tenant.admin', password: 'Tenant-test-42',
  } });
  assert.equal(secondTenantLogin.statusCode, 200);
  const secondTenantStatus = await app.rawInject({ method: 'GET', url: '/api/v1/brain/status', headers: {
    cookie: String(secondTenantLogin.headers['set-cookie']).split(';')[0],
  } });
  assert.equal(secondTenantStatus.statusCode, 200);
  const {destination,...remoteStatus}=secondTenantStatus.json();
  assert.match(destination,/^[a-f0-9]{64}$/);
  assert.notEqual(destination,initial.json().active.destination);
  assert.deepEqual(remoteStatus, { status: 'ready', providerId: 'openai-compatible', model: 'environment-model', remote: true });

  const unsafeEndpoint = await app.inject({ method: 'PUT', url: '/api/v1/brain/configuration/local', payload: {
    providerKind: 'openai-compatible', baseUrl: 'https://attacker.example/v1', model: 'remote-model',
  } });
  assert.equal(unsafeEndpoint.statusCode, 400);
  assert.equal(unsafeEndpoint.json().error.code, 'AI_PROVIDER_CONFIG_INVALID');
  const credentialProperty = ['api', 'Key'].join('');
  const attemptedSecret = await app.inject({ method: 'PUT', url: '/api/v1/brain/configuration/local', payload: {
    providerKind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen3', [credentialProperty]: 'synthetic-only',
  } });
  assert.equal(attemptedSecret.statusCode, 400);

  const manager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-settings-manager', displayName: 'Brain Settings Manager', password: 'Brain-manager-test-42', role: 'warehouse_manager',
  } });
  assert.equal(manager.statusCode, 201);
  const managerLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-settings-manager', password: 'Brain-manager-test-42',
  } });
  const denied = await app.rawInject({ method: 'GET', url: '/api/v1/brain/configuration', headers: {
    cookie: String(managerLogin.headers['set-cookie']).split(';')[0],
  } });
  assert.equal(denied.statusCode, 403);

  const resetWithoutConsent = await app.inject({ method: 'POST', url: '/api/v1/brain/configuration/reset', payload: {} });
  const remoteDenied=await app.rawInject({method:'PUT',url:'/api/v1/brain/configuration/remote',
    headers:{cookie:String(managerLogin.headers['set-cookie']).split(';')[0],'x-csrf-token':managerLogin.json().csrfToken},
    payload:{destination:'a'.repeat(64),confirmRemote:true}});
  assert.equal(remoteDenied.statusCode,403);
  assert.equal(resetWithoutConsent.statusCode, 428);
  assert.equal(resetWithoutConsent.json().error.code, 'AI_REMOTE_CONFIRMATION_REQUIRED');
  assert.equal((await app.inject('/api/v1/brain/status')).json().remote, false);
  const reset = await app.inject({ method: 'POST', url: '/api/v1/brain/configuration/reset', payload: { confirmRemote: true } });
  assert.equal(reset.statusCode, 200, JSON.stringify(reset.json()));
  assert.equal(reset.json().source, 'environment');
  assert.equal(reset.json().active.remote, true);
  assert.equal(JSON.stringify(reset.json()).includes('test-secret-not-for-response'), false);

  delete process.env.SQUIRREL_AI_API_KEY;
  const misconfiguredRemoteApp = await createApp(t);
  const misconfiguredEnvironment = await misconfiguredRemoteApp.inject('/api/v1/brain/configuration');
  assert.equal(misconfiguredEnvironment.json().environment.status, 'misconfigured');
  assert.equal(misconfiguredEnvironment.json().environment.remote, true);
  const localOverride = await misconfiguredRemoteApp.inject({ method: 'PUT', url: '/api/v1/brain/configuration/local', payload: {
    providerKind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen3',
  } });
  assert.equal(localOverride.statusCode, 200);
  const misconfiguredReset = await misconfiguredRemoteApp.inject({ method: 'POST', url: '/api/v1/brain/configuration/reset', payload: {} });
  assert.equal(misconfiguredReset.statusCode, 428);
  assert.equal(misconfiguredReset.json().error.code, 'AI_REMOTE_CONFIRMATION_REQUIRED');

  const db = new DatabaseSync(app.dbPath);
  try {
    const stored = db.prepare('SELECT provider_kind, base_url, model FROM tenant_brain_provider_settings WHERE tenant_id = ?').get(DEMO_TENANT_ID);
    assert.equal(stored, undefined);
    const auditRows = db.prepare("SELECT details_json FROM audit_log WHERE action IN ('brain.provider_configuration.updated', 'brain.provider_configuration.reset')").all();
    assert.equal(auditRows.length, 2);
    assert.equal(auditRows.some((row) => row.details_json.includes('test-secret-not-for-response')), false);
    assert.equal(auditRows.some((row) => row.details_json.includes('127.0.0.1')), false);
  } finally { db.close(); }
});

test('Squirrel Brain exposes scoped reads and reviewable catalog proposals under actor permissions', async (t) => {
  const envKeys = ['SQUIRREL_AI_PROVIDER', 'SQUIRREL_AI_BASE_URL', 'SQUIRREL_AI_MODEL', 'SQUIRREL_AI_REMOTE_ENABLED'];
  const previousEnvironment = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.SQUIRREL_AI_PROVIDER = 'openai-compatible';
  process.env.SQUIRREL_AI_BASE_URL = 'http://127.0.0.1:1234/v1';
  process.env.SQUIRREL_AI_MODEL = 'test-model';
  process.env.SQUIRREL_AI_REMOTE_ENABLED = 'false';
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const providerRequests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(String(init.body));
    providerRequests.push(body);
    const toolNames = (body.tools ?? []).map((tool) => tool.function?.name).filter(Boolean);
    const toolName = toolNames.includes('users.propose_create') ? 'users.propose_create'
      : toolNames.includes('orders.status') ? 'orders.status'
      : toolNames.includes('procurement.purchase_orders') ? 'procurement.purchase_orders'
      : toolNames.includes('inventory.replenishment') ? 'inventory.replenishment'
      : toolNames.includes('product.propose_internal_barcode')
      ? 'product.propose_internal_barcode'
      : toolNames.includes('product.propose_update') ? 'product.propose_update'
      : toolNames.includes('product.propose_create') ? 'product.propose_create'
      : toolNames.includes('inventory.trace') ? 'inventory.trace'
      : toolNames.includes('reports.capacity') ? 'reports.capacity'
      : toolNames.includes('reports.movements') ? 'reports.movements'
      : toolNames.includes('products.search') ? 'products.search' : null;
    const userPrompt = [...body.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
    const searchTerm = userPrompt.match(/\bSQ-[0-9A-F]{16}\b/i)?.[0]
      ?? userPrompt.match(/\bSKU\s+([A-Za-z0-9._/-]+)/i)?.[1]
      ?? 'AI-BARCODE-01';
    const purchaseOrderNumber = userPrompt.match(/\bPO-[A-Za-z0-9._/-]+\b/i)?.[0];
    const salesOrderNumber = userPrompt.match(/\bSO-[A-Za-z0-9]{8}\b/i)?.[0];
    const priorToolResult = body.messages.find((message) => message.role === 'tool')?.content ?? '';
    const payload = toolName ? {
      choices: [{ message: { content: null, tool_calls: [{
        id: `test-call-${providerRequests.length}`, type: 'function',
        function: {
          name: toolName,
          arguments: JSON.stringify(toolName === 'product.propose_internal_barcode'
            ? { sku: 'AI-BARCODE-01' }
              : toolName === 'orders.status'
                ? { orderNumber: userPrompt.includes('invalid order lookup') ? 'SO-00000000' : salesOrderNumber }
              : toolName === 'procurement.purchase_orders'
                ? userPrompt.includes('invalid purchase order')
                  ? { orderNumber: purchaseOrderNumber ?? 'PO-UNKNOWN', tenantId: 'other-tenant' }
                  : {
                    ...(purchaseOrderNumber ? { orderNumber: purchaseOrderNumber } : {}),
                    ...(userPrompt.includes('WH-NORTH') ? { warehouseCode: 'WH-NORTH' } : {}),
                  }
              : toolName === 'users.propose_create'
                ? userPrompt.includes('invalid warehouse')
                  ? { username: 'ai-invalid-warehouse-user', displayName: 'AI Invalid Warehouse', role: 'operator', warehouseGrants: [{ warehouseCode: 'WH-UNKNOWN', accessLevel: 'view' }] }
                  : userPrompt.includes('password argument')
                    ? { username: 'ai-password-argument-user', displayName: 'AI Password Argument', role: 'operator', warehouseGrants: [], password: 'Test-Must-Not-Accept-This-42' }
                    : { username: 'ai-created-user', displayName: 'AI Created User', role: 'operator', warehouseGrants: [{ warehouseCode: 'WH-MAIN', accessLevel: 'edit' }] }
            : toolName === 'inventory.replenishment'
              ? {}
              : toolName === 'product.propose_update'
                ? userPrompt.includes('tags') && userPrompt.includes('rotation policy') ? { sku: 'AI-CREATED-01', tags: ['radioactive'], rotationPolicy: 'lifo' }
                  : userPrompt.includes('rotation policy') ? { sku: 'AI-CREATED-01', rotationPolicy: 'lifo' }
                  : userPrompt.includes('safety stock') ? { sku: 'AI-CREATED-01', safetyStock: '1.25' }
                  : userPrompt.includes('tags') ? { sku: 'AI-CREATED-01', tags: ['radioactive'] } : { sku: 'AI-CREATED-01', name: 'AI renamed item' }
              : toolName === 'inventory.trace'
                ? userPrompt.includes('invalid trace')
                  ? { sku: 'MOSS-001', lotCode: 'LEGACY-UNTRACKED', tenantId: 'other-tenant' }
                  : { sku: 'MOSS-001', lotCode: 'LEGACY-UNTRACKED' }
              : toolName === 'reports.movements'
                ? userPrompt.includes('invalid movement')
                  ? { period: 'custom', from: '2026-12-01' }
                  : { period: 'today', ...(userPrompt.includes('WH-MAIN') ? { warehouseCode: 'WH-MAIN' } : {}) }
            : toolName === 'reports.capacity'
              ? userPrompt.includes('invalid capacity')
                ? { warehouseCode: 'WH-MAIN', tenantId: 'other-tenant' }
                : userPrompt.includes('unavailable warehouse')
                  ? { warehouseCode: userPrompt.match(/\bWH-[A-Z0-9._/-]+\b/i)?.[0] ?? 'WH-UNKNOWN' }
                  : { ...(userPrompt.includes('WH-MAIN') ? { warehouseCode: 'WH-MAIN' } : {}) }
            : toolName === 'product.propose_create'
              ? { sku: 'AI-CREATED-01', name: 'AI created item', category: 'Test', uom: 'pcs', reorderPoint: '2', ...(userPrompt.includes('safety stock') ? { safetyStock: '0' } : {}), ...(userPrompt.includes('tags') ? { tags: ['fragile', 'keep dry'] } : {}) }
              : { query: searchTerm }),
        },
      }] } }],
    } : { choices: [{ message: { content: priorToolResult.includes('AI-BARCODE-01')
      ? 'Found AI-BARCODE-01.' : 'I can help with authorized product lookup.', tool_calls: [] } }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const app = await createApp(t);
  const expired=await app.inject({method:'POST',url:'/api/v1/brain/assist',payload:{
    localOnly:true,message:'2',history:[{role:'assistant',content:'Private warehouse subtotal'}],
  }});
  assert.equal(expired.statusCode,409,expired.body);
  assert.equal(expired.json().error.code,'LOCAL_CONTEXT_EXPIRED');
  assert.equal(providerRequests.length,0);
  const proposalAdmin = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-proposal-admin', displayName: 'Brain Proposal Admin', password: 'Test-brain-proposal-admin-55', role: 'admin',
  } });
  assert.equal(proposalAdmin.statusCode, 201, JSON.stringify(proposalAdmin.json()));
  const proposalAdminLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-proposal-admin', password: 'Test-brain-proposal-admin-55',
  } });
  assert.equal(proposalAdminLogin.statusCode, 200);
  const proposalAdminCookie = (Array.isArray(proposalAdminLogin.headers['set-cookie'])
    ? proposalAdminLogin.headers['set-cookie'] : [proposalAdminLogin.headers['set-cookie']])
    .filter(Boolean).map((value) => String(value).split(';')[0]).join('; ');
  const proposalAdminHeaders = { cookie: proposalAdminCookie, 'x-csrf-token': proposalAdminLogin.json().csrfToken };
  const assistAsProposalAdmin = (message) => app.rawInject({
    method: 'POST', url: '/api/v1/brain/assist', headers: proposalAdminHeaders, payload: { message, locale: 'en' },
  });
  const created = await app.inject({
    method: 'POST', url: '/api/v1/products',
    payload: { sku: 'AI-BARCODE-01', name: 'AI label test', category: 'Test', uom: 'pcs', reorderPoint: '0', barcode: 'MFG-001' },
  });
  assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
  const product = created.json();
  assert.equal(product.internalBarcode, null);
  const capacityBin = await app.inject({ method: 'POST', url: '/api/v1/locations', payload: {
    code: 'AI-CAPACITY-BIN', name: 'AI capacity test bin', kind: 'storage', capacityCm3: 1_000,
  } });
  assert.equal(capacityBin.statusCode, 201, JSON.stringify(capacityBin.json()));
  const secondWarehouse = await app.inject({ method: 'POST', url: '/api/v1/warehouses', payload: {
    code: 'WH-NORTH', name: 'North warehouse', timezone: 'Europe/Berlin',
  } });
  assert.equal(secondWarehouse.statusCode, 201, JSON.stringify(secondWarehouse.json()));
  const secondCapacityBin = await app.inject({ method: 'POST', url: '/api/v1/locations', payload: {
    warehouseId: secondWarehouse.json().id, code: 'AI-NORTH-CAPACITY-BIN', name: 'North capacity bin', kind: 'storage', capacityCm3: 1_500,
  } });
  assert.equal(secondCapacityBin.statusCode, 201, JSON.stringify(secondCapacityBin.json()));
  const secondReceivingLocation = await app.inject({ method: 'POST', url: '/api/v1/locations', payload: {
    warehouseId: secondWarehouse.json().id, code: 'AI-NORTH-RECEIVING', name: 'North receiving', kind: 'receiving',
  } });
  assert.equal(secondReceivingLocation.statusCode, 201, JSON.stringify(secondReceivingLocation.json()));
  const secondShippingLocation = await app.inject({ method: 'POST', url: '/api/v1/locations', payload: {
    warehouseId: secondWarehouse.json().id, code: 'AI-NORTH-SHIPPING', name: 'North shipping', kind: 'shipping',
  } });
  assert.equal(secondShippingLocation.statusCode, 201, JSON.stringify(secondShippingLocation.json()));

  const proposalResponse = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Generate an internal barcode for SKU AI-BARCODE-01', locale: 'en' },
  });
  assert.equal(proposalResponse.statusCode, 200, JSON.stringify(proposalResponse.json()));
  const proposal = proposalResponse.json().internalBarcodeProposal;
  assert.equal(proposalResponse.json().usedTools.includes('product.propose_internal_barcode'), true);
  assert.equal(proposal.productId, product.id);
  assert.equal(proposal.expectedVersion, product.version);
  assert.match(proposal.internalBarcode, /^SQ-[0-9A-F]{16}$/);
  assert.equal(proposal.currentInternalBarcode, null);
  assert.equal(providerRequests[0].tools[0].function.name, 'product.propose_internal_barcode');

  const db = new DatabaseSync(app.dbPath);
  try {
    assert.equal(db.prepare('SELECT internal_barcode FROM products WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, product.id).internal_barcode, null);
  } finally { db.close(); }

  const saved = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${product.id}`,
    payload: { version: proposal.expectedVersion, internalBarcode: proposal.internalBarcode },
  });
  assert.equal(saved.statusCode, 200, JSON.stringify(saved.json()));
  assert.equal(saved.json().barcode, 'MFG-001');
  assert.equal(saved.json().internalBarcode, proposal.internalBarcode);
  assert.equal(saved.json().version, proposal.expectedVersion + 1);

  const lookupStart = providerRequests.length;
  const barcodeLookup = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: `Find the product with barcode ${proposal.internalBarcode}`, locale: 'en' },
  });
  assert.equal(barcodeLookup.statusCode, 200, JSON.stringify(barcodeLookup.json()));
  assert.equal(barcodeLookup.json().answer, 'Found AI-BARCODE-01.');
  assert.equal(barcodeLookup.json().usedTools.includes('products.search'), true);
  assert.ok(providerRequests.slice(lookupStart).some((request) => request.messages.some((message) => message.role === 'tool'
    && message.content.includes('AI-BARCODE-01'))));

  const traceStart = providerRequests.length;
  const traceResponse = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Show the lot trace for SKU MOSS-001 and lot LEGACY-UNTRACKED.', locale: 'en' },
  });
  assert.equal(traceResponse.statusCode, 200, JSON.stringify(traceResponse.json()));
  assert.equal(traceResponse.json().usedTools.includes('inventory.trace'), true);
  const traceRequest = providerRequests.slice(traceStart).flatMap((request) => request.messages)
    .find((message) => message.role === 'tool');
  assert.ok(traceRequest);
  const traceForModel = JSON.parse(traceRequest.content);
  assert.equal(traceForModel.product.sku, 'MOSS-001');
  assert.equal(traceForModel.lot.lotCode, 'LEGACY-UNTRACKED');
  assert.ok(traceForModel.totalEvents > 0);
  assert.ok(traceForModel.stockTotals.onHand);
  assert.equal(JSON.stringify(traceForModel).includes('customerName'), false);
  assert.equal(JSON.stringify(traceForModel).includes('supplierName'), false);
  assert.equal(JSON.stringify(traceForModel).includes('reference'), false);
  assert.equal(JSON.stringify(traceForModel).includes('reason'), false);

  const movementReport = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Show today\'s movement report.', locale: 'en' },
  });
  assert.equal(movementReport.statusCode, 200, JSON.stringify(movementReport.json()));
  assert.equal(movementReport.json().usedTools.includes('reports.movements'), true);
  const movementRequest = providerRequests.flatMap((request) => request.messages)
    .filter((message) => message.role === 'tool').at(-1);
  assert.ok(movementRequest);
  const movementForModel = JSON.parse(movementRequest.content);
  assert.match(movementForModel.fromUtc, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(movementForModel.fromUtc, movementForModel.toUtc);
  assert.ok(Array.isArray(movementForModel.byMovementTypeAndUnit));
  assert.ok(movementForModel.byMovementTypeAndUnit.length > 0);
  assert.ok(movementForModel.dailyRowsAvailable >= movementForModel.recentDailyTotals.length);
  assert.equal(JSON.stringify(movementForModel).includes('customerName'), false);
  assert.equal(JSON.stringify(movementForModel).includes('supplierName'), false);
  assert.equal(JSON.stringify(movementForModel).includes('reference'), false);
  assert.equal(JSON.stringify(movementForModel).includes('reason'), false);

  const capacityStart = providerRequests.length;
  const capacityReport = await assistAsProposalAdmin('Show the capacity report for warehouse WH-MAIN.');
  assert.equal(capacityReport.statusCode, 200, JSON.stringify(capacityReport.json()));
  assert.equal(capacityReport.json().usedTools.includes('reports.capacity'), true);
  const capacityToolResult = providerRequests.slice(capacityStart).flatMap((request) => request.messages)
    .find((message) => message.role === 'tool');
  assert.ok(capacityToolResult);
  const capacityForModel = JSON.parse(capacityToolResult.content);
  assert.equal(capacityForModel.warehouse, 'WH-MAIN');
  assert.ok(capacityForModel.summary.locationCount >= 1);
  assert.ok(capacityForModel.locations.length <= 12);
  assert.equal(capacityForModel.hasMore, capacityForModel.summary.locationCount > capacityForModel.locations.length);
  const capacityBinResult = capacityForModel.locations.find((location) => location.location === 'AI-CAPACITY-BIN');
  assert.ok(capacityBinResult);
  assert.equal(capacityBinResult.capacityCm3, '1000');
  assert.equal(capacityBinResult.knownOccupiedCm3, '0');
  assert.equal(capacityBinResult.status, 'complete');
  assert.equal(JSON.stringify(capacityForModel).includes('locationId'), false);
  assert.equal(JSON.stringify(capacityForModel).includes('warehouseId'), false);

  const purchaseSupplier = await post(app, '/api/v1/suppliers', { name: 'AI status supplier', email: 'private@example.test' }, 'ai-status-supplier');
  assert.equal(purchaseSupplier.statusCode, 201, JSON.stringify(purchaseSupplier.json()));
  const mainPurchaseOrder = await post(app, '/api/v1/purchase-orders', {
    supplierId: purchaseSupplier.json().id, warehouseId: 'warehouse-main', lines: [{ sku: 'MOSS-001', quantity: '4' }],
  }, 'ai-status-main-po');
  assert.equal(mainPurchaseOrder.statusCode, 201, JSON.stringify(mainPurchaseOrder.json()));
  const northPurchaseOrder = await post(app, '/api/v1/purchase-orders', {
    supplierId: purchaseSupplier.json().id, warehouseId: secondWarehouse.json().id, lines: [{ sku: 'MOSS-001', quantity: '7' }],
  }, 'ai-status-north-po');
  assert.equal(northPurchaseOrder.statusCode, 201, JSON.stringify(northPurchaseOrder.json()));
  for (let index = 0; index < 8; index += 1) {
    const additionalOrder = await post(app, '/api/v1/purchase-orders', {
      supplierId: purchaseSupplier.json().id, warehouseId: 'warehouse-main', lines: [{ sku: 'MOSS-001', quantity: '1' }],
    }, `ai-status-additional-po-${index}`);
    assert.equal(additionalOrder.statusCode, 201, JSON.stringify(additionalOrder.json()));
  }
  const mainSalesOrder = await post(app, '/api/v1/orders', {
    customerName: 'AI visible order status customer', warehouseId: 'warehouse-main', lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'ai-status-sales-main');
  assert.equal(mainSalesOrder.statusCode, 201, JSON.stringify(mainSalesOrder.json()));
  const northSalesOrder = await post(app, '/api/v1/orders', {
    customerName: 'AI hidden order status customer', warehouseId: secondWarehouse.json().id,
    allowBackorder: true, lines: [{ sku: 'MOSS-001', quantity: '1' }],
  }, 'ai-status-sales-north');
  assert.equal(northSalesOrder.statusCode, 201, JSON.stringify(northSalesOrder.json()));

  const purchaseOrderStatus = await assistAsProposalAdmin(`Show purchase order status for ${mainPurchaseOrder.json().orderNumber}.`);
  assert.equal(purchaseOrderStatus.statusCode, 200, JSON.stringify(purchaseOrderStatus.json()));
  assert.equal(purchaseOrderStatus.json().usedTools.includes('procurement.purchase_orders'), true,
    `${JSON.stringify(purchaseOrderStatus.json())}; tools=${JSON.stringify(providerRequests.at(-1)?.tools?.map((tool) => tool.function?.name))}`);
  const purchaseOrderToolResult = providerRequests.flatMap((request) => request.messages)
    .filter((message) => message.role === 'tool').at(-1);
  assert.ok(purchaseOrderToolResult);
  const purchaseOrderForModel = JSON.parse(purchaseOrderToolResult.content);
  assert.equal(purchaseOrderForModel.matchedOrders, 1);
  assert.equal(purchaseOrderForModel.orders[0].orderNumber, mainPurchaseOrder.json().orderNumber);
  assert.equal(purchaseOrderForModel.orders[0].warehouse, 'WH-MAIN');
  assert.equal(purchaseOrderForModel.orders[0].lines[0].sku, 'MOSS-001');
  assert.equal(purchaseOrderForModel.orders[0].lines[0].ordered, '4');
  assert.equal(purchaseOrderForModel.orders[0].lines[0].outstanding, '4');
  assert.equal(JSON.stringify(purchaseOrderForModel).includes('supplierId'), false);
  assert.equal(JSON.stringify(purchaseOrderForModel).includes('warehouseId'), false);
  assert.equal(JSON.stringify(purchaseOrderForModel).includes('productId'), false);
  assert.equal(JSON.stringify(purchaseOrderForModel).includes('private@example.test'), false);

  const invalidPurchaseOrderArguments = await assistAsProposalAdmin('Show purchase order status with invalid purchase order arguments.');
  assert.equal(invalidPurchaseOrderArguments.statusCode, 422);
  assert.equal(invalidPurchaseOrderArguments.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');

  const testPass = 'AI-capacity-reader-42';
  const capacityReader = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'ai-capacity-reader', displayName: 'AI Capacity Reader', password: testPass, role: 'operator',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
  } });
  assert.equal(capacityReader.statusCode, 201, JSON.stringify(capacityReader.json()));
  const capacityReaderLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'ai-capacity-reader', password: testPass,
  } });
  assert.equal(capacityReaderLogin.statusCode, 200);
  const capacityReaderHeaders = {
    cookie: String(capacityReaderLogin.headers['set-cookie']).split(';')[0],
    'x-csrf-token': capacityReaderLogin.json().csrfToken,
  };
  const salesOrderStatus = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: capacityReaderHeaders,
    payload: { message: `Show order status for ${mainSalesOrder.json().orderNumber}.`, locale: 'en' } });
  assert.equal(salesOrderStatus.statusCode, 200, JSON.stringify(salesOrderStatus.json()));
  assert.equal(salesOrderStatus.json().usedTools.includes('orders.status'), true);
  const salesOrderStatusTool = providerRequests.flatMap((request) => request.messages)
    .filter((message) => message.role === 'tool').at(-1);
  assert.ok(salesOrderStatusTool);
  const salesOrderForModel = JSON.parse(salesOrderStatusTool.content);
  assert.equal(salesOrderForModel.matchedOrders, 1);
  assert.equal(salesOrderForModel.order.orderNumber, mainSalesOrder.json().orderNumber);
  assert.equal(salesOrderForModel.order.status, 'reserved');
  assert.equal(salesOrderForModel.order.warehouse, 'WH-MAIN');
  assert.equal(salesOrderForModel.order.lines[0].requested, '1');
  assert.equal(salesOrderForModel.order.lines[0].reserved, '1');
  assert.equal(JSON.stringify(salesOrderForModel).includes('warehouseId'), false);
  assert.equal(JSON.stringify(salesOrderForModel).includes('customerName'), false);
  assert.equal(JSON.stringify(salesOrderForModel).includes('unitPriceMinor'), false);
  assert.ok(JSON.stringify(salesOrderForModel).length < 4_000);

  const invalidSalesOrderArguments = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: capacityReaderHeaders,
    payload: { message: `Show order status for ${mainSalesOrder.json().orderNumber}; invalid order lookup.`, locale: 'en' } });
  assert.equal(invalidSalesOrderArguments.statusCode, 422);
  assert.equal(invalidSalesOrderArguments.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');

  const hiddenSalesOrderStatus = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: capacityReaderHeaders,
    payload: { message: `Show order status for ${northSalesOrder.json().orderNumber}.`, locale: 'en' } });
  assert.equal(hiddenSalesOrderStatus.statusCode, 200, JSON.stringify(hiddenSalesOrderStatus.json()));
  const hiddenSalesOrderTool = providerRequests.flatMap((request) => request.messages)
    .filter((message) => message.role === 'tool').at(-1);
  assert.ok(hiddenSalesOrderTool);
  assert.deepEqual(JSON.parse(hiddenSalesOrderTool.content), { matchedOrders: 0, order: null });

  const noWarehouseReader = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'ai-no-warehouse-order-reader', displayName: 'No Warehouse Order Reader', password: 'Test-no-warehouse-order-reader-55',
    role: 'viewer', warehouseGrants: [],
  } });
  assert.equal(noWarehouseReader.statusCode, 201, JSON.stringify(noWarehouseReader.json()));
  const noWarehouseReaderLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'ai-no-warehouse-order-reader', password: 'Test-no-warehouse-order-reader-55',
  } });
  assert.equal(noWarehouseReaderLogin.statusCode, 200);
  const noWarehouseReaderHeaders = {
    cookie: String(noWarehouseReaderLogin.headers['set-cookie']).split(';')[0],
    'x-csrf-token': noWarehouseReaderLogin.json().csrfToken,
  };
  const noWarehouseOrderStatus = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: noWarehouseReaderHeaders,
    payload: { message: `Show order status for ${mainSalesOrder.json().orderNumber}.`, locale: 'en' } });
  assert.equal(noWarehouseOrderStatus.statusCode, 200, JSON.stringify(noWarehouseOrderStatus.json()));
  const noWarehouseOrderTool = providerRequests.flatMap((request) => request.messages)
    .filter((message) => message.role === 'tool').at(-1);
  assert.ok(noWarehouseOrderTool);
  assert.deepEqual(JSON.parse(noWarehouseOrderTool.content), { matchedOrders: 0, order: null });

  const purchaseOrdersForReader = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: capacityReaderHeaders,
    payload: { message: 'List purchase order status in the warehouses I can view.', locale: 'en' } });
  assert.equal(purchaseOrdersForReader.statusCode, 200, JSON.stringify(purchaseOrdersForReader.json()));
  assert.equal(purchaseOrdersForReader.json().usedTools.includes('procurement.purchase_orders'), true);
  const readerPoTool = providerRequests.flatMap((request) => request.messages).filter((message) => message.role === 'tool').at(-1);
  assert.ok(readerPoTool);
  const readerPos = JSON.parse(readerPoTool.content);
  assert.ok(readerPos.orders.length > 0);
  assert.equal(readerPos.orders.every((order) => order.warehouse === 'WH-MAIN'), true);
  assert.equal(readerPos.orders.some((order) => order.orderNumber === northPurchaseOrder.json().orderNumber), false);
  assert.equal(readerPos.matchedOrders, 9);
  assert.equal(readerPos.orders.length, 4);
  assert.equal(readerPos.orders.every((order) => order.lines.length <= 3), true);
  assert.equal(readerPos.hasMoreOrders, true);
  assert.ok(JSON.stringify(readerPos).length < 4_000);

  const inaccessiblePurchaseOrderWarehouse = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: capacityReaderHeaders,
    payload: { message: 'Show purchase order status for warehouse WH-NORTH.', locale: 'en' } });
  assert.equal(inaccessiblePurchaseOrderWarehouse.statusCode, 403);
  assert.equal(inaccessiblePurchaseOrderWarehouse.json().error.code, 'WAREHOUSE_ACCESS_DENIED');
  const beforeSales = providerRequests.length;
  const askSales = message => app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: capacityReaderHeaders,
    payload: { message, locale: 'en' } });
  const deniedSales = await askSales('Shipment values today warehouse WH-NORTH');
  assert.equal(deniedSales.statusCode,403,deniedSales.body);
  assert.equal(deniedSales.json().error.code,'WAREHOUSE_ACCESS_DENIED');
  const scopedSales = await askSales('Shipment values today warehouse WH-MAIN');
  assert.equal(scopedSales.statusCode,200,scopedSales.body);
  assert.equal(scopedSales.json().providerId,'squirrel-local');
  assert.equal(providerRequests.length,beforeSales);
  const scopedCapacityStart = providerRequests.length;
  const scopedCapacityResponse = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: capacityReaderHeaders,
    payload: { message: 'Show the capacity report.', locale: 'en' } });
  assert.equal(scopedCapacityResponse.statusCode, 200, JSON.stringify(scopedCapacityResponse.json()));
  assert.equal(scopedCapacityResponse.json().usedTools.includes('reports.capacity'), true);
  const scopedCapacityTool = providerRequests.slice(scopedCapacityStart).flatMap((request) => request.messages)
    .find((message) => message.role === 'tool');
  assert.ok(scopedCapacityTool);
  const scopedCapacityForModel = JSON.parse(scopedCapacityTool.content);
  assert.equal(scopedCapacityForModel.summary.locationCount, 1);
  assert.deepEqual(scopedCapacityForModel.locations.map((location) => location.location), ['AI-CAPACITY-BIN']);
  assert.equal(JSON.stringify(scopedCapacityForModel).includes('AI-NORTH-CAPACITY-BIN'), false);

  const invalidCapacityArguments = await assistAsProposalAdmin('Show invalid capacity report arguments.');
  assert.equal(invalidCapacityArguments.statusCode, 422);
  assert.equal(invalidCapacityArguments.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');
  const inaccessibleCapacityWarehouse = await assistAsProposalAdmin('Show capacity report for unavailable warehouse WH-UNKNOWN.');
  assert.equal(inaccessibleCapacityWarehouse.statusCode, 403);
  assert.equal(inaccessibleCapacityWarehouse.json().error.code, 'WAREHOUSE_ACCESS_DENIED');
  const readerCapacityWarehouse = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: capacityReaderHeaders,
    payload: { message: 'Show capacity report for unavailable warehouse WH-NORTH.', locale: 'en' } });
  assert.equal(readerCapacityWarehouse.statusCode, 403);
  assert.equal(readerCapacityWarehouse.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const replenishmentStart = providerRequests.length;
  const replenishment = await assistAsProposalAdmin('List the largest replenishment suggestions.');
  assert.equal(replenishment.statusCode, 200, JSON.stringify(replenishment.json()));
  assert.equal(replenishment.json().usedTools.includes('inventory.replenishment'), true);
  const replenishmentToolResult = providerRequests.slice(replenishmentStart).flatMap((request) => request.messages)
    .find((message) => message.role === 'tool');
  assert.ok(replenishmentToolResult);
  const replenishmentForModel = JSON.parse(replenishmentToolResult.content);
  assert.ok(Number.isInteger(replenishmentForModel.totalSuggestions));
  assert.ok(Array.isArray(replenishmentForModel.items));
  assert.ok(replenishmentForModel.items.length <= 12);
  assert.equal(replenishmentForModel.hasMore, replenishmentForModel.totalSuggestions > 12);
  assert.equal(JSON.stringify(replenishmentForModel).includes('productId'), false);
  assert.equal(JSON.stringify(replenishmentForModel).includes('supplierId'), false);
  assert.equal(JSON.stringify(replenishmentForModel).includes('supplierSku'), false);
  assert.ok(replenishmentForModel.items.every((item) => typeof item.safetyStock === 'string' && typeof item.targetQuantity === 'string'));

  const invalidTrace = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Show invalid trace for SKU MOSS-001 and lot LEGACY-UNTRACKED.', locale: 'en' },
  });
  assert.equal(invalidTrace.statusCode, 422);
  assert.equal(invalidTrace.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');

  const invalidMovement = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Show invalid movement report.', locale: 'en' },
  });
  assert.equal(invalidMovement.statusCode, 422);
  assert.equal(invalidMovement.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');

  const userProposalStart = providerRequests.length;
  const userProposalResponse = await assistAsProposalAdmin('Create a user account with username ai-created-user, display name AI Created User, role operator, and edit access for WH-MAIN.');
  assert.equal(userProposalResponse.statusCode, 200, JSON.stringify(userProposalResponse.json()));
  const userDraft = userProposalResponse.json().userCreateProposal;
  assert.equal(userProposalResponse.json().usedTools.includes('users.propose_create'), true);
  assert.equal(userDraft.username, 'ai-created-user');
  assert.equal(userDraft.displayName, 'AI Created User');
  assert.equal(userDraft.role, 'operator');
  assert.deepEqual(userDraft.warehouseGrants.map(({ warehouseId, warehouseCode, accessLevel }) => ({ warehouseId, warehouseCode, accessLevel })), [
    { warehouseId: 'warehouse-main', warehouseCode: 'WH-MAIN', accessLevel: 'edit' },
  ]);
  const userProposalProviderRequest = providerRequests[userProposalStart];
  assert.equal(userProposalProviderRequest.tools[0].function.name, 'users.propose_create');
  assert.equal(userProposalProviderRequest.tools[0].function.parameters.properties.password, undefined);
  const userDb = new DatabaseSync(app.dbPath);
  try {
    assert.equal(userDb.prepare('SELECT id FROM user_accounts WHERE tenant_id = ? AND username_key = ?')
      .get(DEMO_TENANT_ID, 'ai-created-user'), undefined);
    const userProposalAudit = userDb.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND action = 'brain.assist'
      AND details_json LIKE '%users.create%' ORDER BY created_at DESC LIMIT 1`).get(DEMO_TENANT_ID);
    assert.ok(userProposalAudit);
    assert.equal(JSON.parse(userProposalAudit.details_json).proposalHash, undefined);
  } finally { userDb.close(); }

  const locallyEnteredPassword = 'Test-local-user-create-pass-48';
  const createdAiUser = await app.rawInject({
    method: 'POST', url: '/api/v1/users', headers: { ...proposalAdminHeaders, 'idempotency-key': 'ai-user-create-local' },
    payload: {
      username: userDraft.username, displayName: userDraft.displayName, password: locallyEnteredPassword, role: userDraft.role,
      warehouseGrants: userDraft.warehouseGrants.map(({ warehouseId, accessLevel }) => ({ warehouseId, accessLevel })),
    },
  });
  assert.equal(createdAiUser.statusCode, 201, JSON.stringify(createdAiUser.json()));
  const aiUserLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: userDraft.username, password: locallyEnteredPassword },
  });
  assert.equal(aiUserLogin.statusCode, 200);
  assert.equal(JSON.stringify(providerRequests).includes(locallyEnteredPassword), false);

  const duplicateUserProposal = await assistAsProposalAdmin('Create a user account with username ai-created-user, display name AI Created User, role operator, and edit access for WH-MAIN.');
  assert.equal(duplicateUserProposal.statusCode, 409);
  assert.equal(duplicateUserProposal.json().error.code, 'USERNAME_TAKEN');

  const invalidUserWarehouse = await assistAsProposalAdmin('Create a user account with an invalid warehouse code.');
  assert.equal(invalidUserWarehouse.statusCode, 404);
  assert.equal(invalidUserWarehouse.json().error.code, 'WAREHOUSE_NOT_FOUND');

  const rejectedUserPasswordArgument = await assistAsProposalAdmin('Create a user account with a password argument.');
  assert.equal(rejectedUserPasswordArgument.statusCode, 422);
  assert.equal(rejectedUserPasswordArgument.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');

  const productCreateResponse = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Create a product with SKU AI-CREATED-01, name AI created item, category Test, unit pcs, reorder point 2, safety stock 0 and tags fragile and keep dry.', locale: 'en' },
  });
  assert.equal(productCreateResponse.statusCode, 200, JSON.stringify(productCreateResponse.json()));
  const productDraft = productCreateResponse.json().productCreateProposal;
  assert.deepEqual(productDraft, { sku: 'AI-CREATED-01', name: 'AI created item', category: 'Test', uom: 'pcs', reorderPoint: '2', safetyStock: '0', trackingMode: 'lot', rotationPolicy: 'fefo', tags: ['fragile', 'keep dry'] });
  assert.equal(productCreateResponse.json().usedTools.includes('product.propose_create'), true);
  const dbBeforeProductSave = new DatabaseSync(app.dbPath);
  try {
    assert.equal(dbBeforeProductSave.prepare('SELECT id FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'AI-CREATED-01'), undefined);
  } finally { dbBeforeProductSave.close(); }
  const createdFromDraft = await app.inject({ method: 'POST', url: '/api/v1/products', payload: productDraft });
  assert.equal(createdFromDraft.statusCode, 201, JSON.stringify(createdFromDraft.json()));
  assert.equal(createdFromDraft.json().sku, 'AI-CREATED-01');
  assert.equal(createdFromDraft.json().trackingMode, 'lot');
  assert.deepEqual(createdFromDraft.json().tags, ['fragile', 'keep dry']);

  const duplicateProductDraft = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Create a product with SKU AI-CREATED-01, name AI created item, category Test, unit pcs, and reorder point 2.', locale: 'en' },
  });
  assert.equal(duplicateProductDraft.statusCode, 409);
  assert.equal(duplicateProductDraft.json().error.code, 'SKU_TAKEN');

  const productUpdateResponse = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Ändere den Namen des Artikels mit SKU AI-CREATED-01 auf AI renamed item.', locale: 'de' },
  });
  assert.equal(productUpdateResponse.statusCode, 200, JSON.stringify(productUpdateResponse.json()));
  const updateDraft = productUpdateResponse.json().productUpdateProposal;
  assert.deepEqual(updateDraft, {
    productId: createdFromDraft.json().id,
    sku: 'AI-CREATED-01',
    expectedVersion: 1,
    current: { name: 'AI created item', category: 'Test', reorderPoint: '2', safetyStock: '0', rotationPolicy: 'fefo' },
    changes: { name: 'AI renamed item' },
  });
  assert.equal(productUpdateResponse.json().usedTools.includes('product.propose_update'), true);
  const dbBeforeProductUpdate = new DatabaseSync(app.dbPath);
  try {
    const unchanged = dbBeforeProductUpdate.prepare('SELECT name, version FROM products WHERE tenant_id = ? AND sku = ?')
      .get(DEMO_TENANT_ID, 'AI-CREATED-01');
    assert.equal(unchanged.name, 'AI created item');
    assert.equal(unchanged.version, 1);
  } finally { dbBeforeProductUpdate.close(); }
  const savedProductUpdate = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${encodeURIComponent(updateDraft.productId)}`,
    payload: { version: updateDraft.expectedVersion, ...updateDraft.changes },
  });
  assert.equal(savedProductUpdate.statusCode, 200, JSON.stringify(savedProductUpdate.json()));
  assert.equal(savedProductUpdate.json().name, 'AI renamed item');
  assert.equal(savedProductUpdate.json().version, 2);

  const productTagsProposal = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Change the tags for product SKU AI-CREATED-01 to radioactive and set its lot rotation policy to LIFO.', locale: 'en' },
  });
  assert.equal(productTagsProposal.statusCode, 200, JSON.stringify(productTagsProposal.json()));
  assert.deepEqual(productTagsProposal.json().productUpdateProposal.current.tags, ['fragile', 'keep dry']);
  assert.deepEqual(productTagsProposal.json().productUpdateProposal.changes.tags, ['radioactive']);
  assert.equal(productTagsProposal.json().productUpdateProposal.current.rotationPolicy, 'fefo');
  assert.equal(productTagsProposal.json().productUpdateProposal.changes.rotationPolicy, 'lifo');
  const savedProductTags = await app.inject({
    method: 'PATCH', url: `/api/v1/products/${encodeURIComponent(createdFromDraft.json().id)}`,
    payload: {
      version: productTagsProposal.json().productUpdateProposal.expectedVersion,
      ...productTagsProposal.json().productUpdateProposal.changes,
    },
  });
  assert.equal(savedProductTags.statusCode, 200, JSON.stringify(savedProductTags.json()));
  assert.deepEqual(savedProductTags.json().tags, ['radioactive']);
  assert.equal(savedProductTags.json().rotationPolicy, 'lifo');

  const productSafetyStockProposal = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Set safety stock to 1.25 for product SKU AI-CREATED-01.', locale: 'en' },
  });
  assert.equal(productSafetyStockProposal.statusCode, 200, JSON.stringify(productSafetyStockProposal.json()));
  assert.equal(productSafetyStockProposal.json().productUpdateProposal.current.safetyStock, '0');
  assert.deepEqual(productSafetyStockProposal.json().productUpdateProposal.changes, { safetyStock: '1.25' });
  const savedProductSafetyStock = await app.inject({
    method: 'PATCH', url: '/api/v1/products/' + encodeURIComponent(createdFromDraft.json().id),
    payload: {
      version: productSafetyStockProposal.json().productUpdateProposal.expectedVersion,
      ...productSafetyStockProposal.json().productUpdateProposal.changes,
    },
  });
  assert.equal(savedProductSafetyStock.statusCode, 200, JSON.stringify(savedProductSafetyStock.json()));
  assert.equal(savedProductSafetyStock.json().safetyStock, '1.25');

  const duplicateProposal = await app.inject({
    method: 'POST', url: '/api/v1/brain/assist',
    payload: { message: 'Create an internal barcode for the product with SKU AI-BARCODE-01', locale: 'en' },
  });
  assert.equal(duplicateProposal.statusCode, 409);
  assert.equal(duplicateProposal.json().error.code, 'PRODUCT_INTERNAL_BARCODE_EXISTS');

  const viewerCreated = await app.inject({
    method: 'POST', url: '/api/v1/users',
    payload: { username: 'ai-barcode-viewer', displayName: 'Barcode Viewer', password: 'Ai-viewer-pass-44', role: 'viewer',
      warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }] },
  });
  assert.equal(viewerCreated.statusCode, 201, JSON.stringify(viewerCreated.json()));
  const viewerLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'ai-barcode-viewer', password: 'Ai-viewer-pass-44' },
  });
  assert.equal(viewerLogin.statusCode, 200);
  const viewerRequestStart = providerRequests.length;
  const viewerResponse = await app.rawInject({
    method: 'POST', url: '/api/v1/brain/assist',
    headers: { cookie: String(viewerLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': viewerLogin.json().csrfToken },
    payload: { message: 'Generate an internal barcode for SKU AI-BARCODE-01', locale: 'en' },
  });
  assert.equal(viewerResponse.statusCode, 200, JSON.stringify(viewerResponse.json()));
  assert.equal(viewerResponse.json().internalBarcodeProposal, undefined);
  assert.equal(viewerResponse.json().productCreateProposal, undefined);
  assert.equal(viewerResponse.json().productUpdateProposal, undefined);
  assert.equal(providerRequests.slice(viewerRequestStart).some((request) => (request.tools ?? []).some((tool) =>
    ['product.propose_internal_barcode', 'product.propose_create', 'product.propose_update'].includes(tool.function?.name))), false);
  const viewerUserCreateStart = providerRequests.length;
  const viewerUserCreate = await app.rawInject({
    method: 'POST', url: '/api/v1/brain/assist',
    headers: { cookie: String(viewerLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': viewerLogin.json().csrfToken },
    payload: { message: 'Create a user account with username forbidden-user, display name Forbidden User, role viewer and no warehouse access.', locale: 'en' },
  });
  assert.equal(viewerUserCreate.statusCode, 200, JSON.stringify(viewerUserCreate.json()));
  assert.equal(viewerUserCreate.json().userCreateProposal, undefined);
  assert.equal(providerRequests.slice(viewerUserCreateStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'users.propose_create')), false);

  const unassignedViewer = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'ai-trace-viewer', displayName: 'Trace Viewer', password: 'Ai-trace-pass-44', role: 'viewer',
  } });
  assert.equal(unassignedViewer.statusCode, 201, JSON.stringify(unassignedViewer.json()));
  const unassignedLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login', payload: { username: 'ai-trace-viewer', password: 'Ai-trace-pass-44' },
  });
  assert.equal(unassignedLogin.statusCode, 200);
  const unassignedTrace = await app.rawInject({
    method: 'POST', url: '/api/v1/brain/assist',
    headers: { cookie: String(unassignedLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': unassignedLogin.json().csrfToken },
    payload: { message: 'Show the lot trace for SKU MOSS-001 and lot LEGACY-UNTRACKED.', locale: 'en' },
  });
  assert.equal(unassignedTrace.statusCode, 404);
  assert.equal(unassignedTrace.json().error.code, 'RECALL_TRACE_NOT_FOUND');

  const unassignedMovement = await app.rawInject({
    method: 'POST', url: '/api/v1/brain/assist',
    headers: { cookie: String(unassignedLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': unassignedLogin.json().csrfToken },
    payload: { message: 'Show today\'s movement report for warehouse WH-MAIN.', locale: 'en' },
  });
  assert.equal(unassignedMovement.statusCode, 403);
  assert.equal(unassignedMovement.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const unassignedReplenishment = await app.rawInject({
    method: 'POST', url: '/api/v1/brain/assist',
    headers: { cookie: String(unassignedLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': unassignedLogin.json().csrfToken },
    payload: { message: 'List replenishment suggestions.', locale: 'en' },
  });
  assert.equal(unassignedReplenishment.statusCode, 200, JSON.stringify(unassignedReplenishment.json()));
  const unassignedReplenishmentToolResult = providerRequests.flatMap((request) => request.messages)
    .filter((message) => message.role === 'tool').at(-1);
  assert.deepEqual(JSON.parse(unassignedReplenishmentToolResult.content), { totalSuggestions: 0, items: [], hasMore: false });
});

test('Squirrel Brain order proposals stay unsaved, exact and warehouse-scoped until explicit confirmation', async (t) => {
  const envKeys = ['SQUIRREL_AI_PROVIDER', 'SQUIRREL_AI_BASE_URL', 'SQUIRREL_AI_MODEL', 'SQUIRREL_AI_REMOTE_ENABLED'];
  const previousEnvironment = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.SQUIRREL_AI_PROVIDER = 'openai-compatible';
  process.env.SQUIRREL_AI_BASE_URL = 'http://127.0.0.1:1234/v1';
  process.env.SQUIRREL_AI_MODEL = 'test-model';
  process.env.SQUIRREL_AI_REMOTE_ENABLED = 'false';
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const providerRequests = [];
  let orderToolArguments = { customerName: 'AI Order Shop', warehouseCode: 'WH-MAIN', lines: [{ sku: 'MOSS-001', quantity: '2' }] };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(String(init.body));
    providerRequests.push(body);
    const toolName = (body.tools ?? []).map((tool) => tool.function?.name).find((name) => name === 'orders.propose_create');
    const payload = toolName ? { choices: [{ message: { content: null, tool_calls: [{
      id: `test-order-call-${providerRequests.length}`, type: 'function',
      function: { name: toolName, arguments: JSON.stringify(orderToolArguments) },
    }] } }] } : { choices: [{ message: { content: 'I can help with Squirrel navigation.', tool_calls: [] } }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const app = await createApp(t);
  const customerResponse = await post(app, '/api/v1/customers', { name: 'AI Order Shop' }, 'brain-order-customer');
  assert.equal(customerResponse.statusCode, 201, JSON.stringify(customerResponse.json()));
  const customer = customerResponse.json();
  const operatorCreated = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-order-operator', displayName: 'Order Operator', password: 'Test-brain-order-pass-55', role: 'operator',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
  } });
  assert.equal(operatorCreated.statusCode, 201, JSON.stringify(operatorCreated.json()));
  const operatorLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-order-operator', password: 'Test-brain-order-pass-55',
  } });
  assert.equal(operatorLogin.statusCode, 200);
  const operatorHeaders = {
    cookie: String(operatorLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': operatorLogin.json().csrfToken,
  };
  const assistAsOperator = (message) => app.rawInject({
    method: 'POST', url: '/api/v1/brain/assist', headers: operatorHeaders, payload: { message, locale: 'en' },
  });
  const prompt = 'Create a customer order for AI Order Shop in warehouse WH-MAIN with 2 MOSS-001.';

  const navigationStart = providerRequests.length;
  const orderNavigation = await assistAsOperator('Where is the new order screen?');
  assert.equal(orderNavigation.statusCode, 200, JSON.stringify(orderNavigation.json()));
  assert.equal(orderNavigation.json().orderCreateProposal, undefined);
  assert.equal(providerRequests.slice(navigationStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'orders.propose_create')), false);

  const proposalStart = providerRequests.length;
  const proposalResponse = await assistAsOperator(prompt);
  assert.equal(proposalResponse.statusCode, 200, JSON.stringify(proposalResponse.json()));
  assert.equal(proposalResponse.json().usedTools.includes('orders.propose_create'), true);
  const proposal = proposalResponse.json().orderCreateProposal;
  assert.deepEqual(proposal, {
    customerId: customer.id, customerName: 'AI Order Shop', warehouseId: 'warehouse-main',
    warehouseCode: 'WH-MAIN', warehouseName: 'Berlin Distribution Center',
    lines: [{ sku: 'MOSS-001', productName: 'Forest Moss Planter', uom: 'each', quantity: '2' }],
  });
  assert.equal(providerRequests[proposalStart].tools[0].function.name, 'orders.propose_create');
  assert.equal(providerRequests[proposalStart].tools[0].function.parameters.properties.customerId, undefined);

  const db = new DatabaseSync(app.dbPath);
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders WHERE tenant_id = ? AND customer_id = ?')
      .get(DEMO_TENANT_ID, customer.id).count, 0, 'proposal must not create an order or reserve inventory');
    const auditRow = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND action = 'brain.assist'
      AND details_json LIKE '%orders.create%' ORDER BY created_at DESC LIMIT 1`).get(DEMO_TENANT_ID);
    assert.ok(auditRow);
    assert.equal(JSON.parse(auditRow.details_json).proposalHash, undefined, 'customer/product details should not be exposed through a guessable content hash');
  } finally { db.close(); }

  const createOrderPayload = {
    customerId: proposal.customerId, customerName: proposal.customerName, warehouseId: proposal.warehouseId,
    lines: proposal.lines.map(({ sku, quantity }) => ({ sku, quantity })), allowBackorder: false,
  };
  const staleCustomerRename = await app.inject({ method: 'PATCH', url: `/api/v1/customers/${customer.id}`, payload: { version: customer.version, name: 'AI Renamed Order Shop' } });
  assert.equal(staleCustomerRename.statusCode, 200, JSON.stringify(staleCustomerRename.json()));
  const staleCustomerSave = await app.rawInject({
    method: 'POST', url: '/api/v1/orders', headers: { ...operatorHeaders, 'idempotency-key': 'brain-order-stale-customer' }, payload: createOrderPayload,
  });
  assert.equal(staleCustomerSave.statusCode, 409);
  assert.equal(staleCustomerSave.json().error.code, 'CUSTOMER_CHANGED');
  const afterStaleAttempt = new DatabaseSync(app.dbPath);
  try {
    assert.equal(afterStaleAttempt.prepare('SELECT COUNT(*) AS count FROM orders WHERE tenant_id = ? AND customer_id = ?')
      .get(DEMO_TENANT_ID, customer.id).count, 0);
  } finally { afterStaleAttempt.close(); }

  orderToolArguments = { customerName: 'AI Renamed Order Shop', warehouseCode: 'WH-MAIN', lines: [{ sku: 'MOSS-001', quantity: '2' }] };
  const freshProposalResponse = await assistAsOperator('Create a customer order for AI Renamed Order Shop in warehouse WH-MAIN with 2 MOSS-001.');
  assert.equal(freshProposalResponse.statusCode, 200, JSON.stringify(freshProposalResponse.json()));
  const freshProposal = freshProposalResponse.json().orderCreateProposal;
  const orderPayload = {
    customerId: freshProposal.customerId, customerName: freshProposal.customerName, warehouseId: freshProposal.warehouseId,
    lines: freshProposal.lines.map(({ sku, quantity }) => ({ sku, quantity })), allowBackorder: false,
  };
  const createdOrder = await app.rawInject({
    method: 'POST', url: '/api/v1/orders', headers: { ...operatorHeaders, 'idempotency-key': 'brain-order-confirmed-001' }, payload: orderPayload,
  });
  assert.equal(createdOrder.statusCode, 201, JSON.stringify(createdOrder.json()));
  assert.equal(createdOrder.json().status, 'reserved');
  assert.equal(createdOrder.json().reservations.reduce((sum, item) => sum + Number(item.quantity), 0), 2);
  assert.equal(createdOrder.json().backorders.length, 0);
  const replayedOrder = await app.rawInject({
    method: 'POST', url: '/api/v1/orders', headers: { ...operatorHeaders, 'idempotency-key': 'brain-order-confirmed-001' }, payload: orderPayload,
  });
  assert.equal(replayedOrder.statusCode, 201);
  assert.equal(replayedOrder.headers['idempotency-replayed'], 'true');
  assert.equal(replayedOrder.json().orderNumber, createdOrder.json().orderNumber);

  const invalidCases = [
    { ...orderToolArguments, extra: true },
    { ...orderToolArguments, lines: [{ sku: 'MOSS-001', quantity: '1' }, { sku: 'MOSS-001', quantity: '1' }] },
    { ...orderToolArguments, lines: [{ sku: 'MOSS-001', quantity: '0' }] },
    { ...orderToolArguments, lines: Array.from({ length: 21 }, (_, index) => ({ sku: `ITEM-${index}`, quantity: '1' })) },
    { ...orderToolArguments, lines: [{ sku: 'MISSING-SKU', quantity: '1' }] },
    { ...orderToolArguments, customerName: 'No Such AI Customer' },
    { ...orderToolArguments, warehouseCode: 'WH-UNKNOWN' },
  ];
  const expectedCodes = ['AI_TOOL_ARGUMENTS_INVALID', 'AI_TOOL_ARGUMENTS_INVALID', 'AI_TOOL_ARGUMENTS_INVALID', 'AI_TOOL_ARGUMENTS_INVALID', 'PRODUCT_NOT_FOUND', 'CUSTOMER_NOT_FOUND', 'WAREHOUSE_NOT_FOUND'];
  for (let index = 0; index < invalidCases.length; index += 1) {
    orderToolArguments = invalidCases[index];
    const invalid = await assistAsOperator(prompt);
    assert.equal(invalid.statusCode, index < 4 ? 422 : 404, JSON.stringify(invalid.json()));
    assert.equal(invalid.json().error.code, expectedCodes[index]);
  }

  orderToolArguments = { customerName: 'AI Renamed Order Shop', warehouseCode: 'WH-MAIN', lines: [{ sku: 'MOSS-001', quantity: '999' }] };
  const stockProposal = await assistAsOperator('Create a customer order for AI Renamed Order Shop in warehouse WH-MAIN with 999 MOSS-001.');
  assert.equal(stockProposal.statusCode, 200);
  const rejectedForStock = await app.rawInject({
    method: 'POST', url: '/api/v1/orders', headers: { ...operatorHeaders, 'idempotency-key': 'brain-order-no-stock' },
    payload: {
      customerId: stockProposal.json().orderCreateProposal.customerId,
      customerName: stockProposal.json().orderCreateProposal.customerName,
      warehouseId: stockProposal.json().orderCreateProposal.warehouseId,
      lines: [{ sku: 'MOSS-001', quantity: '999' }], allowBackorder: false,
    },
  });
  assert.equal(rejectedForStock.statusCode, 409);
  assert.equal(rejectedForStock.json().error.code, 'INSUFFICIENT_AVAILABLE_STOCK');

  const viewOnlyCreated = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-order-view-only', displayName: 'Order View Only', password: 'Test-brain-view-only-pass-55', role: 'operator',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
  } });
  assert.equal(viewOnlyCreated.statusCode, 201, JSON.stringify(viewOnlyCreated.json()));
  const viewOnlyLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-order-view-only', password: 'Test-brain-view-only-pass-55',
  } });
  assert.equal(viewOnlyLogin.statusCode, 200);
  const viewOnlyHeaders = { cookie: String(viewOnlyLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': viewOnlyLogin.json().csrfToken };
  const viewOnlyProposal = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: viewOnlyHeaders, payload: {
    message: prompt, locale: 'en',
  } });
  assert.equal(viewOnlyProposal.statusCode, 403);
  assert.equal(viewOnlyProposal.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const viewerCreated = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-order-viewer', displayName: 'Order Viewer', password: 'Test-brain-order-viewer-55', role: 'viewer',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
  } });
  assert.equal(viewerCreated.statusCode, 201, JSON.stringify(viewerCreated.json()));
  const viewerLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-order-viewer', password: 'Test-brain-order-viewer-55',
  } });
  assert.equal(viewerLogin.statusCode, 200);
  const viewerStart = providerRequests.length;
  const viewerResponse = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: {
    cookie: String(viewerLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': viewerLogin.json().csrfToken,
  }, payload: { message: prompt, locale: 'en' } });
  assert.equal(viewerResponse.statusCode, 200, JSON.stringify(viewerResponse.json()));
  assert.equal(viewerResponse.json().orderCreateProposal, undefined);
  assert.equal(providerRequests.slice(viewerStart).some((request) => (request.tools ?? []).some((tool) => tool.function?.name === 'orders.propose_create')), false);
});

test('Squirrel Brain purchase-order drafts require exact inputs, edit access and explicit idempotent confirmation', async (t) => {
  const envKeys = ['SQUIRREL_AI_PROVIDER', 'SQUIRREL_AI_BASE_URL', 'SQUIRREL_AI_MODEL', 'SQUIRREL_AI_REMOTE_ENABLED'];
  const previousEnvironment = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.SQUIRREL_AI_PROVIDER = 'openai-compatible';
  process.env.SQUIRREL_AI_BASE_URL = 'http://127.0.0.1:1234/v1';
  process.env.SQUIRREL_AI_MODEL = 'test-model';
  process.env.SQUIRREL_AI_REMOTE_ENABLED = 'false';
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const providerRequests = [];
  let purchaseOrderToolArguments = {
    supplierName: 'AI Supply Co', warehouseCode: 'WH-MAIN', expectedDate: '2027-01-15',
    lines: [{ sku: 'MOSS-001', quantity: '4' }],
  };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(String(init.body));
    providerRequests.push(body);
    const toolName = (body.tools ?? []).map((tool) => tool.function?.name)
      .find((name) => name === 'procurement.propose_purchase_order');
    const hasToolResult = body.messages.some((message) => message.role === 'tool');
    const payload = toolName && !hasToolResult ? { choices: [{ message: { content: null, tool_calls: [{
      id: `test-po-call-${providerRequests.length}`, type: 'function',
      function: { name: toolName, arguments: JSON.stringify(purchaseOrderToolArguments) },
    }] } }] } : { choices: [{ message: { content: 'I prepared a reviewable draft.', tool_calls: [] } }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const app = await createApp(t);
  const supplierResponse = await post(app, '/api/v1/suppliers', { name: 'AI Supply Co' }, 'brain-po-create-supplier');
  assert.equal(supplierResponse.statusCode, 201, JSON.stringify(supplierResponse.json()));
  const supplier = supplierResponse.json();
  const prompt = 'Create a purchase order for supplier AI Supply Co at warehouse WH-MAIN with 4 MOSS-001 expected on 2027-01-15.';

  const navigationStart = providerRequests.length;
  const navigation = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: 'Where is the purchase order screen?', locale: 'en',
  } });
  assert.equal(navigation.statusCode, 200, JSON.stringify(navigation.json()));
  assert.equal(navigation.json().purchaseOrderCreateProposal, undefined);
  assert.equal(providerRequests.slice(navigationStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'procurement.propose_purchase_order')), false);

  const discoveryStart = providerRequests.length;
  const discovery = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: "What's new about the purchase order workflow?", locale: 'en',
  } });
  assert.equal(discovery.statusCode, 200, JSON.stringify(discovery.json()));
  assert.equal(discovery.json().purchaseOrderCreateProposal, undefined);
  assert.equal(providerRequests.slice(discoveryStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'procurement.propose_purchase_order')), false,
  'an information question about what is new must not receive the creation tool');

  const proposalStart = providerRequests.length;
  const proposalResponse = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(proposalResponse.statusCode, 200, JSON.stringify(proposalResponse.json()));
  assert.equal(proposalResponse.json().usedTools.includes('procurement.propose_purchase_order'), true);
  const proposal = proposalResponse.json().purchaseOrderCreateProposal;
  assert.deepEqual(proposal, {
    supplierId: supplier.id, supplierName: 'AI Supply Co', warehouseId: 'warehouse-main',
    warehouseCode: 'WH-MAIN', warehouseName: 'Berlin Distribution Center', expectedDate: '2027-01-15',
    lines: [{ sku: 'MOSS-001', productName: 'Forest Moss Planter', uom: 'each', quantity: '4' }],
  });
  assert.equal(providerRequests[proposalStart].tools[0].function.name, 'procurement.propose_purchase_order');
  assert.equal(providerRequests[proposalStart].tools[0].function.parameters.additionalProperties, false);

  const db = new DatabaseSync(app.dbPath);
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM purchase_orders WHERE tenant_id = ?').get(DEMO_TENANT_ID).count, 0,
      'proposal must not create a purchase order');
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'procurement.purchase_order.create'")
      .get(DEMO_TENANT_ID).count, 0, 'proposal must not write a purchase-order audit event');
    const auditRow = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND action = 'brain.assist'
      AND details_json LIKE '%procurement.purchase_order.create%' ORDER BY created_at DESC LIMIT 1`).get(DEMO_TENANT_ID);
    assert.ok(auditRow);
    assert.equal(JSON.parse(auditRow.details_json).proposalHash, undefined,
      'supplier and product details must not be exposed through a guessable content hash');
    const movementCountBefore = db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?').get(DEMO_TENANT_ID).count;

    const body = {
      supplierId: proposal.supplierId, warehouseId: proposal.warehouseId, expectedDate: proposal.expectedDate,
      lines: proposal.lines.map(({ sku, quantity }) => ({ sku, quantity })),
    };
    const created = await post(app, '/api/v1/purchase-orders', body, 'brain-po-confirmed-001');
    assert.equal(created.statusCode, 201, JSON.stringify(created.json()));
    assert.equal(created.json().supplierId, supplier.id);
    assert.equal(created.json().warehouseId, 'warehouse-main');
    assert.equal(created.json().expectedDate, '2027-01-15');
    assert.equal(created.json().lines[0].ordered, '4');
    const replay = await post(app, '/api/v1/purchase-orders', body, 'brain-po-confirmed-001');
    assert.equal(replay.statusCode, 201, JSON.stringify(replay.json()));
    assert.equal(replay.headers['idempotency-replayed'], 'true');
    assert.equal(replay.json().id, created.json().id);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM purchase_orders WHERE tenant_id = ?').get(DEMO_TENANT_ID).count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'procurement.purchase_order.create'")
      .get(DEMO_TENANT_ID).count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?').get(DEMO_TENANT_ID).count,
      movementCountBefore, 'purchase-order creation must not receive goods or change stock');
  } finally { db.close(); }

  purchaseOrderToolArguments = { ...purchaseOrderToolArguments, supplierName: 'AI supply company typo' };
  const unknownSupplier = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(unknownSupplier.statusCode, 404);
  assert.equal(unknownSupplier.json().error.code, 'SUPPLIER_NOT_FOUND');

  purchaseOrderToolArguments = { ...purchaseOrderToolArguments, supplierName: 'AI Supply Co', expectedDate: '2027-02-31' };
  const impossibleDate = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(impossibleDate.statusCode, 422);
  assert.equal(impossibleDate.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');

  purchaseOrderToolArguments = { supplierName: 'AI Supply Co', warehouseCode: 'WH-MAIN',
    lines: [{ sku: 'MOSS-001', quantity: '1' }, { sku: 'MOSS-001', quantity: '2' }] };
  const duplicateSku = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(duplicateSku.statusCode, 422);
  assert.equal(duplicateSku.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');

  purchaseOrderToolArguments = {
    supplierName: 'AI Supply Co', warehouseCode: 'WH-MAIN', expectedDate: '2027-01-15',
    lines: [{ sku: 'MOSS-001', quantity: '4' }],
  };

  const managerCreated = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-po-view-only-manager', displayName: 'PO View Only Manager', password: 'Test-po-manager-pass-55', role: 'warehouse_manager',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
  } });
  assert.equal(managerCreated.statusCode, 201, JSON.stringify(managerCreated.json()));
  const managerLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-po-view-only-manager', password: 'Test-po-manager-pass-55',
  } });
  assert.equal(managerLogin.statusCode, 200);
  const managerHeaders = { cookie: String(managerLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': managerLogin.json().csrfToken };
  const deniedWarehouse = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: managerHeaders,
    payload: { message: prompt, locale: 'en' } });
  assert.equal(deniedWarehouse.statusCode, 403);
  assert.equal(deniedWarehouse.json().error.code, 'WAREHOUSE_ACCESS_DENIED');

  const operatorCreated = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-po-no-procurement', displayName: 'No Procurement Permission', password: 'Test-po-operator-pass-55', role: 'operator',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
  } });
  assert.equal(operatorCreated.statusCode, 201, JSON.stringify(operatorCreated.json()));
  const operatorLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-po-no-procurement', password: 'Test-po-operator-pass-55',
  } });
  assert.equal(operatorLogin.statusCode, 200);
  const operatorHeaders = { cookie: String(operatorLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': operatorLogin.json().csrfToken };
  const unauthorizedStart = providerRequests.length;
  const unauthorized = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: operatorHeaders,
    payload: { message: prompt, locale: 'en' } });
  assert.equal(unauthorized.statusCode, 200, JSON.stringify(unauthorized.json()));
  assert.equal(unauthorized.json().purchaseOrderCreateProposal, undefined);
  assert.equal(providerRequests.slice(unauthorizedStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'procurement.propose_purchase_order')), false,
  'the model must not receive a purchase-order proposal tool without procurement.manage');
});

test('Squirrel Brain purchase-order cancellation is exact, scoped, version-bound and explicitly confirmed', async (t) => {
  const envKeys = ['SQUIRREL_AI_PROVIDER', 'SQUIRREL_AI_BASE_URL', 'SQUIRREL_AI_MODEL', 'SQUIRREL_AI_REMOTE_ENABLED'];
  const previousEnvironment = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.SQUIRREL_AI_PROVIDER = 'openai-compatible';
  process.env.SQUIRREL_AI_BASE_URL = 'http://127.0.0.1:1234/v1';
  process.env.SQUIRREL_AI_MODEL = 'test-model';
  process.env.SQUIRREL_AI_REMOTE_ENABLED = 'false';
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const providerRequests = [];
  let cancelToolArguments = { orderNumber: 'PO-00000000' };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(String(init.body));
    providerRequests.push(body);
    const toolName = (body.tools ?? []).map((tool) => tool.function?.name)
      .find((name) => name === 'procurement.propose_cancel_purchase_order');
    const payload = toolName ? { choices: [{ message: { content: null, tool_calls: [{
      id: `test-po-cancel-call-${providerRequests.length}`, type: 'function',
      function: { name: toolName, arguments: JSON.stringify(cancelToolArguments) },
    }] } }] } : { choices: [{ message: { content: 'I can help with Squirrel navigation.', tool_calls: [] } }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const app = await createApp(t);
  const supplierResponse = await post(app, '/api/v1/suppliers', { name: 'AI Cancellation Supply' }, 'brain-po-cancel-supplier');
  assert.equal(supplierResponse.statusCode, 201, JSON.stringify(supplierResponse.json()));
  const supplier = supplierResponse.json();
  const createOrder = async (quantity, key) => {
    const response = await post(app, '/api/v1/purchase-orders', {
      supplierId: supplier.id, warehouseId: 'warehouse-main', lines: [{ sku: 'MOSS-001', quantity }],
    }, key);
    assert.equal(response.statusCode, 201, JSON.stringify(response.json()));
    return response.json();
  };
  const partialOrder = await createOrder('4', 'brain-po-cancel-create-partial');
  const receipt = await post(app, `/api/v1/purchase-orders/${partialOrder.id}/lines/${partialOrder.lines[0].id}/receive`, {
    locationId: 'loc-receiving', quantity: '1', lotCode: 'BRAIN-CANCEL-PO-LOT',
  }, 'brain-po-cancel-receive-partial');
  assert.equal(receipt.statusCode, 201, JSON.stringify(receipt.json()));
  const currentOrder = (await app.inject('/api/v1/purchase-orders')).json().find(({ id }) => id === partialOrder.id);
  assert.equal(currentOrder.status, 'partially_received');
  const prompt = `Cancel purchase order ${partialOrder.orderNumber}.`;
  cancelToolArguments = { orderNumber: partialOrder.orderNumber };

  const informationalCases = [
    `What is the status of purchase order ${partialOrder.orderNumber}?`,
    'How do I cancel a purchase order?',
    'Cancel the latest purchase order.',
    `Do not cancel purchase order ${partialOrder.orderNumber}.`,
    `Cancel purchase order ${partialOrder.orderNumber} and ${partialOrder.orderNumber}.`,
    `Cancel purchase order ${partialOrder.orderNumber} and order SO-12345678.`,
  ];
  for (const message of informationalCases) {
    const start = providerRequests.length;
    const response = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message, locale: 'en' } });
    assert.equal(response.statusCode, 200, JSON.stringify(response.json()));
    assert.equal(response.json().purchaseOrderCancelProposal, undefined, `must not propose for: ${message}`);
    assert.equal(providerRequests.slice(start).some((request) => (request.tools ?? []).some((tool) =>
      tool.function?.name === 'procurement.propose_cancel_purchase_order')), false, `must not expose cancellation tool for: ${message}`);
  }

  const mismatchedNumber = partialOrder.orderNumber === 'PO-00000000' ? 'PO-00000001' : 'PO-00000000';
  cancelToolArguments = { orderNumber: mismatchedNumber };
  const mismatched = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(mismatched.statusCode, 422);
  assert.equal(mismatched.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID');

  cancelToolArguments = { orderNumber: partialOrder.orderNumber };
  const proposalStart = providerRequests.length;
  const proposalResponse = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(proposalResponse.statusCode, 200, JSON.stringify(proposalResponse.json()));
  assert.equal(proposalResponse.json().usedTools.includes('procurement.propose_cancel_purchase_order'), true);
  const proposal = proposalResponse.json().purchaseOrderCancelProposal;
  assert.deepEqual(proposal, {
    purchaseOrderId: partialOrder.id, orderNumber: partialOrder.orderNumber, supplierName: supplier.name,
    warehouseId: partialOrder.warehouseId, warehouseCode: 'WH-MAIN', warehouseName: 'Berlin Distribution Center',
    status: 'partially_received', expectedVersion: currentOrder.version,
    lines: [{ sku: 'MOSS-001', productName: 'Forest Moss Planter', uom: 'each', ordered: '4', received: '1', outstanding: '3' }],
  });
  assert.equal(providerRequests[proposalStart].tools[0].function.name, 'procurement.propose_cancel_purchase_order');
  assert.equal(providerRequests[proposalStart].tools[0].function.parameters.additionalProperties, false);

  const db = new DatabaseSync(app.dbPath);
  try {
    assert.equal(db.prepare('SELECT cancelled_at FROM purchase_orders WHERE tenant_id = ? AND id = ?')
      .get(DEMO_TENANT_ID, partialOrder.id).cancelled_at, null, 'preview must not cancel the order');
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'procurement.purchase_order.cancel'")
      .get(DEMO_TENANT_ID).count, 0, 'preview must not write a cancellation event');
    const brainAudit = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND action = 'brain.assist'
      AND details_json LIKE '%procurement.purchase_order.cancel%' ORDER BY created_at DESC LIMIT 1`).get(DEMO_TENANT_ID);
    assert.ok(brainAudit);
    assert.equal(JSON.parse(brainAudit.details_json).proposalHash, undefined,
      'purchase-order and supplier details must not be exposed through a guessable content hash');
    const movementCount = db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count;

    const cancelUrl = `/api/v1/purchase-orders/${encodeURIComponent(proposal.purchaseOrderId)}/cancel`;
    const cancelBody = { expectedVersion: proposal.expectedVersion };
    const confirmed = await post(app, cancelUrl, cancelBody, 'brain-po-cancel-confirm-001');
    assert.equal(confirmed.statusCode, 200, JSON.stringify(confirmed.json()));
    assert.equal(confirmed.json().status, 'cancelled');
    assert.equal(confirmed.json().lines[0].received, '1');
    assert.equal(confirmed.json().lines[0].outstanding, '3');
    const replay = await post(app, cancelUrl, cancelBody, 'brain-po-cancel-confirm-001');
    assert.equal(replay.statusCode, 200, JSON.stringify(replay.json()));
    assert.equal(replay.headers['idempotency-replayed'], 'true');
    assert.deepEqual(replay.json(), confirmed.json());
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE tenant_id = ?')
      .get(DEMO_TENANT_ID).count, movementCount, 'cancellation must not receive or remove stock');
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'procurement.purchase_order.cancel'")
      .get(DEMO_TENANT_ID).count, 1, 'idempotent confirmation writes only one cancellation event');
  } finally { db.close(); }

  cancelToolArguments = { orderNumber: partialOrder.orderNumber };
  const alreadyCancelled = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(alreadyCancelled.statusCode, 409);
  assert.equal(alreadyCancelled.json().error.code, 'PURCHASE_ORDER_CANCELLED');

  const receivedOrder = await createOrder('1', 'brain-po-cancel-create-received');
  const received = await post(app, `/api/v1/purchase-orders/${receivedOrder.id}/lines/${receivedOrder.lines[0].id}/receive`, {
    locationId: 'loc-receiving', quantity: '1', lotCode: 'BRAIN-CANCEL-PO-RECEIVED',
  }, 'brain-po-cancel-receive-complete');
  assert.equal(received.statusCode, 201, JSON.stringify(received.json()));
  cancelToolArguments = { orderNumber: receivedOrder.orderNumber };
  const fullyReceived = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: `Cancel purchase order ${receivedOrder.orderNumber}.`, locale: 'en',
  } });
  assert.equal(fullyReceived.statusCode, 409);
  assert.equal(fullyReceived.json().error.code, 'PURCHASE_ORDER_RECEIVED');

  const noProcurementUser = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-po-cancel-no-permission', displayName: 'No Procurement Permission', password: 'Test-po-cancel-operator-pass-55', role: 'operator',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'edit' }],
  } });
  assert.equal(noProcurementUser.statusCode, 201, JSON.stringify(noProcurementUser.json()));
  const noProcurementLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-po-cancel-no-permission', password: 'Test-po-cancel-operator-pass-55',
  } });
  assert.equal(noProcurementLogin.statusCode, 200);
  const noProcurementHeaders = { cookie: String(noProcurementLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': noProcurementLogin.json().csrfToken };
  const noProcurementStart = providerRequests.length;
  const unauthorized = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: noProcurementHeaders,
    payload: { message: prompt, locale: 'en' } });
  assert.equal(unauthorized.statusCode, 200, JSON.stringify(unauthorized.json()));
  assert.equal(unauthorized.json().purchaseOrderCancelProposal, undefined);
  assert.equal(providerRequests.slice(noProcurementStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'procurement.propose_cancel_purchase_order')), false);

  const noEditManager = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-po-cancel-no-edit', displayName: 'No Warehouse Edit', password: 'Test-po-cancel-manager-pass-55', role: 'warehouse_manager', warehouseGrants: [],
  } });
  assert.equal(noEditManager.statusCode, 201, JSON.stringify(noEditManager.json()));
  const noEditLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-po-cancel-no-edit', password: 'Test-po-cancel-manager-pass-55',
  } });
  assert.equal(noEditLogin.statusCode, 200);
  const noEditHeaders = { cookie: String(noEditLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': noEditLogin.json().csrfToken };
  cancelToolArguments = { orderNumber: receivedOrder.orderNumber };
  const noEdit = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: noEditHeaders,
    payload: { message: `Cancel purchase order ${receivedOrder.orderNumber}.`, locale: 'en' } });
  assert.equal(noEdit.statusCode, 404);
  assert.equal(noEdit.json().error.code, 'PURCHASE_ORDER_NOT_FOUND', 'an inaccessible warehouse order is indistinguishable from an unknown order');
});

test('Squirrel Brain cancellation previews require exact orders, warehouse edit access and explicit idempotent confirmation', async (t) => {
  const envKeys = ['SQUIRREL_AI_PROVIDER', 'SQUIRREL_AI_BASE_URL', 'SQUIRREL_AI_MODEL', 'SQUIRREL_AI_REMOTE_ENABLED'];
  const previousEnvironment = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.SQUIRREL_AI_PROVIDER = 'openai-compatible';
  process.env.SQUIRREL_AI_BASE_URL = 'http://127.0.0.1:1234/v1';
  process.env.SQUIRREL_AI_MODEL = 'test-model';
  process.env.SQUIRREL_AI_REMOTE_ENABLED = 'false';
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const providerRequests = [];
  let cancelToolArguments = { orderNumber: 'SO-00000000' };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(String(init.body));
    providerRequests.push(body);
    const toolName = (body.tools ?? []).map((tool) => tool.function?.name).find((name) => name === 'orders.propose_cancel');
    const payload = toolName ? { choices: [{ message: { content: null, tool_calls: [{
      id: `test-cancel-call-${providerRequests.length}`, type: 'function',
      function: { name: toolName, arguments: JSON.stringify(cancelToolArguments) },
    }] } }] } : { choices: [{ message: { content: 'I can help with Squirrel navigation.', tool_calls: [] } }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  const app = await createApp(t);
  const customerResponse = await post(app, '/api/v1/customers', { name: 'AI Cancellation Shop' }, 'brain-cancel-customer');
  assert.equal(customerResponse.statusCode, 201, JSON.stringify(customerResponse.json()));
  const customer = customerResponse.json();
  const orderPayload = {
    customerId: customer.id, customerName: customer.name, warehouseId: 'warehouse-main',
    lines: [{ sku: 'MOSS-001', quantity: '1' }], allowBackorder: false,
  };
  const firstOrderResponse = await post(app, '/api/v1/orders', orderPayload, 'brain-cancel-create-001');
  assert.equal(firstOrderResponse.statusCode, 201, JSON.stringify(firstOrderResponse.json()));
  const firstOrder = firstOrderResponse.json();
  const firstOrderLookup = new DatabaseSync(app.dbPath);
  const firstOrderId = firstOrderLookup.prepare('SELECT id FROM orders WHERE tenant_id = ? AND order_number = ?')
    .get(DEMO_TENANT_ID, firstOrder.orderNumber).id;
  firstOrderLookup.close();
  const prompt = `Cancel order ${firstOrder.orderNumber}.`;
  cancelToolArguments = { orderNumber: firstOrder.orderNumber };

  const questionStart = providerRequests.length;
  const question = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: `What is the status of order ${firstOrder.orderNumber}?`, locale: 'en',
  } });
  assert.equal(question.statusCode, 200, JSON.stringify(question.json()));
  assert.equal(question.json().orderCancelProposal, undefined);
  assert.equal(providerRequests.slice(questionStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'orders.propose_cancel')), false, 'a status question must not receive a cancellation tool');

  const noExactNumberStart = providerRequests.length;
  const noExactNumber = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: 'Cancel the latest order.', locale: 'en',
  } });
  assert.equal(noExactNumber.statusCode, 200, JSON.stringify(noExactNumber.json()));
  assert.equal(noExactNumber.json().orderCancelProposal, undefined);
  assert.equal(providerRequests.slice(noExactNumberStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'orders.propose_cancel')), false, 'Brain must not select or guess an order');

  const negatedRequestStart = providerRequests.length;
  const negatedRequest = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: `Do not cancel order ${firstOrder.orderNumber}.`, locale: 'en',
  } });
  assert.equal(negatedRequest.statusCode, 200, JSON.stringify(negatedRequest.json()));
  assert.equal(negatedRequest.json().orderCancelProposal, undefined);
  assert.equal(providerRequests.slice(negatedRequestStart).some((request) => (request.tools ?? []).some((tool) =>
    tool.function?.name === 'orders.propose_cancel')), false, 'a negated request must not receive the cancellation tool');

  const mismatchedOrderNumber = firstOrder.orderNumber === 'SO-00000000' ? 'SO-00000001' : 'SO-00000000';
  cancelToolArguments = { orderNumber: mismatchedOrderNumber };
  const mismatchedToolResponse = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(mismatchedToolResponse.statusCode, 422);
  assert.equal(mismatchedToolResponse.json().error.code, 'AI_TOOL_ARGUMENTS_INVALID',
    'the model must not substitute a different valid order number');
  cancelToolArguments = { orderNumber: firstOrder.orderNumber };

  const proposalStart = providerRequests.length;
  const proposalResponse = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: { message: prompt, locale: 'en' } });
  assert.equal(proposalResponse.statusCode, 200, JSON.stringify(proposalResponse.json()));
  assert.equal(proposalResponse.json().usedTools.includes('orders.propose_cancel'), true);
  const proposal = proposalResponse.json().orderCancelProposal;
  assert.deepEqual(proposal, {
    orderId: firstOrderId, orderNumber: firstOrder.orderNumber, customerName: customer.name,
    warehouseId: 'warehouse-main', warehouseCode: 'WH-MAIN', warehouseName: 'Berlin Distribution Center',
    lines: [{ sku: 'MOSS-001', productName: 'Forest Moss Planter', uom: 'each', ordered: '1', reserved: '1' }],
  });
  assert.equal(providerRequests[proposalStart].tools[0].function.name, 'orders.propose_cancel');
  assert.equal(providerRequests[proposalStart].tools[0].function.parameters.additionalProperties, false);

  const db = new DatabaseSync(app.dbPath);
  const activeReservationsForOrder = (orderId) => db.prepare(`SELECT COUNT(*) AS count FROM reservations
    WHERE tenant_id = ? AND status = 'active'
      AND order_line_id IN (SELECT id FROM order_lines WHERE tenant_id = ? AND order_id = ?)`).get(DEMO_TENANT_ID, DEMO_TENANT_ID, orderId).count;
  try {
    assert.equal(db.prepare('SELECT status FROM orders WHERE tenant_id = ? AND id = ?').get(DEMO_TENANT_ID, firstOrderId).status, 'reserved');
    assert.equal(activeReservationsForOrder(firstOrderId), 1, 'preview must not release stock reservations');
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'orders.cancel'").get(DEMO_TENANT_ID).count, 0,
      'preview must not write a cancellation event');
    const auditRow = db.prepare(`SELECT details_json FROM audit_log WHERE tenant_id = ? AND action = 'brain.assist'
      AND details_json LIKE '%orders.cancel%' ORDER BY created_at DESC LIMIT 1`).get(DEMO_TENANT_ID);
    assert.ok(auditRow);
    assert.equal(JSON.parse(auditRow.details_json).proposalHash, undefined,
      'order and customer details must not be exposed through a guessable content hash');

    const confirmed = await post(app, `/api/v1/orders/${encodeURIComponent(proposal.orderId)}/cancel`, {}, 'brain-cancel-confirm-001');
    assert.equal(confirmed.statusCode, 200, JSON.stringify(confirmed.json()));
    assert.equal(confirmed.json().status, 'cancelled');
    assert.equal(confirmed.json().committed, true);
    assert.equal(confirmed.json().releasedReservationCount, 1);
    const replay = await post(app, `/api/v1/orders/${encodeURIComponent(proposal.orderId)}/cancel`, {}, 'brain-cancel-confirm-001');
    assert.equal(replay.statusCode, 200, JSON.stringify(replay.json()));
    assert.equal(replay.headers['idempotency-replayed'], 'true');
    assert.deepEqual(replay.json(), confirmed.json());
    assert.equal(activeReservationsForOrder(firstOrderId), 0);
    assert.equal(db.prepare('SELECT status FROM orders WHERE tenant_id = ? AND id = ?').get(DEMO_TENANT_ID, firstOrderId).status, 'cancelled');
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE tenant_id = ? AND action = 'orders.cancel'").get(DEMO_TENANT_ID).count, 1,
      'replay must not produce a second cancellation event');
  } finally { db.close(); }

  const secondOrderResponse = await post(app, '/api/v1/orders', orderPayload, 'brain-cancel-create-002');
  assert.equal(secondOrderResponse.statusCode, 201, JSON.stringify(secondOrderResponse.json()));
  const secondOrder = secondOrderResponse.json();
  const secondOrderLookup = new DatabaseSync(app.dbPath);
  const secondOrderId = secondOrderLookup.prepare('SELECT id FROM orders WHERE tenant_id = ? AND order_number = ?')
    .get(DEMO_TENANT_ID, secondOrder.orderNumber).id;
  secondOrderLookup.close();
  cancelToolArguments = { orderNumber: secondOrder.orderNumber };
  const stalePreviewResponse = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: `Cancel order ${secondOrder.orderNumber}.`, locale: 'en',
  } });
  assert.equal(stalePreviewResponse.statusCode, 200, JSON.stringify(stalePreviewResponse.json()));
  const stalePreview = stalePreviewResponse.json().orderCancelProposal;
  assert.ok(stalePreview);
  const otherCancellation = await post(app, `/api/v1/orders/${encodeURIComponent(secondOrderId)}/cancel`, {}, 'brain-cancel-stale-other');
  assert.equal(otherCancellation.statusCode, 200, JSON.stringify(otherCancellation.json()));
  const staleConfirmation = await post(app, `/api/v1/orders/${encodeURIComponent(stalePreview.orderId)}/cancel`, {}, 'brain-cancel-stale-ui');
  assert.equal(staleConfirmation.statusCode, 409);
  assert.equal(staleConfirmation.json().error.code, 'ORDER_NOT_CANCELLABLE');

  const pickedOrderResponse = await post(app, '/api/v1/orders', orderPayload, 'brain-cancel-create-picked');
  assert.equal(pickedOrderResponse.statusCode, 201, JSON.stringify(pickedOrderResponse.json()));
  const pickedOrder = pickedOrderResponse.json();
  const picked = await post(app, `/api/v1/orders/${encodeURIComponent(pickedOrder.orderId)}/pick`, {}, 'brain-cancel-pick');
  assert.equal(picked.statusCode, 200, JSON.stringify(picked.json()));
  cancelToolArguments = { orderNumber: pickedOrder.orderNumber };
  const pickedPreview = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: `Cancel order ${pickedOrder.orderNumber}.`, locale: 'en',
  } });
  assert.equal(pickedPreview.statusCode, 409);
  assert.equal(pickedPreview.json().error.code, 'ORDER_HAS_PICKED_STOCK');

  const shippedOrderResponse = await post(app, '/api/v1/orders', orderPayload, 'brain-cancel-create-shipped');
  assert.equal(shippedOrderResponse.statusCode, 201, JSON.stringify(shippedOrderResponse.json()));
  const shippedOrder = shippedOrderResponse.json();
  const shippedPick = await post(app, `/api/v1/orders/${encodeURIComponent(shippedOrder.orderId)}/pick`, {}, 'brain-cancel-shipped-pick');
  assert.equal(shippedPick.statusCode, 200, JSON.stringify(shippedPick.json()));
  const shippedOrderDetails = (await app.inject('/api/v1/orders')).json().find((order) => order.id === shippedOrder.orderId);
  const packageResponse = await createOrderPackage(app, shippedOrder.orderId, 'BRAIN-CANCEL-SHIPPED-1', [
    { lineId: shippedOrderDetails.lines[0].id, quantity: '1' },
  ], 'brain-cancel-shipped-pack');
  assert.equal(packageResponse.statusCode, 201, JSON.stringify(packageResponse.json()));
  const shipment = await post(app, `/api/v1/orders/${encodeURIComponent(shippedOrder.orderId)}/ship`, {
    packageIds: [packageResponse.json().id],
  }, 'brain-cancel-shipped-ship');
  assert.equal(shipment.statusCode, 200, JSON.stringify(shipment.json()));
  cancelToolArguments = { orderNumber: shippedOrder.orderNumber };
  const shippedPreview = await app.inject({ method: 'POST', url: '/api/v1/brain/assist', payload: {
    message: `Cancel order ${shippedOrder.orderNumber}.`, locale: 'en',
  } });
  assert.equal(shippedPreview.statusCode, 409);
  assert.equal(shippedPreview.json().error.code, 'ORDER_HAS_SHIPPED_STOCK');

  const viewOnlyCreated = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'brain-cancel-view-only', displayName: 'Cancel View Only', password: 'Test-brain-cancel-pass-55', role: 'operator',
    warehouseGrants: [{ warehouseId: 'warehouse-main', accessLevel: 'view' }],
  } });
  assert.equal(viewOnlyCreated.statusCode, 201, JSON.stringify(viewOnlyCreated.json()));
  const viewOnlyLogin = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'brain-cancel-view-only', password: 'Test-brain-cancel-pass-55',
  } });
  assert.equal(viewOnlyLogin.statusCode, 200);
  cancelToolArguments = { orderNumber: firstOrder.orderNumber };
  const viewOnlyHeaders = { cookie: String(viewOnlyLogin.headers['set-cookie']).split(';')[0], 'x-csrf-token': viewOnlyLogin.json().csrfToken };
  const deniedWarehouse = await app.rawInject({ method: 'POST', url: '/api/v1/brain/assist', headers: viewOnlyHeaders,
    payload: { message: prompt, locale: 'en' } });
  assert.equal(deniedWarehouse.statusCode, 403);
  assert.equal(deniedWarehouse.json().error.code, 'WAREHOUSE_ACCESS_DENIED');
});

test('projection rebuild is admin-only and requires an exact confirmation after its preview', async (t) => {
  const app = await createApp(t);
  const db = new DatabaseSync(app.dbPath);
  try {
    db.prepare(`UPDATE stock_balances SET on_hand_milli = on_hand_milli + 1000
      WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).run(DEMO_TENANT_ID);
  } finally {
    db.close();
  }

  const preview = await app.inject({ method: 'POST', url: '/api/v1/admin/inventory/projections/rebuild', payload: {} });
  assert.equal(preview.statusCode, 200);
  assert.equal(preview.json().safe, true);
  assert.equal(preview.json().applied, false);
  assert.equal(preview.json().mismatchesBefore.aggregate, 1);

  const unconfirmed = await app.inject({
    method: 'POST', url: '/api/v1/admin/inventory/projections/rebuild',
    payload: { apply: true, confirmation: 'yes' },
  });
  assert.equal(unconfirmed.statusCode, 400);
  assert.equal(unconfirmed.json().error.code, 'INVENTORY_REPAIR_CONFIRMATION_REQUIRED');

  const created = await app.inject({
    method: 'POST', url: '/api/v1/users',
    payload: { username: 'projection-viewer', displayName: 'Projection Viewer', password: 'Viewer-test-pass-42', role: 'viewer' },
  });
  assert.equal(created.statusCode, 201);
  const viewerLogin = await app.rawInject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: 'projection-viewer', password: 'Viewer-test-pass-42' },
  });
  assert.equal(viewerLogin.statusCode, 200);
  const viewerCookie = String(viewerLogin.headers['set-cookie']).split(';')[0];
  const denied = await app.rawInject({
    method: 'POST', url: '/api/v1/admin/inventory/projections/rebuild',
    headers: { cookie: viewerCookie, 'x-csrf-token': viewerLogin.json().csrfToken }, payload: {},
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().error.code, 'FORBIDDEN');

  const applied = await app.inject({
    method: 'POST', url: '/api/v1/admin/inventory/projections/rebuild',
    payload: { apply: true, confirmation: 'REBUILD INVENTORY PROJECTIONS' },
  });
  assert.equal(applied.statusCode, 200);
  assert.equal(applied.json().applied, true);
  assert.equal(applied.json().verified, true);
  assert.equal(applied.json().mismatchesAfter.aggregate, 0);
});

test('projection rebuild is bound to the authenticated tenant', async (t) => {
  const app = await createApp(t);
  const otherTenantId = 'projection-repair-isolation';
  const db = new DatabaseSync(app.dbPath);
  try {
    db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)')
      .run(otherTenantId, 'Projection Repair Isolation', new Date().toISOString());
    db.prepare(`UPDATE stock_balances SET on_hand_milli = on_hand_milli + 1000
      WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).run(DEMO_TENANT_ID);
  } finally {
    db.close();
  }

  const setup = await app.rawInject({ method: 'POST', url: '/api/v1/auth/bootstrap', payload: {
    tenantId: otherTenantId, username: 'tenant-admin', displayName: 'Tenant Admin', password: 'Tenant-test-projection-pass-42',
  } });
  assert.equal(setup.statusCode, 201);
  const headers = {
    cookie: String(setup.headers['set-cookie']).split(';')[0],
    'x-csrf-token': setup.json().csrfToken,
  };
  const preview = await app.rawInject({
    method: 'POST', url: '/api/v1/admin/inventory/projections/rebuild', headers, payload: {},
  });
  assert.equal(preview.statusCode, 200);
  assert.deepEqual(preview.json().mismatchesBefore, { aggregate: 0, lot: 0 });
  const apply = await app.rawInject({
    method: 'POST', url: '/api/v1/admin/inventory/projections/rebuild', headers,
    payload: { apply: true, confirmation: 'REBUILD INVENTORY PROJECTIONS' },
  });
  assert.equal(apply.statusCode, 200);
  assert.equal(apply.json().applied, false);

  const verifyDb = new DatabaseSync(app.dbPath);
  try {
    assert.equal(Number(verifyDb.prepare(`SELECT on_hand_milli FROM stock_balances
      WHERE tenant_id = ? AND product_id = 'product-moss' AND location_id = 'loc-a01'`).get(DEMO_TENANT_ID).on_hand_milli), 35_000,
    'a different tenant session must not see or repair the demo tenant projection');
  } finally {
    verifyDb.close();
  }
});

test('recall trace API paginates exact lot evidence and rejects invalid or unscoped searches', async (t) => {
  const app = await createApp(t);
  const query = new URLSearchParams({ sku: 'MOSS-001', lotCode: 'LEGACY-UNTRACKED', limit: '1' });
  const first = await app.inject(`/api/v1/reports/recall-trace?${query}`);
  assert.equal(first.statusCode, 200, JSON.stringify(first.json()));
  const firstTrace = first.json();
  assert.equal(firstTrace.selector, 'lot');
  assert.equal(firstTrace.product.sku, 'MOSS-001');
  assert.equal(firstTrace.lot.lotCode, 'LEGACY-UNTRACKED');
  assert.ok(firstTrace.stockTotals.onHand);
  assert.equal(firstTrace.events.length, 1);
  assert.ok(firstTrace.totalEvents > 1);
  assert.ok(firstTrace.nextCursor);

  query.set('cursor', firstTrace.nextCursor);
  const second = await app.inject(`/api/v1/reports/recall-trace?${query}`);
  assert.equal(second.statusCode, 200, JSON.stringify(second.json()));
  assert.equal(second.json().events.length, 1);
  assert.notEqual(second.json().events[0].id, firstTrace.events[0].id);
  assert.equal(second.json().nextCursor, null);

  const malformedCursor = await app.inject('/api/v1/reports/recall-trace?sku=MOSS-001&lotCode=LEGACY-UNTRACKED&cursor=invalid');
  assert.equal(malformedCursor.statusCode, 400);
  assert.equal(malformedCursor.json().error.code, 'INVALID_RECALL_TRACE_CURSOR');
  const incompleteSearch = await app.inject('/api/v1/reports/recall-trace?sku=MOSS-001');
  assert.equal(incompleteSearch.statusCode, 400);

  const created = await app.inject({ method: 'POST', url: '/api/v1/users', payload: {
    username: 'no-warehouse-trace', displayName: 'No Warehouse Trace', password: 'Viewer-test-pass-42', role: 'viewer',
  } });
  assert.equal(created.statusCode, 201);
  const login = await app.rawInject({ method: 'POST', url: '/api/v1/auth/login', payload: {
    username: 'no-warehouse-trace', password: 'Viewer-test-pass-42',
  } });
  assert.equal(login.statusCode, 200);
  const denied = await app.rawInject({
    url: `/api/v1/reports/recall-trace?${new URLSearchParams({ sku: 'MOSS-001', lotCode: 'LEGACY-UNTRACKED' })}`,
    headers: { cookie: String(login.headers['set-cookie']).split(';')[0] },
  });
  assert.equal(denied.statusCode, 404);
  assert.equal(denied.json().error.code, 'RECALL_TRACE_NOT_FOUND');
});

test('local stock lookup resolves barcodes and rechecks the full visible SKU list on selection',async t=>{
  const app=await createApp(t);
  const create=async(sku,barcode)=>{
    const r=await post(app,'/api/v1/products',{sku,name:'Mint '+sku,category:'Test',uom:'kg',reorderPoint:'0',barcode},'create-'+sku);
    assert.equal(r.statusCode,201,r.body);
  };
  await create('TWIN-B','00011122');
  await create('TWIN-C','00011123');
  const receipt=await post(app,'/api/v1/receipts',{sku:'TWIN-C',barcode:'00011123',locationId:'loc-receiving',quantity:'2.125',lotCode:'C'},'stock-twin-receive');
  assert.equal(receipt.statusCode,201,receipt.body);
  const ask=async(message,prompt)=>{
    const r=await app.inject({method:'POST',url:'/api/v1/brain/assist',payload:{locale:'de',message,localOnly:true,
      history:prompt?[{role:'assistant',content:prompt}]:[]}});
    assert.equal(r.statusCode,200,r.body);
    assert.equal(r.json().providerId,'squirrel-local');
    assert.deepEqual(r.json().usedTools,['inventory.search']);
    return r.json().answer;
  };
  const prompt=await ask('Bestand Artikel 000111');
  assert.match(prompt,/1\) TWIN-B.*\n2\) TWIN-C/);
  assert.equal(await ask('0',prompt),prompt);
  assert.equal(await ask('1',prompt.replace('TWIN-B','TWIN-D')),prompt);
  const chosen=await ask('2',prompt);
  assert.match(chosen,/TWIN-C[\s\S]*2,125 \/ 0 \/ 0 kg/);
  assert.equal(chosen,await ask('Bestand Barcode 00011123'));
  assert.equal(chosen,await ask('Stock SKU TWIN-C'));
  assert.match(await ask('Bestand Barcode 000111'),/Kein passender/);
  await create('TWIN-A','00011121');
  assert.match(await ask('2',prompt),/1\) TWIN-A.*\n2\) TWIN-B/);
});

test('free-form serial trace stops for a local SKU choice even when the provider guesses a SKU',async t=>{
  const envKeys = ['SQUIRREL_AI_PROVIDER', 'SQUIRREL_AI_BASE_URL', 'SQUIRREL_AI_MODEL', 'SQUIRREL_AI_REMOTE_ENABLED'];
  const previousEnvironment = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.SQUIRREL_AI_PROVIDER = 'openai-compatible';
  process.env.SQUIRREL_AI_BASE_URL = 'http://127.0.0.1:1234/v1';
  process.env.SQUIRREL_AI_MODEL = 'test-model';
  process.env.SQUIRREL_AI_REMOTE_ENABLED = 'false';
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  let calls=0;
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    calls++;
    const body=JSON.parse(init.body);
    const stock=calls>=2;
    const name=stock?'inventory.search':'inventory.trace';
    assert.ok(body.tools.some(tool=>tool.function.name===name));
    return Response.json({choices:[{message:{content:null,tool_calls:[{
      id:'lookup',type:'function',function:{name,
        arguments:JSON.stringify(stock?{query:calls===2?'TRACE-SERIAL':'MOSS-001'}:{serialNumber:'TRACE-SN-DUP',sku:'TRACE-SERIAL-01'})},
    }]}}]});
  });
  const app = await createApp(t);
  for (const [sku, key] of [['TRACE-SERIAL-01', 'trace-serial-a'], ['TRACE-SERIAL-02', 'trace-serial-b']]) {
    const product = await post(app, '/api/v1/products', {
      sku, name: `Trace item ${sku}`, category: 'Test goods', uom: 'each', reorderPoint: '0', trackingMode: 'serial',
    }, `${key}-product`);
    assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
    await receiveSerialAndPutaway(app, {
      sku, serialNumbers: ['TRACE-SN-DUP'], lotCode: `${sku}-LOT`, key,
    });
  }

  const ask=async payload=>{
    const response=await app.inject({method:'POST',url:'/api/v1/brain/assist',payload});
    assert.equal(response.statusCode,200,response.body);
    return response.json();
  };
  const question=await ask({message:'Can you trace serial number TRACE-SN-DUP for me?',locale:'en'});
  assert.equal(question.renderer,'trace-choice');
  assert.match(question.answer,/Which SKU.*TRACE-SN-DUP.*\n1\) TRACE-SERIAL-01\n2\) TRACE-SERIAL-02/);
  assert.deepEqual(question.usedTools,['inventory.trace']);
  const reply=await ask({message:'2',locale:'en',localOnly:true,history:[{role:'assistant',content:question.answer}]});
  assert.equal(reply.providerId,'squirrel-local');
  assert.match(reply.answer,/SKU TRACE-SERIAL-02 .*Lot TRACE-SERIAL-02-LOT/);
  assert.equal(calls,1);
  const stock=await ask({message:'Show the stock of TRACE-SERIAL by location please',locale:'en'});
  assert.equal(stock.renderer,'stock-choice');
  assert.match(stock.answer,/1\) TRACE-SERIAL-01.*\n2\) TRACE-SERIAL-02/);
  const selected=await ask({message:'1',locale:'en',localOnly:true,history:[{role:'assistant',content:stock.answer}]});
  assert.equal(selected.providerId,'squirrel-local');
  assert.match(selected.answer,/TRACE-SERIAL-01[\s\S]*1 \/ 0 \/ 1 each/);
  assert.equal(calls,2);
  let destinationLocationId;
  for (let i=0;i<9;i++) {
    const location=await app.inject({method:'POST',url:'/api/v1/locations',
      payload:{code:'ZZ-LATE-'+i,name:'Overflow '+i,kind:'storage'}});
    assert.equal(location.statusCode,201,location.body);
    destinationLocationId=location.json().id;
  }
  await receiveAndAccept(app,{sku:'MOSS-001',quantity:'2.125',lotCode:'LATE',key:'stock-late',destinationLocationId});
  const large=await ask({message:'Show the stock of MOSS-001 by location',locale:'en'});
  assert.equal(large.renderer,'stock-total');
  assert.match(large.answer,/ZZ-LATE-8 · 2\.125 \/ 0 \/ 2\.125/);
  assert.match(large.answer,/47\.125 \/ /);
  assert.equal(large.answer,(await ask({message:'Stock SKU MOSS-001',locale:'en',localOnly:true})).answer);
  assert.equal(calls,3);
});

test('recall trace API resolves duplicate serials by SKU and scopes cursors to that serial', async (t) => {
  const app = await createApp(t);
  for (const [sku, key] of [['TRACE-SERIAL-01', 'trace-serial-a'], ['TRACE-SERIAL-02', 'trace-serial-b']]) {
    const product = await post(app, '/api/v1/products', {
      sku, name: `Trace item ${sku}`, category: 'Test goods', uom: 'each', reorderPoint: '0', trackingMode: 'serial',
    }, `${key}-product`);
    assert.equal(product.statusCode, 201, JSON.stringify(product.json()));
    await receiveSerialAndPutaway(app, {
      sku, serialNumbers: ['TRACE-SN-DUP'], lotCode: `${sku}-LOT`, key,
    });
  }

  const ambiguous = await app.inject('/api/v1/reports/recall-trace?serialNumber=TRACE-SN-DUP');
  assert.equal(ambiguous.statusCode, 409);
  assert.equal(ambiguous.json().error.code, 'AMBIGUOUS_RECALL_TRACE_SERIAL');
  assert.ok(!ambiguous.body.includes('TRACE-SERIAL-01'));
  const ask=async(message,history=[])=>{
    const r=await app.inject({method:'POST',url:'/api/v1/brain/assist',payload:{message,locale:'de',localOnly:true,history}});
    assert.equal(r.statusCode,200,r.body);
    assert.equal(r.json().providerId,'squirrel-local');
    assert.deepEqual(r.json().usedTools,['inventory.trace']);
    return r.json().answer;
  };
  const question='Verfolge die Seriennummer TRACE-SN-DUP';
  const prompt=await ask(question);
  assert.match(prompt,/1\) TRACE-SERIAL-01\n2\) TRACE-SERIAL-02/);
  const history=[{role:'user',content:question},{role:'assistant',content:prompt}];
  assert.equal(await ask('0',history),prompt);
  const chosen=await ask('2',history);
  assert.match(chosen,/SKU TRACE-SERIAL-02 .*Charge TRACE-SERIAL-02-LOT/);
  assert.match(chosen,/Auf Lager/);
  assert.ok(!chosen.includes('TRACE-SERIAL-01'));
  assert.equal(await ask('1',[history[0],{role:'assistant',content:prompt.replace('01','99')}]),prompt);
  assert.equal(await ask('Seriennummer TRACE-SN-DUP SKU TRACE-SERIAL-02'),chosen);
  assert.match(await ask('Charge TRACE-SERIAL-02-LOT SKU TRACE-SERIAL-02'),/Chargenbestand in sichtbaren Lagern 1/);
  assert.match(await ask('Charge MISSING SKU TRACE-SERIAL-02'),/Keine passenden/);
  assert.match(await ask('Seriennummer NOT-PRESENT'),/Keine passenden/);
  for (const [message,reply,expected] of [
    ['Charge TRACE-SERIAL-02-LOT','SKU TRACE-SERIAL-02',/Chargenbestand in sichtbaren Lagern 1/],
    ['Seriennummer','TRACE-SN-DUP',/1\) TRACE-SERIAL-01/],
  ]) {
    const r=await app.inject({method:'POST',url:'/api/v1/brain/assist',payload:{message,locale:'de',localOnly:true}});
    assert.equal(r.statusCode,200,r.body);
    assert.deepEqual(r.json().usedTools,[]);
    assert.match(await ask(reply,[{role:'user',content:message},{role:'assistant',content:r.json().answer}]),expected);
  }

  const firstQuery = new URLSearchParams({ serialNumber: 'TRACE-SN-DUP', sku: 'TRACE-SERIAL-01', limit: '1' });
  const first = await app.inject(`/api/v1/reports/recall-trace?${firstQuery}`);
  assert.equal(first.statusCode, 200, JSON.stringify(first.json()));
  assert.equal(first.json().selector, 'serial');
  assert.equal(first.json().serial.serialNumber, 'TRACE-SN-DUP');
  assert.equal(first.json().serial.state, 'in_stock');
  assert.equal(first.json().stockTotals.onHand, '1');
  assert.equal(first.json().events.length, 1);
  assert.ok(first.json().nextCursor);

  firstQuery.set('cursor', first.json().nextCursor);
  const next = await app.inject(`/api/v1/reports/recall-trace?${firstQuery}`);
  assert.equal(next.statusCode, 200, JSON.stringify(next.json()));
  assert.equal(next.json().events.length, 1);
  assert.notEqual(next.json().events[0].id, first.json().events[0].id);
  assert.equal(next.json().nextCursor, null);

  const changedTarget = new URLSearchParams({ serialNumber: 'TRACE-SN-DUP', sku: 'TRACE-SERIAL-02', limit: '1', cursor: first.json().nextCursor });
  const wrongTargetCursor = await app.inject(`/api/v1/reports/recall-trace?${changedTarget}`);
  assert.equal(wrongTargetCursor.statusCode, 400);
  assert.equal(wrongTargetCursor.json().error.code, 'INVALID_RECALL_TRACE_CURSOR');
});
