import { useState } from 'react';
import { CameraScanInput } from './CameraScanInput.tsx';
import { Markers } from './Handling.tsx';
import { translate, type Locale, type MessageKey } from './i18n.ts';
import type { Product, Location, InventoryRow, Warehouse } from './api.ts';
import type { OfflineCycleCountBody, OfflineCountEntry } from './offline-sync.ts';
import './scanner.css';

type Props = {
  data:{products:Product[];locations:Location[];warehouses:Warehouse[];inventory:InventoryRow[]};
  locale:Locale; account:string; offline:boolean; canCount:boolean;
  submit:(body:OfflineCycleCountBody)=>Promise<boolean>;
  refresh:()=>void; signOut:()=>void; sync:()=>void; syncing:boolean;
  queued:OfflineCountEntry[]; error:string; notice:string;
};

function choose<T extends {id:string}>(matches:T[],selected:string) {
  return matches.length===1 ? matches[0] : matches.find(x=>x.id===selected);
}

export function Scanner({data,locale,account,offline,canCount,submit,signOut,refresh,sync,syncing,queued,error,notice}:Props) {
  const [article,setArticle]=useState('');
  const [place,setPlace]=useState('');
  const [productId,setProductId]=useState('');
  const [locationId,setLocationId]=useState('');
  const [lotId,setLotId]=useState('');
  const [busy,setBusy]=useState(false);
  const t=(key:MessageKey)=>translate(locale,key);
  const l=(en:string,de:string)=>locale==='de'?de:en;
  const lotName=(code:string)=>code==='LEGACY-UNTRACKED'?l('No lot tracking','Ohne Chargenführung'):code;
  const unit=(uom:string)=>locale==='de' && ['each','pcs'].includes(uom)?'Stück':uom;
  const matches=data.products.filter(p=>article.trim() && [p.sku,p.barcode,p.internalBarcode].includes(article.trim()));
  const places=data.locations.filter(p=>place.trim() && p.code===place.trim());
  const product=choose(matches,productId), location=choose(places,locationId);
  const positions=data.inventory.filter(row=>(!article.trim() || row.productId===product?.id)
    && (!place.trim() || row.locationId===location?.id));
  const row=product && location ? positions[0] : undefined;
  const lot=row && choose(row.lots,lotId);
  const edit=canCount && location && ['storage','pick-face','quarantine'].includes(location.kind)
    && data.warehouses.some(w=>w.id===location.warehouseId && w.accessLevel==='edit');
  const duplicate=queued.some(q=>q.body.locationId===location?.id && q.body.lotId===lot?.id && q.body.sku===product?.sku);
  function reset() {
    setArticle('');setPlace('');setProductId('');setLocationId('');setLotId('');
  }
  async function count(form:HTMLFormElement) {
    if(busy || !lot || !location || !product || !edit || duplicate) return;
    const values=new FormData(form);
    const countedQuantity=String(values.get('quantity')).trim().replace(',','.');
    const serialNumbers=String(values.get('serials')??'').split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean);
    const prompt=l('Submit count for review?','Zählung zur Prüfung einreichen?');
    if(!window.confirm([prompt,product.sku,location.warehouseCode+' · '+location.code,lotName(lot.lotCode),
      countedQuantity+' '+unit(product.uom)].join('\n'))) return;
    setBusy(true);
    try {
      if(await submit({sku:product.sku,locationId:location.id,locationScanCode:place.trim(),
        lotId:lot.id,expectedBalanceVersion:lot.version,countedQuantity,
        reason:l('Scanner count','Scanner-Zählung'),...(product.tracking_mode==='serial'?{serialNumbers}:{})})) reset();
    } finally {setBusy(false);}
  }
  return <main className="scan-app">
    <header>
      <img width="44" height="44" src="/squirrel-logo-hex-128.png" alt="" />
      <div><h1>Squirrel Scanner</h1><small>{account} · {offline?'Offline':'Online'}</small></div>
      <button disabled={offline || busy} onClick={signOut}>{t('signOut')}</button>
    </header>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!!queued.length && <section>
      <strong>{l('Count queue','Offene Zählungen')} · {queued.length}</strong>
      {queued.map(q=><p key={q.id}>{q.body.sku} · {q.body.locationScanCode} · {q.body.countedQuantity}
        {q.status==='needs_review' && <strong> · {l('Review in Inventory','Unter Bestand prüfen')}</strong>}</p>)}
      <button className="button" disabled={syncing || busy} onClick={sync}>{l('Sync','Abgleichen')}</button>
    </section>}
    <section>
      <div className="scan-heading"><h2>{l('Scan labels','Etiketten scannen')}</h2>
        <button className="button" disabled={busy} onClick={reset}>{l('Clear','Leeren')}</button></div>
      <fieldset disabled={busy}>
        <CameraScanInput t={t} label={l('Product barcode or SKU','Artikelbarcode oder SKU')} value={article}
          onChange={value=>{setArticle(value);setProductId('');setLotId('');}} />
        {article.trim() && !matches.length && <p role="status">{l('Unknown product code','Unbekannter Artikelcode')}</p>}
        {matches.length>1 && <select aria-label={l('Product','Artikel')} value={productId} onChange={e=>{setProductId(e.target.value);setLotId('');}}>
          <option value="">{l('Choose a product','Artikel auswählen')}</option>
          {matches.map(p=><option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}</select>}
        {product && <strong>{product.sku} · {product.name}</strong>}
        <CameraScanInput t={t} label={l('Location code','Lagerplatzcode')} value={place}
          onChange={value=>{setPlace(value);setLocationId('');setLotId('');}} />
        {place.trim() && !places.length && <p role="status">{l('Unknown or inaccessible location','Lagerplatz unbekannt oder nicht freigegeben')}</p>}
        {places.length>1 && <select aria-label={l('Location','Lagerplatz')} value={locationId} onChange={e=>{setLocationId(e.target.value);setLotId('');}}>
          <option value="">{l('Choose a location','Lagerplatz auswählen')}</option>
          {places.map(p=><option key={p.id} value={p.id}>{p.warehouseCode} · {p.path}</option>)}</select>}
        {location && <strong>{location.warehouseCode} · {location.path}</strong>}
      </fieldset>
    </section>
    {(location || product) && <section>
      <h2>{t('inventory')}</h2>
      {!positions.length && <p>{l('No matching stock','Kein passender Bestand')}</p>}
      {positions.map(item=><article key={item.productId+'-'+item.locationId}>
        <strong>{item.sku} · {item.warehouseCode} / {item.locationCode}</strong>
        <Markers markers={item.markers} locale={locale}/>
        <p>{l('On hand','Vor Ort')} {item.onHand} {unit(item.uom)} · {l('Available','Verfügbar')} {item.available}</p>
        {item.lots.map(batch=><div key={batch.id}>{lotName(batch.lotCode)} · {batch.onHand} {unit(item.uom)}
          {batch.expired && <strong> · {l('Expired','Abgelaufen')}</strong>}<Markers markers={batch.markers} locale={locale}/></div>)}
      </article>)}
      {row && (!edit || !row.lots.length) && <p>{l('Counting not available here.','Hier ist keine Zählung möglich.')}</p>}
      {row && edit && row.lots.length>1 && <label>{l('Lot','Charge')}
        <select disabled={busy} value={lotId} onChange={e=>setLotId(e.target.value)}>
          <option value="">{l('Choose a lot','Charge auswählen')}</option>
          {row.lots.map(batch=><option key={batch.id} value={batch.id}>{lotName(batch.lotCode)}</option>)}</select></label>}
      {row && edit && duplicate && <p>{l('Count already queued.','Zählung bereits vorgemerkt.')}</p>}
      {lot && product && edit && !duplicate && <form key={JSON.stringify([product.id,location.id,lot.id,lot.version])}
        onSubmit={event=>{event.preventDefault();void count(event.currentTarget);}}>
        <label>{l('Counted quantity','Gezählte Menge')} · {unit(product.uom)}
          <input name="quantity" required inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,3})?" maxLength={18} /></label>
        {product.tracking_mode==='serial' && <label>{l('Serial numbers, one per line','Seriennummern, eine je Zeile')}<textarea name="serials"/></label>}
        <button disabled={busy} className="button button-primary">{offline?l('Queue count','Zählung vormerken'):l('Submit count','Zählung einreichen')}</button>
      </form>}
    </section>}
    <footer><button className="button" disabled={busy} onClick={refresh}>{l('Refresh','Aktualisieren')}</button>
      <a href="/">{l('Open full app','Zur vollständigen App')}</a></footer>
  </main>;
}
