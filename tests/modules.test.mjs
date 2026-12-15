import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, link, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { loadModuleDirectory } from '../packages/modules/src/index.ts';

const moduleRoot = fileURLToPath(new URL('../modules/', import.meta.url));
const options = {
  capabilities: ['inventory.read'],
  permissions: ['stock.read'],
  commands: ['inventory.read.summary'],
  renderers: ['metric-card'],
};

test('example visual and logic modules load, validate config, enforce permission and validate command output', async () => {
  const registry = loadModuleDirectory(moduleRoot, options);
  const modules = registry.list();
  assert.ok(modules.some(item=>item.moduleId==='leafypaw.inventory.stock-data' && item.kind==='logic'));
  assert.equal(modules.find((module) => module.moduleId === 'leafypaw.inventory.stock-overview').renderer.component, 'metric-card');

  const validConfig = {
    valueKey: 'unitsOnHand', label: { en: 'Units on hand', de: 'Menge auf Lager' },
    detailKey: 'activeSkus', detailLabel: { en: 'active SKUs', de: 'aktive SKUs' },
  };
  assert.equal(registry.validateConfig('leafypaw.inventory.stock-overview', validConfig), true);
  assert.throws(() => registry.validateConfig('leafypaw.inventory.stock-overview', { ...validConfig, valueKey: 'shell' }), {
    code: 'MODULE_CONFIG_INVALID',
  });

  registry.registerCommand('inventory.read.summary', () => ({
    activeSkus: 4, unitsOnHand: '123', lowStockCount: 1, openOrderCount: 2,
  }));
  const context = { tenantId: 'tenant-demo', actorId: 'user-demo', permissions: new Set(['stock.read']) };
  const result = await registry.renderData('leafypaw.inventory.stock-overview', context);
  assert.deepEqual({ ...result }, { activeSkus: 4, unitsOnHand: '123', lowStockCount: 1, openOrderCount: 2 });
  await assert.rejects(registry.renderData('leafypaw.inventory.stock-overview', {
    ...context, permissions: new Set(),
  }), { code: 'MODULE_PERMISSION_DENIED' });
  await assert.rejects(registry.invoke('leafypaw.inventory.stock-data', 'summary', { unexpected: true }, context), {
    code: 'MODULE_INPUT_INVALID',
  });

  const invalidOutputRegistry = loadModuleDirectory(moduleRoot, options);
  invalidOutputRegistry.registerCommand('inventory.read.summary', () => ({ activeSkus: 'four' }));
  await assert.rejects(invalidOutputRegistry.renderData('leafypaw.inventory.stock-overview', context), {
    code: 'MODULE_OUTPUT_INVALID',
  });
});

test('module scaffold creates a valid localized visual package and refuses to overwrite it', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'squirrel-module-scaffold-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, 'modules');
  const output = join(root, 'generated-card');
  const script = fileURLToPath(new URL('../scripts/create-module.mjs', import.meta.url));
  await mkdir(root);
  await cp(join(moduleRoot, 'leafypaw.inventory.stock-data'), join(root, 'leafypaw.inventory.stock-data'), { recursive: true });
  const args = [script, '--module-id', 'leafypaw.test.generated-card', '--name', 'Generated metric',
    '--name-de', 'Generierte Kennzahl', '--out', output];
  const generated = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr);
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.trustTier, 'untrusted');
  assert.equal(manifest.renderer.dataAction, 'leafypaw.inventory.stock-data#summary');
  assert.equal(manifest.renderer.config.label.de, 'Generierte Kennzahl');

  const registry = loadModuleDirectory(root, options);
  const moduleId = 'leafypaw.test.generated-card';
  const descriptor = registry.list().find((module) => module.moduleId === moduleId);
  assert.ok(descriptor);
  assert.equal(registry.validateConfig(moduleId, descriptor.renderer.config), true);
  registry.registerCommand('inventory.read.summary', () => ({ activeSkus: 2, unitsOnHand: '12', lowStockCount: 1, openOrderCount: 3 }));
  assert.deepEqual({ ...await registry.renderData(moduleId, {
    tenantId: 'tenant-demo', actorId: 'user-demo', permissions: new Set(['stock.read']),
  }) }, { activeSkus: 2, unitsOnHand: '12', lowStockCount: 1, openOrderCount: 3 });

  const runCheck = ()=>spawnSync(process.execPath,['--import','tsx','scripts/test-module.mjs',output],
    {encoding:'utf8',windowsHide:true,timeout:30000});
  const check=runCheck();
  assert.equal(check.status,0,check.stderr);
  assert.match(check.stdout,/dashboard publication/);
  const contract=JSON.parse(await readFile(join(output,'tests/card.json'),'utf8'));
  contract.expected.value='incorrect';
  await writeFile(join(output,'tests/card.json'),JSON.stringify(contract));
  const incorrect=runCheck();
  assert.notEqual(incorrect.status,0);
  assert.match(incorrect.stderr,/AssertionError/);
  const schemaPath=join(output,'schemas/data.schema.json');
  const schema=JSON.parse(await readFile(schemaPath,'utf8'));
  schema.properties.activeSkus.maximum=1;
  await writeFile(schemaPath,JSON.stringify(schema));
  const strictRegistry=loadModuleDirectory(root,options);
  strictRegistry.registerCommand('inventory.read.summary',()=>contract.response);
  await assert.rejects(strictRegistry.renderData(moduleId,{
    tenantId:'tenant-demo',actorId:'user-demo',permissions:new Set(['stock.read']),
  }),{code:'MODULE_OUTPUT_INVALID'});
  for(const flags of [['--metric','invalid'],['--module-id','a.card'],['--module-id','leafypaw.inventory.stock-data']]) {
    const bad=spawnSync(process.execPath,[script,'--name','Invalid','--out',join(temp,'invalid'),
      ...(flags[0]==='--metric'?['--module-id','example.invalid']:[]),...flags],{encoding:'utf8',windowsHide:true});
    assert.notEqual(bad.status,0);
    assert.doesNotMatch(bad.stderr,/Output already exists/);
  }
  const duplicate = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /Output already exists/);
});

