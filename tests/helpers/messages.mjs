import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

export async function checkMessages(inject,admin,lead,picker,leadId,pickerId){
  const request=(headers,method,path,payload)=>inject({headers,method,url:'/api/v1/messages'+path,payload});
  async function get(headers,path=''){
    const response=await request(headers,'GET',path);
    assert.equal(response.statusCode,200,response.body);
    return response.json();
  }
  const alert={key:randomUUID(),text:'East maintenance',kind:'emergency',confirmation:true,audience:'selected',recipients:[leadId]};
  const send=(actor,data)=>request(actor,'POST','/broadcast',data);
  assert.equal((await send(lead,alert)).statusCode,403);
  const people=await get(picker,'/recipients');
  assert.ok(people.some(p=>p.id===leadId));
  assert.deepEqual(Object.keys(people[0]).sort(),['display_name','id','username']);
  for(const recipients of [[],[leadId,leadId],[leadId,'missing'],Array.from({length:101},(_,i)=>String(i))]){
    assert.equal((await send(admin,{...alert,recipients})).statusCode,400);
  }
  assert.deepEqual(await get(lead),[]);
  assert.deepEqual(await get(admin,'?box=sent'),[]);
  const result=await send(admin,alert);
  assert.equal(result.statusCode,200,result.body);
  const {id}=result.json();
  assert.deepEqual((await send(admin,alert)).json(),{id});
  assert.equal((await send(admin,{...alert,text:'changed'})).statusCode,409);
  assert.deepEqual(await get(lead,'/status'),{pending:1,urgent:1});
  assert.deepEqual(await get(picker),[]);
  assert.equal((await get(admin,'?box=sent')).length,1);
  const mark=(user,message,confirm)=>request(user,'PUT','/'+message+'/read',{confirm});
  const receipts='/'+id+'/receipts';
  assert.equal((await request(lead,'GET',receipts)).statusCode,403);
  assert.equal((await mark(picker,id,true)).statusCode,404);
  assert.equal((await mark(lead,id,false)).statusCode,200);
  assert.equal((await get(admin,receipts))[0].confirmed_at,null);
  assert.deepEqual(await get(lead,'/status'),{pending:1,urgent:1});
  const confirmed=await mark(lead,id,true);
  assert.equal(confirmed.statusCode,200,confirmed.body);
  assert.ok(confirmed.json().confirmed_at);
  assert.deepEqual((await mark(lead,id,true)).json(),confirmed.json());
  assert.equal((await get(admin,receipts))[0].confirmed_at,confirmed.json().confirmed_at);
  assert.deepEqual(await get(lead,'/status'),{pending:0,urgent:0});
  const all=await send(admin,{...alert,key:randomUUID(),kind:'info',confirmation:false,text:'Team news',audience:'all',recipients:[]});
  assert.equal(all.statusCode,200,all.body);
  for(const user of [admin,lead,picker])assert.equal((await get(user,'?box=pending'))[0].body,'Team news');
  assert.equal((await mark(lead,all.json().id,true)).statusCode,404);
  assert.equal((await request(admin,'GET','/'+all.json().id+'/receipts')).statusCode,404);
  const dm=await request(lead,'POST','/direct',{recipient:pickerId,text:'Private message',key:randomUUID()});
  assert.equal(dm.statusCode,200,dm.body);
  assert.equal((await get(picker))[0].body,'Private message');
  assert.equal((await get(lead,'?box=sent'))[0].body,'Private message');
  assert.equal((await mark(admin,dm.json().id,false)).statusCode,404);
  assert.doesNotMatch(JSON.stringify([await get(admin),await get(admin,'?box=sent')]),/Private message/);
  assert.equal((await request(admin,'GET','/'+dm.json().id+'/receipts')).statusCode,404);
}
