import {useState} from 'react';
import {createPortal,flushSync} from 'react-dom';
import {get,post,type Order} from './api.ts';
import type {Locale} from './i18n.ts';
import type {Confirmation} from '../../api/src/order-confirmations.ts';
import {confirmationPages} from './confirmation-pages.ts';
import {rasterPdf,type Raster} from './raster-pdf.ts';
import './order-confirmation.css';

type Result={document:Confirmation|null};
export function OrderConfirmation({order,locale,editable}:{order:Order;locale:Locale;editable:boolean}){
  const [snapshot,setSnapshot]=useState<Confirmation|null>();
  const [pending,setPending]=useState(false);
  const [failed,setFailed]=useState(false);
  const [printPages,setPrintPages]=useState<Raster[]>([]);
  const t=(de:string,en:string)=>locale==='de'?de:en;
  const path='/orders/'+encodeURIComponent(order.id)+'/confirmation';
  const cancelled=order.status==='cancelled';
  async function load(issue=false){
    if(pending)return;
    setPending(true);setFailed(false);
    try{
      const data=issue?await post<Result>(path,{locale}):await get<Result>(path);
      setSnapshot(data.document);
    }catch{setFailed(true);}finally{setPending(false);}
  }
  async function output(print:boolean){
    if(!snapshot||pending)return;
    setPending(true);setFailed(false);
    try{
      const pages=confirmationPages(snapshot);
      if(print){
        flushSync(()=>setPrintPages(pages));
        await Promise.all([...document.querySelectorAll<HTMLImageElement>('.confirmation-print img')].map(img=>img.decode()));
        window.print();
      }else{
        const blob=rasterPdf({width:210,height:297,cols:1,rows:1},pages.map(image=>({image,slots:[true]})));
        const link=document.createElement('a');
        link.download=snapshot.documentNumber+'.pdf';
        link.href=URL.createObjectURL(blob);
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      }
    }catch{setFailed(true);}finally{setPending(false);setPrintPages([]);}
  }
  return <details className="order-confirmation" onToggle={e=>{if(e.currentTarget.open)void load();}}>
    <summary>{t('Auftragsbestätigung','Order confirmation')}</summary>
    {pending&&<p role="status">{t('Bitte warten …','Please wait …')}</p>}
    {failed&&<p role="alert">{t('Beleg nicht verfügbar. Bitte erneut öffnen.','Document unavailable. Please reopen.')}</p>}
    {!failed&&snapshot===null&&!pending&&(editable&&!cancelled?<div>
      <p>{t('Beim Erstellen werden Auftragsdaten und Sprache festgehalten. Der Beleg ist keine Rechnung.',
        'Issuing fixes the order details and language. This document is not an invoice.')}</p>
      <button type="button" className="button button-secondary" onClick={()=>load(true)}>{t('Auf Deutsch erstellen','Issue in English')}</button>
    </div>:<p>{t('Keine Bestätigung vorhanden.','No confirmation available.')}</p>)}
    {!failed&&snapshot&&<div>
      <p>{snapshot.documentNumber} · {snapshot.locale?.toUpperCase()} · {new Date(snapshot.issuedAt).toLocaleString(locale)}</p>
      {cancelled&&<p>{t('Auftrag storniert. Dies ist der ursprüngliche Beleg.','Order cancelled. This is the original document.')}</p>}
      <button type="button" className="button button-secondary" disabled={pending} onClick={()=>output(false)}>PDF</button>
      <button type="button" className="button button-secondary" disabled={pending} onClick={()=>output(true)}>{t('Drucken','Print')}</button>
    </div>}
    {!!printPages.length&&createPortal(<div className="confirmation-print">{printPages.map((p,i)=><img key={i} alt="" src={p.src}/>)}</div>,document.body)}
  </details>;
}
