import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, type PostgresQueryClient as Client } from '@squirrel/db';
import { DomainError, formatQuantity, parseQuantity } from '@squirrel/domain';
import { prepareShipmentNotice, type AdvanceShipmentNotice as Notice, type CreateAdvanceShipmentNoticeInput,
  type ProcurementContext, type PurchaseOrder } from './procurement-repository.ts';

type NoticeRow = {
  id:string; purchase_order_id:string; order_number:string; warehouse_id:string; warehouse_code:string;
  supplier_id:string; supplier_name:string; status:Notice['status']; version:number; arrival:string|null;
  tracking_reference:string|null; packages:Notice['packages']; created_by:string; created_at:Date;
  changed_by:string|null; changed_at:Date|null; cancellation_reason:string|null;
  lines:Array<{ id:string; purchase_order_line_id:string; line_number:number; sku_snapshot:string;
    product_name_snapshot:string; uom_snapshot:string; expected_milli:number }>;
};

export async function readNotices(client:Client,tenant:string,id?:string):Promise<Notice[]> {
  const { rows } = await client.query(`SELECT n.*,to_char(n.expected_arrival,'YYYY-MM-DD') AS arrival,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_number) FROM public.advance_shipment_notice_lines l
       WHERE l.tenant_id=n.tenant_id AND l.notice_id=n.id) AS lines
    FROM public.advance_shipment_notices n WHERE tenant_id=$1 AND ($2::text IS NULL OR id=$2)
    ORDER BY created_at DESC,id`,[tenant,id ?? null]) as { rows:NoticeRow[] };
  return rows.map(n => ({
    id:n.id,purchaseOrderId:n.purchase_order_id,orderNumber:n.order_number,warehouseId:n.warehouse_id,
    warehouseCode:n.warehouse_code,supplierId:n.supplier_id,supplierName:n.supplier_name,status:n.status,
    expectedArrival:n.arrival,trackingReference:n.tracking_reference,version:n.version,createdBy:n.created_by,
    createdAt:n.created_at.toISOString(),arrivedBy:n.status==='arrived' ? n.changed_by : null,
    arrivedAt:n.status==='arrived' ? n.changed_at!.toISOString() : null,
    cancelledBy:n.status==='cancelled' ? n.changed_by : null,
    cancelledAt:n.status==='cancelled' ? n.changed_at!.toISOString() : null,cancellationReason:n.cancellation_reason,
    packages:n.packages,lines:n.lines.map(l => ({ id:l.id,purchaseOrderLineId:l.purchase_order_line_id,
      lineNumber:l.line_number,sku:l.sku_snapshot,productName:l.product_name_snapshot,uom:l.uom_snapshot,
      expectedQuantity:formatQuantity(l.expected_milli) })),
  }));
}

// The order header is locked before checking commitments or modifying any notice.
// Zero means only cancelled notices refer to this line. Its history still protects it from deletion.
export async function noticeCommitments(client:Client,tenant:string,orderId:string) {
  const { rows } = await client.query(`SELECT l.purchase_order_line_id AS id,
      coalesce(sum(l.expected_milli) FILTER (WHERE n.status<>'cancelled'),0) AS quantity
    FROM public.advance_shipment_notice_lines l JOIN public.advance_shipment_notices n
      ON n.tenant_id=l.tenant_id AND n.id=l.notice_id
    WHERE l.tenant_id=$1 AND l.purchase_order_id=$2 GROUP BY l.purchase_order_line_id`,
  [tenant,orderId]) as { rows:Array<{id:string;quantity:string}> };
  return new Map(rows.map(r => [r.id,Number(r.quantity)]));
}

