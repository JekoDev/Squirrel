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
    const password=randomBytes(24).toString('hex');
    const setup=await ctx.request.post(origin+'/api/v1/auth/bootstrap',{data:{
      username:'hazel',displayName:'Hazel',password,sampleData:true}});
    assert.ok(setup.ok());
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.addInitScript(lang=>localStorage.setItem('squirrel.ui-locale.v1',lang),mobile?'de':'en');
    const activate=async target=>mobile?target.tap():target.press('Enter');
    const open=async()=>{
      await page.goto(origin);
      if(mobile) await page.locator('.menu-open').tap();
      await activate(page.locator('.nav-item').filter({hasText:'Workflows'}));
    };
    await open();
    const eventType=mobile?'procurement.purchase_order.create':'orders.create_and_reserve';
    const preset=page.locator('#workflow-event-preset');
    await preset.selectOption(eventType);
    const sample=JSON.parse(await page.locator('.workflow-json-input').inputValue());
    assert.match(sample.orderNumber,mobile?/^PO-/:/^SO-/);
    const buttons=page.locator('.workflow-add-actions button');
    for(const index of [0,3,5]) await activate(buttons.nth(index));
    const recipient=page.locator('.workflow-editor input[type=email]');
    await recipient.fill('ops@example.test');
    const preview=async()=>{
      await activate(page.locator('.workflow-preview .workflow-section-heading button'));
      return JSON.parse(await page.locator('.workflow-plan pre').innerText());
    };
    const plan=await preview();
    const draft=plan.steps.find(s=>s.kind==='email_draft').result;
    assert.equal(draft.subject,(mobile?'Neuer Vorgang ':'New order ')+sample.orderNumber);
    assert.ok(draft.message.includes(sample.warehouseCode));
    assert.equal(draft.delivery,'pending');
    assert.equal(plan.steps.at(-1).result.requiresAdminConfirmation,true);
    const saved=page.waitForResponse(r=>r.url().endsWith('/api/v1/workflows') && r.request().method()==='POST');
    await activate(page.locator('.workflow-editor button[type=submit]'));
    const response=await saved;
    assert.ok(response.ok(),await response.text());
    const record=await response.json();
    assert.equal(record.active,false);
    assert.equal(record.trigger.eventType,eventType);
    assert.deepEqual(record.steps.slice(-3).map(s=>s.kind),['condition','email_draft','email_send']);
    await page.locator('.workflow-archive').waitFor();
    await open();
    await activate(page.locator('.workflow-list-item').first());
    assert.equal(await preset.inputValue(),eventType);
    assert.equal(await recipient.inputValue(),'ops@example.test');
    assert.deepEqual((await preview()).steps.find(s=>s.kind==='email_draft').result,draft);
    await page.locator('.workflow-json-input').fill(JSON.stringify({...sample,warehouseCode:'OTHER'}));
    assert.equal((await preview()).steps.at(-1).status,'skipped');
    await activate(page.locator('.workflow-archive button').first());
    await activate(page.locator('.workflow-archive-confirm'));
    await page.locator('.workflow-list-item').waitFor({state:'detached'});
    assert.deepEqual(errors,[]);
    console.log('Passed',eventType,'preview, save, reload, warehouse filter and archive');
  } finally { await ctx.close(); await app.close(); }
}
