import { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatOneDReader,
  QRCodeReader, DataMatrixReader, ReaderException, ChecksumException, FormatException,
  NotFoundException, RGBLuminanceSource } from '@zxing/library';

// WebViews may expose getUserMedia but no BarcodeDetector. Only luminance is
// retained for a decode attempt. Neither the frame nor the code leaves the app.
export function localBarcodeReader() {
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.CODABAR, BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.ITF,
    BarcodeFormat.QR_CODE, BarcodeFormat.DATA_MATRIX
  ]);
  // MultiFormatReader logs normal misses on every empty frame in ZXing 0.23.
  const readers=[new MultiFormatOneDReader(hints),new QRCodeReader(),new DataMatrixReader()];
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if (!ctx) throw Error('Scanner unavailable');
  return {
    async detect(video:HTMLVideoElement) {
      if (!video.videoWidth || !video.videoHeight) return [];
      const ratio=Math.min(1,1280/Math.max(video.videoWidth,video.videoHeight));
      const w=Math.round(video.videoWidth*ratio), h=Math.round(video.videoHeight*ratio);
      if(canvas.width!==w || canvas.height!==h) {canvas.width=w;canvas.height=h;}
      ctx.drawImage(video,0,0,w,h);
      const pixels=ctx.getImageData(0,0,w,h).data;
      const grey=new Uint8ClampedArray(w*h);
      for(let i=0,j=0;i<grey.length;i++,j+=4)
        grey[i]=(pixels[j]!+2*pixels[j+1]!+pixels[j+2]!)>>2;
      const bitmap=new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(grey,w,h)));
      for(const reader of readers){
        try {
          return [{rawValue:reader.decode(bitmap,hints).getText()}];
        } catch(error) {
          if(!(error instanceof NotFoundException || error instanceof ReaderException ||
            error instanceof ChecksumException || error instanceof FormatException)) throw error;
        } finally {reader.reset();}
      }
      return [];
    }
  };
}
