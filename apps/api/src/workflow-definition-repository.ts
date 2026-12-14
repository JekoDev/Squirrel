import { createHash } from 'node:crypto';
import { sqliteTransaction } from '@squirrel/db';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { DomainError, nextCronOccurrence, type WorkflowDefinition, WorkflowDefinitionError, workflowTriggerEventType } from '@squirrel/domain';
import type { WorkflowQueueRepository } from './workflow-queue-repository.ts';

type Row = Record<string, unknown>;
export type WorkflowDefinitionContext = { tenantId: string; actorId: string };
export type WorkflowDefinitionView = WorkflowDefinition & {
  active: boolean;
  version: number;
  createdAt?: string;
  updatedAt: string;
};
export type WorkflowDefinitionWrite = { definition: WorkflowDefinition; active: boolean };

export interface WorkflowDefinitionRepository {
  archive(context: WorkflowDefinitionContext, workflowId:string, expectedVersion:number):Promise<void>;
  list(tenantId: string): Promise<WorkflowDefinitionView[]>;
  create(context: WorkflowDefinitionContext, input: WorkflowDefinitionWrite): Promise<WorkflowDefinitionView>;
  update(
    context: WorkflowDefinitionContext,
    workflowId: string,
    expectedVersion: number,
    input: WorkflowDefinitionWrite,
  ): Promise<WorkflowDefinitionView>;
}

function isoNow(): string {
  return new Date().toISOString();
}

export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function definitionHash(definitionJson: string): string {
  return createHash('sha256').update(definitionJson).digest('hex');
}

