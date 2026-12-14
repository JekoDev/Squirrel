import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {createDatabase,DEMO_TENANT_ID,postgresResetPreview,sqliteResetPreview} from '../packages/db/src/index.ts';
import {reviewedResetTables} from '../packages/db/src/reset-preview.ts';

test('workspace preview counts only the requested SQLite workspace and never changes rows',async t=>{
  const db=createDatabase(':memory:');
  t.after(()=>db.close());
  db.prepare('INSERT INTO tenants (id,name,created_at) VALUES (?,?,?)').run('separate','Separate',new Date().toISOString());
  db.prepare('INSERT INTO warehouses (id,tenant_id,code,name,timezone) VALUES (?,?,?,?,?)')
    .run('other-site','separate','OTHER','Other site','UTC');
  const changes=()=>db.prepare('SELECT total_changes() AS n').get().n;
  const before=changes();
  const demo=await sqliteResetPreview(db,DEMO_TENANT_ID);
  const other=await sqliteResetPreview(db,'separate');
  for(const plan of [demo,other]){
    assert.equal(plan.status,'preview_only');
    assert.equal(plan.canReset,false);
    assert.equal(plan.counts.find(row=>row.name==='warehouses').records,1);
    assert.equal(plan.counts.some(row=>['app_migrations','tenants'].includes(row.name)),false);
  }
  assert.equal(demo.counts.find(row=>row.name==='products').records,4);
  assert.equal(demo.counts.find(row=>row.name==='products').outstanding,null);
  assert.equal(demo.counts.find(row=>row.name==='orders').outstanding,1);
  assert.equal(other.counts.find(row=>row.name==='orders').outstanding,0);
  assert.equal(demo.counts.find(row=>row.name==='event_outbox').outstanding,0);
  assert.equal(other.counts.find(row=>row.name==='products').records,0);
  assert.equal(changes(),before);
  db.exec('CREATE TABLE new_data(tenant_id TEXT)');
  const unknown=await sqliteResetPreview(db,'separate');
  assert.equal(unknown.status,'schema_review_required');
  assert.deepEqual(unknown.counts,[]);
});

test('PostgreSQL manifest matches migration definitions and refuses schema drift',async()=>{
  const dir=new URL('../packages/db/migrations/postgres/',import.meta.url);
  const tables=[{name:'squirrel_schema_migrations',scoped:false}];
  for(const file of await readdir(dir)){
    if(!file.endsWith('.sql')) continue;
    const sql=await readFile(new URL(file,dir),'utf8');
    for(const [,name,fields] of sql.matchAll(/CREATE TABLE public\.(\w+)\s*\(([^;]+)\);/g)){
      tables.push({name,scoped:/\btenant_id\s+text\b/.test(fields)});
    }
  }
  const names=reviewedResetTables('postgres',tables);
  assert.ok(names);
  assert.equal(names.length,tables.length-3);
  assert.ok(!names.includes('workspace_reset_log'));
  assert.equal(reviewedResetTables('postgres',tables.slice(1)),null);
  assert.equal(reviewedResetTables('postgres',[...tables,{name:'unexpected',scoped:true}]),null);
  assert.equal(reviewedResetTables('postgres',tables.map(t=>t.name==='products'?{...t,scoped:false}:t)),null);
  const statements=[];
  const pool={connect:async()=>({
    async query(sql,values){
      statements.push({sql,values});
      if(sql.includes('pg_catalog.pg_class')) return {rows:tables};
      if(sql.includes(' UNION ALL ')) return {rows:names.map(name=>({name,records:'0',outstanding:null}))};
      return {rows:[]};
    },
    release(){},
  })};
  const plan=await postgresResetPreview(pool,'other-site');
  assert.equal(plan.status,'preview_only');
  assert.equal(plan.canReset,false);
  assert.equal(statements[0].sql,'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.deepEqual(statements[1].values,['other-site']);
  const counts=statements.find(item=>item.sql.includes(' UNION ALL '));
  assert.deepEqual(counts.values,['other-site']);
  assert.equal(counts.sql.includes('other-site'),false);
  assert.equal(counts.sql.split(' UNION ALL ').length,names.length);
  for(const sql of counts.sql.split(' UNION ALL ')) assert.ok(sql.endsWith(' WHERE tenant_id = $1'));
  assert.equal(statements.at(-1).sql,'COMMIT');
});
