import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('production container retains runtime TypeScript support and prunes development dependencies', async () => {
  const [rootPackageText, apiPackageText, dockerfile] = await Promise.all([
    readFile(new URL('../package.json', import.meta.url), 'utf8'),
    readFile(new URL('../apps/api/package.json', import.meta.url), 'utf8'),
    readFile(new URL('../Dockerfile', import.meta.url), 'utf8'),
  ]);
  const rootPackage = JSON.parse(rootPackageText);
  const apiPackage = JSON.parse(apiPackageText);

  assert.equal(rootPackage.dependencies?.tsx, '^4.20.0', 'The start and worker scripts import tsx in production.');
  assert.equal(rootPackage.devDependencies?.tsx, undefined);
  assert.equal(apiPackage.devDependencies?.['@types/pg'], '^8.23.1', 'Type declarations must not ship as runtime dependencies.');
  assert.equal(apiPackage.dependencies?.['@types/pg'], undefined);
  assert.match(dockerfile, /corepack pnpm build\s+\\\s*&& corepack pnpm install --prod --frozen-lockfile/,
    'The image must build with development tools, then install only production dependencies.');
});
