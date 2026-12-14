// Test-only API process. No fault injection hooks ship in the production server.
import { buildConfiguredServer } from '../../apps/api/src/server.ts';

if (!process.send || process.env.SQUIRREL_TEST_POSTGRES_DISPOSABLE !== 'true' ||
    process.env.SQUIRREL_DB_DRIVER !== 'postgres' ||
    new URL(process.env.SQUIRREL_RUNTIME_DATABASE_URL).pathname !== '/squirrel_test') {
  throw new Error('Requires the disposable PostgreSQL process harness.');
}
const app = await buildConfiguredServer({logger:false});
app.addHook('onSend',async (request,reply,payload)=>{
  if (request.method==='POST' && request.routeOptions.url==='/api/v1/receipts' && reply.statusCode===201) {
    process.send('receipt-ready');
    await new Promise(()=>{}); // Parent terminates this process before HTTP acknowledgment.
  }
  return payload;
});
const address=await app.listen({host:'127.0.0.1',port:0});
process.send(address);
process.on('disconnect',()=>process.exit(1));
