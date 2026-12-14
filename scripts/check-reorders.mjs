import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { buildServer } from '../apps/api/src/server.ts';
import { openWorkerDatabase } from '../apps/api/src/worker-database.ts';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath=process.env.SQUIRREL_TEST_CHROME;
for(const name of Object.keys(process.env)) if(name.startsWith('SQUIRREL_')) delete process.env[name];
const browser=await chromium.launch({executablePath,headless:true});
try {
  for(const mobile of [false,true]) await check(mobile);
} finally { await browser.close(); }

async function check(mobile) {
  const dir=await mkdtemp(join(tmpdir(),'squirrel-reorder-'));
  const dbPath=join(dir,'temp.sqlite');
  const app=buildServer({dbPath,webRoot:resolve('apps/web/dist'),logger:false,
    bootstrapToken:'',containerMode:false,mfaPolicy:'optional',secureCookies:false});
  const ctx=await browser.newContext({locale:mobile?'de-DE':'en-US',reducedMotion:'reduce',
    viewport:mobile?{width:390,height:844}:{width:1440,height:940},hasTouch:mobile,isMobile:mobile});
  try {
    const origin=await app.listen({host:'127.0.0.1',port:0});
    const setup=await ctx.request.post(origin+'/api/v1/auth/bootstrap',{data:{
      username:'hazel',displayName:'Hazel',password:randomUUID(),sampleData:true}});
    assert.ok(setup.ok());
    const token=(await setup.json()).csrfToken;
    async function send(path,data,method='POST') {
      const r=await ctx.request.fetch(origin+'/api/v1/'+path,{method,data,
        headers:{'x-csrf-token':token,'Idempotency-Key':randomUUID()}});
      assert.ok(r.ok(),await r.text());
      return r.json();
    }
    const product=await send('products',{sku:'REPL-11',name:'Amber pot',category:'Tests',
      uom:'pcs',reorderPoint:'6',safetyStock:'1',maxStock:'12'});
    const supplier=await send('suppliers',{name:'Evergreen ceramics'});
    await send('products/'+product.id+'/suppliers',{expectedVersion:product.version,
      suppliers:[{supplierId:supplier.id,unitCost:'2.25',currencyCode:'EUR',orderMultiple:'4',
        minimumOrderQuantity:'4',preferred:true}]},'PUT');
    const page=await ctx.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(7500);
    await page.goto(origin);
    if(mobile) await page.locator('.menu-open').click();
    await page.locator('.nav-item').filter({hasText:mobile?'Nachbestellung':'Replenishment'}).first().click();
    const panel=page.locator('.reorder-schedule');
    await panel.locator('summary').click();
    await panel.locator('input[inputmode=decimal]').fill('12');
    await panel.locator('form .button-primary').click();
    const row=panel.locator('article').filter({hasText:'REPL-11'});
    await row.locator('.button-primary').waitFor();
    assert.ok((await row.innerText()).includes('Evergreen ceramics'));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await row.locator('button').first().click();
    await row.getByText(mobile?'Abgelehnt':'Rejected').waitFor();
    const db=new DatabaseSync(dbPath);
    try { db.exec("UPDATE reorder_schedules SET next_at='2000-01-01T00:00:00.000Z'"); }
    finally {db.close();}
    const worker=await openWorkerDatabase({SQUIRREL_DB_PATH:dbPath});
    try {assert.equal(await worker.checkReorders(),true);}
    finally {await worker.close();}
    await panel.locator('.reorder-heading button').click();
    page.once('dialog',dialog=>dialog.accept());
    await row.locator('.button-primary').click();
    await row.getByText(mobile?'Bestellt':'Ordered',{exact:true}).waitFor();
    const orders=await (await ctx.request.get(origin+'/api/v1/purchase-orders')).json();
    const matches=orders.flatMap(order=>order.lines).filter(line=>line.sku==='REPL-11');
    assert.equal(matches.length,1);
    assert.equal(matches[0].ordered,'12');
    assert.deepEqual(errors,[]);
    console.log(mobile?'German mobile':'English desktop','schedule, rejection, worker and approval passed');
  } finally {
    await ctx.close();
    await app.close();
    await rm(dir,{recursive:true,force:true});
  }
}
