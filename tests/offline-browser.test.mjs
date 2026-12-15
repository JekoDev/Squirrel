import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const chrome = process.env.SQUIRREL_TEST_CHROME;
test('Chrome upgrades plaintext IndexedDB, protects four queues and deletes per-user keys on logout',
  {skip:chrome ? false : 'Set SQUIRREL_TEST_CHROME to a Chrome executable.'}, async t=>{
    const bundled = await build({configFile:false,publicDir:false,logLevel:'error',build:{
      write:false,lib:{entry:fileURLToPath(new URL('./helpers/offline-browser.mjs',import.meta.url)),formats:['es']},
    }});
    const script = [bundled].flat()[0].output.find(item=>item.type==='chunk').code;
    const profile = await mkdtemp(join(tmpdir(),'squirrel-chrome-test-'));
    t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
    const {promise,resolve,reject} = Promise.withResolvers();
    const server = createServer((req,res)=>{
      if (req.url==='/result' && req.method==='POST' && req.headers.origin===origin) {
        let status='';
        req.on('data',data=>{status+=data;});
        req.on('end',()=>{res.end();resolve(status);});
      } else if (req.url==='/') {
        res.writeHead(200,{'content-type':'text/html','content-security-policy':"default-src 'self'"});
        res.end('<script type="module" src="/test.js"></script>');
      } else if (req.url==='/test.js') {
        res.writeHead(200,{'content-type':'text/javascript'});
        res.end(script);
      } else res.writeHead(404).end();
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    const timeout=setTimeout(()=>reject(new Error('Browser test timed out')),30000);
    t.after(()=>{clearTimeout(timeout);server.close();server.closeAllConnections();});
    await runChrome(profile,origin,promise,reject);
  });

async function runChrome(profile,origin,promise,reject) {
    // The test driver runs in the opener while the second window is focused.
    // Avoid Chrome stretching each polling interval in that hidden driver to 1s.
    const browser = spawn(chrome,['--headless','--disable-background-networking','--disable-background-timer-throttling','--no-first-run',
      '--disable-popup-blocking','--no-default-browser-check','--user-data-dir='+profile,origin],{windowsHide:true,stdio:'ignore',
      env:Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('SQUIRREL_'))),
    });
    const closed=once(browser,'close');
    browser.once('error',reject);
    browser.once('exit',()=>reject(new Error('Chrome exited before the storage checks finished')));
    try { assert.equal(await promise,'passed'); }
    finally {
      if (browser.exitCode===null && browser.signalCode===null) browser.kill();
      await closed;
    }
}

async function prepareRightsChange(app,mode,password){
  const bootstrap=await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{
    username:'supervisor',displayName:'Supervisor',password:randomBytes(24).toString('hex'),sampleData:true}});
  assert.equal(bootstrap.statusCode,201);
  const headers={cookie:bootstrap.headers['set-cookie'].split(';')[0],'x-csrf-token':bootstrap.json().csrfToken};
  const admin=async(method,path,payload)=>{
    const r=await app.inject({method,url:'/api/v1/'+path,headers:{...headers,'idempotency-key':randomBytes(16).toString('hex')},payload});
    assert.ok([200,201].includes(r.statusCode),path+' '+r.statusCode);
    return r.json();
  };
  const grants=accessLevel=>[{warehouseId:'warehouse-main',accessLevel}];
  const user=await admin('POST','users',{username:'tester',displayName:'Session Test',role:'operator',
    password,warehouseGrants:grants('edit')});
  const {orderId}=await admin('POST','orders',{customerName:'Assigned order',lines:[{sku:'MOSS-001',quantity:'1'}]});
  const order=(await admin('GET','orders')).find(row=>row.id===orderId);
  await admin('PATCH','orders/'+orderId+'/pick-task',{assignedUserId:user.id,expectedVersion:order.pickTask.version});
  return ()=>admin('PATCH','users/'+user.id,mode==='rights-role'?{role:'viewer'}:{warehouseGrants:grants('view')});
}

