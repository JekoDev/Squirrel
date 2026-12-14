import {formatQuantity,parseQuantity,stockHeader,type StockQuestion} from '@squirrel/domain';
import type {ProductListItem} from './catalog-repository.ts';
import type {InventoryReadRow} from './inventory-read-repository.ts';

type Locale='de'|'en';
type Product=Pick<ProductListItem,'id'|'sku'|'barcode'|'internalBarcode'|'name'>;

export function stockMatches(products:Product[],visible:InventoryReadRow[],input:StockQuestion) {
  const ids=new Set(visible.map(row=>row.productId));
  const needle=input.query.toLowerCase();
  return products.filter(p=>{
    if (!ids.has(p.id)) return false;
    const codes=[p.barcode,p.internalBarcode];
    if (input.mode==='barcode') return codes.some(code=>code?.toLowerCase()===needle);
    if (input.mode==='sku') return p.sku.toLowerCase()===needle;
    return [p.sku,p.name,...codes].some(value=>value?.toLowerCase().includes(needle));
  }).sort((a,b)=>a.sku<b.sku?-1:a.sku>b.sku?1:0);
}

export class StockChoice extends Error {
  constructor(readonly prompt:string) { super('Stock lookup requires a product choice.'); }
}

export function stockPrompt(matches:Product[],input:StockQuestion,locale:Locale) {
  const lines=[stockHeader(input,locale),...matches.slice(0,5).map((p,i)=>
    (i+1)+') '+p.sku+' · '+p.name.replace(/\s+/g,' ').slice(0,72))];
  if (matches.length>5) lines.push(locale==='de'?'Weitere Treffer vorhanden. Bitte grenze die Suche ein.'
    :'More matches exist. Please narrow the search.');
  return lines.join('\n');
}

export function answerStock(products:Product[],visible:InventoryReadRow[],input:StockQuestion,locale:Locale) {
  const de=locale==='de';
  const matches=stockMatches(products,visible,input);
  const {selection}=input;
  if (selection && matches.length<2) return {clarification:true,answer:de
    ?'Die Treffer haben sich geändert. Bitte suche den Artikel erneut.'
    :'The matches changed. Please look up the product again.'};
  if (!matches.length) return {clarification:false,answer:de
    ?'Kein passender Artikel in deinen sichtbaren Lagern.':'No matching product in your visible warehouses.'};
  const product=selection ? matches.slice(0,5)[selection.number-1] : matches[0];
  if (matches.length>1) {
    const prompt=stockPrompt(matches,input,locale);
    if (!product || selection?.prompt!==prompt) return {clarification:true,answer:prompt};
  }
  const rows=visible.filter(row=>row.productId===product!.id);
  return {answer:new StockEvidence(rows).render(locale),clarification:false};
}

const fields=['onHand','reserved','available'] as const;
const milli=(row:InventoryReadRow,key:string)=>parseQuantity(row[key],{allowZero:true});
function locationDetail(row:InventoryReadRow) {
  return {sku:row.sku,product:row.productName,warehouse:row.warehouseCode,location:row.locationCode,
    unit:row.uom,onHand:row.onHand,reserved:row.reserved,available:row.available};
}

