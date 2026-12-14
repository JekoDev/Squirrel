import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const secret = () => randomBytes(32).toString('hex');
try {
  await writeFile(new URL('../.env.postgres', import.meta.url), [
    'SQUIRREL_PG_OWNER_PASSWORD=' + secret(),
    'SQUIRREL_PG_RUNTIME_PASSWORD=' + secret(),
    'SQUIRREL_BOOTSTRAP_TOKEN=' + secret(),
    'SQUIRREL_TENANT_ID=main',
    'SQUIRREL_TENANT_NAME=Squirrel',
    'SQUIRREL_HOST_PORT=3001',
    '',
  ].join('\n'), {flag:'wx',mode:0o600});
  console.info('Created .env.postgres. Keep it private and back it up separately.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error('Existing .env.postgres left unchanged. Reuse its credentials with the existing volume.');
  process.exitCode = 1;
}