test('Chrome verifies first-run sample choices, CSV onboarding, authenticator setup, remote session revocation, offline serial picking, receiving, putaway, cross-tab logout, user switch, session rotation, revocation and expiry',
  {skip:chrome ? false : 'Set SQUIRREL_TEST_CHROME to a Chrome executable.'}, async t=>{
    const { buildServer } = await import('../apps/api/src/server.ts');
    const { DatabaseSync } = await import('node:sqlite');
    const { readFile,writeFile } = await import('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(),'squirrel-session-test-'));
    t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
    const webRoot=join(dir,'web');
    await build({configFile:'apps/web/vite.config.ts',logLevel:'error',build:{outDir:webRoot}});
    const html=await readFile(join(webRoot,'index.html'),'utf8');
    const entry=html.match(/<script[^>]+src="([^"]+)"/)[1];
    const script=await readFile(new URL('./helpers/session-browser.js',import.meta.url),'utf8');
    await writeFile(join(webRoot,'check.html'),html.replace(entry,'/check.js'));
    // Simulate a peer missing both cross-tab notifications but retaining its
    // local expiry timer and access to the shared storage when it wakes.
    await writeFile(join(webRoot,'quiet.html'),html.replace(entry,'/quiet.js'));
    await writeFile(join(webRoot,'quiet.js'),`
      window.BroadcastChannel=undefined;
      window.addEventListener('storage',event=>event.stopImmediatePropagation(),true);
      await import(${JSON.stringify(entry)});
    `);
    await writeFile(join(webRoot,'signal.txt'),'ok');
    const receiving = await readFile(new URL('./helpers/receiving-browser.js',import.meta.url),'utf8');
    // The test runner chooses the scenario. Serve only its driver. Keep the one-run
    // signal value in the Chrome fragment across reloads, outside HTTP request URLs.
    const driverGuard=`
      const runKey=location.hash.slice(1);
      if(!/^[a-f0-9]{64}$/.test(runKey))throw Error('Missing test run');
      const signalOptions={headers:{'x-test-run':runKey},cache:'no-store'};
    `;
    for (const mode of ['rights-site','rights-role','tabs-missed','tabs-expiry','tabs-revoke','tabs-rotate','storage-read','storage-clear','storage-marker','recovery','setup-empty','setup-samples','setup-reset-empty','setup-reset-samples','mandatory','authenticator','sessions','employees','reset','receiving-pages','receiving','picking','tabs','generation','revoke','expiry']) {
      const dbPath=join(dir,mode+'.sqlite');
      const rights=mode.startsWith('rights-');
      const recoveryPassword=mode==='recovery'||rights?randomBytes(24).toString('hex'):'';
      let downgrade;
      const runKey=randomBytes(32).toString('hex');
      let maintenance;
      const savedEnv={...process.env};
      if(['employees','reset','recovery'].includes(mode)){
        const {maintenanceServer}=await import('../scripts/workspace-maintenance-service.mjs');
        const key=randomBytes(32);
        const channel=join(dir,'channel.key');
        const backup=join(dir,'backup.key');
        await writeFile(channel,key.toString('hex'),{mode:0o600});
        await writeFile(backup,randomBytes(32).toString('hex'),{mode:0o600});
        const maintenanceDb=new DatabaseSync(dbPath);
        const codeDir=mode!=='employees'?await mkdtemp(join(dir,'codes-')):undefined;
        maintenance=maintenanceServer({db:maintenanceDb,dir,codeDir},key);
        maintenance.once('close',()=>maintenanceDb.close());
        maintenance.listen(0,'127.0.0.1');
        await once(maintenance,'listening');
        process.env.SQUIRREL_MAINTENANCE_KEY_FILE=channel;
        process.env.SQUIRREL_MAINTENANCE_PORT=String(maintenance.address().port);
        process.env.SQUIRREL_BACKUP_KEY_FILE=backup;
      }
      const app=buildServer({webRoot,dbPath,mfaPolicy:mode==='mandatory'?'admin':'optional',totpKeyHex:randomBytes(32).toString('hex'),logger:false,bootstrapToken:'',containerMode:false});
      const db=new DatabaseSync(dbPath);
      let resetCode='';
      if(mode.startsWith('setup-reset-')){
        const {sqliteTransaction,DEMO_TENANT_ID:tenantId}=await import('../packages/db/src/index.ts');
        const {issueSqliteSetup}=await import('../scripts/reset-setup.mjs');
        db.exec('UPDATE tenants SET reset_generation=1; DELETE FROM pending_first_setup');
        const receipt=await sqliteTransaction(db,()=>issueSqliteSetup(db,{tenantId,generation:1,dir}));
        resetCode=JSON.parse(await readFile(receipt.file,'utf8')).code;
      }
      const driver=rights||mode.startsWith('storage-')||mode.startsWith('tabs-')||['tabs','generation','recovery','revoke','expiry'].includes(mode)?script:receiving;
      await writeFile(join(webRoot,'check.js'),driverGuard+driver.replaceAll('__ENTRY__',entry)
        .replace('__SCENARIO__',mode).replace('__TEST_PASSWORD__',recoveryPassword).replace('__RESET_TEST_CODE__',resetCode));
      const {promise,resolve,reject}=Promise.withResolvers();
      const trace=[];
      const countScopes=[];
      let recovered=false;
      let verifyClaim;
      app.addHook('preHandler',async request=>{
        if(request.url==='/api/v1/counts') countScopes.push([request.headers['x-squirrel-generation'],request.body.countedQuantity]);
      });
      let actionUsed=false;
      let signalsRemaining=2; // One optional transition and one terminal result per isolated profile.
      let requestsRemaining=4096;
      app.addHook('onRequest',async (request,reply)=>{
        // Include failed signal authentication in the per-profile request budget.
        if(requestsRemaining===0)return reply.code(429).send();
        requestsRemaining--;
        if(!request.url.startsWith('/signal.txt?')){
          trace.push(request.url.split('?')[0]);
          return;
        }
        if(request.method!=='GET'||request.headers['x-test-run']!==runKey)return reply.code(403).send();
        if(!signalsRemaining)return reply.code(429).send();
        signalsRemaining--;
        if(request.url.startsWith('/signal.txt?result=')){
          signalsRemaining=0;
          resolve(decodeURIComponent(request.url.split('=')[1]));
          return;
        }
        const action=rights?'downgrade':{recovery:'restore',generation:'advance',expiry:'shorten',revoke:'revoke',
          'tabs-missed':'shorten','tabs-expiry':'shorten','tabs-revoke':'revoke'}[mode];
        if(!action||actionUsed||request.url!=='/signal.txt?'+action)return reply.code(403).send();
        actionUsed=true;
        if(rights){
          try{await downgrade();}
          catch(error){reject(error);throw error;}
        }
        if(mode==='recovery' && request.url==='/signal.txt?restore' && !recovered){
          recovered=true;
          try{
            const {verifyOfflineRecovery}=await import('./helpers/offline-recovery.mjs');
            verifyClaim=await verifyOfflineRecovery(app,db,dir,recoveryPassword);
          }catch(error){reject(error);throw error;}
        }
        if(mode==='generation' && request.url==='/signal.txt?advance'){
          db.exec('UPDATE tenants SET reset_generation=2');
        }
        if (request.url==='/signal.txt?shorten') {
          db.prepare('UPDATE auth_sessions SET expires_at=?').run(new Date(Date.now()+(mode.startsWith('tabs-')?18000:4400)).toISOString());
        }
        if (request.url==='/signal.txt?revoke') {
          db.prepare('UPDATE auth_sessions SET revoked_at=?').run(new Date().toISOString());
        }
      });
      const timeout=setTimeout(()=>reject(new Error('Session browser test timeout: '+mode)),45000);
      try {
        const origin=await app.listen({host:'127.0.0.1',port:0});
        if(rights)downgrade=await prepareRightsChange(app,mode,recoveryPassword);
        assert.equal((await app.inject('/signal.txt?result=passed')).statusCode,403);
        assert.equal((await app.inject('/signal.txt?restore')).statusCode,403);
        await runChrome(join(dir,'profile-'+mode),origin+'/check.html#'+runKey,promise,reject);
        if(rights){
          assert.ok(actionUsed);
          assert.ok(!trace.includes('/api/v1/counts'),'revoked count was sent');
          assert.equal(trace.filter(url=>url==='/api/v1/auth/login').length,2);
        }
        if(mode.startsWith('tabs-')){
          if(mode!=='tabs-rotate')assert.ok(actionUsed,mode);
          assert.deepEqual(countScopes,[],mode+' must not submit the queued count');
          if(mode==='tabs-rotate'||mode==='tabs-missed')assert.equal(trace.filter(url=>url==='/api/v1/auth/password').length,1);
        }
        if(mode.startsWith('storage-')){
          assert.equal(trace.filter(url=>url==='/api/v1/auth/logout').length,1);
          assert.equal(countScopes.length,0);
        }
        if(mode==='reset'){
          assert.equal(db.prepare('SELECT count(*) n FROM user_accounts').get().n,0);
          assert.equal(db.prepare('SELECT generation FROM pending_reset_setup').get().generation,1);
        }
        const afterRecovery=['generation','recovery'].includes(mode);
        assert.equal(db.prepare('SELECT count(*) AS n FROM cycle_count_adjustments').get().n,afterRecovery?1:0);
        if(mode==='recovery'){
          assert.ok(recovered);
          await verifyClaim();
        }
        if(afterRecovery){
          assert.equal(trace.filter(url=>url==='/api/v1/counts').length,1);
          assert.deepEqual(countScopes,[['2','13']]);
        }
      } catch(error) {console.error(mode,trace.slice(-17));throw error;
      } finally {
        clearTimeout(timeout);
        if(maintenance) {
          await new Promise(resolve=>maintenance.close(resolve));
          for(const name of ['SQUIRREL_MAINTENANCE_KEY_FILE','SQUIRREL_MAINTENANCE_PORT','SQUIRREL_BACKUP_KEY_FILE']){
            if(savedEnv[name]===undefined) delete process.env[name]; else process.env[name]=savedEnv[name];
          }
        }
        db.close();
        await app.close();
      }
    }
  });
