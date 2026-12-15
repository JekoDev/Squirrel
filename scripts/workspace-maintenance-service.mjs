import {createServer} from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {realpathSync,statSync,writeFileSync} from 'node:fs';
import {readPrivateFile} from './read-private-file.mjs';
import {join,isAbsolute,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {maintenanceKey,openMessage,sealMessage} from '../apps/api/src/maintenance-channel.ts';
import {resetProofPattern,resetDigest,preparationScope} from '../apps/api/src/workspace-reset-auth.ts';
import {sqliteResetPreview,postgresResetPreviewInTransaction} from '../packages/db/src/reset-preview.ts';
import {withPostgresTenantTransaction} from '../packages/db/src/postgres-tenant-transaction.ts';
import {withSqliteWorkspaceMaintenance,checkSqliteCommit,withPostgresWorkspaceMaintenance} from '../packages/db/src/workspace-maintenance.ts';
import {sqliteTransaction} from '../packages/db/src/sqlite-transaction.ts';
import {issueSqliteSetup,issuePostgresSetup} from './reset-setup.mjs';
import {archiveWorkspace,outside,probeWorkspace,replaceSqliteWorkspace} from './workspace-archive.mjs';
import {archivePostgresWorkspace,probePostgresWorkspace,replacePostgresWorkspace} from './postgres-workspace-archive.mjs';

const identity=`SELECT t.name,t.reset_generation,s.reset_grant_hash,s.expires_at FROM auth_sessions s
  JOIN tenants t ON t.id=s.tenant_id JOIN user_accounts u ON u.tenant_id=t.id AND u.id=s.user_id
  WHERE s.tenant_id=? AND s.user_id=? AND s.id=? AND s.revoked_at IS NULL AND u.active AND u.role='admin'`;
const pgIdentity=identity.replace('s.tenant_id=?','s.tenant_id=$1').replace('s.user_id=?','s.user_id=$2').replace('s.id=?','s.id=$3');
const inputs=m=>[m.tenantId,m.id,m.sessionId];
const invalid=()=>{throw Error('INVALID');};
function readReceipt(path,optional=false) {
  let text;
  try { text=readPrivateFile(path,4096,'Invalid maintenance receipt'); }
  catch(error) {
    if(optional && error.code==='ENOENT') return undefined;
    throw error;
  }
  return JSON.parse(text);
}

function grant(m,row) {
  const expiry=Number(m.proof.split('.')[2]);
  const now=Date.now();
  if(!row || expiry<=now || expiry>now+300000 || !(new Date(row.expires_at).getTime()>=expiry)) invalid();
  const actor={tenantId:m.tenantId,id:m.id,sessionId:m.sessionId,role:'admin'};
  const digest=resetDigest(actor,row.reset_generation,m.proof);
  if(digest!==row.reset_grant_hash) invalid();
  return {actor,operationId:createHash('sha256').update('prepare/'+digest).digest('hex'),expiry};
}

export async function prepareWorkspace({db,source,probe,dir},m) {
  if(!inputs(m).every(v=>typeof v==='string' && v.length>0 && v.length<=200) ||
    typeof m.proof!=='string' || !new RegExp(resetProofPattern).test(m.proof)) invalid();
  const tenant=m.tenantId;
  const read=async client=>db?db.prepare(identity).get(...inputs(m)):(await client.query(pgIdentity,inputs(m))).rows[0];
  const current=()=>db?read():withPostgresTenantTransaction(source,tenant,read,'read-snapshot');
  const {actor,operationId,expiry}=grant(m,await current());
  const file=join(dir,operationId+'.sqbak');
  const manifest=join(dir,operationId+'.json');
  const check=async client=>{
    const row=await read(client);
    grant(m,row);
    const snapshot=db?await sqliteResetPreview(db,tenant):await postgresResetPreviewInTransaction(client,tenant);
    if(preparationScope(actor,row.reset_generation,row.name,snapshot)!==m.proof.split('.')[1]) throw Error('STALE');
  };
  const saved=readReceipt(manifest,true);
  if(saved!==undefined) {
    if(saved.tenantId!==tenant || saved.operationId!==operationId || saved.expiresAt!==new Date(expiry).toISOString()) invalid();
    if(db) probeWorkspace(file,tenant,saved.digest);
    else await probePostgresWorkspace(probe,tenant,file,saved.digest);
    grant(m,await current());
    return saved;
  }
  const report=db?await withSqliteWorkspaceMaintenance(db,tenant,async()=>{
    await check();
    const result=await archiveWorkspace(db,tenant,file);
    grant(m,await read());
    return result;
  }):await archivePostgresWorkspace(source,probe,tenant,file,true,check);
  grant(m,await current());
  const receipt={operationId,tenantId:tenant,digest:report.digest,records:Object.values(report.counts).reduce((a,b)=>a+b,0),
    preparedAt:new Date().toISOString(),expiresAt:new Date(expiry).toISOString()};
  writeFileSync(manifest,JSON.stringify(receipt),{flag:'wx',mode:0o600,flush:true});
  return receipt;
}

export async function commitWorkspace({db,operator,probe,dir,codeDir},m){
  const c=m.confirmation;
  if((!db && !(operator && probe)) || !codeDir || !c || c.acceptLoss!==true || c.typedTenant!==m.tenantId ||
    !inputs(m).every(v=>typeof v==='string' && v.length>0 && v.length<=200) ||
    ![c.operationId,c.digest].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)) ||
    typeof m.proof!=='string' || !new RegExp(resetProofPattern).test(m.proof)) invalid();
  const {tenantId}=m;
  const {operationId,digest}=c;
  const file=join(dir,operationId+'.sqbak');
  const saved=readReceipt(join(dir,operationId+'.json'));
  if(saved.operationId!==operationId || saved.digest!==digest || saved.tenantId!==tenantId ||
    Date.parse(saved.expiresAt)!==Number(m.proof.split('.')[2])) invalid();
  const result=generation=>({tenantId,operationId,digest,generation,completed:true});
  const work=async client=>{
    const tenant=db?db.prepare('SELECT reset_generation,reset_operation FROM main.tenants WHERE id=?').get(tenantId):
      (await client.query('SELECT reset_generation,reset_operation FROM public.tenants WHERE id=$1',[tenantId])).rows[0];
    if(!tenant) invalid();
    const generation=tenant.reset_generation;
    if(tenant.reset_operation===operationId){
      const grantHash=resetDigest({...m,role:'admin'},generation-1,m.proof);
      if(createHash('sha256').update('prepare/'+grantHash).digest('hex')!==operationId) invalid();
      return result(generation);
    }
    if(db) checkSqliteCommit(db,tenantId);
    const row=db?db.prepare(identity).get(...inputs(m)):(await client.query(pgIdentity,inputs(m))).rows[0];
    const {operationId:expected,expiry}=grant(m,row);
    if(expected!==operationId) invalid();
    outside(file);
    const removed=db?replaceSqliteWorkspace(db,tenantId,file,digest,operationId,generation):
      await replacePostgresWorkspace(client,probe,file,tenantId,m.id,operationId,digest,generation);
    if(removed+1!==saved.records || Date.now()>=expiry) invalid();
    const scope={tenantId,generation:generation+1,dir:codeDir};
    if(db){
      db.prepare(`INSERT INTO main.workspace_reset_log
        (tenant_id,operation_id,actor_id,digest,generation,occurred_at,result) VALUES (?,?,?,?,?,?,'completed')`)
        .run(tenantId,operationId,m.id,digest,generation+1,new Date().toISOString());
      issueSqliteSetup(db,scope);
    }else await issuePostgresSetup(client,scope);
    if(Date.now()>=expiry) invalid();
    return result(generation+1);
  };
  return db?sqliteTransaction(db,()=>work()):withPostgresWorkspaceMaintenance(operator,tenantId,work);
}

