import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { setupServer } from '../scripts/setup-server.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'squirrel-wizard-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const calls=[],messages=[];
  const context={dir,show:line=>messages.push(line),run:args=>{
    calls.push(args);
    if(args.includes('exec')) return JSON.stringify(context.status);
    return '';
  },status:{tenantId:'main',bootstrapRequired:true,bootstrapTokenRequired:true}};
  return {context,calls,messages,path:join(dir,'.env.squirrel-wizard')};
}

test('wizard reuses independent keys, skips token removal until signup and recreates the API',t=>{
  const {context,calls,messages,path}=fixture(t);
  assert.equal(setupServer(context),'pending');
  const config=parseEnv(readFileSync(path,'utf8'));
  const secrets=Object.values(config).filter(v=>/^[a-f0-9]{64}$/.test(v));
  assert.equal(new Set(secrets).size,4);
  assert.deepEqual(messages.filter(m=>secrets.includes(m)),[config.SQUIRREL_BOOTSTRAP_TOKEN]);
  assert.equal(setupServer(context),'pending');
  assert.deepEqual(parseEnv(readFileSync(path,'utf8')),config);
  messages.length=0;
  context.status.bootstrapRequired=false;
  assert.equal(setupServer(context),'ready');
  delete config.SQUIRREL_BOOTSTRAP_TOKEN;
  assert.deepEqual(parseEnv(readFileSync(path,'utf8')),config);
  assert.equal(setupServer(context),'ready');
  assert.equal(calls.filter(args=>args.includes('--force-recreate')).length,1);
  assert.ok(secrets.every(value=>!JSON.stringify([calls,messages]).includes(value)));
});

test('wizard refuses an orphaned volume, a pre-existing setup, and reset recovery',t=>{
  const {context,path}=fixture(t);
  assert.throws(()=>setupServer({...context,run:args=>args.includes('volume')?'existing':''}),/Bestehende/);
  assert.deepEqual(readdirSync(context.dir),[]);
  context.status.resetSetupRequired=true;
  assert.throws(()=>setupServer(context),/Wiederherstellung/);
  assert.ok(parseEnv(readFileSync(path,'utf8')).SQUIRREL_BOOTSTRAP_TOKEN);
  writeFileSync(path,'foreign configuration');
  assert.throws(()=>setupServer(context),/Einstellungen/);
  assert.equal(readFileSync(path,'utf8'),'foreign configuration');
});
