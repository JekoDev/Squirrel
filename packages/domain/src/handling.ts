// Append only. Existing bit positions are persisted by both databases.
export const handlingCodes = ['fragile', 'corrosive', 'radioactive'] as const;
export type HandlingCode = typeof handlingCodes[number];
export type Handling = { markers: HandlingCode[]; markerVersion: number };
export type MarkerUpdate = Handling & { lotId?: string };
export type HandlingDraft={kind:'catalog.handling';sku:string;productId:string;productName:string;
  lotId?:string;lotCode?:string;expectedVersion:number;current:HandlingCode[];markers:HandlingCode[]};

type MarkerIntent={sku:string;target:'product'|'lot';lotCode?:string;action:'add'|'remove';marker:HandlingCode};
const markerNames:Record<string,HandlingCode>={
  fragile:'fragile',zerbrechlich:'fragile',corrosive:'corrosive','ätzend':'corrosive',aetzend:'corrosive',
  radioactive:'radioactive',radioaktiv:'radioactive',
};

// Only explicit standalone commands create a draft. Incomplete requests stay local.
export function handlingCommand(message:string):MarkerIntent|'clarify'|null{
  const text=message.trim();
  const add=/^(?:mark|markiere)\s+(?:sku|artikel|product)\b/i.test(text);
  const remove=/^(?:remove|entferne)\s+(?:marker\b|fragile\b|zerbrechlich\b|corrosive\b|ätzend\b|aetzend\b|radioactive\b|radioaktiv\b)/i.test(text);
  if(!add&&!remove)return null;
  const match=add
    ? /^(?:mark|markiere) +(.+?) +(?:as|als) +([a-zä]+)$/i.exec(text)
    : /^(?:remove|entferne) +(?:marker +)?([a-zä]+) +(?:from|von) +(.+)$/i.exec(text);
  if(!match)return 'clarify';
  const marker=markerNames[match[add?2:1]!.toLowerCase()];
  const target=/^(?:sku|artikel|product) +([a-z0-9][a-z0-9._/-]{0,47})(?: +(?:lot|charge) +([^\s\x00-\x1f\x7f]{1,100}))?$/i.exec(match[add?1:2]!);
  if(!target||!marker||!handlingCodes.includes(marker))return 'clarify';
  return {sku:target[1]!,marker,action:add?'add':'remove',
    ...(target[2]?{target:'lot',lotCode:target[2]}:{target:'product'})};
}

export function handlingFor(row:Record<string,unknown>):Handling {
  const flags=Number(row.handling_flags ?? 0);
  const markerVersion=Number(row.handling_version ?? 1);
  if (!Number.isSafeInteger(flags) || flags<0 || flags>=2**handlingCodes.length ||
      !Number.isSafeInteger(markerVersion) || markerVersion<1) throw Error('Invalid stored handling data');
  return {markers:handlingCodes.filter((_,index)=>flags & (1<<index)), markerVersion};
}

export function markerFlags(markers:HandlingCode[]) {
  if (!Array.isArray(markers) || markers.some(code=>!handlingCodes.includes(code)) ||
    new Set(markers).size!==markers.length) throw Error('Invalid handling markers');
  return markers.reduce((mask,code)=>mask | (1<<handlingCodes.indexOf(code)),0);
}