test('module loader rejects capabilities, unsafe package paths and remote schema references', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'squirrel-modules-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const makePackage = async (directory, manifest, schema) => {
    const packagePath = join(root, directory);
    await mkdir(packagePath, { recursive: true });
    await writeFile(join(packagePath, 'manifest.json'), JSON.stringify(manifest));
    if (schema) {
      await mkdir(join(packagePath, 'schemas'), { recursive: true });
      await writeFile(join(packagePath, 'schemas', 'config.schema.json'), JSON.stringify(schema));
    }
  };
  const baseManifest = {
    contractVersion: '1.0', moduleId: 'leafypaw.test.sample', publisher: 'leafypaw', version: '1.0.0',
    kind: 'logic', name: { en: 'Sample' }, description: { en: 'Test fixture' }, license: 'MIT', trustTier: 'untrusted',
    dependencies: [], configSchema: 'schemas/config.schema.json', capabilities: ['inventory.read'], permissions: ['stock.read'], actions: [],
  };

  await makePackage('linked', baseManifest, null);
  await link(join(root,'linked','manifest.json'),join(root,'alias.json'));
  assert.throws(()=>loadModuleDirectory(root,options),{code:'MODULE_PATH_INVALID'});
  await rm(join(root,'alias.json'));
  await rm(join(root,'linked'),{recursive:true});
  await makePackage('unknown-capability', { ...baseManifest, moduleId: 'leafypaw.test.capability', capabilities: ['system.shell'] }, {
    type: 'object', additionalProperties: false,
  });
  await assert.rejects(Promise.resolve().then(() => loadModuleDirectory(root, options)), { code: 'MODULE_CAPABILITY_UNKNOWN' });

  await rm(join(root, 'unknown-capability'), { recursive: true, force: true });
  await makePackage('path-escape', { ...baseManifest, moduleId: 'leafypaw.test.path', configSchema: '../outside.json' }, null);
  await assert.rejects(Promise.resolve().then(() => loadModuleDirectory(root, options)), { code: 'MODULE_PATH_INVALID' });

  await rm(join(root, 'path-escape'), { recursive: true, force: true });
  await makePackage('remote-ref', { ...baseManifest, moduleId: 'leafypaw.test.remote' }, {
    type: 'object', properties: { secret: { $ref: 'https://example.invalid/schema.json' } },
  });
  await assert.rejects(Promise.resolve().then(() => loadModuleDirectory(root, options)), { code: 'MODULE_EXTERNAL_REF_DENIED' });
});

test('visual data actions require a required module dependency and an allowlisted host command', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'squirrel-modules-dependencies-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const missingDependencyRoot = join(root, 'missing-dependency');
  await cp(moduleRoot, missingDependencyRoot, { recursive: true });
  const visualManifestPath = join(missingDependencyRoot, 'leafypaw.inventory.stock-overview', 'manifest.json');
  const visualManifest = JSON.parse(await readFile(visualManifestPath, 'utf8'));
  visualManifest.dependencies = [];
  await writeFile(visualManifestPath, JSON.stringify(visualManifest));
  assert.throws(() => loadModuleDirectory(missingDependencyRoot, options), {
    code: 'MODULE_ACTION_DEPENDENCY_REQUIRED',
  });

  const unknownCommandRoot = join(root, 'unknown-command');
  await cp(moduleRoot, unknownCommandRoot, { recursive: true });
  const logicManifestPath = join(unknownCommandRoot, 'leafypaw.inventory.stock-data', 'manifest.json');
  const logicManifest = JSON.parse(await readFile(logicManifestPath, 'utf8'));
  logicManifest.actions[0].commandId = 'inventory.read.unknown';
  await writeFile(logicManifestPath, JSON.stringify(logicManifest));
  assert.throws(() => loadModuleDirectory(unknownCommandRoot, options), {
    code: 'MODULE_COMMAND_UNKNOWN',
  });
});
