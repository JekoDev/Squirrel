import {useMemo,useState} from 'react';
import {createPortal,flushSync} from 'react-dom';
import {get,type InventoryRow,type Product,type RecallTrace} from './api.ts';
import {formats,labelPdf,renderLabel,sheets} from './labels.ts';
import type {Locale} from './i18n.ts';
import './labels.css';

type Props={products:Product[];inventory:InventoryRow[];locale:Locale};
export function LabelStudio({products,inventory,locale}:Props){
  const t=(de:string,en:string)=>locale==='de'?de:en;
  const [productId,selectProduct]=useState('');
  const [locationId,selectLocation]=useState('');
  const [lotId,selectLot]=useState('');
  const [serial,setSerial]=useState('');
  const [verified,setVerified]=useState<{key:string;row:InventoryRow|undefined;ok:boolean}>();
  const [source,setSource]=useState('');
  const [layout,setLayout]=useState(0);
  const [count,setCount]=useState('1');
  const [offset,setOffset]=useState(0);
  const [printing,setPrinting]=useState(false);
  const product=products.find(p=>p.id===productId);
  const locations=inventory.filter(r=>r.productId===productId);
  const row=locations.find(r=>r.locationId===locationId);
  const lot=row?.lots.find(l=>l.id===lotId);
  const key=JSON.stringify([productId,locationId,lotId,serial]);
  const check=verified?.key===key && verified.row===row?verified.ok:undefined;
  const valid=!!product && (!locationId||!!row) && (!lotId||!!lot) && (!serial||check===true);
  function resetSerial(){setSerial('');setVerified(undefined);setSource('');}
  async function verify(){
    if(!row||!product||!serial) return;
    let ok=false;
    try {
      const params=new URLSearchParams({sku:product.sku,serialNumber:serial,limit:'1'});
      const trace=await get<RecallTrace>('/reports/recall-trace?'+params);
      const unit=trace.serial;
      ok=trace.product.id===product.id && (!lotId||trace.lot.id===lotId) && unit?.serialNumber===serial &&
        ['in_stock','reserved','pending_inspection'].includes(unit.state) &&
        unit.currentWarehouseCode===row.warehouseCode && unit.currentLocationCode===row.locationCode;
    } catch { /* No label without a successful, scoped match. */ }
    setVerified({key,row,ok});
  }
  const options=[
    ['internal','Squirrel',product?.internalBarcode],
    ['external',t('Artikelbarcode','Product barcode'),product?.barcode],
    ['sku','SKU',product?.sku],
    ['location',t('Lagerplatz','Location'),row?.locationCode],
    ['lot',t('Charge','Lot'),lot?.lotCode],
    ['serial',t('Seriennummer','Serial number'),check?serial:'']
  ] as const;
  const selected=options.find(([id])=>id===source);
  const value=valid?selected?.[2]:'';
  const format=formats[layout]!;
  const pages=sheets(format,Number(count),offset);
  const title=product?product.sku+' · '+product.name:'';
  const detail=[row && row.warehouseCode+' / '+row.locationCode,lot && 'LOT '+lot.lotCode,serial && 'SN '+serial].filter(Boolean).join(' · ');
  const image=useMemo(()=>value?renderLabel(format,value,title,detail):null,[format,value,title,detail]);
  function download(){
    if(!image||!pages.length) return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(labelPdf(format,image,pages));
    link.download='squirrel-labels.pdf';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  }
  async function print(){
    if(!image||!pages.length) return;
    flushSync(()=>setPrinting(true));
    try {
      await Promise.all(Array.from(document.querySelectorAll<HTMLImageElement>('.label-pages img'),img=>img.decode()));
      window.print();
    } finally {setPrinting(false);}
  }
  const none=<option value="">—</option>;
  return <details className="panel label-studio">
    <summary>{t('Barcode-Etiketten','Barcode labels')}</summary>
    <div className="label-fields">
      <label>{t('Artikel','Product')}<select value={productId} onChange={e=>{selectProduct(e.target.value);selectLocation('');selectLot('');resetSerial();}}>
        {none}{products.map(p=><option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}</select></label>
      <label>{t('Lagerplatz','Location')}<select disabled={!locations.length} value={locationId} onChange={e=>{selectLocation(e.target.value);selectLot('');resetSerial();}}>
        {none}{locations.map(r=><option key={r.locationId} value={r.locationId}>{r.warehouseCode} / {r.locationCode}</option>)}</select></label>
      <label>{t('Charge','Lot')}<select disabled={!row?.lots.length} value={lotId} onChange={e=>{selectLot(e.target.value);resetSerial();}}>
        {none}{row?.lots.map(l=><option key={l.id} value={l.id}>{l.lotCode}</option>)}</select></label>
      {row && product?.tracking_mode==='serial' && <div>
        <label>{t('Seriennummer','Serial number')}<input value={serial} onChange={e=>{resetSerial();setSerial(e.target.value);}}/></label>
        <button className="button button-secondary" disabled={!serial} onClick={verify}>{t('Prüfen','Verify')}</button>
        <span role="status">{check===false?t('Keine Bestätigung für diese Auswahl.','Could not verify this selection.'):check?t('Bestätigt','Verified'):''}</span>
      </div>}
      <label>{t('Code drucken','Code to print')}<select value={source} onChange={e=>setSource(e.target.value)}>
        {none}{options.map(([id,text,code])=>code && <option key={id} value={id}>{text} · {code}</option>)}</select></label>
      <label>Format<select value={layout} onChange={e=>{setLayout(Number(e.target.value));setOffset(0);}}>
        {formats.map((f,i)=><option key={i} value={i}>{f.name}</option>)}</select></label>
      <label>{t('Anzahl','Copies')}<input type="number" min="1" max="100" value={count} onChange={e=>setCount(e.target.value)}/></label>
      {format.rows>1 && <label>{t('Startposition','Start position')}<select value={offset} onChange={e=>setOffset(Number(e.target.value))}>
        {Array.from({length:format.cols*format.rows},(_,i)=><option key={i} value={i}>{i+1}</option>)}</select></label>}
    </div>
    {value && !image && <p role="alert">{t('Code zu lang oder ungültig. Größeres Format wählen. Nur druckbare ASCII-Zeichen sind möglich.','Code too long or invalid. Try a wider format. Printable ASCII only.')}</p>}
    {!pages.length && <p role="alert">{t('1 bis 100 ganze Exemplare wählen.','Choose 1 to 100 whole copies.')}</p>}
    {image && <img className="label-preview" src={image.src} alt={'Code 128 · '+value}/>}
    <p>{pages.length} {t('Seite(n) · Bei 100 % ohne Seitenränder drucken.','page(s) · Print at 100% with no margins.')}</p>
    <button className="button button-secondary" disabled={!image||!pages.length} onClick={download}>PDF</button>
    <button className="button button-primary" disabled={!image||!pages.length||printing} onClick={print}>{t('Drucken','Print')}</button>
    {printing && image && createPortal(<div className={'label-pages layout-'+layout}>
      {pages.map((slots,i)=><div key={i}>{slots.map((used,j)=>used?<img key={j} src={image.src} alt=""/>:<span key={j}/>)}</div>)}
    </div>,document.body)}
  </details>;
}
