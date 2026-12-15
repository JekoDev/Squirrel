import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { buildServer } from '../apps/api/src/server.ts';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath=process.env.SQUIRREL_TEST_CHROME;
for(const name of Object.keys(process.env)) if(name.startsWith('SQUIRREL_')) delete process.env[name];
const app=buildServer({dbPath:':memory:',webRoot:resolve('apps/web/dist'),logger:false,
  bootstrapToken:'',containerMode:false,mfaPolicy:'optional',secureCookies:false});
const browser=await chromium.launch({executablePath,headless:true});
try {
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const handset=await browser.newContext({locale:'de-DE',viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const setup=await handset.request.post(origin+'/api/v1/auth/bootstrap',
    {data:{username:'hazel',displayName:'Hazel',password:randomUUID()}});
  assert.equal(setup.status(),201);
  const mobile=await handset.newPage();
  const desktop=await browser.newPage({locale:'en-US'});
  for(const page of [desktop,mobile]) page.setDefaultTimeout(9000);
  const control=await handset.newPage();
  control.setDefaultTimeout(10000);
  await control.goto(origin);
  await control.locator('.menu-open').tap();
  await control.locator('.profile-account').click();
  const toggle=control.locator('.qr-settings [role=switch]');
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'),'true');
  await toggle.tap();
  await control.locator('.qr-settings [aria-checked=false]').waitFor();
  const disabled=desktop.waitForResponse(r=>r.url().includes('/auth/status?tenantId='));
  await desktop.goto(origin);
  assert.equal((await (await disabled).json()).qrLoginEnabled,false);
  await desktop.locator('.auth-submit').waitFor();
  assert.equal(await desktop.locator('.qr-start').count(),0);
  await toggle.press('Space');
  await control.locator('.qr-settings [aria-checked=true]').waitFor();
  await control.close();
  await desktop.goto(origin);
  const bindings=async()=> (await desktop.context().cookies()).filter(c=>c.name.startsWith('squirrel_qr_'));
  await desktop.locator('.qr-start').click();
  await desktop.locator('.qr-login svg').waitFor();
  const [first]=await bindings();
  assert.ok(first.httpOnly && first.sameSite==='Strict' && first.path==='/api/v1/auth/qr');
  const cancellation=desktop.waitForResponse(r=>r.url().endsWith('/auth/qr/desktop')&&r.request().postDataJSON().action==='cancel');
  await desktop.locator('.qr-close').click();
  assert.equal((await cancellation).status(),200);
  assert.equal((await bindings()).length,0);
  await desktop.locator('.auth-submit').waitFor();
  await desktop.locator('.qr-start').click();
  const image=await desktop.locator('.qr-login svg').screenshot({animations:'disabled'});
  const [second]=await bindings();
  assert.notEqual(first.name,second.name);
  assert.ok(image.readUInt32BE(16)>=200);
  const url=execFileSync(process.env.PYTHON || 'python',['-c',
    'from PIL import Image; import sys,io,zxingcpp; print(zxingcpp.read_barcode(Image.open(io.BytesIO(sys.stdin.buffer.read()))).text)'],
    {input:image,encoding:'utf8'}).trim();
  assert.ok(url.startsWith(origin+'/#squirrel-login=') && new URL(url).hash.length===59);
  const digits=await desktop.locator('.qr-digits').innerText();
  assert.ok(!url.includes(digits));
  await mobile.goto(url);
  const field=mobile.locator('.qr-login input');
  await field.waitFor();
  assert.equal(new URL(mobile.url()).hash,'');
  assert.equal((await desktop.request.get(origin+'/api/v1/auth/me')).status(),401);
  await field.fill(digits);
  await mobile.locator('.qr-login .button-primary').tap();
  await mobile.locator('.qr-login [role=status]').waitFor();
  const accept=desktop.locator('.qr-login .button-primary');
  await accept.waitFor();
  assert.ok((await accept.innerText()).includes('hazel'));
  assert.equal((await desktop.request.get(origin+'/api/v1/auth/me')).status(),401);
  await accept.click();
  await desktop.locator('.connection-connected').waitFor();
  assert.equal((await bindings()).length,0);
  const me=await desktop.request.get(origin+'/api/v1/auth/me');
  assert.equal((await me.json()).user.username,'hazel');
  await mobile.locator('.qr-close').tap();
  await mobile.goto(url);
  await mobile.locator('.qr-login [role=alert]').waitFor();
  console.log('QR read from Chrome pixels, password fallback, explicit approval, independent desktop session and replay rejection passed.');
} finally {
  await browser.close();
  await app.close();
}
