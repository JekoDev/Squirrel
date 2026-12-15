import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import {readPrivateFile} from './read-private-file.mjs';
import { isAbsolute, resolve } from 'node:path';
import { customDump } from './postgres-backup.mjs';
import { checkBackupKey,sealStream } from './backup-archive.mjs';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const root=resolve(import.meta.dirname,'..');
const project='squirrel-wizard';
const file='.env.squirrel-wizard';
const secret=()=>randomBytes(32).toString('hex');
const marker='# Squirrel wizard v1\n';
const schema=['SQUIRREL_PG_OWNER_PASSWORD','SQUIRREL_PG_RUNTIME_PASSWORD','SQUIRREL_TOTP_KEY'];

function dockerEnv() {
  const env={...process.env};
  for(const name of Object.keys(env)) if(/^(COMPOSE_|SQUIRREL_)/i.test(name)) delete env[name];
  return env;
}

function docker(args,quiet=false) {
  const env=dockerEnv();
  const result=spawnSync('docker',args,{cwd:root,env,encoding:'utf8',
    stdio:quiet?(args.includes('build')||args.includes('up')?'ignore':['ignore','pipe','ignore']):'inherit'});
  if(result.status!==0) throw new Error('Docker konnte den Schritt nicht ausführen. Docker und Compose prüfen. Bestehende Daten und Schlüssel aufbewahren.');
  return result.stdout?.trim();
}

function loadOrCreate(path,limit,message,prepare) {
  try {
    return readPrivateFile(path,limit,message);
  } catch(error) {
    if(error.code!=='ENOENT') throw error;
  }
  const contents=prepare();
  // Never replace a file created by a concurrent installer during the Docker checks.
  writeFileSync(path,contents,{flag:'wx',mode:0o600});
  const saved=readPrivateFile(path,limit,message);
  if(saved!==contents) throw new Error(message);
  return saved;
}

export function setupServer({dir=root,run=docker,show=console.log,agent=false}={}) {
  const path=resolve(dir,file);
  if(existsSync(resolve(dir,'.env.squirrel-online'))) throw new Error('Online-Modus eingerichtet. Verwende die Online-Anleitung.');
  const compose=(args,quiet)=>run(['compose','--project-name',project,'--env-file',file,'-f','compose.postgres.yaml',...args],agent||quiet);
  run(['compose','version'],true);
  run(['info','--format','{{.ServerVersion}}'],true);
  const text=loadOrCreate(path,16384,'Konfiguration muss eine private Datei sein. Auf Linux nur dem Eigentümer Zugriff geben.',()=>{
    if(existsSync(resolve(dir,'.env.postgres')) ||
      run(['volume','ls','--filter','name='+project+'_pg-data','--quiet'],true) ||
      run(['ps','-aq','--filter','label=com.docker.compose.project='+project],true))
      throw new Error('Bestehende Installation erkannt. Bitte die ursprüngliche Konfiguration verwenden.');
    return marker+[...schema,'SQUIRREL_BOOTSTRAP_TOKEN'].map(key=>key+'='+secret()).join('\n')+
      '\nSQUIRREL_TENANT_ID=main\nSQUIRREL_TENANT_NAME=Squirrel\nSQUIRREL_HOST_PORT=3001\n';
  });
  const config=parseEnv(text);
  const token=config.SQUIRREL_BOOTSTRAP_TOKEN;
  const keys=token===undefined?schema:[...schema,'SQUIRREL_BOOTSTRAP_TOKEN'];
  if(!text.startsWith(marker) || !keys.every(key=>/^[a-f0-9]{64}$/.test(config[key]??'')) ||
     new Set(keys.map(key=>config[key])).size!==keys.length || config.SQUIRREL_TENANT_ID!=='main' ||
     config.SQUIRREL_HOST_PORT!=='3001') throw new Error('Die gespeicherten Einstellungen passen nicht zum Assistenten.');
  show('1/3 · Datenbank, Squirrel und Hintergrunddienst vorbereiten …');
  compose(['build','setup']);
  compose(['up','-d','--no-build','--wait','--wait-timeout','180']);
  show('2/3 · Einrichtung prüfen …');
  // Query the actual service, never an arbitrary process at a host port.
  const status=JSON.parse(compose(['exec','-T','api','node','-e',
    "fetch('http://127.0.0.1:3001/api/v1/auth/status').then(r=>r.json()).then(s=>console.log(JSON.stringify(s)))"],true));
  if(status.tenantId!=='main' || typeof status.bootstrapRequired!=='boolean' || status.resetSetupRequired)
    throw new Error('Unerwarteter Arbeitsbereich oder laufende Wiederherstellung. Bitte Einrichtung prüfen.');
  if(status.bootstrapRequired) {
    if(!token || !status.bootstrapTokenRequired) throw new Error('Kein gültiger Einrichtungscode. Konfiguration prüfen.');
    show('3/3 · Öffne http://127.0.0.1:3001 auf dem Server oder über den SSH-Tunnel.');
    if(agent){
      show('Konto ausstehend. Im privaten Serverterminal node scripts/setup-server.mjs --show-code ausführen.');
    }else{
      show('Privater Einrichtungscode für das erste Konto. Nicht weitergeben oder protokollieren.');
      show(token);
    }
    show('Nach dem Anlegen des Kontos die Einrichtung erneut ausführen, um den Code zu entfernen.');
    return 'pending';
  }
  if(token) {
    const next=path+'.'+randomBytes(8).toString('hex');
    writeFileSync(next,text.replace(/^SQUIRREL_BOOTSTRAP_TOKEN=.*\n/m,''),{mode:0o600,flag:'wx'});
    renameSync(next,path);
    compose(['up','-d','--no-deps','--force-recreate','--wait','--wait-timeout','120','api']);
  }
  show('3/3 · Konto eingerichtet. Die Anmeldung ist unter http://127.0.0.1:3001 bereit.');
  return 'ready';
}

