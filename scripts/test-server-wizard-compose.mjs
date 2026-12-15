import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { resolve } from 'node:path';
import { setupServer } from './setup-server.mjs';

// Only run on the fresh, disposable Linux runner. Keep credentials out of logs.
const root=resolve(import.meta.dirname,'..');
const path=resolve(root,'.env.squirrel-wizard');
if(process.env.GITHUB_ACTIONS!=='true' || process.env.SQUIRREL_TEST_RUNNER!=='github-hosted' ||
   process.env.SQUIRREL_TEST_COMPOSE_DISPOSABLE!=='true' || existsSync(path)){
  throw new Error('Requires a fresh hosted CI runner with a disposable Docker project.');
}
const config=()=>parseEnv(readFileSync(path,'utf8'));
const request=async (route,data,expected=200)=>{
  const response=await fetch('http://127.0.0.1:3001/api/v1/'+route,{
    method:data?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{connection:'close',...(data?{'content-type':'application/json'}:{})},
    body:JSON.stringify(data),
  });
  assert.equal(response.status,expected,route);
  return response.json();
};

let code;
assert.equal(setupServer({show:line=>{if(/^[a-f0-9]{64}$/.test(line)) code=line;}}),'pending');
assert.equal(statSync(path).mode & 0o777,0o600);
const original=config();
assert.ok(code && code===original.SQUIRREL_BOOTSTRAP_TOKEN);
assert.equal((await request('health')).database,'postgres');
const initial=await request('auth/status');
assert.equal(initial.tenantId,'main');
assert.equal(initial.bootstrapRequired,true);
assert.equal(initial.bootstrapTokenRequired,true);
const credentials={username:'wizardadmin',password:randomUUID()};
const account={...credentials,displayName:'Test Admin',sampleData:false};
await request('auth/bootstrap',account,403);
await request('auth/bootstrap',{...account,bootstrapToken:code},201);

assert.equal(setupServer({show:()=>{}}),'ready');
const current=config();
assert.ok(!Object.hasOwn(current,'SQUIRREL_BOOTSTRAP_TOKEN'));
for(const name of ['SQUIRREL_PG_OWNER_PASSWORD','SQUIRREL_PG_RUNTIME_PASSWORD','SQUIRREL_TOTP_KEY']){
  assert.ok(current[name] && current[name]===original[name],name);
}
assert.equal((await request('auth/status')).bootstrapRequired,false);
// The API checks the token before looking for an existing account.
const rejected=await request('auth/bootstrap',{...account,bootstrapToken:code},403);
assert.equal(rejected.error.code,'BOOTSTRAP_TOKEN_INVALID');
await request('auth/login',credentials);
console.log('Wizard installed PostgreSQL, retained the admin, removed the code and rejected reuse.');
