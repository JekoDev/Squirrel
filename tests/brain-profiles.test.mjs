import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {DEMO_TENANT_ID} from '../packages/db/src/index.ts';
import {remoteProfiles} from '../apps/api/src/brain-profiles.ts';
import {buildServer} from '../apps/api/src/server.ts';

const profile={tenantId:DEMO_TENANT_ID,id:'TEAM',providerKind:'openai-compatible',models:['test-a','test-b'],baseUrl:'https://cloud.example.invalid/v1'};
const key=randomBytes(24).toString('hex');
const env={SQUIRREL_AI_REMOTE_ENABLED:'true',SQUIRREL_AI_PROFILE_TEAM_KEY:key,SQUIRREL_AI_REMOTE_PROFILES:JSON.stringify([profile])};
test('profiles require server opt-in, dedicated credentials, an unambiguous HTTPS destination and tenant',()=>{
  assert.equal(remoteProfiles(env).length,2);
  assert.deepEqual(remoteProfiles({...env,SQUIRREL_AI_REMOTE_ENABLED:'false'}),[]);
  assert.deepEqual(remoteProfiles({...env,SQUIRREL_AI_PROFILE_TEAM_KEY:'',SQUIRREL_AI_API_KEY:key}),[]);
  for(const entry of [{tenantId:''},{id:'invalid'},{models:['']},{baseUrl:'https://localhost/v1'},{baseUrl:'http://outside.invalid'},
    {baseUrl:'https://cloud.example.invalid//other.invalid/path'},{baseUrl:'https://outside.invalid/?private=value'}]){
    assert.deepEqual(remoteProfiles({...env,SQUIRREL_AI_REMOTE_PROFILES:JSON.stringify([{...profile,...entry}])}),[]);
  }
  assert.deepEqual(remoteProfiles({...env,SQUIRREL_AI_REMOTE_PROFILES:JSON.stringify([profile,profile])}),[]);
});

test('remote selection binds consent to tenant, endpoint and model, preserves local settings and fails closed on profile changes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'brain-profile-'));
  const dbPath=join(dir,'test.sqlite');
  const original=process.env;
  process.env={...original};
  for(const name of Object.keys(process.env))if(name.startsWith('SQUIRREL_'))delete process.env[name];
  Object.assign(process.env,env,{SQUIRREL_AI_REMOTE_PROFILES:JSON.stringify([profile,{...profile,tenantId:'other',models:['foreign']}])});
  const create=()=>buildServer({dbPath,logger:false});
  let app=create();
  t.after(async()=>{process.env=original;await app.close();await rm(dir,{recursive:true,force:true});});
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls.push({url:String(url),body:JSON.parse(init.body),auth:init.headers.Authorization});
    return Response.json({choices:[{message:{role:'assistant',content:null,tool_calls:[
      {id:'check',type:'function',function:{name:'squirrel_health_probe',arguments:'{"ok":true}'}}
    ]}}]});
  });
  const password=randomBytes(24).toString('hex');
  const setup=await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{username:'admin',displayName:'Admin',password}});
  assert.equal(setup.statusCode,201,setup.body);
  const headers={cookie:String(setup.headers['set-cookie']).split(';')[0],'x-csrf-token':setup.json().csrfToken};
  const request=(path,method='GET',payload)=>app.inject({method,headers,url:'/api/v1/brain/'+path,payload});
  const local={providerKind:'ollama',baseUrl:'http://127.0.0.1:11434',model:'local'};
  const saveLocal=()=>request('configuration/local','PUT',local);
  const config=await saveLocal();
  assert.equal(config.statusCode,200,config.body);
  const choices=config.json().remoteChoices;
  assert.deepEqual(choices.map(c=>c.model),profile.models);
  assert.ok(!config.body.includes(key));
  const select=(destination,confirmRemote=true,extra={})=>request('configuration/remote','PUT',{destination,confirmRemote,...extra});
  const [a,b]=choices.map(c=>c.destination);
  assert.equal((await select(a,false)).statusCode,428);
  assert.equal((await select(a,'true')).statusCode,428);
  assert.equal((await select(a,true,{baseUrl:'https://elsewhere.invalid'})).statusCode,400);
  const foreign=remoteProfiles(process.env).find(p=>p.tenantId==='other');
  assert.equal((await select(foreign.choice.destination)).statusCode,400);
  assert.equal((await request('status')).json().remote,false);
  const chosen=await select(a);
  assert.equal(chosen.statusCode,200,chosen.body);
  assert.deepEqual(chosen.json().localConfiguration,local);
  assert.equal(chosen.json().active.model,'test-a');
  assert.equal((await request('check','POST',{})).statusCode,428);
  assert.equal((await request('check','POST',{confirmRemote:true,destination:b})).statusCode,409);
  assert.equal((await request('assist','POST',{message:'Hello model'})).statusCode,409);
  assert.equal(calls.length,0);
  const probe=await request('check','POST',{confirmRemote:true,destination:a});
  assert.equal(probe.json().toolCalling,true,probe.body);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,profile.baseUrl+'/chat/completions');
  assert.equal(calls[0].body.model,'test-a');
  assert.equal(calls[0].auth,'Bearer '+key);
  const userId=(await request('quotas')).json().currentUserId;
  const limit=async()=>(await request('quotas')).json().accounts.find(row=>row.userId===userId).dailyLimit;
  assert.equal((await request('quotas','PUT',{userId,destination:a,dailyLimit:2000})).statusCode,200);
  await app.close();
  app=create();
  assert.equal(await limit(),2000);
  assert.equal((await select(b)).json().active.model,'test-b');
  assert.equal(await limit(),null);
  assert.equal((await request('assist','POST',{message:'Hello model',destination:a})).statusCode,409);
  assert.equal(calls.length,1);
  await app.close();
  process.env.SQUIRREL_AI_REMOTE_PROFILES=JSON.stringify([{...profile,baseUrl:'https://replacement.invalid/v1'}]);
  app=create();
  assert.equal((await request('status')).json().status,'misconfigured');
  assert.equal((await saveLocal()).json().active.remote,false);
  assert.equal((await request('status')).json().model,'local');
  assert.equal((await request('assist','POST',{message:'Hello model',destination:b})).statusCode,409);
  assert.equal(calls.length,1);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{
    assert.equal(db.prepare('SELECT count(*) n FROM tenant_brain_remote_selection').get().n,0);
    const audit=db.prepare("SELECT details_json FROM audit_log WHERE action='brain.provider_configuration.remote'").all();
    assert.equal(audit.length,2);
    assert.ok(!JSON.stringify(audit).includes(key));
    assert.ok(!JSON.stringify(audit).includes(profile.baseUrl));
  }finally{db.close();}
});