// Only warehouse-filtered rows enter this boundary. Never send lots or internal IDs.
export class StockEvidence {
  readonly #rows:InventoryReadRow[];
  readonly #occupied:InventoryReadRow[];
  readonly #totals:number[];
  constructor(rows:InventoryReadRow[]) {
    const first=rows[0];
    if (!first || rows.some(row=>row.productId!==first.productId || row.uom!==first.uom))
      throw new Error('Stock evidence requires one product and unit.');
    this.#rows=rows;
    this.#occupied=rows.filter(row=>milli(row,'onHand')>0);
    this.#totals=fields.map(key=>rows.reduce((sum,row)=>sum+milli(row,key),0));
  }
  get large() { return this.#rows.length>8; }
  toJSON() {
    if (!this.large) return this.#rows.map(locationDetail);
    const first=this.#rows[0]!;
    return {sku:first.sku,unit:first.uom,visibleLocations:this.#rows.length,occupiedLocations:this.#occupied.length,
      totals:Object.fromEntries(fields.map((key,i)=>[key,formatQuantity(this.#totals[i]!)])),
      omittedOccupiedLocations:Math.max(0,this.#occupied.length-8),
      locations:this.#occupied.slice(0,8).map(locationDetail)};
  }
  render(locale:Locale,budget=980,includeName=true) {
    const de=locale==='de';
    const first=this.#rows[0]!;
    const qty=(n:number)=>de?formatQuantity(n).replace('.',','):formatQuantity(n);
    const lines=[String(first.sku)+(includeName?' · '+String(first.productName).replace(/\s+/g,' ').slice(0,100):''),
      de?'Sichtbare Lager · Bestand / Reserviert / Verfügbar':'Visible warehouses · On hand / reserved / available',
      this.#totals.map(qty).join(' / ')+' '+String(first.uom)];
    let shown=0;
    for (const row of this.#occupied) {
      const line=row.warehouseCode+' / '+row.locationCode+' · '+fields.map(key=>qty(milli(row,key))).join(' / ');
      if (shown>=8 || lines.join('\n').length+line.length>budget-72) break;
      lines.push(line);
      shown++;
    }
    const omitted=this.#occupied.length-shown;
    if (omitted) lines.push(de?'Weitere Plätze im Gesamtbestand enthalten ('+omitted+').':'Totals include additional locations ('+omitted+').');
    return lines.join('\n');
  }
}

export class LocationStockSummary {
  readonly large=true;
  readonly #totals:{sku:string;unit:string;amounts:number[]}[];
  constructor(rows:InventoryReadRow[],private readonly query:string) {
    const groups=new Map<string,{sku:string;unit:string;amounts:number[]}>();
    for (const row of rows) {
      if (!milli(row,'onHand')) continue;
      const key=String(row.productId);
      const group=groups.get(key) ?? {sku:String(row.sku),unit:String(row.uom),amounts:[0,0,0]};
      if (group.unit!==row.uom) throw new Error('Inconsistent stock unit.');
      fields.forEach((field,i)=>{group.amounts[i]=group.amounts[i]!+milli(row,field);});
      groups.set(key,group);
    }
    this.#totals=[...groups.values()].sort((a,b)=>a.sku<b.sku?-1:a.sku>b.sku?1:0);
  }
  toJSON() {
    return {scope:'matching visible locations',query:this.query,stockedProducts:this.#totals.length,
      omittedProducts:Math.max(0,this.#totals.length-8),
      products:this.#totals.slice(0,8).map(({sku,unit,amounts})=>({sku,unit,
        ...Object.fromEntries(fields.map((key,i)=>[key,formatQuantity(amounts[i]!)]))}))};
  }
  render(locale:Locale,budget=980) {
    const de=locale==='de';
    const lines=[this.query,de?'Passende sichtbare Plätze · Bestand / Reserviert / Verfügbar'
      :'Matching visible locations · On hand / reserved / available'];
    if (!this.#totals.length) lines.push(de?'Kein Bestand.':'No stock.');
    let shown=0;
    for (const {sku,unit,amounts} of this.#totals) {
      const line=sku+' · '+amounts.map(n=>de?formatQuantity(n).replace('.',','):formatQuantity(n)).join(' / ')+' '+unit;
      if (shown>=8 || lines.join('\n').length+line.length>budget-80) break;
      lines.push(line);
      shown++;
    }
    const rest=this.#totals.length-shown;
    if (rest) lines.push(de?'Weitere Artikel mit Bestand ('+rest+'). Bitte SKU angeben.'
      :'More products in stock ('+rest+'). Specify a SKU.');
    return lines.join('\n');
  }
}

export function locationMatches(rows:InventoryReadRow[],query:string) {
  return rows.length<=8 ? rows.map(locationDetail) : new LocationStockSummary(rows,query);
}
