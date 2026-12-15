import {formatQuantity} from '@squirrel/domain';

const stages=['pending','held','rejectedRemaining','putaway'] as const;
export const pageSize=5;
export type ReceivingRow={stage:typeof stages[number];total:number|string;position:number|string;
  warehouse:string;location:string;sku:string;lot:string;amount:number|string};

// A single snapshot for all stages, including work older than the 100 most
// recent receipts. Rank only authorized rows. No notes or serial lists needed.
export function receivingSql(engine:'sqlite'|'postgres'){
  const prefix=engine==='postgres'?'public.':'';
  const visible=engine==='postgres'?'w.id=ANY($2::text[])':'w.id IN (SELECT value FROM json_each($2))';
  return `WITH sites AS (
    SELECT l.tenant_id,l.id,w.code AS warehouse,l.code AS location
    FROM ${prefix}locations l JOIN ${prefix}warehouses w ON w.tenant_id=l.tenant_id AND w.id=l.warehouse_id
    WHERE l.tenant_id=$1 AND ${visible}
  ), checks AS (
    SELECT q.id,q.created_at,s.warehouse,s.location,p.sku,b.lot_code AS lot,
      q.pending_milli,q.held_milli,q.rejected_milli-COALESCE((
        SELECT SUM(d.quantity_milli) FROM ${prefix}quality_rejection_dispositions d
        WHERE d.tenant_id=q.tenant_id AND d.quality_inspection_id=q.id
      ),0) AS rejected_remaining
    FROM ${prefix}quality_inspections q
    JOIN sites s ON s.tenant_id=q.tenant_id AND s.id=q.receipt_location_id
    JOIN ${prefix}products p ON p.tenant_id=q.tenant_id AND p.id=q.product_id
    JOIN ${prefix}lots b ON b.tenant_id=q.tenant_id AND b.id=q.lot_id
    WHERE q.pending_milli>0 OR q.held_milli>0 OR q.rejected_milli>0
  ), work AS (
    SELECT 'pending' AS stage,id,created_at,warehouse,location,sku,lot,pending_milli AS amount FROM checks
    UNION ALL SELECT 'held',id,created_at,warehouse,location,sku,lot,held_milli FROM checks
    UNION ALL SELECT 'rejectedRemaining',id,created_at,warehouse,location,sku,lot,rejected_remaining FROM checks
    UNION ALL SELECT 'putaway',t.id,t.created_at,s.warehouse,s.location,p.sku,b.lot_code,t.quantity_milli-t.completed_milli
    FROM ${prefix}putaway_tasks t
    JOIN sites s ON s.tenant_id=t.tenant_id AND s.id=t.source_location_id
    JOIN ${prefix}products p ON p.tenant_id=t.tenant_id AND p.id=t.product_id
    JOIN ${prefix}lots b ON b.tenant_id=t.tenant_id AND b.id=t.lot_id
    WHERE t.status='open'
  ), ranked AS (
    SELECT stage,warehouse,location,sku,lot,amount,COUNT(*) OVER (PARTITION BY stage) AS total,
      ROW_NUMBER() OVER (PARTITION BY stage ORDER BY created_at,id) AS position
    FROM work WHERE amount>0
  )
  SELECT * FROM ranked WHERE position=1 OR position BETWEEN $3 AND $4 ORDER BY stage,position`;
}

export function queuePage(rows:ReceivingRow[],start:number){
  return stages.map(stage=>{
    const subset=rows.filter(row=>row.stage===stage);
    // The first row supplies the count even on a page past this stage's end.
    return {stage,count:Number(subset[0]?.total??0),
      items:subset.filter(row=>Number(row.position)>=start).map(row=>({
        warehouse:row.warehouse,location:row.location,sku:row.sku,lot:row.lot,quantity:formatQuantity(Number(row.amount)),
      }))};
  });
}
