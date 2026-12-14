import {buildServer} from '../apps/api/src/server.ts';
import {resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath=process.env.SQUIRREL_TEST_CHROME;
for(const key of Object.keys(process.env)) if(key.startsWith('SQUIRREL_')) delete process.env[key];
const browser=await chromium.launch({executablePath,headless:true});
const app=buildServer({dbPath:':memory:',webRoot:resolve('apps/web/dist'),logger:false,
  bootstrapToken:'',containerMode:false,mfaPolicy:'optional',secureCookies:false});
try{
  const origin=await app.listen({host:'127.0.0.1',port:0});
  const admin=await browser.newContext({locale:'en-US',viewport:{width:1366,height:900}});
  const viewer=await browser.newContext({locale:'de-DE',viewport:{width:360,height:800},isMobile:true,hasTouch:true});
  const password=randomBytes(24).toString('hex');
  const setup=await admin.request.post(origin+'/api/v1/auth/bootstrap',{data:{username:'hazel',displayName:'Hazel',password,sampleData:true}});
  const add=await admin.request.post(origin+'/api/v1/users',{headers:{'x-csrf-token':(await setup.json()).csrfToken},
    data:{username:'maple',displayName:'Maple',password,role:'viewer',warehouseGrants:[{warehouseId:'warehouse-main',accessLevel:'view'}]}});
  assert.ok(add.ok(),await add.text());
  const login=await viewer.request.post(origin+'/api/v1/auth/login',{data:{username:'maple',password}});
  assert.ok(login.ok());
  const errors=[];
  async function visit(ctx,lang){
    const p=await ctx.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror',err=>errors.push(err.message));
    await p.addInitScript(v=>localStorage.setItem('squirrel.ui-locale.v1',v),lang);
    await p.goto(origin);
    await p.locator('.mail-trigger').waitFor();
    return p;
  }
  const a=await visit(admin,'en'),v=await visit(viewer,'de');
  const sender=a.locator('.mail-dialog'),reader=v.locator('.mail-dialog');
  const button=(area,name)=>area.getByRole('button',{name,exact:true});
  await a.locator('.mail-trigger').press('Enter');
  await button(sender,'Compose').click();
  await sender.locator('select').first().selectOption('emergency');
  await sender.locator('select[multiple]').selectOption((await add.json()).id);
  await sender.locator('input[type=checkbox]').last().check();
  await sender.locator('textarea').fill('Maintenance <b>East</b>');
  await button(sender,'Review').click();
  assert.match(await sender.locator('fieldset p').last().innerText(),/@maple/);
  await button(sender,'Send now').click();
  await button(sender,'Confirmations').click();
  assert.match(await sender.locator('li').innerText(),/Pending/);
  await v.locator('.mail-alert').tap({timeout:21000});
  assert.equal(await reader.locator('article p').innerText(),'Maintenance <b>East</b>');
  assert.equal(await reader.locator('article b').count(),0);
  assert.ok(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button(reader,'Lesen bestätigen').tap();
  await reader.getByText('Keine Nachrichten auf dieser Seite.').waitFor();
  await button(sender,'Confirmations').click();
  await sender.locator('li').filter({hasNotText:'Pending'}).waitFor();
  await button(reader,'Schreiben').tap();
  assert.equal(await reader.locator('select').count(),1);
  await reader.locator('select').selectOption({label:'Hazel (@hazel)'});
  await reader.locator('textarea').fill('Rückfrage');
  await button(reader,'Prüfen').tap();
  await button(reader,'Jetzt senden').tap();
  await reader.locator('article').getByText('Rückfrage').waitFor();
  await button(sender,'Inbox').click();
  await button(sender,'Reply').click();
  await sender.locator('select').last().locator('option',{hasText:'@maple'}).waitFor({state:'attached'});
  assert.equal(await sender.locator('select').last().inputValue(),(await add.json()).id);
  await sender.locator('textarea').fill('Reply to Maple');
  await button(sender,'Review').click();
  await button(sender,'Send now').click();
  await sender.locator('article').getByText('Reply to Maple').waitFor();
  await button(reader,'Eingang').tap();
  await reader.locator('article').getByText('Reply to Maple').waitFor();
  assert.deepEqual(errors,[]);
  console.log('Passed desktop → mobile alert, confirmation, direct message and reply.');
}finally{await browser.close();await app.close();}
