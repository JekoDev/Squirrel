type Locale='de'|'en';
export type StockQuestion={
  mode:'sku'|'barcode'|'product';
  query:string;
  selection?:{number:number;prompt:string};
};

export function stockHeader(request:StockQuestion,locale:Locale) {
  const label=request.mode==='sku'?'SKU':request.mode==='barcode'?'Barcode':locale==='de'?'Artikel':'Product';
  return (locale==='de'?'Welchen Bestand meinst du? ':'Which stock do you mean? ')+label+' '+request.query;
}

export function stockQuestion(message:string,locale:Locale,history:readonly {role:string;content:string}[]=[]):StockQuestion|null {
  const text=message.trim();
  const choice=/^(\d{1,3})[.)]?$/.exec(text);
  const last=history.at(-1);
  let command=text;
  if (choice && last?.role==='assistant') {
    const prefix=locale==='de'?'Welchen Bestand meinst du? ':'Which stock do you mean? ';
    if (!last.content.startsWith(prefix) || !last.content.includes('\n1) ')) return null;
    command='Stock '+last.content.split('\n')[0]!.slice(prefix.length);
  }
  const match=/^(?:stock|bestand|lagerbestand) +(sku|barcode|artikel|product)[: ]+([^\x00-\x1f\x7f]{1,100})$/i.exec(command);
  if (!match) return null;
  const label=match[1]!.toLowerCase();
  const query=match[2]!.trim();
  if (!query || ((label==='sku'||label==='barcode') && /\s/.test(query))) return null;
  return {mode:label==='sku'||label==='barcode'?label:'product',query,
    ...(choice && last ? {selection:{number:Number(choice[1]),prompt:last.content}}:{})};
}
