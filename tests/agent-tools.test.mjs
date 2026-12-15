import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildServer} from '../apps/api/src/server.ts';

async function fixture(t,dir){
  const dbPath=dir?join(dir,'agent.sqlite'):':memory:';
  const app=buildServer({dbPath,logger:false,containerMode:false,mfaPolicy:'optional',bootstrapToken:''});
  t.after(async()=>{
    await app.close();
    if(dir)rmSync(dir,{recursive:true,force:true});
  });
  function send(method,path,headers,payload){
    return app.inject({method,url:'/api/v1/'+path,headers,...(payload?{payload}:{})});
  }
  const credentials=r=>{
    assert.ok([200,201].includes(r.statusCode),r.body);
    return {cookie:r.headers['set-cookie'].split(';')[0],'x-csrf-token':r.json().csrfToken};
  };
  const password=randomUUID();
  const agent=credentials(await send('POST','auth/bootstrap',{},{
    username:'hazel',displayName:'Hazel',password,sampleData:true}));
  const login=async username=>credentials(await send('POST','auth/login',{},{username,password}));
  const reviewer=await login('hazel');
  const account=async role=>{
    const created=await send('POST','users',agent,{role,username:'user-'+role,displayName:'Guest',password});
    assert.equal(created.statusCode,201,created.body);
    return login('user-'+role);
  };
  const invoke=(tool,args,headers=agent)=>send('POST','agent/invoke',headers,{tool,arguments:args,version:1,locale:'de'});
  const decide=({requestId,digest},decision='approve',headers=reviewer)=>
    send('POST','agent/decide',headers,{requestId,digest,decision});
  const get=(path,headers=agent)=>send('GET',path,headers);
  return {agent,reviewer,account,invoke,decide,get,send};
}
function ok(response){
  assert.equal(response.statusCode,200,response.body);
  return response.json();
}
const create={sku:'demo-094',name:'Pine tray',category:'Propagation',uom:'pcs',reorderPoint:'4'};

test('agent JSON preserves markup characters in the signed draft without emitting literal markup',async t=>{
  const {invoke,decide}=await fixture(t);
  const name='Pine <tray> & oak';
  const response=await invoke('product.propose_create',{...create,name});
  const proposal=ok(response);
  assert.match(response.headers['content-type'],/^application\/json/);
  assert.doesNotMatch(response.body,/[<>&]/);
  assert.equal(proposal.draft.name,name);
  ok(await decide(proposal));
});

test('agent approval is recorded on the product event and an audit failure rolls back the change',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'squirrel-agent-'));
  const {invoke,decide,get}=await fixture(t,dir);
  const db=new DatabaseSync(join(dir,'agent.sqlite'));
  try{
    const response=await invoke('product.propose_create',create);
    assert.match(response.headers['content-type'],/^application\/json\b/);
    assert.equal(response.headers['x-content-type-options'],'nosniff');
    const draft=ok(response);
    assert.equal(ok(await decide(draft)).status,'completed');
    const events=db.prepare("SELECT details_json FROM audit_log WHERE action='catalog.product.create'").all()
      .map(row=>JSON.parse(row.details_json)).filter(row=>row.sku===draft.draft.sku);
    assert.equal(events.length,1);
    assert.equal(events[0].agentApproval.requestId,draft.requestId);
    assert.equal(events[0].agentApproval.digest,draft.digest);
    assert.equal(events[0].agentApproval.tool,draft.tool);
    db.exec("CREATE TRIGGER reject_update BEFORE INSERT ON audit_log WHEN NEW.action='catalog.product.update' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;");
    const change=ok(await invoke('product.propose_update',{sku:draft.draft.sku,name:'Never committed'}));
    assert.equal((await decide(change)).statusCode,500);
    assert.equal(ok(await get('agent/reviews')).find(r=>r.requestId===change.requestId).status,'failed');
    assert.equal(ok(await get('catalog')).products.find(p=>p.sku===draft.draft.sku).name,create.name);
  }finally{db.close();}
});

test('Brain handling markers require catalog and global edit rights',async t=>{
  const {account,send}=await fixture(t);
  for(const role of ['viewer','warehouse_manager']){
    const result=await send('POST','brain/assist',await account(role),{
      message:'Mark SKU MOSS-001 as fragile',locale:'en',localOnly:true});
    assert.equal(result.statusCode,403,result.body);
  }
});

