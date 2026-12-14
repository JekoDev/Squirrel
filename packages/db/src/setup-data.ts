import { randomUUID } from 'node:crypto';

import { products, opening } from './sample-stock.ts';
export { products, opening };

// Only these static tables and fields participate. All data is bound separately.
// The SQLite demo keeps its historical IDs for clients referencing the fixtures.
export function setupRows(tenantId: string, actorId: string, time: string, localDemo: boolean) {
  const ids = new Map<string,string>();
  const id = (key: string) => {
    if (localDemo) return key;
    if (!ids.has(key)) ids.set(key, randomUUID());
    return ids.get(key)!;
  };
  const rows: { table: string; fields: string[]; values: (string | number)[] }[] = [];
  function add(table:string, fields:string, ...values:(string|number)[]) {
    rows.push({table, fields:['tenant_id', ...fields.split(' ')], values:[tenantId, ...values]});
  }
  const main = id('warehouse-main');
  add('warehouses','id code name timezone',main,'WH-MAIN','Berlin Distribution Center','Europe/Berlin');
  for (const [key,code,name,kind] of [
    ['loc-receiving','RCV-01','Receiving Dock','receiving'],
    ['loc-a01','A-01-01','Aisle A · Rack 01','storage'],
    ['loc-a02','A-02-01','Aisle A · Rack 02','pick-face'],
    ['loc-quarantine','QA-01','Quality Hold','quarantine'],
    ['loc-shipping','SHP-01','Dispatch Staging','shipping'],
  ] as const) add('locations','id warehouse_id code name kind',id(key),main,code,name,kind);

  const lot = (key:string) => id('legacy-'+tenantId+'-'+key);
  for (const product of products) {
    add('products','id sku name category uom reorder_point_milli',id(product.id),product.sku,product.name,product.category,product.uom,product.point);
    add('lots','id product_id lot_code created_at',lot(product.id),id(product.id),'LEGACY-UNTRACKED',time);
  }
  for (const [product,location,qty] of opening) {
    const reserved = product === 'product-moss' && location === 'loc-a02' ? 3000 : 0;
    const balances = [id(product),id(location),qty,reserved,reserved ? 2 : 1,time] as const;
    const fields = 'product_id location_id on_hand_milli reserved_milli version updated_at';
    add('stock_balances',fields,...balances);
    add('lot_balances','lot_id '+fields,lot(product),...balances);
    const movement = id('seed-'+product+'-'+location);
    add('inventory_movements','id kind product_id lot_id destination_location_id quantity_milli reason reference actor_id idempotency_key created_at',
      movement,'opening_balance',id(product),lot(product),id(location),qty,'Demo opening stock','DEMO-SEED',actorId,movement,time);
  }
  const customer = randomUUID();
  const customerName = 'Fern & Finch Studio';
  add('customers','id name name_key created_by created_at updated_at',customer,customerName,customerName.toLowerCase(),actorId,time,time);
  const order = id('order-demo-001');
  const line = id('line-demo-001');
  add('orders','id warehouse_id customer_id order_number customer_name status created_at',order,main,customer,'SO-10428',customerName,'reserved',time);
  add('order_lines','id order_id product_id requested_milli shipped_milli',line,order,id('product-moss'),3000,0);
  add('reservations','id order_line_id product_id lot_id location_id quantity_milli status created_at',
    id('reservation-demo-001'),line,id('product-moss'),lot('product-moss'),id('loc-a02'),3000,'active',time);
  add('order_pick_tasks','id order_id status created_at updated_at',randomUUID(),order,'open',time,time);
  return rows;
}
