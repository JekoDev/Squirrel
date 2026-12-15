import {buildServer} from '../../api/src/server.ts';
import {createServer} from 'node:https';
import {request} from 'node:http';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
const dbPath=resolve(dirname(process.argv[2]),'sessions.sqlite');
writeFileSync(dbPath,'',{flag:'wx',mode:0o600});
const app=buildServer({webRoot:resolve('apps/web/dist'),dbPath,mfaPolicy:'optional',bootstrapToken:'',containerMode:false,
 allowedHostnames:['127.0.0.1','localhost'],allowedOrigins:['https://localhost:39447'],logger:false});
const init=await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{username:'tester',password:process.env.GATE_TEST,displayName:'Test Warehouse',sampleData:true}});
if(init.statusCode!==201)throw Error('setup failed '+init.statusCode);
const logout=await app.inject({method:'POST',url:'/api/v1/auth/logout',headers:{
 cookie:init.headers['set-cookie'].split(';')[0],'x-csrf-token':init.json().csrfToken,
}});
if(logout.statusCode<200||logout.statusCode>=300)throw Error('setup logout failed '+logout.statusCode);
const base=await app.listen({host:'127.0.0.1',port:0});
// Record only events consumed by upgrade.py. Never echo URLs or header values.
const events=new Set(['GET /api/v1/auth/me','GET /api/v1/auth/status','POST /api/v1/auth/login',
 'POST /api/v1/auth/logout','POST /api/v1/counts']);
const proxy=createServer({key:readFileSync(process.argv[2]),cert:readFileSync(process.argv[3])},(req,res)=>{
 if(!req.url?.startsWith('/')||req.url.startsWith('//'))return res.writeHead(400).end();
 const dest=request(base,{path:req.url,method:req.method,headers:{...req.headers,connection:'close'}},reply=>{
   const event=[...events].find(label=>label===req.method+' '+req.url.split('?')[0]);
   if(event){
     const presented=event==='GET /api/v1/auth/me' && /(?:^|;\s*)squirrel_session=[^;]+/.test(req.headers.cookie??'');
     console.log(event,reply.statusCode,presented?'with-session':'');
   }
   res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
 });
 dest.on('error',()=>{res.writeHead(502);res.end()});
 req.pipe(dest);
});
proxy.listen(0,'127.0.0.1',()=>console.log('READY',proxy.address().port));
setTimeout(()=>process.exit(1),300000).unref();
