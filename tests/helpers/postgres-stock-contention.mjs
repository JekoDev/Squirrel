import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

// Only called from the disposable dual-process PostgreSQL integration test.
export async function verifyStockContention({owner,tenantId,warehouseId,receivingId,origins,auth,otherAuth}) {
  assert.equal(process.env.SQUIRREL_TEST_POSTGRES_DISPOSABLE,'true');
  assert.ok(origins.length===2 && origins.every(url=>/^http:\/\/127\.0\.0\.1:\d+$/.test(url)));
  const skus=['RACE-A','RACE-B'];
  const latencies={};
  async function send(index,path,data,key=randomUUID(),identity=auth,phase) {
    const start=performance.now();
    const response=await fetch(origins[index%2]+'/api/v1/'+path,{
      method:data?'POST':'GET',signal:AbortSignal.timeout(15000),redirect:'error',
      headers:{...identity,...(data?{'content-type':'application/json','idempotency-key':key}:{})},
      body:JSON.stringify(data),
    });
    const body=await response.json();
    if (phase) (latencies[phase]??=[]).push(performance.now()-start);
    return {body,status:response.status,replay:response.headers.get('idempotency-replayed')==='true'};
  }
  function expect(result,status) {
    assert.equal(result.status,status,result.body.error?.code ?? 'Unexpected HTTP status');
    return result.body;
  }
  async function batches(items,work,width=8) {
    const results=[];
    for(let i=0;i<items.length;i+=width) {
      const batch=items.slice(i,i+width).map((value,j)=>work(value,i+j));
      results.push(...await Promise.all(batch));
    }
    return results;
  }
  const storage=expect(await send(0,'locations',{warehouseId,code:'RACE-BIN',name:'Storage',kind:'storage'}),201);
  expect(await send(1,'locations',{warehouseId,code:'RACE-OUT',name:'Dispatch',kind:'shipping'}),201);
  for (const sku of skus) {
    expect(await send(0,'products',{sku,name:sku,category:'Test',uom:'pcs',reorderPoint:'0',trackingMode:'lot'}),201);
  }
  const receipts=skus.flatMap(sku=>Array.from({length:4},(_,i)=>({
    sku,locationId:receivingId,locationScanCode:'IN',quantity:'4',lotCode:sku+'-'+i,
  })));
  const incoming=await batches(receipts,async (payload,i)=>{
    const key=randomUUID();
    const pair=await Promise.all([send(i,'receipts',payload,key),send(i+1,'receipts',payload,key)]);
    assert.equal(pair.filter(r=>r.replay).length,1);
    assert.deepEqual(expect(pair[0],201),expect(pair[1],201));
    return pair[0].body.qualityInspectionId;
  },4);
  assert.equal(new Set(incoming).size,8);
  await batches(incoming,async (id,i)=>expect(await send(i,'quality-inspections/'+id+'/inspect',{
    acceptedQuantity:'4',heldQuantity:'0',rejectedQuantity:'0',sourceLocationScanCode:'IN',reason:'Process contention test',
  }),201));
  const tasks=expect(await send(1,'putaway-tasks'),200).filter(task=>incoming.includes(task.qualityInspectionId));
  assert.equal(tasks.length,8);
  await batches(tasks,async (task,i)=>expect(await send(i,'putaway-tasks/'+task.id+'/complete',{
    destinationLocationId:storage.id,sourceLocationScanCode:'IN',locationScanCode:'RACE-BIN',quantity:'4',
  }),201));

  async function reconcile(reserved) {
    const rows=await owner.query(`SELECT sku,
        (SELECT sum(on_hand_milli)::int FROM stock_balances WHERE tenant_id=$1 AND product_id=p.id) AS stock,
        (SELECT sum(reserved_milli)::int FROM stock_balances WHERE tenant_id=$1 AND product_id=p.id) AS reserved,
        (SELECT sum(on_hand_milli)::int FROM lot_balances WHERE tenant_id=$1 AND product_id=p.id) AS lots,
        (SELECT sum(reserved_milli)::int FROM lot_balances WHERE tenant_id=$1 AND product_id=p.id) AS held,
        (SELECT coalesce(sum(quantity_milli),0)::int FROM reservations WHERE tenant_id=$1 AND product_id=p.id AND status='active') AS active,
        (SELECT sum(quantity_milli)::int FROM inventory_movements WHERE tenant_id=$1 AND product_id=p.id AND kind='receipt') AS receipts,
        (SELECT count(*)::int FROM lot_balances WHERE tenant_id=$1 AND product_id=p.id AND location_id=$3
          AND on_hand_milli=4000 AND reserved_milli=$4) AS matched
      FROM products p WHERE tenant_id=$1 AND sku=ANY($2::text[]) ORDER BY sku`,
      [tenantId,skus,storage.id,reserved/4]);
    assert.deepEqual(rows.rows,skus.map(sku=>({sku,stock:16000,reserved,lots:16000,held:reserved,active:reserved,receipts:16000,matched:4})));
  }
  await reconcile(0);
  const orders=Array.from({length:32},(_,index)=>({key:randomUUID(),payload:{
    warehouseId,customerName:'Race customer '+index,
    lines:(index%2?[...skus].reverse():skus).map(sku=>({sku,quantity:'1'})),
  }}));
  // Width 12 leaves four units for twelve contenders in the second wave.
  const submitted=await batches(orders,async (order,i)=>{
    const response=await send(i,'orders',order.payload,order.key,auth,'create');
    if (response.status===409) {
      assert.equal(response.body.error.code,'INSUFFICIENT_AVAILABLE_STOCK');
      return null;
    }
    const body=expect(response,201);
    assert.equal(body.reservations.length,2);
    return {...order,index:i,body};
  },12);
  assert.equal(submitted.slice(12,24).filter(Boolean).length,4);
  const winners=submitted.filter(Boolean);
  assert.equal(winners.length,16);
  assert.equal(new Set(winners.map(entry=>entry.body.orderId)).size,16);
  await reconcile(16000);
  await batches(winners,async ({index,payload,key,body})=>{
    const response=await send(index+1,'orders',payload,key,auth,'replay');
    assert.deepEqual(expect(response,201),body);
    assert.ok(response.replay);
  });
  for (const index of [0,1]) {
    assert.deepEqual(expect(await send(index,'orders',undefined,undefined,otherAuth),200),[]);
  }
  await batches(winners,async ({index,body})=>{
    const key=randomUUID(), path='orders/'+body.orderId+'/cancel';
    const pair=await Promise.all([0,1].map(n=>send(index+n,path,{},key,auth,'cancel')));
    assert.equal(pair.filter(r=>r.replay).length,1);
    assert.deepEqual(expect(pair[0],200),expect(pair[1],200));
    assert.equal(pair[0].body.releasedReservationCount,2);
  },4);
  await reconcile(0);
  // Lost acknowledgments may trigger a delayed retry after the cancellation.
  // The original response must be replayed without recreating a reservation.
  await batches(winners,async ({index,payload,key,body})=>{
    const late=await send(index+1,'orders',payload,key,auth,'lateReplay');
    assert.deepEqual(expect(late,201),body);
    assert.ok(late.replay);
    const changed=await send(index,'orders',{...payload,allowBackorder:true},key,auth,'keyConflict');
    assert.equal(expect(changed,409).error.code,'IDEMPOTENCY_KEY_REUSED');
  });
  await reconcile(0);
  const checks=await owner.query(`SELECT
    (SELECT count(*)::int FROM customers WHERE tenant_id=$1 AND name LIKE 'Race customer %') AS customers,
    (SELECT count(*)::int FROM orders WHERE tenant_id=$1 AND status='cancelled') AS cancelled,
    (SELECT count(*)::int FROM reservations WHERE tenant_id=$1 AND status='released') AS released,
    (SELECT count(*)::int FROM inventory_idempotency WHERE tenant_id=$1 AND action IN ('orders.create_and_reserve','orders.cancel')) AS keys,
    (SELECT count(*)::int FROM audit_log a JOIN event_outbox e ON e.tenant_id=a.tenant_id AND e.source_audit_id=a.id
      WHERE a.tenant_id=$1 AND a.action IN ('orders.create_and_reserve','orders.cancel') AND e.event_type=a.action) AS events`,[tenantId]);
  assert.deepEqual(checks.rows[0],{customers:16,cancelled:16,released:32,keys:32,events:32});
  for(const [phase,times] of Object.entries(latencies)) {
    times.sort((a,b)=>a-b);
    const percentile=q=>times[Math.ceil(q*times.length)-1].toFixed(1);
    console.info(`Stock contention ${phase} n=${times.length} p50=${percentile(.5)}ms p95=${percentile(.95)}ms max=${percentile(1)}ms`);
  }
}
