// Executed inside the disposable API container. No listener on a public interface.
import assert from 'node:assert/strict';
import {createServer} from 'node:https';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

// A single bounded message from the wizard test. Neither request destinations
// nor the account name can be changed through the input pipe.
async function fixture(){
  const chunks=[];
  let bytes=0;
  for await(const chunk of process.stdin){
    bytes+=chunk.length;
    if(bytes>16384)throw Error('Oversized relay fixture');
    chunks.push(chunk);
  }
  const {password,key,cert,token}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(typeof password!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(password))
    throw Error('Invalid temporary password');
  return {password,key,cert,token};
}
const {password,key,cert,token}=await fixture();
const recipient='review@example.test';
assert.equal(process.env.SQUIRREL_MAIL_RELAY_URL,'https://127.0.0.1:18443/accept');
assert.equal(process.env.SQUIRREL_MAIL_RECIPIENTS,recipient);
assert.ok(token && process.env.SQUIRREL_MAIL_RELAY_TOKEN===token);
const received=[];
const relay=createServer({key,cert},async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  received.push({body,authorized:req.headers.authorization==='Bearer '+token,
    digest:req.headers['idempotency-key'],route:req.method+' '+req.url});
  res.writeHead(body.subject==='New MAIL-FAIL'?503:202).end();
});
const headers={};
async function request(path,data,status=200){
  const response=await fetch('http://127.0.0.1:3001/api/v1/'+path,{
    method:data?'POST':'GET',headers:{...headers,...(data?{'content-type':'application/json'}:{})},
    body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(15000),
  });
  const result=await response.json();
  if(Array.isArray(status)){
    assert.ok(status.includes(response.status),path+' HTTP '+response.status);
    return {status:response.status,delivery:result.delivery};
  }
  assert.equal(response.status,status,path);
  if(path==='auth/login'){
    headers.cookie=response.headers.get('set-cookie').split(';')[0];
    headers['x-csrf-token']=result.csrfToken;
  }
  return result;
}

relay.listen(18443,'127.0.0.1');
await once(relay,'listening');
try{
  await request('auth/login',{username:'wizardadmin',password});
  // An empty PostgreSQL workspace needs its first warehouse for catalog edits.
  await request('warehouses',{code:'RELAY',name:'Review warehouse',timezone:'Europe/Berlin'},201);
  for(const [id,address] of [['allowed',recipient],['blocked','other@example.test']]){
    const definition={schemaVersion:1,id:'mail-'+id,name:'Internal relay '+id,
      trigger:{eventType:'catalog.product.create'},steps:[
        {id:'draft',kind:'email_draft',recipient:address,subject:'New {{sku}}',message:'Review {{category}}'},
        {id:'send',kind:'email_send'},
      ]};
    await request('workflows',{definition,active:true},201);
  }
  for(const sku of ['MAIL-OK','MAIL-FAIL']){
    await request('products',{sku,name:sku,category:'Plants',uom:'each',reorderPoint:'0'},201);
  }
  const drafts=()=>request('workflow-email-drafts');
  let items=[];
  for(let i=0;i<80;i++){
    items=await drafts();
    if(items.length===4)break;
    await delay(250);
  }
  assert.equal(items.length,4);
  assert.ok(items.every(d=>d.delivery==='pending'&&d.enabled===(d.recipient===recipient)));
  const decide=(d,status=200)=>request('workflow-email-drafts/'+d.id+'/decision',
    {decision:'send',actionDigest:d.actionDigest},status);
  await decide(items.find(d=>!d.enabled),409);
  const ok=items.find(d=>d.enabled&&d.subject==='New MAIL-OK');
  await decide({...ok,actionDigest:'0'.repeat(64)},409);
  assert.equal(received.length,0);
  const attempts=await Promise.all([decide(ok,[200,409]),decide(ok,[200,409])]);
  assert.deepEqual(attempts.map(a=>a.status).sort(),[200,409]);
  assert.equal(attempts.find(a=>a.status===200).delivery,'accepted');
  await decide(ok,409);
  const fail=items.find(d=>d.enabled&&d.subject==='New MAIL-FAIL');
  assert.equal((await decide(fail)).delivery,'unknown');
  await decide(fail,409);
  assert.deepEqual(received,[ok,fail].map(d=>({
    authorized:true,route:'POST /accept',digest:d.actionDigest,
    body:{tenantId:process.env.SQUIRREL_MAIL_TENANT,idempotencyKey:d.actionDigest,recipient,subject:d.subject,message:'Review Plants'},
  })));
  assert.deepEqual((await drafts()).map(d=>d.delivery).sort(),['accepted','pending','pending','unknown']);
  console.log('Verified worker drafts, recipient policy, digest, HTTPS acceptance, uncertain response and replay refusal.');
}finally{
  relay.close();
  relay.closeAllConnections();
}
