import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import {readPrivateFile} from './read-private-file.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const root=resolve(import.meta.dirname,'..');
const project='squirrel-wizard';
const file='.env.squirrel-wizard';
const secret=()=>randomBytes(32).toString('hex');
const marker='# Squirrel wizard v1\n';
const schema=['SQUIRREL_PG_OWNER_PASSWORD','SQUIRREL_PG_RUNTIME_PASSWORD','SQUIRREL_TOTP_KEY'];

function docker(args,quiet=false) {
  const env={...process.env};
  for(const name of Object.keys(env)) if(/^(COMPOSE_|SQUIRREL_)/i.test(name)) delete env[name];
  const result=spawnSync('docker',args,{cwd:root,env,encoding:'utf8',
    stdio:quiet?['ignore','pipe','ignore']:'inherit'});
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

export function setupServer({dir=root,run=docker,show=console.log}={}) {
  const path=resolve(dir,file);
  if(existsSync(resolve(dir,'.env.squirrel-online'))) throw new Error('Online-Modus eingerichtet. Verwende die Online-Anleitung.');
  const compose=(args,quiet)=>run(['compose','--project-name',project,'--env-file',file,'-f','compose.postgres.yaml',...args],quiet);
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
    show('Privater Einrichtungscode für das erste Konto. Nicht weitergeben oder protokollieren.');
    show(token);
    show('Nach dem Anlegen des Kontos diesen Befehl erneut ausführen, um den Code zu entfernen.');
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

export function setupOnline(domain,{dir=root,run=docker}={}) {
  const valid=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  if(typeof domain!=='string'||domain.length>253||!valid.test(domain))
    throw new Error('Gib nur den DNS-Namen in Kleinbuchstaben an, ohne https:// oder Pfad.');
  const text=readPrivateFile(resolve(dir,file),16384,'Private Serverkonfiguration erforderlich.');
  const config=parseEnv(text);
  if(!text.startsWith(marker)||config.SQUIRREL_TENANT_ID!=='main'||config.SQUIRREL_BOOTSTRAP_TOKEN!==undefined||
      !schema.every(key=>/^[a-f0-9]{64}$/.test(config[key]??'')))
    throw new Error('Erst das Admin-Konto privat einrichten und den Einrichtungscode entfernen.');
  const base=['compose','--project-name',project,'--env-file',file];
  const overlay='.env.squirrel-online';
  const target=resolve(dir,overlay);
  const expected='SQUIRREL_DOMAIN='+domain+'\n';
  const saved=loadOrCreate(target,512,'Ungültige Online-Konfiguration.',()=>{
    const status=JSON.parse(run([...base,'-f','compose.postgres.yaml','exec','-T','api','node','-e',
      "fetch('http://127.0.0.1:3001/api/v1/auth/status').then(r=>r.json()).then(s=>console.log(JSON.stringify(s)))"],true));
    if(status.tenantId!=='main'||status.bootstrapRequired!==false||status.resetSetupRequired)
      throw new Error('Die private Ersteinrichtung ist noch nicht abgeschlossen.');
    return expected;
  });
  if(saved!==expected) throw new Error('Die gespeicherte Domain weicht ab. Prüfe die vorhandene Installation.');
  const args=[...base,'--env-file',overlay,'-f','compose.postgres.yaml','-f','compose.online.yaml'];
  run([...args,'config','--quiet']);
  run([...args,'up','-d','--no-build','--wait','--wait-timeout','180']);
  return 'https://'+domain;
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if(process.argv[2]==='--online' && process.argv.length===4) {
      const url=setupOnline(process.argv[3]);
      console.log('Dienste gestartet. Prüfe Zertifikat, Anmeldung und Abmeldung unter '+url);
    } else {
      if(process.argv.length!==2) throw new Error('Verwendung: node scripts/setup-server.mjs [--online domain]');
      if(!process.stdout.isTTY) throw new Error('Starte den Assistenten in einem privaten Terminal ohne Ausgabeumleitung.');
      setupServer();
    }
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
