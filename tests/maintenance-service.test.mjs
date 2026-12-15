import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,readdir,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {DatabaseSync} from 'node:sqlite';
import {buildServer} from '../apps/api/src/server.ts';
import {openMessage,sealMessage} from '../apps/api/src/maintenance-channel.ts';
import {commitWorkspace} from '../scripts/workspace-maintenance-service.mjs';

test('local handoff rejects altered messages and binds each reply to its request',()=>{
  const key=randomBytes(32);
  const sealed=sealMessage(key,'response/one',{test:true});
  assert.deepEqual(openMessage(key,'response/one',sealed),{test:true});
  assert.throws(()=>openMessage(key,'response/two',sealed));
  assert.throws(()=>openMessage(key,'request',sealed));
  assert.throws(()=>openMessage(randomBytes(32),'response/one',sealed));
  assert.throws(()=>openMessage(key,'response/one',sealed.slice(0,20)+'AA'+sealed.slice(23)));
});

test('separate SQLite service verifies a live administrator and issues a repeatable, revocable receipt',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'squirrel-maint-'));
  const codeDir=join(dir,'private');
  await mkdir(codeDir,{mode:0o700});
  const dbPath=join(dir,'fixture.sqlite');
  const key=join(dir,'channel.key');
  const backup=join(dir,'archive.key');
  const saved={...process.env};
  const socket=createServer();
  socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=String(socket.address().port);
  await new Promise(resolve=>socket.close(resolve));
  let child,app,db;
  t.after(async()=>{
    if(child && child.exitCode===null && child.signalCode===null) {
      const stopped=once(child,'close');
      child.kill();
      await stopped;
    }
    await app?.close();
    db?.close();
    for(const name of ['SQUIRREL_MAINTENANCE_KEY_FILE','SQUIRREL_MAINTENANCE_PORT']){
      if(saved[name]===undefined) delete process.env[name]; else process.env[name]=saved[name];
    }
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  await writeFile(backup,randomBytes(32).toString('hex'),{mode:0o600});
  process.env.SQUIRREL_MAINTENANCE_KEY_FILE=key;
  process.env.SQUIRREL_MAINTENANCE_PORT=port;
  const keygen=()=>spawnSync(process.execPath,['--import','tsx','scripts/workspace-maintenance-service.mjs','keygen'],{encoding:'utf8',windowsHide:true});
  const created=keygen();
  assert.equal(created.status,0,created.stderr);
  const original=await readFile(key,'utf8');
  assert.match(original,/^[a-f0-9]{64}$/);
  assert.ok(!created.stdout.includes(original));
  assert.notEqual(keygen().status,0);
  assert.equal(await readFile(key,'utf8'),original);
  app=buildServer({dbPath,logger:false,bootstrapToken:'',mfaPolicy:'optional',containerMode:false});
  db=new DatabaseSync(dbPath);
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('SQUIRREL_')));
  child=spawn(process.execPath,['--import','tsx','scripts/workspace-maintenance-service.mjs'],{
    windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...env,SQUIRREL_DB_PATH:dbPath,SQUIRREL_DB_DRIVER:'sqlite',
      SQUIRREL_ALLOW_WORKSPACE_RESET:'true',SQUIRREL_RESET_CODE_DIR:codeDir,
      SQUIRREL_BACKUP_KEY_FILE:backup,SQUIRREL_MAINTENANCE_PORT:port,SQUIRREL_MAINTENANCE_KEY_FILE:key,SQUIRREL_RESET_ARCHIVE_DIR:dir}});
  let log='';
  child.stderr.on('data',data=>{log+=data;});
  await Promise.race([once(child.stdout,'data',{signal:AbortSignal.timeout(15000)}),
    once(child,'exit').then(()=>{throw Error('Service stopped '+log);})]);
  const raw=await fetch('http://127.0.0.1:'+port+'/prepare',{method:'POST',headers:{'content-type':'application/octet-stream'},body:'x'.repeat(200)});
  assert.equal(raw.status,400);
  const credentials={username:'owner',password:randomUUID()};
  const session=res=>({cookie:res.headers['set-cookie'].split(';')[0],'x-csrf-token':res.json().csrfToken});
  let owner=session(await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{...credentials,displayName:'Fixture',sampleData:true}}));
  const other=session(await app.inject({method:'POST',url:'/api/v1/auth/login',payload:credentials}));
  const request=(name,payload,headers=owner)=>app.inject({method:payload?'POST':'GET',url:'/api/v1/admin/workspace/reset-'+name,headers,payload});
  const authorize=async(headers=owner,password=credentials.password)=>{
    const preview=(await request('preview',undefined,headers)).json();
    assert.equal(preview.canPrepare,true);
    const grant=await request('authorize',{previewId:preview.previewId,currentPassword:password},headers);
    assert.equal(grant.statusCode,200);
    return grant.json().proof;
  };
  const stale=await authorize();
  db.exec("UPDATE tenants SET name='Renamed'");
  assert.equal((await request('prepare',{proof:stale})).json().error.code,'RESET_PREVIEW_STALE');
  const proof=await authorize();
  assert.equal((await request('prepare',{proof},other)).statusCode,409);
  assert.equal((await request('prepare',{proof},{cookie:owner.cookie})).statusCode,403);
  const result=await request('prepare',{proof});
  assert.equal(result.statusCode,200,result.body);
  const receipt=result.json();
  assert.equal(receipt.canReset,true);
  assert.ok(receipt.records>0);
  assert.equal(result.headers['cache-control'],'no-store');
  assert.deepEqual((await request('prepare',{proof})).json(),receipt);
  const files=await readdir(dir);
  assert.deepEqual(files.filter(f=>f.endsWith('.sqbak')),[receipt.operationId+'.sqbak']);
  const manifest=await readFile(join(dir,receipt.operationId+'.json'),'utf8');
  for(const secret of [proof,credentials.password,dir,owner.cookie]) assert.ok(![manifest,result.body,log].some(text=>text.includes(secret)));
  assert.equal((await request('cancel',{proof})).statusCode,200);
  assert.equal((await request('prepare',{proof})).statusCode,409);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
  const tenantId=db.prepare('SELECT id FROM tenants').get().id;
  const confirm=(proof,{operationId,digest})=>({proof,operationId,digest,typedTenant:tenantId,acceptLoss:true});
  assert.equal((await request('commit',confirm(proof,receipt))).statusCode,409);
  db.exec("INSERT INTO tenants(id,name,created_at) VALUES ('second','Other','now'); INSERT INTO warehouses(id,tenant_id,code,name,timezone) VALUES ('w','second','W','Other','UTC')");
  const foreign=await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',
    payload:{tenantId:'second',username:'outside',password:randomUUID(),displayName:'Separate owner'}});
  assert.equal(foreign.statusCode,201,foreign.body);
  const checkOther=async()=>{
    const me=await app.inject({url:'/api/v1/auth/me',headers:session(foreign)});
    assert.equal(me.statusCode,200);
    assert.equal(me.json().tenantId,'second');
    assert.equal(me.json().user.id,foreign.json().user.id);
  };
  await checkOther();
  const ready=async(headers=owner,password=credentials.password)=>{
    const proof=await authorize(headers,password);
    const result=await request('prepare',{proof},headers);
    assert.equal(result.statusCode,200,result.body);
    return confirm(proof,result.json());
  };
  const changed=await ready();
  db.prepare("UPDATE products SET name='in place' WHERE tenant_id=?").run(tenantId);
  assert.equal((await request('commit',changed)).json().error.code,'RESET_PREVIEW_STALE');
  const colleague={username:'another-admin',password:randomUUID()};
  const add=await app.inject({method:'POST',url:'/api/v1/users',headers:owner,
    payload:{...colleague,role:'admin',displayName:'Second operator'}});
  assert.equal(add.statusCode,201,add.body);
  const secondAdmin=session(await app.inject({method:'POST',url:'/api/v1/auth/login',payload:colleague}));
  const competing=await ready(secondAdmin,colleague.password);
  const final=await ready();
  const status=()=>{
    const res=spawnSync(process.execPath,['--import','tsx','scripts/reset-setup.mjs','status',tenantId,final.operationId],
      {env:{...env,SQUIRREL_DB_PATH:dbPath,SQUIRREL_DB_DRIVER:'sqlite'},encoding:'utf8',windowsHide:true});
    assert.equal(res.status,0,res.stderr);
    return JSON.parse(res.stdout);
  };
  const actor=db.prepare('SELECT user_id AS id,id AS sessionId FROM auth_sessions WHERE csrf_token=?').get(owner['x-csrf-token']);
  db.exec('BEGIN IMMEDIATE');
  try {
    assert.ok(db.prepare("UPDATE event_outbox SET available_at=available_at WHERE tenant_id=?").run(tenantId).changes>0);
    const blocked=await Promise.all([request('commit',final),request('commit',competing,secondAdmin)]);
    for(const result of blocked) assert.ok([409,503].includes(result.statusCode),result.body);
    assert.equal(db.prepare('SELECT count(*) n FROM workspace_reset_log').get().n,0);
  } finally {db.exec('ROLLBACK');}
  assert.equal((await request('commit',{...final,typedTenant:'second'})).statusCode,400);
  assert.equal((await request('commit',{...final,acceptLoss:false})).statusCode,400);
  assert.equal((await request('commit',{...final,digest:'a'.repeat(64)})).statusCode,409);
  assert.equal((await request('commit',final,other)).statusCode,409);
  assert.equal((await request('commit',final,{cookie:owner.cookie})).statusCode,403);
  assert.equal((await request('commit',final,session(foreign))).statusCode,400);
  const receiptPath=join(dir,final.operationId+'.json');
  const intactReceipt=await readFile(receiptPath,'utf8');
  await writeFile(receiptPath,intactReceipt.padEnd(4097));
  assert.equal((await request('prepare',{proof:final.proof})).statusCode,503);
  assert.equal((await request('commit',final)).statusCode,503);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
  await writeFile(receiptPath,intactReceipt);
  const archivePath=join(dir,final.operationId+'.sqbak');
  const intact=await readFile(archivePath);
  const damaged=Buffer.from(intact);
  damaged[damaged.length-1]^=1;
  await writeFile(archivePath,damaged);
  assert.equal((await request('commit',final)).statusCode,503);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
  await writeFile(archivePath,intact);
  const triggers=()=>db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name").all();
  const before=triggers();
  await rename(codeDir,codeDir+'-offline');
  assert.equal((await request('commit',final)).statusCode,503);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
  assert.deepEqual(triggers(),before);
  await rename(codeDir+'-offline',codeDir);
  const interrupt=(phase,actor,confirmation)=>{
    const message={...actor,tenantId,proof:confirmation.proof,confirmation};
    const res=spawnSync(process.execPath,['--import','tsx','tests/helpers/sqlite-reset-crash.mjs'],{
      env:{...env,SQUIRREL_BACKUP_KEY_FILE:backup},input:JSON.stringify({dir,phase,message}),encoding:'utf8',windowsHide:true});
    assert.equal(res.status,phase==='before'?71:72,res.stderr);
    return message;
  };
  interrupt('before',actor,final);
  assert.equal(status().status,'unconfirmed');
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM pending_reset_setup').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM workspace_reset_log').get().n,0);
  assert.deepEqual(triggers(),before);
  assert.equal((await request('preview')).statusCode,200);
  const abandoned=await readdir(codeDir);
  assert.equal(abandoned.length,1);
  await rename(join(codeDir,abandoned[0]),join(dir,'abandoned.key'));
  const [first,second]=await Promise.all([request('commit',final),request('commit',competing,secondAdmin)]);
  assert.ok([401,409].includes(second.statusCode),second.body);
  const done=first.statusCode===409 && first.json().error.code==='RESET_BUSY'?await request('commit',final):first;
  assert.equal(done.statusCode,200,done.body);
  await checkOther();
  assert.deepEqual(done.json(),{completed:true,operationId:final.operationId,generation:1});
  assert.deepEqual(triggers(),before);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,0);
  assert.equal(db.prepare("SELECT name FROM warehouses WHERE tenant_id='second'").get().name,'Other');
  assert.equal(db.prepare('SELECT reset_operation FROM tenants WHERE id=?').get(tenantId).reset_operation,final.operationId);
  assert.equal((await request('commit',final)).statusCode,401);
  assert.equal((await request('preview',undefined,other)).statusCode,401);
  const keys=await readdir(codeDir);
  assert.equal(keys.length,1);
  const {code}=JSON.parse(await readFile(join(codeDir,keys[0]),'utf8'));
  assert.ok(!done.body.includes(code) && !log.includes(code));
  const replay=await commitWorkspace({db,dir,codeDir},{...actor,tenantId,proof:final.proof,confirmation:final});
  assert.equal(replay.generation,1);
  const confirmed=status();
  assert.equal(confirmed.status,'completed');
  assert.equal(confirmed.digest,final.digest);
  assert.equal(confirmed.setupPending,true);
  assert.ok(!JSON.stringify(confirmed).includes(code));
  const history=()=>db.prepare('SELECT operation_id,actor_id,digest,generation,result FROM workspace_reset_log WHERE tenant_id=? ORDER BY generation').all(tenantId);
  assert.deepEqual(history().map(r=>({...r})),[{operation_id:final.operationId,actor_id:actor.id,digest:final.digest,generation:1,result:'completed'}]);
  assert.throws(()=>db.exec("UPDATE workspace_reset_log SET actor_id='changed'"),/RESET_LOG_APPEND_ONLY/);
  assert.throws(()=>db.exec('DELETE FROM workspace_reset_log'),/RESET_LOG_APPEND_ONLY/);
  assert.deepEqual(await readdir(codeDir),keys);
  const recover=receipt=>spawnSync(process.execPath,['--import','tsx','scripts/workspace-archive.mjs','restore',tenantId,
    join(dir,receipt.operationId+'.sqbak'),dbPath,receipt.digest,'1'],{env:{...env,SQUIRREL_BACKUP_KEY_FILE:backup},encoding:'utf8',windowsHide:true});
  assert.equal(recover(changed).status,1);
  assert.equal(status().setupPending,true);
  const restore=recover(final);
  assert.equal(restore.status,0,restore.stderr);
  assert.equal(JSON.parse(restore.stdout).generation,2);
  assert.equal(history().length,1);
  assert.deepEqual(status(),{...confirmed,setupPending:false,currentGeneration:2});
  await checkOther();
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,1);
  assert.equal((await request('preview')).statusCode,401);
  owner=session(await app.inject({method:'POST',url:'/api/v1/auth/login',payload:credentials}));
  const next=await ready();
  const nextActor=db.prepare('SELECT user_id AS id,id AS sessionId FROM auth_sessions WHERE csrf_token=?').get(owner['x-csrf-token']);
  const interrupted=interrupt('after',nextActor,next);
  assert.equal((await request('commit',next)).statusCode,401);
  assert.equal((await commitWorkspace({db,dir,codeDir},interrupted)).generation,3);
  assert.equal((await readdir(codeDir)).length,2);
  assert.deepEqual(triggers(),before);
  const fresh=(await readdir(codeDir)).find(name=>!keys.includes(name));
  const bootstrap=bootstrapToken=>app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{...credentials,displayName:'New',bootstrapToken}});
  assert.equal((await bootstrap(code)).statusCode,403);
  const setup=await bootstrap(JSON.parse(await readFile(join(codeDir,fresh),'utf8')).code);
  assert.equal(setup.statusCode,201,setup.body);
  assert.equal(setup.json().user.generation,3);
  assert.deepEqual(history().map(r=>r.generation),[1,3]);
  await checkOther();
  assert.equal(db.prepare('SELECT count(*) n FROM products').get().n,0);
});
