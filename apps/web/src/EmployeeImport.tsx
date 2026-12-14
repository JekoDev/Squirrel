import { useEffect, useRef, useState } from 'react';
import { ApiError, post, type Warehouse } from './api';
import { csvHeader, maxBytes, previewEmployees, type Employee } from './employee-import';
import type { Locale } from './i18n';

type Result = { password: string } | { error: 'existing' | 'stopped' };
type Props = {
  users: { username: string }[];
  warehouses: Warehouse[];
  locale: Locale;
  onAction: (action: () => Promise<unknown>, success: string) => Promise<boolean>;
};

export function EmployeeImport({ users, warehouses, locale, onAction }: Props) {
  const de = locale === 'de';
  const [rows, setRows] = useState<Employee[]>([]);
  const [results, setResults] = useState<Record<number, Result>>({});
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const messages = de ? {
    columns: 'Vier Spalten und gültige Anführungszeichen erforderlich', username: 'Ungültiger Benutzername',
    duplicate: 'Doppelt in der Datei', existing: 'Konto existiert bereits', name: 'Anzeigename prüfen',
    role: 'Unbekannte Rolle', access: 'Lagercode und Rechte prüfen', stopped: 'Import gestoppt. Benutzerliste vor dem nächsten Versuch prüfen.',
  } : {
    columns: 'Expected four columns with valid quoting', username: 'Invalid username', duplicate: 'Duplicate in file',
    existing: 'Account already exists', name: 'Check display name', role: 'Unknown role', access: 'Check warehouse codes and access',
    stopped: 'Import stopped. Check the user list before retrying.',
  };
  const reviewed = Object.keys(results).length > 0;
  const valid = rows.length > 0 && rows.every(row => !row.errors.length);
  const admins = rows.filter(row => row.role === 'admin').length;
  const reset = () => {
    setRows([]); setResults({}); setConfirmed(false); setError('');
    if (input.current) input.current.value = '';
  };
  async function load(file?: File) {
    reset();
    if (!file) return;
    if (file.size > maxBytes) { setError(de ? 'Maximal 256 KiB.' : 'Maximum 256 KiB.'); return; }
    setBusy(true);
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      setRows(previewEmployees(text, users, warehouses));
    } catch {
      setError(de ? 'UTF-8, Kopfzeile und Zeilenzahl prüfen (1–100 Personen).' : 'Check UTF-8 encoding, header and row count (1–100 people).');
    } finally { setBusy(false); }
  }
  async function create() {
    if (!valid || busy || reviewed || !confirmed || running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await onAction(async () => {
        for (const { line, username, displayName, role, warehouseGrants } of rows) {
          if (!active.current) return;
          const password = crypto.randomUUID();
          try {
            await post('/users', { username, displayName, role, warehouseGrants, password });
            setResults(prev => ({ ...prev, [line]: { password } }));
          } catch (issue) {
            const conflict = issue instanceof ApiError && issue.code === 'USERNAME_TAKEN';
            setResults(prev => ({ ...prev, [line]: { error: conflict ? 'existing' : 'stopped' } }));
            if (issue instanceof ApiError && issue.status === 401) throw issue;
            if (!conflict) break;
          }
        }
      }, de ? 'Import beendet. Bitte jede Zeile prüfen.' : 'Import ended. Review each row.');
    } finally { running.current = false; setBusy(false); }
  }
  return <details className="panel employee-import">
    <summary>{de ? 'Mitarbeiter per CSV importieren' : 'Import employees from CSV'}</summary>
    <p>{de ? '1–100 Personen, UTF-8, Komma oder Semikolon. Keine Passwörter eintragen.' : '1–100 people, UTF-8, comma or semicolon. Leave passwords out of the file.'}</p>
    <pre>{csvHeader}{'\n'}hazel,Hazel Green,operator,{warehouses[0]?.code ?? 'WH-MAIN'}:edit</pre>
    <p>{de ? 'Rollen' : 'Roles'} · viewer (view), operator, warehouse_manager, admin ({de ? 'alle Lager, Feld leer lassen' : 'all warehouses, leave field empty'}). {de ? 'Mehrere Lager' : 'Multiple sites'} · WH-A:view|WH-B:edit</p>
    <label>{de ? 'CSV auswählen' : 'Select CSV'} <input type="file" accept=".csv,text/csv" ref={input} disabled={busy || reviewed} onChange={event => void load(event.target.files?.[0])}/></label>
    {error && <p role="alert">{error}</p>}
    {!!rows.length && <>
      <div className="table-scroll"><table className="data-table"><thead><tr>
        <th>#</th><th>{de ? 'Benutzername' : 'Username'}</th><th>{de ? 'Anzeigename' : 'Display name'}</th>
        <th>{de ? 'Rolle' : 'Role'}</th><th>{de ? 'Lager' : 'Warehouses'}</th><th>Status</th>
      </tr></thead><tbody>{rows.map(row => {
        const result = results[row.line];
        return <tr key={row.line}><td>{row.line}</td><td>{row.username}</td><td>{row.displayName}</td><td>{row.role}</td>
          <td>{row.role === 'admin' ? (de ? 'Alle' : 'All') : row.access || '—'}</td>
          <td>{row.errors.length ? row.errors.map(code => messages[code]).join(' · ')
            : result ? 'password' in result ? <details><summary>{de ? 'Angelegt · Startpasswort anzeigen' : 'Created · Show initial password'}</summary><code>{result.password}</code></details> : messages[result.error]
            : reviewed || busy ? (de ? 'Ausstehend' : 'Pending') : (de ? 'Bereit' : 'Ready')}</td></tr>;
      })}</tbody></table></div>
      <p role="status">{Object.values(results).filter(r => 'password' in r).length} / {rows.length} {de ? 'angelegt' : 'created'}</p>
      <p>{de ? 'Jedes Konto wird einzeln gespeichert. Startpasswörter sicher übergeben. Nach dem Verlassen oder Leeren der Vorschau ist nur ein Zurücksetzen möglich.' : 'Accounts are saved individually. Share initial passwords securely. Once you leave or clear this preview you can only reset them.'}</p>
      {!reviewed && valid && <><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)}/> {de ? 'Rollen und Lagerrechte geprüft' : 'Roles and warehouse access reviewed'} · {admins} Admins</label>
      <button className="button button-primary" disabled={busy || !confirmed} onClick={() => void create()}>{rows.length} {de ? 'Konten anlegen' : 'Create accounts'}</button></>}
      <button className="text-button" disabled={busy} onClick={reset}>{de ? 'Vorschau und Passwörter löschen' : 'Clear preview and passwords'}</button>
    </>}
  </details>;
}