test('handling drafts require an exact target, separate approval and an unchanged marker version',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'squirrel-agent-'));
  const {invoke,get,decide,agent,account}=await fixture(t,dir);
  const sku='MOSS-001',tool='product.propose_handling';
  const add={sku,target:'product',action:'add',marker:'fragile'};
  const read=async()=>ok(await invoke('inventory.handling',{query:sku,mode:'sku'})).result;
  const lotCode=ok(await get('inventory')).find(r=>r.sku===sku&&r.lots.length).lots[0].lotCode;
  assert.equal((await invoke(tool,add,await account('warehouse_manager'))).statusCode,403);
  assert.deepEqual(ok(await invoke(tool,{...add,target:'lot'})).missingFields,['lotCode']);
  assert.deepEqual(ok(await invoke(tool,{sku,marker:'fragile',action:'add'})).missingFields,['target']);
  assert.equal((await invoke(tool,{...add,lotCode})).statusCode,422);
  assert.equal((await invoke(tool,{...add,target:'lot',lotCode:'missing'})).statusCode,404);
  assert.equal((await invoke(tool,{...add,sku:'MOSS'})).statusCode,404);
  assert.equal((await invoke(tool,{...add,marker:'other'})).statusCode,422);
  const draft=ok(await invoke(tool,add));
  const stale=ok(await invoke(tool,{...add,marker:'corrosive'}));
  assert.deepEqual((await read()).productMarkers,[]);
  assert.equal((await decide(draft,'approve',agent)).statusCode,403);
  assert.equal(ok(await decide(draft)).receipt.version,2);
  assert.equal((await decide(stale)).statusCode,409);
  assert.equal((await invoke(tool,add)).statusCode,409);
  const lot=ok(await invoke(tool,{...add,target:'lot',lotCode,marker:'corrosive'}));
  assert.equal(lot.draft.lotCode,lotCode);
  assert.deepEqual(lot.draft.current,[]);
  assert.equal(ok(await decide(lot)).status,'completed');
  assert.deepEqual((await read()).markedLots,[{lotCode,markers:['corrosive']}]);
  const extra=ok(await invoke(tool,{...add,marker:'radioactive'}));
  assert.deepEqual(extra.draft.markers,['fragile','radioactive']);
  ok(await decide(extra));
  const remove=ok(await invoke(tool,{...add,action:'remove'}));
  assert.deepEqual(remove.draft.markers,['radioactive']);
  ok(await decide(remove,'reject'));
  assert.deepEqual((await read()).productMarkers,['fragile','radioactive']);
  const db=new DatabaseSync(join(dir,'agent.sqlite'));
  try{
    const saved=db.prepare("SELECT details_json FROM audit_log WHERE action='catalog.handling.update' AND resource_type='lot'").get();
    assert.equal(JSON.parse(saved.details_json).agentApproval.digest,lot.digest);
    db.exec("CREATE TRIGGER reject_marker BEFORE INSERT ON audit_log WHEN NEW.action='catalog.handling.update' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;");
    const blocked=ok(await invoke(tool,{...add,action:'remove'}));
    assert.equal((await decide(blocked)).statusCode,500);
    assert.deepEqual((await read()).productMarkers,['fragile','radioactive']);
    db.exec('DROP TRIGGER reject_marker');
    const approved=ok(await invoke(tool,{...add,action:'remove'}));
    assert.equal(ok(await decide(approved)).receipt.version,4);
    const remaining=await read();
    assert.deepEqual(remaining.productMarkers,['radioactive']);
    assert.deepEqual(remaining.markedLots,[{lotCode,markers:['corrosive']}]);
  }finally{db.close();}
});

test('agent catalog filters tools by warehouse grants and strictly validates inputs without a model',async t=>{
  const {agent,account,invoke,get,send}=await fixture(t);
  const adminTools=ok(await get('agent/tools'));
  assert.equal(adminTools.version,1);
  assert.equal(adminTools.tools.length,9);
  for(const tool of adminTools.tools){
    assert.equal(tool.version,1);
    assert.equal(tool.inputSchema.additionalProperties,false);
    assert.ok(tool.outputSchema.type||tool.outputSchema.oneOf);
  }
  for(const role of ['viewer','warehouse_manager']){
    const user=await account(role);
    assert.deepEqual(ok(await get('agent/tools',user)).tools.map(t=>t.name),['help.search','inventory.summary','inventory.search','receiving.queue','inventory.handling']);
    assert.deepEqual(ok(await invoke('receiving.queue',{},user)).result.map(g=>g.count),[0,0,0,0]);
    assert.equal((await invoke('receiving.queue',{warehouseCode:'MAIN'},user)).statusCode,403);
    assert.equal((await invoke('receiving.queue',{warehouseCode:'*'},user)).statusCode,422);
    assert.deepEqual(ok(await invoke('inventory.handling',{query:'MOSS'},user)).result,[]);
    assert.equal((await invoke('product.propose_create',create,user)).statusCode,403);
    assert.deepEqual(ok(await invoke('inventory.search',{query:'MOSS'},user)).result,[]);
    assert.equal(ok(await invoke('inventory.summary',{},user)).result.warehouses,0);
  }
  const body={version:1,tool:'inventory.summary',arguments:{}};
  for(const patch of [{version:'1'},{version:2},{confirm:true},{tenantId:'another'}])
    assert.equal((await send('POST','agent/invoke',agent,{...body,...patch})).statusCode,400);
  for(const args of [{...create,reorderPoint:2},{...create,active:true},{...create,name:''},{name:32}])
    assert.equal((await invoke('product.propose_create',args)).statusCode,422);
  const missing=ok(await invoke('product.propose_create',{sku:'PINE'}));
  assert.equal(missing.status,'clarification_needed');
  assert.deepEqual(missing.missingFields,['name','category','uom','reorderPoint']);
  assert.deepEqual(ok(await get('agent/reviews')),[]);
  assert.equal((await invoke('products.purge',create)).statusCode,403);
  assert.equal((await invoke('agent.decide',{})).statusCode,403);
  assert.equal(ok(await invoke('inventory.summary',{})).result.activeProducts,4);
  assert.ok(ok(await invoke('help.search',{query:'Artikel archivieren'})).result.some(r=>r.instruction.includes('Archivierte Artikel')));
  const choice=ok(await invoke('inventory.search',{query:'0'}));
  assert.equal(choice.status,'clarification_needed');
  assert.match(choice.prompt,/Welchen Bestand/);
  assert.ok(choice.choices.length>1);
  const stock=ok(await invoke('inventory.search',{query:'MOSS-001',mode:'sku'}));
  assert.deepEqual(stock.result.map(r=>r.onHand).sort(),['0','0','0','11','34']);
  assert.ok(stock.result.every(r=>!('productId' in r)));
  const markers=ok(await invoke('inventory.handling',{query:'MOSS-001',mode:'sku'}));
  assert.deepEqual(markers.result,{sku:'MOSS-001',productMarkers:[],visibleLots:1,markedLots:[],omittedMarkedLots:0,omittedMarkers:[]});
  assert.equal(ok(await invoke('inventory.handling',{query:'0'})).status,'clarification_needed');
  for(const args of [{query:' '},{query:'MOSS',warehouseId:'east'},{query:'MOSS',mode:'lot'}])
    assert.equal((await invoke('inventory.handling',args)).statusCode,422);
});

