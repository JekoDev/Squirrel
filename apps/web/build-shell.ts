import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

export function offlineShell(): Plugin {
  return {
    name: 'squirrel-offline-shell',
    apply: 'build',
    async writeBundle(options, bundle) {
      if (!options.dir) throw new Error('Missing output directory for offline shell.');
      const directory = options.dir;
      const workerPath = resolve(directory, 'service-worker.js');
      const source = await readFile(workerPath, 'utf8');
      if (!source.includes('const shell = null;')) throw new Error('Missing offline shell manifest marker.');
      const files = [
        'index.html', 'manifest.webmanifest',
        'squirrel-logo-circle-64.png', 'squirrel-logo-circle-128.png', 'squirrel-logo-circle-512.png',
        'squirrel-logo-hex-64.png', 'squirrel-logo-hex-128.png', 'squirrel-logo-hex-512.png', 'squirrel-logo-hex-maskable.png',
        ...Object.keys(bundle).filter(file => /^assets\/.+\.(js|css|woff2?|png|svg)$/.test(file)).sort(),
      ];
      if (!files.some(file => file.endsWith('.js')) || !files.some(file => file.endsWith('.css'))) {
        throw new Error('Missing application assets for offline shell.');
      }
      const assets = await Promise.all(files.map(async file => ({
        path: '/' + file,
        integrity: 'sha256-' + createHash('sha256').update(await readFile(resolve(directory,file))).digest('base64'),
      })));
      const version = createHash('sha256').update(source).update(JSON.stringify(assets)).digest('hex').slice(0,24);
      await writeFile(workerPath, source.replace('const shell = null;', () =>
        'const shell = ' + JSON.stringify({version, assets}) + ';'));
    },
  };
}
