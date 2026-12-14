import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildServer } from '../apps/api/src/server.ts';

test('the production login shell is public while API and origin checks stay active', async (t) => {
  const webRoot = await mkdtemp(join(tmpdir(), 'squirrel-web-'));
  await mkdir(join(webRoot, 'assets'));
  await writeFile(join(webRoot, 'index.html'), '<main>Sign in</main>');
  await writeFile(join(webRoot, 'assets', 'app.js'), 'export default 1');
  const server = buildServer({ webRoot, dbPath: ':memory:', logger: false });
  t.after(async () => {
    await server.close();
    await rm(webRoot, { recursive: true, force: true });
  });
  server.get('/private', async () => 'protected');
  for (const url of ['/', '/index.html', '/dashboard']) {
    const response = await server.inject(url);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, '<main>Sign in</main>');
    assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/);
  }
  assert.equal((await server.inject('/assets/app.js?v=1')).body, 'export default 1');
  assert.equal((await server.inject({ method: 'HEAD', url: '/assets/app.js' })).statusCode, 200);
  assert.equal((await server.inject('/assets/missing.js')).statusCode, 404);
  assert.equal((await server.inject('/private')).statusCode, 401);
  assert.equal((await server.inject('/api/v1/inventory')).statusCode, 401);
  assert.equal((await server.inject('/api/v1/missing')).json().error.code, 'NOT_FOUND');
  assert.equal((await server.inject({ url: '/', headers: { host: 'invalid.example' } })).statusCode, 403);
  assert.equal((await server.inject({ url: '/assets/app.js', headers: { origin: 'https://invalid.example' } })).statusCode, 403);
});

const requireApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
const Fastify = requireApi('fastify');
const fastifyStatic = requireApi('@fastify/static');

test('static file requests cannot read a sibling of the web root', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'squirrel-static-'));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  const root = join(dir, 'public');
  await mkdir(root);
  await writeFile(join(root, 'index.html'), 'public page');
  await writeFile(join(dir, 'private.txt'), 'private fixture');
  app.register(fastifyStatic, { root, prefix: '/', wildcard: false });
  // Also exercise the plugin's path handling directly, outside the SPA fallback.
  app.register(fastifyStatic, { root, prefix: '/assets/', wildcard: true, decorateReply: false });
  app.setNotFoundHandler(async (_, reply) => reply.type('text/html').sendFile('index.html'));

  for (const prefix of ['/', '/assets/']) {
    const page = await app.inject(prefix + 'index.html');
    assert.equal(page.statusCode, 200);
    assert.equal(page.body, 'public page');

    for (const path of ['%2e%2e%2fprivate.txt', '..%5cprivate.txt', '%252e%252e%252fprivate.txt']) {
      const url = prefix + path;
      const response = await app.inject(url);
      assert.ok([200, 400, 403, 404].includes(response.statusCode), url);
      assert.ok(!response.body.includes('private fixture'), url);
      if (response.statusCode === 200) assert.equal(response.body, 'public page', url);
    }
  }
});
