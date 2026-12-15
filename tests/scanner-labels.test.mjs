import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {formats,renderLabel} from '../apps/web/src/labels.ts';

// Node loads the CommonJS build of ZXing. The Chrome check exercises Vite's browser build.
const {localBarcodeReader}=createRequire(import.meta.url)('../apps/web/src/local-barcode.ts');
const {BarcodeFormat,QRCodeWriter,DataMatrixWriter}=createRequire(new URL('../apps/web/package.json',import.meta.url))('@zxing/library');

test('fallback camera reads printed Code 128 labels, QR and Data Matrix without logging misses',async t=>{
  const warnings=t.mock.method(console,'warn',()=>{});
  // Rasterize the actual label rectangles. The text and JPEG encoder are outside this test.
  let frame,decoded;
  const context={
    fillRect(x,y,width,height){
      for(let row=y;row<y+height;row++){
        const offset=(row*frame.videoWidth+x)*4;
        frame.data.fill(this.fillStyle==='white'?255:0,offset,offset+width*4);
      }
    },
    fillText(){},
    drawImage(video,x,y,w,h){
      assert.ok(video===frame);
      const {videoWidth,videoHeight,data}=video;
      if(w===videoWidth&&h===videoHeight){decoded=video;return;}
      const pixels=new Uint32Array(data.buffer),scaled=new Uint32Array(w*h);
      for(let i=0;i<h;i++)for(let j=0;j<w;j++){
        scaled[i*w+j]=pixels[Math.floor(i*videoHeight/h)*videoWidth+Math.floor(j*videoWidth/w)];
      }
      decoded={data:new Uint8ClampedArray(scaled.buffer)};
    },
    getImageData(){return decoded;},
  };
  const previous=globalThis.document;
  t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
  globalThis.document={createElement(tag){
    assert.equal(tag,'canvas');
    return {
      getContext(){
        if(this.width)frame={videoWidth:this.width,videoHeight:this.height,data:new Uint8ClampedArray(this.width*this.height*4)};
        return context;
      },
      toDataURL(){return '';},
    };
  }};
  const reader=localBarcodeReader();
  for(const value of ['00123456789012','SQ-0123456789ABCDEF','A-01-01']){
    assert.ok(renderLabel(formats[0],value,'Item','Location'));
    assert.deepEqual(await reader.detect(frame),[{rawValue:value}]);
    frame.data.fill(255);
    assert.deepEqual(await reader.detect(frame),[]);
  }
  for(const [writer,format] of [[new QRCodeWriter(),BarcodeFormat.QR_CODE],[new DataMatrixWriter(),BarcodeFormat.DATA_MATRIX]]){
    const value='SQ-0123456789ABCDEF';
    const matrix=writer.encode(value,format,0,0,new Map());
    const width=(matrix.getWidth()+12)*6,height=(matrix.getHeight()+12)*6;
    frame={videoWidth:width,videoHeight:height,data:new Uint8ClampedArray(width*height*4).fill(255)};
    context.fillStyle='black';
    for(let y=0;y<matrix.getHeight();y++)for(let x=0;x<matrix.getWidth();x++){
      if(matrix.get(x,y))context.fillRect((x+6)*6,(y+6)*6,6,6);
    }
    assert.deepEqual(await reader.detect(frame),[{rawValue:value}]);
  }
  assert.equal(warnings.mock.callCount(),0);
});
