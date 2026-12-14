import {randomBytes,randomUUID} from 'node:crypto';
import {realpathSync,statSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {resetSetupDigest} from '../packages/db/src/reset-setup.ts';
import {sqliteTransaction} from '../packages/db/src/sqlite-transaction.ts';
import {withPostgresTenantTransaction} from '../packages/db/src/postgres-tenant-transaction.ts';
import {outside} from './workspace-archive.mjs';

// The caller commits both the setup lock and the tenant change. Only the operator
// can read the handoff directory. Never return the code to a browser or logger.
function newCode(scope) {
  const {tenantId,generation,dir}=scope;
  if(!dir || !isAbsolute(dir)) throw Error('Private setup directory required.');
  const folder=realpathSync(dir);
  outside(folder);
  const info=statSync(folder);
  if(!info.isDirectory() || (process.platform!=='win32' && (info.mode&0o077)!==0))
    throw Error('Private setup directory required.');
  const code=randomBytes(32).toString('hex');
  const digest=resetSetupDigest(tenantId,generation,code);
  const expires=Date.now()+15*60_000;
  return {digest,expires,publish(){
    const file=join(folder,'setup-'+randomUUID()+'.key');
    writeFileSync(file,JSON.stringify({tenantId,generation,expiresAt:new Date(expires).toISOString(),code}),
      {flag:'wx',mode:0o600,flush:true});
    return {file,expiresAt:new Date(expires).toISOString()};
  }};
}

export function issueSqliteSetup(db,scope,rotate=false) {
  if(!db.isTransaction) throw Error('Setup requires a transaction.');
  const {tenantId,generation}=scope;
  const code=newCode(scope);
  const valid=db.prepare(`SELECT 1 FROM tenants WHERE id=? AND reset_generation=? AND
    NOT EXISTS (SELECT 1 FROM user_accounts WHERE tenant_id=?)`).get(tenantId,generation,tenantId);
  if(!valid) throw Error('Workspace unavailable for setup.');
  const result=rotate?
    db.prepare('UPDATE pending_reset_setup SET code_hash=?,expires_ms=? WHERE tenant_id=? AND generation=?')
      .run(code.digest,code.expires,tenantId,generation):
    db.prepare('INSERT INTO pending_reset_setup(tenant_id,generation,code_hash,expires_ms) VALUES (?,?,?,?)')
      .run(tenantId,generation,code.digest,code.expires);
  if(result.changes!==1) throw Error('No matching pending setup.');
  return code.publish();
}

export async function issuePostgresSetup(client,scope,rotate=false) {
  const {tenantId,generation}=scope;
  const code=newCode(scope);
  const valid=await client.query(`SELECT 1 FROM public.tenants WHERE id=$1 AND reset_generation=$2 AND
    NOT EXISTS (SELECT 1 FROM public.user_accounts WHERE tenant_id=$1)`,[tenantId,generation]);
  if(valid.rowCount!==1) throw Error('Workspace unavailable for setup.');
  const result=await client.query(rotate?
    'UPDATE public.pending_reset_setup SET code_hash=$3,expires_ms=$4 WHERE tenant_id=$1 AND generation=$2':
    'INSERT INTO public.pending_reset_setup(tenant_id,generation,code_hash,expires_ms) VALUES ($1,$2,$3,$4)',
    [tenantId,generation,code.digest,code.expires]);
  if(result.rowCount!==1) throw Error('No matching pending setup.');
  return code.publish();
}

// Read the durable outcome even when the response or the initiating session
// has been lost. An absent row cannot distinguish rollback from a live writer.
const statusSql=`SELECT l.generation, l.occurred_at, l.digest, t.reset_generation,
  CASE WHEN t.reset_operation=l.operation_id AND t.reset_generation=l.generation
    AND EXISTS (SELECT 1 FROM pending_reset_setup p WHERE p.tenant_id=t.id AND p.generation=l.generation)
    THEN 1 ELSE 0 END AS pending
  FROM workspace_reset_log l JOIN tenants t ON t.id=l.tenant_id
  WHERE l.tenant_id=? AND l.operation_id=? AND l.result='completed'`;

function outcome(row,tenantId,operationId){
  if(!row) return {tenantId,operationId,status:'unconfirmed'};
  return {tenantId,operationId,status:'completed',generation:row.generation,currentGeneration:row.reset_generation,
    setupPending:row.pending===1,occurredAt:new Date(row.occurred_at).toISOString(),digest:row.digest};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [mode,tenantId,number,...extra]=process.argv.slice(2);
  const scope={tenantId,generation:Number(number),dir:process.env.SQUIRREL_RESET_CODE_DIR};
  const status=mode==='status';
  let db,pool;
  try {
    if(!tenantId || extra.length || (status ? !/^[a-f0-9]{64}$/.test(number) :
      mode!=='reissue' || !/^[1-9][0-9]{0,9}$/.test(number)))
      throw Error('Invalid arguments.');
    let receipt;
    if(process.env.SQUIRREL_DB_DRIVER==='sqlite') {
      const file=process.env.SQUIRREL_DB_PATH;
      if(!file || !isAbsolute(file) || !statSync(file).isFile()) throw Error('Existing database required.');
      db=new DatabaseSync(file,{readOnly:status});
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500; PRAGMA synchronous=FULL');
      receipt=status?outcome(db.prepare(statusSql).get(tenantId,number),tenantId,number):
        await sqliteTransaction(db,()=>issueSqliteSetup(db,scope,true));
    } else if(process.env.SQUIRREL_DB_DRIVER==='postgres' && process.env.SQUIRREL_RESET_DATABASE_URL) {
      const {Pool}=createRequire(new URL('../apps/api/package.json',import.meta.url))('pg');
      pool=new Pool({connectionString:process.env.SQUIRREL_RESET_DATABASE_URL,max:1,connectionTimeoutMillis:10000});
      receipt=await withPostgresTenantTransaction(pool,tenantId,async client=>{
        const {rows:[role]}=await client.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
        if(!role || role.rolsuper || role.rolbypassrls) throw Error('Restricted operator role required.');
        if(status){
          await client.query('SET LOCAL search_path=pg_catalog,public');
          const result=await client.query(statusSql.replace('?','$1').replace('?','$2'),[tenantId,number]);
          return outcome(result.rows[0],tenantId,number);
        }
        return issuePostgresSetup(client,scope,true);
      },status?'read-snapshot':undefined);
    } else throw Error('Missing database configuration.');
    console.info(JSON.stringify(receipt));
  } catch {
    console.error(status?'Reset status unavailable. Verify the workspace, operation ID and operator connection.':
      'Setup code renewal failed. Verify the pending workspace, generation and private output directory.');
    process.exitCode=1;
  } finally {db?.close();await pool?.end();}
}