export function showCode({dir=root,terminal=process.stdout.isTTY && process.stdin.isTTY,show=console.log}={}){
  if(!terminal) throw new Error('Einrichtungscode nur im privaten Terminal ohne Umleitung anzeigen.');
  const text=readPrivateFile(resolve(dir,file),16384,'Private Serverkonfiguration erforderlich.');
  const token=parseEnv(text).SQUIRREL_BOOTSTRAP_TOKEN;
  if(!text.startsWith(marker)||existsSync(resolve(dir,'.env.squirrel-online'))||!/^[a-f0-9]{64}$/.test(token??''))
    throw new Error('Kein ausstehender Einrichtungscode.');
  show(token);
}

export function validateDomain(domain) {
  const valid=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  if(typeof domain!=='string'||domain.length>253||!valid.test(domain))
    throw new Error('Gib nur den DNS-Namen in Kleinbuchstaben an, ohne https:// oder Pfad.');
}

export async function checkOnline(domain,request=fetch) {
  validateDomain(domain);
  if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') throw new Error('Zertifikatsprüfung aktivieren.');
  const origin='https://'+domain;
  async function check(url,step,verify) {
    let response;
    try {
      response=await request(url,{redirect:'manual',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(15000)});
      if(await verify(response)) return;
    } catch {
      throw new Error(step+' fehlgeschlagen. Prüfe DNS, Erreichbarkeit, Zertifikat und Antwortformat.');
    } finally {
      if(response?.body && !response.bodyUsed) await response.body.cancel();
    }
    throw new Error(step+' fehlgeschlagen (HTTP '+response.status+').');
  }
  await check('http://'+domain+'/','Weiterleitung auf HTTPS',r=>
    [301,302,307,308].includes(r.status)&&r.headers.get('location')===origin+'/');
  await check(origin+'/','Squirrel-Weboberfläche',async r=>{
    if(r.status!==200||!r.headers.get('content-type')?.startsWith('text/html')) return false;
    const html=await r.text();
    return html.includes('id="root"')&&html.includes('Squirrel');
  });
  await check(origin+'/api/v1/health','PostgreSQL-Verbindung',async r=>{
    const health=await r.json();
    return r.status===200&&health?.status==='ok'&&health.database==='postgres';
  });
  await check(origin+'/api/v1/auth/status','Abschluss der Ersteinrichtung',async r=>{
    const status=await r.json();
    return r.status===200&&status?.tenantId==='main'&&status.bootstrapRequired===false&&!status.resetSetupRequired;
  });
  await check(origin+'/api/v1/inventory','Sperre für anonymen Bestandszugriff',r=>r.status===401);
  return origin;
}

function onlineStack(domain,{dir=root,run=docker},existingOnly=false) {
  validateDomain(domain);
  const text=readPrivateFile(resolve(dir,file),16384,'Private Serverkonfiguration erforderlich.');
  const config=parseEnv(text);
  if(!text.startsWith(marker)||config.SQUIRREL_TENANT_ID!=='main'||config.SQUIRREL_BOOTSTRAP_TOKEN!==undefined||
      !schema.every(key=>/^[a-f0-9]{64}$/.test(config[key]??'')))
    throw new Error('Erst das Admin-Konto privat einrichten und den Einrichtungscode entfernen.');
  const base=['compose','--project-name',project,'--env-file',resolve(dir,file)];
  const overlay='.env.squirrel-online';
  const target=resolve(dir,overlay);
  const expected='SQUIRREL_DOMAIN='+domain+'\n';
  const message='Ungültige Online-Konfiguration.';
  const saved=existingOnly?readPrivateFile(target,512,message):loadOrCreate(target,512,message,()=>{
    const status=JSON.parse(run([...base,'-f','compose.postgres.yaml','exec','-T','api','node','-e',
      "fetch('http://127.0.0.1:3001/api/v1/auth/status').then(r=>r.json()).then(s=>console.log(JSON.stringify(s)))"],true));
    if(status.tenantId!=='main'||status.bootstrapRequired!==false||status.resetSetupRequired)
      throw new Error('Die private Ersteinrichtung ist noch nicht abgeschlossen.');
    return expected;
  });
  if(saved!==expected) throw new Error('Die gespeicherte Domain weicht ab. Prüfe die vorhandene Installation.');
  const args=[...base,'--env-file',target,'-f',resolve(dir,'compose.postgres.yaml'),'-f',resolve(dir,'compose.online.yaml')];
  return {args,config};
}

