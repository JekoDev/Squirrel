import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const moduleIdPattern = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/;
const args = process.argv.slice(2);
if (args[0]==='--') args.shift();
const options = new Map();
for (let index = 0; index < args.length; index += 2) {
  const flag = args[index];
  const value = args[index + 1];
  if (!flag?.startsWith('--') || !value || value.startsWith('--')) {
    throw new Error('Use --module-id <id> --name <English name> [--name-de <German name>] [--metric <metric>] [--out <directory>].');
  }
  const key = flag.slice(2);
  if (!['module-id', 'name', 'name-de', 'out', 'metric'].includes(key) || options.has(key)) {
    throw new Error(`Unknown or repeated option: ${flag}`);
  }
  options.set(key, value);
}

const moduleId = options.get('module-id');
const name = options.get('name');
const nameDe = options.get('name-de') ?? name;
if (!moduleId || !moduleIdPattern.test(moduleId) || moduleId.length > 160) {
  throw new Error('Provide a module ID such as leafypaw.inventory.stock-alert.');
}
if (!name?.trim() || !nameDe?.trim() || name.length > 80 || nameDe.length > 80) {
  throw new Error('Provide an English name (and optional German name), each up to 80 characters.');
}

const publisher=moduleId.split(/[.-]/)[0];
if (publisher.length < 2 || publisher.length > 63 ||
    ['leafypaw.inventory.stock-data','leafypaw.inventory.stock-overview'].includes(moduleId)) {
  throw new Error('Use a publisher prefix of 2–63 characters and a non-reserved module ID.');
}
const metric=options.get('metric') ?? 'unitsOnHand';
if (!['activeSkus','unitsOnHand','lowStockCount','openOrderCount'].includes(metric)) {
  throw new Error('Choose unitsOnHand, activeSkus, lowStockCount or openOrderCount.');
}
const detailKey=metric==='activeSkus'?'openOrderCount':'activeSkus';
const dataSchema=JSON.parse(readFileSync(new URL('../modules/leafypaw.inventory.stock-data/schemas/summary-output.schema.json',import.meta.url),'utf8'));

const outputDirectory = resolve(options.get('out') ?? `modules/${moduleId}`);
if (existsSync(outputDirectory)) throw new Error(`Output already exists: ${outputDirectory}`);
mkdirSync(dirname(outputDirectory), { recursive: true });
mkdirSync(outputDirectory);
mkdirSync(resolve(outputDirectory, 'schemas'));
mkdirSync(resolve(outputDirectory, 'tests'));

const manifest = {
  contractVersion: '1.0',
  moduleId,
  publisher,
  version: '1.0.0',
  kind: 'visual',
  name: { en: name, de: nameDe },
  description: {
    en: 'A starter metric card connected to Squirrel’s read-only stock summary.',
    de: 'Eine Startvorlage für eine Kennzahlenkarte mit Squirrels schreibgeschützter Lagerübersicht.',
  },
  license: 'SEE-LICENSE-IN-REPOSITORY',
  trustTier: 'untrusted',
  dependencies: [{ moduleId: 'leafypaw.inventory.stock-data', version: '^1.0.0', optional: false }],
  configSchema: 'schemas/config.schema.json',
  outputSchema: 'schemas/data.schema.json',
  capabilities: ['inventory.read'],
  permissions: ['stock.read'],
  actions: [],
  renderer: {
    component: 'metric-card',
    dataAction: 'leafypaw.inventory.stock-data#summary',
    config: {
      valueKey: metric,
      label: { en: name, de: nameDe },
      detailKey,
      detailLabel: detailKey==='openOrderCount' ? { en:'open orders', de:'offene Aufträge' } : { en: 'active SKUs', de: 'aktive SKUs' },
    },
  },
};
const configSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['valueKey', 'label', 'detailKey', 'detailLabel'],
  properties: {
    valueKey: { type: 'string', enum: ['activeSkus', 'unitsOnHand', 'lowStockCount', 'openOrderCount'] },
    label: { $ref: '#/$defs/localizedLabel' },
    detailKey: { type: 'string', enum: ['activeSkus', 'lowStockCount', 'openOrderCount'] },
    detailLabel: { $ref: '#/$defs/localizedLabel' },
  },
  $defs: {
    localizedLabel: {
      type: 'object', required: ['en'], additionalProperties: false,
      properties: {
        en: { type: 'string', minLength: 1, maxLength: 80 },
        de: { type: 'string', minLength: 1, maxLength: 80 },
      },
    },
  },
  additionalProperties: false,
};
const example = {activeSkus: 4, unitsOnHand: '123', lowStockCount: 1, openOrderCount: 2};
const contract = {
  moduleId, permission: 'stock.read', response: example,
  expected: {value: example[metric], detail: example[detailKey]},
};
const readme = [
  '# ' + moduleId, '',
  'A bilingual dashboard card backed by the read-only stock summary. The package contains only data.',
  'Zweisprachige Kennzahlenkarte für das Dashboard. Die Karte liest die Lagerübersicht mit den Rechten des angemeldeten Kontos.', '',
  '## Test / Testen', '',
  'From the repository root, run the following command using the actual package path.', '',
  '    node --import tsx scripts/test-module.mjs modules/' + moduleId, '',
  'The runner checks tests/card.json against the renderer and the API in a disposable database. It never writes to the configured warehouse.',
  'Der Test prüft Beispieldaten, Berechtigungen, Aktivierung und Dashboard in einer temporären Datenbank.', '',
  '## Data and UI / Daten und Oberfläche', '',
  '- manifest.json → renderer.config selects the main metric, detail metric and localized labels.',
  '- schemas/config.schema.json defines editable settings. schemas/data.schema.json describes the response.',
  '- tests/card.json supplies a synthetic API response and expected card values. Update both expected values when changing metrics.',
  '- Die Messwerte und Beschriftungen stehen in renderer.config. Nach Änderungen die Erwartungswerte in tests/card.json anpassen.',
  '- Stock quantities are decimal strings. Counts are integers. The dependency leafypaw.inventory.stock-data supplies the summary.',
  '- Access requires stock.read and module.invoke. The server scopes data by tenant and warehouse.', '',
  '## Activate / Aktivieren', '',
  'Place this directory under modules/, restart the API, enable the card as admin in Modules and add it in Studio.',
  'Ordner unter modules/ ablegen, API neu starten, als Admin unter Module aktivieren und im Studio zum Dashboard hinzufügen.', '',
  '## Python API', '',
  'With a signed-in squirrel_wms.Client named api, read the current value.', '',
  '    data = api.request("GET", "modules/' + moduleId + '/data")',
  '    print(data["' + metric + '"])', '',
].join('\n');

writeFileSync(resolve(outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
writeFileSync(resolve(outputDirectory, 'schemas/config.schema.json'), `${JSON.stringify(configSchema, null, 2)}\n`, { flag: 'wx' });
for (const [path,content] of [['schemas/data.schema.json',dataSchema],['tests/card.json',contract]]) {
  writeFileSync(resolve(outputDirectory,path),JSON.stringify(content,null,2)+'\n',{flag:'wx'});
}
writeFileSync(resolve(outputDirectory, 'README.md'), readme, { flag: 'wx' });
process.stdout.write(`Created ${moduleId} at ${outputDirectory}\n`);