function definitionView(row: Row): WorkflowDefinitionView {
  return {
    ...(JSON.parse(String(row.definition_json)) as WorkflowDefinition),
    active: Number(row.active) === 1,
    version: Number(row.current_version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function scheduleNextTick(queue: Pick<WorkflowQueueRepository, 'enqueueWorkflowSchedule'>,
  tenantId: string, definition: WorkflowDefinition, version: number, active: boolean, createdAt: string): Promise<void> {
  if (!active || !('type' in definition.trigger)) return;
  let scheduledAt: string;
  try {
    scheduledAt = definition.trigger.type === 'interval'
      ? new Date(Date.parse(createdAt) + definition.trigger.everyMinutes * 60_000).toISOString()
      : nextCronOccurrence(definition.trigger.expression, createdAt, definition.trigger.timeZone ?? 'UTC');
  } catch (error) {
    if (error instanceof WorkflowDefinitionError) {
      throw new DomainError('WORKFLOW_SCHEDULE_INVALID', error.message, 400);
    }
    throw error;
  }
  await queue.enqueueWorkflowSchedule({
    tenantId, workflowId: definition.id, workflowVersion: version, scheduledAt, createdAt,
  });
}

/** Local persistence for immutable workflow versions. */
export class SqliteWorkflowDefinitionRepository implements WorkflowDefinitionRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly auditEvents: AuditEventRepository,
    private readonly workflowQueue: WorkflowQueueRepository,
  ) {}

  async list(tenantId: string): Promise<WorkflowDefinitionView[]> {
    const rows = this.db.prepare(`SELECT definitions.id, definitions.active, definitions.current_version,
        definitions.created_at, definitions.updated_at, versions.definition_json
      FROM workflow_definitions AS definitions
      JOIN workflow_definition_versions AS versions ON versions.tenant_id = definitions.tenant_id
        AND versions.workflow_id = definitions.id AND versions.version = definitions.current_version
      WHERE definitions.tenant_id = ? AND definitions.archived_at IS NULL ORDER BY definitions.name, definitions.id`).all(tenantId) as Row[];
    return rows.map(definitionView);
  }

  async create(context: WorkflowDefinitionContext, input: WorkflowDefinitionWrite): Promise<WorkflowDefinitionView> {
    return this.transaction(async () => {
      const { definition, active } = input;
      const createdAt = isoNow();
      const definitionJson = stable(definition);
      const contentHash = definitionHash(definitionJson);
      const exists = this.db.prepare('SELECT id FROM workflow_definitions WHERE tenant_id = ? AND id = ?')
        .get(context.tenantId, definition.id);
      if (exists) throw new DomainError('WORKFLOW_ALREADY_EXISTS', 'A workflow with that ID already exists.', 409);
      this.db.prepare(`INSERT INTO workflow_definitions
        (id, tenant_id, name, trigger_event_type, current_version, active, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`)
        .run(definition.id, context.tenantId, definition.name, workflowTriggerEventType(definition.trigger),
          Number(active), context.actorId, createdAt, createdAt);
      this.db.prepare(`INSERT INTO workflow_definition_versions
        (tenant_id, workflow_id, version, definition_json, content_hash, created_by, created_at)
        VALUES (?, ?, 1, ?, ?, ?, ?)`)
        .run(context.tenantId, definition.id, definitionJson, contentHash, context.actorId, createdAt);
      await scheduleNextTick(this.workflowQueue, context.tenantId, definition, 1, active, createdAt);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'workflow.definition.create',
        resourceType: 'workflow', resourceId: definition.id,
        details: { version: 1, active, trigger: definition.trigger }, occurredAt: createdAt,
      });
      return { ...definition, active, version: 1, createdAt, updatedAt: createdAt };
    });
  }

  async update(
    context: WorkflowDefinitionContext,
    workflowId: string,
    expectedVersion: number,
    input: WorkflowDefinitionWrite,
  ): Promise<WorkflowDefinitionView> {
    if (input.definition.id !== workflowId) throw new DomainError('WORKFLOW_ID_MISMATCH', 'The workflow ID in the path and definition must match.', 400);
    return this.transaction(async () => {
      const { definition, active } = input;
      const updatedAt = isoNow();
      const definitionJson = stable(definition);
      const contentHash = definitionHash(definitionJson);
      const current = this.db.prepare(`SELECT current_version FROM workflow_definitions WHERE tenant_id = ? AND id = ? AND archived_at IS NULL`)
        .get(context.tenantId, workflowId) as Row | undefined;
      if (!current) throw new DomainError('WORKFLOW_NOT_FOUND', 'Workflow was not found.', 404);
      const currentVersion = Number(current.current_version);
      if (currentVersion !== expectedVersion) {
        throw new DomainError('WORKFLOW_VERSION_CONFLICT', 'This workflow changed. Reload it before saving.', 409);
      }
      const version = currentVersion + 1;
      this.db.prepare(`UPDATE workflow_definitions SET name = ?, trigger_event_type = ?, current_version = ?, active = ?, updated_at = ?
        WHERE tenant_id = ? AND id = ? AND current_version = ?`)
        .run(definition.name, workflowTriggerEventType(definition.trigger), version, Number(active), updatedAt,
          context.tenantId, workflowId, currentVersion);
      this.db.prepare(`INSERT INTO workflow_definition_versions
        (tenant_id, workflow_id, version, definition_json, content_hash, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(context.tenantId, definition.id, version, definitionJson, contentHash, context.actorId, updatedAt);
      await this.workflowQueue.cancelWorkflowSchedules(context.tenantId, workflowId, updatedAt);
      await scheduleNextTick(this.workflowQueue, context.tenantId, definition, version, active, updatedAt);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: 'workflow.definition.update',
        resourceType: 'workflow', resourceId: definition.id,
        details: { version, active, trigger: definition.trigger }, occurredAt: updatedAt,
      });
      return { ...definition, active, version, updatedAt };
    });
  }

  async archive({tenantId,actorId}:WorkflowDefinitionContext,id:string,expectedVersion:number) {
    await this.transaction(async()=>{
      const admin=this.db.prepare("SELECT id FROM user_accounts WHERE tenant_id=? AND id=? AND active=1 AND role='admin'").get(tenantId,actorId);
      if (!admin) throw new DomainError('FORBIDDEN','Workflow management requires an active administrator.',403);
      const at=isoNow();
      const row=this.db.prepare('SELECT current_version FROM workflow_definitions WHERE tenant_id=? AND id=? AND archived_at IS NULL')
        .get(tenantId,id);
      if (!row) throw new DomainError('WORKFLOW_NOT_FOUND','Workflow was not found.',404);
      if (row.current_version!==expectedVersion) throw new DomainError('WORKFLOW_VERSION_CONFLICT','Reload the workflow before archiving.',409);
      this.db.prepare('UPDATE workflow_definitions SET active=0,archived_at=?,updated_at=? WHERE tenant_id=? AND id=?').run(at,at,tenantId,id);
      await this.workflowQueue.cancelWorkflowSchedules(tenantId,id,at);
      await this.auditEvents.append({tenantId,actorId,action:'workflow.definition.archive',resourceType:'workflow',
        resourceId:id,details:{version:expectedVersion},occurredAt:at});
    });
  }

  private async transaction<T>(work: () => T | Promise<T>): Promise<T> {
    return sqliteTransaction(this.db, work);
  }
}
