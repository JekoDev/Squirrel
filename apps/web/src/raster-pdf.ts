export type Raster={src:string;w:number;h:number};
type Page={image:Raster;slots:boolean[]};
// Embed each unique JPEG once. Data from the application only enters the image stream.
export function rasterPdf(format:{width:number;height:number;cols:number;rows:number},pages:Page[]){
  const images=[...new Set(pages.map(p=>p.image))];
  const firstPage=3+images.length;
  const encoder=new TextEncoder();
  const chunks:BlobPart[]=[];
  let size=0;
  const offsets=[0];
  function write(data:string|Uint8Array<ArrayBuffer>) {
    const bytes=typeof data==='string'?encoder.encode(data):data;
    chunks.push(bytes);
    size+=bytes.length;
  }
  function object(body:string,stream?:Uint8Array<ArrayBuffer>) {
    offsets.push(size);
    write((offsets.length-1)+' 0 obj\n<< '+body);
    if(stream) {
      write(' /Length '+stream.length+' >>\nstream\n');
      write(stream);
      write('\nendstream');
    } else write(' >>');
    write('\nendobj\n');
  }
  write('%PDF-1.4\n%âãÏÓ\n');
  object('/Type /Catalog /Pages 2 0 R');
  object('/Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(firstPage+i*2)+' 0 R').join(' ')+']');
  for(const image of images)object('/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Width '+image.w+' /Height '+image.h,
    Uint8Array.from(atob(image.src.split(',')[1]!),c=>c.charCodeAt(0)));
  const {width,height,cols,rows}=format;
  const [pw,ph]=rows===1?[width,height]:[210,297];
  const pt=(mm:number)=>(mm*72/25.4).toFixed(4);
  pages.forEach(({slots,image},p)=>{
    object('/Type /Page /Parent 2 0 R /MediaBox [0 0 '+pt(pw)+' '+pt(ph)+'] /Resources << /XObject << /L '+(3+images.indexOf(image))+' 0 R >> >> /Contents '+(firstPage+1+p*2)+' 0 R');
    const commands=slots.map((used,i)=>{
      if(!used) return '';
      const x=(pw-cols*width)/2+(i%cols)*width;
      const y=(ph-rows*height)/2+(rows-1-Math.floor(i/cols))*height;
      return 'q '+pt(width)+' 0 0 '+pt(height)+' '+pt(x)+' '+pt(y)+' cm /L Do Q\n';
    }).join('');
    object('',encoder.encode(commands));
  });
  const start=size;
  write('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
  for(const offset of offsets.slice(1)) write(String(offset).padStart(10,'0')+' 00000 n \n');
  write('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
  return new Blob(chunks,{type:'application/pdf'});
}
