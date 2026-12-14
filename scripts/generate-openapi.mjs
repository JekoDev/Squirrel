import {readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {apiAccessCatalog} from '../apps/api/src/auth.ts';
import {buildServer} from '../apps/api/src/server.ts';

const target=new URL('../docs/openapi.json',import.meta.url);

// Business handlers currently validate this header independently of Fastify's
// body schema. Locate the actual validator calls, including nested callbacks.
async function keyedOperations() {
  const source=await readFile(new URL('../apps/api/src/server.ts',import.meta.url),'utf8');
  const tree=ts.createSourceFile('server.ts',source,ts.ScriptTarget.Latest,true);
  const keys=new Set();
  function inspect(node) {
    if (ts.isCallExpression(node) && node.expression.getText()==='idempotencyKey') {
      let parent=node.parent;
      while (parent && !(ts.isCallExpression(parent) && /^app\.(post|put|patch|delete)$/.test(parent.expression.getText())))
        parent=parent.parent;
      if (!parent || !ts.isStringLiteral(parent.arguments[0])) throw Error('Unresolved idempotency key check');
      keys.add(parent.expression.getText().slice(4).toUpperCase()+' '+parent.arguments[0].text);
    }
    ts.forEachChild(node,inspect);
  }
  inspect(tree);
  if (!keys.size) throw Error('No idempotency checks detected');
  return keys;
}

function parameters(url,schema,keyed) {
  const params=[];
  for (const [,name] of url.matchAll(/:(\w+)/g)) {
    params.push({name,in:'path',required:true,schema:schema.params?.properties?.[name]??{type:'string'}});
  }
  for (const [name,value] of Object.entries(schema.querystring?.properties??{})) {
    params.push({name,in:'query',required:schema.querystring.required?.includes(name)??false,schema:value});
  }
  if (keyed) params.push({name:'Idempotency-Key',in:'header',required:true,
    description:'Reuse the same key and payload when retrying the same action.',
    schema:{type:'string',pattern:'^[A-Za-z0-9._:-]{8,128}$'}});
  return params;
}

export async function collectApi(appFactory=buildServer) {
  const operations=[];
  const app=appFactory({dbPath:':memory:',logger:false,containerMode:false,mfaPolicy:'optional',
    observeApiRoute:(method,url,schema)=>operations.push({method,url,schema})});
  try { await app.ready(); } finally { await app.close(); }
  return operations.sort((a,b)=>a.url<b.url?-1:a.url>b.url?1:a.method<b.method?-1:a.method>b.method?1:0);
}

export async function generateOpenApi() {
  const {cookie,routes}=apiAccessCatalog();
  const keyed=await keyedOperations();
  const paths={};
  for (const {method,url,schema} of await collectApi()) {
    const key=method+' '+url;
    const policy=routes.get(key);
    if (!policy || !routes.delete(key)) throw Error('Missing or duplicated route policy for '+key);
    if (!url.startsWith('/api/v1/')) throw Error('Unexpected API version '+url);
    const path=url.replace(/:(\w+)/g,'{$1}');
    const verb=method.toLowerCase();
    const publicRoute=policy.permission==='public';
    const security=publicRoute?[]:[method==='GET'?{session:[]}:{session:[],csrf:[]}];
    const csv=url.endsWith('/export');
    const content={};
    if (!csv || url==='/api/v1/bridge/products/export') content['application/json']={schema:{}};
    if (csv) content['text/csv']={schema:{type:'string'}};
    const operation={
      operationId:verb+'_'+url.slice(8).replace(/[:/-]+/g,'_'),
      tags:[url.split('/')[3]],security,
      'x-squirrel-permission':policy.permission,'x-squirrel-roles':policy.roles,
      parameters:parameters(url,schema,keyed.delete(key)),
      ...(schema.querystring?{'x-squirrel-query-schema':schema.querystring}:{}),
      ...(schema.body?{requestBody:{required:true,content:{'application/json':{schema:schema.body}}}}:{}),
      responses:{'2XX':{description:'Successful response. See the API reference for operation-specific results.',content},
        default:{$ref:'#/components/responses/Error'}},
    };
    if(policy.generationBound) operation.parameters.push({
      name:'X-Squirrel-Generation',in:'header',required:false,
      description:'Required after a workspace reset. Preserve user.generation from the original session when queuing offline work. Omission means generation zero.',
      schema:{type:'integer',minimum:0,maximum:2147483647}
    });
    (paths[path]??={})[verb]=operation;
  }
  if (routes.size || keyed.size) throw Error('Unregistered operations '+[...routes.keys(),...keyed].join(', '));
  return {openapi:'3.1.0',info:{title:'Squirrel HTTP API',version:'v1',
    description:'Generated request contracts and route-level access rules. Warehouse, tenant, ownership and workflow checks apply in handlers. Successful JSON response shapes are not fully specified.'},
    paths,components:{securitySchemes:{session:{type:'apiKey',in:'cookie',name:cookie},
      csrf:{type:'apiKey',in:'header',name:'X-CSRF-Token',description:'Use the token returned with the active session.'}},
      responses:{Error:{description:'Request failed',content:{'application/json':{schema:{type:'object',properties:{
        error:{type:'object',properties:{code:{type:'string'},message:{type:'string'},correlationId:{type:'string'}}}
      }}}}}}}};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const spec=await generateOpenApi();
  await writeFile(target,JSON.stringify(spec,null,2)+'\n');
  console.log('Squirrel OpenAPI generated for '+Object.values(spec.paths).flatMap(Object.keys).length+' operations.');
}
