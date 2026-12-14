import {useEffect,useRef,useState} from 'react';
import {get} from './api.ts';
import type {Locale} from './i18n.ts';
import './brain-history.css';

type Item={id:string;author:string;username:string;model:string;provider:string;startedAt:string;expiresAt:string;outcome:'started'|'answered'|'failed'};
type Detail={prompt:string;answer:string|null};

export function BrainHistory({locale}:{locale:Locale}){
  const dialog=useRef<HTMLDialogElement>(null);
  const t=(de:string,en:string)=>locale==='de'?de:en;
  const title=t('Externe KI-Anfragen','External AI requests');
  const [offset,setOffset]=useState(0);
  const [open,setOpen]=useState(false);
  const [revision,setRevision]=useState(0);
  const [items,setItems]=useState<Item[]>([]);
  const [selected,select]=useState<Item>();
  const [detail,setDetail]=useState<Detail>();
  const [failed,setFailed]=useState(false);
  const [loading,setLoading]=useState(false);
  const format=(iso:string)=>new Date(iso).toLocaleString(locale);
  const outcomes={started:t('Gestartet','Started'),answered:t('Beantwortet','Answered'),failed:t('Fehlgeschlagen','Failed')};

  function load(start:number){
    select(undefined);setDetail(undefined);setItems([]);setOffset(start);setRevision(n=>n+1);
  }
  useEffect(()=>{
    if(!open)return;
    const c=new AbortController();
    setFailed(false);setLoading(true);
    get<{items:Item[]}>('/brain/history?offset='+offset,c.signal)
      .then(result=>{if(!c.signal.aborted)setItems(result.items);})
      .catch(()=>{if(!c.signal.aborted)setFailed(true);})
      .finally(()=>{if(!c.signal.aborted)setLoading(false);});
    return ()=>c.abort();
  },[open,revision,offset]);

  useEffect(()=>{
    if(!open||!selected)return;
    const c=new AbortController();
    setFailed(false);setLoading(true);
    get<Detail>('/brain/history/'+selected.id,c.signal)
      .then(result=>{if(!c.signal.aborted)setDetail(result);})
      .catch(()=>{if(!c.signal.aborted)setFailed(true);})
      .finally(()=>{if(!c.signal.aborted)setLoading(false);});
    const timeout=setTimeout(()=>{select(undefined);setDetail(undefined);setLoading(false);},
      Math.min(60000,Math.max(0,Date.parse(selected.expiresAt)-Date.now())));
    return ()=>{clearTimeout(timeout);c.abort();};
  },[open,selected]);

  return <>
    <button type="button" className="button button-secondary history-open" onClick={()=>{load(0);setOpen(true);dialog.current?.showModal();}}>{title}</button>
    <dialog ref={dialog} className="history-dialog" aria-label={title} onClose={()=>{setOpen(false);setItems([]);select(undefined);setDetail(undefined);}}>
      <header><h2>{title}</h2><button className="button button-secondary" type="button" onClick={()=>dialog.current?.close()}>{t('Schließen','Close')}</button></header>
      <p>{t('Jeder Zugriff wird protokolliert. Geöffnete Inhalte werden nach einer Minute ausgeblendet.',
        'Each access is logged. Opened content is hidden after one minute.')}</p>
      {failed&&<p role="alert">{t('Eintrag nicht verfügbar.','Entry unavailable.')}</p>}
      {loading&&<p role="status">{t('Wird geladen …','Loading …')}</p>}
      {selected?<article>
        <strong>{selected.author} (@{selected.username})</strong>
        <p>{format(selected.startedAt)} · {selected.provider} · {selected.model}</p>
        <small>{t('Löschfrist','Expires')} · {format(selected.expiresAt)}</small>
        {detail&&<dl>
          <dt>{t('Anfrage','Prompt')}</dt><dd dir="auto">{detail.prompt}</dd>
          <dt>{t('Antwort','Response')}</dt><dd dir="auto">{detail.answer??outcomes[selected.outcome]}</dd>
        </dl>}
        <button type="button" className="button button-secondary" onClick={()=>{setLoading(false);select(undefined);setDetail(undefined);setFailed(false);}}>{t('Zurück','Back')}</button>
      </article>:<>
        {!items.length&&!loading&&!failed&&<p>{t('Keine Einträge auf dieser Seite.','No entries on this page.')}</p>}
        {items.map(item=><article key={item.id}>
          <strong>{item.author} (@{item.username})</strong>
          <p>{format(item.startedAt)} · {item.provider} · {item.model} · {outcomes[item.outcome]}</p>
          <button type="button" className="button button-secondary" onClick={()=>select(item)}>{t('Inhalt öffnen','Open content')}</button>
        </article>)}
        {offset>0&&<button type="button" className="button button-secondary" onClick={()=>load(offset-25)}>{t('Vorherige','Previous')}</button>}
        <button type="button" className="button button-secondary" onClick={()=>load(0)}>{t('Aktualisieren','Refresh')}</button>
        {items.length===25&&<button type="button" className="button button-secondary" onClick={()=>load(offset+25)}>{t('Weitere','Next')}</button>}
      </>}
    </dialog>
  </>;
}
