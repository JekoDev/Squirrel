import {rasterPdf} from './raster-pdf.ts';
// Code 128 bar/space widths, indexed by symbol value. Stop has seven runs.
const patterns = `212222 222122 222221 121223 121322 131222 122213 122312 132212 221213
221312 231212 112232 122132 122231 113222 123122 123221 223211 221132
221231 213212 223112 312131 311222 321122 321221 312212 322112 322211
212123 212321 232121 111323 131123 131321 112313 132113 132311 211313
231113 231311 112133 112331 132131 113123 113321 133121 313121 211331
231131 213113 213311 213131 311123 311321 331121 312113 312311 332111
314111 221411 431111 111224 111422 121124 121421 141122 141221 112214
112412 122114 122411 142112 142211 241211 221114 413111 241112 134111
111242 121142 121241 114212 124112 124211 411212 421112 421211 212141
214121 412121 111143 111341 131141 114113 114311 411113 411311 113141
114131 311141 411131 211412 211214 211232 2331112`.split(/\s+/);

export function encode128(value:string) {
  if (!value || /[^ -~]/.test(value)) return null;
  const pairs = /^(\d\d)+$/.test(value);
  const symbols = pairs ? [105, ...value.match(/../g)!.map(Number)] :
    [104, ...Array.from(value, c => c.charCodeAt(0)-32)];
  const checksum = symbols.reduce((sum,n,i)=>sum+n*(i||1),0)%103;
  const runs = [...symbols, checksum, 106].map(n=>patterns[n]).join('').split('').map(Number);
  return {runs, modules: runs.reduce((a,b)=>a+b,20)};
}

export const formats = [
  {name:'A4 · 96 × 40 mm', width:96,height:40,cols:2,rows:7},
  {name:'A4 · 192 × 55 mm',width:192,height:55,cols:1,rows:5},
  {name:'100 × 50 mm',width:100,height:50,cols:1,rows:1},
];
type Format = typeof formats[number];
export function sheets(format:Format,count:number,offset:number) {
  const capacity=format.cols*format.rows;
  if (!Number.isInteger(count)||count<1||count>100||!Number.isInteger(offset)||offset<0||offset>=capacity) return [];
  return Array.from({length:Math.ceil((count+offset)/capacity)},(_,page)=>
    Array.from({length:capacity},(_,i)=>page*capacity+i-offset).map(i=>i>=0 && i<count));
}

export function renderLabel(format:Format,value:string,title:string,detail:string) {
  const code=encode128(value);
  if (!code || format.width/code.modules<0.25) return null;
  const scale=Math.ceil(format.width*12/code.modules);
  const canvas=document.createElement('canvas');
  const w=canvas.width=scale*code.modules;
  const h=canvas.height=Math.round(w*format.height/format.width);
  const ctx=canvas.getContext('2d')!;
  ctx.fillStyle='white';
  ctx.fillRect(0,0,w,h);
  ctx.fillStyle='black';
  ctx.textAlign='center';
  ctx.font='bold '+Math.round(h*.09)+'px sans-serif';
  ctx.fillText(title,w/2,h*.14,w*.91);
  ctx.font=Math.round(h*.077)+'px sans-serif';
  ctx.fillText(detail,w/2,h*.255,w*.91);
  let x=10*scale;
  code.runs.forEach((units,i)=>{
    if (i%2===0) ctx.fillRect(x,Math.round(h*.32),units*scale,Math.round(h*.46));
    x+=units*scale;
  });
  ctx.font=Math.round(h*.095)+'px monospace';
  ctx.fillText(value,w/2,h*.91,w*.92);
  return {src:canvas.toDataURL('image/jpeg',.99),w,h};
}

export function labelPdf(format:Format,image:NonNullable<ReturnType<typeof renderLabel>>,pages:boolean[][]) {
  return rasterPdf(format,pages.map(slots=>({image,slots})));
}
