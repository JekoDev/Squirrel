import {DomainError} from '@squirrel/domain';
import {productNameKey,type ProductNamePolicy} from '../../../packages/domain/src/product-name.ts';

export function readNamePolicy(row:Record<string,unknown>|undefined):ProductNamePolicy {
  return {allowDuplicates:!row || row.allow_duplicates===true || row.allow_duplicates===1,
    revision:String(row?.revision??'initial')};
}

export function checkProductName(name:string,products:Iterable<Record<string,unknown>>){
  const key=productNameKey(name);
  for(const product of products)if(productNameKey(String(product.name))===key)
    throw new DomainError('PRODUCT_NAME_EXISTS','Another product already has this name. Choose a different name.',409);
}

export function importNameCheck(existing:Iterable<Record<string,unknown>>){
  const names=new Set<string>();
  for(const row of existing)names.add(productNameKey(String(row.name)));
  const first=new Map<string,number>();
  return (name:string,line:number)=>{
    const key=productNameKey(name);
    if(names.has(key))return 'name: already exists in the catalog.';
    if(first.has(key))return 'name: duplicates row '+first.get(key)+'.';
    first.set(key,line);
    return null;
  };
}
