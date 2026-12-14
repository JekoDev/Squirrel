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
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));

    await page.addInitScript(lang=>localStorage.setItem('squirrel.ui-locale.v1',lang),mobile?'de':'en');
    const activate=async target=>mobile?target.tap():target.press('Enter');
    const row=page.locator('.inventory-panel tbody tr').filter({has:page.locator('.lot-stack strong')}).first();
    const notes=row.locator('.context-notes');
    const go=async()=>{
      await page.goto(origin);
      if(mobile) await page.locator('.menu-open').tap();
      await activate(page.locator('.nav-item').filter({hasText:mobile?'Bestand':'Inventory'}).first());
      await activate(notes.locator('summary'));
    };
    await go();
    const entry=target=>notes.locator('[data-target="'+target+'"]').first();
    const submit=async e=>{
      const response=page.waitForResponse(r=>r.url().endsWith('/inventory/note'));
      await activate(e.locator('.button-primary'));
      const result=await response;
      assert.equal(result.status(),200,await result.text());
      await e.locator('textarea').waitFor({state:'detached'});
    };
    for(const target of ['product','lot','location']){
      const e=entry(target);
      await activate(e.locator('button'));
      const value=target+' <b>Übung</b>';
      await e.locator('textarea').fill(value);
      await activate(notes.locator('summary'));
      await activate(notes.locator('summary'));
      assert.equal(await e.locator('textarea').inputValue(),value);
      await submit(e);
      assert.equal(await e.locator('p').textContent(),value);
      assert.equal(await e.locator('b').count(),0);
    }
    await go();
    assert.match(await notes.locator('summary').innerText(),/3/);
    const e=entry('location');
    assert.match(await e.locator('small').innerText(),/Hazel.*v1/);
    await activate(e.locator('button'));
    await e.locator('textarea').fill('');
    await submit(e);
    assert.match(await notes.locator('summary').innerText(),/2/);
    assert.match(await e.locator('small').innerText(),/Hazel.*v2/);
    assert.deepEqual(errors,[]);
    console.log(mobile?'DE touch':'EN keyboard','notes saved, escaped, reopened and cleared');
  } finally {await ctx.close();await app.close();}
}
