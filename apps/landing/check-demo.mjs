import './build.mjs';
import {preview} from 'vite';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const root=import.meta.dirname;
const server=await preview({configFile:false,root,base:'/squirrel/',preview:{host:'127.0.0.1',port:0,open:false}});
const origin='http://127.0.0.1:'+server.httpServer.address().port;
const browser=await chromium.launch({executablePath:process.env.SQUIRREL_TEST_CHROME,headless:true});
try {
  const ctx=await browser.newContext({reducedMotion:'reduce'});
  const errors=[];
  async function checkMetadata(page,lang,demo){
    const root='https://leafy-paw.com/squirrel/';
    const url=root+(demo?'demo/':'')+(lang==='de'?'de.html':'');
    const meta=key=>page.locator('meta['+(key.startsWith('og:')?'property':'name')+'="'+key+'"]').getAttribute('content');
    assert.equal(await meta('og:url'),url);
    assert.equal(await meta('og:title'),await page.title());
    assert.equal(await meta('og:description'),await meta('description'));
    assert.equal(await meta('twitter:card'),'summary_large_image');
    assert.equal(await meta('twitter:image'),await meta('og:image'));
    assert.equal(await meta('og:image'),root+'squirrel-'+lang+'.jpg');
    assert.equal((await meta('robots')).split(',')[0],demo?'noindex':'index');
    assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'),url);
    assert.equal(await page.locator('link[hreflang]').count(),3);
    const icon=await page.locator('link[rel=icon]').evaluate(el=>el.href);
    assert.equal(icon,origin+'/squirrel/squirrel-logo-hex-64.png');
    assert.ok((await ctx.request.get(icon)).ok());
    const path=new URL(await meta('og:image')).pathname;
    const size=await page.evaluate(async path=>{
      const img=new Image();
      img.src=path;
      await img.decode();
      return [img.naturalWidth,img.naturalHeight];
    },path);
    assert.deepEqual(size,[1200,630]);
    if(!demo){
      const schema=JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
      assert.equal(schema.url,url);
      assert.equal(schema.inLanguage,lang);
      assert.equal(schema['@type'],'WebApplication');
    }
  }
  await ctx.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url());
    if((url.origin!==origin && url.protocol!=='file:') || req.method()!=='GET' ||
        /^(xhr|fetch|websocket)$/.test(req.resourceType()) || url.pathname.includes('/api/')){
      errors.push(req.url()); return route.abort();
    }
    return route.continue();
  });
  async function open(path,width,lang){
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
    await page.setViewportSize({width,height:width<500?844:920});
    await page.goto(path);
    if(path.startsWith('http')){
      assert.equal(await page.locator('.live').evaluate(a=>new URL(a.href).pathname),'/squirrel/demo/'+(lang==='de'?'de.html':''));
      await checkMetadata(page,lang,false);
      assert.ok(await page.evaluate(()=>[...document.images].every(img=>img.naturalWidth>0)));
      for (const clip of await page.locator('.choices a').evaluateAll(nodes=>nodes.map(a=>a.href))){
        assert.ok(clip.startsWith(origin+'/squirrel/'));
        const response=await ctx.request.get(clip);
        assert.ok(response.ok() && response.headers()['content-type'].startsWith('video/mp4'));
      }
    }
    await page.locator('.live').click();
    await page.locator('.demo-limits').waitFor();
    if(path.startsWith('http')) await checkMetadata(page,lang,true);
    assert.equal(await page.locator('html').getAttribute('lang'),lang);
    assert.ok(await page.locator('.demo-limits summary').isVisible());
    assert.match(await page.locator('summary').innerText(),/deaktiviert|disabled/);
    await page.locator('summary').click();
    assert.match(await page.locator('details p').innerText(),/Versand|shipments/);
    const disabled=page.locator('nav button:disabled');
    assert.equal(await disabled.count(),13);
    assert.ok((await disabled.allTextContents()).includes(lang==='de'?'Kunden':'Customers'));
    await disabled.last().scrollIntoViewIfNeeded();
    assert.ok(await disabled.last().evaluate(el=>el.getBoundingClientRect().right<=innerWidth && el.getBoundingClientRect().bottom<=innerHeight));
    await page.locator('nav button').first().scrollIntoViewIfNeeded();
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth?[]:
      [...document.querySelectorAll('body *')].filter(el=>el.getBoundingClientRect().right>innerWidth)
        .slice(0,8).map(el=>[el.tagName,el.className,el.clientWidth]));
    assert.deepEqual(overflow,[]);
    assert.equal(await page.locator('tbody tr').count(),8);
    assert.ok(await page.locator('.demo-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth));
    if(process.env.SQUIRREL_DEMO_SHOTS && path.startsWith('http')){
      await page.screenshot({path:resolve(process.env.SQUIRREL_DEMO_SHOTS,'demo-'+width+'.png')});
    }
    const stockRows=page.locator('.demo-stock-row');
    const second=stockRows.nth(1);
    const sku=await second.locator('button').innerText();
    await second.locator('td').nth(3).click();
    assert.equal(await page.locator('form select').first().inputValue(),sku);
    assert.equal(await page.locator('form select').last().inputValue(),'1');
    await page.locator('nav button').first().click();
    await stockRows.nth(2).locator('button').press('Enter');
    assert.equal(await page.locator('form select').last().inputValue(),'0');
    await page.locator('nav button').first().click();
    return page;
  }
  const [a,b]=await Promise.all([open(origin+'/squirrel/de.html',390,'de'),open(origin+'/squirrel/',1280,'en')]);
  const map=await ctx.request.get(origin+'/squirrel/sitemap.xml');
  assert.deepEqual(await a.evaluate(xml=>[...new DOMParser().parseFromString(xml,'application/xml').querySelectorAll('loc')]
    .map(el=>el.textContent),await map.text()),['https://leafy-paw.com/squirrel/','https://leafy-paw.com/squirrel/de.html']);
  const count=async page=>page.locator('.metric-value').first().innerText();
  for(const page of [a,b]){
    const nav=page.locator('nav button');
    await nav.nth(1).click();
    await page.fill('[name=sku]','REMOVE-01');
    await page.fill('[name=name]','Temporary');
    await page.click('form button');
    await nav.nth(2).click();
    const row=page.locator('.demo-order').filter({hasText:'REMOVE-01'});
    await row.locator('button').last().click();
    await page.locator('.demo-strip select').selectOption('operator');
    await nav.filter({hasText:/Archiv/}).click();
    assert.equal(await row.locator('button').count(),0);
    await page.locator('.demo-strip select').selectOption('admin');
    await nav.nth(3).click();
    await row.locator('button').first().click();
    await row.locator('button').last().click();
    page.once('dialog',d=>d.accept('wrong'));
    await row.locator('.demo-delete').click();
    page.once('dialog',d=>d.accept('REMOVE-01'));
    await row.locator('.demo-delete').click();
    await page.reload();
    assert.equal(await count(page),'4');
    assert.ok(!await page.evaluate(()=>JSON.stringify(sessionStorage).includes('REMOVE-01')));
  }
  async function create(page,sku){
    await page.locator('nav button').nth(1).click();
    await page.fill('[name=sku]',sku);
    await page.fill('[name=name]','<img src=x> Pine mug');
    await page.click('form button');
    await page.fill('[name=qty]','12');
    await page.click('form button');
    await page.locator('tbody').waitFor();
    assert.equal(await page.locator('tbody img').count(),0);
    assert.equal(await count(page),'5');
  }
  await create(a,'TAB-A');
  assert.equal(await count(b),'4');
  await create(b,'TAB-B');
  await a.reload();
  assert.equal(await count(a),'5');
  assert.ok((await a.locator('tbody').innerText()).includes('TAB-A'));
  assert.ok(!(await a.locator('tbody').innerText()).includes('TAB-B'));
  a.once('dialog',d=>d.accept());
  await a.click('.demo-strip button');
  await a.reload();
  assert.equal(await count(a),'4');
  await b.reload();
  assert.equal(await count(b),'5');
  await b.locator('.demo-strip a').click();
  await b.locator('html[lang=de] .demo-limits').waitFor();
  assert.equal(await count(b),'5');
  await b.locator('.brand').click();
  assert.equal(b.url(),origin+'/squirrel/de.html');
  await open(pathToFileURL(resolve(root,'dist/de.html')).href,390,'de');
  assert.deepEqual(errors,[]);
  console.log('Passed: DE/EN preview, desktop, mobile, local file, concurrent tabs, reset, reload, no API requests.');
} finally {
  await browser.close();
  await server.close();
}
