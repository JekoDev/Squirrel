import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

export function setupServer({dir=root,run=docker,show=console.log}={}) {
  const path=resolve(dir,file);
  const compose=(args,quiet)=>run(['compose','--project-name',project,'--env-file',file,'-f','compose.postgres.yaml',...args],quiet);
  run(['compose','version'],true);
  run(['info','--format','{{.ServerVersion}}'],true);
  if(!existsSync(path)) {
    if(existsSync(resolve(dir,'.env.postgres')) ||
      run(['volume','ls','--filter','name='+project+'_pg-data','--quiet'],true) ||
      run(['ps','-aq','--filter','label=com.docker.compose.project='+project],true))
      throw new Error('Bestehende Installation erkannt. Bitte die ursprüngliche Konfiguration verwenden.');
    const config=marker+[...schema,'SQUIRREL_BOOTSTRAP_TOKEN'].map(key=>key+'='+secret()).join('\n')+
      '\nSQUIRREL_TENANT_ID=main\nSQUIRREL_TENANT_NAME=Squirrel\nSQUIRREL_HOST_PORT=3001\n';
    writeFileSync(path,config,{flag:'wx',mode:0o600});
  }
  const stat=lstatSync(path);
  if(!stat.isFile() || (process.platform!=='win32' && (stat.mode & 0o077)!==0))
    throw new Error('Konfiguration muss eine private Datei sein. Auf Linux nur dem Eigentümer Zugriff geben.');
  const text=readFileSync(path,'utf8');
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

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if(!process.stdout.isTTY) throw new Error('Starte den Assistenten in einem privaten Terminal ohne Ausgabeumleitung.');
    setupServer();
  } catch(error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
