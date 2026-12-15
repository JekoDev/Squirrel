// Runs in a disposable browser against the built UI and the real local API.
const scenario='__SCENARIO__';
let stage='setup';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function check(value) { if (!value) throw new Error(stage); }
async function until(predicate) {
  for (let n=0;n<100;n++) {
    if (await predicate()) return;
    await pause(80);
  }
  throw new Error(stage);
}
const realFetch=window.fetch.bind(window);
let csrf='';
async function api(path,body,method='POST') {
  const response=await realFetch('/api/v1/'+path,body ? {
    method,headers:{'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':crypto.randomUUID()},
    body:JSON.stringify(body),
  } : {});
  if (!response.ok) throw new Error(path+' '+response.status);
  return response.json();
}
async function queued(name) {
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('squirrel-browser-cache');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  try {
    return await new Promise((resolve,reject)=>{
      const req=db.transaction(name).objectStore(name).getAll();
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
  } finally {db.close();}
}
function fill(field,value) {
  const type=field instanceof HTMLSelectElement ? HTMLSelectElement : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(type.prototype,'value').set.call(field,value);
  field.dispatchEvent(new Event(type===HTMLSelectElement?'change':'input',{bubbles:true}));
}
let offline=false;
let awaitingReceipt=false;
let prematureRefresh=false;
const attempts=[];
window.fetch=async (url,options)=>{
  if (offline && String(url).includes('/api/')) throw new TypeError('Offline');
  if(awaitingReceipt && String(url).endsWith('/api/v1/dashboard'))prematureRefresh=true;
  const response=await realFetch(url,options);
  if (String(url).endsWith('/receive')) {
    attempts.push({key:new Headers(options.headers).get('idempotency-key'),
      replay:response.headers.get('idempotency-replayed'),status:response.status});
    if (attempts.length===1 && response.ok) {
      offline=true;
      throw new TypeError('Receipt committed but response lost');
    }
  }
  return response;
};
function connect() {
  offline=false;
  window.dispatchEvent(new Event('online'));
}
async function offlineForm(selector,label='Receiving') {
  offline=true;
  window.dispatchEvent(new Event('offline'));
  const button=()=>Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes(label));
  await until(()=>document.querySelector('.offline-deadline') && button());
  button().click();
  await until(()=>document.querySelector(selector));
  return document.querySelector(selector);
}
async function loadUi() {
  await import('__ENTRY__');
}
async function openApp() {
  stage='load initial dashboard';
  await loadUi();
  await until(()=>document.querySelector('.app-shell') && document.querySelector('.connection-connected'));
  await until(async()=> (await queued('snapshots')).length===1);
}
async function ask(value, count,local=true) {
  const field=document.querySelector('#assistant-message');
  await until(()=>!field.disabled);
  fill(field,value);
  await until(()=>!field.form.querySelector('button').disabled);
  check(document.querySelector('.assistant-routing')?.dataset.local===String(local));
  field.form.requestSubmit();
  await until(()=>document.querySelectorAll('.assistant-message.assistant').length===count);
  return Array.from(document.querySelectorAll('.assistant-message.assistant')).at(-1).textContent;
}
async function verifyReceivingPages(){
  stage='seed receipts outside the recent snapshot';
  const site=(await api('warehouses')).find(row=>row.id==='warehouse-main');
  for(let i=0;i<102;i++){
    const receipt=await api('receipts',{sku:'MOSS-001',locationId:'loc-receiving',locationScanCode:'RCV-01',
      quantity:'1',lotCode:'PAGE/'+i});
    if(i!==0)await api('quality-inspections/'+receipt.qualityInspectionId+'/inspect',{
      acceptedQuantity:'1',heldQuantity:'0',rejectedQuantity:'0',reason:'Incoming sample accepted',sourceLocationScanCode:'RCV-01'});
  }
  await openApp();
  Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Receiving')).click();
  for(const [panel,lot] of [['.quality-panel','PAGE/0'],['.putaway-task-panel','PAGE/1']]){
    stage='page and find exact lot in '+panel;
    const select=selector=>document.querySelector(panel+' '+selector);
    await until(()=>select('.receiving-pager button:last-child:enabled'));
    check(document.querySelectorAll(panel+' .quality-card').length===25);
    select('.receiving-pager button:last-child').click();
    await until(()=>select('.receiving-pager [role=status]')?.textContent==='Page 2');
    const input=select('.receiving-pages input[type=search]');
    fill(input,lot);
    await pause(80);
    input.form.requestSubmit();
    await until(()=>document.querySelectorAll(panel+' .quality-card').length===1 && select('.quality-card').textContent.includes(lot));
    check(select('.quality-card-header strong').textContent.startsWith(site.code+' · MOSS-001'));
    check(!select('.receiving-pager'));
  }
  stage='approve oldest pending inspection from exact search';
  const form=document.querySelector('.quality-form');
  fill(form.querySelector('.quality-reason-field input'),'Verified oldest receipt');
  fill(form.querySelector('.camera-scan-control input'),'RCV-01');
  await pause(80);
  form.requestSubmit();
  await until(()=>document.querySelector('.quality-panel .quality-card')?.textContent.includes('Verified oldest receipt'));
  document.querySelector('.quality-panel input[type=checkbox]').click();
  await until(()=>document.querySelector('.quality-panel [role=status]')?.textContent==='No matches.');
  check((await api('putaway-tasks?page=1&lotCode=PAGE%2F0&openOnly=true')).items.length===1);
}

async function verifyPick() {
  stage='prepare assigned serial pick';
  const sku='SERIAL-CHROME', serialNumbers=['CHROME-SN-1'], quantity='1';
  await api('products',{sku,name:'Offline serial item',category:'Test',uom:'each',reorderPoint:'0',trackingMode:'serial',salePrice:'19.99',taxRateBps:1900,taxProfile:{jurisdiction:'DE',source:'Warehouse test',version:'R1'}});
  const {qualityInspectionId}=await api('receipts',{sku,locationId:'loc-receiving',locationScanCode:'RCV-01',quantity,lotCode:'CHROME-LOT',serialNumbers});
  await api('quality-inspections/'+qualityInspectionId+'/inspect',{acceptedQuantity:quantity,heldQuantity:'0',rejectedQuantity:'0',
    sourceLocationScanCode:'RCV-01',acceptedSerialNumbers:serialNumbers,reason:'Serial units passed incoming inspection'});
  const task=(await api('putaway-tasks')).find(row=>row.qualityInspectionId===qualityInspectionId);
  await api('putaway-tasks/'+task.id+'/complete',{destinationLocationId:'loc-a01',quantity,serialNumbers,
    sourceLocationScanCode:'RCV-01',locationScanCode:'A-01-01'});
  const markerStock=(await api('inventory')).find(row=>row.sku===sku && row.locationId==='loc-a01');
  const markerPath='products/'+markerStock.productId+'/handling';
  await api(markerPath,{markers:['fragile'],markerVersion:markerStock.markerVersion},'PUT');
  await api(markerPath,{markers:['corrosive'],markerVersion:markerStock.lots[0].markerVersion,lotId:markerStock.lots[0].id},'PUT');
  const {orderId}=await api('orders',{customerName:'Offline picker',lines:[{sku,quantity}]});
  const readOrder=async()=> (await api('orders')).find(row=>row.id===orderId);
  const order=await readOrder();
  await api('orders/'+orderId+'/pick-task',{assignedUserId:(await api('auth/me')).user.id,expectedVersion:order.pickTask.version},'PATCH');
  await openApp();
  stage='edit catalog rule after order creation';
  Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Catalog')).click();
  const productCard=()=>Array.from(document.querySelectorAll('.catalog-item')).find(card=>card.querySelector('strong')?.textContent===sku);
  await until(productCard);
  const editor=productCard().querySelector('.catalog-edit-form');
  check(!editor.querySelector('.advanced-product').open);
  editor.querySelector('.advanced-product summary').click();
  editor.querySelector('.tax-profile-fields summary').click();
  const fields=editor.querySelectorAll('.tax-profile-fields input');
  check(fields[0].value==='DE' && fields[2].value==='R1');
  fill(fields[1],'Revised warehouse test');
  fill(fields[2],'R2');
  await until(()=>!editor.querySelector('button[type=submit]').disabled);
  editor.requestSubmit();
  await until(async()=> (await api('catalog')).products.find(row=>row.sku===sku).taxProfile.version==='R2');
  await until(()=>editor.querySelector('button[type=submit]').disabled);
  stage='review order value before shipping';
  Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Orders')).click();
  await until(()=>document.querySelector('.order-pricing summary'));
  const preview=document.querySelector('.order-pricing');
  preview.querySelector('summary').click();
  check(preview.querySelector('.tax-profile-evidence').textContent.includes('Warehouse test') && preview.textContent.includes('R1'));
  check(preview.open && preview.querySelector('tfoot').textContent.includes('23.79'));
  check(preview.textContent.includes('Nothing shipped yet') && preview.querySelectorAll('button').length===1);
  stage='reject unassigned serial';
  const form=await offlineForm('.offline-pick-card form','Orders');
  stage='offline pick retains product and lot handling labels';
  check(form.querySelector('.pick-handling .fragile') && form.querySelector('.pick-handling .corrosive'));
  check(form.querySelector('.pick-handling').textContent.includes('CHROME-LOT'));
  stage='reject unassigned serial';
  const serial=form.querySelector('textarea');
  fill(serial,'WRONG');
  await pause(100);
  form.requestSubmit();
  await until(()=>form.querySelector('[role=alert]'));
  check((await queued('pick-outbox')).length===0);
  stage='scan reserved serial and locations';
  fill(serial,serialNumbers[0]);
  const scans=()=>form.querySelectorAll('.camera-scan-control input');
  await until(()=>scans().length===2);
  fill(scans()[0],'A-01-01');
  fill(scans()[1],order.pickDestinationCode);
  await pause(100);
  form.requestSubmit();
  await until(async()=> (await queued('pick-outbox')).length===1);
  check((await queued('pick-outbox'))[0].ciphertext instanceof ArrayBuffer);
  check((await readOrder()).pickTask.status!=='completed');
  stage='synchronize serial pick';
  connect();
  await until(async()=> (await queued('pick-outbox')).length===0);
  check((await readOrder()).pickTask.status==='completed');
  const movements=(await api('movements')).filter(row=>row.lotCode==='CHROME-LOT');
  check(movements.length===3 && movements.every(row=>row.quantity===quantity));
  stage='ship and receive the same serial';
  const base='orders/'+orderId;
  const lineId=order.lines[0].id;
  const box=await api(base+'/packages',{packageCode:'CHROME-BOX',lines:[{lineId,quantity,serialNumbers}]});
  await api(base+'/ship',{packageIds:[box.id]});
  const lotId=(await readOrder()).lines[0].returnLots[0].lotId;
  await api(base+'/returns',{lineId,lotId,locationId:'loc-receiving',locationScanCode:'RCV-01',
    quantity,serialNumbers,reason:'Customer returned the item'});
  stage='review received return and zero retained value';
  await until(()=>document.querySelector('.connection-connected') && document.querySelector('.order-pricing'));
  connect();
  await until(()=>document.querySelectorAll('.order-pricing tfoot').length===4);
  const updated=document.querySelector('.order-pricing');
  if (!updated.open) updated.querySelector('summary').click();
  const totals=Array.from(updated.querySelectorAll('tfoot tr'),row=>row.lastElementChild.textContent);
  check(totals.slice(0,3).every(value=>value.includes('23.79')) && totals[3].includes('0.00'));
  check(updated.querySelectorAll('button').length===4);
  stage='review shipment value report';
  Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Reports')).click();
  await until(()=>document.querySelector('.report-tabs'));
  Array.from(document.querySelectorAll('.report-tabs button')).find(item=>item.textContent.includes('Shipment values')).click();
  await until(()=>document.querySelectorAll('.sales-summary strong').length===3);
  check(Array.from(document.querySelectorAll('.sales-summary strong')).every(item=>item.textContent.includes('0.00')));
  const download=document.querySelector('a[href*="/reports/sales/export"]');
  const csv=await (await realFetch(download.href)).text();
  stage='review draft journal for a fully returned shipment';
  document.querySelector('.sales-summary summary').click();
  const draft=await (await realFetch(document.querySelector('a[href*="/reports/sales/journal"]').href)).json();
  const entries=draft.entries.filter(entry=>entry.order===order.orderNumber);
  check(draft.status==='draft' && entries.length===2 && entries.every(entry=>entry.rule.version==='R1'));
  check(entries[0].postings[0].side==='debit' && entries[1].postings[0].side==='credit');
  check(entries.every(entry=>entry.postings[0].minor==='2379'));
  stage='review warehouse stock without a purchase cost';
  Array.from(document.querySelectorAll('.report-tabs button')).find(item=>item.textContent.includes('Stock valuation')).click();
  await until(()=>document.querySelector('.valuation-report tbody'));
  const stockRow=Array.from(document.querySelectorAll('.valuation-report tbody tr')).find(row=>row.cells[1]?.textContent===sku);
  check(stockRow && stockRow.cells[3].textContent==='—' && stockRow.cells[4].textContent==='No purchase receipt');
  stage='review historical stock and restore current report';
  const dayEnd=document.querySelector('input[name=asOf]');
  fill(dayEnd,'2000-02-29');
  dayEnd.form.requestSubmit();
  await until(()=>document.querySelector('.valuation-report p')?.textContent.includes('2000-02-29'));
  check(!document.querySelector('.valuation-report tbody').textContent.includes(sku));
  fill(dayEnd,'');
  dayEnd.form.requestSubmit();
  await until(()=>document.querySelector('.valuation-report tbody')?.textContent.includes(sku));
  stage='insert an approval before a notification using the workflow graph';
  stage='search local help and jump to workflows without a model';
  document.querySelector('.help-open').click();
  await until(()=>document.querySelector('.help-dialog[open] [data-guide=users]'));
  const helpSearch=document.querySelector('.help-dialog input');
  check(document.activeElement===helpSearch);
  fill(helpSearch,'how do I add a user');
  await until(()=>document.querySelector('.help-results details')?.dataset.guide==='users');
  document.querySelector('.help-results summary').click();
  check(document.querySelector('.help-results details[open]').textContent.includes('choose Add user'));
  fill(helpSearch,'workflow');
  await until(()=>document.querySelector('.help-results details')?.dataset.guide==='workflows');
  document.querySelector('.help-results summary').click();
  document.querySelector('.help-results details[open] button').click();
  await until(()=>!document.querySelector('.help-dialog[open]'));

  await until(()=>document.querySelector('.flow-edge button'));
  const graph=()=>Array.from(document.querySelectorAll('.flow-node')).map(node=>node.dataset.kind).join(',');
  check(graph()==='trigger,notification');
  document.querySelector('.flow-edge button').click();
  await until(()=>document.querySelector('[data-add=approval]'));
  document.querySelector('[data-add=approval]').click();
  await until(()=>graph()==='trigger,approval,notification');
  const workflowId=document.querySelector('.workflow-editor-body input').value;
  document.querySelector('.flow-node[data-kind=notification]').click();
  check(document.activeElement.closest('article')?.id==='workflow-step-1');
  stage='preview the approval stop on the graph';
  document.querySelector('.workflow-preview button').click();
  await until(()=>document.querySelector('.flow-node[data-kind=approval] small')?.textContent==='Waiting for approval');
  stage='drag the approval past the notification and check saved order';
  const transfer=new DataTransfer();
  const drag=(element,type)=>element.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer}));
  drag(document.querySelector('.flow-node[data-kind=approval]'),'dragstart');
  await pause(80);
  const edge=Array.from(document.querySelectorAll('.flow-edge')).at(-1);
  drag(edge,'dragover');
  drag(edge,'drop');
  await until(()=>graph()==='trigger,notification,approval' && !document.querySelector('.workflow-plan'));
  document.querySelector('.workflow-editor').requestSubmit();
  await until(()=>document.querySelector('.workflow-editor-body input').disabled);
  const saved=(await api('workflows')).find(row=>row.id===workflowId);
  check(!saved.active && saved.steps.map(step=>step.kind).join(',')==='notification,approval');
  stage='cancel and confirm workflow archiving';
  document.querySelector('.workflow-archive button').click();
  await until(()=>document.querySelector('.workflow-archive-confirm'));
  document.querySelector('.workflow-archive button').click();
  await until(()=>!document.querySelector('.workflow-archive-confirm'));
  check((await api('workflows')).some(row=>row.id===workflowId));
  document.querySelector('.workflow-archive button').click();
  await until(()=>document.querySelector('.workflow-archive-confirm'));
  document.querySelector('.workflow-archive-confirm').click();
  await until(()=>!document.querySelector('.workflow-archive') && !document.querySelector('.workflow-editor-body input').disabled);
  check(!(await api('workflows')).some(row=>row.id===workflowId));
  stage='preview a product created event using the graph';
  const preset=document.querySelector('#workflow-event-preset');
  check(JSON.parse(document.querySelector('.workflow-json-input').value).variance==='-1');
  preset.value='catalog.product.create';
  preset.dispatchEvent(new Event('change',{bubbles:true}));
  await until(()=>document.querySelector('.flow-node[data-kind=trigger]').textContent.includes('Product created'));
  check(JSON.parse(document.querySelector('.workflow-json-input').value).category==='Plants');
  document.querySelector('.flow-edge button').click();
  await until(()=>document.querySelector('[data-add=condition]'));
  document.querySelector('[data-add=condition]').click();
  await until(()=>graph()==='trigger,condition,notification');
  document.querySelector('.workflow-preview button').click();
  await until(()=>document.querySelector('.workflow-plan-status.completed'));
  stage='preview an email draft with product data without sending';
  document.querySelectorAll('.flow-edge button')[1].click();
  await until(()=>document.querySelector('[data-add=email_draft]'));
  document.querySelector('[data-add=email_draft]').click();
  await until(()=>graph()==='trigger,condition,email_draft,notification');
  fill(document.querySelector('#workflow-step-1 input[type=email]'),'review@example.test');
  fill(document.querySelector('#workflow-step-1 textarea'),'Review {{sku}}');
  document.querySelector('.workflow-preview button').click();
  await until(()=>document.querySelector('.workflow-plan pre')?.textContent.includes('Review MOSS-001'));
  check((await api('workflow-email-drafts')).length===0);
  stage='preview delivery as a request for administrator confirmation';
  document.querySelector('#workflow-step-2 .workflow-remove').click();
  await until(()=>graph()==='trigger,condition,email_draft');
  document.querySelectorAll('.flow-edge button')[2].click();
  await until(()=>document.querySelector('[data-add=email_send]'));
  document.querySelector('[data-add=email_send]').click();
  await until(()=>graph()==='trigger,condition,email_draft,email_send');
  document.querySelector('.workflow-preview button').click();
  await until(()=>document.querySelector('.workflow-plan pre')?.textContent.includes('requiresAdminConfirmation'));
  check((await api('workflow-email-drafts')).length===0);
  stage='preview optional Brain rewrite between draft and confirmation';
  document.querySelectorAll('.flow-edge button')[2].click();
  await until(()=>document.querySelector('[data-add=brain_rewrite]'));
  document.querySelector('[data-add=brain_rewrite]').click();
  await until(()=>graph()==='trigger,condition,email_draft,brain_rewrite,email_send');
  fill(document.querySelector('#workflow-step-2 select'),'formal');
  document.querySelector('.workflow-preview button').click();
  await until(()=>document.querySelector('.workflow-plan pre')?.textContent.includes('formal'));
  check(document.querySelector('.workflow-plan pre').textContent.includes('requiresAdminConfirmation'));
  check((await api('workflow-email-drafts')).length===0);
  stage='review shipment values without a model';
  Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Squirrel Brain')).click();
  await until(()=>document.querySelector('#assistant-message'));
  check((await ask('Shipment values warehouse WH-MAIN',1)).includes('1) Today'));
  const answer=await ask('1',2);
  check(answer.includes('WH-MAIN') && answer.includes('Gross') && answer.includes('0.00') && answer.includes('reports.sales'));
  const value=await ask('Stock value warehouse WH-MAIN',3);
  check(value.includes('WH-MAIN') && value.includes('Unpriced') && value.includes('reports.valuation'));
  const historic=await ask('Stock value warehouse WH-MAIN as of 2000-02-29',4);
  check(historic.includes('2000-02-29 UTC') && historic.includes('Priced lines 0') && historic.includes('WH-MAIN'));
  stage='keep stock value filters through multiple local clarifications';
  const choice=await ask('Lagerwert Lager WH-OTHER oder Lager WH-MAIN am 31.02.2000',5);
  check(choice.includes('2) WH-MAIN'));
  const dateQuestion=await ask('2',6);
  check(dateQuestion.includes('WH-MAIN') && dateQuestion.includes('YYYY-MM-DD'));
  const corrected=await ask('29.02.2000',7);
  check(corrected.includes('2000-02-29 UTC') && corrected.includes('WH-MAIN') && corrected.includes('reports.valuation'));
  stage='local serial and missing lot trace';
  const traceAnswer=await ask('Trace serial number CHROME-SN-1',8);
  check(traceAnswer.includes('SERIAL-CHROME') && traceAnswer.includes('CHROME-SN-1') && traceAnswer.includes('inventory.trace'));
  const stock=await ask('Stock SKU SERIAL-CHROME',9);
  check(stock.includes('Visible warehouses') && stock.includes('SERIAL-CHROME') && stock.includes('inventory.search'));
  const missingSku=await ask('Lot ABSENT',10);
  check(missingSku.includes('Which SKU') && !missingSku.includes('inventory.trace'));
  const clarifiedLot=await ask('SKU SERIAL-CHROME',11);
  check(clarifiedLot.includes('No matching trace evidence') && clarifiedLot.includes('inventory.trace'));
  stage='keep model-triggered SKU choices local after a change in visible matches';
  const navigate=label=>Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes(label)).click();
  navigate('Reports');
  await until(()=>!document.querySelector('#assistant-message'));
  const previousFetch=window.fetch;
  const requests=[];
  // Simulate the provider-facing endpoints. The selection goes to the real API,
  // where only one of the previously listed products is visible.
  window.fetch=async(url,options)=>{
    const active={status:'ready',providerId:'fixture',model:'fixture',remote:false};
    if (String(url).endsWith('/brain/status')) return Response.json(active);
    if (String(url).endsWith('/brain/configuration')) return Response.json({
      source:'environment',active,environment:active,localConfiguration:null,remoteChoices:[],
    });
    if (String(url).endsWith('/brain/assist')) {
      const request=JSON.parse(options.body);
      requests.push(request);
      if (!request.localOnly) return Response.json({status:'answered',providerId:'fixture',usedTools:[],
        ...(requests.length===1 ? {renderer:'trace-choice',answer:'Which SKU do you mean for serial number CHROME-SN-1?\n1) PRIVATE-SKU\n2) SERIAL-CHROME'}
          : {answer:'Ready'})});
    }
    return previousFetch(url,options);
  };
  try {
    navigate('Squirrel Brain');
    await until(()=>document.querySelector('#assistant-message'));
    check((await ask('Where is serial CHROME-SN-1 now?',1,false)).includes('PRIVATE-SKU'));
    check((await ask('2',2)).includes('matches changed'));
    check(requests[1].localOnly && requests[1].history.length===1);
    await ask('Show the warehouse summary',3,false);
    check(requests.length===3 && !requests[2].localOnly && requests[2].history.length===0);
  } finally { window.fetch=previousFetch; }
  check(csv.includes(order.orderNumber) && csv.includes('"Warehouse test","R1"') && csv.includes('"estimate","0","0","0"'));
}
async function verifyMandatory(password) {
  stage='mandatory enrollment after interrupted bootstrap';
  await loadUi();
  await until(()=>document.querySelector('.auth-password-input'));
  const field=document.querySelector('.auth-password-input');
  fill(field.form.querySelector('[autocomplete=username]'),'receiver');
  fill(field,password);
  await pause(100);
  field.form.requestSubmit();
  await until(()=>document.querySelector('#enroll-heading'));
  check(!document.querySelector('.app-shell'));
  check((await realFetch('/api/v1/inventory')).status===401);
  const secret=document.querySelector('.recovery-secret').textContent;
  check(!JSON.stringify(localStorage).includes(secret) && !JSON.stringify(sessionStorage).includes(secret));
  const code=await makeAuthenticator(secret);
  const form=document.querySelector('.auth-form');
  form.querySelector('[type=checkbox]').click();
  fill(form.querySelector('[name=password]'),password);
  fill(form.querySelector('[name=otp]'),await code(0));
  stage='mandatory MFA unlocks dashboard';
  form.requestSubmit();
  await until(()=>document.querySelector('.connection-connected'));
  document.querySelector('.profile-account').click();
  await until(()=>document.querySelector('.account-otp')?.textContent.includes('required'));
  check(!document.querySelector('.account-otp form'));
}
async function verifyAuthenticator(password) {
  await openApp();
  stage='set up authenticator';
  document.querySelector('.profile-account').click();
  await until(()=>document.querySelector('.account-otp form'));
  const setup=document.querySelector('.account-otp form');
  fill(setup.querySelector('[name=currentPassword]'),password);
  setup.requestSubmit();
  await until(()=>setup.querySelector('code'));
  const secret=setup.querySelector('code').textContent;
  const otp=await makeAuthenticator(secret);
  setup.querySelector('[type=checkbox]').click();
  fill(setup.querySelector('[name=otp]'),await otp(-1));
  setup.requestSubmit();
  stage='authenticator enrollment completes';
  await until(()=>document.querySelector('.account-otp [role=status]') && !setup.querySelector('code'));
  check((await api('auth/authenticator')).enabled);
  check(!JSON.stringify(localStorage).includes(secret) && !JSON.stringify(sessionStorage).includes(secret));
  document.querySelector('.sign-out-button').click();
  await verifyOtpLogin(password,otp);
}
async function makeAuthenticator(secret) {
  const bits=[...secret].map(ch=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch).toString(2).padStart(5,'0')).join('');
  const key=await crypto.subtle.importKey('raw',new Uint8Array(bits.match(/.{8}/g).map(group=>parseInt(group,2))),
    {name:'HMAC',hash:'SHA-1'},false,['sign']);
  async function otp(offset) {
    const counter=new DataView(new ArrayBuffer(8));
    counter.setBigUint64(0,BigInt(Math.floor(Date.now()/30000)+offset));
    const digest=new DataView(await crypto.subtle.sign('HMAC',key,counter));
    return String((digest.getUint32(digest.getUint8(19)&15)&0x7fffffff)%1000000).padStart(6,'0');
  }
  return otp;
}
async function verifyOtpLogin(password,otp) {
  stage='require authenticator after sign out';
  await until(()=>document.querySelector('.auth-password-input'));
  const field=document.querySelector('.auth-password-input');
  fill(field.form.querySelector('[autocomplete=username]'),'receiver');
  fill(field,password);
  await pause(100);
  field.form.requestSubmit();
  await until(()=>document.querySelector('.auth-error')?.textContent.includes('authenticator'));
  stage='sign in with fresh authenticator code';
  fill(field.form.querySelector('[name=otp]'),await otp(0));
  await pause(100);
  field.form.requestSubmit();
  await until(()=>document.querySelector('.app-shell') && document.querySelector('.connection-connected'));
}
async function verifySessions(password) {
  stage='create another session';
  const login=await realFetch('/api/v1/auth/login',{method:'POST',credentials:'omit',
    headers:{'content-type':'application/json'},body:JSON.stringify({username:'receiver',password})});
  check(login.ok);
  const initial=await api('auth/sessions');
  check(initial.length===2);
  const current=initial.find(item=>item.current);
  await openApp();
  stage='account session list';
  document.querySelector('.profile-account').click();
  const sessions=()=>document.querySelectorAll('.account-session');
  await until(()=>sessions().length===2);
  check(document.querySelectorAll('.session-select').length===1);
  check(document.querySelector('.account-sessions').textContent.includes('Chrome'));
  stage='cancel remote sign-out';
  document.querySelector('.session-select').click();
  await until(()=>document.querySelector('.session-cancel'));
  document.querySelector('.session-cancel').click();
  await until(()=>!document.querySelector('.session-cancel'));
  check((await api('auth/sessions')).length===2);
  stage='confirm remote sign-out';
  document.querySelector('.session-select').click();
  await until(()=>document.querySelector('.session-end'));
  document.querySelector('.session-end').click();
  await until(()=>sessions().length===1 && !document.querySelector('.session-select'));
  const remaining=await api('auth/sessions');
  check(remaining.length===1 && remaining[0].current && remaining[0].handle===current.handle);
  stage='generate a saved code with password confirmation';
  const issue=document.querySelector('.account-recovery form');
  fill(issue.querySelector('[name=currentPassword]'),password);
  issue.requestSubmit();
  await until(()=>document.querySelector('.recovery-secret'));
  const code=document.querySelector('.recovery-secret').textContent;
  check(code.length===53);
  document.querySelector('.recovery-result button').click();
  await until(()=>!document.querySelector('.recovery-secret'));
  document.querySelector('.sign-out-button').click();
  stage='reset password from the sign-in screen';
  await until(()=>document.querySelector('.auth-forgot-link'));
  document.querySelector('.auth-forgot-link').click();
  await until(()=>document.querySelector('.recovery-form'));
  const recovery=document.querySelector('.recovery-form');
  const next=crypto.randomUUID();
  fill(recovery.querySelector('[autocomplete=username]'),'receiver');
  fill(recovery.querySelector('[name=code]'),code);
  fill(recovery.querySelector('[name=newPassword]'),next);
  fill(recovery.querySelector('[name=repeatPassword]'),next);
  await pause(100);
  recovery.requestSubmit();
  await until(()=>document.querySelector('.recovery-secret'));
  const replacement=document.querySelector('.recovery-secret').textContent;
  check(replacement!==code && replacement.length===53);
  check(!JSON.stringify(localStorage).includes(replacement) && !JSON.stringify(sessionStorage).includes(replacement));
  stage='sign in with recovered password';
  document.querySelector('.recovery-result button').click();
  await until(()=>document.querySelector('.auth-password-input'));
  const loginField=document.querySelector('.auth-password-input');
  fill(loginField,next);
  await pause(100);
  loginField.form.requestSubmit();
  await until(()=>document.querySelector('.app-shell') && document.querySelector('.connection-connected'));
  check((await api('auth/me')).user.username==='receiver');
}
async function verify() {
  localStorage.setItem('squirrel.ui-locale.v1','en');
  const password=crypto.randomUUID();
  if (scenario.startsWith('setup-')) {
    const samples=scenario.endsWith('-samples');
    const reset=scenario.startsWith('setup-reset-');
    stage='wizard '+(samples?'English sample workspace':'German empty workspace');
    localStorage.setItem('squirrel.ui-locale.v1',samples?'en':'de');
    await loadUi();
    await until(()=>document.querySelector('.auth-form .auth-submit'));
    if(reset){
      stage='one-time code '+scenario;
      const field=document.querySelector('input[name=bootstrapToken]');
      check(field.closest('label').textContent.includes(samples?'One-time setup code':'Einmaliger Einrichtungscode'));
      fill(field,'__RESET_TEST_CODE__');
      await until(()=>!document.querySelector('.auth-submit').disabled);
    }
    document.querySelector('.auth-submit').click();
    await until(()=>document.querySelector('input[name=sampleData]'));
    const choice=document.querySelector('input[name=sampleData]');
    check(choice.checked===!reset && choice.closest('label').textContent.includes(samples?'Include sample data':'Beispieldaten anlegen'));
    if(choice.checked!==samples) choice.click();
    if (!samples) {
      document.querySelector('.setup-actions button[type=button]').click();
      await until(()=>!document.querySelector('input[name=sampleData]'));
      document.querySelector('.auth-submit').click();
      await until(()=>document.querySelector('input[name=sampleData]'));
      check(!document.querySelector('input[name=sampleData]').checked);
    }
    fill(document.querySelector('[autocomplete=name]'),'Wizard Owner');
    fill(document.querySelector('[autocomplete=username]'),'wizard-owner');
    for(const field of document.querySelectorAll('input[type=password]')) fill(field,password);
    await until(()=>!document.querySelector('.auth-submit').disabled);
    document.querySelector('.auth-submit').click();
    await until(()=>document.querySelector('.app-shell') && document.querySelector('.connection-connected'));
    const catalog=await api('catalog');
    check(catalog.products.length===(samples?4:0));
    check((await api('orders')).length===(samples?1:0));
    check((await api('warehouses')).length===(samples?1:0));
    stage='dashboard figures, icons and warehouse shortcuts '+scenario;
    const dashboard=await api('dashboard');
    // Connectivity can turn green before the first workspace snapshot has rendered.
    stage='wait for dashboard snapshot '+scenario;
    await until(()=>document.querySelector('.metric-grid .metric-card .metric-value')?.textContent===String(dashboard.productCount));
    const cards=[...document.querySelectorAll('.metric-grid .metric-card')];
    stage='dashboard cards and icons '+scenario;
    check(cards.length===8 && cards.every(card=>card.querySelector('.metric-icon[aria-hidden=true] svg')));
    const keys=['productCount','onHand','lowStockCount','openOrderCount','customerCount','pendingQualityCount','openPurchaseOrderCount','warehouseCount'];
    cards.forEach((card,index)=>{
      stage='dashboard value and width '+keys[index]+' '+scenario;
      const expected=new Intl.NumberFormat(samples?'en-US':'de-DE').format(Number(dashboard[keys[index]]));
      check(card.querySelector('.metric-value').textContent===expected && card.scrollWidth<=card.clientWidth);
    });
    if(reset) return;
    stage='dashboard customer label and warehouse shortcuts '+scenario;
    check(cards[4].textContent.includes(samples?'Customers with orders':'Kunden mit Aufträgen'));
    check(document.querySelectorAll('.quick-actions .action-icon svg').length===(samples?4:0));
    if (samples) check(document.querySelector('.quick-actions').textContent.includes('Record a supplier delivery'));
    if (samples) {
      stage='verify production scripts in the installed offline shell';
      await navigator.serviceWorker.register('/service-worker.js');
      await navigator.serviceWorker.ready;
      const shell=(await caches.keys()).find(name=>name.startsWith('squirrel-shell-'));
      check(shell);
      const cache=await caches.open(shell);
      const paths=(await cache.keys()).map(request=>new URL(request.url).pathname);
      for (const prefix of ['index','translations','react','AssistantPage']) {
        const path=paths.find(value=>value.startsWith('/assets/'+prefix+'-') && value.endsWith('.js'));
        check(path && (await cache.match(path))?.ok);
      }
      check(!paths.some(path=>path.startsWith('/api/')));
      stage='mark a product across inventory locations';
      const navigate=label=>Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes(label)).click();
      navigate('Inventory');
      await until(()=>document.querySelector('.handling-tools summary'));
      document.querySelector('.handling-tools summary').click();
      fill(document.querySelector('.handling-tools details select'),'MOSS-001');
      await until(()=>document.querySelector('.handling-tools input[value=fragile]'));
      document.querySelector('.handling-tools input[value=fragile]').click();
      document.querySelector('.handling-tools form').requestSubmit();
      await until(()=>document.querySelector('.inventory-panel tbody .handling-tag.fragile'));
      stage='mark one lot and filter the location rows';
      const batch=document.querySelectorAll('.handling-tools details select')[1];
      fill(batch,batch.options[1].value);
      await until(()=>!document.querySelector('.handling-tools input[value=fragile]').checked);
      document.querySelector('.handling-tools input[value=corrosive]').click();
      document.querySelector('.handling-tools form').requestSubmit();
      await until(()=>document.querySelector('.inventory-panel tbody .handling-tag.corrosive'));
      fill(document.querySelector('.handling-tools select'),'corrosive');
      await until(()=>document.querySelectorAll('.inventory-panel tbody tr').length===2);
      for(const row of document.querySelectorAll('.inventory-panel tbody tr')){
        check(row.querySelector('.fragile svg') && row.querySelector('.corrosive svg') &&
          row.textContent.includes('MOSS-001') && row.textContent.includes('Corrosive'));
      }
      stage='product and lot warnings on the picking screen';
      navigate('Orders');
      await until(()=>document.querySelector('.pick-handling .corrosive'));
      check(document.querySelector('.pick-handling .fragile'));
    }
    return;
  }
  if(scenario==='reset' && sessionStorage.getItem('confirm-reset')){
    stage='post-reset setup requires code';
    await loadUi();
    await until(()=>document.querySelector('.auth-form [name=bootstrapToken]'));
    check(!document.querySelector('.app-shell'));
    return;
  }
  const admin=await api('auth/bootstrap',{username:'receiver',displayName:'Receiving Test',password});
  if (scenario==='mandatory') {
    check(admin.enrollment && !admin.csrfToken);
    return verifyMandatory(password);
  }
  csrf=admin.csrfToken;
  if(scenario==='reset'){
    stage='operator-enabled reset confirmation';
    const tenant=(await api('auth/me')).tenantId;
    await openApp();
    Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Users')).click();
    await until(()=>document.querySelector('.reset-preview'));
    const preview=document.querySelector('.reset-preview');
    preview.querySelector('summary').click();
    preview.querySelector('button').click();
    await until(()=>preview.querySelector('input[name=currentPassword]'));
    fill(preview.querySelector('input[name=currentPassword]'),password);
    preview.querySelector('.reset-prepare form button').click();
    await until(()=>preview.querySelector('.reset-prepare > .button-primary'));
    preview.querySelector('.reset-prepare > .button-primary').click();
    await until(()=>preview.querySelector('.reset-final'));
    const confirm=preview.querySelector('.reset-final button');
    const choice=preview.querySelector('[name=acceptLoss]');
    const field=preview.querySelector('[name=typedTenant]');
    check(!choice.checked && !field.value && confirm.disabled);
    choice.click();
    fill(field,tenant+' ');
    await new Promise(resolve=>setTimeout(resolve,100));
    check(confirm.disabled);
    fill(field,tenant);
    await until(()=>!confirm.disabled);
    sessionStorage.setItem('confirm-reset','1');
    confirm.click();
    await until(()=>preview.querySelector('[role=alert]'));
    throw Error('reset rejected');
  }
  if (scenario==='authenticator') return verifyAuthenticator(password);
  if (scenario==='sessions') return verifySessions(password);
  if (scenario==='employees') {
    stage='preview employee CSV and block duplicate usernames';
    await openApp();
    Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Users')).click();
    await until(()=>document.querySelector('.employee-import'));
    const panel=document.querySelector('.employee-import');
    panel.querySelector('summary').click();
    const upload=async rows=>{
      const input=panel.querySelector('input[type=file]');
      const files=new DataTransfer();
      files.items.add(new File(['username,displayName,role,warehouseGrants\n'+rows],'team.csv',{type:'text/csv'}));
      input.files=files.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
      await until(()=>!input.disabled && panel.querySelector('tbody'));
    };
    await upload('hazel,Hazel,operator,WH-MAIN:edit\nHAZEL,Hazel,viewer,WH-MAIN:edit');
    check(panel.textContent.includes('Duplicate in file') && panel.textContent.includes('Check warehouse'));
    check(!panel.querySelector('.button-primary'));
    stage='confirm CSV users and verify permissions';
    await upload('hazel,Hazel,operator,WH-MAIN:edit\nrowan,Rowan,viewer,WH-MAIN:view');
    check(panel.querySelector('.button-primary')?.disabled && (await api('users')).length===1);
    panel.querySelector('input[type=checkbox]').click();
    await until(()=>panel.querySelector('.button-primary')?.disabled===false);
    panel.querySelector('.button-primary').click();
    await until(()=>panel.querySelectorAll('tbody code').length===2 && !panel.querySelector('.text-button').disabled);
    const users=await api('users');
    check(users.length===3);
    for(const [username,role,level] of [['hazel','operator','edit'],['rowan','viewer','view']]){
      const account=users.find(user=>user.username===username);
      check(account.role===role && account.warehouseGrants.length===1 && account.warehouseGrants[0].warehouseId==='warehouse-main' && account.warehouseGrants[0].accessLevel===level);
    }
    check(new Set(Array.from(panel.querySelectorAll('tbody code'),el=>el.textContent)).size===2);
    panel.querySelector('.text-button').click();
    await until(()=>!panel.querySelector('tbody'));
    await upload('Hazel,Hazel,operator,WH-MAIN:edit');
    check(panel.textContent.includes('Account already exists') && !panel.querySelector('.button-primary'));
    stage='admin can inspect the workspace without a destructive action';
    const preview=document.querySelector('.reset-preview');
    preview.querySelector('summary').click();
    preview.querySelector('button').click();
    await until(()=>preview.querySelector('dl'));
    check(preview.querySelector('dd').textContent==='3');
    check(preview.querySelectorAll('button').length===2);
    stage='admin confirms identity and prepares an isolated workspace backup';
    fill(preview.querySelector('input[name=currentPassword]'),password);
    preview.querySelector('.reset-prepare form button').click();
    await until(()=>preview.querySelector('.reset-prepare > .button-primary'));
    check(!preview.querySelector('input[type=password]'));
    preview.querySelector('.reset-prepare > .button-primary').click();
    await until(()=>preview.querySelector('.reset-receipt'));
    check(preview.querySelector('.reset-receipt').textContent.includes('Recovery verified'));
    check(preview.querySelectorAll('.reset-receipt code').length===2);
    check(!preview.querySelector('.reset-final'));
    check(!preview.textContent.includes(password));
    preview.querySelector('.reset-prepare > .button-secondary').click();
    await until(()=>preview.querySelector('.reset-prepare form'));
    check((await api('users')).length===3);
    return;
  }
  if (scenario==='receiving-pages') return verifyReceivingPages();
  if (scenario==='picking') return verifyPick();
  const supplier=await api('suppliers',{name:'Offline Supply'});
  const order=await api('purchase-orders',{supplierId:supplier.id,warehouseId:'warehouse-main',lines:[{sku:'MOSS-001',quantity:'5'}]});
  const lot='OFFLINE-PO/01';
  const balance=async code=>(await api('inventory')).find(row=>row.sku==='MOSS-001' && row.locationCode===code);
  const starting=Number((await balance('A-01-01')).onHand);
  await openApp();
  Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Squirrel Brain')).click();
  await until(()=>document.querySelector('#assistant-message'));
  stage='ask Brain for permission-aware user navigation without a provider';
  const userHelp=await ask('How do I add a user?',1);
  check(userHelp.includes('choose Add user') && userHelp.includes('help.search'));
  stage='offline receipt form';
  const form=await offlineForm('.offline-receipt-form');
  const scan=form.querySelector('.camera-scan-control input');
  const lotField=form.querySelector('input[maxlength="64"]');
  fill(scan,'WRONG');
  fill(form.querySelector('input[type=number]'),'2');
  fill(lotField,'INVALID LOT!');
  check(lotField.validity.patternMismatch);
  fill(lotField,lot);
  await pause(100);
  form.requestSubmit();
  stage='incorrect receipt location rejected';
  await until(()=>form.querySelector('[role=alert]'));
  check((await queued('receipt-outbox')).length===0);
  fill(scan,'RCV-01');
  await pause(100);
  form.requestSubmit();
  stage='receipt stored locally';
  await until(async()=> (await queued('receipt-outbox')).length===1);
  // IndexedDB commits before the UI finishes reloading the queue. Do not
  // reconnect until the offline form has actually handed off the receipt.
  const receiptReady=()=>document.querySelector('.offline-queue-row strong')?.textContent.includes('MOSS-001')
    && document.querySelector('.page-heading button:enabled');
  stage='receipt visible and ready to sync';
  await until(()=>!form.isConnected && receiptReady());
  check((await queued('receipt-outbox'))[0].ciphertext instanceof ArrayBuffer);
  check((await balance('RCV-01')).onHand==='0');
  stage='first receipt request reached the server';
  awaitingReceipt=true;
  connect();
  await until(()=>attempts.length>0);
  awaitingReceipt=false;
  stage='no dashboard refresh before receipt synchronization';
  check(!prematureRefresh);
  stage='first receipt committed before disconnect';
  check(attempts[0].status===201 && attempts[0].key);
  stage='offline queue ready after lost receipt reply';
  await until(()=>document.querySelector('.offline-deadline') && receiptReady());
  check(attempts.length===1);
  check((await queued('receipt-outbox')).length===1);
  stage='replay after lost reply';
  connect();
  await until(async()=>attempts.length>=2 && (await queued('receipt-outbox')).length===0);
  check(attempts.length===2 && attempts[1].key===attempts[0].key && attempts[1].replay==='true');
  stage='purchase order and quality totals';
  const po=(await api('purchase-orders')).find(item=>item.id===order.id);
  check(po.status==='partially_received' && po.lines[0].received==='2' && po.lines[0].outstanding==='3');
  const inbound=await balance('RCV-01');
  check(inbound.onHand==='2' && inbound.available==='0' && inbound.lots.find(row=>row.lotCode===lot).pendingInspection==='2');
  stage='open receiving after reconnect';
  await until(()=>document.querySelector('.connection-connected') && !document.querySelector('.offline-deadline'));
  Array.from(document.querySelectorAll('.nav-item')).find(item=>item.textContent.includes('Receiving')).click();
  stage='inspection form';
  await until(()=>document.querySelector('.quality-form'));
  const inspection=document.querySelector('.quality-form');
  fill(inspection.querySelector('.quality-reason-field input'),'Incoming sample accepted');
  fill(inspection.querySelector('.camera-scan-control input'),'RCV-01');
  await pause(100);
  inspection.requestSubmit();
  stage='inspection creates putaway';
  await until(()=>document.querySelector('.putaway-task-form'));
  stage='offline putaway form';
  const putaway=await offlineForm('.offline-putaway-form');
  const destination=putaway.querySelector('select');
  fill(destination,Array.from(destination.options).find(option=>option.textContent.includes('A-01-01')).value);
  await pause(100);
  const scans=putaway.querySelectorAll('.camera-scan-control input');
  fill(scans[0],'RCV-01');
  fill(scans[1],'WRONG');
  await pause(100);
  putaway.requestSubmit();
  stage='incorrect putaway destination rejected';
  await until(()=>putaway.querySelector('[role=alert]'));
  check((await queued('putaway-outbox')).length===0);
  fill(scans[1],'A-01-01');
  await pause(100);
  putaway.requestSubmit();
  stage='putaway queued';
  await until(async()=> (await queued('putaway-outbox')).length===1);
  check((await queued('putaway-outbox'))[0].ciphertext instanceof ArrayBuffer);
  check((await balance('RCV-01')).onHand==='2');
  stage='putaway synchronized';
  connect();
  await until(async()=> (await queued('putaway-outbox')).length===0);
  check((await balance('RCV-01')).onHand==='0');
  const target=await balance('A-01-01');
  check(Number(target.onHand)===starting+2 && target.lots.find(row=>row.lotCode===lot).available==='2');
  const moves=(await api('movements')).filter(row=>row.lotCode===lot);
  check(moves.length===2 && moves.every(row=>row.quantity==='2'));
}
verify().then(()=> 'passed',error=>stage+' '+error.message).then(status=>realFetch('/signal.txt?result='+encodeURIComponent(status),signalOptions));
