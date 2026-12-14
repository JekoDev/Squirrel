import {buildServer} from '../apps/api/src/server.ts';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

const exec=promisify(execFile);
const cwd=resolve('apps/desktop');
const options={cwd,windowsHide:true};
const compile=await exec('cargo',['test','--release','--offline','--locked','--no-run','--message-format=json'],options);
const target=compile.stdout.trim().split('\n').map(line=>JSON.parse(line)).find(x=>x.executable&&x.profile.test);
assert.ok(target?.executable);
for(const key of Object.keys(process.env))if(key.startsWith('SQUIRREL_'))delete process.env[key];
const root=await mkdtemp(join(tmpdir(),'squirrel-webview-'));
const dbPath=join(root,'desktop.sqlite');
const app=buildServer({dbPath,logger:false,webRoot:resolve('apps/web/dist'),secureCookies:false,mfaPolicy:'optional'});
try{
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const password=randomBytes(24).toString('hex');
  const setup=await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{username:'tester',displayName:'Test',password}});
  assert.equal(setup.statusCode,201);
  async function check(mode,keep){
    const env={...process.env,SQ_TEST_DIR:root,SQ_TEST_URL:origin,SQ_TEST_PASS:password,SQ_TEST_MODE:mode,SQ_TEST_KEEP:keep?'yes':'no'};
    try{
      await exec(target.executable,['--ignored','--exact','smoke::webview_session'],{...options,env,timeout:30000});
    }catch(error){console.error(error.stdout,error.stderr);throw Error('WebView2 test failed: '+mode);}
    console.log(keep?'persistent':'private',mode,'passed');
    await delay(800);
  }
  await check('login',false);
  await check('anonymous',false);
  await check('login',true);
  await check('resume',true);
  await check('anonymous',false);
  await check('logout',true);
  await check('anonymous',true);
  await check('login',true);
  const db=new DatabaseSync(dbPath);
  try{
    db.prepare('UPDATE auth_sessions SET expires_at=?').run(new Date(Date.now()-1000).toISOString());
  }finally{db.close();}
  await check('anonymous',true);
}finally{
  await app.close();
  await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
}
