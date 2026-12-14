import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {withRuntime} from './benchmark-runtime.mjs';
import {buildServer} from '../apps/api/src/server.ts';

for(const name of Object.keys(process.env))if(name.startsWith('SQUIRREL_'))delete process.env[name];
const file=process.argv[2];
if(!file)throw Error('Provide the path to a local GGUF model.');
await withRuntime(file,async({base,key})=>{
  Object.assign(process.env,{SQUIRREL_AI_PROVIDER:'openai-compatible',SQUIRREL_AI_BASE_URL:base+'/v1',
    SQUIRREL_AI_MODEL:'squirrel-bench',SQUIRREL_AI_API_KEY:key,SQUIRREL_AI_TIMEOUT_MS:'30000'});
  const app=buildServer({dbPath:':memory:',logger:false,secureCookies:false});
  try{
    const setup=await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{
      username:'local-probe',displayName:'Test',password:randomBytes(24).toString('hex')}});
    assert.equal(setup.statusCode,201);
    const headers={cookie:String(setup.headers['set-cookie']).split(';')[0],'x-csrf-token':setup.json().csrfToken};
    const result=await app.inject({method:'POST',url:'/api/v1/brain/check',headers,payload:{}});
    assert.equal(result.statusCode,200);
    const {connected,toolCalling,durationMs,remote}=result.json();
    console.log({connected,toolCalling,durationMs,remote});
    assert.equal(remote,false);
    assert.equal(connected,true);
    assert.equal(toolCalling,true);
  }finally{await app.close();}
});
