import { randomUUID } from 'node:crypto';
import type { PostgresQueryClient as Client } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import { requestHash, type InventoryMutationContext as Context } from './inventory-mutation-repository.ts';
import { checkCapacity } from './postgres-receipts.ts';

type Item = { product_id: string; lot_id: string; unit_volume_cm3: string | null };
export type Location = { id: string; code: string; kind: string; warehouse_id: string; warehouse_code: string; capacity_cm3: string | null };

async function rows<T>(client: Client, sql: string, values: unknown[]) {
  return (await client.query(sql, values) as { rows: T[] }).rows;
}

export async function locations(client: Client, tenant: string, source: string, destination?: string) {
  const sites = await rows<Location>(client,`SELECT id,code,kind,warehouse_id,capacity_cm3,
      (SELECT w.code FROM public.warehouses w WHERE w.tenant_id=l.tenant_id AND w.id=l.warehouse_id) AS warehouse_code FROM public.locations l
    WHERE tenant_id=$1 AND id IN ($2,$3) AND active AND NOT EXISTS
      (SELECT 1 FROM public.locations c WHERE c.tenant_id=l.tenant_id AND c.parent_id=l.id) ORDER BY id FOR UPDATE`,
  [tenant,source,destination ?? null]);
  return (id: string, kinds: string[]) => {
    const site = sites.find(l => l.id === id);
    if (!site) throw new DomainError('LOCATION_NOT_FOUND','Choose an active leaf location.',404);
    if (!kinds.includes(site.kind)) throw new DomainError('LOCATION_NOT_ALLOWED','Choose a suitable location.',400);
    return site;
  };
}

export async function move(client: Client, context: Context, item: Item, source: Location, target: Location | null,
  quantity: number, units: string[], reason: string, reference: string | null) {
  const { tenantId,actorId,idempotencyKey } = context;
  if (target && target.capacity_cm3 !== null && item.unit_volume_cm3 === null) {
    throw new DomainError('PRODUCT_VOLUME_REQUIRED','Set the unit volume for this product.',409);
  }
  if (units.length) {
    const present = await rows(client,`SELECT s.id FROM public.serial_units s WHERE s.tenant_id=$1 AND s.id=ANY($2::text[])
      AND s.lot_id=$3 AND (SELECT m.destination_location_id FROM public.movement_serial_units u
        JOIN public.inventory_movements m ON m.tenant_id=u.tenant_id AND m.id=u.movement_id
        WHERE u.tenant_id=s.tenant_id AND u.serial_unit_id=s.id ORDER BY m.created_at DESC,m.id DESC LIMIT 1)=$4`,
    [tenantId,units,item.lot_id,source.id]);
    if (present.length !== units.length) throw new DomainError('QUALITY_SERIAL_CHANGED','The selected serial stock moved.',409);
  }
  for (const table of ['stock_balances','lot_balances']) {
    const lot = table === 'lot_balances';
    const extra = lot ? [item.lot_id] : [];
    const changed = await rows(client,`UPDATE public.${table} SET on_hand_milli=on_hand_milli-$4,updated_at=clock_timestamp(),version=version+1
      WHERE tenant_id=$1 AND product_id=$2 AND location_id=$3 AND on_hand_milli-reserved_milli>=$4
      ${lot ? 'AND lot_id=$5' : ''} RETURNING version`,[tenantId,item.product_id,source.id,quantity,...extra]);
    if (!changed.length) throw new DomainError('INSUFFICIENT_AVAILABLE_STOCK','Not enough available stock.',409);
    if (target) await client.query(`INSERT INTO public.${table} AS b (tenant_id,product_id,location_id,on_hand_milli,updated_at${lot ? ',lot_id' : ''})
      VALUES ($1,$2,$3,$4,clock_timestamp()${lot ? ',$5' : ''}) ON CONFLICT (tenant_id,${lot ? 'lot_id' : 'product_id'},location_id)
      DO UPDATE SET on_hand_milli=b.on_hand_milli+$4,updated_at=clock_timestamp(),version=b.version+1`,
    [tenantId,item.product_id,target.id,quantity,...extra]);
  }
  if (target) await checkCapacity(client,tenantId,target);
  const id = randomUUID();
  await client.query(`INSERT INTO public.inventory_movements
    (tenant_id,id,kind,product_id,lot_id,source_location_id,destination_location_id,quantity_milli,reason,reference,actor_id,idempotency_key,created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,clock_timestamp())`,
  [tenantId,id,target ? 'transfer' : 'count_adjustment',item.product_id,item.lot_id,source.id,target?.id ?? null,quantity,
    reason,reference,actorId,requestHash({ movement: idempotencyKey, lotId: item.lot_id })]);
  if (units.length) await client.query(`INSERT INTO public.movement_serial_units (tenant_id,movement_id,serial_unit_id,created_at)
    SELECT $1,$2,id,clock_timestamp() FROM unnest($3::text[]) AS id`,[tenantId,id,units]);
  return id;
}