export function maintenanceServer(resources,key) {
  let active=false;
  const seen=new Map();
  const server=createServer({maxHeaderSize:4096,requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
    const reject=()=>{res.writeHead(400,{'connection':'close'});res.end();};
    const length=Number(req.headers['content-length']);
    if(req.url!=='/prepare' || req.method!=='POST' || req.headers.origin ||
      req.headers['content-type']!=='application/octet-stream' || !Number.isInteger(length) || length<40 || length>4096)
      return reject();
    try {
      let body='';
      for await(const chunk of req) body+=chunk.toString('ascii');
      const m=openMessage(key,'request',body);
      const now=Date.now();
      for(const [id,end] of seen) if(end<=now) seen.delete(id);
      if(!Number.isSafeInteger(m.at) || Math.abs(now-m.at)>30000 || !/^[a-f0-9]{48}$/.test(m.nonce) ||
        seen.has(m.nonce) || seen.size>=2048) return reject();
      seen.set(m.nonce,now+61000);
      let result={error:'BUSY'};
      if(!active) {
        active=true;
        try {
          if(m.confirmation!==undefined) result=await commitWorkspace(resources,m);
          else result={...await prepareWorkspace(resources,m),canReset:!!(resources.db || resources.operator) && !!resources.codeDir};
        }
        catch(error) {
          const reason=error.code==='STALE'?'STALE':error.message;
          result={error:['INVALID','STALE'].includes(reason)?reason:
            ['WORKSPACE_MAINTENANCE','WORKSPACE_UNRESOLVED_ACTIVITY'].includes(reason)?'BUSY':'UNAVAILABLE'};
        } finally {active=false;}
      }
      const reply=sealMessage(key,'response/'+m.nonce,result);
      res.writeHead(200,{'content-length':Buffer.byteLength(reply),'cache-control':'no-store','connection':'close'});
      res.end(reply);
    } catch { reject(); }
  });
  server.maxConnections=16;
  return server;
}

