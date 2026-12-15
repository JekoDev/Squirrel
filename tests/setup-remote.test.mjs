import test from 'node:test';
import assert from 'node:assert/strict';
import {remoteSetup} from '../scripts/setup-remote.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const sha='a'.repeat(40);
function fixture(output){
  const calls=[];
  return {calls,run(program,args){
    calls.push([program,...args]);
    return program==='git'?sha:output;
  },async verify(domain){calls.push(['verify',domain]);return 'https://'+domain;}};
}

test('remote preparation pins the commit and reports only the setup state',async()=>{
  for(const state of ['pending','ready']){
    const f=fixture('private diagnostic\nSQUIRREL_SETUP='+state);
    const result=await remoteSetup(['lager','--prepare'],f);
    assert.match(result,state==='pending'?/ausstehend/:/eingerichtet/);
    assert.doesNotMatch(result,/private diagnostic/);
    const ssh=f.calls[1];
    assert.ok(ssh.includes('StrictHostKeyChecking=yes'));
    assert.ok(ssh.includes('ForwardAgent=no'));
    assert.equal(ssh.at(-2),'lager');
    assert.ok(ssh.at(-1).includes('checkout --detach '+sha));
    assert.ok(ssh.at(-1).includes('test "$(git rev-parse HEAD)" = '+sha));
    assert.match(ssh.at(-1),/setup-server.mjs --prepare$/);
    assert.doesNotMatch(ssh.at(-1),/--show-code|--online/);
  }
  await assert.rejects(remoteSetup(['lager','--prepare'],fixture('unexpected')),/Kontostatus/);
});

test('remote tunnel binds only loopback and fails on occupied ports',async()=>{
  const f=fixture('');
  await remoteSetup(['lager','--tunnel'],f);
  assert.equal(f.calls.length,1);
  assert.ok(f.calls[0].includes('ExitOnForwardFailure=yes'));
  assert.deepEqual(f.calls[0].slice(-4),['-N','-L','127.0.0.1:3001:127.0.0.1:3001','lager']);
});

test('online setup verifies externally only after remote success and warns on failed checks',async()=>{
  const args=['lager','--online','lager.example.org'];
  const f=fixture('');
  assert.match(await remoteSetup(args,f),/extern geprüft/);
  assert.match(f.calls[1].at(-1),/setup-server.mjs --online lager.example.org$/);
  assert.doesNotMatch(f.calls[1].at(-1),/git clone/);
  assert.deepEqual(f.calls[2],['verify',args[2]]);
  await assert.rejects(remoteSetup(args,{...f,verify:async()=>{throw Error('TLS');}}),/öffentlich erreichbar.*TLS/);
  const failed=fixture('');
  await assert.rejects(remoteSetup(args,{...failed,run:()=>{throw Error('SSH');}}),/SSH/);
  assert.deepEqual(failed.calls,[]);
});

test('reject unsafe aliases, domains and extra options before execution',async()=>{
  const f=fixture('');
  for(const args of [['-o','--prepare'],['a b','--prepare'],['lager','--show-code'],
    ['lager','--online','example.org;exit'],['lager','--tunnel','extra'],['lager','--online']]){
    await assert.rejects(remoteSetup(args,f));
  }
  assert.deepEqual(f.calls,[]);
});

test('POSIX installer resumes the pinned checkout and stops on local changes',{skip:process.platform==='win32'},async t=>{
  const home=mkdtempSync(join(tmpdir(),'squirrel remote '));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const source=join(home,'source');
  mkdirSync(join(source,'scripts'),{recursive:true});
  writeFileSync(join(source,'scripts','setup-server.mjs'),"console.log('SQUIRREL_SETUP=pending');");
  const env={HOME:home,PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'};
  const git=(...args)=>execFileSync('git',args,{cwd:source,env,encoding:'utf8'}).trim();
  git('init','-q');
  git('add','scripts');
  git('-c','user.name=Test','-c','user.email=test@example.org','commit','-qm','fixture');
  const run=(program,args)=>{
    if(program==='git')return git(...args);
    // Redirect only the clone to a local fixture. No network or SSH credentials.
    const command=args.at(-1).replace('git clone','git -c "url.$HOME/source.insteadOf=https://github.com/JekoDev/Squirrel.git" clone');
    return execFileSync('sh',['-c',command],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  };
  const prepare=()=>remoteSetup(['lager','--prepare'],{run});
  assert.match(await prepare(),/ausstehend/);
  assert.match(await prepare(),/ausstehend/);
  writeFileSync(join(home,'squirrel','scripts','setup-server.mjs'),"console.log('SQUIRREL_SETUP=ready');");
  await assert.rejects(prepare(),/Command failed/);
});
