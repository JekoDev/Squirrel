import { buildServer } from '../apps/api/src/server.ts';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath=process.env.SQUIRREL_TEST_CHROME;
for(const key of Object.keys(process.env)) if(key.startsWith('SQUIRREL_')) delete process.env[key];
const app=buildServer({dbPath:':memory:',webRoot:resolve('apps/web/dist'),logger:false,
  bootstrapToken:'',containerMode:false,mfaPolicy:'optional',secureCookies:false});
const origin=await app.listen({host:'127.0.0.1',port:0});
let browser;
try{
  browser=await chromium.launch({executablePath,headless:true});
  const ctx=await browser.newContext({locale:'en-US',reducedMotion:'reduce'});
  const setup=await ctx.request.post(origin+'/api/v1/auth/bootstrap',{data:{
    username:'hazel',displayName:'Hazel',password:randomBytes(24).toString('hex'),sampleData:true}});
  assert.ok(setup.ok(),String(setup.status()));
  for(const [name,width,height] of [['overview',1440,1000],['mobile-stock',390,844]]){
    const page=await ctx.newPage();
    await page.setViewportSize({width,height});
    await page.goto(origin);
    await page.waitForSelector('.metric-card .metric-icon svg',{timeout:8000});
    assert.equal(await page.locator('.metric-grid .metric-card').count(),8);
    assert.deepEqual((await page.locator('.metric-grid .metric-value').allInnerTexts()).slice(0,2),['4','123']);
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    await page.screenshot({path:resolve('docs/screenshots',name+'.png')});
    await page.close();
  }
} finally {
  await browser?.close();
  await app.close();
}
