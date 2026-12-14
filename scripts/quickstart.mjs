import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';

const root=resolve(import.meta.dirname,'..');
const url='http://127.0.0.1:32741';
const env={...process.env};
for(const name of Object.keys(env)) if(/^SQUIRREL_/i.test(name)) delete env[name];

function run(program,args) {
  const result=spawnSync(program,args,{cwd:root,stdio:'inherit',env,windowsHide:true});
  if(result.status!==0) throw new Error('Das Einrichten ist fehlgeschlagen. Prüfe Internetverbindung und freien Speicher. Starte dann erneut.');
}

export async function quickstart(open=true) {
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<24 || (major===24 && minor<13)) throw new Error('Bitte Node.js 24.13 oder neuer installieren.');
  process.chdir(root);
  const dir=resolve('.squirrel','quickstart');
  mkdirSync(dir,{recursive:true});
  const marker=join(dir,'dependencies');
  const fingerprint=createHash('sha256').update(readFileSync('pnpm-lock.yaml')).digest('hex');
  if(!existsSync('node_modules/tsx') || !existsSync('node_modules/vite') ||
      !existsSync(marker) || readFileSync(marker,'utf8')!==fingerprint) {
    console.log('1/3 · Squirrel lädt die benötigten Pakete. Bitte dieses Fenster geöffnet lassen.');
    const npm=join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
    run(process.execPath,[npm,'exec','--yes','--ignore-scripts','--package=pnpm@11.25.0','--',
      'pnpm','install','--frozen-lockfile','--ignore-scripts']);
    writeFileSync(marker,fingerprint);
  }
  console.log('2/3 · Die Oberfläche wird vorbereitet …');
  run(process.execPath,['node_modules/vite/bin/vite.js','build','--config','apps/web/vite.config.ts','--logLevel','error']);
  for(const name of Object.keys(process.env)) if(/^SQUIRREL_/i.test(name)) delete process.env[name];
  const {register}=await import('tsx/esm/api');
  register();
  const {buildServer}=await import('../apps/api/src/server.ts');
  const app=buildServer({dbPath:join(dir,'squirrel.sqlite'),logger:false,containerMode:false,
    bootstrapToken:'',secureCookies:false,mfaPolicy:'optional',localReorderTimer:true});
  try {
    await app.listen({host:'127.0.0.1',port:32741});
  } catch(error) {
    await app.close();
    if(error.code==='EADDRINUSE') throw new Error('Der Anschluss 32741 ist belegt. Ist Squirrel bereits in einem anderen Fenster geöffnet?');
    throw error;
  }
  console.log('3/3 · Squirrel ist bereit. Öffne bei Bedarf '+url);
  if(open) {
    const child=spawn(join(process.env.SystemRoot,'explorer.exe'),[url],{windowsHide:true,stdio:'ignore'});
    child.on('error',()=>console.log('Bitte die Adresse oben in den Browser kopieren.'));
    child.unref();
  }
  return app;
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const app=await quickstart();
    console.log('Dieses Fenster geöffnet lassen. Zum Beenden hier die Eingabetaste drücken.');
    const input=createInterface({input:process.stdin,output:process.stdout});
    const stop=()=>{input.close(); void app.close();};
    input.once('line',stop);
    input.once('SIGINT',stop);
    process.once('SIGTERM',stop);
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
