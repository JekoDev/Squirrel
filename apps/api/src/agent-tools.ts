import {createHash,randomUUID} from 'node:crypto';
import {encodeJson} from './json-response.ts';
import {Ajv, type ValidateFunction} from 'ajv';
import type {FastifyInstance} from 'fastify';
import {DomainError} from '@squirrel/domain';
import {handlingCodes,type HandlingCode} from '../../../packages/domain/src/handling.ts';
import type {InventoryReadRow} from './inventory-read-repository.ts';
import type {AuthRepository} from '@squirrel/db';
import {hasPermission,principalFor,type AuthPrincipal} from './auth.ts';
import type {BrainProposal,BrainProposalTool,BrainReadTool,BrainLocale} from './brain-service.ts';
import type {CatalogRepository} from './catalog-repository.ts';
import type {WarehouseAccessRepository} from './warehouse-access.ts';

type HandlingDraft={kind:'catalog.handling';sku:string;productId:string;productName:string;
  lotId?:string;lotCode?:string;expectedVersion:number;current:HandlingCode[];markers:HandlingCode[]};
type ProductDraft=Extract<BrainProposal,{kind:'catalog.product_create'|'catalog.product_update'|'catalog.internal_barcode'}>|HandlingDraft;
type Dependencies={
  inventory:(actor:AuthPrincipal)=>Promise<InventoryReadRow[]>;
  catalog:CatalogRepository; access:WarehouseAccessRepository; auth:AuthRepository;
  reads:BrainReadTool[]; proposals:((sku:string)=>BrainProposalTool)[];
  lookup:(actor:AuthPrincipal,query:string,mode:'sku'|'barcode'|'product',locale:BrainLocale,
    tool:'inventory.search'|'inventory.handling')=>Promise<unknown>;
};
type Invoke={version:1;tool:string;arguments:Record<string,unknown>;locale?:BrainLocale};
type Decision={requestId:string;digest:string;decision:'approve'|'reject'};
type Pending={
  actor:AuthPrincipal; requestId:string; tool:string; digest:string; draft:ProductDraft; expires:number;
  status:'awaiting_confirmation'|'processing'|'completed'|'rejected'|'failed';
  receipt?:{sku:string;version:number};
};
type Schema=Record<string,unknown>;
const string={type:'string'};
const integer={type:'integer',minimum:0};
const literal=(value:string)=>({const:value});
const obj=(properties:Schema,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const list=(items:Schema,maxItems:number)=>({type:'array',items,maxItems});
const totals={onHand:string,reserved:string,available:string};
const stock={oneOf:[
  list(obj({...totals,sku:string,product:string,warehouse:string,location:string,unit:string}),8),
  obj({sku:string,unit:string,visibleLocations:integer,occupiedLocations:integer,totals:obj(totals),
    omittedOccupiedLocations:integer,locations:list(obj({...totals,sku:string,product:string,warehouse:string,location:string,unit:string}),8)})
]};
const success=(result:Schema)=>obj({status:literal('ok'),result});
const lookupInput=obj({query:{type:'string',minLength:1,maxLength:100},
  mode:{type:'string',enum:['sku','product','barcode']}},['query']);
const choice=obj({status:literal('clarification_needed'),prompt:string,
  choices:list(obj({sku:string,name:string}),5),more:{type:'boolean'}});
const markers=list({type:'string',enum:[...handlingCodes]},handlingCodes.length);
const handlingOutput={oneOf:[choice,success({oneOf:[{type:'array',maxItems:0},
  obj({sku:string,productMarkers:markers,visibleLots:integer,
    markedLots:list(obj({lotCode:string,markers}),8),omittedMarkedLots:integer,omittedMarkers:markers})]})]};
const readSchemas:Record<string,Schema>={
  'help.search':success(list(obj({topic:string,audience:string,instruction:string}),20)),
  'inventory.summary':success(obj({activeProducts:integer,unitsOnHand:string,reservedUnits:string,
    lowStockItems:integer,openOrders:integer,customersWithOrders:integer,pendingQualityChecks:integer,
    openPurchaseOrders:integer,warehouses:integer})),
  'inventory.search':{oneOf:[success(stock),choice]},
};
const input=obj({version:{type:'integer',const:1},tool:{type:'string',minLength:1,maxLength:80},
  arguments:{type:'object',maxProperties:12},locale:{type:'string',enum:['en','de']}},['version','tool','arguments']);
const decision=obj({requestId:{type:'string',pattern:'^[a-f0-9-]{36}$'},digest:{type:'string',pattern:'^[a-f0-9]{64}$'},
  decision:{type:'string',enum:['approve','reject']}});
const invalid=()=>new DomainError('AGENT_ARGUMENTS_INVALID','Check the tool name, version and arguments.',422);
const forbidden=()=>new DomainError('AGENT_ACCESS_DENIED','Tool or request unavailable for this account.',403);
const unavailable=()=>new DomainError('AGENT_REVIEW_UNAVAILABLE','Review expired or no longer available.',409);
const busy=()=>new DomainError('AGENT_LIMIT','Too many requests. Try again later.',429);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

const markerTool='product.propose_handling';
const markerInput=obj({
  sku:{type:'string',minLength:1,maxLength:48,pattern:'^[A-Za-z0-9][A-Za-z0-9._/-]*$'},
  target:{type:'string',enum:['product','lot']},lotCode:{type:'string',minLength:1,maxLength:100},
  action:{type:'string',enum:['add','remove']},marker:{type:'string',enum:[...handlingCodes]},
},['sku','target','action','marker']);
const markerFields={kind:literal('catalog.handling'),sku:string,productId:string,productName:string,
  expectedVersion:integer,current:markers,markers};
const markerOutput={oneOf:[
  obj({status:literal('awaiting_confirmation'),requestId:string,tool:literal(markerTool),digest:string,
    expiresAt:string,canDecide:{const:false},draft:{oneOf:[obj(markerFields),obj({...markerFields,lotCode:string,lotId:string})]}}),
  obj({status:literal('clarification_needed'),prompt:string,missingFields:list(string,5)}),
]};

function markerDraft(rows:InventoryReadRow[],args:Record<string,unknown>):HandlingDraft{
  const matches=rows.filter(row=>row.sku===args.sku);
  const product=matches[0];
  if(!product || matches.some(r=>r.productId!==product.productId))
    throw new DomainError('HANDLING_TARGET_NOT_FOUND','Check the exact product SKU.',404);
  const lots=new Map<string,InventoryReadRow>();
  if(args.target==='lot'){
    for(const row of matches){
      for(const lot of row.lots as InventoryReadRow[]){
        if(lot.lotCode===args.lotCode)lots.set(String(lot.id),lot);
      }
    }
    if(lots.size!==1)throw new DomainError('HANDLING_TARGET_NOT_FOUND','Check the exact lot code for this SKU.',404);
  }
  const lot=lots.values().next().value;
  const target=lot??product;
  const current=target.markers as HandlingCode[];
  const next=handlingCodes.filter(code=>code===args.marker?args.action==='add':current.includes(code));
  if(next.length===current.length)throw new DomainError('HANDLING_UNCHANGED','This marker already has the requested state.',409);
  return {kind:'catalog.handling',sku:String(product.sku),productName:String(product.productName),
    productId:String(product.productId),...(lot?{lotCode:String(lot.lotCode),lotId:String(lot.id)}:{}),
    expectedVersion:Number(target.markerVersion),current,markers:next};
}

function draftSchema(tool:BrainProposalTool):Schema {
  const fields=(tool.definition.parameters as {properties:Schema}).properties;
  const kind=literal(tool.kind);
  if(tool.kind==='catalog.product_create')return obj({kind,...fields},
    ['kind','sku','name','category','uom','reorderPoint','safetyStock','trackingMode','rotationPolicy']);
  const target={kind,productId:string,sku:string,expectedVersion:integer};
  if(tool.kind==='catalog.internal_barcode')return obj({...target,productName:string,currentInternalBarcode:{type:'null'},
    internalBarcode:{type:'string',pattern:'^SQ-[0-9A-F]{16}$'}});
  if(tool.kind!=='catalog.product_update')throw new Error('Unsupported agent proposal.');
  const {sku:_,...edits}=fields;
  return obj({...target,current:obj(edits,['name','category','reorderPoint','safetyStock','rotationPolicy']),
    changes:{...obj(edits,[]),minProperties:1}});
}

function describe(entry:Pending,actor:AuthPrincipal){
  return {requestId:entry.requestId,digest:entry.digest,tool:entry.tool,status:entry.status,
    expiresAt:new Date(entry.expires).toISOString(),draft:entry.draft,receipt:entry.receipt,
    canDecide:entry.status==='awaiting_confirmation' && actor.sessionId!==entry.actor.sessionId};
}

export function registerAgentTools(app:FastifyInstance,deps:Dependencies){
  const validator=new Ajv({coerceTypes:false,removeAdditional:false,ownProperties:true});
  // Fastify's default validator normalizes extra fields. Agent inputs must be exact.
  const validatorCompiler=({schema}:{schema:unknown})=>validator.compile(schema as Schema);
  const registry=new Map<string,{
    info:{name:string;version:1;permission:string;description:string;inputSchema:Schema;outputSchema:Schema;risk:'read'|'business_mutation'};
    check:ValidateFunction;partial?:ValidateFunction;validate:ValidateFunction;read?:BrainReadTool;build?:Dependencies['proposals'][number];
  }>();
  for(const tool of deps.reads){
    const {name,description,parameters}=tool.definition;
    if(!Object.hasOwn(readSchemas,name))continue;
    const inputSchema=name==='inventory.search'?lookupInput:parameters;
    const outputSchema=readSchemas[name]!;
    registry.set(name,{read:tool,check:validator.compile(inputSchema),validate:validator.compile(outputSchema),
      info:{name,version:1,permission:tool.permission,inputSchema,outputSchema,risk:'read',
        description:name==='inventory.search'?'Search visible product stock. For multiple matches ask the user, then repeat with mode sku and the chosen SKU.':description}});
  }
  registry.set('inventory.handling',{check:validator.compile(lookupInput),validate:validator.compile(handlingOutput),
    info:{name:'inventory.handling',version:1,permission:'stock.read',risk:'read',inputSchema:lookupInput,
      outputSchema:handlingOutput,description:'Read recorded handling markers for one product and its visible lots. Ask for the SKU on ambiguous matches. Missing markers do not imply safety.'}});
  for(const build of deps.proposals){
    const tool=build('');
    const {name,description,parameters}=tool.definition;
    const outputSchema={oneOf:[
      obj({status:literal('awaiting_confirmation'),requestId:string,tool:literal(name),digest:string,
        expiresAt:string,draft:draftSchema(tool),canDecide:{const:false}}),
      obj({status:literal('clarification_needed'),prompt:string,missingFields:list(string,12)}),
    ]};
    registry.set(name,{build,check:validator.compile(parameters),partial:validator.compile({...parameters,required:[]}),validate:validator.compile(outputSchema),
      info:{name,version:1,permission:tool.permission,description,inputSchema:parameters,outputSchema,risk:'business_mutation'}});
  }
  registry.set(markerTool,{check:validator.compile(markerInput),partial:validator.compile({...markerInput,required:[]}),
    validate:validator.compile(markerOutput),info:{name:markerTool,version:1,permission:'catalog.manage',
      description:'Propose adding or removing one recorded marker with an exact SKU. Ask whether it applies to the whole product or one exact lot. Require separate human approval.',
      risk:'business_mutation',inputSchema:markerInput,outputSchema:markerOutput}});
  const pending=new Map<string,Pending>();
  const calls=new Map<string,number[]>();
  function cleanup(){
    const now=Date.now();
    for(const [key,p] of pending)if(p.expires<=now && p.status!=='processing')pending.delete(key);
    for(const [key,ts] of calls)if(ts.at(-1)! <= now-60000)calls.delete(key);
  }
  function limit(actor:AuthPrincipal){
    cleanup();
    const key=JSON.stringify([actor.tenantId,actor.id]);
    const times=(calls.get(key)??[]).filter(ts=>ts>Date.now()-60000);
    if(times.length>=60 || (!times.length && calls.size>=4096))throw busy();
    calls.set(key,[...times,Date.now()]);
  }
  const owned=(entry:Pending,a:AuthPrincipal)=>entry.actor.tenantId===a.tenantId && entry.actor.id===a.id;
  async function liveSessions(actor:AuthPrincipal){
    const sessions=await deps.auth.transaction(actor.tenantId,tx=>tx.activeSessions(actor.id,new Date().toISOString()));
    return new Set(sessions.filter(s=>Date.parse(s.expiresAt)>Date.now()).map(s=>s.id));
  }
  const timer=setInterval(cleanup,30000);
  timer.unref();
  app.addHook('onClose',async()=>{clearInterval(timer);pending.clear();calls.clear();});
  app.get('/api/v1/agent/tools',async request=>{
    const actor=principalFor(request);
    limit(actor);
    let writes=false;
    if(hasPermission(actor.role,'catalog.manage')){
      try {await deps.access.requireAllWarehouseAccess(actor,'edit');writes=true;}
      catch(err){if(!(err instanceof DomainError && err.statusCode===403))throw err;}
    }
    return {version:1,tools:[...registry.values()].filter(t=>hasPermission(actor.role,t.info.permission)&&(t.info.risk==='read'||writes)).map(t=>t.info)};
  });
  app.post<{Body:Invoke}>('/api/v1/agent/invoke',{schema:{body:input},validatorCompiler,bodyLimit:8192},async (request,reply)=>{
    reply.type('application/json; charset=utf-8');
    const actor=principalFor(request);
    limit(actor);
    const {tool,arguments:args,locale='en'}=request.body;
    const entry=registry.get(tool);
    if(!entry || !hasPermission(actor.role,entry.info.permission))throw forbidden();
    const checked=(value:unknown)=>{
      const result=encodeJson(value);
      if(!entry.validate(JSON.parse(result)))throw new DomainError('AGENT_RESULT_INVALID','Unexpected tool result.',500);
      return result;
    };
    if(entry.info.risk==='business_mutation')await deps.access.requireAllWarehouseAccess(actor,'edit');
    if(!entry.check(args)){
      if(!entry.partial?.(args))throw invalid();
      const missingFields=(entry.info.inputSchema.required as string[]).filter(key=>!Object.hasOwn(args,key));
      if(!missingFields.length)throw invalid();
      const prompt=locale==='de'?'Welche Werte soll ich für diese Felder verwenden?':'Which values should I use for these fields?';
      return checked({status:'clarification_needed',prompt:prompt+' '+missingFields.join(', '),missingFields});
    }
    if(entry.read||tool==='inventory.handling'){
      if(typeof args.query==='string' && (!args.query.trim() || /[\x00-\x1f\x7f]/.test(args.query))) throw invalid();
      if(tool==='inventory.search'||tool==='inventory.handling')return checked(await deps.lookup(actor,String(args.query).trim(),
        (args.mode??'product') as 'product'|'sku'|'barcode',locale,tool));
      return checked({status:'ok',result:await entry.read!.execute(args,actor,locale)});
    }
    if(tool===markerTool){
      if(args.target==='product'&&args.lotCode!==undefined)throw invalid();
      if(args.target==='lot'&&args.lotCode===undefined)return checked({status:'clarification_needed',
        prompt:locale==='de'?'Welche genaue Chargennummer meinst du?':'Which exact lot code do you mean?',missingFields:['lotCode']});
    }
    const draft=tool===markerTool?markerDraft(await deps.inventory(actor),args):
      await entry.build!(String(args.sku).trim().toUpperCase()).create(args,actor,locale);
    if(draft.kind!=='catalog.handling'&&draft.kind!=='catalog.product_create' && draft.kind!=='catalog.product_update' && draft.kind!=='catalog.internal_barcode')throw invalid();
    cleanup();
    if(pending.size>=1024 || [...pending.values()].filter(p=>owned(p,actor)).length>=20)throw busy();
    const requestId=randomUUID(),expires=Date.now()+300000;
    const digest=hash([1,actor.tenantId,actor.id,actor.sessionId,tool,requestId,expires,draft]);
    const review:Pending={actor,requestId,digest,tool,draft,expires,status:'awaiting_confirmation'};
    const result=checked(describe(review,actor));
    pending.set(requestId,review);
    return result;
  });
  app.get('/api/v1/agent/reviews',async request=>{
    const actor=principalFor(request);
    limit(actor);
    await deps.access.requireAllWarehouseAccess(actor,'edit');
    const entries=[...pending.values()].filter(p=>owned(p,actor));
    if(!entries.length)return [];
    const active=await liveSessions(actor);
    if(!active.has(actor.sessionId))throw unavailable();
    return entries.filter(p=>{
      if(p.status==='awaiting_confirmation' && (!active.has(p.actor.sessionId)||p.actor.role!==actor.role)){
        pending.delete(p.requestId);
        return false;
      }
      return pending.has(p.requestId)&&p.expires>Date.now();
    }).map(p=>describe(p,actor));
  });
  app.post<{Body:Decision}>('/api/v1/agent/decide',{schema:{body:decision},validatorCompiler,bodyLimit:1024},async request=>{
    const actor=principalFor(request);
    limit(actor);
    const {requestId,digest,decision}=request.body;
    const entry=pending.get(requestId);
    if(!entry || !owned(entry,actor) || entry.digest!==digest)throw unavailable();
    if(entry.actor.sessionId===actor.sessionId || entry.actor.role!==actor.role)throw forbidden();
    await deps.access.requireAllWarehouseAccess(actor,'edit');
    const active=await liveSessions(actor);
    if(!active.has(actor.sessionId)||!active.has(entry.actor.sessionId)||!pending.has(requestId)||entry.expires<=Date.now()||entry.status!=='awaiting_confirmation')throw unavailable();
    if(decision==='reject'){entry.status='rejected';return describe(entry,actor);}
    entry.status='processing';
    try {
      const context={tenantId:actor.tenantId,actorId:actor.id,agentApproval:{tool:entry.tool,requestId,digest,approvedAt:new Date().toISOString()}};
      const {draft}=entry;
      let saved;
      if(draft.kind==='catalog.handling'){
        const result=await deps.catalog.setHandling(context,draft.productId,{markerVersion:draft.expectedVersion,
          markers:draft.markers,...(draft.lotId!==undefined?{lotId:draft.lotId}:{})});
        saved={sku:draft.sku,version:result.markerVersion};
      }else if(draft.kind==='catalog.product_create'){
        const {kind:_,...fields}=draft;
        saved=await deps.catalog.createProduct(context,fields);
      }else{
        const changes=draft.kind==='catalog.internal_barcode'?{internalBarcode:draft.internalBarcode}:draft.changes;
        saved=await deps.catalog.updateProduct(context,draft.productId,{...changes,version:draft.expectedVersion});
      }
      entry.receipt={sku:saved.sku,version:saved.version};
      entry.status='completed';
      return describe(entry,actor);
    }catch(error){entry.status='failed';throw error;}
  });
}
