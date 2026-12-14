function trimPunctuation(text:string, marks='?!.') {
  let end = text.length;
  while (end && marks.includes(text[end-1]!)) end--;
  return text.slice(0,end);
}

type Locale = 'de' | 'en';
type History = readonly { role: string; content: string }[];

const dateToken = /(?:^|\s)(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4})(?=\s|$)/g;
function isoDate(raw:string) {
  if (!raw.includes('.')) return raw;
  const [day,month,year] = raw.split('.');
  return year+'-'+month!.padStart(2,'0')+'-'+day!.padStart(2,'0');
}

function validDay(day:string) {
  const utc = new Date(day+'T00:00:00.000Z');
  return !day.startsWith('0000') && Number.isFinite(utc.getTime()) && utc.toISOString().slice(0,10)===day;
}

const valuationTopic = /\b(?:lagerwert|lagerbewertung|bestandswert|(?:inventory|stock) valu(?:e|ation))\b/i;
const warehouseToken = /(?:^|\s)(?:(?:in|im|für|for) )?(?:(?:lager|warehouse) ([a-z0-9][a-z0-9._/-]{0,31})|(wh-[a-z0-9._/-]{1,29}))(?=\s|$)/gi;
type Scope = { codes:string[]; dates:string[] };

function valuationScope(message:string): Scope|null {
  if (!valuationTopic.test(message)) return null;
  let rest = trimPunctuation(message.trim().replace(/\s+/g,' '),'?!')
    .replace(/^(?:wie hoch (?:ist|war) (?:der |unser )?|zeige? (?:mir )?(?:den |die )?|what (?:is|was) (?:the |our )?|show (?:me )?(?:the )?)/i,'')
    .replace(valuationTopic,' ').trim().replace(/\s+/g,' ');
  // Consume explicit warehouse codes first, even when they resemble a date.
  const codes = Array.from(rest.matchAll(warehouseToken), m=>(m[1] ?? m[2])!.toUpperCase());
  rest = rest.replace(warehouseToken,' ');
  const dates = Array.from(rest.matchAll(dateToken),m=>isoDate(m[1]!));
  rest = rest.replace(dateToken,' ').replace(/\s+/g,' ').trim();
  if (dates.length) rest = rest.replace(/\b(?:am|zum|as of|on)\b/gi,' ');
  if (codes.length>1 || dates.length>1) rest = rest.replace(/\b(?:und|oder|or|and)\b/gi,' ');
  if (rest.trim() || codes.length>8) return null;
  return { codes:[...new Set(codes)], dates };
}

function resolveScope(scope:Scope, locale:Locale) {
  const {codes,dates} = scope;
  const asOf = dates[0];
  const de = locale==='de';
  if (codes.length>1) {
    const prompt = de ? 'Welches der genannten Lager meinst du?' : 'Which of the listed warehouses do you mean?';
    return { question:[prompt,...codes.map((code,i)=>(i+1)+') '+code)].join('\n'), needs:'warehouse' };
  }
  const warehouseCode = codes[0] ?? '';
  if (dates.length>1 || (asOf && (!validDay(asOf) || Date.parse(asOf+'T00:00:00Z')+86400000>Date.now()))) {
    const label = warehouseCode || (de ? 'Alle sichtbaren Lager' : 'All visible warehouses');
    return { question:label+' · '+(de
      ? 'Welchen abgeschlossenen UTC-Tag meinst du? Antworte mit TT.MM.JJJJ oder JJJJ-MM-TT.'
      : 'Which completed UTC day do you mean? Reply with YYYY-MM-DD.'), needs:'day' };
  }
  return { warehouseCode, asOf };
}

export function valuationQuestion(message: string, locale: Locale, history:History=[]) {
  const direct = valuationTopic.test(message);
  if (direct) {
    const scope = valuationScope(message);
    if (scope) return resolveScope(scope,locale);
    return { question:locale==='de'
      ? 'Bitte nenne Lagercode und optional einen abgeschlossenen UTC-Tag, etwa „Lagerwert Lager WH-MAIN am 31.12.2025“. Ohne Datum gilt der aktuelle Bestand.'
      : 'Specify a warehouse and optionally a completed UTC date, e.g. “Stock value warehouse WH-MAIN as of 2025-12-31”. Omit the date for current stock.' };
  }
  // Rebuild only a continuous sequence of our own prompts. Never inherit
  // a filter from an unrelated answer or treat a supplied code as a grant.
  const prior = history.slice(-8);
  let start = prior.length-1;
  while (start>=0 && (prior[start]!.role!=='user' || !valuationTopic.test(prior[start]!.content))) start--;
  if (start<0) return null;
  const scope = valuationScope(prior[start]!.content);
  if (!scope) return null;
  const turns = [...prior,{role:'user',content:message}];
  for (let i=start+1;i<turns.length;i+=2) {
    const prompt = resolveScope(scope,locale);
    const reply = turns[i+1];
    if (!prompt.question || turns[i]!.role!=='assistant' || turns[i]!.content!==prompt.question || reply?.role!=='user') return null;
    const value = reply.content.trim();
    if (prompt.needs==='warehouse') {
      if (!/^\d{1,3}[.)]?$/.test(value)) return null;
      const chosen = scope.codes[parseInt(value,10)-1];
      if (chosen) scope.codes=[chosen];
    } else {
      if (!/^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4})$/.test(value)) return null;
      scope.dates=[isoDate(value)];
    }
  }
  return resolveScope(scope,locale);
}

