import { DomainError } from '@squirrel/domain';
import { handlingCodes, handlingFor, markerFlags, type MarkerUpdate, type HandlingCode, type HandlingDraft } from '../../../packages/domain/src/handling.ts';
import type {InventoryReadRow} from './inventory-read-repository.ts';

export function markerDraft(rows:InventoryReadRow[],args:Record<string,unknown>):HandlingDraft{
  const matches=rows.filter(row=>row.sku===args.sku);
  const product=matches[0];
  if(!product || matches.some(r=>r.productId!==product.productId))
    throw new DomainError('HANDLING_TARGET_NOT_FOUND','Check the exact product SKU.',404);
  const lots=new Map<string,InventoryReadRow>();
  if(args.target==='lot'){
    for(const row of matches){
      for(const lot of row.lots as InventoryReadRow[]){
        if(lot.lotCode===args.lotCode)lots.set(String(lot.id),lot);
      }
    }
    if(lots.size!==1)throw new DomainError('HANDLING_TARGET_NOT_FOUND','Check the exact lot code for this SKU.',404);
  }
  const lot=lots.values().next().value;
  const target=lot??product;
  const current=target.markers as HandlingCode[];
  const next=handlingCodes.filter(code=>code===args.marker?args.action==='add':current.includes(code));
  if(next.length===current.length)throw new DomainError('HANDLING_UNCHANGED','This marker already has the requested state.',409);
  return {kind:'catalog.handling',sku:String(product.sku),productName:String(product.productName),
    productId:String(product.productId),...(lot?{lotCode:String(lot.lotCode),lotId:String(lot.id)}:{}),
    expectedVersion:Number(target.markerVersion),current,markers:next};
}

export function changeHandling(current:Record<string,unknown>|undefined, input:MarkerUpdate) {
  if (!current) throw new DomainError('HANDLING_TARGET_NOT_FOUND','Product or lot was not found.',404);
  const before=handlingFor(current);
  const flags=markerFlags(input.markers);
  if (before.markerVersion!==input.markerVersion) {
    throw new DomainError('CATALOG_VERSION_CONFLICT','Markers changed. Reload before saving.',409);
  }
  const changed=flags!==Number(current.handling_flags);
  const after=handlingFor({handling_flags:flags,handling_version:before.markerVersion+Number(changed)});
  return {before,after,flags,changed};
}