export function startMaintenance(env=process.env) {
  const port=Number(env.SQUIRREL_MAINTENANCE_PORT);
  if(!Number.isInteger(port)||port<1024||port>65535) throw Error('Invalid maintenance port.');
  for(const path of [env.SQUIRREL_MAINTENANCE_KEY_FILE,env.SQUIRREL_BACKUP_KEY_FILE,env.SQUIRREL_RESET_ARCHIVE_DIR]){
    if(!path || !isAbsolute(path)) throw Error('Private absolute paths required.');
    outside(path);
  }
  const dir=realpathSync(env.SQUIRREL_RESET_ARCHIVE_DIR);
  const info=statSync(dir);
  if(!info.isDirectory() || (process.platform!=='win32' && (info.mode&0o077)!==0)) throw Error('A private archive directory is required.');
  const key=maintenanceKey(env.SQUIRREL_MAINTENANCE_KEY_FILE);
  const backupKey=maintenanceKey(env.SQUIRREL_BACKUP_KEY_FILE);
  if(backupKey.equals(key)) throw Error('Use separate keys.');
  backupKey.fill(0);
  let db,source,probe,operator;
  if(env.SQUIRREL_DB_DRIVER==='sqlite') {
    const path=env.SQUIRREL_DB_PATH;
    if(!path || !isAbsolute(path) || !statSync(path).isFile()) throw Error('Expected an existing database.');
    db=new DatabaseSync(path);
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=1500');
  } else if(env.SQUIRREL_DB_DRIVER==='postgres' && env.SQUIRREL_ARCHIVE_DATABASE_URL && env.SQUIRREL_PROBE_DATABASE_URL) {
    const {Pool}=createRequire(new URL('../apps/api/package.json',import.meta.url))('pg');
    source=new Pool({connectionString:env.SQUIRREL_ARCHIVE_DATABASE_URL,max:2,connectionTimeoutMillis:10000});
    probe=new Pool({connectionString:env.SQUIRREL_PROBE_DATABASE_URL,max:1,connectionTimeoutMillis:10000});
    if(env.SQUIRREL_ALLOW_WORKSPACE_RESET==='true' && env.SQUIRREL_RESET_DATABASE_URL &&
      env.SQUIRREL_RESET_DATABASE_URL!==env.SQUIRREL_ARCHIVE_DATABASE_URL)
      operator=new Pool({connectionString:env.SQUIRREL_RESET_DATABASE_URL,max:1,connectionTimeoutMillis:10000});
  } else throw Error('Missing database configuration.');
  let codeDir;
  if(env.SQUIRREL_ALLOW_WORKSPACE_RESET==='true'){
    if((!db && !operator) || !env.SQUIRREL_RESET_CODE_DIR || !isAbsolute(env.SQUIRREL_RESET_CODE_DIR))
      throw Error('Dedicated operator and a private setup directory required.');
    codeDir=realpathSync(env.SQUIRREL_RESET_CODE_DIR);
    outside(codeDir);
    const info=statSync(codeDir);
    if(codeDir===dir || !info.isDirectory() || (process.platform!=='win32' && (info.mode&0o077)!==0))
      throw Error('Separate private setup directory required.');
    db?.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL');
  }
  const server=maintenanceServer({db,source,probe,operator,dir,codeDir},key);
  server.once('close',()=>{key.fill(0);db?.close();void source?.end();void probe?.end();void operator?.end();});
  return server.listen(port,'127.0.0.1');
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try {
    if(process.argv.length===3 && process.argv[2]==='keygen'){
      const file=process.env.SQUIRREL_MAINTENANCE_KEY_FILE;
      if(!file || !isAbsolute(file) || !file.endsWith('.key')) throw Error('Expected an absolute key path.');
      outside(dirname(file));
      writeFileSync(file,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600,flush:true});
      console.log('Maintenance key created.');
    } else if(process.argv.length===2) {
      const server=startMaintenance();
      server.once('listening',()=>console.log('Squirrel maintenance service ready.'));
      server.on('error',()=>{console.error('Maintenance listener unavailable.');process.exitCode=1;});
    } else throw Error('Unexpected arguments.');
  } catch {
    console.error('Maintenance configuration unavailable. Check private directories, database settings and separate keys.');
    process.exitCode=1;
  }
}
