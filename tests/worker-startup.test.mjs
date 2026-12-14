import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { databaseConfig, DatabaseConfigurationError } from '../apps/api/src/database-config.ts';

const postgres = {
  SQUIRREL_DB_DRIVER: 'postgres', SQUIRREL_TENANT_ID: 'test',
  SQUIRREL_RUNTIME_DATABASE_URL: 'postgresql://squirrel_runtime:change-me@localhost:5432/squirrel_test',
};

test('database selection requires a single driver, tenant and separate runtime credentials', () => {
  assert.equal(databaseConfig({}).driver,'sqlite');
  assert.equal(databaseConfig(postgres).driver,'postgres');
  for (const override of [
    {SQUIRREL_DB_DRIVER:'pg'}, {SQUIRREL_DB_DRIVER:'sqlite'}, {SQUIRREL_TENANT_ID:''}, {SQUIRREL_TENANT_ID:'a:b'},
    {SQUIRREL_DB_PATH:'demo.sqlite'}, {SQUIRREL_MIGRATOR_DATABASE_URL:'owner'},
    {SQUIRREL_RUNTIME_DATABASE_URL: undefined},
    {SQUIRREL_RUNTIME_DATABASE_URL: 'postgresql://owner:change-me@localhost/squirrel_test'},
  ]) assert.throws(()=>databaseConfig({...postgres,...override}),DatabaseConfigurationError);
});

test('worker runs a single SQLite poll and the API refuses a PostgreSQL to SQLite fallback', async () => {
  const env = {...process.env, SQUIRREL_DB_PATH:':memory:',SQUIRREL_DB_DRIVER:'sqlite'};
  delete env.SQUIRREL_RUNTIME_DATABASE_URL;
  delete env.SQUIRREL_MIGRATOR_DATABASE_URL;
  const execute = (file,settings) => promisify(execFile)(process.execPath,['--import','tsx','apps/api/src/'+file+'.ts','--once'],
    {env:settings,timeout:20000,windowsHide:true});
  const { stdout } = await execute('worker',env);
  assert.match(stdout,/started with sqlite/);
  delete env.SQUIRREL_DB_PATH;
  await assert.rejects(execute('server',{...env,...postgres,SQUIRREL_DB_PATH:'demo.sqlite'}),error=>
    error.code===1 && /Remove SQUIRREL_DB_PATH/.test(error.stderr) && !error.stderr.includes('change-me'));
  await assert.rejects(execute('worker',{...env,...postgres,SQUIRREL_DB_PATH:'demo.sqlite'}),error=>
    error.code===1 && /Remove SQUIRREL_DB_PATH/.test(error.stderr) && !error.stderr.includes('change-me'));
});
