import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { apply, bins, cacheKey, reserved, restore, type Action } from './state.ts';
import '../src/styles.css';
import './demo.css';

const de = document.documentElement.lang==='de' || new URLSearchParams(location.search).get('lang')==='de';
const t=(en:string,german:string)=>de?german:en;
document.documentElement.lang=t('en','de');
const labels={
  inventory:t('Inventory','Bestand'),create:t('New product','Neuer Artikel'),receive:t('Receive stock','Wareneingang'),
  transfer:t('Transfer','Umlagern'),reserve:t('Orders','Aufträge'),ship:t('Ship','Versenden'),activity:t('Activity','Verlauf')
};
const pages=['inventory','create','receive','transfer','reserve','activity'] as const;
type Page=typeof pages[number];

function load(){
  try { return {...restore(sessionStorage.getItem(cacheKey)),temporary:false}; }
  catch { return {...restore(null),temporary:true}; }
}

function Demo(){
  const [{state,actions,temporary},setData]=useState(load);
  const [page,setPage]=useState<Page>('inventory');
  const [message,setMessage]=useState('');
  const [sku,setSku]=useState(state.stock[0]!.sku);
  const [bin,setBin]=useState(0);
  const [query,setQuery]=useState('');
  const item=state.stock.find(p=>p.sku===sku)!;
  const available=item.balances[bin]!-reserved(state,sku,bin);
  const open=state.orders.filter(o=>!o.shipped);
  const metrics=[
    ['SKUs',state.stock.length],
    [t('Units on hand','Auf Lager'),state.stock.reduce((n,p)=>n+p.balances[0]!+p.balances[1]!,0)],
    [t('Reserved','Reserviert'),open.reduce((n,o)=>n+o.qty,0)],
    [t('Open orders','Offene Aufträge'),open.length]
  ];
  function navigate(next:Page){
    setMessage(''); setQuery(''); setPage(next);
  }
  function save(action:Action){
    if(actions.length>=500) return setMessage(t('Demo full. Reset to continue.','Demo voll. Zum Fortfahren zurücksetzen.'));
    try{
      const updated=apply(state,action);
      const log=[...actions,action];
      let memoryOnly=false;
      try{ sessionStorage.setItem(cacheKey,JSON.stringify(log)); }
      catch { memoryOnly=true; }
      setData({state:updated,actions:log,temporary:memoryOnly});
      if(action.kind==='create'){ setSku(action.sku); setBin(0); navigate('receive'); }
      else if(action.kind!=='reserve' && action.kind!=='ship') navigate('inventory');
      setMessage(t('Saved in this demo only.','Nur in dieser Demo gespeichert.'));
    } catch {
      setMessage(action.kind==='create'?t('Use a unique SKU and a product name.','Eindeutige SKU und Artikelname erforderlich.'):
        t('Check the input and available stock.','Bitte Eingaben und verfügbaren Bestand prüfen.'));
    }
  }
  function reset(){
    if(!confirm(t('Reset only this demo tab to sample stock?','Nur diesen Demo-Tab auf Testdaten zurücksetzen?'))) return;
    let memoryOnly=false;
    try{sessionStorage.removeItem(cacheKey);} catch { memoryOnly=true; }
    setData({...restore(null),temporary:memoryOnly});
    setSku('MOSS-001'); setBin(0); navigate('inventory');
    setMessage(t('Sample stock restored.','Testbestand wiederhergestellt.'));
  }
  function submit(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    const field=(key:string)=>String(data.get(key)??'').trim();
    if(page==='create') save({kind:'create',sku:field('sku').toUpperCase(),name:field('name')});
    const line={sku,bin,qty:Number(field('qty'))};
    if(page==='reserve') save({kind:page,...line,customer:field('customer')});
    if(page==='receive'||page==='transfer') save({kind:page,...line});
  }
  return <div className="app-shell sandbox">
    <aside className="sidebar">
      <a className="brand" href={de?'../de.html':'../index.html'}><img width="42" height="42" src="../squirrel-logo-circle-128.png" alt=""/><span>Squirrel<small className="brand-product">LEAFYPAW</small></span></a>
      <nav className="nav-list">{pages.map(p=><button key={p} className={'nav-item'+(p===page?' active':'')} aria-current={p===page?'page':undefined} onClick={()=>navigate(p)}>{labels[p]}</button>)}
      <button className="nav-item" disabled>Squirrel Brain · {t('AI off in preview','KI aus in Vorschau')}</button></nav>
      <p>Hazel · Demo-Admin<br/>WH-MAIN · Berlin</p>
    </aside>
    <main>
      <div className="demo-strip"><strong>{t('Live demo · AI disabled','Live-Demo · KI deaktiviert')}</strong>
        <a href={de?'index.html':'de.html'}>{de?'EN':'DE'}</a>
        <button className="button button-secondary" onClick={reset}>{t('Reset demo','Demo zurücksetzen')}</button></div>
      <details className="demo-limits">
        <summary>{t('Some features are disabled in this demo. View details','Einige Bereiche sind in dieser Demo deaktiviert. Details anzeigen')}</summary>
        <p>{t('The demo admin has no server access. AI, user and security settings, imports, exports, integrations, automated workflows and email are disabled. Orders and shipments are simulated. No real goods move.',
          'Der Demo-Admin hat keinen Serverzugriff. KI, Benutzerverwaltung, Sicherheitseinstellungen, Importe, Exporte, externe Dienste, Automatisierungen und E-Mail sind deaktiviert. Aufträge und Versand werden simuliert. Es wird keine Ware verschickt.')}</p>
      </details>
      <p>{temporary?t('Storage unavailable. Changes last until reload.','Speicher nicht verfügbar. Änderungen gelten bis zum Neuladen.'):
        t('Sample data stays in this tab. Use fictional details only.','Testdaten bleiben in diesem Tab. Nur erfundene Angaben verwenden.')}</p>
      <div className="metric-grid">{metrics.map(([key,value])=><article className="metric-card" key={key}>
        <div className="metric-title">{key}</div><div className="metric-value">{value}</div></article>)}</div>
      <div role="status">{message}</div>
      <section className="panel"><h1>{labels[page]}</h1>
      {page==='inventory' && <>
        <input type="search" aria-label={t('Find stock','Bestand suchen')} placeholder={t('Search SKU or name','SKU oder Name suchen')} value={query} onChange={e=>setQuery(e.target.value)}/>
        <div className="demo-scroll"><table><thead><tr><th>{t('Product','Artikel')}</th><th>{t('Bin','Platz')}</th><th>{t('On hand','Bestand')}</th><th>{t('Reserved','Reserviert')}</th><th>{t('Available','Verfügbar')}</th></tr></thead>
        <tbody>{state.stock.filter(p=>(p.sku+' '+p.name).toLowerCase().includes(query.trim().toLowerCase())).map(p=>bins.map((code,i)=>{
          const held=reserved(state,p.sku,i);
          return <tr key={p.sku+':'+code}><td><button className="text-button" onClick={()=>{setSku(p.sku);setBin(i);navigate('receive');}}>{p.sku}</button><br/>{p.name}</td>
            <td>{code}</td><td data-label={t('On hand','Bestand')}>{p.balances[i]}</td>
            <td data-label={t('Reserved','Reserviert')}>{held}</td><td data-label={t('Available','Verfügbar')}>{p.balances[i]!-held}</td></tr>;
        }))}</tbody></table></div></>}
      {page==='activity' && (!actions.length?<p>{t('No changes yet. Try receiving stock.','Noch keine Änderungen. Probiere einen Wareneingang aus.')}</p>:
        <ol reversed>{actions.slice().reverse().map((a,i)=><li key={actions.length-i}>{labels[a.kind]} · {a.kind==='ship'?'SO-'+(10428+a.index):a.sku}
        {'qty' in a && ' · '+a.qty+' × '+bins[a.bin]}{a.kind==='transfer' && ' → '+bins[1-a.bin]}</li>)}</ol>)}
      {page!=='inventory' && page!=='activity' && <form key={page} onSubmit={submit} autoComplete="off">
        {page==='create'?<>
          <label>SKU<input required name="sku" maxLength={32} placeholder="PINE-042"/></label>
          <label>{t('Product name','Artikelname')}<input required name="name" maxLength={70}/></label>
        </>:<>
          <label>{t('Product','Artikel')}<select value={sku} onChange={e=>setSku(e.target.value)}>{state.stock.map(p=><option key={p.sku} value={p.sku}>{p.sku} · {p.name}</option>)}</select></label>
          <label>{t('Bin','Lagerplatz')}<select value={bin} onChange={e=>setBin(Number(e.target.value))}>{bins.map((code,i)=><option key={code} value={i}>{code}</option>)}</select></label>
          <p>{t('Available','Verfügbar')} · {available} {page==='transfer' && ' → '+bins[1-bin]}</p>
          <label>{t('Quantity','Menge')}<input required type="number" min="1" max="99999" name="qty" defaultValue="1"/></label>
          {page==='reserve' && <label>{t('Fictional customer','Fiktiver Kunde')}<input required name="customer" maxLength={70} defaultValue="Fern & Finch Studio"/></label>}
        </>}
        <button className="button button-primary">{page==='reserve'?t('Reserve','Reservieren'):page==='create'?t('Create product','Artikel anlegen'):labels[page]}</button>
      </form>}
      {page==='reserve' && state.orders.map((o,i)=><div className="demo-order" key={i}>
        <strong>SO-{10428+i}</strong><span>{o.customer} · {o.qty} × {o.sku} · {bins[o.bin]}</span>
        {o.shipped?t('Shipped','Versendet'):<button className="button button-secondary" onClick={()=>save({kind:'ship',index:i})}>{t('Simulate shipment','Versand simulieren')}</button>}</div>)}
      </section>
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<Demo/>);
