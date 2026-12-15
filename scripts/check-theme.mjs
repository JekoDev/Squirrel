import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { buildServer } from '../apps/api/src/server.ts';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath=process.env.SQUIRREL_TEST_CHROME;
for(const key of Object.keys(process.env))if(key.startsWith('SQUIRREL_'))delete process.env[key];
const browser=await chromium.launch({executablePath,headless:true});
try {
  for(const mobile of [false,true])for(const reduced of [false,true])await check(mobile,reduced);
} finally {await browser.close();}

async function check(mobile,reduced){
  const app=buildServer({dbPath:':memory:',webRoot:resolve('apps/web/dist'),logger:false,
    bootstrapToken:'',containerMode:false,mfaPolicy:'optional',secureCookies:false});
  const context=await browser.newContext({locale:mobile?'de-DE':'en-US',hasTouch:mobile,isMobile:mobile,
    viewport:mobile?{width:390,height:844}:{width:1440,height:960},reducedMotion:reduced?'reduce':'no-preference'});
  try {
    const origin=await app.listen({host:'127.0.0.1',port:0});
    const page=await context.newPage();
    page.setDefaultTimeout(8000);
    await page.addInitScript(()=>{
      window.motionEvents=[];
      document.addEventListener('animationstart',event=>window.motionEvents.push(event.animationName));
    });
    const activate=selector=>mobile?page.locator(selector).tap():page.locator(selector).press('Enter');
    async function backdrop(selector,first,second){
      const element=page.locator(selector);
      await element.waitFor();
      const layers=()=>element.evaluate(el=>['::before','::after'].map(p=>{
        const style=getComputedStyle(el,p);
        return [style.animationName,style.backgroundImage];
      }));
      const initial=await layers();
      assert.deepEqual(initial.map(([name])=>name),reduced?['none','none']:[first,second]);
      await page.evaluate(()=>document.documentElement.style.setProperty('--leaf','#6134ce'));
      assert.notEqual((await layers())[0][1],initial[0][1]);
      await page.evaluate(()=>document.documentElement.style.removeProperty('--leaf'));
      assert.equal((await layers())[0][1],initial[0][1]);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await page.goto(origin);
    await backdrop('.auth-screen-setup','aurora-drift','aurora-drift');
    const password=randomUUID();
    const setup=await context.request.post(origin+'/api/v1/auth/bootstrap',{data:{
      username:'hazel',displayName:'Hazel',password,sampleData:true}});
    assert.equal(setup.status(),201);
    await context.clearCookies();
    await page.reload();
    const field=page.locator('.auth-password-input');
    await page.locator('input[autocomplete=username]').fill('hazel');
    await field.fill(randomUUID());
    await activate('.auth-submit');
    await page.locator('.auth-password-invalid[aria-invalid=true]').waitFor();
    assert.equal(await field.evaluate(el=>getComputedStyle(el).borderTopColor),'rgb(220, 81, 73)');
    assert.equal(await field.evaluate(el=>getComputedStyle(el).animationName),reduced?'none':'auth-password-shake');
    assert.match(await page.locator('.auth-forgot-link').innerText(),mobile?/Passwort vergessen/i:/Forgot your password/i);
    if(!reduced)await page.waitForFunction(()=>window.motionEvents.includes('auth-password-shake'));
    await field.fill(password);
    await activate('.auth-submit');
    await page.locator('.app-shell').waitFor();
    await page.locator('.metric-value').filter({hasText:/^123$/}).first().waitFor();
    assert.equal(await page.locator('.metric-value').nth(2).innerText(),'0');
    assert.equal(await page.locator('.compact-table .quantity-low').count(),0);
    for(const selector of ['.product-thumbnail','.movement-type-icon','.metric-icon']){
      const icons=page.locator(selector);
      assert.ok(await icons.count()>0,selector);
      assert.ok(await icons.evaluateAll(nodes=>nodes.every(el=>
        el.querySelector('svg')?.closest('[aria-hidden=true]'))),selector);
    }
    if(mobile)await activate('.menu-open');
    await backdrop('.sidebar','sidebar-nebula-drift','sidebar-particles-drift');
    if(!reduced)await page.waitForFunction(()=>window.motionEvents.includes('app-surface-in'));
    const events=await page.evaluate(()=>window.motionEvents);
    for(const name of ['auth-password-shake','auth-glitch-fade','app-surface-in']){
      assert.equal(events.includes(name),!reduced,name);
    }
    await activate('.sidebar .nav-item:has(span:text-is("'+(mobile?'Bestand':'Inventory')+'"))');
    await page.locator('.inventory-panel .table-search input').fill('A-02-01');
    await page.locator('.inventory-panel .quantity-pill').first().waitFor();
    assert.equal(await page.locator('.inventory-panel .quantity-low').count(),0);
    assert.equal(await page.locator('.inventory-panel .location-cell').filter({hasText:'A-01-01'}).count(),0);
    console.log('Passed',mobile?'mobile DE':'desktop EN',reduced?'reduced motion':'full motion');
  } finally {await context.close();await app.close();}
}
