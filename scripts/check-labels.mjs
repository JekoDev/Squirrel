import {buildServer} from '../apps/api/src/server.ts';
import {resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath=process.env.SQUIRREL_TEST_CHROME;
for(const key of Object.keys(process.env)) if(key.startsWith('SQUIRREL_')) delete process.env[key];
const browser=await chromium.launch({executablePath,headless:true});
try {
  for(const mobile of [false,true]) await check(mobile);
} finally { await browser.close(); }

async function check(mobile){
  const app=buildServer({dbPath:':memory:',webRoot:resolve('apps/web/dist'),logger:false,
    bootstrapToken:'',containerMode:false,mfaPolicy:'optional',secureCookies:false});
  const ctx=await browser.newContext({locale:mobile?'de-DE':'en-US',reducedMotion:'reduce',
    viewport:mobile?{width:390,height:844}:{width:1440,height:940},hasTouch:mobile,isMobile:mobile});
  try {
    const origin=await app.listen({host:'127.0.0.1',port:0});
    const setup=await ctx.request.post(origin+'/api/v1/auth/bootstrap',{data:{
      username:'hazel',displayName:'Hazel',password:randomBytes(24).toString('hex'),sampleData:true}});
    assert.ok(setup.ok());
    const created=await ctx.request.post(origin+'/api/v1/products',{
      headers:{'x-csrf-token':(await setup.json()).csrfToken},
      data:{sku:'TEST-128',name:'Prüfung',category:'Tests',uom:'pcs',reorderPoint:'0',
        trackingMode:'serial',internalBarcode:'SQ-0123456789ABCDEF',barcode:'00123456789012'}});
    assert.ok(created.ok(),await created.text());
    const receipt=await ctx.request.post(origin+'/api/v1/receipts',{
      headers:{'x-csrf-token':(await setup.json()).csrfToken,'Idempotency-Key':randomBytes(16).toString('hex')},
      data:{sku:'TEST-128',barcode:'00123456789012',locationId:'loc-receiving',locationScanCode:'RCV-01',quantity:'1',lotCode:'LOT-128',serialNumbers:['S-128']}});
    assert.ok(receipt.ok(),await receipt.text());
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));

    await page.addInitScript(lang=>{
      localStorage.setItem('squirrel.ui-locale.v1',lang);
      window.print=()=>{
        const copy=document.querySelector('.label-pages').cloneNode(true);
        copy.id='print-copy';
        document.body.append(copy);
      };
    },mobile?'de':'en');
    await page.goto(origin);
    if(mobile) await page.locator('.menu-open').tap();
    await page.locator('.nav-item').filter({hasText:mobile?'Bestand':'Inventory'}).first().click();
    const studio=page.locator('.label-studio');
    await studio.locator('summary').click();
    const fields=studio.locator('select');
    await fields.nth(0).selectOption({label:'TEST-128 · Prüfung'});
    await fields.nth(3).selectOption('internal');
    const count=studio.locator('input[type=number]');
    await count.fill('101');
    const pdf=studio.getByRole('button',{name:'PDF'});
    assert.equal(await pdf.isDisabled(),true);
    await count.fill('2');
    for(let i=0;i<3;i++){
      await fields.nth(4).selectOption(String(i));
      if(i<2) await fields.nth(5).selectOption({value:i?'4':'13'});
      if(mobile) await fields.nth(3).selectOption('external');
      const name=resolve('.squirrel/label-'+(mobile?'de':'en')+i);
      const event=page.waitForEvent('download');
      await pdf.click();
      await (await event).saveAs(name+'.pdf');
      await studio.getByRole('button',{name:mobile?'Drucken':'Print'}).click();
      await page.waitForSelector('#print-copy',{state:'attached'});
      assert.equal(await page.locator('#print-copy img').count(),2);
      assert.equal(await page.locator('#print-copy>div').count(),2);
      await page.pdf({path:name+'-print.pdf',preferCSSPageSize:true,printBackground:true});
      await page.locator('#print-copy').evaluate(e=>e.remove());
    }
    console.log(mobile?'DE':'EN',await studio.locator('img').getAttribute('alt'));
    await fields.nth(1).selectOption({value:'loc-receiving'});
    await fields.nth(2).selectOption({label:'LOT-128'});
    const serial=studio.locator('input:not([type])');
    await serial.fill('WRONG');
    await studio.getByRole('button',{name:mobile?'Prüfen':'Verify'}).click();
    await studio.getByRole('status').filter({hasText:/Keine|Could not/}).waitFor();
    assert.equal(await pdf.isDisabled(),true);
    await serial.fill('S-128');
    await studio.getByRole('button',{name:mobile?'Prüfen':'Verify'}).click();
    await fields.nth(3).selectOption('serial');
    assert.equal(await studio.locator('img').getAttribute('alt'),'Code 128 · S-128');
    await fields.nth(1).selectOption({index:0});
    assert.equal(await pdf.isDisabled(),true);
    assert.deepEqual(errors,[]);
  } finally {await ctx.close();await app.close();}
}
