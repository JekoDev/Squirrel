import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const output=resolve(import.meta.dirname,'../../dist');
await mkdir(output,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.SQUIRREL_TEST_CHROME,headless:true});
try {
  const page=await browser.newPage({viewport:{width:2400,height:600},reducedMotion:'reduce'});
  await page.setContent('<!doctype html><body><div class="sky" data-cover><canvas></canvas><i></i></div></body>');
  await page.addStyleTag({path:resolve(import.meta.dirname,'style.css')});
  await page.addStyleTag({content:'.sky {height:100vh} body {overflow:hidden}'});
  await page.addScriptTag({path:resolve(import.meta.dirname,'sky.js')});
  await page.waitForFunction(()=>document.querySelector('canvas').width===2400);
  const base=resolve(output,'LeafyPaw-Nordlicht-2400x600');
  await page.screenshot({path:base+'.png'});
  await page.screenshot({path:base+'.jpg',quality:95});
} finally { await browser.close(); }
