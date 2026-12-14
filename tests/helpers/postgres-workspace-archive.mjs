import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archive,readProbeArchive } from '../../scripts/backup-archive.mjs';
import { archivePostgresWorkspace,probePostgresWorkspace,assertPostgresWorkspaceUnchanged,restorePostgresWorkspace } from '../../scripts/postgres-workspace-archive.mjs';
import { withPostgresTenantTransaction } from '../../packages/db/src/postgres-tenant-transaction.ts';
import { withPostgresWorkspaceMaintenance } from '../../packages/db/src/workspace-maintenance.ts';
import {prepareWorkspace,commitWorkspace} from '../../scripts/workspace-maintenance-service.mjs';
import {PostgresAuthRepository} from '../../packages/db/src/postgres-auth-repository.ts';
import {issueResetGrant,preparationScope,consumeResetGrant} from '../../apps/api/src/workspace-reset-auth.ts';
import {postgresResetPreview} from '../../packages/db/src/reset-preview.ts';
import {PostgresConnectorRunRepository} from '../../apps/api/src/postgres-connector-runs.ts';

export async function verifyWorkspaceArchive({Pool,adminUrl,ownerPool,runtimePool,tenantId,otpKey}) {
  assert.equal(process.env.SQUIRREL_TEST_POSTGRES_DISPOSABLE,'true');
  assert.equal(new URL(adminUrl).pathname,'/squirrel_test');
  const dir=await mkdtemp(join(tmpdir(),'squirrel-pg-archive-'));
  const file=join(dir,'one.sqbak');
  const suffix=randomBytes(8).toString('hex');
  const role='reader_'+suffix;
  const db='squirrel_probe_'+suffix;
  const url=new URL(adminUrl);
  url.username=role;
  url.password=randomBytes(24).toString('hex');
  const source=new Pool({connectionString:url.href,max:1});
  const sourceUrl=url.href;
  url.pathname='/'+db;
  const probe=new Pool({connectionString:url.href,max:1});
  const old={...process.env};
  let created=false,roleCreated=false;
  try {
    process.env.SQUIRREL_BACKUP_KEY_FILE=join(dir,'probe.key');
    process.env.SQUIRREL_TOTP_KEY=otpKey;
    archive('keygen');
    await ownerPool.query("CREATE ROLE "+role+" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '"+url.password+"'");
    roleCreated=true;
    await ownerPool.query('GRANT SELECT ON ALL TABLES IN SCHEMA public TO '+role);
    await ownerPool.query('CREATE DATABASE '+db+' OWNER '+role+' TEMPLATE template0');
    created=true;
    const before=(await ownerPool.query("SELECT * FROM public.auth_sessions WHERE tenant_id='tenant-b' ORDER BY id")).rows;
    assert.ok(before.length);
    await assert.rejects(archivePostgresWorkspace(ownerPool,probe,tenantId,file),/restricted role/);
    await assert.rejects(archivePostgresWorkspace(runtimePool,probe,tenantId,file),e=>e.code==='42501');
    // The trace test leaves a deliberate negative ledger entry. A faithful copy must still fail recovery.
    await assert.rejects(archivePostgresWorkspace(source,probe,tenantId,join(dir,'negative.sqbak')),/Inventory mismatch/);
    const correction=await ownerPool.query(`INSERT INTO public.inventory_movements
      (tenant_id,id,product_id,lot_id,destination_location_id,quantity_milli,kind,reason,actor_id,created_at)
      SELECT tenant_id,'trace-counterentry',product_id,lot_id,source_location_id,quantity_milli,kind,
        'Balance negative test fixture',actor_id,now() FROM public.inventory_movements
      WHERE tenant_id=$1 AND id='trace-negative'`,[tenantId]);
    assert.equal(correction.rowCount,1);
    const cli=async (...args)=>{
      const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx','scripts/postgres-workspace-archive.mjs',...args],{
        windowsHide:true,env:{...process.env,SQUIRREL_ARCHIVE_DATABASE_URL:args[0]==='verify'?'':sourceUrl,
          SQUIRREL_PROBE_DATABASE_URL:url.href,SQUIRREL_RESET_DATABASE_URL:sourceUrl},
      });
      return JSON.parse(stdout);
    };
    const report=await cli('create',tenantId,file);
    const isolated='lock-'+suffix;
    await ownerPool.query("INSERT INTO public.tenants(id,name,created_at) VALUES ($1,'Lock test',now())",[isolated]);
    const locked=work=>withPostgresWorkspaceMaintenance(source,isolated,work);
    const insert=(who,tag)=>withPostgresTenantTransaction(runtimePool,who,client=>
      client.query("INSERT INTO public.warehouses(id,tenant_id,code,name,timezone) VALUES ($1,$2,$1,'Lock test','UTC')",[tag,who]));
    const busy=e=>e.code==='SQ001';
    await insert(isolated,'guard-test');
    await locked(async()=>{
      await assert.rejects(insert(isolated,'blocked'),busy);
      await assert.rejects(ownerPool.query('UPDATE public.warehouses SET name=name WHERE tenant_id=$1',[isolated]),busy);
      await assert.rejects(ownerPool.query('DELETE FROM public.warehouses WHERE tenant_id=$1',[isolated]),busy);
      await assert.rejects(withPostgresWorkspaceMaintenance(ownerPool,isolated,async()=>{}),/WORKSPACE_MAINTENANCE/);
      await insert('tenant-b','other-'+suffix);
    });
    await assert.rejects(locked(async()=>{throw Error('abort probe');}),/abort probe/);
    await assert.rejects(locked(async client=>{
      assert.equal((await client.query('SHOW transaction_isolation')).rows[0].transaction_isolation,'read committed');
      await client.query('ROLLBACK');
    }),/WORKSPACE_LEASE_LOST/);
    await withPostgresTenantTransaction(runtimePool,isolated,async client=>{
      await client.query("INSERT INTO public.warehouses(id,tenant_id,code,name,timezone) VALUES ('guard-two',$1,'second','Two','UTC')",[isolated]);
      await assert.rejects(locked(async()=>{}),/WORKSPACE_MAINTENANCE/);
    });
    const prepared=await cli('prepare',isolated,join(dir,'prepared.sqbak'));
    assert.equal(prepared.counts.warehouses,2);
    const actor={tenantId:isolated,id:'admin-'+suffix,sessionId:'session-'+suffix,role:'admin'};
    await ownerPool.query(`INSERT INTO public.user_accounts
      (id,tenant_id,username,username_key,display_name,password_hash,role,created_at)
      VALUES ($1,$2,'test','test','Fixture',$3,'admin',now())`,[actor.id,isolated,randomBytes(32).toString('hex')]);
    await ownerPool.query(`INSERT INTO public.auth_sessions
      (id,tenant_id,user_id,session_token_hash,csrf_token,created_at,expires_at)
      VALUES ($1,$2,$3,$4,'fixture',now(),now()+interval '1 hour')`,
      [actor.sessionId,isolated,actor.id,randomBytes(32).toString('hex')]);
    const repo=new PostgresAuthRepository(runtimePool);
    const scope=preparationScope(actor,0,'Lock test',await postgresResetPreview(runtimePool,isolated));
    const {proof}=await repo.transaction(isolated,tx=>issueResetGrant(tx,actor,0,scope));
    const prepare=()=>prepareWorkspace({source,probe,dir},{...actor,proof});
    const receipt=await prepare();
    assert.equal(receipt.tenantId,isolated);
    assert.deepEqual(await prepare(),receipt);
    assert.ok(await repo.transaction(isolated,tx=>consumeResetGrant(tx,actor,proof)));
    await assert.rejects(prepare(),/INVALID/);
    console.log('PostgreSQL maintenance handoff, retry and cancellation passed');
    await ownerPool.query(`INSERT INTO public.background_jobs(tenant_id,id,job_type,payload_json,idempotency_key,request_hash,
      status,scheduled_at,available_at,lease_owner,lease_expires_at,created_at,updated_at)
      VALUES ($1,'job','workflow.approval.expire','{"approvalId":"probe"}','check',repeat('0',64),'processing',now(),now(),'worker',now(),now(),now())`,[isolated]);
    await assert.rejects(locked(async()=>{}),/WORKSPACE_UNRESOLVED_ACTIVITY/);
    await ownerPool.query("UPDATE public.background_jobs SET status='pending',lease_owner=NULL,lease_expires_at=NULL WHERE tenant_id=$1",[isolated]);
    await locked(async()=>{
      await assert.rejects(ownerPool.query("UPDATE public.background_jobs SET attempts=attempts+1 WHERE tenant_id=$1",[isolated]),busy);
    });
    await ownerPool.query('ALTER TABLE public.warehouses DISABLE TRIGGER squirrel_workspace_guard');
    try { await assert.rejects(locked(async()=>{}),/WORKSPACE_GUARD_REVIEW_REQUIRED/); }
    finally { await ownerPool.query('ALTER TABLE public.warehouses ENABLE TRIGGER squirrel_workspace_guard'); }
    console.log('PostgreSQL maintenance isolation, writer contention, lease checks and guarded archive passed');
    const unchanged=()=>withPostgresTenantTransaction(source,tenantId,
      client=>assertPostgresWorkspaceUnchanged(client,tenantId,report.digest),'read-snapshot');
    const initial=await ownerPool.query("SELECT id,name FROM public.tenants WHERE id IN ('tenant-b',$1)",[tenantId]);
    try {
      await ownerPool.query("UPDATE public.tenants SET name='Other update' WHERE id='tenant-b'");
      await unchanged();
      await ownerPool.query("UPDATE public.tenants SET name='Changed in place' WHERE id=$1",[tenantId]);
      await assert.rejects(unchanged(),/changed since backup/);
    } finally {
      for (const {id,name} of initial.rows) await ownerPool.query('UPDATE public.tenants SET name=$1 WHERE id=$2',[name,id]);
    }
    console.log('PostgreSQL workspace digest detected in-place edits and ignored other tenants');
    const tables=await ownerPool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('squirrel_schema_migrations','workspace_reset_log')");
    assert.deepEqual(Object.keys(report.counts).sort(),tables.rows.map(r=>r.tablename).sort());
    for(const name of Object.keys(report.counts)) {
      assert.match(name,/^[a-z_]+$/);
      const expected=await ownerPool.query('SELECT count(*)::int AS n FROM public.'+name+' WHERE '+(name==='tenants'?'id':'tenant_id')+'=$1',[tenantId]);
      assert.equal(report.counts[name],expected.rows[0].n);
    }
    for(const name of ['orders','reservations','auth_sessions','inventory_movements','serial_units','audit_log','workflow_runs'])
      assert.ok(report.counts[name]>0,name);
    const plaintext=readProbeArchive(file,64*1024**2).toString();
    assert.doesNotMatch(plaintext,/"tenant_id":"tenant-b"|csrf-b/);
    const check=()=>probePostgresWorkspace(probe,tenantId,file,report.digest);
    assert.deepEqual(await cli('verify',tenantId,file,report.digest),report);
    await probe.query('CREATE TABLE public.occupied (id int)');
    try { await assert.rejects(check(),/must be empty/); }
    finally { await probe.query('DROP TABLE public.occupied'); }
    await assert.rejects(probePostgresWorkspace(source,tenantId,file,report.digest),/Isolated probe/);
    await assert.rejects(probePostgresWorkspace(probe,'tenant-b',file,report.digest),/schema mismatch/);
    process.env.SQUIRREL_TOTP_KEY=randomBytes(32).toString('hex');
    await assert.rejects(check(),/Authenticator key/);
    process.env.SQUIRREL_TOTP_KEY=otpKey;
    await repo.transaction(isolated,tx=>tx.finishSetup(actor.id,new Date().toISOString(),true));
    const connectors=new PostgresConnectorRunRepository(runtimePool,isolated);
    const outbound={tenantId:isolated,connectorId:'recovery-test',direction:'outbound',objectType:'products',
      mappingVersion:'v1',idempotencyKey:'recover-outbound-01'};
    const {runId}=await connectors.enqueue({tenantId:isolated,actorId:actor.id,request:outbound,
      connectorId:outbound.connectorId,idempotencyKey:outbound.idempotencyKey,createdAt:new Date().toISOString()});
    const operatorRole='operator_'+suffix;
    const operatorUrl=new URL(sourceUrl);
    operatorUrl.username=operatorRole;
    operatorUrl.password=randomBytes(24).toString('hex');
    const operator=new Pool({connectionString:operatorUrl.href,max:2});
    const codeDir=await mkdtemp(join(dir,'codes-'));
    await ownerPool.query("CREATE ROLE "+operatorRole+" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '"+operatorUrl.password+"'");
    try {
      const grants=await readFile(new URL('../../scripts/postgres-grant-reset.sql',import.meta.url),'utf8');
      await ownerPool.query(grants.replaceAll('squirrel_reset_operator',operatorRole));
      const ready=async(admin=actor)=>{
        const preview=await postgresResetPreview(runtimePool,isolated);
        const scope=preparationScope(admin,0,'Lock test',preview);
        const {proof}=await repo.transaction(isolated,tx=>issueResetGrant(tx,admin,0,scope));
        const {operationId,digest}=await prepareWorkspace({source,probe,dir},{...admin,proof});
        return {...admin,proof,confirmation:{operationId,digest,typedTenant:isolated,acceptLoss:true}};
      };
      const run=(message,overrides={})=>commitWorkspace({operator,probe,dir,codeDir,...overrides},message);
      const stale=await ready();
      await ownerPool.query("UPDATE public.products SET name='Changed after backup' WHERE tenant_id=$1",[isolated]);
      await assert.rejects(run(stale),/changed since backup/);
      const colleague={...actor,id:'second-'+suffix,sessionId:'second-session-'+suffix};
      await ownerPool.query(`INSERT INTO public.user_accounts
        (id,tenant_id,username,username_key,display_name,password_hash,role,created_at)
        VALUES ($1,$2,'another','another','Other admin',$3,'admin',now())`,[colleague.id,isolated,randomBytes(32).toString('hex')]);
      await ownerPool.query(`INSERT INTO public.auth_sessions
        (id,tenant_id,user_id,session_token_hash,csrf_token,created_at,expires_at)
        VALUES ($1,$2,$3,$4,'second',now(),now()+interval '1 hour')`,
        [colleague.sessionId,isolated,colleague.id,randomBytes(32).toString('hex')]);
      const competing=await ready(colleague);
      const message=await ready();
      // A worker holds the shared writer lock until it commits. Both admins
      // must fail immediately and neither proof may be consumed.
      await withPostgresTenantTransaction(ownerPool,isolated,async worker=>{
        const claimed=await worker.query(`UPDATE public.background_jobs SET updated_at=updated_at WHERE tenant_id=$1 AND id='job'`,[isolated]);
        assert.equal(claimed.rowCount,1);
        await Promise.all([message,competing].map(m=>assert.rejects(run(m),/WORKSPACE_MAINTENANCE/)));
      });
      await assert.rejects(run(competing),/changed since backup/);
      const {operationId,digest}=message.confirmation;
      const count=async name=>(await ownerPool.query('SELECT count(*)::int AS n FROM public.'+name+' WHERE tenant_id=$1',[isolated])).rows[0].n;
      const movements=await count('inventory_movements');
      assert.ok(movements>0);
      await assert.rejects(withPostgresTenantTransaction(operator,isolated,async client=>{
        await client.query("SELECT set_config('app.reset_operation',$1,true)",[operationId]);
        await client.query('DELETE FROM public.inventory_movements WHERE tenant_id=$1',[isolated]);
      }),/APPEND_ONLY/);
      await assert.rejects(run(message,{operator:source}),e=>e.code==='42501');
      await assert.rejects(run(message,{codeDir:join(dir,'missing')}),e=>e.code==='ENOENT');
      const interrupt=phase=>{
        const result=spawnSync(process.execPath,['--import','tsx','tests/helpers/postgres-reset-crash.mjs'],{
          input:JSON.stringify({dir,codeDir,phase,message,operatorUrl:operatorUrl.href,probeUrl:url.href}),
          encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status,phase==='before'?71:72,result.stderr);
      };
      const readStatus=async()=>{
        const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx','scripts/reset-setup.mjs','status',isolated,operationId],
          {windowsHide:true,env:{...process.env,SQUIRREL_DB_DRIVER:'postgres',SQUIRREL_RESET_DATABASE_URL:operatorUrl.href}});
        return JSON.parse(stdout);
      };
      interrupt('before');
      assert.equal((await readStatus()).status,'unconfirmed');
      assert.equal(await count('inventory_movements'),movements);
      assert.equal(await count('workspace_reset_log'),0);
      assert.equal(await count('pending_reset_setup'),0);
      const abandoned=await readdir(codeDir);
      assert.equal(abandoned.length,1);
      interrupt('after');
      await assert.rejects(run(competing),/INVALID/);
      const status=await readStatus();
      assert.equal(status.status,'completed');
      assert.equal(status.digest,digest);
      assert.equal(status.setupPending,true);
      const done=await run(message);
      assert.equal(done.generation,1);
      assert.deepEqual(await run(message),done);
      assert.equal((await readdir(codeDir)).length,2);
      const history=await ownerPool.query('SELECT actor_id,operation_id,digest,result,generation FROM public.workspace_reset_log WHERE tenant_id=$1',[isolated]);
      assert.deepEqual(history.rows,[{actor_id:actor.id,operation_id:operationId,digest,result:'completed',generation:1}]);
      await assert.rejects(withPostgresTenantTransaction(runtimePool,isolated,client=>
        client.query('SELECT actor_id FROM public.workspace_reset_log')),e=>e.code==='42501');
      await assert.rejects(withPostgresTenantTransaction(operator,isolated,client=>
        client.query('DELETE FROM public.workspace_reset_log WHERE tenant_id=$1',[isolated])),e=>e.code==='42501');
      for(const table of ['inventory_movements','orders','auth_sessions','user_accounts','products','event_outbox'])
        assert.equal(await count(table),0,table);
      assert.equal(await count('pending_reset_setup'),1);
      assert.equal(await count('workspace_reset_log'),1);
      await assert.rejects(restorePostgresWorkspace(operator,probe,isolated,
        join(dir,stale.confirmation.operationId+'.sqbak'),stale.confirmation.digest,1),/pending reset/);
      assert.equal(await count('pending_reset_setup'),1);
      const restored=await restorePostgresWorkspace(operator,probe,isolated,join(dir,operationId+'.sqbak'),digest,1);
      assert.equal(restored.generation,2);
      assert.equal(restored.held.connector_runs,1);
      await assert.rejects(run(message),/WORKSPACE_UNRESOLVED_ACTIVITY/);
      const replay={tenantId:isolated,actorId:actor.id,runId,reason:'Checked the synthetic external receipt register'};
      assert.equal((await connectors.replayDeadLetter(replay)).status,'restore_review_required');
      assert.equal((await connectors.claimReady('recovery-worker')).length,0);
      assert.equal((await connectors.replayDeadLetter({...replay,confirmedNotApplied:true})).status,'replayed');
      // Only a reconciled, unclaimed run lets maintenance reach the stale grant check.
      await assert.rejects(run(message),/INVALID/);
      assert.equal((await connectors.replayDeadLetter({...replay,confirmedNotApplied:true})).status,'not_dead_lettered');
      assert.equal((await connectors.claimReady('recovery-worker')).length,1);
      assert.equal((await connectors.claimReady('recovery-worker')).length,0);
      console.log('PostgreSQL restored connector replay requires reconciliation and allows one claim');
      assert.deepEqual(await readStatus(),{...status,setupPending:false,currentGeneration:2});
      console.log('PostgreSQL read-only reset status verified');
      assert.equal(await count('inventory_movements'),movements);
      assert.equal(await count('workspace_reset_log'),1);
      assert.equal(await count('auth_sessions'),0);
      await assert.rejects(run(message),/WORKSPACE_UNRESOLVED_ACTIVITY/);
      console.log('PostgreSQL reset, operator isolation, crashes on both sides of COMMIT, retry and recovery verified');
    } finally {
      await operator.end();
      await ownerPool.query('REVOKE EXECUTE ON FUNCTION public.squirrel_journal_reset_allowed(text) FROM '+operatorRole);
      await ownerPool.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM '+operatorRole);
      await ownerPool.query('REVOKE ALL ON SCHEMA public FROM '+operatorRole);
      await ownerPool.query('DROP ROLE '+operatorRole);
    }
    const recovering='recovery-'+suffix;
    const backup=join(dir,'restore.sqbak');
    await ownerPool.query("INSERT INTO public.tenants(id,name,created_at) VALUES ($1,'Recover me',now())",[recovering]);
    await ownerPool.query(`INSERT INTO public.user_accounts(id,tenant_id,username,username_key,display_name,password_hash,role,created_at)
      VALUES ($1,$1,'owner','owner','Owner','fixture','admin',now())`,[recovering]);
    await ownerPool.query(`INSERT INTO public.auth_sessions(id,tenant_id,user_id,session_token_hash,csrf_token,created_at,expires_at)
      VALUES ($1,$1,$1,$2,'test',now(),now()+interval '1 day')`,[recovering,randomBytes(32).toString('hex')]);
    await ownerPool.query(`INSERT INTO public.background_jobs(tenant_id,id,job_type,payload_json,idempotency_key,request_hash,
      scheduled_at,available_at,created_at,updated_at) VALUES ($1,'review','workflow.approval.expire',
      '{"approvalId":"test"}','review',repeat('a',64),now(),now(),now(),now())`,[recovering]);
    const snap=await archivePostgresWorkspace(source,probe,recovering,backup);
    await ownerPool.query('DELETE FROM public.background_jobs WHERE tenant_id=$1',[recovering]);
    await ownerPool.query('DELETE FROM public.auth_sessions WHERE tenant_id=$1',[recovering]);
    await ownerPool.query('DELETE FROM public.user_accounts WHERE tenant_id=$1',[recovering]);
    await ownerPool.query("UPDATE public.tenants SET name='Reset',reset_generation=1,reset_operation=repeat('b',64) WHERE id=$1",[recovering]);
    await ownerPool.query(`INSERT INTO public.workspace_reset_log(tenant_id,operation_id,actor_id,digest,generation,result)
      VALUES ($1,repeat('b',64),'owner',$2,1,'completed')`,[recovering,snap.digest]);
    await ownerPool.query("INSERT INTO public.pending_reset_setup VALUES ($1,1,repeat('a',64),1)",[recovering]);
    const recover=()=>restorePostgresWorkspace(source,probe,recovering,backup,snap.digest,1);
    await assert.rejects(recover(),e=>e.code==='42501');
    await ownerPool.query('GRANT INSERT ON public.user_accounts,public.auth_sessions,public.background_jobs TO '+role);
    await ownerPool.query('GRANT DELETE ON public.auth_sessions,public.dashboard_layout_state,public.pending_reset_setup TO '+role);
    await ownerPool.query('GRANT UPDATE ON public.tenants,public.user_accounts,public.event_outbox,public.background_jobs,public.connector_runs TO '+role);
    await insert(recovering,'busy-recovery');
    await assert.rejects(recover(),/contains data/);
    await ownerPool.query('DELETE FROM public.warehouses WHERE tenant_id=$1',[recovering]);
    const restored=await cli('restore',recovering,backup,snap.digest,'1');
    assert.equal(restored.generation,2);
    assert.equal(restored.held.background_jobs,1);
    assert.deepEqual((await ownerPool.query('SELECT status,last_error FROM public.background_jobs WHERE tenant_id=$1',[recovering])).rows,
      [{status:'dead_lettered',last_error:'RESTORE_REVIEW'}]);
    assert.deepEqual(restored.counts,snap.counts);
    assert.equal((await ownerPool.query('SELECT 1 FROM public.auth_sessions WHERE tenant_id=$1',[recovering])).rowCount,0);
    assert.equal((await ownerPool.query('SELECT 1 FROM public.user_accounts WHERE tenant_id=$1',[recovering])).rowCount,1);
    assert.deepEqual((await ownerPool.query('SELECT name,reset_generation FROM public.tenants WHERE id=$1',[recovering])).rows,
      [{name:'Recover me',reset_generation:2}]);
    await assert.rejects(recover(),/pending reset/);
    console.log('PostgreSQL tenant recovery verified');
    const damaged=await readFile(file);
    damaged[32]^=1;
    await writeFile(file,damaged);
    await assert.rejects(check(),/authentication failed/);
    assert.equal((await probe.query("SELECT FROM pg_class WHERE relnamespace='public'::regnamespace")).rowCount,0);
    assert.deepEqual((await ownerPool.query("SELECT * FROM public.auth_sessions WHERE tenant_id='tenant-b' ORDER BY id")).rows,before);
    console.log('PostgreSQL workspace archive and isolated rollback probe passed');
  } finally {
    for(const key of ['SQUIRREL_BACKUP_KEY_FILE','SQUIRREL_TOTP_KEY']){
      if(old[key]===undefined) delete process.env[key]; else process.env[key]=old[key];
    }
    await source.end();
    await probe.end();
    if(created) await ownerPool.query('DROP DATABASE '+db);
    if(roleCreated) {
      await ownerPool.query('REVOKE SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public FROM '+role);
      await ownerPool.query('DROP ROLE '+role);
    }
    await rm(dir,{recursive:true,force:true});
  }
}
