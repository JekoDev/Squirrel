import {useEffect,useState} from 'react';
import {get,post} from './api.ts';
import type {Locale} from './i18n.ts';
import {Markers} from './Handling.tsx';
import type {HandlingCode} from '../../../packages/domain/src/handling.ts';

type Fields=Record<string,string|string[]|null>;
type Review={
  requestId:string; digest:string; expiresAt:string; canDecide:boolean;
  status:'awaiting_confirmation'|'processing'|'completed'|'rejected'|'failed';
  draft:{sku:string} & (
    {kind:'catalog.handling';productName:string;lotCode?:string;current:HandlingCode[];markers:HandlingCode[]} |
    {kind:'catalog.product_update';changes:Fields;current:Fields} |
    {kind:'catalog.internal_barcode';productName:string;internalBarcode:string} |
    {kind:'catalog.product_create';name:string;category:string;uom:string;trackingMode:string;tags?:string[];
      rotationPolicy:string;reorderPoint:string;safetyStock:string;maxStock?:string});
};
type Props={locale:Locale;onAction:(work:()=>Promise<unknown>,message:string)=>Promise<boolean>};

export function AgentReviews({locale,onAction}:Props){
  const [open,setOpen]=useState(false);
  const [items,setItems]=useState<Review[]>([]);
  const [revision,refresh]=useState(0);
  const [loading,setLoading]=useState(false);
  const [failed,setFailed]=useState(false);
  const [saving,setSaving]=useState(false);
  const [now,setNow]=useState(Date.now);
  const t=(en:string,de:string)=>locale==='de'?de:en;
  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    setLoading(true);
    setFailed(false);
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),1000);
    get<Review[]>('/agent/reviews',controller.signal).then(result=>{
      if(!controller.signal.aborted)setItems(result);
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true);})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>{controller.abort();clearInterval(timer);};
  },[open,revision]);
  async function decide(item:Review,decision:'approve'|'reject'){
    if(saving||!item.canDecide||Date.parse(item.expiresAt)<=Date.now())return;
    setSaving(true);
    try{
      await onAction(()=>post('/agent/decide',{requestId:item.requestId,digest:item.digest,decision}),
        decision==='approve'?t('Product saved.','Artikel gespeichert.'):t('Draft rejected.','Entwurf abgelehnt.'));
    }finally{setSaving(false);refresh(v=>v+1);}
  }
  const names:Record<string,string>={
    name:t('Product name','Artikelname'),category:t('Category','Kategorie'),uom:t('Unit','Einheit'),
    reorderPoint:t('Reorder point','Meldebestand'),maxStock:t('Maximum stock','Höchstbestand'),
    safetyStock:t('Safety stock','Sicherheitsbestand'),rotationPolicy:t('Rotation','Rotation'),
    trackingMode:t('Tracking','Bestandsverfolgung'),tags:t('Tags','Schlagwörter'),internalBarcode:t('Internal barcode','Interner Barcode')
  };
  const display=(v:Fields[string]|undefined)=>Array.isArray(v)?JSON.stringify(v):v??'—';
  const visible=items.filter(item=>item.status==='awaiting_confirmation'&&Date.parse(item.expiresAt)>now);
  return <details className="panel agent-reviews" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('Review agent drafts','Agentenentwürfe prüfen')}</summary>
    {open&&<>
      <p>{t('Verify each value. Approve only requests you initiated in another session of this account.',
        'Prüfe alle Angaben. Gib nur Entwürfe frei, die du selbst in einer anderen Sitzung dieses Kontos angefordert hast.')}</p>
      <button className="button button-secondary" disabled={saving||loading} onClick={()=>refresh(v=>v+1)}>
        {t('Refresh','Aktualisieren')}</button>
      {loading?<p role="status">{t('Loading…','Laden…')}</p>:failed?<p role="alert">{t('Could not load drafts.','Entwürfe konnten nicht geladen werden.')}</p>:
        !visible.length?<p>{t('No pending drafts.','Keine offenen Entwürfe.')}</p>:visible.map(item=>{
          const draft=item.draft;
          const before:Fields=draft.kind==='catalog.product_update'?draft.current:{};
          const after:Fields=draft.kind==='catalog.product_update'?draft.changes:draft.kind==='catalog.internal_barcode'?
            {internalBarcode:draft.internalBarcode}:Object.fromEntries(Object.entries(draft).filter(([key])=>Object.hasOwn(names,key)));
          return <article key={item.requestId}>
            <strong>{draft.kind==='catalog.handling'?t('Change handling markers','Kennzeichnungen ändern'):
              draft.kind==='catalog.product_create'?t('Create product','Artikel anlegen'):
              draft.kind==='catalog.internal_barcode'?t('Assign barcode','Barcode zuweisen'):t('Change product','Artikel ändern')} · {draft.sku}</strong>
            <p>{t('Expires in','Gültig für')} {Math.ceil((Date.parse(item.expiresAt)-now)/1000)} s · {item.requestId.slice(0,8)}</p>
            {draft.kind==='catalog.handling'?<>
              <p><bdi>{draft.productName}</bdi> · <strong>{draft.lotCode===undefined?t('Entire product','Gesamter Artikel'):
                <>{t('Lot','Charge')} <bdi>{draft.lotCode}</bdi></>}</strong></p>
              <dl>{[draft.current,draft.markers].map((codes,i)=><div key={i}>
                <dt>{i?t('After approval','Nach Freigabe'):t('At proposal','Beim Entwurf')}</dt>
                <dd>{codes.length?<Markers markers={codes} locale={locale}/>:t('None recorded','Keine hinterlegt')}</dd>
              </div>)}</dl>
            </>:<dl>{Object.entries(after).map(([field,value])=><div key={field}>
              <dt>{names[field]}</dt>
              <dd>{draft.kind==='catalog.product_update'&&<><bdi>{display(before[field])}</bdi> → </>}<bdi>{display(value)}</bdi></dd>
            </div>)}</dl>}
            {item.canDecide?<div className="agent-decisions">
              <button disabled={saving} className="button button-secondary" onClick={()=>void decide(item,'reject')}>{t('Reject','Ablehnen')}</button>
              <button disabled={saving} className="button button-primary" onClick={()=>void decide(item,'approve')}>{t('Approve and save','Freigeben und speichern')}</button>
            </div>:<p>{t('Sign in separately to review this draft.','Melde dich zur Freigabe in einer anderen Sitzung an.')}</p>}
          </article>;
        })}
    </>}
  </details>;
}
