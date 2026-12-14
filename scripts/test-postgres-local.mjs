import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { Client } = createRequire(new URL('../apps/api/package.json', import.meta.url))('pg');
const executable = (name) => {
  const file = process.platform === 'win32' ? name + '.exe' : name;
  return process.env.SQUIRREL_TEST_PG_BIN ? resolve(process.env.SQUIRREL_TEST_PG_BIN, file) : file;
};
const run = (name, args) => execFileSync(executable(name), args, { windowsHide: true, stdio: 'inherit' });
const host = '127.0.0.1';
const port = await new Promise((resolvePort, reject) => {
  const listener = createServer();
  listener.once('error', reject);
  listener.listen(0, host, () => {
    const assigned = listener.address().port;
    listener.close(() => resolvePort(assigned));
  });
});
const password = () => randomBytes(32).toString('hex');
const ownerSecret = password();
const dir = mkdtempSync(join(tmpdir(), 'squirrel-postgres-'));
const data = join(dir, 'data');
const pw = join(dir, 'init-password');
const url = (role, secret) => 'postgresql://' + role + ':' + secret + '@' + host + ':' + port + '/squirrel_test';
try {
  writeFileSync(pw, ownerSecret, { mode: 0o600 });
  run('initdb', ['-D', data, '-U', 'squirrel_owner', '--pwfile=' + pw, '--auth=scram-sha-256', '--no-locale', '-E', 'UTF8']);
  rmSync(pw);
  run('pg_ctl', ['-D', data, '-l', join(dir, 'server.log'), '-o', '-h ' + host + ' -p ' + port, '-w', 'start']);
  const client = new Client({ host, port, user: 'squirrel_owner', password: ownerSecret, database: 'postgres' });
  try {
    await client.connect();
    console.log((await client.query('SELECT version()')).rows[0].version);
    await client.query('CREATE DATABASE squirrel_test');
  } finally {
    await client.end();
  }
  // Each test file can start its own API, worker and TS compiler processes.
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-concurrency=1',
    process.argv.includes('--full') ? 'tests/*.test.mjs' : 'tests/postgres-auth.integration.test.mjs'], {
    cwd: root, windowsHide: true, stdio: 'inherit',
    env: { ...process.env, SQUIRREL_TEST_POSTGRES_DISPOSABLE: 'true',
      SQUIRREL_TEST_POSTGRES_ADMIN_URL: url('squirrel_owner', ownerSecret),
      SQUIRREL_TEST_POSTGRES_RUNTIME_URL: url('squirrel_runtime', password()) },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (existsSync(join(data, 'postmaster.pid'))) run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
