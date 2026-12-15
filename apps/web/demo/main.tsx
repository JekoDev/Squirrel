import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {indexTitles,ProductName} from '../src/ProductName.tsx';
import { apply, bins, cacheKey, purge, reserved, restore, type Action, type DemoRole } from './state.ts';
import '../src/styles.css';
import './demo.css';

const de = document.documentElement.lang==='de' || new URLSearchParams(location.search).get('lang')==='de';
const t=(en:string,german:string)=>de?german:en;
const home=(document.documentElement.hasAttribute('data-standalone')?'https://leafy-paw.com/squirrel/':'../')+t('index.html','de.html');
document.documentElement.lang=t('en','de');
const labels={
  namePolicy:t('Allow duplicate product names','Doppelte Artikelnamen zulassen'),
  catalog:t('Catalog','Stammdaten'),archived:t('Archive','Archiv'),archive:t('Archive product','Archivieren'),
  reactivate:t('Restore product','Wiederherstellen'),rename:t('Rename','Umbenennen'),
  inventory:t('Inventory','Bestand'),create:t('New product','Neuer Artikel'),receive:t('Receive stock','Wareneingang'),
  transfer:t('Transfer','Umlagern'),reserve:t('Orders','Aufträge'),ship:t('Ship','Versenden'),activity:t('Activity','Verlauf')
};
const pages=['inventory','create','catalog','archived','receive','transfer','reserve','activity'] as const;
type Page=typeof pages[number];
const previewOnly=[
  t('Overview','Übersicht'),'Squirrel Brain',t('Replenishment','Nachbestellung'),
  t('Customers','Kunden'),t('Putaway','Einlagerung'),t('Reports','Berichte'),
  t('Modules','Module'),'Studio',t('Users','Benutzer'),t('Access requests','Zugriffsanfragen'),
  t('Job queue','Warteschlange'),'Workflows',t('Account','Konto')
];
const disabledLabel=t('Disabled in demo','In der Demo deaktiviert');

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
  const [role,setRole]=useState<DemoRole>('admin');
  const admin=role==='admin';
  const [draftName,setDraftName]=useState('');
  const [editing,setEditing]=useState<string>();
  const names=React.useMemo(()=>indexTitles(state.stock.map(p=>({...p,id:p.sku,active:!p.archived}))),[state.stock]);
  const nameProps={names,de,strict:!state.allowDuplicates,name:'name',maxLength:70,
    label:t('Product name','Artikelname'),value:draftName,onChange:setDraftName};
  const active=state.stock.filter(p=>!p.archived);
  const archived=state.stock.filter(p=>p.archived);
  const item=state.stock.find(p=>p.sku===sku)!;
  const available=item.balances[bin]!-reserved(state,sku,bin);
  const open=state.orders.filter(o=>!o.shipped);
  const metrics=[
    ['SKUs',active.length],
    [t('Units on hand','Auf Lager'),state.stock.reduce((n,p)=>n+p.balances[0]!+p.balances[1]!,0)],
    [t('Reserved','Reserviert'),open.reduce((n,o)=>n+o.qty,0)],
    [t('Open orders','Offene Aufträge'),open.length]
  ];
  function navigate(next:Page){
    setEditing(undefined);setDraftName('');
    setMessage(''); setQuery(''); setPage(next);
  }
  function save(action:Action){
    if(actions.length>=500) return setMessage(t('Demo full. Reset to continue.','Demo voll. Zum Fortfahren zurücksetzen.'));
    try{
      const updated=apply(state,action,role);
      const log=[...actions,action];
      let memoryOnly=false;
      try{ sessionStorage.setItem(cacheKey,JSON.stringify(log)); }
      catch { memoryOnly=true; }
      setData({state:updated,actions:log,temporary:memoryOnly});
      if(action.kind==='create'){ setSku(action.sku); setBin(0); navigate('receive'); }
      else if(action.kind==='archive'){
        if(action.sku===sku) setSku(updated.stock.find(p=>!p.archived)?.sku??sku);
        navigate('archived');
      } else if(action.kind==='reactivate') navigate('catalog');
      else if(action.kind==='rename'){setEditing(undefined);setDraftName('');}
      else if(action.kind==='receive'||action.kind==='transfer') navigate('inventory');
      setMessage(t('Saved in this demo only.','Nur in dieser Demo gespeichert.'));
    } catch {
      setMessage(action.kind==='create'?t('Use a unique SKU and a product name.','Eindeutige SKU und Artikelname erforderlich.'):
        t('Check the input and available stock.','Bitte Eingaben und verfügbaren Bestand prüfen.'));
    }
  }
  function remove(code:string){
    if(!admin) return;
    const entered=prompt(t('Permanent deletion cannot be undone. Type the SKU to confirm','Endgültiges Löschen kann nicht rückgängig gemacht werden. Gib zur Bestätigung die SKU ein')+' · '+code);
    if(entered===null) return;
    if(entered!==code) return setMessage(t('SKU did not match. Nothing deleted.','SKU stimmt nicht überein. Nichts gelöscht.'));
    try {
      const next=purge(actions,code,entered,role);
      if(!temporary) sessionStorage.setItem(cacheKey,JSON.stringify(next.actions));
      setData({...next,temporary});
      setMessage(t('Product deleted from this demo.','Artikel aus dieser Demo gelöscht.'));
    }catch{setMessage(t('Could not delete this product.','Dieser Artikel konnte nicht gelöscht werden.'));}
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
      <a className="brand" href={home}><img width="42" height="42" src="squirrel-logo-circle-128.png" alt=""/><span>Squirrel<small className="brand-product">LEAFYPAW</small></span></a>
      <nav className="nav-list">{pages.filter(p=>admin||p!=='create').map(p=><button key={p} className={'nav-item'+(p===page?' active':'')} aria-current={p===page?'page':undefined} onClick={()=>navigate(p)}>{labels[p]}{p==='archived'?' · '+archived.length:''}</button>)}
        <span className="demo-disabled-label">{disabledLabel}</span>
        {previewOnly.map(label=><button key={label} className="nav-item" disabled title={disabledLabel}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>
          </svg>{label}
        </button>)}
      </nav>
      <p>Hazel · {admin?'Demo-Admin':t('Operator','Mitarbeiter')}<br/>WH-MAIN · Berlin</p>
    </aside>
    <main>
      <div className="demo-strip"><strong>{t('Live demo · AI disabled','Live-Demo · KI deaktiviert')}</strong>
        <select aria-label={t('Demo role','Demo-Rolle')} value={role} onChange={e=>{setRole(e.target.value as DemoRole);navigate('inventory');}}>
          <option value="admin">Demo-Admin</option><option value="operator">{t('Operator','Mitarbeiter')}</option>
        </select>
        <a href={de?'index.html':'de.html'}>{de?'EN':'DE'}</a>
        <button className="button button-secondary" onClick={reset}>{t('Reset demo','Demo zurücksetzen')}</button></div>
      <details className="demo-limits">
        <summary>{t('Some features are disabled in this demo. View details','Einige Bereiche sind in dieser Demo deaktiviert. Details anzeigen')}</summary>
        <p>{t('The demo admin has no server access. AI, user and security settings, imports, exports, integrations, automated workflows and email are disabled. Orders and shipments are simulated. No real goods move.',
          'Der Demo-Admin hat keinen Serverzugriff. KI, Benutzerverwaltung, Sicherheitseinstellungen, Importe, Exporte, externe Dienste, Automatisierungen und E-Mail sind deaktiviert. Aufträge und Versand werden simuliert. Es wird keine Ware verschickt.')}</p>
        <p><a href="LICENSE.txt">{t('MIT license','MIT-Lizenz')}</a> · <a href="THIRD-PARTY-NOTICES.txt">{t('Third-party notices','Lizenzhinweise Dritter')}</a></p>
      </details>
      <p>{temporary?t('Storage unavailable. Changes last until reload.','Speicher nicht verfügbar. Änderungen gelten bis zum Neuladen.'):
        t('Sample data stays in this tab. Use fictional details only.','Testdaten bleiben in diesem Tab. Nur erfundene Angaben verwenden.')}</p>
      <div className="metric-grid">{metrics.map(([key,value])=><article className="metric-card" key={key}>
        <div className="metric-title">{key}</div><div className="metric-value">{value}</div></article>)}</div>
      <div role="status">{message}</div>
      <section className="panel"><h1>{labels[page]}</h1>
      {page==='inventory' && <button className="text-button" onClick={()=>navigate('catalog')}>{t('Manage products →','Artikel verwalten →')}</button>}
      {page==='catalog'&&admin&&<label className="demo-policy">
        <input type="checkbox" checked={state.allowDuplicates}
          onChange={event=>save({kind:'namePolicy',allowDuplicates:event.target.checked})}/>
        <span>{labels.namePolicy}<small>{state.allowDuplicates
          ?t('Matching names show a warning.','Bei gleichen Namen erscheint eine Warnung.')
          :t('New names must be unique, including archived products.','Neue Namen müssen eindeutig sein. Archivierte Artikel zählen mit.')}</small></span>
      </label>}
      {(page==='inventory'||page==='catalog'||page==='archived') &&
        <input type="search" aria-label={t('Find stock','Bestand suchen')} placeholder={t('Search SKU or name','SKU oder Name suchen')} value={query} onChange={e=>setQuery(e.target.value)}/>
      }
      {(page==='catalog'||page==='archived') && <>
        <p>{!admin?t('Only demo admins can manage products.','Nur Demo-Admins dürfen Artikel verwalten.'):
          page==='catalog'?t('Archive products with zero stock. Try creating a product without receiving stock.','Artikel ohne Bestand lassen sich archivieren. Lege zum Ausprobieren einen Artikel ohne Wareneingang an.'):
          t('Only unused products can be permanently deleted. Order history is protected.','Nur unbenutzte Artikel lassen sich endgültig löschen. Die Auftragshistorie bleibt erhalten.')}</p>
        {page==='archived'&&!archived.length&&<p>{t('Archive is empty.','Das Archiv ist leer.')}</p>}
        {(page==='catalog'?active:archived).filter(p=>(p.sku+' '+p.name).toLowerCase().includes(query.trim().toLowerCase())).map(p=>{
          const total=p.balances.reduce((a,b)=>a+b,0);
          const used=state.orders.some(o=>o.sku===p.sku);
          return <div key={p.sku} className="demo-order">
            <span><strong>{p.sku} · {p.name}</strong><br/>{t('On hand','Bestand')} · {total}</span>
            {admin && (p.archived?<>
              <button className="button button-secondary" onClick={()=>save({kind:'reactivate',sku:p.sku})}>{labels.reactivate}</button>
              {used?<small>{t('Linked to orders','Mit Aufträgen verknüpft')}</small>:<button className="button demo-delete" onClick={()=>remove(p.sku)}>{t('Delete permanently','Endgültig löschen')}</button>}
            </>:<>
              {editing===p.sku?<form className="demo-rename" onSubmit={event=>{
                event.preventDefault();
                save({kind:'rename',name:draftName.trim(),sku:p.sku});
              }}>
                <ProductName {...nameProps} autoFocus current={{...p,id:p.sku,active:true}}/>
                <div><button className="button button-primary" disabled={!draftName.trim()||draftName.trim()===p.name}>{t('Save','Speichern')}</button>
                <button type="button" className="text-button" onClick={()=>{setEditing(undefined);setDraftName('');}}>{t('Cancel','Abbrechen')}</button></div>
              </form>:<button className="text-button" onClick={()=>{setEditing(p.sku);setDraftName(p.name);setMessage('');}}>{labels.rename}</button>}
              <button className="button button-secondary" disabled={total!==0} onClick={()=>save({kind:'archive',sku:p.sku})}>{labels.archive}</button>
            </>)}
          </div>;
        })}
      </>}
      {page==='inventory' && <>
        <div className="demo-scroll"><table><thead><tr><th>{t('Product','Artikel')}</th><th>{t('Bin','Platz')}</th><th>{t('On hand','Bestand')}</th><th>{t('Reserved','Reserviert')}</th><th>{t('Available','Verfügbar')}</th></tr></thead>
        <tbody>{active.filter(p=>(p.sku+' '+p.name).toLowerCase().includes(query.trim().toLowerCase())).map(p=>bins.map((code,i)=>{
          const held=reserved(state,p.sku,i);
          const openReceipt=()=>{setSku(p.sku);setBin(i);navigate('receive');};
          return <tr className="demo-stock-row" key={p.sku+':'+code} onClick={event=>{
            if((event.target as Element).closest('button,a,input,select,textarea,label,summary')) return;
            const selection=window.getSelection();
            if(selection && !selection.isCollapsed && selection.containsNode(event.currentTarget,true)) return;
            openReceipt();
          }}><td><button className="text-button" onClick={openReceipt} aria-label={labels.receive+' · '+p.sku+' · '+code}>{p.sku}</button><br/>{p.name}</td>
            <td>{code}</td><td data-label={t('On hand','Bestand')}>{p.balances[i]}</td>
            <td data-label={t('Reserved','Reserviert')}>{held}</td><td data-label={t('Available','Verfügbar')}>{p.balances[i]!-held}</td></tr>;
        }))}</tbody></table></div></>}
      {page==='activity' && (!actions.length?<p>{t('No changes yet. Try receiving stock.','Noch keine Änderungen. Probiere einen Wareneingang aus.')}</p>:
        <ol reversed>{actions.slice().reverse().map((a,i)=><li key={actions.length-i}>{labels[a.kind]} · {a.kind==='ship'?'SO-'+(10428+a.index):
          a.kind==='namePolicy'?(a.allowDuplicates?t('Yes','Ja'):t('No','Nein')):a.sku}
        {'qty' in a && ' · '+a.qty+' × '+bins[a.bin]}{a.kind==='transfer' && ' → '+bins[1-a.bin]}</li>)}</ol>)}
      {['create','receive','transfer','reserve'].includes(page) && <form key={page} onSubmit={submit} autoComplete="off">
        {page==='create'?<>
          <label>SKU<input required name="sku" maxLength={32} placeholder="PINE-042"/></label>
          <ProductName {...nameProps}/>
        </>:<>
          <label>{t('Product','Artikel')}<select value={sku} onChange={e=>setSku(e.target.value)}>{active.map(p=><option key={p.sku} value={p.sku}>{p.sku} · {p.name}</option>)}</select></label>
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
