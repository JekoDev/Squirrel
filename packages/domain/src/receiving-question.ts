export type ReceivingQuery={warehouseCode?:string;page?:number};

// Keep ambiguous filters local. Never silently broaden a warehouse request.
export function receivingQuestion(message:string):ReceivingQuery|'clarify'|null{
  const match=/^(?:open receiving tasks|receiving queue|offene wareneingänge|offene wareneingaenge|wareneingangsaufgaben)\b([\s\S]*)$/i.exec(message.trim());
  if(!match)return null;
  const rest=match[1]!.replace(/\?$/,'').trim();
  const parts=/^(?:(?:warehouse|lager) +([a-z0-9][a-z0-9._/-]{0,31}))?(?:(?:^| +)(?:page|seite) +([1-9][0-9]{0,8}))?$/i.exec(rest);
  return parts?{...(parts[1]?{warehouseCode:parts[1].toUpperCase()}:{}),page:Number(parts[2]??1)}:'clarify';
}
