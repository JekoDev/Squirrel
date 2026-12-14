import { useEffect, useRef, useState } from 'react';
import { get, post, postWithIdempotency, put, type ReplenishmentSuggestion } from './api.ts';

type Entry=ReplenishmentSuggestion & {
  unitCostMinor:string|null; currency:string|null;
  status:'supplier'|'limit'|'pending'|'approved'|'rejected';
};
type Schedule={
  revision:string; batchId:string; intervalMinutes:number; limit:string;
  checkedAt:string; nextAt:string|null; entries:Entry[];
};
type Props={
  warehouseId:string; code:string; de:boolean;
  onAction:(work:()=>Promise<unknown>,message:string)=>Promise<boolean>;
};

export function ReorderSchedule({warehouseId,code,de,onAction}:Props) {
  const path='/warehouses/'+encodeURIComponent(warehouseId)+'/reorder-schedule';
  const t=(en:string,german:string)=>de?german:en;
  const [data,setData]=useState<Schedule|null>();
  const [interval,setIntervalMinutes]=useState(1440);
  const [limit,setLimit]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [reload,setReload]=useState(0);
  const keys=useRef(new Map<string,string>());
  useEffect(()=>{
    const controller=new AbortController();
    setError(false);
    get<Schedule|null>(path,controller.signal).then(result=>{
      if(controller.signal.aborted) return;
      setData(result);
      setIntervalMinutes(result?.intervalMinutes || 1440);
      setLimit(result?.limit || '');
    }).catch(()=>{if(!controller.signal.aborted) setError(true);});
    return ()=>controller.abort();
  },[path,reload]);
  function refresh(){setReload(n=>n+1);}
  async function save(minutes:number) {
    if(busy) return;
    setBusy(true);
    try {
      const saved=await onAction(()=>put(path,{revision:data?.revision ?? '',intervalMinutes:minutes,
        limit:minutes?limit.trim().replace(',','.'):data?.limit}),minutes
        ?t('Stock checked. Review the suggestions below.','Bestand geprüft. Prüfe unten die Vorschläge.')
        :t('Schedule stopped.','Zeitplan gestoppt.'));
      if(saved) refresh();
    } finally {setBusy(false);}
  }
  async function decide(entry:Entry,approve:boolean) {
    if(!data || busy || entry.status!=='pending') return;
    const ref={batchId:data.batchId,productId:entry.productId};
    if(approve && !window.confirm([
      t('Create this purchase order? No email will be sent.','Diese Bestellung anlegen? Es wird keine E-Mail verschickt.'),
      code+' · '+entry.supplierName,entry.sku+' · '+entry.productName,entry.orderQuantity+' '+entry.uom
    ].join('\n'))) return;
    setBusy(true);
    const key=JSON.stringify(ref);
    if(!keys.current.has(key)) keys.current.set(key,crypto.randomUUID());
    try {
      await onAction(()=>approve?postWithIdempotency('/purchase-orders',{
        warehouseId,supplierId:entry.supplierId,reorderApproval:ref,lines:[{sku:entry.sku,quantity:entry.orderQuantity}]
      },keys.current.get(key)!):post(path+'/reject',ref),approve
        ?t('Purchase order created.','Bestellung angelegt.'):t('Suggestion rejected.','Vorschlag abgelehnt.'));
      refresh();
    } finally {setBusy(false);}
  }
  const date=(iso:string)=>new Date(iso).toLocaleString(de?'de-DE':'en-GB',{dateStyle:'short',timeStyle:'short'});
  const labels={
    limit:t('Above quantity or stock limit','Mengenlimit oder Höchstbestand überschritten'),
    supplier:t('Check supplier and pack size','Lieferant und Gebinde prüfen'),
    approved:t('Ordered','Bestellt'), rejected:t('Rejected','Abgelehnt'), pending:t('Needs approval','Freigabe nötig')
  };
  return <section className="panel reorder-schedule">
    <div className="reorder-heading">
      <h2>{t('Scheduled reorders','Geplante Nachbestellungen')} · {code}</h2>
      <button className="button" disabled={busy} onClick={refresh}>{t('Refresh','Aktualisieren')}</button>
    </div>
    {error ? <p role="alert">{t('Could not load this schedule.','Zeitplan konnte nicht geladen werden.')}</p>
      : data===undefined ? <p>…</p> : <>
        <p>{data?.nextAt ? t('Next check','Nächste Prüfung')+' · '+date(data.nextAt)
          :t('Off. Schedule a stock check for this warehouse.','Aus. Plane eine Bestandsprüfung für dieses Lager.')}</p>
        <p>{t('Every order needs approval. A new check replaces the suggestions.','Jede Bestellung braucht eine Freigabe. Eine neue Prüfung ersetzt die Vorschläge.')}</p>
        <details>
          <summary>{t('Schedule and quantity limit','Zeitplan und Mengenlimit')}</summary>
          <form onSubmit={event=>{event.preventDefault();void save(interval);}}>
            <label>{t('Every (minutes)','Alle (Minuten)')}
              <input type="number" min={1} max={43200} required value={interval || ''} onChange={e=>setIntervalMinutes(Number(e.target.value))} /></label>
            <label>{t('Max. units per order','Max. Einheiten je Bestellung')}
              <input required inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,3})?" maxLength={18} value={limit} onChange={e=>setLimit(e.target.value)} /></label>
            <button disabled={busy} className="button button-primary">{t('Save and check now','Speichern und jetzt prüfen')}</button>
            {!!data?.intervalMinutes && <button type="button" disabled={busy} className="button" onClick={()=>void save(0)}>{t('Stop schedule','Zeitplan stoppen')}</button>}
          </form>
        </details>
        {data?.nextAt && <>
          <small>{t('Last checked','Zuletzt geprüft')} · {date(data.checkedAt)}</small>
          {!data.entries.length && <p>{t('No shortage found.','Kein Fehlbestand gefunden.')}</p>}
          {data.entries.map(entry=><article key={entry.productId}>
            <div>
              <strong>{entry.sku} · {entry.productName}</strong>
              <p>{t('Available','Verfügbar')} {entry.available} · {t('Incoming','Im Zulauf')} {entry.incoming} · {t('Target','Ziel')} {entry.targetQuantity} {entry.uom}</p>
              <p>{entry.supplierName || '—'} · {entry.orderQuantity || '—'} {entry.uom}
                {entry.unitCostMinor!==null && <span> · {Number(entry.unitCostMinor)/100} {entry.currency} / {entry.uom}</span>}</p>
              <small>{labels[entry.status]}</small>
            </div>
            {entry.status==='pending' && <>
              <button className="button" disabled={busy} onClick={()=>void decide(entry,false)}>{t('Reject','Ablehnen')}</button>
              <button className="button button-primary" disabled={busy} onClick={()=>void decide(entry,true)}>{t('Approve order','Bestellung freigeben')}</button>
            </>}
          </article>)}
        </>}
      </>}
  </section>;
}
