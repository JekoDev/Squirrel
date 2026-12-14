import './build.mjs';
import {createServer} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';

const chrome=process.env.SQUIRREL_TEST_CHROME;
assert.ok(chrome,'Set SQUIRREL_TEST_CHROME to a Chrome executable');
const check = `<iframe></iframe><script type="module">
const frame=document.querySelector('iframe');
try {
  const cases=[];
  for(const [file,width] of [['de.html',390],['index.html',1280]]) {
    frame.width=width;
    frame.height=840;
    await new Promise(resolve=>{frame.onload=resolve;frame.src=file;});
    const doc=frame.contentDocument;
    const player=doc.querySelector('video');
    if(doc.documentElement.scrollWidth>width || doc.getAnimations().length) throw Error('Overflow or motion at '+width);
    if(doc.querySelector('.git').href!=='https://github.com/JekoDev/Squirrel') throw Error('Missing repo');
    const support=doc.querySelector('#support');
    const link=support.querySelector('a');
    if(!support.innerText.includes(file==='de.html'?'Ganz freiwillig':'Always optional')) throw Error('Missing support notice');
    if(link?.href!=='https://buymeacoffee.com/leafypaw' || !link.relList.contains('noreferrer')) throw Error('Invalid support destination');
    for(const item of doc.querySelectorAll('.choices a')){
      const playing=new Promise((resolve,reject)=>{
        player.onplaying=resolve;
        player.onerror=()=>reject(Error('Invalid video '+item.href));
      });
      item.click();
      await playing;
      if(player.currentSrc!==item.href || !player.videoWidth) throw Error('Wrong source');
      player.pause();
      cases.push([file,player.getAttribute('aria-label'),player.videoWidth]);
    }
  }
  await fetch('/result',{method:'POST',body:JSON.stringify(cases)});
} catch(error){ await fetch('/result',{method:'POST',body:String(error)}); }
</script>`;
const {promise,resolve,reject}=Promise.withResolvers();
const types={png:'image/png',mp4:'video/mp4',css:'text/css',js:'text/javascript',html:'text/html'};
const server=createServer(async(req,res)=>{
  if(req.url==='/' ) return res.writeHead(200,{'content-type':'text/html'}).end(check);
  if(req.url==='/result' && req.method==='POST' && req.headers.origin===origin){
    let result='';
    for await(const chunk of req) result+=chunk;
    res.end();
    return resolve(result);
  }
  const match=/^\/[a-z0-9-]+\.(png|mp4|css|js|html)$/.exec(req.url);
  if(match){
    const data=await readFile(new URL('./dist'+req.url,import.meta.url)).catch(()=>null);
    if(data) return res.writeHead(200,{'content-type':types[match[1]]}).end(data);
  }
  res.writeHead(404).end();
});
const profile=await mkdtemp(join(tmpdir(),'squirrel-site-'));
server.listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const browser=spawn(chrome,['--headless','--no-first-run','--disable-background-networking',
  '--autoplay-policy=no-user-gesture-required','--force-prefers-reduced-motion','--user-data-dir='+profile,origin],
  {windowsHide:true,stdio:'ignore'});
const closed=new Promise(done=>browser.once('close',done));
browser.once('error',reject);
const timer=setTimeout(()=>reject(Error('Playback timed out')),30000);
try {
  const result=await promise;
  console.log(result);
  assert.equal(JSON.parse(result).length,6);
} finally {
  clearTimeout(timer);
  server.close();
  server.closeAllConnections();
  browser.kill();
  await closed;
  await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:150});
}
