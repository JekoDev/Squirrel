import type {Confirmation} from '../../api/src/order-confirmations.ts';
import type {Raster} from './raster-pdf.ts';

export function confirmationPages(doc:Confirmation):Raster[]{
  const de=doc.locale==='de';
  const t=(g:string,e:string)=>de?g:e;
  const date=(iso:string)=>new Intl.DateTimeFormat(doc.locale,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(iso));
  const amount=(n:number|null)=>n===null?'—':Math.floor(n/100).toLocaleString(doc.locale)+(de?',':'.')+String(n%100).padStart(2,'0');
  const pages:Raster[]=[];
  const canvas=document.createElement('canvas');
  const w=canvas.width=1240,h=canvas.height=1754;
  const ctx=canvas.getContext('2d')!;
  const green='#114936',ink='#132e28',muted='#465f58';
  const rect=(x:number,y:number,width:number,height:number,color:string)=>{
    ctx.fillStyle=color;ctx.fillRect(x,y,width,height);
  };
  function text(value:string,x:number,y:number,size:number,width:number,color=ink,bold=false,right=false){
    ctx.fillStyle=color;ctx.textAlign=right?'right':'left';
    ctx.font=(bold?'bold ':'')+size+'px Arial, sans-serif';
    ctx.fillText(value,x,y,width);
  }
  function wrap(value:string,width:number,size:number){
    ctx.font=size+'px Arial, sans-serif';
    const result:string[]=[];
    let current='';
    for(const c of value){
      if(current && ctx.measureText(current+c).width>width){
        const space=current.lastIndexOf(' ');
        if(space>0){
          result.push(current.slice(0,space));current=current.slice(space+1);
        }else{
          result.push(current);current='';
        }
      }
      current+=c;
    }
    result.push(current);
    return result;
  }
  let y=0;
  function header(){
    rect(0,0,w,h,'white');
    rect(0,0,w,18,green);
    text('Squirrel',80,103,36,200,green,true);
    text(doc.workspace,1160,103,27,825,green,true,true);
    if(!pages.length){
      text(t('Auftragsbestätigung','Order confirmation'),80,204,52,1070,ink,true);
      text(doc.documentNumber,80,252,24,815,muted);
      text(date(doc.issuedAt),1160,252,24,245,muted,false,true);
      rect(80,292,1080,2,'#b3c9c0');
      text(t('KUNDE','CUSTOMER'),80,350,19,490,muted,true);
      text(t('AUFTRAG','ORDER'),712,350,19,440,muted,true);
      const customer=wrap(doc.customer,565,28);
      customer.forEach((s,i)=>text(s,80,395+i*35,28,580));
      text(doc.orderNumber,712,395,28,440,ink,true);
      text(date(doc.orderedAt)+' · '+doc.warehouse,712,438,23,440,muted);
      y=Math.max(500,420+customer.length*35);
    }else{
      text(doc.documentNumber,80,156,22,765,muted);
      text(doc.orderNumber,1160,156,23,300,ink,true,true);
      y=194;
    }
    rect(80,y,1080,64,green);
    text(t('Artikel','Item'),100,y+41,23,370,'white',true);
    for(const [x,label] of [[675,t('Menge','Quantity')],[848,t('Einzelpreis','Unit price')],[962,t('Steuer','Tax')],[1140,t('Netto','Net')]] as const)
      text(label,x,y+41,21,140,'white',true,true);
    y+=64;
  }
  function finish(){
    rect(80,1594,1080,2,'#b3c9c0');
    text(t('Preisangaben in ','Prices in ')+doc.currency+t(' · Keine Rechnung',' · Not an invoice'),80,1642,22,810,muted);
    text(t('Seite ','Page ')+(pages.length+1),1160,1642,22,210,muted,false,true);
    pages.push({w,h,src:canvas.toDataURL('image/jpeg',.95)});
  }
  header();
  for(const [i,l] of doc.lines.entries()){
    const name=wrap(l.name,380,23);
    const sku=wrap(l.sku,375,20);
    const height=36+name.length*29+sku.length*26;
    if(y+height+(i===doc.lines.length-1?210:0)>1540){finish();header();}
    if(i%2===0)rect(80,y,1080,height,'#f1f7f4');
    const base=y+37;
    name.forEach((s,n)=>text(s,100,base+n*29,23,385));
    sku.forEach((s,n)=>text(s,100,base+name.length*29+n*26,20,385,muted));
    text((de?l.quantity.replace('.',','):l.quantity)+' '+l.uom,675,base,22,175,ink,false,true);
    text(amount(l.unitPriceMinor),848,base,22,158,ink,false,true);
    text(l.taxRateBps===null?'—':(l.taxRateBps/100).toLocaleString(doc.locale)+' %',962,base,21,99,ink,false,true);
    text(amount(l.netMinor),1140,base,22,166,ink,true,true);
    y+=height;
  }
  if(doc.totals){
    const totals=doc.totals;
    for(const [label,n,bold] of [[t('Netto','Net'),totals.netMinor,false],[t('Steuer','Tax'),totals.taxMinor,false],
      [t('Gesamt','Total')+' · '+doc.currency,totals.grossMinor,true]] as const){
      y+=55;
      text(label,660,y,26,245,green,bold);
      text(amount(n),1140,y,27,230,green,bold,true);
    }
  }else{
    text(t('Preise oder Steuersätze unvollständig. Kein Gesamtbetrag ausgewiesen.',
      'Prices or tax rates are incomplete. No total is shown.'),90,y+72,24,1060,muted);
  }
  finish();
  return pages;
}
