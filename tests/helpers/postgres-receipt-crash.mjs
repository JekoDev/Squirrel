import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

async function until(read,description) {
  const deadline=Date.now()+10000;
  do {
    const value=await read();
    if (value) return value;
    await sleep(30);
  } while (Date.now()<deadline);
  throw new Error('Timed out waiting for '+description);
}

export async function verifyReceiptCrash({owner,env,base,auth,locationId,runWorker}) {
  assert.equal(process.env.SQUIRREL_TEST_POSTGRES_DISPOSABLE,'true');
  assert.equal((await owner.query('SELECT current_database() AS name')).rows[0].name,'squirrel_test');
  const tenant=env.SQUIRREL_TENANT_ID;
  const sku='TEST-SKU';
  const movements=[];
  for (const before of [true,false]) {
    const lotCode=before?'CRASH-BEFORE':'CRASH-AFTER';
    const key=randomUUID();
    const body={sku,locationId,locationScanCode:'IN',quantity:'3',lotCode};
    const send=(origin,payload=body)=>fetch(origin+'/api/v1/receipts',{
      method:'POST',headers:{...auth,'content-type':'application/json','idempotency-key':key},
      body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(20000),
    });
    const state=async()=> (await owner.query(`SELECT
      (SELECT count(*)::int FROM lots WHERE tenant_id=$1 AND lot_code=$2) AS lots,
      (SELECT coalesce(sum(b.on_hand_milli),0)::int FROM lot_balances b JOIN lots l
        ON l.tenant_id=b.tenant_id AND l.id=b.lot_id WHERE b.tenant_id=$1 AND l.lot_code=$2) AS balance,
      (SELECT sum(b.on_hand_milli)::int FROM stock_balances b JOIN products p
        ON p.tenant_id=b.tenant_id AND p.id=b.product_id WHERE b.tenant_id=$1 AND p.sku=$4) AS stock,
      (SELECT count(*)::int FROM inventory_movements m JOIN lots l ON l.tenant_id=m.tenant_id AND l.id=m.lot_id
        WHERE m.tenant_id=$1 AND l.lot_code=$2 AND m.kind='receipt') AS movements,
      (SELECT count(*)::int FROM quality_inspections q JOIN lots l ON l.tenant_id=q.tenant_id AND l.id=q.lot_id
        WHERE q.tenant_id=$1 AND l.lot_code=$2 AND q.pending_milli=3000) AS inspections,
      (SELECT count(*)::int FROM audit_log WHERE tenant_id=$1 AND details_json->>'lotCode'=$2) AS audits,
      (SELECT count(*)::int FROM event_outbox WHERE tenant_id=$1 AND payload_json->'details'->>'lotCode'=$2) AS events,
      (SELECT count(*)::int FROM inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$3) AS keys`,
      [tenant,lotCode,key,sku])).rows[0];
    const initial={lots:0,balance:0,stock:before?2000:5000,movements:0,inspections:0,audits:0,events:0,keys:0};
    const committed={lots:1,balance:3000,stock:initial.stock+3000,movements:1,inspections:1,audits:1,events:1,keys:1};
    assert.deepEqual(await state(),initial);
    const child=fork(new URL('./receipt-crash-server.mjs',import.meta.url),[],{
      execArgv:['--import','tsx'],env:{...env,SQUIRREL_TEST_POSTGRES_DISPOSABLE:'true'},
      stdio:['ignore','ignore','pipe','ipc'],windowsHide:true,
    });
    const closed=once(child,'close');
    let gate,backend,ready=false;
    child.stderr.resume();
    try {
      const [address]=await once(child,'message',{signal:AbortSignal.timeout(20000)});
      assert.match(address,/^http:\/\/127\.0\.0\.1:\d+$/);
      child.on('message',message=>{if(message==='receipt-ready') ready=true;});
      if (before) {
        gate=await owner.connect();
        await gate.query('BEGIN');
        // Allow the replay lookup but block the last write, after audit and outbox.
        await gate.query('LOCK TABLE public.inventory_idempotency IN SHARE MODE');
      }
      const outcome=send(address).then(r=>r.status,error=>error.name);
      if (before) {
        backend=await until(async()=> (await gate.query(`SELECT waiting.pid FROM pg_locks waiting
          WHERE waiting.relation='public.inventory_idempotency'::regclass
            AND waiting.mode='RowExclusiveLock' AND NOT waiting.granted
            AND pg_backend_pid()=ANY(pg_blocking_pids(waiting.pid))
            AND EXISTS (SELECT 1 FROM pg_locks written WHERE written.pid=waiting.pid
              AND written.relation='public.event_outbox'::regclass AND written.mode='RowExclusiveLock'
              AND written.granted)`)).rows[0]?.pid,'receipt transaction before commit');
        assert.equal(ready,false);
        assert.deepEqual(await state(),initial);
      } else {
        await until(()=>ready,'response after commit');
        assert.deepEqual(await state(),committed);
      }
      assert.ok(child.kill('SIGKILL'));
      await closed;
      assert.equal(await outcome,'TypeError','HTTP client must lose the response before receiving headers');
    } finally {
      if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');
      await closed;
      if (gate) {
        try { await gate.query('ROLLBACK'); } finally { gate.release(); }
      }
    }
    if (backend) await until(async()=>!(await owner.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1',[backend])).rowCount,
      'disconnected database session to end');
    assert.deepEqual(await state(),before?initial:committed);
    const results=await Promise.all([send(base),send(base)]);
    assert.deepEqual(results.map(r=>r.status),[201,201]);
    assert.equal(results.filter(r=>r.headers.get('idempotency-replayed')==='true').length,before?1:2);
    const [first,second]=await Promise.all(results.map(r=>r.json()));
    assert.deepEqual(first,second);
    const stored=await owner.query('SELECT response_json FROM inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$2',[tenant,key]);
    assert.deepEqual(first,stored.rows[0].response_json);
    movements.push(first.movementId);
    const conflict=await send(base,{...body,quantity:'4'});
    assert.equal(conflict.status,409);
    assert.equal((await conflict.json()).error.code,'IDEMPOTENCY_KEY_REUSED');
    assert.deepEqual(await state(),committed);
    console.info('Receipt crash '+(before?'before commit':'after commit')+' verified with concurrent retries.');
  }
  const targets=(await owner.query(`SELECT id FROM event_outbox WHERE tenant_id=$1
    AND aggregate_id=ANY($2::text[]) AND event_type='inventory.receipt.post' AND status='pending'`,
    [tenant,movements])).rows.map(row=>row.id);
  assert.equal(targets.length,2);
  const notices=async()=> (await owner.query(`SELECT r.event_id,n.id FROM workflow_runs r
    JOIN workflow_notifications n ON n.tenant_id=r.tenant_id AND n.run_id=r.id
    WHERE r.tenant_id=$1 AND r.workflow_id='receipt-crash-notice' AND r.status='completed'
      AND r.event_id=ANY($2::text[])`,[tenant,targets])).rows;
  const worker=fork(new URL('./receipt-crash-worker.mjs',import.meta.url),[],{
    execArgv:['--import','tsx'],env:{...env,SQUIRREL_TEST_POSTGRES_DISPOSABLE:'true',
      SQUIRREL_TEST_RECEIPT_EVENTS:JSON.stringify(targets)},
    stdio:['ignore','ignore','pipe','ipc'],windowsHide:true,
  });
  worker.stderr.resume();
  const exited=once(worker,'close');
  let original;
  try {
    const [paused]=await once(worker,'message',{signal:AbortSignal.timeout(20000)});
    assert.ok(targets.includes(paused));
    const before=await notices();
    assert.equal(before.length,1);
    original=before[0];
    assert.equal(original.event_id,paused);
    const leased=await owner.query(`SELECT id FROM event_outbox WHERE tenant_id=$1 AND id=ANY($2::text[])
      AND status='processing' AND lease_owner='receipt-interrupted' AND attempts=1`,[tenant,targets]);
    assert.equal(leased.rowCount,2);
  } finally {
    if (worker.exitCode===null && worker.signalCode===null) worker.kill('SIGKILL');
    await exited;
  }
  await until(async()=> (await owner.query(`SELECT bool_and(lease_expires_at<=clock_timestamp()) AS expired
    FROM event_outbox WHERE tenant_id=$1 AND id=ANY($2::text[])`,[tenant,targets])).rows[0].expired,'expired worker leases');
  await Promise.all([runWorker(),runWorker()]);
  const after=await notices();
  assert.equal(after.length,2);
  assert.deepEqual(new Set(after.map(row=>row.event_id)),new Set(targets));
  assert.deepEqual(after.find(row=>row.event_id===original.event_id),original);
  const events=await owner.query(`SELECT e.status,e.attempts FROM event_outbox e
    JOIN audit_log a ON a.tenant_id=e.tenant_id AND a.id=e.source_audit_id
    WHERE e.tenant_id=$1 AND a.resource_id=ANY($2::text[]) AND e.event_type='inventory.receipt.post'`,[tenant,movements]);
  assert.deepEqual(events.rows,Array.from({length:2},()=>({status:'delivered',attempts:2})));
  console.info('Worker crash before acknowledgment recovered both leased events with one notification each.');
}
