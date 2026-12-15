import {parseQuantity} from '@squirrel/domain';
import type {InventoryRow} from './api.ts';

type Position = Pick<InventoryRow,'productId'|'available'|'reorderPoint'|'safetyStock'>;

// Pass the complete authorized inventory before applying table filters or pagination.
// The API has already deducted reservations, blocked locations and unavailable lots.
export function lowStockProducts(inventory:readonly Position[]) {
  const remaining=new Map<string,number>();
  const milli=(value:string)=>parseQuantity(value,{allowZero:true});
  for(const row of inventory){
    const target=remaining.get(row.productId) ?? milli(row.reorderPoint)+milli(row.safetyStock??'0');
    // A balance can include many receipts and exceed the single-entry quantity limit.
    // Once above target, no further nonnegative balance can make this product low.
    if(target>=0)remaining.set(row.productId,target-Math.round(Number(row.available)*1000));
  }
  const low=new Set<string>();
  for(const [id,shortfall] of remaining)if(shortfall>=0)low.add(id);
  return low;
}
