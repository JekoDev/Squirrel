import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextCronOccurrence, parseWorkflowDefinition, planWorkflow, WorkflowDefinitionError } from '../packages/domain/src/workflows.ts';

const definition = {
  schemaVersion: 1,
  id: 'inventory.review-count-variance',
  name: 'Review count variances',
  trigger: { eventType: 'inventory.count.post' },
  steps: [
    { id: 'variance-only', kind: 'condition', field: 'event.payload.details.variance', operator: 'not_equals', value: '0' },
    { id: 'manager-review', kind: 'approval', message: 'Review this inventory count adjustment.', expiresAfterMinutes: 1440 },
    { id: 'notify-reviewer', kind: 'notification', severity: 'warning', title: 'Count adjustment approved', message: 'A reviewed count adjustment is ready for follow-up.' },
  ],
};

const event = {
  id: 'event-1', tenantId: 'tenant-demo', eventType: 'inventory.count.post', aggregateType: 'inventory_movement',
  aggregateId: 'movement-1', payload: { actorId: 'user-1', details: { variance: '-2', sku: 'MOSS-001' } },
  occurredAt: '2026-12-03T10:00:00.000Z',
};

test('workflow contract plans deterministic conditions, approval pause and notification without side effects', () => {
  const parsed = parseWorkflowDefinition(definition);
  const waiting = planWorkflow(parsed, event);
  assert.equal(waiting.status, 'waiting_approval');
  assert.deepEqual(waiting.steps.map(({ stepId, status }) => ({ stepId, status })), [
    { stepId: 'variance-only', status: 'completed' },
    { stepId: 'manager-review', status: 'waiting_approval' },
  ]);
  assert.equal(waiting.nextStepIndex, 2);

  const approved = planWorkflow(parsed, event, { 'manager-review': 'approved' });
  assert.equal(approved.status, 'completed');
  assert.equal(approved.steps[1].status, 'approved');
  assert.deepEqual(approved.steps[2].result, {
    severity: 'warning', title: 'Count adjustment approved', message: 'A reviewed count adjustment is ready for follow-up.',
  });

  const rejected = planWorkflow(parsed, event, { 'manager-review': 'rejected' });
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.steps[2].status, 'skipped');
});

test('workflow conditions can skip later steps and numeric comparisons stay typed', () => {
  const conditionOnly = {
    schemaVersion: 1, id: 'inventory.large-count-variance', name: 'Large count variance',
    trigger: { eventType: 'inventory.count.post' },
    steps: [
      { id: 'large-only', kind: 'condition', field: 'event.payload.details.delta', operator: 'greater_than', value: 5 },
      { id: 'notify', kind: 'notification', severity: 'notice', title: 'Review', message: 'Review count.' },
    ],
  };
  const skipped = planWorkflow(conditionOnly, { ...event, payload: { actorId: 'user-1', details: { delta: '6' } } });
  assert.equal(skipped.status, 'skipped', 'numeric strings are not silently coerced to numbers');
  assert.equal(skipped.steps[1].status, 'skipped');

  const matched = planWorkflow(conditionOnly, { ...event, payload: { actorId: 'user-1', details: { delta: 6 } } });
  assert.equal(matched.status, 'completed');
});

test('workflow validation rejects executable expressions, unsafe paths and unknown properties', () => {
  assert.throws(() => parseWorkflowDefinition({ ...definition, run: 'process.env' }), WorkflowDefinitionError);
  assert.throws(() => parseWorkflowDefinition({ ...definition, trigger: { eventType: 'workflow.approval.approved' } }), WorkflowDefinitionError);
  assert.throws(() => parseWorkflowDefinition({ ...definition, steps: [
    { id: 'unsafe', kind: 'condition', field: 'event.payload.details.__proto__', operator: 'equals', value: 'x' },
  ] }), WorkflowDefinitionError);
  assert.throws(() => parseWorkflowDefinition({ ...definition, steps: [
    { id: 'code', kind: 'condition', field: 'event.payload.details.sku', operator: 'equals', value: 'x', expression: '1 + 1' },
  ] }), WorkflowDefinitionError);
  assert.throws(() => planWorkflow(definition, { ...event, eventType: 'orders.ship' }), WorkflowDefinitionError);
});

