import {useEffect,useRef,useState} from 'react';
import {get,postWithIdempotency,put} from './api.ts';
import type {Locale} from './i18n.ts';
import './messages.css';

type Person={id:string;username:string;display_name:string};
type Kind='direct'|'info'|'emergency';
type Mail={id:string;kind:Kind;sender_id:string;display_name:string;username:string;body:string;sent_at:string;
  confirmation:number;read_at?:string;confirmed_at?:string;recipients?:string|number;recipient_name?:string;recipient_username?:string};
type Receipt={username:string;display_name:string;confirmed_at:string|null};
type Box='pending'|'inbox'|'sent'|'compose';
type Status={pending:number;urgent:number};
const empty={pending:0,urgent:0};

export function Messages({locale,userId,admin}:{locale:Locale;userId:string;admin:boolean}){
  const t=(de:string,en:string)=>locale==='de'?de:en;
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const [box,setBox]=useState<Box>('inbox');
  const [offset,setOffset]=useState(0);
  const [status,setStatus]=useState<Status>(empty);
  const [offline,setOffline]=useState(false);
  const [revision,reload]=useState(0);
  const [rows,setRows]=useState<Mail[]>();
  const [failure,setFailure]=useState(false);
  const [busy,setBusy]=useState(false);
  const [people,setPeople]=useState<Person[]>([]);
  const [selected,select]=useState<string[]>([]);
  const [kind,setKind]=useState<Kind>('direct');
  const [all,setAll]=useState(false);
  const [confirmation,setConfirmation]=useState(false);
  const [text,setText]=useState('');
  const attempt=useRef<{payload:string;key:string}|null>(null);
  const [receipts,setReceipts]=useState<{id:string;items:Receipt[]}>();
  const [review,setReview]=useState(false);
  const title=t('Nachrichten','Messages');
  const kinds={direct:t('Privat','Direct'),info:t('Information','Information'),emergency:t('Notfall','Emergency')};
  const boxes={pending:t('Offen','Pending'),inbox:t('Eingang','Inbox'),sent:t('Gesendet','Sent'),compose:t('Schreiben','Compose')};
  const date=(iso:string)=>new Date(iso).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'});
  const broadcast=kind!=='direct';

  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    let timer:number;
    async function poll(){
      try{
        const result=await get<Status>('/messages/status',signal);
        if(!signal.aborted){setStatus(result);setOffline(false);}
      }catch{if(!signal.aborted)setOffline(true);}
      if(!signal.aborted)timer=window.setTimeout(poll,15000);
    }
    void poll();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[revision,open]);

  useEffect(()=>{
    if(!open || box==='compose')return;
    const controller=new AbortController();
    const {signal}=controller;
    get<Mail[]>('/messages?box='+box+'&offset='+offset,signal)
      .then(items=>{if(!signal.aborted)setRows(items);})
      .catch(()=>{if(!signal.aborted)setFailure(true);});
    return ()=>controller.abort();
  },[open,box,offset,revision]);

  async function collect<T>(path:string){
    const result:T[]=[];
    for(;;){
      const page=await get<T[]>(path+'?offset='+result.length);
      result.push(...page);
      if(page.length<100)return result;
    }
  }
  async function act(work:()=>Promise<void>){
    if(busy)return;
    setBusy(true);setFailure(false);
    try{await work();}catch{setFailure(true);}finally{setBusy(false);}
  }
  function show(next:Box,start=0){
    setRows(undefined);setReceipts(undefined);setFailure(false);setReview(false);
    setBox(next);setOffset(start);reload(n=>n+1);
    if(next==='compose'){
      setPeople([]);
      void act(async()=>setPeople(await collect<Person>('/messages/recipients')));
    }
  }
  function compose(id:string){
    select([id]);setKind('direct');setAll(false);setConfirmation(false);
    show('compose');
  }
  function send(){
    void act(async()=>{
      const data=broadcast?{kind,confirmation,audience:all?'all':'selected',recipients:all?[]:selected,text}:{recipient:selected[0],text};
      const payload=JSON.stringify(data);
      if(attempt.current?.payload!==payload)attempt.current={payload,key:crypto.randomUUID()};
      const key=attempt.current.key;
      await postWithIdempotency('/messages/'+(broadcast?'broadcast':'direct'),{...data,key},key);
      attempt.current=null;
      setText('');select([]);setKind('direct');setAll(false);setConfirmation(false);show('sent');
    });
  }
  const urgency=status.urgent>0;
  return <>
    <button type="button" className={'mail-trigger'+(urgency?' urgent':'')} aria-haspopup="dialog"
      aria-label={title+' · '+status.pending+(urgency?' · '+kinds.emergency:'')} title={title}
      disabled={busy} onClick={()=>{show(status.pending?'pending':'inbox');setOpen(true);dialog.current?.showModal();}}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7 8 6 8-6"/></svg>
      {(offline||status.pending>0)&&<span>{offline?'?':status.pending>99?'99+':status.pending}</span>}
    </button>
    {urgency&&!open&&<button type="button" className="mail-alert" onClick={()=>{show('pending');setOpen(true);dialog.current?.showModal();}}>
      <span role="alert">{kinds.emergency} · {status.urgent} — {t('Jetzt lesen','Read now')}</span>
    </button>}
    <dialog ref={dialog} className="mail-dialog" aria-label={title} onClose={()=>{setOpen(false);setReview(false);setRows(undefined);setReceipts(undefined);setPeople([]);}}>
      <header><h2>{title}</h2><button className="button button-secondary" onClick={()=>dialog.current?.close()}>{t('Schließen','Close')}</button></header>
      <nav>{(Object.keys(boxes) as Box[]).map(b=><button type="button" key={b} disabled={busy} aria-pressed={box===b}
        onClick={()=>show(b)}>{boxes[b]}{b==='pending'?' · '+status.pending:''}</button>)}</nav>
      {offline&&<p role="status">{t('Nachrichtenstatus nicht verfügbar','Message status unavailable')}</p>}
      {failure&&<p role="alert">{t('Vorgang fehlgeschlagen. Verbindung und Empfänger prüfen.','Request failed. Check connection and recipients.')}</p>}
      {box==='compose'?<fieldset disabled={busy}>
        {admin&&<label>{t('Nachrichtenart','Message type')}<select value={kind} disabled={review} onChange={e=>{
          setKind(e.target.value as Kind);select([]);setConfirmation(false);setAll(false);
        }}>{(Object.keys(kinds) as Kind[]).map(k=><option key={k} value={k}>{kinds[k]}</option>)}</select></label>}
        {broadcast&&<label><input type="checkbox" checked={all} disabled={review} onChange={e=>{setAll(e.target.checked);select([]);}}/>
          {t('Alle aktiven Konten einschließlich mir','All active accounts including me')}</label>}
        {!all&&<label>{broadcast?t('Empfänger (max. 100)','Recipients (max. 100)'):t('An','To')}
          <select multiple={broadcast} disabled={review} value={broadcast?selected:selected[0]??''}
            onChange={e=>select(Array.from(e.target.selectedOptions,o=>o.value).filter(Boolean))}>
            {!broadcast&&<option value="">—</option>}
            {people.filter(p=>broadcast||p.id!==userId).map(p=><option key={p.id} value={p.id}>{p.display_name} (@{p.username})</option>)}
          </select></label>}
        {broadcast&&<label><input type="checkbox" checked={confirmation} disabled={review} onChange={e=>setConfirmation(e.target.checked)}/>
          {t('Lesebestätigung anfordern','Request confirmation')}</label>}
        <label>{t('Text','Message')}<textarea rows={5} value={text} readOnly={review} maxLength={2000} onChange={e=>setText(e.target.value)}/></label>
        {kind==='emergency'&&<p>{t('Nur in der App. Keine garantierte Sofortzustellung.','In-app only. Immediate delivery is not guaranteed.')}</p>}
        {review&&<><p><strong>{kinds[kind]}</strong> · {all?t('Alle aktiven Konten','All active accounts'):people.filter(p=>selected.includes(p.id)).map(p=>'@'+p.username).join(', ')}</p>
          <button className="button button-secondary" onClick={()=>setReview(false)}>{t('Ändern','Edit')}</button></>}
        <button className="button button-primary" disabled={!text.trim()||(!all&&(!selected.length||selected.length>100||selected.some(id=>!people.some(p=>p.id===id))))}
          onClick={()=>review?send():setReview(true)}>{review?t('Jetzt senden','Send now'):t('Prüfen','Review')}</button>
      </fieldset>:<>
        {rows?.length===0&&<p>{t('Keine Nachrichten auf dieser Seite.','No messages on this page.')}</p>}
        {rows?.map(m=><article key={m.id} className={m.kind}>
          <div><strong>{kinds[m.kind]}</strong> · <time>{date(m.sent_at)}</time></div>
          <small>{box==='sent'?(m.kind==='direct'?m.recipient_name+' (@'+m.recipient_username+')':m.recipients+' '+t('Empfänger','recipients')):m.display_name+' (@'+m.username+')'}</small>
          <p dir="auto">{m.body}</p>
          {box!=='sent'&&<>
            {(m.confirmation?!m.confirmed_at:!m.read_at)?<button className="button button-primary" disabled={busy}
              onClick={()=>act(async()=>{await put('/messages/'+m.id+'/read',{confirm:!!m.confirmation});show(box,offset);})}>
              {m.confirmation?t('Lesen bestätigen','Confirm reading'):t('Als gelesen markieren','Mark as read')}</button>
              :<small>{m.confirmed_at?t('Bestätigt','Confirmed'):t('Gelesen','Read')}</small>}
            {m.kind==='direct'&&<button className="button button-secondary" disabled={busy||!!text} onClick={()=>compose(m.sender_id)}>{t('Antworten','Reply')}</button>}
          </>}
          {box==='sent'&&admin&&!!m.confirmation&&<button className="button button-secondary" disabled={busy}
            onClick={()=>act(async()=>setReceipts({id:m.id,items:await collect<Receipt>('/messages/'+m.id+'/receipts')}))}>{t('Bestätigungen','Confirmations')}</button>}
          {receipts?.id===m.id&&<ul>{receipts.items.map(r=><li key={r.username}>{r.display_name} (@{r.username}) · {r.confirmed_at?date(r.confirmed_at):boxes.pending}</li>)}</ul>}
        </article>)}
        {offset>0&&<button disabled={busy} className="button button-secondary" onClick={()=>show(box,offset-25)}>{t('Zurück','Previous')}</button>}
        {rows?.length===25&&<button disabled={busy} className="button button-secondary" onClick={()=>show(box,offset+25)}>{t('Weiter','Next')}</button>}
      </>}
    </dialog>
  </>;
}
