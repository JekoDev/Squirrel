import { useEffect, useState } from 'react';
import { get, put } from './api.ts';

type Quota={userId:string;username:string;role:string;dailyLimit:number|null;used:number;remaining:number|null;day:string};
type Access={destination:string;currentUserId:string;accounts:Quota[]};

export function BrainQuotas({destination,admin,de,busy}:{destination:string;admin:boolean;de:boolean;busy:boolean}){
  const [data,setData]=useState<Access>();
  const [selected,setSelected]=useState('');
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState(false);
  const [saved,setSaved]=useState('');
  const text=(en:string,german:string)=>de?german:en;
  useEffect(()=>{
    if(busy||saving)return;
    let active=true;
    const refresh=async()=>{
      try{
        const result=await get<Access>('/brain/quotas');
        if(!active)return;
        if(result.destination!==destination) throw Error();
        setData(result);
        setError(false);
      }catch{if(active)setError(true);}
    };
    void refresh();
    window.addEventListener('focus',refresh);
    return ()=>{active=false;window.removeEventListener('focus',refresh);};
  },[destination,busy,saving]);
  const me=data?.accounts.find(row=>row.userId===data.currentUserId);
  const target=data?.accounts.find(row=>row.userId===selected);
  const summary=(row:Quota)=>row.dailyLimit===0?text('Access disabled','Zugriff gesperrt'):
    row.remaining===null?text('No limit','Ohne Limit'):
    text(`${row.remaining} of ${row.dailyLimit} input tokens left`,`Noch ${row.remaining} von ${row.dailyLimit} Eingabetokens`);
  const change=async(dailyLimit:number)=>{
    if(!target||saving)return;
    setSaving(true);setError(false);setSaved('');
    try{
      const updated=await put<Quota>('/brain/quotas',{destination,userId:target.userId,dailyLimit});
      setData(current=>current&&({...current,accounts:current.accounts.map(q=>q.userId===updated.userId?updated:q)}));
      setSaved(updated.username+' · '+summary(updated));
    }catch{setError(true);}
    finally{setSaving(false);}
  };
  return <section className="brain-quota">
    {me&&<strong>{text('External model','Externes Modell')} · {summary(me)}</strong>}
    <p>{text('Message and conversation history count. Reset at 00:00 UTC. Provider billing may differ.',
      'Nachricht und mitgesendeter Verlauf zählen. Täglich neu um 00:00 UTC. Die Anbieterabrechnung kann abweichen.')}</p>
    {error&&<p role="alert">{text('Check the provider and reload the page.','Anbieter prüfen und Seite neu laden.')}</p>}
    {admin&&data&&<details className="assistant-provider-options">
      <summary>{text('Manage access and daily limits','Zugriff und Tageslimits verwalten')}</summary>
      <label>{text('Account','Konto')}
        <select value={selected} disabled={saving} onChange={event=>{setSelected(event.target.value);setSaved('');}}>
          <option value="">{text('Select an account','Konto auswählen')}</option>
          {data.accounts.map(q=><option key={q.userId} value={q.userId}>{q.username} · {summary(q)}</option>)}
        </select>
      </label>
      {target&&<form key={target.userId+'-'+target.dailyLimit} onSubmit={event=>{
        event.preventDefault();void change(Number(new FormData(event.currentTarget).get('limit')));
      }}>
        <label>{text('Input tokens per day','Eingabetokens pro Tag')}
          <input type="number" name="limit" min="1" max="10000000" required disabled={saving} defaultValue={target.dailyLimit||2000}/>
        </label>
        <span>{text('Used today','Heute verbraucht')} · {target.used}</span>
        <button type="submit" className="button button-primary" disabled={saving}>{text('Allow with limit','Mit Limit freigeben')}</button>
        <button type="button" className="button button-secondary" disabled={saving||target.dailyLimit===0} onClick={()=>void change(0)}>{text('Revoke access','Zugriff entziehen')}</button>
      </form>}
      {saved&&<p role="status">{saved}</p>}
    </details>}
  </section>;
}
