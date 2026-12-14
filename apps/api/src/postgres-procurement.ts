import { announce, noticeCommitments, readNotices, transitionNotice } from './postgres-shipment-notices.ts';
import { decideReorder, postgresReorderTx } from './reorders.ts';
import type { CreateAdvanceShipmentNoticeInput } from './procurement-repository.ts';
import { randomUUID } from 'node:crypto';
import { PostgresAuditEventWriter, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient as Client } from '@squirrel/db';
import { DomainError, parseQuantity, formatQuantity } from '@squirrel/domain';
import { requestHash, validDate, type PurchaseOrderReceiptInput, type PurchaseOrderReceiptResult,
  type InventoryMutationRepository } from './inventory-mutation-repository.ts';
import { validateDiscrepancy, validateResolution, checkObserved, checkResolution, discrepancyFromRow,
  type ReportPurchaseOrderDiscrepancyInput, type ResolvePurchaseOrderDiscrepancyInput, supplierOfferSnapshot, type Supplier, type ProcurementContext as Context, type ProcurementRepository,
  type CreateSupplierInput, type PurchaseOrder, type CreatePurchaseOrderInput, type UpdatePurchaseOrderInput } from './procurement-repository.ts';
import { receivingLocation, receiveSupplierStock } from './postgres-receipts.ts';

type DiscrepancyRow = Record<string,unknown> & { reported_at:Date; resolved_at:Date|null };
function mapDiscrepancy(row:DiscrepancyRow) {
  return discrepancyFromRow({ ...row,reported_at:row.reported_at.toISOString(),resolved_at:row.resolved_at?.toISOString() ?? null });
}

type Header = { id:string; order_number:string; warehouse_id:string; supplier_id:string; status:PurchaseOrder['status']; version:number };
type Line = { id:string; line_number:number; product_id:string; sku_snapshot:string; name_snapshot:string; uom_snapshot:string;
  ordered_milli:string; received_milli:string };
type Product = { id:string; sku:string; name:string; uom:string; unit_volume_cm3:string|null; tracking_mode:string;
  barcode:string|null; internal_barcode:string|null };
type OrderRow = Header & { supplier_name:string; warehouse_code:string; expected:string|null; created_at:Date; updated_at:Date;
  lines:Line[]; total:string };

async function rows<T>(client: Client, sql: string, values: unknown[]) {
  return (await client.query(sql,values) as { rows:T[] }).rows;
}

async function readOrders(client:Client, tenant:string, id?:string, sites?:readonly string[], exact?:string) {
  const data = await rows<OrderRow>(client,`SELECT o.*,s.name AS supplier_name,w.code AS warehouse_code,
    to_char(o.expected_date,'YYYY-MM-DD') AS expected,count(*) OVER() AS total,
    (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_number) FROM public.purchase_order_lines l
      WHERE l.tenant_id=o.tenant_id AND l.purchase_order_id=o.id) AS lines
    FROM public.purchase_orders o JOIN public.suppliers s ON s.tenant_id=o.tenant_id AND s.id=o.supplier_id
    JOIN public.warehouses w ON w.tenant_id=o.tenant_id AND w.id=o.warehouse_id
    WHERE o.tenant_id=$1 AND ($2::text IS NULL OR o.id=$2) AND ($3::text[] IS NULL OR o.warehouse_id=ANY($3))
      AND ($4::text IS NULL OR o.order_number=upper($4))
    ORDER BY o.created_at DESC,o.order_number,o.id LIMIT $5`,[tenant,id ?? null,sites ?? null,exact ?? null,sites ? 4 : null]);
  const orders:PurchaseOrder[] = data.map(o => ({
    id:o.id, orderNumber:o.order_number, supplierId:o.supplier_id, supplierName:o.supplier_name,
    warehouseId:o.warehouse_id, warehouseCode:o.warehouse_code, status:o.status, expectedDate:o.expected, version:o.version,
    createdAt:o.created_at.toISOString(), updatedAt:o.updated_at.toISOString(),
    lines:o.lines.map(l => ({ id:l.id,lineNumber:l.line_number,productId:l.product_id,sku:l.sku_snapshot,name:l.name_snapshot,
      uom:l.uom_snapshot,ordered:formatQuantity(Number(l.ordered_milli)),received:formatQuantity(Number(l.received_milli)),
      outstanding:formatQuantity(Number(l.ordered_milli)-Number(l.received_milli)) })),
  }));
  return { orders,totalCount:Number(data[0]?.total ?? 0) };
}