function lockOnline(dir){
  const lock=resolve(dir,'.env.squirrel-maintenance');
  try{mkdirSync(lock,{mode:0o700});}
  catch(error){
    if(error.code==='EEXIST')throw new Error('Online-Wartung läuft oder wurde unterbrochen. Prüfe .env.squirrel-maintenance.');
    throw error;
  }
  return ()=>rmdirSync(lock);
}

export function setupOnline(domain,{dir=root,run=docker}={}) {
  const release=lockOnline(dir);
  try{
    return startOnline(domain,{dir,run});
  }finally{release();}
}

function startOnline(domain,{dir,run}){
  const {args}=onlineStack(domain,{dir,run});
  run([...args,'config','--quiet']);
  run([...args,'up','-d','--no-build','--wait','--wait-timeout','180']);
  return 'https://'+domain;
}

async function backupOnline(args,destination,config){
  const dump=[...args,'exec','-T','--user','postgres','database','pg_dump','--no-password',
    '--format=custom','-U','squirrel_owner','squirrel'];
  await sealStream(destination,()=>customDump('docker',dump,dockerEnv()),
    {distinctFrom:Buffer.from(config.SQUIRREL_TOTP_KEY,'hex')});
}

export async function updateOnline(domain,destination,options={}){
  const release=lockOnline(options.dir??root);
  try{
    return await performUpdate(domain,destination,options);
  }finally{release();}
}

async function performUpdate(domain,destination,{dir=root,run=docker,backup=backupOnline,checkKey=checkBackupKey}){
  const {args,config}=onlineStack(domain,{dir,run},true);
  if(!isAbsolute(destination)||!destination.endsWith('.sqbak')||existsSync(destination))
    throw new Error('Neuen absoluten Sicherungspfad mit Endung .sqbak angeben.');
  checkKey(schema.map(name=>config[name]));
  const compose=(...command)=>run([...args,...command],true);
  compose('config','--quiet');
  const running=new Set(compose('--profile','gemma','ps','--services','--status','running').split(/\s+/));
  if(!['api','database','worker','edge'].every(name=>running.has(name)))
    throw new Error('Online-Dienste vor dem Update prüfen. Alle vier Dienste müssen laufen.');
  const model=running.has('ollama');
  const writers=['worker','api'];
  // Keep the original containers until both the archive and the build succeed.
  compose('stop',...writers);
  try{
    await backup(args,destination,config);
    compose('build','setup');
  }catch{
    compose('start',...writers);
    throw new Error('Sicherung oder Build fehlgeschlagen. Bisherige Container wieder gestartet. Dienstzustand prüfen.');
  }
  try{
    if(model)compose('--profile','gemma','stop','ollama');
    compose('up','-d','--no-build','--wait','--wait-timeout','180');
    if(model)compose('--profile','gemma','up','-d','--no-deps','--force-recreate','ollama');
  }catch{
    throw new Error('Update nach der Sicherung unterbrochen. Migration und Dienste prüfen. Keine alte Version gegen ein geändertes Schema starten.');
  }
  return 'https://'+domain;
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if(process.argv[2]==='--prepare' && process.argv.length===3){
      console.log('SQUIRREL_SETUP='+setupServer({agent:true}));
    } else if(process.argv[2]==='--show-code' && process.argv.length===3){
      showCode();
    } else if(process.argv[2]==='--check-online' && process.argv.length===4) {
      const url=await checkOnline(process.argv[3]);
      console.log(url+' ist von hier erreichbar. HTTPS, Weboberfläche, PostgreSQL, Ersteinrichtung und anonyme Bestandssperre geprüft. Teste jetzt An- und Abmeldung.');
    } else if(process.argv[2]==='--update-online' && process.argv.length===5) {
      const url=await updateOnline(process.argv[3],process.argv[4]);
      console.log('Sicherung geprüft und Dienste aktualisiert. Prüfe '+url+' von außen mit --check-online '+process.argv[3]);
    } else if(process.argv[2]==='--online' && process.argv.length===4) {
      const url=setupOnline(process.argv[3]);
      console.log('Dienste gestartet unter '+url+'. Prüfe von einem anderen Anschluss aus mit node scripts/setup-server.mjs --check-online '+process.argv[3]);
    } else {
      if(process.argv.length!==2) throw new Error('Verwendung: node scripts/setup-server.mjs [--prepare | --show-code | --online domain | --update-online domain /path/file.sqbak | --check-online domain]');
      if(!process.stdout.isTTY) throw new Error('Starte den Assistenten in einem privaten Terminal ohne Ausgabeumleitung.');
      setupServer();
    }
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
