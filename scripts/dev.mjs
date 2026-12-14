import { spawn } from 'node:child_process';

const node = process.execPath;
const commands = [
  ['API', [node, 'node_modules/tsx/dist/cli.mjs', 'watch', 'apps/api/src/server.ts']],
  ['Web', [node, 'node_modules/vite/bin/vite.js', '--config', 'apps/web/vite.config.ts']],
];

const children = commands.map(([label, [command, ...args]]) => {
  const child = spawn(command, args, { stdio: 'inherit', cwd: process.cwd() });
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(label + ' process exited with code ' + code);
      shutdown(code);
    }
  });
  return child;
});

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = code;
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
