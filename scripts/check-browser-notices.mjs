import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const root=resolve(import.meta.dirname,'..');
const web=createRequire(resolve(root,'apps/web/package.json'));
const text=path=>readFileSync(resolve(root,path),'utf8').replaceAll('\r\n','\n').trim();
const shared=['react','react-dom','scheduler'];
const scanner=['@zxing/library','qrcode.react','ts-custom-error'];

function packageInfo(name){
  const parent={scheduler:'react-dom','ts-custom-error':'@zxing/library'}[name];
  const from=parent?createRequire(web.resolve(parent)):web;
  for(let folder=dirname(from.resolve(name));dirname(folder)!==folder;folder=dirname(folder)){
    const file=resolve(folder,'package.json');
    if(!existsSync(file))continue;
    const manifest=JSON.parse(text(file));
    if(manifest.name===name)return {version:manifest.version,declared:manifest.license,license:text(resolve(folder,'LICENSE'))};
  }
  throw new Error('Missing package manifest for '+name);
}

for(const [dir,expected] of [
  ['apps/web/dist',[...shared,...scanner]],
  ['apps/landing/dist/demo',shared],
  ['apps/landing/dist',shared],
]){
  assert.equal(text(dir+'/LICENSE.txt'),text('LICENSE'));
  const notices=text(dir+'/THIRD-PARTY-NOTICES.txt').split(/^## /m).slice(1);
  assert.equal(notices.length,expected.length,'Review bundled dependencies in '+dir);
  for(const name of expected){
    const {version,declared,license}=packageInfo(name);
    const section=notices.find(part=>part.startsWith(name+' - '+version+' '));
    assert.ok(section,'Missing '+name+' '+version+' in '+dir);
    if(name==='@zxing/library'){
      assert.equal(declared,'Apache-2.0');
      assert.equal(section.split('\n')[0],name+' - '+version+' (Apache-2.0)');
      assert.match(license,/^Apache License\s+Version 2\.0/);
      assert.match(license,/jai-imageio/);
    }
    assert.ok(license.length>200&&section.slice(section.indexOf('\n')).trim()===license,
      'License differs from installed '+name+' in '+dir);
  }
  console.log(dir+' matches project license and '+expected.length+' installed license files.');
}
const qr=text('apps/web/dist/QR-CODE-LICENSE.txt');
assert.equal(qr,text('apps/web/public/QR-CODE-LICENSE.txt'));
assert.match(qr,/Copyright \(c\) Project Nayuki/);
assert.match(qr,/Permission is hereby granted/);
