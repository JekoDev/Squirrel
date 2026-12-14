import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const browser=await chromium.launch({executablePath:process.env.SQUIRREL_TEST_CHROME,headless:true});
try {
  const page=await browser.newPage({viewport:{width:1200,height:630},reducedMotion:'reduce'});
  await page.goto(new URL('./share-card.html',import.meta.url).href);
  await page.waitForFunction(()=>document.querySelector('canvas').width===1200);
  assert.ok(await page.locator('img').evaluate(i=>i.naturalWidth>0));
  for (const [lang,heading] of [['en','Self-hosted warehouse management'],['de','Lagerverwaltung auf deinem Server']]){
    await page.locator('p').evaluate((p,value)=>p.textContent=value,heading);
    const dir=fileURLToPath(new URL('.',import.meta.url));
    await page.screenshot({path:join(dir,'squirrel-'+lang+'.png')});
    await page.screenshot({path:join(dir,'squirrel-'+lang+'.jpg'),quality:90});
  }
} finally { await browser.close(); }
