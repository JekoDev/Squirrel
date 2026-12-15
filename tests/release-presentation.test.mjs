import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,stat} from 'node:fs/promises';
import {readProjectFile} from '../scripts/read-private-file.mjs';

// The small MP4s exported for this README use standard 32-bit box lengths.
function movieBox(bytes, name) {
  for (let offset=0; offset+8<=bytes.length;) {
    const size=bytes.readUInt32BE(offset);
    assert.ok(size>=8 && size<=bytes.length-offset, 'Invalid MP4 box length');
    if (bytes.toString('ascii',offset+4,offset+8)===name) return bytes.subarray(offset+8,offset+size);
    offset+=size;
  }
  assert.fail('Missing MP4 box '+name);
}

function movieSeconds(file) {
  const header=movieBox(movieBox(file,'moov'),'mvhd');
  assert.ok(header[0]===0 || header[0]===1);
  const timescale=header.readUInt32BE(header[0]===1 ? 20 : 12);
  const ticks=header[0]===1 ? Number(header.readBigUInt64BE(24)) : header.readUInt32BE(16);
  assert.ok(timescale>0 && ticks>0);
  return ticks/timescale;
}

test('both copyable agent prompts point to the repository and a setup guide with valid local links',async()=>{
  const readme=(await readFile(new URL('../README.md',import.meta.url),'utf8')).replaceAll('\r\n','\n');
  const section=readme.split('## Lass deinen Agenten einrichten')[1]?.split('\n## ')[0];
  assert.ok(section);
  const prompts=[...section.matchAll(/```text\n([\s\S]*?)\n```/g)];
  assert.equal(prompts.length,2);
  for(const [,prompt] of prompts){
    for(const text of ['https://github.com/JekoDev/Squirrel','docs/agent-setup.md','Gemma 4 E2B']){
      assert.ok(prompt.includes(text),text);
    }
  }
  const guide=new URL('../docs/agent-setup.md',import.meta.url);
  const instructions=await readFile(guide,'utf8');
  for(const [,href] of instructions.matchAll(/\]\(([^)]+)\)/g)){
    const url=new URL(href,guide);
    if(url.protocol==='file:') assert.ok((await stat(url)).isFile(),href);
  }
});

test('README links resolve and walkthroughs have screenshots, text and local video files',async()=>{
  const base=new URL('../README.md',import.meta.url);
  const md=await readFile(base,'utf8');
  const links=new Set([...md.matchAll(/(?:\]\(|(?:href|src)=")([^"\s)]+)/g)].map(match=>match[1]));
  const videos=[];
  const mediaBase='https://leafy-paw.com/squirrel/';
  assert.ok(links.has('docs/recordings/'));
  assert.ok(links.has('https://leafy-paw.com/squirrel/'));
  assert.ok(links.has('https://leafy-paw.com/squirrel/demo/'));
  for (const link of links) {
    if (link.startsWith('#')) {
      assert.ok(md.toLowerCase().includes('## '+link.slice(1).replaceAll('-',' ')),link);
      continue;
    }
    const video=link.endsWith('.mp4');
    if(video) assert.match(link,/^https:\/\/leafy-paw\.com\/squirrel\/[a-z-]+\.mp4$/);
    const target=new URL(video ? 'docs/recordings/'+link.slice(mediaBase.length) : link,base);
    if (target.protocol!=='file:') continue;
    assert.ok(target.href.startsWith(new URL('./',base).href),link);
    if (!video && !link.endsWith('.png')) {
      const info=await stat(target);
      assert.ok(link.endsWith('/') ? info.isDirectory() : info.isFile() && info.size>0,link);
      continue;
    }
    if(!video) assert.match(link,/^docs\/screenshots\/[a-z0-9-]+\.png$/);
    const file=readProjectFile(target,16*1024*1024);
    assert.ok(file && file.length>=12,link);
    if (video) {
      assert.equal(file.toString('ascii',4,8),'ftyp');
      assert.ok(movieBox(file,'mdat').length>0,link);
      assert.ok(md.includes('.png)]('+link+')'),link);
      const label=[...md.matchAll(/\[Watch the (\d+)-second [^\]]*MP4\]\(([^)]+)\)/g)]
        .find(match=>match[2]===link);
      assert.ok(label,link);
      assert.equal(Number(label[1]),Math.round(movieSeconds(file)),link);
      videos.push(link);
    } else {
      assert.equal(file.readUInt32BE(),0x89504e47);
      assert.equal(file.toString('ascii',file.length-8,file.length-4),'IEND');
    }
  }
  for(const name of ['brain-product','find-stock','stock-review']) assert.ok(videos.includes(mediaBase+name+'.mp4'));
  assert.match(md, /docs\/squirrel-aurora\.svg/);
  assert.match(md, /https:\/\/ollama\.com\/library\/gemma4:e2b/);
});
