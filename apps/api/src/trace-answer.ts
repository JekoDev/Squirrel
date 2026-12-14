import {DomainError,serialPrompt,type TraceQuestion} from '@squirrel/domain';
import {AmbiguousTraceSerial,type RecallTrace,type RecallTraceRepository} from './recall-trace-repository.ts';

type Locale='de'|'en';

export function missingTrace(locale:Locale) {
  return locale==='de'
    ? 'Keine passenden Rückverfolgungsdaten in deinen sichtbaren Lagern. Prüfe die Seriennummer oder die Kombination aus SKU und Charge.'
    : 'No matching trace evidence in your visible warehouses. Check the serial number or the SKU and lot code together.';
}

const states:Record<NonNullable<RecallTrace['serial']>['state'],[string,string]>={
  in_stock:['Auf Lager','In stock'],reserved:['Reserviert','Reserved'],pending_inspection:['Prüfung offen','Pending inspection'],
  shipped:['Versandt','Shipped'],counted_out:['Ausgezählt','Counted out'],out_of_stock:['Ausgebucht','Out of stock'],
  outside_scope:['Aktueller Standort nicht sichtbar','Current location unavailable'],unknown:['Unbekannt','Unknown'],
};

function describe(trace:RecallTrace,locale:Locale) {
  const de=locale==='de';
  const lines=['SKU '+trace.product.sku+' · '+(de?'Charge ':'Lot ')+trace.lot.lotCode];
  const serial=trace.serial;
  if (serial) {
    lines.push((de?'Seriennummer ':'Serial number ')+serial.serialNumber+' · '+states[serial.state][de?0:1]);
    if (serial.currentWarehouseCode && serial.currentLocationCode)
      lines.push(serial.currentWarehouseCode+' / '+serial.currentLocationCode);
  }
  const qty=(n:string)=>de?n.replace('.',','):n;
  lines.push((de?'Chargenbestand in sichtbaren Lagern ':'Visible lot stock ')+qty(trace.stockTotals.onHand)+' '+trace.product.uom+
    (de?' · Verfügbar ':' · Available ')+qty(trace.stockTotals.available)+' '+trace.product.uom);
  lines.push((de?'Sichtbare Bewegungen ':'Visible movements ')+trace.totalEvents);
  return lines.join('\n');
}

export function traceChoices(serial:string,issue:AmbiguousTraceSerial,locale:Locale) {
  const codes=issue.options.slice(0,5);
  const lines=[serialPrompt(serial,locale),...codes.map((sku,i)=>(i+1)+') '+sku)];
  if (issue.options.length>5) lines.push(locale==='de'
    ?'Weitere Treffer vorhanden. Für andere Artikel ergänze „SKU“ und den Artikelcode.'
    :'More matches exist. For another product include SKU and its code.');
  const prompt=lines.join('\n');
  return {prompt,codes};
}

export async function answerTrace(repo:RecallTraceRepository,tenant:string,sites:string[],input:TraceQuestion,locale:Locale) {
  const {selection,...query}=input;
  const changed=locale==='de'?'Die Treffer haben sich geändert. Bitte suche die Seriennummer erneut.'
    :'The matches changed. Please look up the serial number again.';
  try {
    const trace=await repo.getTrace(tenant,sites,{...query,limit:1});
    if (selection) return {answer:changed,clarification:true};
    return {answer:describe(trace,locale),clarification:false};
  } catch (issue) {
    if (issue instanceof DomainError && issue.code==='RECALL_TRACE_NOT_FOUND')
      return {answer:missingTrace(locale),clarification:false};
    if (!(issue instanceof AmbiguousTraceSerial) || !query.serialNumber) throw issue;
    const {prompt,codes}=traceChoices(query.serialNumber,issue,locale);
    const sku=selection && codes[selection.number-1];
    if (!sku || selection?.prompt!==prompt) return {answer:prompt,clarification:true};
    try {
      const trace=await repo.getTrace(tenant,sites,{...query,sku,limit:1});
      return {answer:describe(trace,locale),clarification:false};
    } catch (error) {
      if (error instanceof DomainError && error.code==='RECALL_TRACE_NOT_FOUND') return {answer:changed,clarification:true};
      throw error;
    }
  }
}