function checkOpen(order:Header, version?:number) {
  if (order.status==='cancelled') throw new DomainError('PURCHASE_ORDER_CANCELLED','This order is cancelled.',409);
  if (order.status==='received') throw new DomainError('PURCHASE_ORDER_RECEIVED','This order has already been received.',409);
  if (version !== undefined && order.version !== version) throw new DomainError('PURCHASE_ORDER_VERSION_CONFLICT','Reload the changed purchase order.',409);
}

async function saveLines(client:Client, tenant:string, id:string, supplierId:string,
  lines:UpdatePurchaseOrderInput['lines'], current:Line[], disputed:ReadonlySet<string>,
  committed:ReadonlyMap<string,number>):Promise<PurchaseOrder['status']> {
  if (!lines.length || lines.length>50) throw new DomainError('INVALID_PURCHASE_ORDER','Enter between 1 and 50 lines.',400);
  const skus = lines.map(l => l.sku.trim().toUpperCase());
  const products = await rows<Product>(client,`SELECT id,sku,name,uom,tracking_mode FROM public.products
    WHERE tenant_id=$1 AND active AND sku=ANY($2::text[]) ORDER BY id FOR UPDATE`,[tenant,skus]);
  const offers = await rows<Record<string,unknown>>(client,`SELECT product_id,supplier_id,supplier_sku,unit_cost_minor,currency_code,
    order_multiple_milli,minimum_order_milli FROM public.product_suppliers WHERE tenant_id=$1 AND product_id=ANY($2::text[])`,
  [tenant,products.map(p => p.id)]);
  const seen = new Set<string>(), seenProducts = new Set<string>();
  let receivedAny = false, complete = true;
  for (const [index,line] of lines.entries()) {
    const prior = current.find(l => l.id===line.lineId);
    if (line.lineId && !prior) throw new DomainError('PURCHASE_ORDER_LINE_NOT_FOUND','Line does not belong to this order.',404);
    if (prior && seen.has(prior.id)) throw new DomainError('DUPLICATE_PURCHASE_ORDER_LINE_ID','Each line can appear only once.',400);
    const product = products.find(p => p.sku===skus[index]);
    if (!product) throw new DomainError('PRODUCT_NOT_FOUND','No active product matches this SKU.',404);
    if (seenProducts.has(product.id)) throw new DomainError('DUPLICATE_PURCHASE_ORDER_LINE','Add each product only once.',400);
    seenProducts.add(product.id);
    const quantity = parseQuantity(line.quantity), received = Number(prior?.received_milli ?? 0);
    if (product.tracking_mode==='serial' && quantity%1000) throw new DomainError('SERIAL_QUANTITY_MUST_BE_WHOLE','Order whole serial units.',400);
    const announced = prior ? committed.get(prior.id) ?? 0 : 0;
    if (announced && prior?.product_id!==product.id) throw new DomainError('PURCHASE_ORDER_ASN_OPEN','Active notices protect the product on that line.',409);
    if (quantity<announced) throw new DomainError('PURCHASE_ORDER_ASN_QUANTITY_CONFLICT','Ordered quantity cannot be lower than active notice quantities.',409);
    if (prior && disputed.has(prior.id) && prior.product_id!==product.id) {
      throw new DomainError('PURCHASE_ORDER_DISCREPANCY_OPEN','Resolve open discrepancies before changing the product on that line.',409);
    }
    if (received && prior?.product_id!==product.id) throw new DomainError('PURCHASE_ORDER_RECEIVED_LINE_LOCKED','Received products cannot change.',409);
    if (quantity<received) throw new DomainError('PURCHASE_ORDER_QUANTITY_BELOW_RECEIVED','Ordered quantity cannot be below received quantity.',409);
    const lineId = prior?.id ?? randomUUID();
    seen.add(lineId);
    if (received) {
      receivedAny = true;
      await client.query('UPDATE public.purchase_order_lines SET line_number=$3,ordered_milli=$4 WHERE tenant_id=$1 AND id=$2',
        [tenant,lineId,index+1,quantity]);
    } else {
      const offer = supplierOfferSnapshot(offers.filter(o => o.product_id===product.id),supplierId,quantity);
      await client.query(`INSERT INTO public.purchase_order_lines
        (tenant_id,id,purchase_order_id,line_number,product_id,sku_snapshot,name_snapshot,uom_snapshot,ordered_milli,
          supplier_sku_snapshot,supplier_unit_cost_minor,supplier_currency_code)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT (tenant_id,id) DO UPDATE SET line_number=excluded.line_number,product_id=excluded.product_id,
          sku_snapshot=excluded.sku_snapshot,name_snapshot=excluded.name_snapshot,uom_snapshot=excluded.uom_snapshot,
          ordered_milli=excluded.ordered_milli,supplier_sku_snapshot=excluded.supplier_sku_snapshot,
          supplier_unit_cost_minor=excluded.supplier_unit_cost_minor,supplier_currency_code=excluded.supplier_currency_code
        WHERE purchase_order_lines.purchase_order_id=excluded.purchase_order_id AND purchase_order_lines.received_milli=0`,
      [tenant,lineId,id,index+1,product.id,product.sku,product.name,product.uom,quantity,offer.supplierSkuSnapshot,
        offer.supplierUnitCostMinor,offer.supplierCurrencyCode]);
    }
    complete &&= quantity===received;
  }
  for (const line of current) {
    if (seen.has(line.id)) continue;
    if (committed.has(line.id)) throw new DomainError('PURCHASE_ORDER_ASN_HISTORY','Shipment notice history prevents removing this line.',409);
    if (disputed.has(line.id)) throw new DomainError('PURCHASE_ORDER_DISCREPANCY_OPEN','Resolve open discrepancies before removing their lines.',409);
    if (Number(line.received_milli)) throw new DomainError('PURCHASE_ORDER_RECEIVED_LINE_REQUIRED','Keep all lines with receipts.',409);
    await client.query('DELETE FROM public.purchase_order_lines WHERE tenant_id=$1 AND id=$2 AND received_milli=0',[tenant,line.id]);
  }
  return complete ? 'received' : receivedAny ? 'partially_received' : 'open';
}

