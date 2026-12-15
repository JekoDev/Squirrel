import {useEffect,useState} from 'react';
import {get,type QualityInspection,type PutawayTask} from './api.ts';
import type {Locale} from './i18n.ts';

type Page<T>={items:T[];page:number;hasMore:boolean};
type Filter={page:number;lotCode:string;openOnly:boolean};

export function useReceivingPage<T extends QualityInspection|PutawayTask>(
  path:'quality-inspections'|'putaway-tasks',recent:T[],locale:Locale,
){
  const de=locale==='de';
  const quality=path==='quality-inspections';
  const [draft,setDraft]=useState('');
  const [filter,setFilter]=useState<Filter>({page:1,lotCode:'',openOnly:!quality});
  const [loaded,setLoaded]=useState<{source:T[];filter:Filter;result:Page<T>|null}>();
  // The initial snapshot is complete only below the API's 100-row cap.
  const remote=recent.length>=100;
  useEffect(()=>{
    if(!remote)return;
    const controller=new AbortController();
    const params=new URLSearchParams({page:String(filter.page),openOnly:String(filter.openOnly)});
    if(filter.lotCode)params.set('lotCode',filter.lotCode);
    void get<Page<T>>('/'+path+'?'+params,controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      if(filter.page>1&&!result.items.length)setFilter({...filter,page:1});
      else setLoaded({source:recent,filter,result});
    }).catch(()=>{
      if(!controller.signal.aborted)setLoaded({source:recent,filter,result:null});
    });
    return ()=>controller.abort();
  },[recent,filter,path,remote]);

  const local=remote?[]:recent.filter(row=>{
    if(filter.lotCode && row.lotCode!==filter.lotCode)return false;
    if(!filter.openOnly)return true;
    return 'pending' in row ? Number(row.pending)>0||Number(row.held)>0||Number(row.rejectedRemaining)>0 : row.status==='open';
  });
  const page=remote?filter.page:Math.min(filter.page,Math.max(1,Math.ceil(local.length/25)));
  const result=remote
    ? loaded?.source===recent && loaded.filter===filter ? loaded.result : undefined
    : {items:local.slice((page-1)*25,page*25),hasMore:local.length>page*25};
  const change=(lotCode:string,openOnly=filter.openOnly)=>setFilter({page:1,lotCode,openOnly});
  const controls=<div className="receiving-pages">
    <form onSubmit={event=>{event.preventDefault();change(draft.trim());}}>
      <label>{de?'Genaue Chargennummer':'Exact lot code'}
        <input type="search" maxLength={100} value={draft} onChange={event=>setDraft(event.target.value)}/>
      </label>
      <button type="submit" className="button button-secondary">{de?'Suchen':'Search'}</button>
      {quality && <label><input type="checkbox" checked={filter.openOnly}
        onChange={event=>change(filter.lotCode,event.target.checked)}/>{de?'Nur offene':'Open only'}</label>}
      {(filter.lotCode||draft) && <button type="button" className="text-button"
        onClick={()=>{setDraft('');change('');}}>{de?'Alle Chargen':'All lots'}</button>}
    </form>
    {filter.lotCode && <strong>{de?'Charge':'Lot'} · <bdi>{filter.lotCode}</bdi></strong>}
    {result===null?<div role="alert">{de?'Laden fehlgeschlagen.':'Load failed.'}
      <button className="text-button" type="button" onClick={()=>setFilter({...filter})}>{de?'Erneut versuchen':'Retry'}</button></div>
      :!result?<span role="status">{de?'Lädt …':'Loading…'}</span>
      :!result.items.length?<span role="status">{de?'Keine Treffer.':'No matches.'}</span>
      :(page>1||result.hasMore)&&<div className="receiving-pager">
        <button className="button button-secondary" type="button" disabled={page===1}
          onClick={()=>setFilter({...filter,page:page-1})}>{de?'Zurück':'Previous'}</button>
        <span role="status">{de?'Seite':'Page'} {page}</span>
        <button className="button button-secondary" type="button" disabled={!result.hasMore}
          onClick={()=>setFilter({...filter,page:page+1})}>{de?'Weiter':'Next'}</button>
      </div>}
  </div>;
  return {controls,items:result?.items??[]};
}
