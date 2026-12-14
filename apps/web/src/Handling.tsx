import React,{useState} from 'react';
import {handlingCodes,type Handling,type HandlingCode} from '../../../packages/domain/src/handling.ts';
import {put,type InventoryRow} from './api.ts';
import type {Locale} from './i18n.ts';

const labels={
  fragile:{en:'Fragile',de:'Zerbrechlich'},
  corrosive:{en:'Corrosive',de:'Ätzend'},
  radioactive:{en:'Radioactive',de:'Radioaktiv'},
};
const glyphs={
  fragile:<path d="M5 3h14l-1 7a6 6 0 0 1-12 0L5 3Zm7 13v5m-4 0h8M13 3l-3 5h4l-3 5"/>,
  corrosive:<path d="M3 19h18M4 4l12 5-2 4-10-4a2.7 2.7 0 0 1 0-5ZM17 7l-4 8m5-3 1 2a1 1 0 1 1-2 0zM5 16h6"/>,
  radioactive:<g fill="currentColor" stroke="none"><circle cx="12" cy="12" r="2"/><path d="M2 12a10 10 0 0 1 5-8.66l3 5.2A4 4 0 0 0 8 12Zm20 0a10 10 0 0 0-5-8.66l-3 5.2A4 4 0 0 1 16 12ZM7 20.66a10 10 0 0 0 10 0l-3-5.2a4 4 0 0 1-4 0Z"/></g>
};
export function Markers({markers,locale}:{markers?:HandlingCode[];locale:Locale}) {
  if(!markers?.length) return null;
  return <span className="handling-list">{markers.map(code=><span key={code} className={'handling-tag '+code}>
    <svg aria-hidden="true" viewBox="0 0 24 24">{glyphs[code]}</svg>{labels[code][locale]}
  </span>)}</span>;
}
export function PickMarkers({inventory,sku,site,lots,locale}:{
  inventory:InventoryRow[];sku:string;site:string;lots:readonly string[];locale:Locale;
}){
  const rows=inventory.filter(r=>r.sku===sku && r.warehouseId===site);
  const batches=new Map(rows.flatMap(r=>r.lots).filter(l=>lots.includes(l.lotCode) && l.markers?.length).map(l=>[l.id,l]));
  return <div className="pick-handling">
    <Markers locale={locale} markers={rows[0]?.markers??[]}/>
    {[...batches.values()].map(l=><div key={l.id}>{l.lotCode} <Markers locale={locale} markers={l.markers}/></div>)}
  </div>;
}

export function matchesHandling(row:InventoryRow,code:string) {
  return !code || [row,...row.lots].some(target=>target.markers?.some(marker=>marker===code));
}
type Save=(action:()=>Promise<unknown>,message:string)=>Promise<boolean>;
export function HandlingToolbar({inventory,editable,filter,onFilter,locale,save}:{
  inventory:InventoryRow[];editable:boolean;filter:string;onFilter:(code:string)=>void;locale:Locale;save:Save;
}){
  const [sku,setSku]=useState('');
  const [lotId,setLotId]=useState('');
  const de=locale==='de';
  const products=[...new Map(inventory.map(r=>[r.sku,r])).values()];
  const product=products.find(p=>p.sku===sku);
  const lots=[...new Map(inventory.filter(r=>r.productId===product?.productId).flatMap(r=>r.lots).map(l=>[l.id,l])).values()];
  const target=lotId?lots.find(l=>l.id===lotId):product;
  return <div className="handling-tools">
    <label>{de?'Kennzeichnung':'Handling marker'}
      <select value={filter} onChange={e=>onFilter(e.target.value)}>
        <option value="">{de?'Alle Kennzeichnungen':'All markers'}</option>
        {handlingCodes.map(code=><option key={code} value={code}>{labels[code][locale]}</option>)}
      </select>
    </label>
    {editable && <details>
      <summary>{de?'Kennzeichnungen bearbeiten':'Edit markers'}</summary>
      <p>{de?'Änderungen gelten lagerübergreifend. Artikelmarker gelten zusätzlich zu Chargenmarkern.':'Changes apply across warehouses. Product markers apply alongside lot markers.'}</p>
      <label>{de?'Artikel':'Product'}
        <select value={sku} onChange={e=>{setSku(e.target.value);setLotId('');}}>
          <option value="">—</option>
          {products.map(p=><option key={p.productId} value={p.sku}>{p.sku} · {p.productName}</option>)}
        </select>
      </label>
      {product && <label>{de?'Geltungsbereich':'Scope'}
        <select value={lotId} onChange={e=>setLotId(e.target.value)}>
          <option value="">{de?'Gesamter Artikel':'Entire product'}</option>
          {lots.map(l=><option key={l.id} value={l.id}>{de?'Charge':'Lot'} · {l.lotCode}</option>)}
        </select>
      </label>}
      {product && target && <Editor key={JSON.stringify([sku,lotId,target.markerVersion])} product={product.productId} lotId={lotId}
        locale={locale} target={target} save={save}/>}
    </details>}
  </div>;
}
function Editor({product,lotId,locale,target,save}:{product:string;lotId:string;locale:Locale;target:Handling;save:Save}){
  const [markers,setMarkers]=useState(target.markers);
  const [busy,setBusy]=useState(false);
  const de=locale==='de';
  return <form onSubmit={async e=>{
    e.preventDefault();
    if(busy) return;
    setBusy(true);
    try {
      await save(()=>put('/products/'+encodeURIComponent(product)+'/handling',{
        markerVersion:target.markerVersion,markers,...(lotId?{lotId}:{})
      }),de?'Kennzeichnungen gespeichert':'Markers saved');
    } finally {setBusy(false);}
  }}>
    {handlingCodes.map(code=><label key={code}>
      <input type="checkbox" value={code} checked={markers.includes(code)} onChange={e=>
        setMarkers(e.target.checked?[...markers,code]:markers.filter(c=>c!==code))}/>
      <Markers markers={[code]} locale={locale}/>
    </label>)}
    <button className="button button-primary" disabled={busy || handlingCodes.every(c=>markers.includes(c)===target.markers.includes(c))}>
      {de?'Kennzeichnungen speichern':'Save markers'}</button>
  </form>;
}
