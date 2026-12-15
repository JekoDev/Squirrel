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
  // Parse each word once. A target is exactly "SKU value" or "SKU value Lot value".
  if(text.length>1024)return 'clarify';
  const words=text.split(/ +/);
  const markerIndex=add?words.length-1:words[1]?.toLowerCase()==='marker'?2:1;
  const separator=words[add?markerIndex-1:markerIndex+1]??'';
  if(!(add?/^(as|als)$/i:/^(from|von)$/i).test(separator))return 'clarify';
  const marker=markerNames[words[markerIndex]!.toLowerCase()];
  const subject=add?words.slice(1,markerIndex-1):words.slice(markerIndex+2);
  const target=/^(?:sku|artikel|product) ([a-z0-9][a-z0-9._/-]{0,47})(?: (?:lot|charge) ([^\s\x00-\x1f\x7f]{1,100}))?$/i.exec(subject.join(' '));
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
