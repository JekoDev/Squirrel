// The caller owns the transaction. A full restore applies the same holds to
// every tenant as the per-workspace recovery path.
export function holdRestoredWork(db,tenantId=null){
  const held={};
  for(const name of ['event_outbox','background_jobs','connector_runs']){
    const connector=name==='connector_runs';
    const params=connector?[new Date().toISOString()]:[];
    if(tenantId!==null)params.push(tenantId);
    held[name]=db.prepare("UPDATE "+name+" SET status='dead_lettered',lease_owner=NULL,lease_expires_at=NULL,"+
      "last_error='RESTORE_REVIEW'"+(connector?",completed_at=?,last_error_code='RESTORE_REVIEW'":"")+
      " WHERE status IN ('pending','processing')"+(tenantId===null?"":" AND tenant_id=?")).run(...params).changes;
  }
  return held;
}
