import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {checkOnline,validateDomain} from './setup-server.mjs';

const repo='https://github.com/JekoDev/Squirrel.git';
const root=resolve(import.meta.dirname,'..');
const usage='node scripts/setup-remote.mjs SSH-Alias (--prepare | --tunnel | --online domain)';

function execute(program,args){
  const result=spawnSync(program,args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']});
  if(result.status!==0) throw new Error(program==='git'?'Lokale Git-Version fehlt.':
    'SSH-Schritt fehlgeschlagen. Prüfe Hostschlüssel, Zugang, Projektversion und Serverdienste. Bei Freigabe den tatsächlichen Online-Status prüfen.');
  return result.stdout.trim();
}

export async function remoteSetup(argv,{run=execute,verify=checkOnline}={}){
  const [host,mode,domain]=argv;
  if(!host||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(host)||
     !['--prepare','--tunnel','--online'].includes(mode)||argv.length!==(mode==='--online'?3:2))
    throw new Error(usage);
  if(mode==='--online') validateDomain(domain);
  const ssh=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-T'];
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
      ' Erneut mit --check-online prüfen oder gemäß docs/server-wizard.md den Proxy stoppen.');
  }
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{console.log(await remoteSetup(process.argv.slice(2)));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