export const shipmentPeriodQuestion = {
  de: 'Für welchen UTC-Zeitraum möchtest du die Versandwerte sehen?\n1) Heute\n2) Gestern\n3) Letzte 7 Tage\n4) Letzte 30 Tage\n5) Vormonat\nOder gib zwei Daten als TT.MM.JJJJ oder JJJJ-MM-TT an.',
  en: 'Which UTC period should I use for shipment values?\n1) Today\n2) Yesterday\n3) Last 7 days\n4) Last 30 days\n5) Previous month\nOr enter two dates in YYYY-MM-DD format.',
};
const periods = [
  ['today', /\b(?:today(?:['’]s)?|heute)\b/i],
  ['yesterday', /\b(?:yesterday(?:['’]s)?|gestern)\b/i],
  ['last_7_days', /\b(?:last 7 days|letzten? 7 tage[n]?)\b/i],
  ['last_30_days', /\b(?:last 30 days|letzten? 30 tage[n]?)\b/i],
  ['previous_month', /\b(?:previous month|last month|vormonat|letzten? monat)\b/i],
  ['month_to_date', /\b(?:month to date|this month|diesen monat|laufenden monat)\b/i],
] as const;
const topic = /\b(?:versandwerte?|shipment values?|value of (?:the )?shipments)\b/i;
const filterQuestion = {
  de: 'Bitte nenne einen Zeitraum und höchstens einen Lagercode, zum Beispiel „Versandwerte heute Lager WH-MAIN“. Ohne Lagercode werden alle sichtbaren Lager berücksichtigt.',
  en: 'Please specify one period and at most one warehouse code, for example “Shipment values today warehouse WH-MAIN”. Without a code the report covers all visible warehouses.',
};

// Only a direct question or the immediately preceding period prompt can select a report.
export function shipmentQuestion(message: string, history: History, locale: Locale) {
  let text = message.trim();
  const prior = history.at(-2);
  const last = history.at(-1);
  if (!topic.test(text) && last?.role === 'assistant' && last.content === shipmentPeriodQuestion[locale]
      && prior?.role === 'user' && topic.test(prior.content) && text.length <= 64
      && (/^[1-5][.)]?$/.test(text) || periods.some(([,pattern]) => pattern.test(text)) || trimPunctuation(text).match(dateToken))) {
    const option = /^[1-5][.)]?$/.test(text) ? periods[Number(text[0])-1] : undefined;
    text = trimPunctuation(prior.content) + ' ' + (option ? option[0].replaceAll('_',' ') : text);
  }
  if (!topic.test(text)) return null;
  let rest = trimPunctuation(text.toLowerCase().replace(topic, ' ')).replace(/\s+/g,' ').trim();
  const ask = { question: filterQuestion[locale] };
  const codes = Array.from(rest.matchAll(warehouseToken));
  if (codes.length>1) return ask;
  const warehouseCode = (codes[0]?.[1] ?? codes[0]?.[2])?.toUpperCase();
  rest = rest.replace(warehouseToken,' ');
  const dates = Array.from(rest.matchAll(dateToken),m=>isoDate(m[1]!));
  if (dates.some(day=>!validDay(day)) || (dates.length===2 &&
      (dates[0]! > dates[1]! || Date.parse(dates[1]!)-Date.parse(dates[0]!)>365*86400000))) return ask;
  const matches = periods.filter(([,pattern]) => pattern.test(rest));
  if (matches.length > 1 || (dates.length && (dates.length !== 2 || matches.length))) return ask;
  const period = matches[0];
  if (period) rest = rest.replace(period[1], ' ');
  rest = rest.replace(dateToken, ' ').replace(/\b(?:please|show|give|me|the|for|from|to|in|of|what|is|are|report|zeige?|gib|mir|bitte|die|den|der|im|für|vom|von|bis|zum|wie|hoch|ist|sind|war|waren|bericht|utc)\b/g,' ').trim();
  if (rest) return ask;
  if (!period && !dates.length) return { question: shipmentPeriodQuestion[locale] };
  return { period: period?.[0] ?? 'custom' as const, from: dates[0], to: dates[1], warehouseCode };
}