export class PostgresProcurementRepository implements ProcurementRepository,
  Pick<InventoryMutationRepository,'receivePurchaseOrderLine'> {
  constructor(private readonly pool:PostgresConnectionPool) {}

  listPurchaseOrders(tenant:string) {
    return withPostgresTenantTransaction(this.pool,tenant,async client => (await readOrders(client,tenant)).orders);
  }
  searchPurchaseOrders(tenant:string, sites:readonly string[], exact?:string) {
    return withPostgresTenantTransaction(this.pool,tenant,client => readOrders(client,tenant,undefined,sites,exact));
  }
  listSuppliers(tenant:string) {
    return withPostgresTenantTransaction(this.pool,tenant,async client => {
      const data = await rows<Omit<Supplier,'createdAt'> & { created_at:Date }>(client,
        'SELECT id,name,email,phone,active,version,created_at FROM public.suppliers WHERE tenant_id=$1 AND active ORDER BY name,id',[tenant]);
      return data.map(({ created_at,...supplier }) => ({ ...supplier,createdAt:created_at.toISOString() }));
    });
  }

  private change<T>(context:Context, action:string, input:object, requestedOrderId:string|undefined, site:string|undefined,
    apply:(client:Client,order?:Header) => Promise<T>,noticeId?:string) {
    const { tenantId,actorId,idempotencyKey:key } = context;
    const hash = requestHash(input);
    return withPostgresTenantTransaction(this.pool,tenantId,async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[JSON.stringify(['inventory',tenantId,key])]);
      const [actor] = await rows<{ role:string }>(client,'SELECT role FROM public.user_accounts WHERE tenant_id=$1 AND id=$2 AND active FOR SHARE',[tenantId,actorId]);
      const stockWrite = action==='procurement.purchase_order.receive' || action==='procurement.purchase_order.discrepancy.report';
      if (!actor || !['admin','warehouse_manager',...(stockWrite ? ['operator'] : [])].includes(actor.role)) {
        throw new DomainError('FORBIDDEN','This account cannot perform this procurement operation.',403);
      }
      const [notice] = noticeId!==undefined ? await rows<{purchase_order_id:string;warehouse_id:string}>(client,
        'SELECT purchase_order_id,warehouse_id FROM public.advance_shipment_notices WHERE tenant_id=$1 AND id=$2',[tenantId,noticeId]) : [];
      if (noticeId!==undefined && !notice) throw new DomainError('ASN_NOT_FOUND','Advance shipment notice was not found.',404);
      const orderId = notice?.purchase_order_id ?? requestedOrderId;
      const [order] = orderId ? await rows<Header>(client,'SELECT * FROM public.purchase_orders WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenantId,orderId]) : [];
      if (orderId && !order) throw new DomainError('PURCHASE_ORDER_NOT_FOUND','Purchase order was not found.',404);
      const sites = new Set([site,notice?.warehouse_id,order?.warehouse_id].filter((v):v is string => !!v));
      if (actor.role!=='admin') {
        if (action==='procurement.supplier.create') {
          for (const w of await rows<{ id:string }>(client,'SELECT id FROM public.warehouses WHERE tenant_id=$1',[tenantId])) sites.add(w.id);
        }
        const grants = await rows<{ warehouse_id:string }>(client,`SELECT warehouse_id FROM public.user_warehouse_access
          WHERE tenant_id=$1 AND user_id=$2 AND access_level='edit' ORDER BY warehouse_id FOR SHARE`,[tenantId,actorId]);
        if (!sites.size || [...sites].some(s => !grants.some(g => g.warehouse_id===s))) {
          throw new DomainError('WAREHOUSE_ACCESS_DENIED','Edit access required for the selected warehouses.',403);
        }
      }
      const [prior] = await rows<{ action:string;request_hash:string;response_json:T }>(client,
        'SELECT action,request_hash,response_json FROM public.inventory_idempotency WHERE tenant_id=$1 AND idempotency_key=$2',[tenantId,key]);
      if (prior) {
        if (prior.action!==action || prior.request_hash!==hash) throw new DomainError('IDEMPOTENCY_KEY_REUSED','That request key was already used.',409);
        const previousSite = (prior.response_json as { warehouseId?:string }).warehouseId;
        if (previousSite && !sites.has(previousSite)) throw new DomainError('WAREHOUSE_ACCESS_DENIED','The order warehouse has changed.',403);
        return { result:prior.response_json,replayed:true };
      }
      const result = await apply(client,order);
      await client.query(`INSERT INTO public.inventory_idempotency (tenant_id,idempotency_key,action,request_hash,response_json,created_at)
        VALUES ($1,$2,$3,$4,$5::jsonb,now())`,[tenantId,key,action,hash,JSON.stringify(result)]);
      return { result,replayed:false };
    });
  }

  listAdvanceShipmentNotices(tenantId:string) {
    return withPostgresTenantTransaction(this.pool,tenantId,client => readNotices(client,tenantId));
  }

  createAdvanceShipmentNotice(context:Context,purchaseOrderId:string,input:CreateAdvanceShipmentNoticeInput) {
    return this.change(context,'procurement.asn.create',{ purchaseOrderId,...input },purchaseOrderId,undefined,async client => {
      const [order] = (await readOrders(client,context.tenantId,purchaseOrderId)).orders;
      return announce(client,context,order!,input);
    });
  }

  arriveAdvanceShipmentNotice(context:Context,noticeId:string,expectedVersion:number) {
    return this.change(context,'procurement.asn.arrived',{ noticeId,expectedVersion },undefined,undefined,
      client => transitionNotice(client,context,noticeId,expectedVersion,'arrived',null),noticeId);
  }

  cancelAdvanceShipmentNotice(context:Context,noticeId:string,expectedVersion:number,reason?:string) {
    const clean = reason?.trim().replace(/\s+/g,' ') || null;
    return this.change(context,'procurement.asn.cancelled',{ noticeId,expectedVersion,reason:clean },undefined,undefined,
      client => transitionNotice(client,context,noticeId,expectedVersion,'cancelled',clean),noticeId);
  }

  listPurchaseOrderDiscrepancies(tenantId:string) {
    return withPostgresTenantTransaction(this.pool,tenantId,async client =>
      (await rows<DiscrepancyRow>(client,`SELECT * FROM public.purchase_order_discrepancies
        WHERE tenant_id=$1 ORDER BY reported_at DESC,id`,[tenantId])).map(mapDiscrepancy));
  }

  reportPurchaseOrderDiscrepancy(context:Context,purchaseOrderId:string,lineId:string,input:ReportPurchaseOrderDiscrepancyInput) {
    const { tenantId,actorId } = context, action = 'procurement.purchase_order.discrepancy.report';
    return this.change(context,action,{ purchaseOrderId,lineId,...input },purchaseOrderId,undefined,async (client,order) => {
      const { observed,note } = validateDiscrepancy(input);
      const [line] = await rows<Line & { warehouse_code:string }>(client,`SELECT l.*,w.code AS warehouse_code
        FROM public.purchase_order_lines l JOIN public.warehouses w ON w.tenant_id=l.tenant_id AND w.id=$4
        WHERE l.tenant_id=$1 AND l.purchase_order_id=$2 AND l.id=$3`,[tenantId,purchaseOrderId,lineId,order!.warehouse_id]);
      if (!line) throw new DomainError('PURCHASE_ORDER_LINE_NOT_FOUND','That line does not belong to this purchase order.',404);
      if (order!.status==='cancelled') throw new DomainError('PURCHASE_ORDER_CANCELLED','Cannot report against a cancelled order.',409);
      const expected = Number(line.ordered_milli)-Number(line.received_milli);
      checkObserved(input,observed,expected);
      const id = randomUUID();
      const [row] = await rows<DiscrepancyRow>(client,`INSERT INTO public.purchase_order_discrepancies
        (tenant_id,id,purchase_order_id,purchase_order_line_id,order_number,line_number,sku_snapshot,warehouse_id,warehouse_code,
          kind,expected_milli,observed_milli,note,reported_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [tenantId,id,purchaseOrderId,lineId,order!.order_number,line.line_number,line.sku_snapshot,order!.warehouse_id,
        line.warehouse_code,input.kind,expected,observed,note,actorId]);
      const result = mapDiscrepancy(row!);
      const { orderNumber,lineNumber,sku,kind,expectedAtReport,observedQuantity } = result;
      await new PostgresAuditEventWriter(client,tenantId).append({ actorId,action,resourceType:'purchase_order_discrepancy',
        resourceId:id,details:{ orderNumber,lineNumber,sku,kind,expectedAtReport,observedQuantity,note } });
      return result;
    });
  }

  resolvePurchaseOrderDiscrepancy(context:Context,purchaseOrderId:string,discrepancyId:string,input:ResolvePurchaseOrderDiscrepancyInput) {
    const { tenantId,actorId } = context, action = 'procurement.purchase_order.discrepancy.resolve';
    return this.change(context,action,{ purchaseOrderId,discrepancyId,...input },purchaseOrderId,undefined,async (client,order) => {
      const resolutionNote = validateResolution(input);
      const [row] = await rows<DiscrepancyRow>(client,`SELECT * FROM public.purchase_order_discrepancies
        WHERE tenant_id=$1 AND purchase_order_id=$2 AND id=$3 AND warehouse_id=$4 FOR UPDATE`,
      [tenantId,purchaseOrderId,discrepancyId,order!.warehouse_id]);
      if (!row) throw new DomainError('PURCHASE_ORDER_DISCREPANCY_NOT_FOUND','Purchase-order discrepancy was not found.',404);
      const current = mapDiscrepancy(row);
      checkResolution(current,input);
      const [updated] = await rows<DiscrepancyRow>(client,`UPDATE public.purchase_order_discrepancies
        SET status='resolved',version=version+1,resolved_by=$3,resolved_at=clock_timestamp(),resolution_note=$4,resolution_action=$5
        WHERE tenant_id=$1 AND id=$2 AND status='open' AND version=$6 RETURNING *`,
      [tenantId,discrepancyId,actorId,resolutionNote,input.resolutionAction,input.expectedVersion]);
      if (!updated) throw new DomainError('PURCHASE_ORDER_DISCREPANCY_VERSION_CONFLICT','Reload the discrepancy before resolving.',409);
      const { orderNumber,lineNumber,sku } = current;
      await new PostgresAuditEventWriter(client,tenantId).append({ actorId,action,resourceType:'purchase_order_discrepancy',
        resourceId:discrepancyId,details:{ orderNumber,lineNumber,sku,previousStatus:current.status,resolutionNote,resolutionAction:input.resolutionAction } });
      return mapDiscrepancy(updated);
    });
  }

  createSupplier(context:Context,input:CreateSupplierInput) {
    const { tenantId,actorId } = context, action = 'procurement.supplier.create';
    return this.change<Supplier>(context,action,input,undefined,undefined,async client => {
      const name = input.name.trim().replace(/\s+/g,' '), id = randomUUID(), createdAt = new Date().toISOString();
      if (!name) throw new DomainError('INVALID_SUPPLIER','Supplier name is required.',400);
      const email = input.email?.trim().toLowerCase() || null, phone = input.phone?.trim() || null;
      const inserted = await rows(client,`INSERT INTO public.suppliers
        (tenant_id,id,name,name_key,email,phone,created_by,updated_by,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$8) ON CONFLICT (tenant_id,name_key) DO NOTHING RETURNING id`,
      [tenantId,id,name,name.normalize('NFKC').toLocaleLowerCase('en'),email,phone,actorId,createdAt]);
      if (!inserted.length) throw new DomainError('SUPPLIER_ALREADY_EXISTS','Supplier already exists.',409);
      await new PostgresAuditEventWriter(client,tenantId).append({ actorId,action,resourceType:'supplier',resourceId:id,details:{ name } });
      return { id,name,email,phone,active:true,version:1,createdAt };
    });
  }

  createPurchaseOrder(context:Context,input:CreatePurchaseOrderInput) {
    return this.save(context,input);
  }
  updatePurchaseOrder(context:Context,purchaseOrderId:string,input:UpdatePurchaseOrderInput) {
    return this.save(context,input,purchaseOrderId);
  }
  private save(context:Context,input:CreatePurchaseOrderInput | UpdatePurchaseOrderInput,purchaseOrderId?:string) {
    const { tenantId,actorId } = context;
    const action = purchaseOrderId ? 'procurement.purchase_order.update' : 'procurement.purchase_order.create';
    return this.change<PurchaseOrder>(context,action,purchaseOrderId ? { purchaseOrderId,...input } : input,
      purchaseOrderId,input.warehouseId,async (client,order) => {
        if (order && 'expectedVersion' in input) checkOpen(order,input.expectedVersion);
        const id = order?.id ?? randomUUID(), supplierId = input.supplierId ?? order?.supplier_id;
        const warehouseId = input.warehouseId ?? order?.warehouse_id;
        const [current] = order ? (await readOrders(client,tenantId,id)).orders : [];
        const date = input.expectedDate===undefined ? current?.expectedDate ?? null : input.expectedDate;
        if (date!==null && (!validDate(date) || date.startsWith('0000-'))) throw new DomainError('INVALID_EXPECTED_DATE','Enter a valid delivery date.',400);
        if (!warehouseId) throw new DomainError('WAREHOUSE_NOT_FOUND','Choose a warehouse.',404);
        if(!order) {
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[JSON.stringify(['purchase-create',tenantId,warehouseId])]);
          if('reorderApproval' in input && input.reorderApproval) {
            if(input.expectedDate!==undefined) throw new DomainError('REORDER_STALE','Review the scheduled order.',409);
            await decideReorder(postgresReorderTx(this.pool,client,tenantId),tenantId,warehouseId,actorId,input.reorderApproval,input);
          }
        }
        const lines = order ? await rows<Line>(client,'SELECT * FROM public.purchase_order_lines WHERE tenant_id=$1 AND purchase_order_id=$2 FOR UPDATE',[tenantId,id]) : [];
        if (order && lines.some(l => Number(l.received_milli)>0) && (warehouseId!==order.warehouse_id || supplierId!==order.supplier_id)) {
          throw new DomainError('PURCHASE_ORDER_HEADER_LOCKED','Supplier and warehouse cannot change after receipt.',409);
        }
        const committed = order ? await noticeCommitments(client,tenantId,id) : new Map<string,number>();
        if (order && warehouseId!==order.warehouse_id && [...committed.values()].some(quantity => quantity>0)) {
          throw new DomainError('PURCHASE_ORDER_ASN_OPEN','Active notices protect the warehouse.',409);
        }
        const open = order ? await rows<{ purchase_order_line_id:string }>(client,
          "SELECT DISTINCT purchase_order_line_id FROM public.purchase_order_discrepancies WHERE tenant_id=$1 AND purchase_order_id=$2 AND status='open'",
          [tenantId,id]) : [];
        if (order && open.length && (warehouseId!==order.warehouse_id || supplierId!==order.supplier_id)) {
          throw new DomainError('PURCHASE_ORDER_DISCREPANCY_OPEN','Resolve open discrepancies before changing supplier or warehouse.',409);
        }
        if (!supplierId || !(await rows(client,'SELECT id FROM public.suppliers WHERE tenant_id=$1 AND id=$2 AND active',[tenantId,supplierId])).length) {
          throw new DomainError('SUPPLIER_NOT_FOUND','Choose an active supplier.',404);
        }
        const site = await rows(client,`SELECT id FROM public.locations l WHERE l.tenant_id=$1 AND l.warehouse_id=$2 AND l.active AND l.kind='receiving'
          AND NOT EXISTS (SELECT 1 FROM public.locations child WHERE child.tenant_id=l.tenant_id AND child.parent_id=l.id)
          ORDER BY id LIMIT 1 FOR SHARE`,[tenantId,warehouseId]);
        if (!site.length) throw new DomainError('WAREHOUSE_RECEIVING_LOCATION_REQUIRED','Add a receiving location to the warehouse.',409);
        if (!order) await client.query(`INSERT INTO public.purchase_orders (tenant_id,id,order_number,supplier_id,warehouse_id,expected_date,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`,[tenantId,id,'PO-'+randomUUID().slice(0,8).toUpperCase(),supplierId,warehouseId,date,actorId]);
        const status = await saveLines(client,tenantId,id,supplierId,input.lines,lines,new Set(open.map(d => d.purchase_order_line_id)),committed);
        if (order) await client.query(`UPDATE public.purchase_orders SET supplier_id=$3,warehouse_id=$4,expected_date=$5,status=$6,
          version=version+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2`,[tenantId,id,supplierId,warehouseId,date,status]);
        const saved = (await readOrders(client,tenantId,id)).orders[0]!;
        await new PostgresAuditEventWriter(client,tenantId).append({ actorId,action,resourceType:'purchase_order',resourceId:id,
          details:{ orderNumber:saved.orderNumber,supplierId,warehouseId,warehouseCode:saved.warehouseCode,previousVersion:order?.version ?? null,
            ...('reorderApproval' in input && input.reorderApproval ? {reorderApproval:input.reorderApproval} : {}),
            version:saved.version,previousStatus:order?.status ?? null,status,lines:saved.lines.map(l => ({ sku:l.sku,quantity:l.ordered })) } });
        return saved;
      });
  }
  cancelPurchaseOrder(context:Context,purchaseOrderId:string,expectedVersion:number) {
    const { tenantId,actorId } = context, action = 'procurement.purchase_order.cancel';
    return this.change<PurchaseOrder>(context,action,{ purchaseOrderId,expectedVersion },purchaseOrderId,undefined,async (client,order) => {
      checkOpen(order!,expectedVersion);
      await client.query(`UPDATE public.purchase_orders SET status='cancelled',version=version+1,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND id=$2`,[tenantId,purchaseOrderId]);
      await new PostgresAuditEventWriter(client,tenantId).append({ actorId,action,resourceType:'purchase_order',resourceId:purchaseOrderId,
        details:{ orderNumber:order!.order_number,previousStatus:order!.status,previousVersion:expectedVersion,version:expectedVersion+1 } });
      return (await readOrders(client,tenantId,purchaseOrderId)).orders[0]!;
    });
  }

  receivePurchaseOrderLine(context:Context,input:PurchaseOrderReceiptInput) {
    const { tenantId,actorId } = context, { purchaseOrderId,lineId } = input;
    return this.change<PurchaseOrderReceiptResult>(context,'procurement.purchase_order.receive',input,purchaseOrderId,undefined,async (client,order) => {
      checkOpen(order!);
      const [line] = await rows<Line>(client,`SELECT * FROM public.purchase_order_lines
        WHERE tenant_id=$1 AND purchase_order_id=$2 AND id=$3 FOR UPDATE`,[tenantId,purchaseOrderId,lineId]);
      if (!line) throw new DomainError('PURCHASE_ORDER_LINE_NOT_FOUND','Line does not belong to this order.',404);
      const ordered = Number(line.ordered_milli), received = Number(line.received_milli)+parseQuantity(input.quantity);
      if (received>ordered) throw new DomainError('RECEIPT_EXCEEDS_ORDERED','Receipt exceeds the outstanding quantity.',409);
      const [product] = await rows<Product>(client,'SELECT * FROM public.products WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenantId,line.product_id]);
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND','The ordered product is no longer available.',409);
      const destination = await receivingLocation(client,tenantId,input.locationId);
      if (destination.warehouse_id!==order!.warehouse_id) throw new DomainError('PURCHASE_ORDER_WAREHOUSE_MISMATCH','Receive into the assigned warehouse.',409);
      const orderNumber = order!.order_number;
      const { receipt, barcode, locationScanCode, lotId, lotCode, expiryDate, amount } = await receiveSupplierStock(
        client,context,product,destination,{ ...input,reason:'Purchase order receipt '+orderNumber },orderNumber+'/'+line.line_number);
      const receiptLineId = randomUUID();
      await client.query(`INSERT INTO public.purchase_receipt_lines
        (tenant_id,id,purchase_order_id,purchase_order_line_id,product_id,inventory_movement_id,quality_inspection_id,lot_id,location_id,quantity_milli,actor_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [tenantId,receiptLineId,purchaseOrderId,lineId,product.id,receipt.movementId,receipt.qualityInspectionId,lotId,destination.id,amount,actorId]);
      await client.query('UPDATE public.purchase_order_lines SET received_milli=$3 WHERE tenant_id=$1 AND id=$2',[tenantId,lineId,received]);
      const open = await rows(client,`SELECT id FROM public.purchase_order_lines
        WHERE tenant_id=$1 AND purchase_order_id=$2 AND received_milli<ordered_milli LIMIT 1`,[tenantId,purchaseOrderId]);
      const purchaseOrderStatus = open.length ? 'partially_received' : 'received';
      await client.query(`UPDATE public.purchase_orders SET status=$3,version=version+1,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND id=$2`,[tenantId,purchaseOrderId,purchaseOrderStatus]);
      const quantity = formatQuantity(amount);
      await new PostgresAuditEventWriter(client,tenantId).append({ actorId,action:'inventory.receipt.post',
        resourceType:'purchase_order_receipt',resourceId:receiptLineId,details:{ orderNumber,lineNumber:line.line_number,sku:product.sku,
          barcode,location:destination.code,locationScanCode,lotCode,expiryDate,quantity,qualityInspectionId:receipt.qualityInspectionId,qualityStatus:'pending' } });
      return { ...receipt,receiptLineId,purchaseOrderId,orderNumber,lineId,sku:product.sku,location:destination.code,lotId,lotCode,expiryDate,
        quantity,received:formatQuantity(received),outstanding:formatQuantity(ordered-received),purchaseOrderStatus };
    });
  }
}
