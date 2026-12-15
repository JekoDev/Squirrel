import {suggestDraft} from '../apps/api/src/workflow-brain.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {configuredMailRelay} from '../apps/api/src/workflow-mail.ts';
import {planWorkflow,parseWorkflowDefinition,WorkflowDefinitionError} from '../packages/domain/src/workflows.ts';
import {workflowEventPresets} from '../packages/domain/src/workflow-events.ts';

for(const eventType of ['orders.create_and_reserve','procurement.purchase_order.create']){
  test(eventType+' filters the warehouse, renders a bounded draft and keeps delivery pending',()=>{
    const preset=workflowEventPresets.find(p=>p.eventType===eventType);
    const definition=parseWorkflowDefinition({schemaVersion:1,id:'order-review',name:'Orders',trigger:{eventType},steps:[
      {id:'site',kind:'condition',field:'event.payload.details.warehouseCode',operator:'equals',value:'WH-MAIN'},
      {id:'draft',kind:'email_draft',recipient:'ops@example.test',subject:'Order {{orderNumber}}',
        message:'Warehouse {{warehouseCode}}'+(preset.aggregateType==='order'?' · {{backorderedQuantity}}':'')},
      {id:'send',kind:'email_send'},
    ]});
    const plan=details=>planWorkflow(definition,{id:'event-1',tenantId:'tenant',eventType,
      aggregateType:preset.aggregateType,aggregateId:'order-1',occurredAt:'2026-12-15T12:00:00Z',
      payload:{actorId:'staff',details}});
    const result=plan(preset.details);
    assert.equal(result.steps[1].result.subject,'Order '+preset.details.orderNumber);
    assert.equal(result.steps[1].result.message,'Warehouse WH-MAIN'+(preset.aggregateType==='order'?' · 3':''));
    assert.equal(result.steps[1].result.delivery,'pending');
    assert.equal(result.steps[2].result.requiresAdminConfirmation,true);
    assert.equal(plan({...preset.details,warehouseCode:'OTHER'}).steps[1].status,'skipped');
    const incomplete=plan({...preset.details,orderNumber:null});
    assert.deepEqual(incomplete.steps[1].result.fields,['orderNumber']);
    assert.equal(incomplete.steps[2].status,'skipped');
  });
}

test('mail relay requires explicit tenant, recipient and HTTPS acceptance',async()=>{
  const config={SQUIRREL_MAIL_TENANT:'a',SQUIRREL_MAIL_RECIPIENTS:'ops@example.test, review@example.test',
    SQUIRREL_MAIL_RELAY_TOKEN:'test-only',SQUIRREL_MAIL_RELAY_URL:'https://relay.example.test/deliver'};
  const calls=[];
  let status=202;
  const localTransport=async (url,options)=>{
    calls.push({url:url.href,options});
    return new Response(null,{status});
  };
  assert.equal(configuredMailRelay({},localTransport),undefined);
  for (const url of ['http://example.test','https://user@example.test','https://example.test/?x=1']) {
    assert.throws(()=>configuredMailRelay({...config,SQUIRREL_MAIL_RELAY_URL:url},localTransport));
  }
  const relay=configuredMailRelay(config,localTransport);
  const request={tenantId:'a',idempotencyKey:'ab'.repeat(32),recipient:'ops@example.test',subject:'Test',message:'Review'};
  await assert.rejects(relay.submit({...request,tenantId:'b'}));
  await assert.rejects(relay.submit({...request,recipient:'other@example.test'}));
  assert.equal(calls.length,0);
  await relay.submit(request);
  assert.equal(calls[0].url,config.SQUIRREL_MAIL_RELAY_URL);
  const {options}=calls[0];
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'error');
  assert.equal(options.headers['idempotency-key'],request.idempotencyKey);
  assert.equal(options.headers.authorization,'Bearer test-only');
  assert.deepEqual(JSON.parse(options.body),request);
  status=500;
  await assert.rejects(relay.submit(request));
});

test('delivery can only be requested as the last step after a draft',()=>{
  const draft={id:'draft',kind:'email_draft',recipient:'ops@example.test',subject:'Test',message:'Review'};
  const request={id:'send',kind:'email_send'};
  const parse=steps=>parseWorkflowDefinition({schemaVersion:1,id:'review',name:'Review',trigger:{eventType:'catalog.product.create'},steps});
  for (const invalid of [[request],[request,draft],[draft,request,{...draft,id:'next'}],[draft,{...request,recipient:'other@example.test'}]]) {
    assert.throws(()=>parse(invalid),WorkflowDefinitionError);
  }
  assert.deepEqual(parse([draft,request]).steps,[draft,request]);
});

test('Brain draft review is local only and rejects tool calls or invalid text',async()=>{
  const provider={remote:true,complete:async()=>{throw new Error('unexpected request');}};
  await assert.rejects(suggestDraft(provider,'Review','friendly'),{code:'LOCAL_MODEL_REQUIRED'});
  await assert.rejects(suggestDraft(null,'Review','friendly'),{code:'LOCAL_MODEL_REQUIRED'});
  provider.remote=false;
  await assert.rejects(suggestDraft(provider,'Review','unknown'),{code:'INVALID_TONE'});
  await assert.rejects(suggestDraft(provider,'Review','friendly'),{code:'BRAIN_REWRITE_FAILED'});
  for (const content of ['12 MOSS-002','twelve MOSS-001','12 MOSS-001 12','-12 MOSS-001','12.5 MOSS-001']) {
    provider.complete=async()=>({content,toolCalls:[]});
    await assert.rejects(suggestDraft(provider,'12 MOSS-001','formal'),{code:'BRAIN_REWRITE_INVALID'});
  }
  for(const response of [{content:'Text',toolCalls:[{name:'send'}]},{content:'',toolCalls:[]},
    {content:'a'.repeat(4001),toolCalls:[]},{content:'a\u202eb',toolCalls:[]}]) {
    provider.complete=async()=>response;
    await assert.rejects(suggestDraft(provider,'Review','formal'),{code:'BRAIN_REWRITE_INVALID'});
  }
});

test('Brain is optional, constrained to draft text and cannot introduce delivery',()=>{
  const draft={id:'draft',kind:'email_draft',recipient:'ops@example.test',subject:'Test',message:'Review'};
  const brain={id:'review',kind:'brain_rewrite',tone:'formal'};
  const send={id:'send',kind:'email_send'};
  const parse=steps=>parseWorkflowDefinition({schemaVersion:1,id:'review',name:'Review',trigger:{eventType:'catalog.product.create'},steps});
  for (const invalid of [[brain],[draft,{...brain,tone:'other'}],[draft,{...brain,recipient:'new@example.test'}],
    [draft,send,brain],[draft,brain,{...draft,id:'next'}]]) {
    assert.throws(()=>parse(invalid),WorkflowDefinitionError);
  }
  const plan=planWorkflow(parse([draft,brain]),{id:'sample',tenantId:'tenant',eventType:'catalog.product.create',
    aggregateType:'product',aggregateId:'product-1',occurredAt:'2026-12-14T12:00:00Z',payload:{actorId:'tester',details:{}}});
  assert.equal(plan.steps[0].result.brainTone,'formal');
  assert.equal(plan.steps[0].result.delivery,undefined);
  assert.equal(plan.steps[1].result.mode,'optional_local_review');
});
