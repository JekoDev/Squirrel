import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {checkOnline,validateDomain} from './setup-server.mjs';

const repo='https://github.com/JekoDev/Squirrel.git';
const root=resolve(import.meta.dirname,'..');
const usage='node scripts/setup-remote.mjs SSH-Alias (--preflight | --prepare | --tunnel | --online domain)';

// Keep diagnostics private. Only known capability names cross into the agent's report.
const requirements=[
  ['linux','test "$(uname -s)" = Linux','Linux'],
  ['git','git --version','Git'],
  ['node',`node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major>24||(major===24&&minor>=13)?0:1)'`,'Node.js ab 24.13'],
  ['docker','docker info','Zugriff auf den Docker-Dienst'],
  ['compose',`docker compose version --short | grep -Eq '^v?([2-9]|[1-9][0-9]+)\\.' && docker compose up --help | grep -Eq ' --wait([[:space:]]|$)'`,'Docker Compose ab v2 mit --wait'],
  ['home','test -d "$HOME" && test -w "$HOME" && test -x "$HOME"','Schreibzugriff im Heimatordner'],
];

function execute(program,args){
  const result=spawnSync(program,args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']});
  if(result.status!==0) throw new Error(program==='git'?'Lokale Git-Version fehlt.':
    'SSH-Schritt fehlgeschlagen. Prüfe Hostschlüssel, Zugang, Projektversion und Serverdienste. Bei Freigabe den tatsächlichen Online-Status prüfen.');
  return result.stdout.trim();
}

export async function remoteSetup(argv,{run=execute,verify=checkOnline}={}){
  const [host,mode,domain]=argv;
  if(!host||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(host)||
     !['--preflight','--prepare','--tunnel','--online'].includes(mode)||argv.length!==(mode==='--online'?3:2))
    throw new Error(usage);
  if(mode==='--online') validateDomain(domain);
  const ssh=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-T'];
  if(mode==='--preflight'){
    const checks=requirements.map(([key,command])=>
      '( '+command+' ) >/dev/null 2>&1 || missing="$missing '+key+'"');
    const command=['missing=""',...checks,'printf "SQUIRREL_MISSING=%s\\n" "$missing"'].join('\n');
    const result=run('ssh',[...ssh,host,command]).split('\n').at(-1);
    const missing=requirements.filter(([key])=>result.split(' ').includes(key));
    if(result!=='SQUIRREL_MISSING='+missing.map(([key])=>' '+key).join(''))
      throw new Error('Serverprüfung unvollständig. SSH-Verbindung prüfen.');
    if(missing.length)throw new Error('Bitte prüfen oder einrichten – '+missing.map(([, ,name])=>name).join(', ')+'.');
    return 'Servervoraussetzungen erfüllt. DNS, freie Ports und vorhandene Installationen separat prüfen.';
  }
  if(mode==='--tunnel'){
    run('ssh',[...ssh,'-o','ExitOnForwardFailure=yes','-N','-L','127.0.0.1:3001:127.0.0.1:3001',host]);
    return 'Tunnel geschlossen.';
  }
  const sha=run('git',['rev-parse','--verify','HEAD']);
  if(!/^[a-f0-9]{40}$/.test(sha))throw new Error('Ungültige Git-Version.');
  // Only the validated commit and DNS name enter the remote POSIX shell.
  const commands=['set -eu','umask 077','cd "$HOME"','test ! -L squirrel'];
  if(mode==='--prepare')commands.push(
    'if [ ! -e squirrel ]; then mkdir squirrel && git clone --no-checkout '+repo+' squirrel && git -C squirrel checkout --detach '+sha+' || exit 1; fi');
  commands.push('cd squirrel','test "$(git rev-parse --show-toplevel)" = "$(pwd -P)"',
    'test "$(git remote get-url origin)" = "'+repo+'"','test "$(git rev-parse HEAD)" = '+sha,
    'changes=$(git status --porcelain --untracked-files=normal)','test -z "$changes"',
    'test ! -e .env','node scripts/setup-server.mjs '+mode+(domain?' '+domain:''));
  const output=run('ssh',[...ssh,host,commands.join('\n')]);
  if(mode==='--prepare'){
    const state=output.split('\n').at(-1);
    if(state==='SQUIRREL_SETUP=ready')return 'Konto eingerichtet. Online-Freigabe jetzt möglich.';
    if(state==='SQUIRREL_SETUP=pending')return 'Konto ausstehend. Öffne den privaten Tunnel und richte das Konto ein.';
    throw new Error('Kontostatus unklar. Private Einrichtung prüfen.');
  }
  try{
    const url=await verify(domain);
    return url+' extern geprüft. Jetzt An- und Abmeldung testen.';
  }catch(error){
    throw new Error('Server gestartet, eventuell bereits öffentlich erreichbar. '+error.message+
      ' Erneut mit node scripts/setup-server.mjs --check-online '+domain+' prüfen oder gemäß docs/server-wizard.md den Proxy stoppen.');
  }
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{console.log(await remoteSetup(process.argv.slice(2)));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
