import {useState} from 'react';
import {put,type ContextNote,type InventoryRow} from './api.ts';
import type {Locale} from './i18n.ts';
import './context-notes.css';

export type NoteActions={
  shared:boolean;
  location:(warehouse:string)=>boolean;
  save:(action:()=>Promise<unknown>,message:string)=>Promise<boolean>;
};
type Entry={target:'product'|'location'|'lot';id:string;title:string;note:ContextNote|undefined;editable:boolean};
export function ContextNotes({row,locale,actions}:{row:InventoryRow;locale:Locale;actions:NoteActions|undefined}){
  const de=locale==='de';
  const shared=!!actions?.shared;
  const items:Entry[]=[
    {target:'product',id:row.productId,title:(de?'Artikel ':'Product ')+row.sku,note:row.productNote,editable:shared},
    {target:'location',id:row.locationId,title:row.warehouseCode+' / '+row.locationCode,note:row.locationNote,editable:!!actions?.location(row.warehouseId)},
    ...row.lots.map(l=>({target:'lot' as const,id:l.id,title:(de?'Charge ':'Lot ')+l.lotCode,note:l.note,editable:shared}))
  ];
  const count=items.filter(e=>e.note?.text).length;
  const [opened,setOpened]=useState(false);
  if(!count&&!items.some(e=>e.editable))return null;
  return <details className="context-notes" onToggle={e=>{if(e.currentTarget.open)setOpened(true);}}>
    <summary>{de?'Notizen':'Notes'}{count?' · '+count:' +'}</summary>
    {opened && items.map(item=>(item.editable||item.note?.text) &&
      <NoteEntry key={item.target+':'+item.id} item={item} locale={locale} save={actions?.save}/>)}
  </details>;
}
function NoteEntry({item,locale,save}:{item:Entry;locale:Locale;save:NoteActions['save']|undefined}){
  const {target,id,title,note,editable}=item;
  const de=locale==='de';
  const [draft,setDraft]=useState<{version:number;text:string}>();
  const [busy,setBusy]=useState(false);
  const stale=draft && draft.version!==(note?.version??0);
  async function submit(){
    if(!draft||!save||busy||stale||!editable)return;
    setBusy(true);
    try{
      if(await save(()=>put('/inventory/note',{target,id,...draft}),de?'Notiz gespeichert':'Note saved')) setDraft(undefined);
    }finally{setBusy(false);}
  }
  return <div className="note-entry" data-target={target}>
    <strong>{title}</strong>
    {note && <><p dir="auto">{note.text||(de?'Entfernt':'Cleared')}</p>
      <small>{note.author} · {new Date(note.updatedAt).toLocaleString(locale)} · v{note.version}</small></>}
    {editable && (draft?<div>
      <label>{de?'Notiz':'Note'} · {target==='location'?(de?'Dieses Lager':'This warehouse'):(de?'Lagerübergreifend':'Across warehouses')}
        <textarea disabled={busy} maxLength={1000} rows={4} value={draft.text} onChange={e=>setDraft({...draft,text:e.target.value})}/>
      </label>
      {stale && <p role="alert">{de?'Geändert. Entwurf kopieren und neu öffnen.':'Changed. Copy your draft and reopen.'}</p>}
      <button type="button" className="button button-primary" disabled={busy||!!stale||draft.text.trim()===(note?.text??'')} onClick={submit}>
        {draft.text.trim()?(de?'Speichern':'Save'):(de?'Notiz entfernen':'Clear note')}</button>
      <button type="button" className="button button-secondary" disabled={busy} onClick={()=>setDraft(undefined)}>{de?'Abbrechen':'Cancel'}</button>
    </div>:<button type="button" className="button button-secondary" onClick={()=>setDraft({text:note?.text??'',version:note?.version??0})}>
      {note?.text?(de?'Bearbeiten':'Edit'):(de?'Hinzufügen':'Add')}</button>)}
  </div>;
}