test('cron schedules use validated IANA local time while old definitions default to UTC', () => {
  const scheduled = {
    schemaVersion: 1, id: 'inventory.weekday-check', name: 'Weekday check',
    trigger: { type: 'cron', expression: '0 9 * * MON-FRI' },
    steps: [{ id: 'notify', kind: 'notification', severity: 'info', title: 'Check', message: 'Review stock.' }],
  };
  assert.equal(parseWorkflowDefinition(scheduled).trigger.timeZone, 'UTC');
  assert.equal(nextCronOccurrence('0 9 * * MON-FRI', '2025-01-05T23:00:00.000Z', 'Europe/Berlin'), '2025-01-06T08:00:00.000Z');
  assert.equal(nextCronOccurrence('0 9 * * MON-FRI', '2025-07-06T22:00:00.000Z', 'Europe/Berlin'), '2025-07-07T07:00:00.000Z');
  assert.equal(nextCronOccurrence('* * * * *', '2025-01-01T10:00:30.000Z'), '2025-01-01T10:01:00.000Z');
  assert.throws(() => parseWorkflowDefinition({ ...scheduled, trigger: { ...scheduled.trigger, timeZone: 'Mars/Olympus' } }), WorkflowDefinitionError);
});

test('cron skips daylight-saving gaps and preserves both repeated local times', () => {
  assert.equal(nextCronOccurrence('30 2 * * *', '2025-03-30T00:00:00.000Z', 'Europe/Berlin'), '2025-03-31T00:30:00.000Z');
  assert.equal(nextCronOccurrence('30 2 * * *', '2025-10-25T23:59:00.000Z', 'Europe/Berlin'), '2025-10-26T00:30:00.000Z');
  assert.equal(nextCronOccurrence('30 2 * * *', '2025-10-26T00:45:00.000Z', 'Europe/Berlin'), '2025-10-26T01:30:00.000Z');
});

test('email drafts use fixed recipients, literal substitutions and stop on missing data',()=>{
  const draft={id:'draft',kind:'email_draft',recipient:'team@example.test',subject:'Check {{sku}}',message:'Variance {{variance}}'};
  const flow={...definition,steps:[draft,definition.steps[2]]};
  assert.deepEqual(planWorkflow(flow,event).steps[0].result,{
    kind:'email_draft',recipient:'team@example.test',subject:'Check MOSS-001',message:'Variance -2',
  });
  const special=structuredClone(event);
  special.payload.details.sku='{{name}}\r\nBcc: other';
  assert.equal(planWorkflow(flow,special).steps[0].result.subject,'Check {{name}}  Bcc: other');
  delete special.payload.details.sku;
  const missing=planWorkflow(flow,special);
  assert.equal(missing.status,'skipped');
  assert.deepEqual(missing.steps.map(s=>s.status),['skipped','skipped']);
  assert.deepEqual(missing.steps[0].result.fields,['sku']);
  for (const invalid of [{recipient:'{{sku}}@example.test'},{recipient:'x@y.test\nBcc: foo@test.com'},
    {recipient:'a@example.test,b@example.test'},{subject:'line\nbreak'},{message:'{{actorId}}'},
    {message:'{{constructor}}'},{send:true}]) {
    assert.throws(()=>parseWorkflowDefinition({...flow,steps:[{...draft,...invalid}]}),WorkflowDefinitionError);
  }
  const gated={...flow,steps:[definition.steps[1],draft]};
  assert.equal(planWorkflow(gated,event).steps.length,1);
  assert.equal(planWorkflow(gated,event,{'manager-review':'rejected'}).steps[1].status,'skipped');
  assert.equal(planWorkflow(gated,event,{'manager-review':'approved'}).steps[1].result.subject,'Check MOSS-001');
});
