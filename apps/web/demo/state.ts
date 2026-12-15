import { products, opening } from '../../../packages/db/src/sample-stock.ts';
import {productNameKey} from '../../../packages/domain/src/product-name.ts';

export const bins = ['A-01-01','A-02-01'] as const;
type Line = { sku:string; bin:number; qty:number };
type Order = Line & { customer:string; shipped:boolean };
export type Action = CatalogAction | {kind:'namePolicy';allowDuplicates:boolean}
  | { kind:'create'; sku:string; name:string } | ({kind:'receive'|'transfer'} & Line)
  | ({kind:'reserve'; customer:string} & Line) | {kind:'ship'; index:number};
export type Stock = { sku:string; name:string; balances:number[]; archived?:boolean };
export type DemoRole='admin'|'operator';
export type CatalogAction = {kind:'archive'|'reactivate';sku:string} | {kind:'rename';sku:string;name:string};
export type Workspace = { stock:Stock[]; orders:Order[]; allowDuplicates:boolean };
export function initial():Workspace {
  return {
    allowDuplicates:true,
    stock:products.map(p=>({sku:p.sku,name:p.name,balances:['loc-a01','loc-a02'].map(loc=>
      opening.find(([id,site])=>id===p.id && site===loc)![2]/1000)})),
    orders:[{sku:'MOSS-001',bin:1,qty:3,customer:'Fern & Finch Studio',shipped:false}]
  };
}
export function reserved(state:Workspace,sku:string,bin:number) {
  return state.orders.reduce((n,o)=>n+(!o.shipped && o.sku===sku && o.bin===bin ? o.qty : 0),0);
}
function label(value:string) {
  return typeof value==='string' && value.trim().length>0 && value.length<=70;
}

// The same checks apply to form submissions and replayed tab data.
export function apply(state:Workspace,action:Action,role:DemoRole='admin'):Workspace {
  const next=structuredClone(state);
  if(role!=='admin' && ['create','archive','reactivate','rename','namePolicy'].includes(action.kind)) throw Error('permission');
  if(action.kind==='namePolicy'){
    if(typeof action.allowDuplicates!=='boolean')throw Error('policy');
    next.allowDuplicates=action.allowDuplicates;
    return next;
  }
  if(!state.allowDuplicates && (action.kind==='create'||action.kind==='rename')){
    if(!label(action.name))throw Error('name');
    const key=productNameKey(action.name);
    const changed=action.kind==='create'||!state.stock.some(p=>p.sku===action.sku && productNameKey(p.name)===key);
    if(changed && state.stock.some(p=>productNameKey(p.name)===key))throw Error('duplicate name');
  }
  if(action.kind==='archive'||action.kind==='reactivate'||action.kind==='rename'){
    const item=next.stock.find(p=>p.sku===action.sku);
    if(!item) throw Error('sku');
    if(action.kind==='rename'){
      if(item.archived || !label(action.name)) throw Error('name');
      item.name=action.name.trim();
    }else{
      if(!!item.archived===(action.kind==='archive') || item.balances.some(n=>n!==0)) throw Error('stock');
      item.archived=action.kind==='archive';
    }
    return next;
  }
  if(action.kind==='create'){
    if(typeof action.sku!=='string' || !/^[A-Z0-9][A-Z0-9._-]{0,31}$/.test(action.sku) ||
      !label(action.name) || next.stock.some(p=>p.sku===action.sku)) throw Error('sku');
    next.stock.push({sku:action.sku,name:action.name,balances:[0,0]});
    return next;
  }
  if(action.kind==='ship'){
    const order=next.orders[action.index];
    if(!Number.isSafeInteger(action.index) || !order || order.shipped) throw Error('order');
    const item=next.stock.find(p=>p.sku===order.sku)!;
    item.balances[order.bin]=item.balances[order.bin]!-order.qty;
    order.shipped=true;
    return next;
  }
  if(!('bin' in action)) throw Error('input');
  const {sku,bin,qty}=action;
  const item=next.stock.find(p=>p.sku===sku);
  if(!item || item.archived || (bin!==0 && bin!==1) || !Number.isSafeInteger(qty) || qty<1 || qty>99999) throw Error('input');
  const current=item.balances[bin]!;
  if(action.kind==='receive') item.balances[bin]=current+qty;
  else {
    if(qty>current-reserved(state,sku,bin)) throw Error('available');
    if(action.kind==='transfer'){
      item.balances[bin]=current-qty;
      item.balances[1-bin]=item.balances[1-bin]!+qty;
    } else if(action.kind==='reserve' && label(action.customer)){
      next.orders.push({sku,bin,qty,customer:action.customer,shipped:false});
    } else throw Error('input');
  }
  return next;
}
export const cacheKey='squirrel.preview.actions.v1';
export function restore(raw:string|null) {
  const actions:Action[]=JSON.parse(raw ?? '[]');
  if(!Array.isArray(actions) || actions.length>500) throw Error('limit');
  return {actions,state:actions.reduce((state,action)=>apply(state,action),initial())};
}

// Purge the creation and edit records as well. Never renumber order references.
export function purge(actions:Action[],sku:string,confirmation:string,role:DemoRole){
  if(role!=='admin'||confirmation!==sku) throw Error('permission');
  const {state}=restore(JSON.stringify(actions));
  const item=state.stock.find(p=>p.sku===sku);
  if(!item?.archived || item.balances.some(Boolean) || state.orders.some(o=>o.sku===sku) ||
    !actions.some(a=>a.kind==='create' && a.sku===sku)) throw Error('history');
  return restore(JSON.stringify(actions.filter(a=>!('sku' in a) || a.sku!==sku)));
}
