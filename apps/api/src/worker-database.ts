import { createDatabase, SqliteAuditEventRepository } from '@squirrel/db';
import { databaseConfig } from './database-config.ts';
import { sqliteReorders, postgresReorders, tickReorders } from './reorders.ts';
import { openPostgresPool } from './postgres-pool.ts';
import { SqliteWorkflowRuntimeRepository } from './workflow-runtime-repository.ts';
import { SqliteWorkflowQueueRepository } from './workflow-queue-repository.ts';
import { SqliteConnectorRunRepository } from './connector-run-repository.ts';
import { PostgresWorkflowQueueRepository } from './postgres-workflow-queue.ts';
import { PostgresWorkflowRuntimeRepository } from './postgres-workflow-runtime.ts';
import { PostgresConnectorRunRepository } from './postgres-connector-runs.ts';

export async function openWorkerDatabase(env: NodeJS.ProcessEnv = process.env) {
  const config = databaseConfig(env);
  if (config.driver === 'sqlite') {
    const db = createDatabase(config.path, 'wizard');
    const queue = new SqliteWorkflowQueueRepository(db);
    return {
      driver: config.driver, queue,
      runtime: new SqliteWorkflowRuntimeRepository(db, new SqliteAuditEventRepository(db), queue),
      connectors: new SqliteConnectorRunRepository(db),
      async checkReorders(){
        const now=new Date();
        const row=db.prepare('SELECT tenant_id FROM reorder_schedules WHERE interval_minutes>0 AND next_at<=? ORDER BY next_at LIMIT 1').get(now.toISOString());
        return row ? tickReorders(sqliteReorders(db),String(row.tenant_id),now) : false;
      },
      close: () => db.close(),
    };
  }
  const { tenantId } = config;
  const { adapter, close } = await openPostgresPool(config, 'worker');
  return {
    driver: config.driver,
    queue: new PostgresWorkflowQueueRepository(adapter, tenantId),
    runtime: new PostgresWorkflowRuntimeRepository(adapter, tenantId),
    connectors: new PostgresConnectorRunRepository(adapter, tenantId),
    checkReorders:()=>tickReorders(postgresReorders(adapter),tenantId),
    close,
  };
}
