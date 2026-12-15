import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync, mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { resolve } from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {loopbackHttps,verifyQrHttps} from '../tests/helpers/qr-https.mjs';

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

const prepare=()=>execFileSync(process.execPath,['scripts/setup-server.mjs','--prepare'],{cwd:root,encoding:'utf8'});
const output=prepare();
assert.equal(output.trim().split('\n').at(-1),'SQUIRREL_SETUP=pending');
assert.equal(statSync(path).mode & 0o777,0o600);
const original=config();
const code=original.SQUIRREL_BOOTSTRAP_TOKEN;
assert.ok(code && !output.includes(code) && output.includes('--show-code'));
assert.equal((await request('health')).database,'postgres');
const initial=await request('auth/status');
assert.equal(initial.tenantId,'main');
assert.equal(initial.bootstrapRequired,true);
assert.equal(initial.bootstrapTokenRequired,true);
const credentials={username:'wizardadmin',password:randomUUID()};
const account={...credentials,displayName:'Test Admin',sampleData:false};
await request('auth/bootstrap',account,403);
await request('auth/bootstrap',{...account,bootstrapToken:code},201);

const ready=prepare();
assert.ok(!ready.includes(code));
assert.equal(ready.trim().split('\n').at(-1),'SQUIRREL_SETUP=ready');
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

// Trust a throwaway certificate only in this test API. Feed private material via stdin.
const dir=mkdtempSync(resolve(tmpdir(),'squirrel-test-mail-'));
const base=['compose','-p','squirrel-wizard','--env-file',path,'-f','compose.postgres.yaml'];
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(COMPOSE_|SQUIRREL_)/i.test(k)));
const docker=(args,options={})=>execFileSync('docker',args,{cwd:root,env,stdio:'inherit',...options});
const up=['up','-d','--no-deps','--no-build','--force-recreate','--wait','--wait-timeout','120','api'];
try{
  const keyPath=resolve(dir,'key.pem'),certPath=resolve(dir,'ca.crt');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1',
    '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',keyPath,'-out',certPath],{stdio:'ignore'});
  chmodSync(certPath,0o644);
  const overlay=resolve(dir,'compose.mail-test.json'),mailEnv=resolve(dir,'mail.env');
  const token=randomUUID();
  writeFileSync(mailEnv,['SQUIRREL_MAIL_TENANT=main','SQUIRREL_MAIL_RELAY_URL=https://127.0.0.1:18443/accept',
    'SQUIRREL_MAIL_RECIPIENTS=review@example.test','SQUIRREL_MAIL_RELAY_TOKEN='+token,''].join('\n'),{mode:0o600});
  writeFileSync(overlay,JSON.stringify({services:{api:{
    environment:{NODE_EXTRA_CA_CERTS:'/tmp/squirrel-mail-ca.crt'},
    volumes:[certPath+':/tmp/squirrel-mail-ca.crt:ro',resolve(root,'tests/helpers/workflow-relay.mjs')+':/tmp/workflow-relay.mjs:ro'],
  }}}));
  const args=[...base,'--env-file',mailEnv,'-f',overlay];
  const {services}=JSON.parse(docker([...args,'config','--format','json'],{encoding:'utf8',stdio:['ignore','pipe','inherit']}));
  assert.ok(services.api.environment.SQUIRREL_MAIL_RELAY_TOKEN===token);
  for(const [name,service] of Object.entries(services)){
    if(name!=='api')assert.ok(!JSON.stringify(service).includes(token),name);
  }
  try{
    docker([...args,...up]);
    docker([...args,'exec','-T','api','node','/tmp/workflow-relay.mjs'],{
      input:JSON.stringify({password:credentials.password,key:readFileSync(keyPath,'utf8'),cert:readFileSync(certPath,'utf8'),token}),
      stdio:['pipe','inherit','inherit'],timeout:60000,
    });
  }finally{
    docker([...base,...up]);
  }
}finally{
  rmSync(dir,{recursive:true,force:true});
}

// Keep the generated test password inside this process while switching to the
// online stack. Only trust this disposable Caddy instance for these requests.
const domain='squirrel.localhost';
execFileSync(process.execPath,['scripts/setup-server.mjs','--online',domain],{cwd:root,stdio:'inherit'});
const online=[...base,'--env-file',resolve(root,'.env.squirrel-online'),'-f','compose.online.yaml'];
let ca;
for(let attempt=0;attempt<30;attempt++){
  try{
    ca=docker([...online,'exec','-T','edge','cat','/data/caddy/pki/authorities/local/root.crt'],
      {stdio:['ignore','pipe','ignore'],timeout:5000});
    if(ca.length)break;
  }catch{ /* Caddy creates the local CA during startup. */ }
  await delay(1000);
}
assert.ok(ca?.length,'Missing disposable HTTPS certificate');
const send=loopbackHttps(domain,443,ca);
const signed=await send('/api/v1/auth/login',credentials);
assert.equal(signed.status,200);
await verifyQrHttps(send,'main',signed);
const signedOut=await send('/api/v1/auth/logout',{},{
  cookie:signed.headers['set-cookie'][0].split(';')[0],'x-csrf-token':JSON.parse(signed.text).csrfToken,
});
assert.equal(signedOut.status,200);
console.log('Verified QR pairing over Caddy HTTPS, secure cookie replacement, independent sessions, replay rejection and logout.');
