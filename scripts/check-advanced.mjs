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
    page.on('response',async r=>{
      if(r.url().includes('/products/') && r.request().method()==='PATCH' && !r.ok()) console.error(r.status(),await r.text());
    });
    await page.addInitScript(lang=>localStorage.setItem('squirrel.ui-locale.v1',lang),mobile?'de':'en');
    const activate=async target=>mobile?target.tap():target.press('Enter');
    const open=async()=>{
      await page.goto(origin);
      if(mobile) await page.locator('.menu-open').tap();
      await activate(page.locator('.nav-item').filter({hasText:mobile?'Stammdaten':'Catalog'}));
      await page.locator('.catalog-edit-form').first().waitFor();
    };
    await open();
    const card=sku=>page.locator('.catalog-item').filter({has:page.locator('.catalog-item-heading strong',{hasText:sku})}).locator('.catalog-edit-form');
    const toggle=form=>form.locator('.advanced-product > summary');
    const extra=form=>form.locator('.advanced-fields');
    const submit=form=>form.locator('button[type=submit]');
    const create=page.locator('.catalog-create-form:has(.advanced-product)');
    const sku='ADV-42';
    assert.equal(await extra(create).isVisible(),false);
    assert.ok(await submit(create).isVisible());
    assert.match(await toggle(create).innerText(),mobile?/Erweiterte Einstellungen/:/Advanced settings/);
    const basics=create.locator(':scope > label input');
    const title=basics.nth(1);
    const sample=await page.locator('.catalog-edit-form .product-title-field input').first().inputValue();
    const prefix=sample.slice(0,3);
    await title.fill(prefix);
    const option=create.locator('[role=option]').first();
    const proposed=await option.locator('strong').innerText();
    if(mobile)await option.tap();
    else {await title.press('ArrowDown');await title.press('Enter');}
    assert.equal(await title.inputValue(),proposed);
    await create.locator('.product-title-warning').waitFor();
    assert.ok(await title.evaluate(e=>e.validity.valid));
    const allow=page.locator('.catalog-title-policy input');
    const save=page.waitForResponse(r=>r.url().endsWith('/admin/product-names'));
    if(mobile)await allow.tap();else await allow.press('Space');
    assert.equal((await save).status(),200);
    await create.locator('[aria-invalid=true]').waitFor();
    assert.equal(await title.evaluate(e=>e.validity.valid),false);
    await title.fill(prefix);
    await title.press('Tab');
    assert.equal(await title.inputValue(),prefix);
    assert.ok(await title.evaluate(e=>e.validity.valid));
    for (const [index,value] of ['ADV-42','Fern pot','Ceramics'].entries()) await basics.nth(index).fill(value);
    await activate(toggle(create));
    const safety=extra(create).locator('input[type=number]').first();
    await safety.fill('4');
    const rotation=extra(create).locator('select');
    await rotation.selectOption('fifo');
    const nested=create.locator('.tax-profile-fields');
    await activate(nested.locator('summary'));
    await nested.locator('input').first().fill('DE');
    await activate(nested.locator('summary'));
    await activate(toggle(create));
    await activate(submit(create));
    await nested.locator('input').nth(1).waitFor({state:'visible'});
    assert.ok(await nested.locator('input').nth(1).evaluate(input=>!input.validity.valid));
    await nested.locator('input').first().fill('');
    assert.equal(await safety.inputValue(),'4');
    await activate(toggle(create));
    await activate(submit(create));
    await card(sku).waitFor();
    const other=card('MOSS-001');
    await activate(toggle(other));
    const pending=extra(other).locator('input[type=number]').first();
    await pending.fill('3');
    await activate(toggle(other));
    const edit=card(sku);
    await activate(toggle(edit));
    assert.equal(await extra(edit).locator('select').inputValue(),'fifo');
    const field=extra(edit).locator('input[type=number]').first();
    assert.equal(await field.inputValue(),'4');
    await field.fill('7');
    if(!mobile) await toggle(edit).press('Space');
    else await activate(toggle(edit));
    assert.equal(await extra(edit).isVisible(),false);
    await activate(submit(edit));
    await edit.locator('button[type=submit]:disabled').waitFor();
    await activate(toggle(other));
    assert.equal(await pending.inputValue(),'3');
    assert.ok(await submit(other).isEnabled());
    // Another session updates the second item. A refresh must preserve our
    // unsaved input, and prevent overwriting the newer revision.
    const catalog=await (await ctx.request.get(origin+'/api/v1/catalog')).json();
    const moss=catalog.products.find(item=>item.sku==='MOSS-001');
    const response=await ctx.request.patch(origin+'/api/v1/products/'+moss.id,{
      headers:{'x-csrf-token':(await setup.json()).csrfToken},
      data:{version:moss.version,safetyStock:'6'}
    });
    assert.ok(response.ok(),String(response.status()));
    await activate(toggle(edit));
    await field.fill('8');
    await activate(submit(edit));
    await other.locator('.draft-conflict').waitFor();
    assert.equal(await pending.inputValue(),'3');
    assert.ok(await submit(other).isDisabled());
    await activate(other.locator('.draft-conflict button'));
    assert.equal(await pending.inputValue(),'6');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await open();
    await activate(toggle(edit));
    assert.equal(await field.inputValue(),'8');
    const product=page.locator('.catalog-item').filter({has:page.locator('.catalog-item-heading strong',{hasText:sku})});
    await activate(product.locator('.catalog-item-heading button'));
    await product.waitFor({state:'detached'});
    await activate(page.locator('.catalog-archive'));
    await activate(product.locator('.catalog-purge summary'));
    const confirmation=product.locator('[name=confirmSku]');
    await confirmation.fill('wrong');
    assert.equal(await confirmation.evaluate(input=>input.validity.valid),false);
    await confirmation.fill(sku);
    await activate(product.locator('.catalog-purge button'));
    await product.waitFor({state:'detached'});
    assert.ok(!(await (await ctx.request.get(origin+'/api/v1/catalog')).json()).products.some(p=>p.sku===sku));
    const client=await browser.newContext();
    try {
      const login=await client.request.post(origin+'/api/v1/auth/login',{data:{username:'hazel',password}});
      assert.ok(login.ok());
      const headers={'x-csrf-token':(await login.json()).csrfToken};
      const draft=await client.request.post(origin+'/api/v1/agent/invoke',{headers,data:{
        version:1,tool:'product.propose_create',arguments:{sku:'CHECK-AGENT',name:'Pine tray',category:'Plants',uom:'pcs',reorderPoint:'3'}}});
      assert.ok(draft.ok(),await draft.text());
      const reviews=page.locator('.agent-reviews');
      await activate(reviews.locator('summary'));
      await reviews.locator('article').waitFor();
      assert.match(await reviews.innerText(),/Pine tray/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await activate(reviews.locator('.agent-decisions .button-primary'));
      await reviews.locator('article').waitFor({state:'detached'});
      const result=await client.request.get(origin+'/api/v1/agent/reviews');
      assert.equal((await result.json())[0].status,'completed');
      assert.ok((await (await ctx.request.get(origin+'/api/v1/catalog')).json()).products.some(p=>p.sku==='CHECK-AGENT'));
      const readInventory=async()=> (await (await ctx.request.get(origin+'/api/v1/inventory')).json())
        .find(row=>row.sku==='MOSS-001'&&row.lots.length);
      const lotCode=(await readInventory()).lots[0].lotCode;
      for(const target of ['product','lot']){
        const args={target,sku:'MOSS-001',action:'add',marker:target==='lot'?'corrosive':'fragile',
          ...(target==='lot'?{lotCode}:{})};
        const proposed=await client.request.post(origin+'/api/v1/agent/invoke',{headers,data:{
          version:1,tool:'product.propose_handling',arguments:args}});
        assert.ok(proposed.ok(),await proposed.text());
        await activate(reviews.getByRole('button',{name:mobile?'Aktualisieren':'Refresh',exact:true}));
        const item=reviews.locator('article').filter({hasText:'MOSS-001'});
        await item.waitFor();
        const text=await item.innerText();
        assert.ok(text.includes(target==='lot'?lotCode:mobile?'Gesamter Artikel':'Entire product'));
        assert.match(text,mobile?/Keine hinterlegt/:/None recorded/);
        assert.equal(await item.locator('.handling-tag').innerText(),target==='lot'?
          (mobile?'Ätzend':'Corrosive'):(mobile?'Zerbrechlich':'Fragile'));
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        const decision=page.waitForResponse(r=>r.url().endsWith('/agent/decide'));
        await activate(item.locator('.agent-decisions .button-primary'));
        assert.equal((await decision).status(),200);
        await item.waitFor({state:'detached'});
        const saved=await readInventory();
        assert.deepEqual(saved.markers,['fragile']);
        assert.deepEqual(saved.lots[0].markers,target==='lot'?['corrosive']:[]);
      }
    } finally {await client.close();}
    assert.deepEqual(errors,[]);
    console.log('Passed',mobile?'German touch':'English keyboard','create, validation, collapse, save, independent drafts and reload');
  } finally { await ctx.close(); await app.close(); }
}
