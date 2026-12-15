import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { setupServer,setupOnline,checkOnline,showCode,updateOnline } from '../scripts/setup-server.mjs';

test('SSH preparation never prints the private code or exposes unfinished setup',t=>{
  const {context,messages,path}=fixture(t);
  context.agent=true;
  const run=context.run;
  context.run=(args,quiet)=>{
    if(args.includes('--project-name'))assert.equal(quiet,true);
    return run(args);
  };
  assert.equal(setupServer(context),'pending');
  const code=parseEnv(readFileSync(path,'utf8')).SQUIRREL_BOOTSTRAP_TOKEN;
  assert.throws(()=>showCode({...context,terminal:false}),/Terminal/);
  assert.throws(()=>setupOnline('stock.example.org',context),/Admin/);
  assert.ok(!messages.join('').includes(code));
  showCode({...context,terminal:true});
  assert.ok(messages.pop()===code);
  context.status.bootstrapRequired=false;
  assert.equal(setupServer(context),'ready');
  assert.throws(()=>showCode({...context,terminal:true}),/Kein ausstehender/);
  assert.ok(!messages.join('').includes(code));
});

test('external wizard check uses only anonymous requests and rejects incomplete deployments',async ()=>{
  const domain='stock.example.org',origin='https://'+domain;
  const replies=[
    ['http://'+domain+'/',()=>Response.redirect(origin+'/',308)],
    [origin+'/',()=>new Response('<title>Squirrel</title><div id="root"></div>',{headers:{'content-type':'text/html'}})],
    [origin+'/api/v1/health',()=>Response.json({status:'ok',database:'postgres'})],
    [origin+'/api/v1/auth/status',()=>Response.json({tenantId:'main',bootstrapRequired:false})],
    [origin+'/api/v1/inventory',()=>new Response(null,{status:401})],
  ];
  let count=0;
  const run=(index,override)=>{
    count=0;
    return checkOnline(domain,(url,options)=>{
      const current=count++;
      assert.equal(url,replies[current][0]);
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'manual');
      assert.equal(options.method,undefined);
      return current===index?override():replies[current][1]();
    });
  };
  assert.equal(await run(),origin);
  assert.equal(count,5);
  for(const [index,override,message] of [
    [0,()=>Response.redirect('https://elsewhere.example.org/'),/Weiterleitung/],
    [1,()=>new Response('unrelated'),/Weboberfläche/],
    [2,()=>Response.json({status:'error',database:'postgres'}),/PostgreSQL/],
    [3,()=>Response.json({tenantId:'main',bootstrapRequired:true}),/Ersteinrichtung/],
    [3,()=>Response.json({tenantId:'main',bootstrapRequired:false,resetSetupRequired:true}),/Ersteinrichtung/],
    [3,()=>new Response('private response'),/Antwortformat/],
    [4,()=>new Response('private response'),/Bestandszugriff/],
  ]){
    await assert.rejects(run(index,override),error=>message.test(error.message)&&!error.message.includes('private response'));
    assert.equal(count,index+1);
  }
});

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

test('online setup requires a private bootstrap, isolated HTTPS overlay and stable hostname',t=>{
  const {context,calls}=fixture(t);
  const start=(domain='stock.example.org')=>setupOnline(domain,context);
  for(const name of ['','*.example.org','https://test.example.org','127.0.0.1','a.b:3001','stock.test/path','bad\nname.org']){
    assert.throws(()=>start(name),/DNS/);
  }
  assert.equal(calls.length,0);
  setupServer(context);
  assert.throws(()=>start(),/Admin-Konto/);
  context.status.bootstrapRequired=false;
  setupServer(context);
  context.status.resetSetupRequired=true;
  assert.throws(()=>start(),/Ersteinrichtung/);
  delete context.status.resetSetupRequired;
  assert.equal(start(),'https://stock.example.org');
  assert.equal(start(),'https://stock.example.org');
  assert.ok(calls.at(-1).includes(join(context.dir,'compose.online.yaml')));
  assert.ok(calls.at(-1).includes('--wait'));
  assert.throws(()=>start('other.example.org'),/Domain/);
  assert.throws(()=>setupServer(context),/Online-Modus/);
});

test('online update verifies the backup before building and never falls back across a migration',async t=>{
  const {context,path}=fixture(t);
  context.status.bootstrapRequired=false;
  setupServer(context);
  const domain='stock.example.org',destination=join(context.dir,'private.sqbak');
  const trace=[];
  let failure='',services='worker\nedge\napi\ndatabase';
  const options={dir:context.dir,checkKey:keys=>{
    assert.ok(keys.includes(parseEnv(readFileSync(path,'utf8')).SQUIRREL_TOTP_KEY));
    if(failure==='key')throw Error('key');
  },run:(args,quiet)=>{
    assert.ok(quiet && args.includes(join(context.dir,'compose.online.yaml')));
    const command=args.slice(args.indexOf(join(context.dir,'compose.online.yaml'))+1);
    trace.push(command.join(' '));
    if(command[0]===failure)throw Error('failed');
    return command.includes('ps')?services:'';
  },backup:async(args,file)=>{
    assert.throws(()=>setupOnline(domain,context),/Wartung/);
    await assert.rejects(updateOnline(domain,destination,options),/Wartung/);
    assert.equal(file,destination);
    assert.ok(args.includes(join(context.dir,'.env.squirrel-wizard')));
    trace.push('backup');
    if(failure==='backup')throw Error('failed');
  }};
  const update=()=>updateOnline(domain,destination,options);
  await assert.rejects(update(),{code:'ENOENT'});
  setupOnline(domain,context);
  await assert.rejects(updateOnline('other.example.org',destination,options),/Domain/);
  await assert.rejects(updateOnline(domain,'relative.sqbak',options),/Sicherungspfad/);
  failure='key';
  await assert.rejects(update(),/key/);
  assert.deepEqual(trace,[]);
  failure='';
  assert.equal(await update(),'https://'+domain);
  assert.deepEqual(trace.slice(2),['stop worker api','backup','build setup','up -d --no-build --wait --wait-timeout 180']);
  services+='\nollama';
  await update();
  assert.equal(trace.at(-1),'--profile gemma up -d --no-deps --force-recreate ollama');
  for(failure of ['backup','build']){
    trace.length=0;
    await assert.rejects(update(),/Bisherige/);
    assert.equal(trace.at(-1),'start worker api');
    assert.ok(!trace.some(c=>c.startsWith('up ')));
    if(failure==='backup')assert.ok(!trace.includes('build setup'));
  }
  failure='up';
  trace.length=0;
  await assert.rejects(update(),/Migration/);
  assert.ok(!trace.includes('start worker api'));
  services='database';
  trace.length=0;
  await assert.rejects(update(),/vier Dienste/);
  assert.ok(!trace.includes('stop worker api'));
});

test('a concurrent online setup cannot overwrite another domain or launch the proxy',t=>{
  const {context,calls}=fixture(t);
  context.status.bootstrapRequired=false;
  setupServer(context);
  const target=join(context.dir,'.env.squirrel-online');
  calls.length=0;
  const run=args=>{
    if(args.includes('exec')) writeFileSync(target,'SQUIRREL_DOMAIN=first.example.org\n',{mode:0o600});
    return context.run(args);
  };
  assert.throws(()=>setupOnline('second.example.org',{...context,run}),{code:'EEXIST'});
  assert.equal(readFileSync(target,'utf8'),'SQUIRREL_DOMAIN=first.example.org\n');
  assert.ok(!calls.some(args=>args.includes('up')));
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