test('an expired review cannot be saved from a still valid session',async t=>{
  const {invoke,get,decide}=await fixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const draft=ok(await invoke('product.propose_create',create));
  t.mock.timers.tick(300001);
  assert.equal((await decide(draft)).statusCode,409);
  assert.deepEqual(ok(await get('agent/reviews')),[]);
  assert.equal(ok(await get('catalog')).products.length,4);
});

test('agent preview binds the draft to its user, distinct live session and a single decision',async t=>{
  const {agent,reviewer,invoke,decide,get,send,account}=await fixture(t);
  const draft=ok(await invoke('product.propose_create',create));
  assert.equal(draft.status,'awaiting_confirmation');
  assert.equal(draft.canDecide,false);
  assert.equal(draft.draft.sku,'DEMO-094');
  assert.equal(draft.draft.trackingMode,'lot');
  assert.equal(ok(await get('catalog')).products.length,4);
  const other=await account('admin');
  assert.deepEqual(ok(await get('agent/reviews',other)),[]);
  assert.equal((await decide(draft,'approve',other)).statusCode,409);
  assert.equal((await decide(draft,'approve',agent)).statusCode,403);
  assert.equal((await decide({...draft,digest:'0'.repeat(64)})).statusCode,409);
  assert.equal((await send('POST','agent/decide',reviewer,{requestId:draft.requestId,digest:draft.digest,
    decision:'approve',draft:{sku:'OTHER'}})).statusCode,400);
  assert.equal(ok(await get('agent/reviews',reviewer))[0].canDecide,true);
  const decisions=await Promise.all([decide(draft),decide(draft)]);
  assert.deepEqual(decisions.map(r=>r.statusCode).sort(),[200,409]);
  assert.equal(ok(await get('catalog')).products.length,5);
  assert.equal(ok(await get('agent/reviews'))[0].receipt.sku,'DEMO-094');
  const edit=ok(await invoke('product.propose_update',{sku:'DEMO-094',name:'Changed'}));
  const barcode=ok(await invoke('product.propose_internal_barcode',{sku:'DEMO-094'}));
  assert.match(barcode.draft.internalBarcode,/^SQ-[0-9A-F]{16}$/);
  assert.equal(ok(await decide(barcode)).receipt.version,2);
  assert.equal((await decide(edit)).statusCode,409);
  const product=ok(await get('catalog')).products.find(p=>p.sku==='DEMO-094');
  assert.equal(product.name,create.name);
  assert.equal(product.internalBarcode,barcode.draft.internalBarcode);
  const rejected=ok(await invoke('product.propose_update',{sku:'DEMO-094',name:'Rejected'}));
  assert.equal(ok(await decide(rejected,'reject')).status,'rejected');
  assert.equal((await decide(rejected)).statusCode,409);
  const revoked=ok(await invoke('product.propose_update',{sku:'DEMO-094',name:'Revoked'}));
  assert.ok((await send('POST','auth/logout',agent,{})).statusCode<300);
  assert.equal((await decide(revoked)).statusCode,409);
  const remaining=ok(await get('agent/reviews',reviewer));
  assert.ok(!remaining.some(r=>r.requestId===revoked.requestId));
  assert.ok(remaining.some(r=>r.requestId===draft.requestId&&r.status==='completed'));
});
