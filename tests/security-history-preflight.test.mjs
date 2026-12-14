import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { scanHistory } from '../scripts/security-history-preflight.mjs';
import { scanIndex } from '../scripts/security-index-preflight.mjs';
import { scanTree } from '../scripts/security-preflight.mjs';

const execFileAsync = promisify(execFile);

async function git(root, args) {
  await execFileAsync('git', args, { cwd: root, windowsHide: true });
}

async function repo() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'squirrel-security-history-'));
  await git(root, ['init', '--quiet']);
  await git(root, ['config', 'user.email', 'security-test@example.invalid']);
  await git(root, ['config', 'user.name', 'Security Test']);
  return root;
}

test('index scan reads the first staged snapshot even when the working copy was cleaned',async t=>{
  const root=await repo();
  t.after(()=>rm(root,{recursive:true,force:true}));
  await assert.rejects(scanIndex(root),/empty/);
  const secret='ghp_'+'a'.repeat(36);
  const file=path.join(root,'clean now.txt');
  await writeFile(file,secret);
  await git(root,['add','clean now.txt']);
  await writeFile(file,'safe');
  assert.deepEqual(await scanTree(root),[]);
  const result=await scanIndex(root);
  assert.equal(result.findings.length,1);
  assert.equal(result.findings[0].file,'clean now.txt');
  assert.ok(!JSON.stringify(result).includes(secret));
  await git(root,['add','clean now.txt']);
  assert.deepEqual((await scanIndex(root)).findings,[]);
});

test('index scan flags forced runtime data, binary databases, nonregular and oversized entries',async t=>{
  const root=await repo();
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(path.join(root,'.squirrel'));
  await writeFile(path.join(root,'.gitignore'),'.squirrel/\n');
  await writeFile(path.join(root,'.squirrel','local.json'),'{}');
  await writeFile(path.join(root,'store.db'),Buffer.from([0,1]));
  await writeFile(path.join(root,'large.txt'),'x'.repeat(2_000_001));
  await git(root,['add','-f','.']);
  const id=(await execFileAsync('git',['rev-parse',':store.db'],{cwd:root})).stdout.trim();
  await git(root,['update-index','--add','--cacheinfo','120000,'+id+',link']);
  const result=await scanIndex(root);
  assert.deepEqual(result.findings.map(item=>item.file).sort(),['.squirrel/local.json','large.txt','link','store.db']);
  assert.equal(result.binary,1);
  assert.equal(result.oversized,1);
});

test('BOM-marked Windows exports are checked in the worktree, index and history',async t=>{
  const root=await repo();
  t.after(()=>rm(root,{recursive:true,force:true}));
  const secret='ghp_'+'b'.repeat(36);
  const bytes=Buffer.from('\ufeffsettings\r\n'+secret,'utf16le');
  await writeFile(path.join(root,'little.txt'),bytes);
  await writeFile(path.join(root,'big.txt'),Buffer.from(bytes).swap16());
  await git(root,['add','.']);
  await git(root,['commit','-qm','Windows exports']);
  for (const findings of [await scanTree(root),(await scanIndex(root)).findings,(await scanHistory(root)).findings]) {
    assert.deepEqual(findings.map(item=>item.line),[2,2]);
    assert.ok(!JSON.stringify(findings).includes(secret));
  }
});

test('security history scan finds a removed secret without exposing its value', async () => {
  const root = await repo();
  const secret = ['ghp_', 'abcdefghijklmnopqrstuvwxyz1234567890'].join('');
  await writeFile(path.join(root, 'old-config.txt'), `TOKEN=${secret}\n`);
  await writeFile(path.join(root, 'local.sqlite'), Buffer.from([1, 2, 3, 4]));
  await git(root, ['add', 'old-config.txt', 'local.sqlite']);
  await git(root, ['commit', '--quiet', '-m', 'add fixture']);
  const firstCommit = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })).stdout.trim();
  await git(root, ['rm', '--quiet', 'old-config.txt']);
  await git(root, ['commit', '--quiet', '-m', 'remove fixture']);

  const result = await scanHistory(root);
  assert.ok(result.commits >= 2);
  assert.ok(result.findings.some((item) => item.file === 'old-config.txt' && item.commit === firstCommit.slice(0, 12)));
  assert.ok(result.findings.some((item) => item.file === 'local.sqlite' && item.kind === 'artifact'));
  assert.equal(JSON.stringify(result.findings).includes(secret), false);
});

test('security history scan rejects a repository without reachable commits', async () => {
  const root = await repo();
  await assert.rejects(() => scanHistory(root), /no reachable commits/);
});

test('commit and nested tag messages remain visible to the scanner despite replacement refs', async () => {
  const root = await repo();
  const secret = ['ghp_', 'z'.repeat(32)].join('');
  await git(root, ['commit', '--allow-empty', '-qm', 'original ' + secret]);
  await git(root, ['tag', '-a', 'inner', '-m', 'annotation ' + secret]);
  await git(root, ['tag', '-a', 'outer', 'inner', '-m', 'release']);
  await git(root, ['tag', '-d', 'inner']);
  await git(root, ['commit', '--allow-empty', '-qm', 'clean']);
  await git(root, ['replace', 'HEAD~1', 'HEAD']);
  const result = await scanHistory(root);
  assert.equal(result.annotatedTags, 2);
  assert.equal(result.commits, 2);
  assert.deepEqual(result.findings.map(item => item.file), ['<annotated tag>', '<commit>']);
  assert.ok(!JSON.stringify(result).includes(secret));
});

test('a shallow checkout cannot pass as full history', async () => {
  const root = await repo();
  await git(root, ['commit', '--allow-empty', '-qm', 'first']);
  await git(root, ['commit', '--allow-empty', '-qm', 'second']);
  // Mark the tip as the shallow boundary without starting a Git transport.
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root });
  await writeFile(path.join(root, '.git', 'shallow'), stdout.trim() + '\n');
  await assert.rejects(scanHistory(root), /shallow repository/);
});
