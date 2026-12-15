import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readProjectFile} from './read-private-file.mjs';
import {cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildServer, createModuleRegistry} from '../apps/api/src/server.ts';

const args=process.argv.slice(2);
if (args[0]==='--') args.shift();
if (args.length!==1) throw Error('Usage: pnpm module:test modules/<module-id>');
const source=resolve(args[0]);
const root=await mkdtemp(join(tmpdir(),'squirrel-card-'));
const target=join(root,'candidate');
let app;
try {
  // Stage only the declarative files expected by the starter. Never run package scripts.
  for (const dir of ['','schemas','tests']) {
    const stat=await lstat(join(source,dir));
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Expected regular package directories.');
    await mkdir(join(target,dir));
  }
  for (const path of ['manifest.json','schemas/config.schema.json','schemas/data.schema.json','tests/card.json']) {
    const input=join(source,path);
    const data=readProjectFile(input,65536,'Invalid starter file: '+path);
    if (!data) throw Error('Invalid starter file: '+path);
    await writeFile(join(target,path),data,{flag:'wx'});
  }
  const dependency='leafypaw.inventory.stock-data';
  await cp(fileURLToPath(new URL('../modules/'+dependency,import.meta.url)),join(root,dependency),{recursive:true});
  const fixture=JSON.parse(await readFile(join(target,'tests/card.json'),'utf8'));
  const registry=createModuleRegistry(root);
  const card=registry.list().find(item=>item.moduleId===fixture.moduleId);
  assert.equal(card?.kind,'visual');
  assert.equal(card.trustTier,'untrusted');
  assert.equal(card.renderer.component,'metric-card');
  assert.equal(card.renderer.dataAction,dependency+'#summary');
  assert.equal(fixture.permission,'stock.read');
  assert.deepEqual(card.permissions,[fixture.permission]);
  const {config}=card.renderer;
  for (const label of [config.label,config.detailLabel]) {
    assert.ok(label.en.trim() && label.de.trim(),'Card labels require German and English.');
  }
  const actor={tenantId:'demo-leafypaw',actorId:'test',permissions:new Set()};
  registry.registerCommand('inventory.read.summary',()=>fixture.response);
  await assert.rejects(registry.renderData(card.moduleId,actor),{code:'MODULE_PERMISSION_DENIED'});
  actor.permissions.add(fixture.permission);
  const data=await registry.renderData(card.moduleId,actor);
  assert.ok(Object.hasOwn(data,config.valueKey) && Object.hasOwn(data,config.detailKey));
  assert.deepEqual({value:data[config.valueKey],detail:data[config.detailKey]},fixture.expected);
  assert.throws(()=>registry.validateConfig(card.moduleId,{...config,valueKey:'unsupported'}),{code:'MODULE_CONFIG_INVALID'});

  app=buildServer({dbPath:':memory:',moduleDirectory:root,tenantId:actor.tenantId,logger:false,
    containerMode:false,bootstrapToken:'',mfaPolicy:'optional',allowedHostnames:['localhost']});
  const setup=await app.inject({method:'POST',url:'/api/v1/auth/bootstrap',payload:{
    username:'tester',displayName:'Module test',password:randomUUID(),
  }});
  assert.equal(setup.statusCode,201,'Unable to initialize the disposable tenant');
  const headers={cookie:setup.headers['set-cookie'].split(';')[0],'x-csrf-token':setup.json().csrfToken};
  async function api(method,path,payload,status=200) {
    const response=await app.inject({method,url:'/api/v1/'+path,payload,headers});
    assert.equal(response.statusCode,status,method+' '+path+' returned '+response.statusCode);
    return response.json();
  }
  const route='modules/'+card.moduleId;
  const installed=(await api('GET','modules')).find(item=>item.moduleId===card.moduleId);
  assert.equal(installed.lifecycleState,'not_enabled');
  assert.equal((await api('GET',route+'/data',undefined,403)).error.code,'MODULE_NOT_ENABLED');
  const toggle={enabled:true,expectedVersion:installed.stateVersion};
  assert.equal((await api('PATCH',route+'/lifecycle',toggle)).enabled,true);
  await api('PATCH',route+'/lifecycle',toggle,409);
  const actual=await api('GET',route+'/data');
  const dashboard=await api('GET','dashboard');
  assert.deepEqual(actual,{activeSkus:dashboard.productCount,unitsOnHand:dashboard.onHand,
    lowStockCount:dashboard.lowStockCount,openOrderCount:dashboard.openOrderCount});
  const layout={schemaVersion:2,pageId:'overview',widgets:[{
    instanceId:'example',moduleId:card.moduleId,config,x:0,y:0,width:6,height:4,
  }]};
  const draft=await api('PUT','dashboard/layout',{expectedVersion:0,layout},201);
  await api('POST','dashboard/layout/publish',{expectedVersion:draft.version,draftRevisionId:draft.revisionId},201);
  const widget=(await api('GET','dashboard/layout')).layout.widgets[0];
  assert.equal(widget.moduleId,card.moduleId);
  assert.deepEqual(widget.config,config);
  console.log(card.moduleId+' passed configuration, permissions, activation, API and dashboard publication.');
} finally {
  await app?.close();
  await rm(root,{recursive:true,force:true});
}
