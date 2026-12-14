import { openWorkerDatabase } from '../../apps/api/src/worker-database.ts';
import { runWorkerBatch } from '../../apps/api/src/workflow-worker.ts';

if (!process.send || process.env.SQUIRREL_TEST_POSTGRES_DISPOSABLE !== 'true' ||
    process.env.SQUIRREL_DB_DRIVER !== 'postgres' ||
    new URL(process.env.SQUIRREL_RUNTIME_DATABASE_URL).pathname !== '/squirrel_test') {
  throw new Error('Requires the disposable PostgreSQL process harness.');
}
process.on('disconnect',()=>process.exit(1));
const database=await openWorkerDatabase();
const targets=new Set(JSON.parse(process.env.SQUIRREL_TEST_RECEIPT_EVENTS));
const acknowledge=database.queue.acknowledgeOutboxEvent.bind(database.queue);
database.queue.acknowledgeOutboxEvent=async (id,worker,at)=>{
  if (!targets.has(id)) return acknowledge(id,worker,at);
  process.send(id);
  await new Promise(()=>{}); // Stop between committing the workflow and acknowledging its event.
};
await runWorkerBatch(database.queue,database.runtime,'receipt-interrupted',{leaseMs:3000});
throw new Error('Receipt workflow never reached the acknowledgment boundary.');
