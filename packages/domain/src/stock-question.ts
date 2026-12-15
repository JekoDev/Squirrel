type Locale='de'|'en';
export type StockQuestion={
  mode:'sku'|'barcode'|'product';
  query:string;
  handling?:true;
  selection?:{number:number;prompt:string};
};

export function stockHeader(request:StockQuestion,locale:Locale) {
  const label=request.mode==='sku'?'SKU':request.mode==='barcode'?'Barcode':locale==='de'?'Artikel':'Product';
  const prefix=request.handling ? (locale==='de'?'Welche Markierungen meinst du? ':'Which handling markers do you mean? ')
    : (locale==='de'?'Welchen Bestand meinst du? ':'Which stock do you mean? ');
  return prefix+label+' '+request.query;
}

export function stockQuestion(message:string,locale:Locale,history:readonly {role:string;content:string}[]=[]):StockQuestion|null {
  const text=message.trim();
  const choice=/^(\d{1,3})[.)]?$/.exec(text);
  const last=history.at(-1);
  let command=text;
  if (choice && last?.role==='assistant') {
    const markers=locale==='de'?'Welche Markierungen meinst du? ':'Which handling markers do you mean? ';
    const handling=last.content.startsWith(markers);
    const prefix=handling?markers:locale==='de'?'Welchen Bestand meinst du? ':'Which stock do you mean? ';
    if (!last.content.startsWith(prefix) || !last.content.includes('\n1) ')) return null;
    command=(handling?'Marker ':'Stock ')+last.content.split('\n')[0]!.slice(prefix.length);
  }
  const handling=/^(?:handling(?: markers)?|markers?|markierungen|gefahrenmarker) +(?:for |für )?/i.exec(command);
  const match=/^(?:stock|bestand|lagerbestand) +(sku|barcode|artikel|product)[: ]+([^\x00-\x1f\x7f]{1,100})$/i.exec(
    handling?'Stock '+command.slice(handling[0].length):command);
  if (!match) return null;
  const label=match[1]!.toLowerCase();
  const query=match[2]!.trim();
  if (!query || ((label==='sku'||label==='barcode') && /\s/.test(query))) return null;
  return {mode:label==='sku'||label==='barcode'?label:'product',query,
    ...(handling ? {handling:true as const}:{}),
    ...(choice && last ? {selection:{number:Number(choice[1]),prompt:last.content}}:{})};
}
