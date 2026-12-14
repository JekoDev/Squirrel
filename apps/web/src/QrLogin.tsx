import { useEffect, useRef, useState, type ReactNode } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { post } from './api.ts';

function Prompt({title,close,children}: {title:string;close:()=>void;children:ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="qr-login" aria-label={title}
    onCancel={e=>{ e.preventDefault(); close(); }}>
    <h2>{title}</h2>{children}
  </dialog>;
}

type Challenge = {id:string;code:string;expiresIn:number};
export function DesktopLogin({tenant,de,disabled}:{tenant:string;de:boolean;disabled:boolean}) {
  const [pair,setPair] = useState<Challenge>();
  const [until,setUntil] = useState(0);
  const [seconds,setSeconds] = useState(0);
  const [user,setUser] = useState('');
  const [failed,setFailed] = useState(false);
  const [busy,setBusy] = useState(false);
  const title = de ? 'Mit QR-Code anmelden' : 'Sign in with QR code';
  async function start() {
    setBusy(true);
    setFailed(false);
    setUser('');
    try {
      const startTime = Date.now();
      const next = await post<Challenge>('/auth/qr/start',{tenantId:tenant.trim()});
      setSeconds(next.expiresIn);
      setUntil(startTime + next.expiresIn * 1000);
      setPair(next);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  useEffect(()=>{
    if (!pair || failed || busy) return;
    let active = true;
    let waiting = false;
    const timer = window.setInterval(async ()=>{
      const left = Math.ceil((until-Date.now())/1000);
      if (left<=0) return setFailed(true);
      setSeconds(left);
      if (user || waiting) return;
      waiting = true;
      try {
        const status = await post<{username?:string}>('/auth/qr/desktop',{id:pair.id,action:'poll'});
        if (active && status.username) setUser(status.username);
      } catch { if (active) setFailed(true); }
      finally { waiting = false; }
    },1000);
    return ()=>{ active=false; clearInterval(timer); };
  },[pair,until,user,failed,busy]);
  function close() {
    if (busy) return;
    if (pair) void post('/auth/qr/desktop',{id:pair.id,action:'cancel'}).catch(()=>{});
    setPair(undefined);
    setFailed(false);
  }
  async function finish() {
    if (!pair || busy) return;
    setBusy(true);
    try {
      await post('/auth/qr/desktop',{id:pair.id,action:'finish'});
      window.location.reload();
    } catch { setFailed(true); setBusy(false); }
  }
  return <>
    <button className="button qr-start" type="button" disabled={disabled || busy || !tenant.trim()} onClick={start}>{title}</button>
    {(pair || failed) && <Prompt title={title} close={close}>
      {failed ? <p role="alert">{de?'QR-Anmeldung nicht verfügbar oder abgelaufen. Starte erneut oder nutze dein Passwort.':'QR sign-in unavailable or expired. Try again or use your password.'}</p>
        : pair && <>
          <p>{tenant} · {seconds} s</p>
          {user ? <button className="button button-primary" disabled={busy} onClick={finish}>
            {de?'Anmelden als ':'Sign in as '}{user}</button> : <>
            <p>{de?'Scanne mit der Handykamera und öffne den Link im angemeldeten Browser. Gib dort diese sechs Ziffern ein.':'Scan with your phone camera. Open the link in your signed-in browser and enter these six digits there.'}</p>
            {['127.0.0.1','localhost','[::1]'].includes(location.hostname) && <p role="note">{de?'Diese Adresse ist nur auf diesem Gerät erreichbar. Für ein anderes Gerät brauchst du eine gemeinsame Serveradresse.':'This address only works on this device. A separate phone needs a shared server address.'}</p>}
            <QRCodeSVG value={location.origin+'/#squirrel-login='+pair.id} size={220} marginSize={4} level="M" />
            <strong className="qr-digits">{pair.code}</strong>
          </>}
        </>}
      <button className="button qr-close" disabled={busy} onClick={close}>{de?'Zurück zum Passwort':'Back to password'}</button>
    </Prompt>}
  </>;
}

export function PhoneApproval({tenant,username,de}:{tenant:string;username:string;de:boolean}) {
  const [id,setId] = useState('');
  const [client,setClient] = useState('');
  const [code,setCode] = useState('');
  const [state,setState] = useState<'loading'|'ready'|'busy'|'failed'|'done'>('loading');
  useEffect(()=>{
    function scan() {
      const match = /^#squirrel-login=([A-Za-z0-9_-]{43})$/.exec(location.hash);
      if (!match) return;
      history.replaceState(history.state,'',location.pathname+location.search);
      setCode('');
      setState('loading');
      setId(match[1]!);
    }
    scan();
    window.addEventListener('hashchange',scan);
    return ()=>window.removeEventListener('hashchange',scan);
  },[]);
  useEffect(()=>{
    if (!id) return;
    let active = true;
    post<{client:string|null}>('/auth/qr/inspect',{id}).then(info=>{
      if (!active) return;
      setClient(info.client || (de?'Unbekannter Browser':'Unknown browser'));
      setState('ready');
    }).catch(()=>{ if (active) setState('failed'); });
    return ()=>{active=false;};
  },[id]);
  if (!id) return null;
  const close=()=>{ if(state!=='busy') setId(''); };
  async function approve() {
    if (state!=='ready' || !/^\d{6}$/.test(code)) return;
    setState('busy');
    try { await post('/auth/qr/approve',{id,code}); setState('done'); }
    catch { setState('failed'); }
  }
  return <Prompt title={de?'Computer anmelden?':'Sign in on a computer?'} close={close}>
    {state==='failed' ? <p role="alert">{de?'Code ungültig, abgelaufen oder falscher Mandant.':'Invalid code, expired or wrong workspace.'}</p>
      : state==='done' ? <p role="status">{de?'Freigegeben. Schließe die Anmeldung am Computer ab.':'Approved. Finish signing in on the computer.'}</p>
      : state==='loading' ? <p>…</p> : <>
        <strong>{tenant} · {username}</strong>
        <p>{client} · {location.host}</p>
        <p>{de?'Nur für deinen eigenen Computer freigeben. Gib niemals einen zugeschickten Code ein.':'Only approve your own computer. Never enter a code someone sent you.'}</p>
        <label>{de?'Code vom Computer':'Code from computer'}
          <input inputMode="numeric" autoComplete="off" maxLength={6} value={code}
            onChange={event=>setCode(event.target.value.replace(/\D/g,''))} /></label>
        <button className="button button-primary" disabled={state==='busy'||code.length!==6}
          onClick={approve}>{de?'Anmeldung freigeben':'Approve sign-in'}</button>
      </>}
    <button className="button qr-close" disabled={state==='busy'} onClick={close}>
      {state==='done'||state==='failed' ? (de?'Schließen':'Close') : (de?'Abbrechen':'Cancel')}</button>
  </Prompt>;
}
