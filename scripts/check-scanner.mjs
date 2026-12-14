import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { buildServer } from '../apps/api/src/server.ts';
import { encode128 } from '../apps/web/src/labels.ts';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath=process.env.SQUIRREL_TEST_CHROME;
for(const name of Object.keys(process.env)) if(name.startsWith('SQUIRREL_')) delete process.env[name];
const app=buildServer({dbPath:':memory:',webRoot:resolve('apps/web/dist'),logger:false,
  bootstrapToken:'',containerMode:false,mfaPolicy:'optional',secureCookies:false});
const browser=await chromium.launch({executablePath,headless:true});
try {
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const ctx=await browser.newContext({locale:'de-DE',reducedMotion:'reduce',
    viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const setup=await ctx.request.post(origin+'/api/v1/auth/bootstrap',{data:{
    username:'hazel',displayName:'Hazel',password:randomUUID(),sampleData:true}});
  assert.ok(setup.ok());
  const product=await ctx.request.post(origin+'/api/v1/products',{headers:{'x-csrf-token':(await setup.json()).csrfToken},
    data:{sku:'AMBER-011',name:'Amber pot',category:'Tests',uom:'pcs',reorderPoint:'0',
      barcode:'00123456789012',internalBarcode:'SQ-0123456789ABCDEF'}});
  assert.ok(product.ok(),await product.text());
  const password=randomUUID();
  const viewer=await ctx.request.post(origin+'/api/v1/users',{headers:{'x-csrf-token':(await setup.json()).csrfToken},
    data:{username:'visitor',displayName:'Visitor',role:'viewer',password,
      warehouseGrants:[{warehouseId:'warehouse-main',accessLevel:'view'}]}});
  assert.ok(viewer.ok(),await viewer.text());
  const page=await ctx.newPage();
  const errors=[],writes=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(req.url().endsWith('/counts') && req.method()==='POST') writes.push(req.postDataJSON());});
  page.setDefaultTimeout(7500);
  // Only the camera is synthetic. Chrome streams the drawn pixels through the real decoder.
  await page.addInitScript(codes=>{
    Object.defineProperty(window,'BarcodeDetector',{value:undefined});
    window.testTracks=[];
    navigator.mediaDevices.getUserMedia=async()=>{
      if(window.denyCamera) throw new DOMException('Denied','NotAllowedError');
      const {runs,modules}=codes.shift();
      const canvas=document.createElement('canvas');
      canvas.width=modules*4;canvas.height=240;
      const ctx=canvas.getContext('2d');
      const draw=()=>{
        ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.fillStyle='black';
        let x=40;
        runs.forEach((width,index)=>{
          if(index%2===0) ctx.fillRect(x,36,width*4,168);
          x+=width*4;
        });
      };
      const stream=canvas.captureStream(10);
      const track=stream.getVideoTracks()[0];
      window.testTracks.push(track);
      draw();
      const timer=setInterval(()=>track.readyState==='ended'?clearInterval(timer):draw(),100);
      return stream;
    };
  },['MOSS-001','A-01-01'].map(encode128));
  await page.goto(origin+'/scanner/');
  const panel=page.locator('.scan-app');
  await panel.waitFor();
  const scan=panel.locator('.camera-scan-trigger');
  const article=panel.locator('.camera-scan-field input').first();
  for(const code of ['00123456789012','SQ-0123456789ABCDEF']) {
    await article.fill(code);
    await panel.getByText('AMBER-011 · Amber pot').waitFor();
  }
  await article.fill('AMBER-01');
  await panel.getByText('Unbekannter Artikelcode').waitFor();
  await page.evaluate(()=>{window.denyCamera=true;});
  await scan.first().tap();
  await page.getByText(/Erlaube den Kamerazugriff/).waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{window.denyCamera=false;});
  assert.equal(await article.inputValue(),'AMBER-01');
  await scan.first().tap();
  await panel.getByText('MOSS-001 · Forest Moss Planter').waitFor();
  await scan.last().tap();
  const qty=panel.locator('input[name=quantity]');
  await qty.waitFor();
  assert.equal(await page.evaluate(()=>window.testTracks.filter(t=>t.readyState==='ended').length),2);
  assert.equal(writes.length,0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await qty.fill('34');
  await page.screenshot({path:'.squirrel/scanner-mobile.png',fullPage:true,animations:'disabled'});
  page.once('dialog',d=>d.dismiss());
  await panel.locator('form button').tap();
  assert.equal(writes.length,0);
  page.once('dialog',d=>d.accept());
  await panel.locator('form button').tap();
  await panel.locator('form').waitFor({state:'detached'});
  assert.equal(writes.length,1);
  assert.equal(writes[0].sku,'MOSS-001');
  assert.equal(writes[0].locationScanCode,'A-01-01');
  assert.equal(writes[0].countedQuantity,'34');
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  await ctx.setOffline(true);
  await page.reload();
  await panel.waitFor();
  await article.fill('MOSS-001');
  await panel.locator('.camera-scan-field input').last().fill('A-01-01');
  await qty.fill('33');
  page.once('dialog',d=>d.accept());
  await panel.locator('form button').tap();
  await panel.getByText('Offene Zählungen · 1').waitFor();
  assert.equal(writes.length,1);
  await ctx.setOffline(false);
  await panel.getByText('Offene Zählungen · 1').waitFor({state:'detached'});
  assert.equal(writes.length,2);
  assert.equal(writes[1].countedQuantity,'33');
  await panel.locator('header button').click();
  await page.locator('.auth-form').waitFor();
  await page.locator('input[autocomplete=username]').fill('visitor');
  await page.locator('input[autocomplete=current-password]').fill(password);
  await page.locator('.auth-submit').click();
  await panel.waitFor();
  await panel.locator('.camera-scan-field input').first().fill('MOSS-001');
  await panel.locator('.camera-scan-field input').last().fill('A-01-01');
  await panel.getByText('Hier ist keine Zählung möglich.').waitFor();
  await panel.locator('article').getByText(/Vor Ort/).waitFor();
  assert.equal(await panel.locator('form').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Scanner barcode lookup, camera, count, cancellation, offline restart, sync and read-only login passed.');
} finally {
  await browser.close();
  await app.close();
}
