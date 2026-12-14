import assert from 'node:assert/strict';
import {basename,dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {realpathSync} from 'node:fs';
import {claimConnectorRuns,enqueueConnectorRun,DEMO_TENANT_ID as tenantId} from '../../packages/db/src/index.ts';
import {restoreSqliteWorkspace} from '../../scripts/workspace-archive.mjs';

// Private browser fixture only. The offline tab retains its original cookie
// and IndexedDB while this independent API session performs maintenance.
export async function verifyOfflineRecovery(app,db,dir,password){
  assert.equal(dirname(realpathSync(dir)),realpathSync(tmpdir()));
  assert.match(basename(dir),/^squirrel-session-test-[a-zA-Z0-9]+$/);
  assert.equal(realpathSync(db.prepare('PRAGMA database_list').all().find(r=>r.name==='main').file),
    join(realpathSync(dir),'recovery.sqlite'));
  let headers={};
  async function call(path,payload,status=200,extra={}){
    const response=await app.inject({method:payload?'POST':'GET',url:'/api/v1/'+path,payload,headers:{...headers,...extra}});
    assert.equal(response.statusCode,status,path+' '+response.json().error?.code);
    if(path==='auth/login') headers={cookie:response.headers['set-cookie'].split(';')[0],'x-csrf-token':response.json().csrfToken};
    return response.json();
  }
  const credentials={username:'tester',password};
  const actor=(await call('auth/login',credentials)).user;
  const request={tenantId,connectorId:'recovery-test',direction:'outbound',objectType:'products',
    mappingVersion:'v1',idempotencyKey:'recover-outbound-01'};
  const {runId}=enqueueConnectorRun(db,{tenantId,actorId:actor.id,request,connectorId:request.connectorId,
    idempotencyKey:request.idempotencyKey,createdAt:new Date().toISOString()});
  const prefix='admin/workspace/reset-';
  const {previewId}=await call(prefix+'preview');
  const {proof}=await call(prefix+'authorize',{previewId,currentPassword:password});
  const {operationId,digest}=await call(prefix+'prepare',{proof});
  await call(prefix+'commit',{proof,operationId,digest,typedTenant:tenantId,acceptLoss:true});
  await call('auth/me',undefined,401);
  const restored=await restoreSqliteWorkspace(db,tenantId,join(dir,operationId+'.sqbak'),digest,1);
  assert.equal(restored.held.connector_runs,1);
  const login=await call('auth/login',credentials);
  assert.equal(login.user.id,actor.id);
  assert.equal(login.user.generation,2);
  const replay='bridge/connector-runs/dead-letters/'+runId+'/replay';
  const reason='Checked the synthetic external receipt register';
  const current={'x-squirrel-generation':'2'};
  assert.equal((await call(replay,{reason,confirmedNotApplied:true},409)).error.code,'OFFLINE_GENERATION_CHANGED');
  assert.equal((await call(replay,{reason},409,current)).error.code,'RESTORE_REVIEW_REQUIRED');
  assert.equal(claimConnectorRuns(db,'test-worker').length,0);
  // Only the browser's explicit acknowledgment may release this run.
  return async()=>{
    await call(replay,{reason,confirmedNotApplied:true},409,current);
    const claimed=claimConnectorRuns(db,'test-worker');
    assert.equal(claimed.length,1);
    assert.equal(claimed[0].request.idempotencyKey,request.idempotencyKey);
    assert.equal(claimConnectorRuns(db,'test-worker').length,0);
  };
}
