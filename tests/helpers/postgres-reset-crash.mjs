import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,realpathSync} from 'node:fs';
import {basename,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {commitWorkspace} from '../../scripts/workspace-maintenance-service.mjs';

assert.equal(process.env.SQUIRREL_TEST_POSTGRES_DISPOSABLE,'true');
const {dir,codeDir,phase,message,operatorUrl,probeUrl}=JSON.parse(readFileSync(0,'utf8'));
assert.equal(dirname(realpathSync(dir)),realpathSync(tmpdir()));
assert.equal(dirname(realpathSync(codeDir)),realpathSync(dir));
assert.match(basename(dir),/^squirrel-pg-archive-[a-zA-Z0-9]+$/);
assert.ok(['before','after'].includes(phase));
const target=new URL(operatorUrl);
assert.equal(target.pathname,'/squirrel_test');
assert.match(target.username,/^operator_[a-f0-9]{16}$/);
assert.match(new URL(probeUrl).pathname,/^\/squirrel_probe_[a-f0-9]{16}$/);
assert.equal(message.tenantId,'lock-'+target.username.slice('operator_'.length));
const {Pool}=createRequire(new URL('../../apps/api/package.json',import.meta.url))('pg');
const pool=new Pool({connectionString:operatorUrl,max:1});
const probe=new Pool({connectionString:probeUrl,max:1});
const operator={async connect(){
  const client=await pool.connect();
  const query=client.query.bind(client);
  client.query=async(sql,...args)=>{
    if(sql!=='COMMIT') return query(sql,...args);
    if(phase==='before') process.exit(71);
    await query(sql);
    process.exit(72);
  };
  return client;
}};
await commitWorkspace({dir,codeDir,operator,probe},message);
throw Error('Missing PostgreSQL COMMIT');
