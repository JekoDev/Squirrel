import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanText, scanTree } from '../scripts/security-preflight.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'squirrel-security-preflight-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  return root;
}

test('security preflight blocks signing files and Android and Windows build outputs even when binary',async t=>{
  const root=await fixture(t);
  const files=['private.keystore','LOCAL.properties','test.JKS','build.apk','build.apk.idsig','android.aab','Squirrel.exe','preview.MSIX','debug.pdb'];
  for (const file of files) await writeFile(path.join(root,file),Buffer.from([0,1,2]));
  const findings=await scanTree(root);
  assert.deepEqual(findings.map(f=>f.file).sort(),files.sort());
});

test('security preflight detects high-confidence secrets without returning values', async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, 'config.txt'), ['API', '_KEY="abcdefghijklmnopqrstuvwxyz123456"\n'].join(''));
  const findings = await scanTree(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, 'secret');
  assert.match(findings[0].reason, /api_key/i);
  assert.equal('value' in findings[0], false);
  assert.equal(JSON.stringify(findings).includes('abcdefghijklmnopqrstuvwxyz'), false);
});

test('security preflight detects quoted JSON and uppercase environment secret assignments', async (t) => {
  const root = await fixture(t);
  const fixtureValue = ['abcdefghijklmnopqrstuvwxyz', '0123456789'].join('');
  const apiKeyName = ['OPENAI', 'API', 'KEY'].join('_');
  const databaseUrlName = ['DATABASE', 'URL'].join('_');
  await writeFile(path.join(root, 'settings.json'), JSON.stringify({ [apiKeyName]: fixtureValue }));
  const databaseUrl = ['postgres://user:', fixtureValue, '@db.example/squirrel'].join('');
  await writeFile(path.join(root, 'worker.env'), `${databaseUrlName}=${databaseUrl}\n`);
  const findings = await scanTree(root);
  assert.equal(findings.filter((item) => item.kind === 'secret').length, 2);
  assert.deepEqual(findings.filter((item) => item.kind === 'artifact').map((item) => item.file), ['worker.env']);
  assert.equal(JSON.stringify(findings).includes(fixtureValue), false);
});

test('security preflight ignores documented passwords and non-secret pattern constants', () => {
  const content = [
    'const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;',
    'const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(32));',
    '"password": "choose-at-least-12-characters"',
    "api_token: 'must-not-be-persisted'",
  ].join('\n');
  assert.deepEqual(scanText(content, 'examples.md'), []);
});

test('security preflight ignores placeholders, examples and excluded dependency/build trees', async (t) => {
  const root = await fixture(t);
  await mkdir(path.join(root, 'node_modules'), { recursive: true });
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, '.env.example'), [
    'API_KEY=replace-me',
    'SQUIRREL_MIGRATOR_DATABASE_URL=postgresql://squirrel_migrator:change-me@localhost:5432/squirrel',
  ].join('\n'));
  await writeFile(path.join(root, 'README.md'), 'API_KEY=${API_KEY}\nTOKEN="example-token-value"\n');
  await writeFile(path.join(root, 'node_modules', 'ignored.txt'), `ghp_${'abcdefghijklmnopqrstuvwxyz1234567890'}\n`);
  await writeFile(path.join(root, 'dist', 'ignored.txt'), `-----BEGIN ${'PRIVATE KEY'}-----\n`);
  assert.deepEqual(await scanTree(root), []);
});

test('security preflight reports sensitive artifacts by path and ignores normal assets', async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, 'local.sqlite'), Buffer.from([1, 2, 3, 4]));
  await writeFile(path.join(root, 'logo.png'), Buffer.from([1, 2, 3, 4]));
  const findings = await scanTree(root);
  assert.deepEqual(findings.map(({ kind, file }) => ({ kind, file })), [{ kind: 'artifact', file: 'local.sqlite' }]);
});

test('security preflight does not follow symlinks outside the working tree', async (t) => {
  const root = await fixture(t);
  const outside = path.join(await fixture(t), 'outside.txt');
  await writeFile(outside, `ghp_${'abcdefghijklmnopqrstuvwxyz1234567890'}\n`);
  try {
    await symlink(outside, path.join(root, 'outside.txt'));
  } catch (error) {
    if (['EACCES', 'EPERM', 'UNKNOWN'].includes(error?.code)) {
      t.skip('symlink creation is not permitted in this environment');
      return;
    }
    throw error;
  }
  assert.deepEqual(await scanTree(root), []);
});

test("Compose URL placeholders must occupy the entire password field", () => {
  const setting = "DATABASE_URL: " + "postgresql://squirrel_runtime:";
  const ref = "$" + "{SQUIRREL_PG_RUNTIME_PASSWORD:?Missing-password}";
  const scan = value => scanText(setting + value + "@database:5432/squirrel", "compose.yaml");
  assert.equal(scan(ref).length, 0);
  assert.equal(scan("literal" + ref).length, 1);
  assert.equal(scan(ref + "literal").length, 1);
  assert.equal(scan(ref.replace(":?", ":-")).length, 1);
});

test('directory junctions are never traversed, including sensitive paths', async (t) => {
  const root = await fixture(t);
  const outside = await fixture(t);
  await writeFile(path.join(outside, 'outside.sqlite'), 'outside');
  const nested = path.join(root, '.hidden');
  await mkdir(nested);
  for (const name of ['external', '.env']) {
    try {
      await symlink(outside, path.join(nested, name), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('junction creation denied');
      throw error;
    }
  }
  assert.deepEqual((await scanTree(root)).map(item => item.file), ['.hidden/.env']);
});

test('a placeholder cannot suppress a later assignment on the same line', () => {
  const prefix = 'confidential'.repeat(3);
  const text = JSON.stringify({password:'choose-at-least-12-characters', [prefix + '_token']: prefix});
  const findings = scanText(text, 'inline.json');
  assert.equal(findings.length, 1);
  assert.ok(!JSON.stringify(findings).includes(prefix));
});

test('security preflight masks external model and history credentials',async t=>{
  const root=await fixture(t);
  const value=Buffer.alloc(32,45).toString('base64');
  await writeFile(path.join(root,'configuration.txt'),'SQUIRREL_AI_HISTORY_KEY='+value+'\nSQUIRREL_AI_PROFILE_TEAM_KEY="'+value+'"');
  const findings=await scanTree(root);
  assert.equal(findings.filter(f=>f.reason.startsWith('Brain ')).length,2);
  assert.ok(!JSON.stringify(findings).includes(value));
});

test('security preflight redacts authenticator encryption keys', async (t) => {
  const root = await fixture(t);
  const value = 'ab'.repeat(32);
  await writeFile(path.join(root,'settings.json'),JSON.stringify({SQUIRREL_TOTP_KEY:value,SQUIRREL_NEXT_TOTP_KEY:value},null,2));
  const findings = await scanTree(root);
  assert.equal(findings.filter(row=>row.reason==='authenticator encryption key').length,2);
  assert.ok(!JSON.stringify(findings).includes(value));
});
