type Locale='de'|'en';
type History=readonly {role:string;content:string}[];
export type TraceQuestion={
  serialNumber?:string; lotCode?:string; sku?:string;
  selection?:{number:number;prompt:string};
  question?:string;
};

export function serialPrompt(serial:string,locale:Locale) {
  return locale==='de' ? 'Welche SKU meinst du für die Seriennummer '+serial+'?'
    : 'Which SKU do you mean for serial number '+serial+'?';
}

function direct(text:string,locale:Locale):TraceQuestion|null {
  if (/^(?:(?:verfolge|trace|find|suche) )?(?:(?:die|the) )?(?:serial(?: number)?|seriennummer)[:?!]?$/i.test(text))
    return {question:locale==='de'?'Welche Seriennummer möchtest du suchen?':'Which serial number should I look up?'};
  const partial=/^(?:charge|lot|batch)[: ]+([a-z0-9._/-]{1,64})[?!]?$/i.exec(text);
  if (partial) {
    const lotCode=partial[1]!.toUpperCase();
    return {lotCode,question:locale==='de'?'Welche SKU gehört zur Charge '+lotCode+'? Antworte mit „SKU“ und dem Artikelcode.'
      :'Which SKU belongs to lot '+lotCode+'? Reply with “SKU” and the product code.'};
  }
  const serial=/^(?:(?:verfolge|trace|find|suche) )?(?:(?:die|the) )?(?:seriennummer|serial(?: number)?)[: ]+([a-z0-9._/-]{1,120})(?: (?:sku|artikelnummer)[: ]+([a-z0-9._/-]{1,48}))?[?!]?$/i.exec(text);
  if (serial) return {serialNumber:serial[1]!,...(serial[2]?{sku:serial[2].toUpperCase()}:{})};
  const lot=/^(?:charge|lot|batch)[: ]+([a-z0-9._/-]{1,64}) (?:sku|artikelnummer)[: ]+([a-z0-9._/-]{1,48})[?!]?$/i.exec(text);
  return lot ? {lotCode:lot[1]!.toUpperCase(),sku:lot[2]!.toUpperCase()} : null;
}

function selector(text:string,locale:Locale,history:History):TraceQuestion|null {
  const previous=history.at(-2),last=history.at(-1);
  if (previous?.role==='user' && last?.role==='assistant') {
    const prior=direct(previous.content.trim().replace(/\s+/g,' '),locale);
    if (prior?.question && last.content===prior.question) {
      if (prior.lotCode) {
        const sku=/^sku[: ]+([a-z0-9._/-]{1,48})$/i.exec(text);
        if (sku) return {lotCode:prior.lotCode,sku:sku[1]!.toUpperCase()};
      } else if (/^[a-z0-9._/-]{1,120}$/i.test(text)) return direct(text,locale) ?? {serialNumber:text};
    }
  }
  return direct(text,locale);
}

// A numbered reply supplies an ordinal only. The server rebuilds all options from visible evidence.
export function traceQuestion(message:string,locale:Locale,history:History=[]):TraceQuestion|null {
  const text=message.trim().replace(/\s+/g,' ');
  const query=selector(text,locale,history);
  if (query || !/^\d{1,3}[.)]?$/.test(text)) return query;
  // A model-routed question can leave only the local assistant prompt in history.
  const last=history.at(-1);
  if (last?.role!=='assistant') return null;
  const header=last.content.split('\n',1)[0]!;
  const prefix=serialPrompt('',locale).slice(0,-1);
  if (!header.startsWith(prefix) || !header.endsWith('?')) return null;
  const serialNumber=header.slice(prefix.length,-1);
  if (!serialNumber || serialNumber.length>120 || !last.content.startsWith(header+'\n1) ')) return null;
  return {serialNumber,selection:{number:parseInt(text,10),prompt:last.content}};
}