export async function announce(client:Client,context:ProcurementContext,order:PurchaseOrder,input:CreateAdvanceShipmentNoticeInput) {
  const { tenantId,actorId } = context;
  const { resolved,normalizedPackages,packageByKey,trackingReference,details } = prepareShipmentNotice(order,input);
  const committed = await noticeCommitments(client,tenantId,order.id);
  for (const { poLine,quantity } of resolved) {
    if ((committed.get(poLine.id) ?? 0)+quantity > parseQuantity(poLine.ordered)) {
      throw new DomainError('ASN_QUANTITY_EXCEEDS_ORDERED',`Expected ASN quantity for ${poLine.sku} exceeds its ordered quantity.`,409);
    }
  }
  const lines = new Map(resolved.map(({poLine}) => [poLine.id,poLine]));
  const packages = normalizedPackages.map(item => ({
    id:randomUUID(),code:item.code,type:item.type,parentPackageCode:item.parentKey ? packageByKey.get(item.parentKey)!.code : null,
    contents:item.contents.map(({purchaseOrderLineId,quantity}) => {
      const { lineNumber,sku,name,uom } = lines.get(purchaseOrderLineId)!;
      return { purchaseOrderLineId,lineNumber,sku,productName:name,uom,quantity:formatQuantity(quantity) };
    }).sort((a,b) => a.lineNumber-b.lineNumber),
  })).sort((a,b) => a.code.toLowerCase().localeCompare(b.code.toLowerCase(),'en'));
  const id = randomUUID();
  await client.query(`INSERT INTO public.advance_shipment_notices
    (tenant_id,id,purchase_order_id,order_number,warehouse_id,warehouse_code,supplier_id,supplier_name,
      expected_arrival,tracking_reference,packages,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)`,
  [tenantId,id,order.id,order.orderNumber,order.warehouseId,order.warehouseCode,order.supplierId,order.supplierName,
    input.expectedArrival ?? null,trackingReference,JSON.stringify(packages),actorId]);
  for (const { poLine,quantity } of resolved) {
    await client.query(`INSERT INTO public.advance_shipment_notice_lines
      (tenant_id,id,notice_id,purchase_order_id,purchase_order_line_id,line_number,sku_snapshot,product_name_snapshot,uom_snapshot,expected_milli)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [tenantId,randomUUID(),id,order.id,poLine.id,poLine.lineNumber,poLine.sku,poLine.name,poLine.uom,quantity]);
  }
  await new PostgresAuditEventWriter(client,tenantId).append({ actorId,action:'procurement.asn.announce',
    resourceType:'advance_shipment_notice',resourceId:id,details });
  return (await readNotices(client,tenantId,id))[0]!;
}

export async function transitionNotice(client:Client,context:ProcurementContext,id:string,expectedVersion:number,
  status:'arrived'|'cancelled',reason:string|null) {
  const { tenantId,actorId } = context;
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion<1) throw new DomainError('INVALID_ASN_VERSION','A positive ASN version is required.');
  if (reason && reason.length>240) throw new DomainError('INVALID_ASN_REASON','Cancellation reason must be 240 characters or fewer.');
  const [current] = await readNotices(client,tenantId,id);
  if (!current) throw new DomainError('ASN_NOT_FOUND','Advance shipment notice was not found.',404);
  if (current.status===status) return current;
  if (current.status!=='announced') throw new DomainError('ASN_STATE_CONFLICT','Only an announced ASN can be arrived or cancelled.',409);
  const { rows } = await client.query(`UPDATE public.advance_shipment_notices SET status=$3,version=version+1,
    changed_by=$4,changed_at=clock_timestamp(),cancellation_reason=$5
    WHERE tenant_id=$1 AND id=$2 AND version=$6 AND status='announced' RETURNING id`,
  [tenantId,id,status,actorId,reason,expectedVersion]) as {rows:unknown[]};
  if (!rows.length) throw new DomainError('ASN_VERSION_CONFLICT','This ASN changed. Reload it before continuing.',409);
  await new PostgresAuditEventWriter(client,tenantId).append({ actorId,action:'procurement.asn.'+status,
    resourceType:'advance_shipment_notice',resourceId:id,details:{ orderNumber:current.orderNumber,previousStatus:current.status,status,
      ...(status==='cancelled' ? { reason } : {}) } });
  return (await readNotices(client,tenantId,id))[0]!;
}
