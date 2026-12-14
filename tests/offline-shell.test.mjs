import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { offlineShell } from '../apps/web/build-shell.ts';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-shell-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const assets = ['assets/app.js','assets/app.css','assets/lazy.js'];
  await mkdir(join(dir,'assets'));
  for (const file of [...assets,'index.html']) await writeFile(join(dir,file),file);
  const publicDir = new URL('../apps/web/public/',import.meta.url);
  for (const file of await readdir(publicDir)) {
    if (file.endsWith('.png') || file.endsWith('.webmanifest')) {
      await copyFile(new URL(file,publicDir),join(dir,file));
    }
  }
  const worker = join(dir,'service-worker.js');
  const build = async (files=assets) => {
    await copyFile(new URL('service-worker.js',publicDir),worker);
    await offlineShell().writeBundle({dir},Object.fromEntries(files.map(file=>[file,{}])));
    return readFile(worker,'utf8');
  };
  return {dir,build};
}

const origin = 'https://squirrel.invalid';
function simulate(source, fail=false) {
  const listeners = {};
  const deleted = [];
  const stored = new Map();
  const cache = {
    async addAll(requests) {
      if (fail) throw new Error('incomplete download');
      for (const request of requests) stored.set(new URL(request.url).pathname,request);
    },
    async match(path) { return stored.get(path); },
  };
  const names = ['other-app','squirrel-shell-v2'];
  let claimed = false;
  runInNewContext(source,{
    URL,
    Request: class extends Request {
      constructor(path,init) { super(new URL(path,origin),init); }
    },
    self:{location:{origin}, addEventListener:(type,fn)=>{listeners[type]=fn;},
      clients:{claim(){claimed=true;}}},
    caches:{
      async open(name) { if (!names.includes(name)) names.push(name); return cache; },
      async keys(){return names;},
      async delete(key){deleted.push(key);},
    },
    fetch(){throw new Error('Server unavailable');},
  });
  const dispatch = (type, request) => {
    let result;
    const capture = promise=>{result=promise;};
    listeners[type]({request,waitUntil:capture,respondWith:capture});
    return result;
  };
  return {dispatch,stored,names,deleted,isClaimed:()=>claimed};
}

test('production shell pins complete JS and CSS including lazy chunks and changes version only when content changes', async t=>{
  const {dir,build} = await fixture(t);
  const source = await build();
  assert.equal(await build(),source);
  const worker = simulate(source);
  await worker.dispatch('install');
  for (const path of ['/index.html','/assets/app.js','/assets/app.css','/assets/lazy.js','/manifest.webmanifest']) {
    assert.ok(worker.stored.has(path),path);
  }
  for (const [path,request] of worker.stored) {
    const hash = createHash('sha256').update(await readFile(join(dir,path))).digest('base64');
    assert.equal(request.integrity,'sha256-'+hash);
    assert.equal(request.credentials,'omit');
    assert.equal(request.redirect,'error');
  }
  await worker.dispatch('activate');
  assert.deepEqual(worker.deleted,['squirrel-shell-v2']);
  assert.ok(worker.isClaimed());
  await writeFile(join(dir,'assets/app.js'),'changed');
  const next = simulate(await build());
  await next.dispatch('install');
  assert.notEqual(worker.names.at(-1),next.names.at(-1));
  await assert.rejects(build(['assets/app.css']),/Missing application assets/);
});

test('failed shell install preserves previous cache and does not claim tabs', async t=>{
  const {build} = await fixture(t);
  const worker = simulate(await build(),true);
  await assert.rejects(worker.dispatch('install'),/incomplete download/);
  assert.deepEqual(worker.deleted,[]);
  assert.equal(worker.isClaimed(),false);
});

test('offline shell serves root and scanner navigation plus static assets, leaving business requests to the network',async t=>{
  const {build} = await fixture(t);
  const worker = simulate(await build());
  await worker.dispatch('install');
  const request = (path,mode='cors',method='GET')=>worker.dispatch('fetch',{url:new URL(path,origin),mode,method});
  assert.equal(await request('/','navigate'),worker.stored.get('/index.html'));
  assert.equal(await request('/scanner/','navigate'),worker.stored.get('/index.html'));
  assert.equal(await request('/scanner','navigate'),worker.stored.get('/index.html'));
  assert.equal(request('/scanner/'),undefined);
  assert.equal(await request('/assets/app.js'),worker.stored.get('/assets/app.js'));
  for (const path of ['/api/v1/auth/me','/api/v1/inventory','/another-page','/assets/unknown.js','https://other.invalid/index.html']) {
    assert.equal(request(path),undefined);
    assert.equal(request(path,'navigate'),undefined);
  }
  assert.equal(request('/assets/app.js?query=1'),undefined);
  assert.equal(request('/index.html','cors','POST'),undefined);
});
