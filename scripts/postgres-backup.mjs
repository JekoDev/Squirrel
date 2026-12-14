import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { sealStream } from './backup-archive.mjs';

export async function* customDump(executable, args, env) {
  const child = spawn(executable,args,{env,windowsHide:true,stdio:['ignore','pipe','ignore']});
  const finished = new Promise(resolveExit => {
    child.once('error',()=>resolveExit(false));
    child.once('close',code=>resolveExit(code===0));
  });
  let prefix = Buffer.alloc(0);
  try {
    for await (const chunk of child.stdout) {
      if (prefix.length < 5) prefix = Buffer.concat([prefix,chunk.subarray(0,5-prefix.length)]);
      yield chunk;
    }
    if (!await finished) throw new Error('PostgreSQL dump failed. Check the client, connection and permissions.');
    if (!prefix.equals(Buffer.from('PGDMP'))) throw new Error('Expected a PostgreSQL custom-format dump.');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await finished;
  }
}

async function main(args) {
  const [destination,mode,project] = args;
  if (!destination || !(args.length===1 || (args.length===3 && mode==='--compose' && /^[a-z0-9][a-z0-9_-]*$/.test(project)))) {
    throw new Error('Usage: db:backup:postgres <file.sqbak> [--compose <project>]');
  }
  const env = {...process.env};
  delete env.SQUIRREL_BACKUP_KEY_FILE;
  delete env.SQUIRREL_TOTP_KEY;
  delete env.SQUIRREL_NEXT_TOTP_KEY;
  let executable = 'pg_dump';
  let command = ['--no-password','--format=custom'];
  if (mode === '--compose') {
    executable = env.SQUIRREL_COMPOSE_EXE || 'docker';
    command = [...(env.SQUIRREL_COMPOSE_EXE ? [] : ['compose']),'-p',project,'-f','compose.postgres.yaml',
      'exec','-T','--user','postgres','database','pg_dump',...command,'-U','squirrel_owner','squirrel'];
  } else if (!env.PGDATABASE) {
    throw new Error('Select the database explicitly with PGDATABASE.');
  }
  await sealStream(destination,()=>customDump(executable,command,env));
  console.info('Encrypted PostgreSQL archive verified.');
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2).filter(arg=>arg!=='--')).catch(error=>{
    console.error(error.message);
    process.exitCode = 1;
  });
}
