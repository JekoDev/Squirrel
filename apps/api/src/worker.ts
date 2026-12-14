import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseConfigurationError } from './database-config.ts';
import { openWorkerDatabase } from './worker-database.ts';
import { runWorkerBatch } from './workflow-worker.ts';
import { runConnectorBatch } from './connector-worker.ts';
import { connectorRuntimeRegistry } from './connector-runtime-registry.ts';

const workerId = `worker-${randomUUID()}`;
const requestedPollMs = Number(process.env.SQUIRREL_WORKER_POLL_MS ?? 1000);
const pollMs = Number.isSafeInteger(requestedPollMs) ? Math.max(250, Math.min(10_000, requestedPollMs)) : 1000;
const once = process.argv.includes('--once');
let stopping = false;
const shutdownController = new AbortController();

async function run(): Promise<void> {
  const database = await openWorkerDatabase();
  const { queue: workflowQueue, runtime: workflowRepository, connectors: connectorRuns } = database;
  let nextReorderCheck=0;
  console.log('Squirrel workflow worker started with ' + database.driver + '.');
  try {
    while (!stopping) {
      if(Date.now()>=nextReorderCheck) {
        nextReorderCheck=Date.now()+15_000;
        try {
          if(await database.checkReorders()) nextReorderCheck=0;
        } catch(error) {
          if(once) throw error;
          console.warn('Reorder check failed. Retrying in 15 seconds.');
        }
      }
      const workflows = () => runWorkerBatch(workflowQueue, workflowRepository, workerId, {
        limit: 25, leaseMs: 30_000, maxAttempts: 5,
      });
      // An empty registry still recovers expired leases, but cannot claim pending work.
      const connectors = () => runConnectorBatch(connectorRuns, connectorRuntimeRegistry, workerId, {
        limit: 1, signal: shutdownController.signal,
      });
      // SQLite shares one connection. PostgreSQL uses separate connections for concurrent batches.
      const [result, connectorResult] = database.driver === 'sqlite'
        ? [await workflows(), await connectors()] as const
        : await Promise.allSettled([workflows(), connectors()]).then(([workflow, connector]) => {
          if (workflow.status === 'rejected') throw workflow.reason;
          if (connector.status === 'rejected') throw connector.reason;
          return [workflow.value, connector.value] as const;
        });
      if (result.claimed > 0 || result.jobsClaimed > 0 || connectorResult.claimed > 0) {
        console.log(`Outbox: ${result.delivered} delivered, ${result.retried} retried, ${result.deadLettered} dead-lettered, ${result.runsCreated} workflow run(s). Jobs: ${result.jobsCompleted} completed, ${result.jobsRetried} retried, ${result.jobsDeadLettered} dead-lettered; ${result.approvalsExpired} approval(s) expired. Connectors: ${connectorResult.succeeded} succeeded, ${connectorResult.partial} partial, ${connectorResult.retried} retried, ${connectorResult.deadLettered} dead-lettered, ${connectorResult.outcomeUnknown} outcome unknown.`);
      }
      if (once || stopping) break;
      try {
        await sleep(pollMs, undefined, { signal: shutdownController.signal });
      } catch (error) {
        if (!stopping) throw error;
      }
    }
  } finally {
    await database.close();
  }
}

process.on('SIGINT', () => { stopping = true; shutdownController.abort(); });
process.on('SIGTERM', () => { stopping = true; shutdownController.abort(); });
void run().catch((error: unknown) => {
  console.error('Squirrel workflow worker stopped:', error instanceof DatabaseConfigurationError
    ? error.message : 'Database or worker operation failed. Check connectivity, migrations and runtime grants.');
  process.exitCode = 1;
});
