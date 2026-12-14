import { useEffect, useState } from 'react';
import { ApiError, get, post } from './api';
import type { Locale } from './i18n';

type Preview = {
  tenantId: string;
  name: string;
  canReset: false;
  canPrepare?: boolean;
  previewId: string|null;
  status: 'preview_only' | 'schema_review_required';
  counts: { name: string; records: number; outstanding: number | null }[];
};

type Grant={proof:string;expiresAt:string};
type Receipt={operationId:string;digest:string;preparedAt:string;records:number;canReset:boolean};

function Preparation({de,tenantId,previewId,refresh,lock}:{de:boolean;tenantId:string;previewId:string;refresh:()=>void;lock:(active:boolean)=>void}) {
  const [typedTenant,setTypedTenant]=useState('');
  const [acceptLoss,setAcceptLoss]=useState(false);
  const [unknown,setUnknown]=useState(false);
  const [grant,setGrant]=useState<Grant>();
  const [receipt,setReceipt]=useState<Receipt>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [expired,setExpired]=useState(false);
  const text=(en:string,german:string)=>de?german:en;
  const date=(iso:string)=>new Date(iso).toLocaleTimeString(de?'de-DE':'en-US');
  useEffect(()=>{
    lock(busy || (!!grant && !expired));
    return ()=>lock(false);
  },[busy,grant,expired,lock]);
  useEffect(()=>{
    if(!grant) return;
    const timer=setTimeout(()=>{setExpired(true);setGrant(undefined);},Math.max(0,Date.parse(grant.expiresAt)-Date.now()));
    return ()=>clearTimeout(timer);
  },[grant]);
  async function send(action:'authorize'|'prepare'|'cancel'|'commit',body:unknown) {
    setBusy(true);
    setError('');
    try {
      const path='/admin/workspace/reset-'+action;
      if(action==='authorize') setGrant(await post<Grant>(path,body));
      else if(action==='prepare') setReceipt(await post<Receipt>(path,body));
      else if(action==='commit'){
        const result=await post<{completed:boolean;operationId:string}>(path,body);
        if(!result.completed || result.operationId!==receipt?.operationId) throw Error();
        window.location.reload();
      }
      else { await post(path,body); refresh(); }
    } catch(e) {
      const code=e instanceof ApiError?e.code:'';
      if(action==='commit' && !['RESET_GRANT_INVALID','RESET_PREVIEW_STALE','RESET_BUSY'].includes(code??'')) setUnknown(true);
      else if(code==='RESET_GRANT_INVALID') {setGrant(undefined);setExpired(true);}
      else if(code==='RESET_PREVIEW_STALE') setError(text('Workspace changed. Refresh the preview.','Daten haben sich geändert. Bitte Vorschau aktualisieren.'));
      else if(code==='RESET_AUTH_INVALID') setError(text('Check your password and use a fresh authenticator code. Refresh the preview before retrying.','Passwort prüfen und einen neuen Authenticator-Code verwenden. Vor dem nächsten Versuch die Vorschau aktualisieren.'));
      else if(code==='RECOVERY_RATE_LIMITED') setError(text('Too many attempts. Try again later.','Zu viele Versuche. Bitte später erneut versuchen.'));
      else if(code==='RESET_BUSY') setError(text('Maintenance is busy or work is unresolved. Review open tasks.','Der Wartungsdienst ist belegt oder es gibt ungeklärte Vorgänge. Bitte offene Aufgaben prüfen.'));
      else setError(text('Could not complete the request. Check the maintenance service.','Anfrage fehlgeschlagen. Bitte den Wartungsdienst prüfen.'));
    } finally {setBusy(false);}
  }
  if(unknown) return <section className="reset-prepare" role="alert">
    <p>{text('Result unknown. Do not retry. Ask the operator to check this operation before continuing.',
      'Ergebnis unklar. Nicht erneut ausführen. Lass den Betreiber zuerst diesen Vorgang prüfen.')}</p>
    <code>{receipt?.operationId}</code>
  </section>;
  return <section className="reset-prepare" aria-busy={busy}>
    <h4>{text('Verify a backup','Sicherung prüfen')}</h4>
    <p>{text('The service briefly blocks changes to this workspace, creates an encrypted backup and tests recovery in isolation. No records are deleted.',
      'Der Dienst sperrt kurzzeitig Änderungen in diesem Arbeitsbereich, erstellt eine verschlüsselte Sicherung und prüft die Wiederherstellung isoliert. Es werden keine Daten gelöscht.')}</p>
    {expired ? <p role="status">{text('Confirmation expired. Refresh the preview to start again.','Bestätigung abgelaufen. Bitte die Vorschau aktualisieren.')}</p> :
      !grant ? <form onSubmit={event=>{
        event.preventDefault();
        const fields=new FormData(event.currentTarget);
        const otp=fields.get('otp');
        event.currentTarget.reset();
        void send('authorize',{previewId,currentPassword:fields.get('currentPassword'),...(otp?{otp}:{})});
      }}>
        <label>{text('Current password','Aktuelles Passwort')}<input type="password" autoComplete="current-password" name="currentPassword" required maxLength={128} disabled={busy}/></label>
        <label>{text('Authenticator code, if enabled','Authenticator-Code, falls aktiviert')}<input name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} disabled={busy}/></label>
        <button className="button button-secondary" disabled={busy}>{text('Confirm identity','Identität bestätigen')}</button>
      </form> : <>
        <p>{text('Identity confirmed until ','Identität bestätigt bis ')}{date(grant.expiresAt)}</p>
        {receipt ? <div className="reset-receipt" role="status">
          <strong>{text('Recovery verified','Wiederherstellung geprüft')}</strong>
          <p>{date(receipt.preparedAt)} · {receipt.records.toLocaleString(de?'de-DE':'en-US')} {text('records','Datensätze')}</p>
          <details><summary>{text('Verification details','Prüfdetails')}</summary>
            <p>{text('Operation','Vorgang')} <code>{receipt.operationId}</code></p>
            <p>SHA-256 · {text('Data snapshot','Datenstand')} <code>{receipt.digest}</code></p>
          </details>
          <p>{text('Closing this confirmation retains the backup.','Beim Beenden bleibt die Sicherung erhalten.')}</p>
        </div> : <button type="button" className="button button-primary" disabled={busy} onClick={()=>void send('prepare',{proof:grant.proof})}>
          {text('Create and verify backup','Sicherung erstellen und prüfen')}
        </button>}
        {receipt?.canReset && <fieldset className="reset-final" disabled={busy}>
          <legend>{text('Permanently clear workspace','Arbeitsbereich endgültig leeren')}</legend>
          <p>{text('This deletes all business data, accounts and history in this workspace. Everyone will be signed out. Unsynced work will be lost. You need a new setup code from the operator.',
            'Alle Geschäftsdaten, Konten und der Verlauf dieses Arbeitsbereichs werden gelöscht. Alle werden abgemeldet. Nicht synchronisierte Arbeit geht verloren. Für die Neueinrichtung brauchst du einen neuen Code vom Betreiber.')}</p>
          <label>{text('Type the exact workspace ID','Gib die genaue Mandanten-ID ein')} <strong>{tenantId}</strong>
            <input autoComplete="off" name="typedTenant" value={typedTenant} onChange={event=>setTypedTenant(event.target.value)} />
          </label>
          <label><input type="checkbox" name="acceptLoss" checked={acceptLoss} onChange={event=>setAcceptLoss(event.target.checked)}/>
            {text('I understand that all current access and unsynced work will be lost.','Ich verstehe, dass alle bisherigen Zugänge und nicht synchronisierten Vorgänge verloren gehen.')}</label>
          <button type="button" className="button" disabled={busy || typedTenant!==tenantId || !acceptLoss}
            onClick={()=>void send('commit',{proof:grant.proof,operationId:receipt.operationId,digest:receipt.digest,typedTenant,acceptLoss})}>
            {text('Delete workspace data and sign everyone out','Daten löschen und alle abmelden')}
          </button>
        </fieldset>}
        <button type="button" className="button button-secondary" disabled={busy} onClick={()=>void send('cancel',{proof:grant.proof})}>
          {receipt && !receipt.canReset?text('Finish','Beenden'):text('Cancel','Abbrechen')}
        </button>
      </>}
    {busy && <p role="status">{text('Processing…','Wird verarbeitet …')}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function WorkspaceResetPreview({locale}:{locale:Locale}) {
  const de = locale === 'de';
  const [data,setData] = useState<Preview>();
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const [locked,setLocked] = useState(false);
  const pending = data?.counts.filter(row=>row.outstanding!==null && row.outstanding>0) ?? [];
  const labels: Record<string,string> = {
    orders: de?'Reservierte Aufträge':'Reserved orders',
    purchase_orders: de?'Offene Bestellungen':'Open purchase orders',
    putaway_tasks: de?'Einlagerungen':'Putaway tasks',
    quality_inspections: de?'Qualitätsprüfungen':'Quality inspections',
    workflow_runs: de?'Laufende Workflows':'Active workflows',
    workflow_approvals: de?'Ausstehende Freigaben':'Pending approvals',
    background_jobs: de?'Hintergrundaufträge':'Background jobs',
    event_outbox: de?'Ereignisse im Postausgang':'Outbound events',
    connector_runs: de?'Zu prüfende Integrationsläufe':'Connector runs to review',
  };

  async function load() {
    setBusy(true);
    setFailed(false);
    setData(undefined);
    try {
      setData(await get<Preview>('/admin/workspace/reset-preview'));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return <details className="panel reset-preview">
    <summary>{data?.canPrepare?(de?'Arbeitsbereich zurücksetzen · Sicherungsprobe':'Reset workspace · Backup check'):(de ? 'Arbeitsbereich zurücksetzen · Nur Vorschau' : 'Reset workspace · Preview only')}</summary>
    <p>{de ? 'Die Vorschau zählt die Daten dieses Arbeitsbereichs. Sie ändert keine Daten. Zurücksetzen erfordert eine Freischaltung durch den Betreiber und eine geprüfte Sicherung.'
      : 'Count records without changing any data. A reset requires operator activation and a verified backup.'}</p>
    <button className="button button-secondary" type="button" disabled={busy || locked} onClick={()=>void load()}>
      {busy ? (de ? 'Wird gezählt …' : 'Counting …') : (de ? 'Datenumfang prüfen' : 'Review workspace data')}
    </button>
    {failed && <p role="alert">{de ? 'Vorschau konnte nicht geladen werden.' : 'Could not load preview.'}</p>}
    {data && <div>
      <h3>{data.name} · {data.tenantId}</h3>
      {data.status==='schema_review_required'
        ? <p role="alert">{de ? 'Datenbankschema prüfen. Eine vollständige Vorschau ist nicht möglich.' : 'Review the database schema. A complete preview is unavailable.'}</p>
        : <>
          <p role="status">{de ? 'Betroffene Bereiche' : 'Affected areas'} · {data.counts.length} {de ? 'Tabellen' : 'tables'}</p>
          <dl>{[
            ['user_accounts',de?'Benutzerkonten':'User accounts'],
            ['warehouses',de?'Lager':'Warehouses'],
            ['products',de?'Artikel':'Products'],
            ['customers',de?'Kunden':'Customers'],
            ['orders',de?'Aufträge':'Orders'],
            ['inventory_movements',de?'Bestandsbewegungen':'Stock movements'],
          ].map(([key,title])=><div key={key}><dt>{title}</dt><dd>{data.counts.find(row=>row.name===key)?.records}</dd></div>)}</dl>
          <p>{de ? 'Ein vollständiges Zurücksetzen würde auch alle Konten, Sitzungen und Automatisierungen dieses Mandanten entfernen. Sicherungen und bereits exportierte Dateien bleiben erhalten.'
            : 'A full reset would also remove all accounts, sessions and automations in this workspace. Backups and existing exports would remain.'}</p>
          <strong>{de ? 'Offene Vorgänge und ausstehende Prüfungen' : 'Open work and items to review'}</strong>
          {pending.length ? <ul>{pending.map(row=>
            <li key={row.name}>{labels[row.name] ?? row.name} · {row.outstanding}</li>)}</ul>
            : <p>{de ? 'Keine offenen Vorgänge in den geprüften Bereichen.' : 'No open work in the areas checked.'}</p>}
          <details><summary>{de ? 'Alle Tabellen anzeigen' : 'Show all tables'}</summary>
            <div className="table-scroll"><table className="data-table">
              <thead><tr><th>{de?'Tabelle':'Table'}</th><th>{de?'Datensätze':'Records'}</th><th>{de?'Offen':'Outstanding'}</th></tr></thead>
              <tbody>{data.counts.map(row=><tr key={row.name}><td>{row.name}</td><td>{row.records}</td><td>{row.outstanding ?? '—'}</td></tr>)}</tbody>
            </table></div>
          </details>
          {data.canPrepare && data.previewId && <Preparation de={de} tenantId={data.tenantId} previewId={data.previewId} refresh={()=>void load()} lock={setLocked}/>}
        </>}
    </div>}
  </details>;
}
