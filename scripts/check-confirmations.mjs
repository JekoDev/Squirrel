import {buildServer} from '../apps/api/src/server.ts';
import {readFile} from 'node:fs/promises';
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
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));

    const headers={'x-csrf-token':(await setup.json()).csrfToken};
    async function create(path,data){
      const response=await ctx.request.post(origin+'/api/v1/'+path,{data,headers:{...headers,'Idempotency-Key':randomBytes(20).toString('hex')}});
      assert.ok(response.ok(),await response.text());
      return response.json();
    }
    const lines=[];
    for(let i=1;i<=(mobile?15:2);i++){
      const sku='CONF-'+String(i).padStart(3,'0');
      await create('products',{sku,name:'Pflanztopf Größe '+i+' · Übertopf aus Keramik',category:'Tests',uom:'pcs',
        reorderPoint:'0',salePrice:'12.30',taxRateBps:1900});
      lines.push({sku,quantity:'2'});
    }
    const customerName='Müller & Söhne';
    const {orderId}=await create('orders',{customerName,lines,allowBackorder:true});
    const url='/api/v1/orders/'+orderId+'/confirmation';
    await page.addInitScript(lang=>{
      localStorage.setItem('squirrel.ui-locale.v1',lang);
      window.print=()=>{
        const copy=document.querySelector('.confirmation-print').cloneNode(true);
        copy.id='print-copy';
        document.body.append(copy);
      };
    },mobile?'de':'en');
    const activate=async target=>mobile?target.tap():target.press('Enter');
    const doc=page.locator('.order-card').filter({hasText:customerName}).locator('.order-confirmation');
    async function visit(){
      await page.goto(origin);
      if(mobile)await page.locator('.menu-open').tap();
      await activate(page.locator('.nav-item').filter({hasText:mobile?'Aufträge':'Orders'}).first());
      await activate(doc.locator('summary'));
    }
    await visit();
    const issued=page.waitForResponse(r=>r.url().endsWith(url)&&r.request().method()==='POST');
    await activate(doc.getByRole('button',{name:mobile?'Auf Deutsch erstellen':'Issue in English'}));
    const {document}=await (await issued).json();
    assert.equal(document.lines.length,lines.length);
    assert.equal(document.totals.grossMinor,2927*lines.length);
    const out=resolve('.squirrel/confirmation-'+document.locale);
    async function download(path){
      const event=page.waitForEvent('download');
      await activate(doc.getByRole('button',{name:'PDF',exact:true}));
      const file=await event;
      assert.equal(file.suggestedFilename(),document.documentNumber+'.pdf');
      await file.saveAs(path);
    }
    await download(out+'.pdf');
    await visit();
    await download(out+'-repeat.pdf');
    assert.deepEqual(await readFile(out+'.pdf'),await readFile(out+'-repeat.pdf'));
    await activate(doc.getByRole('button',{name:mobile?'Drucken':'Print'}));
    await page.waitForSelector('#print-copy',{state:'attached'});
    const pages=await page.locator('#print-copy img').count();
    assert.ok(mobile?pages>1:pages===1);
    await page.pdf({path:out+'-print.pdf',preferCSSPageSize:true,printBackground:true});
    assert.deepEqual(errors,[]);
    console.log(document.locale,lines.length,'items',pages,'pages, identical repeat PDF');
  } finally {await ctx.close();await app.close();}
}
