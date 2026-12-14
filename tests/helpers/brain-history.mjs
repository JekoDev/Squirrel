import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createBrainHistory} from '../../apps/api/src/brain-history.ts';

export async function verifyHistory(store,tenantId,actorId,otherTenant){
  const env={SQUIRREL_AI_HISTORY_TENANTS:tenantId+','+otherTenant,SQUIRREL_AI_HISTORY_KEY:randomBytes(32).toString('base64'),SQUIRREL_AI_HISTORY_DAYS:'1'};
  let clock=Date.now();
  const history=createBrainHistory(store,env,()=>clock);
  const remote={remote:true,id:'test',model:'test-model',complete:async()=>({answer:'Hello team'})};
  const context={tenantId,actorId,id:randomUUID()};
  const run=provider=>provider.complete({});
  await history.record(context,{...remote,remote:false},'Local only',run);
  await history.record(context,remote,'No calls',async()=>({answer:'No need'}));
  assert.deepEqual(await history.list(tenantId,0),[]);
  await history.record(context,remote,'Call 123456789 for Anna@example.com',run);
  const list=await history.list(tenantId,0);
  assert.equal(list.length,1);
  assert.equal(list[0].actorId,actorId);
  assert.equal(list[0].outcome,'answered');
  assert.equal(list[0].model,'test-model');
  assert.doesNotMatch(JSON.stringify(list),/Hello team|Call|\[email\]/);
  assert.deepEqual(await history.list(otherTenant,0),[]);
  await assert.rejects(history.detail(otherTenant,context.id),{code:'HISTORY_NOT_FOUND'});
  assert.deepEqual(await history.detail(tenantId,context.id),{prompt:'Call [number] for [email]',answer:'Hello team'});
  const wrongKey=createBrainHistory(store,{...env,SQUIRREL_AI_HISTORY_KEY:randomBytes(32).toString('base64')});
  await assert.rejects(wrongKey.detail(tenantId,context.id),{code:'HISTORY_UNAVAILABLE'});
  const failed={...context,id:randomUUID()};
  await assert.rejects(history.record(failed,{...remote,complete:async()=>{throw Error('provider private details');}},
    'Password: test',run),/provider private/);
  assert.deepEqual(await history.detail(tenantId,failed.id),{prompt:'[redacted]',answer:null});
  const all=await history.list(tenantId,0);
  assert.equal(all.find(r=>r.id===failed.id).outcome,'failed');
  clock+=86400000;
  assert.deepEqual(await history.list(tenantId,0),[]);
  await assert.rejects(history.detail(tenantId,context.id),{code:'HISTORY_NOT_FOUND'});
  const purgeOnly=createBrainHistory(store,{SQUIRREL_AI_HISTORY_PURGE_TENANTS:tenantId},()=>clock);
  assert.equal(purgeOnly.retention(tenantId),0);
  await purgeOnly.purge();
  clock-=86400000;
  assert.deepEqual(await history.list(tenantId,0),[]);
}
