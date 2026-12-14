import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool } from '@squirrel/db';
import { DomainError, workflowTriggerEventType, type WorkflowDefinition } from '@squirrel/domain';
import { PostgresJobScheduler } from './postgres-workflow-queue.ts';
import { definitionHash, stable, scheduleNextTick, type WorkflowDefinitionContext as Context,
  type WorkflowDefinitionRepository, type WorkflowDefinitionWrite as Write, type WorkflowDefinitionView } from './workflow-definition-repository.ts';

type DefinitionRow = {
  definition_json: WorkflowDefinition; active: boolean; current_version: number; created_at: Date; updated_at: Date;
};

export class PostgresWorkflowDefinitionRepository implements WorkflowDefinitionRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  list(tenantId: string): Promise<WorkflowDefinitionView[]> {
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      const { rows } = await client.query(`SELECT d.active,d.current_version,d.created_at,d.updated_at,v.definition_json
        FROM public.workflow_definitions d JOIN public.workflow_definition_versions v
          ON v.tenant_id=d.tenant_id AND v.workflow_id=d.id AND v.version=d.current_version
        WHERE d.tenant_id=$1 AND d.archived_at IS NULL ORDER BY d.name,d.id`, [tenantId]) as {rows: DefinitionRow[]};
      return rows.map(row => ({ ...row.definition_json, active:row.active, version:row.current_version,
        createdAt:row.created_at.toISOString(), updatedAt:row.updated_at.toISOString() }));
    });
  }

  create(context: Context, input: Write) {
    return this.save(context, input);
  }

  async archive({tenantId,actorId}:Context,id:string,expectedVersion:number) {
    await withPostgresTenantTransaction(this.pool,tenantId,async client=>{
      const {rows:admins}=await client.query(`SELECT id FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role='admin' FOR SHARE`,[tenantId,actorId]) as {rows:unknown[]};
      if (!admins.length) throw new DomainError('FORBIDDEN','Workflow management requires an active administrator.',403);
      const {rows}=await client.query(`SELECT current_version FROM public.workflow_definitions
        WHERE tenant_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE`,[tenantId,id]) as {rows:{current_version:number}[]};
      if (!rows[0]) throw new DomainError('WORKFLOW_NOT_FOUND','Workflow was not found.',404);
      if (rows[0].current_version!==expectedVersion) throw new DomainError('WORKFLOW_VERSION_CONFLICT','Reload the workflow before archiving.',409);
      const at=new Date().toISOString();
      await client.query(`UPDATE public.workflow_definitions SET active=false,archived_at=$3,updated_at=$3
        WHERE tenant_id=$1 AND id=$2`,[tenantId,id,at]);
      await new PostgresJobScheduler(client).cancelWorkflowSchedules(tenantId,id,at);
      await new PostgresAuditEventWriter(client,tenantId).append({actorId,action:'workflow.definition.archive',
        resourceType:'workflow',resourceId:id,details:{version:expectedVersion},occurredAt:at});
    });
  }

  async update(context: Context, workflowId: string, expectedVersion: number, input: Write) {
    if (workflowId !== input.definition.id) {
      throw new DomainError('WORKFLOW_ID_MISMATCH', 'The workflow ID in the path and definition must match.', 400);
    }
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion >= 2147483647) {
      throw new DomainError('WORKFLOW_VERSION_CONFLICT', 'Reload the workflow before saving.', 409);
    }
    return this.save(context, input, expectedVersion);
  }

  private save({tenantId,actorId}: Context, {definition,active}: Write, expectedVersion?: number): Promise<WorkflowDefinitionView> {
    return withPostgresTenantTransaction(this.pool, tenantId, async client => {
      const {rows: editors} = await client.query(`SELECT id FROM public.user_accounts
        WHERE tenant_id=$1 AND id=$2 AND active AND role='admin' FOR SHARE`, [tenantId,actorId]) as {rows: unknown[]};
      if (!editors.length) throw new DomainError('FORBIDDEN', 'Workflow management requires an active administrator.', 403);
      const id = definition.id;
      const version = (expectedVersion ?? 0) + 1;
      const trigger = workflowTriggerEventType(definition.trigger);
      const scheduler = new PostgresJobScheduler(client);
      if (expectedVersion !== undefined) {
        const {rows} = await client.query(`SELECT current_version FROM public.workflow_definitions
          WHERE tenant_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE`, [tenantId,id]) as {rows: {current_version:number}[]};
        if (!rows[0]) throw new DomainError('WORKFLOW_NOT_FOUND', 'Workflow was not found.', 404);
        if (rows[0].current_version !== expectedVersion) {
          throw new DomainError('WORKFLOW_VERSION_CONFLICT', 'This workflow changed. Reload it before saving.', 409);
        }
      }
      const at = new Date().toISOString();
      if (expectedVersion === undefined) {
        const {rows} = await client.query(`INSERT INTO public.workflow_definitions
          (tenant_id,id,name,trigger_event_type,active,current_version,created_by,created_at,updated_at)
          VALUES ($1,$2,$3,$4,$5,1,$6,$7,$7) ON CONFLICT (tenant_id,id) DO NOTHING RETURNING id`,
        [tenantId,id,definition.name,trigger,active,actorId,at]) as {rows: unknown[]};
        if (!rows.length) throw new DomainError('WORKFLOW_ALREADY_EXISTS', 'A workflow with that ID already exists.', 409);
      } else {
        await client.query(`UPDATE public.workflow_definitions SET name=$3,trigger_event_type=$4,active=$5,
          current_version=$6,updated_at=$7 WHERE tenant_id=$1 AND id=$2`, [tenantId,id,definition.name,trigger,active,version,at]);
        await scheduler.cancelWorkflowSchedules(tenantId,id,at);
      }
      const json = stable(definition);
      await client.query(`INSERT INTO public.workflow_definition_versions
        (tenant_id,workflow_id,version,definition_json,content_hash,created_by,created_at)
        VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)`, [tenantId,id,version,json,definitionHash(json),actorId,at]);
      await scheduleNextTick(scheduler,tenantId,definition,version,active,at);
      await new PostgresAuditEventWriter(client,tenantId).append({
        actorId, action:version===1 ? 'workflow.definition.create' : 'workflow.definition.update',
        resourceType:'workflow', resourceId:id, details:{version,active,trigger:definition.trigger}, occurredAt:at,
      });
      return { ...definition,active,version,updatedAt:at,...(version===1 ? {createdAt:at} : {}) };
    });
  }
}
