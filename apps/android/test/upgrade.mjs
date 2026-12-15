import {buildServer} from '../../api/src/server.ts';
import {createServer} from 'node:https';
import {request} from 'node:http';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const app=buildServer({webRoot:resolve('apps/web/dist'),dbPath:':memory:',mfaPolicy:'optional',bootstrapToken:'',containerMode:false,
 allowedHostnames:['127.0.0.1','localhost'],allowedOrigins:['https://localhost:39447'],logger:false});
const init=await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{username:'tester',password:process.env.GATE_TEST,displayName:'Test Warehouse',sampleData:true}});
if(init.statusCode!==201)throw Error('setup failed '+init.statusCode);
const base=await app.listen({host:'127.0.0.1',port:0});
const proxy=createServer({key:readFileSync(process.argv[2]),cert:readFileSync(process.argv[3])},(req,res)=>{
 const dest=request(base,{path:req.url,method:req.method,headers:{...req.headers,connection:'close'}},reply=>{
   console.log(req.method,req.url.split('?')[0],reply.statusCode);
   res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
 });
 dest.on('error',()=>{res.writeHead(502);res.end()});
 req.pipe(dest);
});
proxy.listen(0,'127.0.0.1',()=>console.log('READY',proxy.address().port));
setTimeout(()=>process.exit(1),180000).unref();
