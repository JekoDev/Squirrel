import {buildServer} from '../apps/api/src/server.ts';
import {resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';

const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath=process.env.SQUIRREL_TEST_CHROME;
for(const key of Object.keys(process.env)) if(key.startsWith('SQUIRREL_')) delete process.env[key];
const calls=[];
process.env.SQUIRREL_AI_HISTORY_TENANTS='demo-leafypaw';
process.env.SQUIRREL_AI_HISTORY_KEY=randomBytes(32).toString('base64');
process.env.SQUIRREL_AI_REMOTE_ENABLED='true';
process.env.SQUIRREL_AI_PROFILE_TEST_KEY=randomBytes(24).toString('hex');
process.env.SQUIRREL_AI_REMOTE_PROFILES=JSON.stringify([{id:'TEST',tenantId:'demo-leafypaw',providerKind:'openai-compatible',baseUrl:'https://test.invalid/v1',models:['cloud-a','cloud-b']}]);
const browser=await chromium.launch({executablePath,headless:true});
globalThis.fetch=async(url,init)=>{
  calls.push({url:String(url),model:JSON.parse(init.body).model});
  if(JSON.parse(init.body).messages.at(-1)?.content==='Hello forest')return Response.json({
    choices:[{message:{role:'assistant',content:'Contact test@example.com'}}]});
  if(String(url)==='http://127.0.0.1:11434/api/chat')return Response.json({message:{role:'assistant',content:'',
    tool_calls:[{function:{name:'squirrel_health_probe',arguments:{ok:true}}}]}});
  return Response.json({choices:[{message:{role:'assistant',content:null,tool_calls:[
    {id:'check',type:'function',function:{name:'squirrel_health_probe',arguments:'{"ok":true}'}}
  ]}}]});
};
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

    calls.length=0;
    await page.addInitScript(lang=>localStorage.setItem('squirrel.ui-locale.v1',lang),mobile?'de':'en');
    const activate=async target=>mobile?target.tap():target.press('Enter');
    const visit=async()=>{
      await page.goto(origin);
      if(mobile)await page.locator('.menu-open').tap();
      await activate(page.locator('.nav-item').filter({hasText:'Squirrel Brain'}));
      await activate(page.locator('.assistant-provider-options:has(.brain-remote-options) summary').first());
      await page.locator('.brain-remote-options').waitFor();
    };
    await visit();
    const settings=page.locator('.assistant-provider-settings');
    const local=settings.locator('.assistant-provider-settings-fields');
    const save=settings.locator('.assistant-provider-settings-actions .button-primary');
    const remote=page.locator('.brain-remote-options');
    const select=remote.locator('select');
    const activateAndRead=async(target,path)=>{
      const result=page.waitForResponse(r=>r.url().endsWith(path));
      await activate(target);
      const response=await result;
      assert.ok(response.ok(),await response.text());
      return response.json();
    };
    await local.locator('input[type=text]').fill('local-demo');
    assert.equal((await activateAndRead(save,'configuration/local')).active.model,'local-demo');
    await select.selectOption({index:1});
    const check=remote.locator('input');
    const choose=remote.locator('button');
    assert.ok(await choose.isDisabled());
    await check.check();
    await select.selectOption({index:2});
    assert.ok(!await check.isChecked());
    assert.ok(await choose.isDisabled());
    await check.check();
    assert.equal((await activateAndRead(choose,'configuration/remote')).active.model,'cloud-b');
    assert.equal(calls.length,0);
    await visit();
    assert.match(await select.locator('option:checked').innerText(),/cloud-b/);
    const quotas=page.locator('.brain-quota');
    await activate(quotas.locator('summary'));
    await quotas.locator('select').selectOption({index:1});
    assert.equal(await quotas.locator('input').inputValue(),'2000');
    assert.equal((await activateAndRead(quotas.locator('button[type=submit]'),'brain/quotas')).dailyLimit,2000);
    const probe=page.locator('.assistant-provider-check');
    assert.ok(await probe.locator('button').isDisabled());
    await probe.locator('input').check();
    const result=await activateAndRead(probe.locator('button'),'brain/check');
    assert.ok(result.connected&&result.toolCalling);
    assert.deepEqual(calls,[{url:'https://test.invalid/v1/chat/completions',model:'cloud-b'}]);
    assert.match(await page.locator('.history-notice').innerText(),/7/);
    await page.locator('#assistant-message').fill('Hello forest');
    const reply=await activateAndRead(page.locator('.assistant-composer button'),'brain/assist');
    assert.equal(reply.answer,'Contact test@example.com');
    await quotas.locator('strong').filter({hasText:'1998'}).waitFor();
    await activate(page.locator('.history-open'));
    const dialog=page.locator('.history-dialog');
    await dialog.locator('article').waitFor();
    assert.equal(await dialog.locator('article').count(),1);
    assert.doesNotMatch(await dialog.innerText(),/Hello forest|Contact test/);
    await activate(dialog.locator('article button'));
    await dialog.locator('dd').first().waitFor();
    assert.deepEqual(await dialog.locator('dd').allTextContents(),['Hello forest','Contact [email]']);
    await activate(dialog.locator('header button'));
    await dialog.locator('dd').first().waitFor({state:'detached'});
    const revoke=await activateAndRead(quotas.locator('button[type=button]'),'brain/quotas');
    assert.equal(revoke.dailyLimit,0);
    // Product and lot markers stay local even after external access is revoked.
    await page.locator('#assistant-message:enabled').fill(mobile?'Offene Wareneingänge':'Receiving queue');
    const queue=await activateAndRead(page.locator('.assistant-composer button'),'brain/assist');
    assert.equal(queue.providerId,'squirrel-local');
    assert.deepEqual(queue.usedTools,['receiving.queue']);
    await page.getByText(mobile?'Prüfung ausstehend ·':'Awaiting inspection ·',{exact:false}).first().waitFor();
    assert.equal(calls.length,2);
    const markers=async text=>{
      await page.locator('#assistant-message:enabled').fill(text);
      const localReply=await activateAndRead(page.locator('.assistant-composer button'),'brain/assist');
      assert.equal(localReply.providerId,'squirrel-local');
      assert.deepEqual(localReply.usedTools,['inventory.handling']);
      assert.equal(calls.length,2);
      return localReply.answer;
    };
    const choices=await markers(mobile?'Marker Artikel 0':'Markers Product 0');
    const number=choices.match(/(\d)\) MOSS-001/)[1];
    const markerAnswer=await markers(number);
    assert.match(markerAnswer,mobile?/Sichtbare Chargen · 1/:/Visible lots · 1/);
    await page.getByText(mobile?'Keine Chargenmarkierungen hinterlegt.':'No lot markers recorded.',{exact:false}).first().waitFor();
    const panel=page.locator('.assistant-handling-proposal');
    for(const action of ['discard','save','remove']){
      const add=mobile?'Markiere SKU MOSS-001 als zerbrechlich':'Mark SKU MOSS-001 as fragile';
      const remove=mobile?'Entferne Marker zerbrechlich von SKU MOSS-001':'Remove fragile from SKU MOSS-001';
      await page.locator('#assistant-message:enabled').fill(action==='remove'?remove:add);
      const preview=await activateAndRead(page.locator('.assistant-composer button'),'brain/assist');
      assert.equal(preview.providerId,'squirrel-local');
      assert.deepEqual(preview.handlingProposal.current,action==='remove'?['fragile']:[]);
      assert.match(await panel.innerText(),mobile?/Gesamter Artikel/:/Entire product/);
      if(action==='discard')await activate(panel.locator('.text-button'));
      else{
        const saved=await activateAndRead(panel.locator('.button-primary'),'products/'+preview.handlingProposal.productId+'/handling');
        assert.deepEqual(saved.markers,action==='remove'?[]:['fragile']);
      }
      await panel.waitFor({state:'hidden'});
      assert.equal(calls.length,2);
    }
    await page.locator('#assistant-message').fill('Review again');
    const denied=page.waitForResponse(r=>r.url().endsWith('brain/assist'));
    await activate(page.locator('.assistant-composer button'));
    assert.equal((await denied).status(),403);
    await page.locator('#assistant-message:enabled').waitFor();
    assert.equal(await page.locator('#assistant-message').inputValue(),'Review again');
    assert.equal(calls.length,2);
    assert.equal(await local.locator('input[type=text]').inputValue(),'local-demo');
    const restored=await activateAndRead(save,'configuration/local');
    assert.equal(restored.active.remote,false);
    assert.equal(restored.active.model,'local-demo');
    await probe.locator('input').waitFor({state:'detached'});
    const localProbe=await activateAndRead(probe.locator('button'),'brain/check');
    assert.ok(localProbe.connected&&localProbe.toolCalling);
    assert.equal(calls[2].model,'local-demo');
    assert.equal(calls[2].url,'http://127.0.0.1:11434/api/chat');
    assert.equal(await page.locator('.history-notice').count(),0);
    assert.deepEqual(errors,[]);
    console.log(mobile?'DE touch':'EN keyboard','local → external → reload → synthetic check → local');
  } finally {await ctx.close();await app.close();}
}
