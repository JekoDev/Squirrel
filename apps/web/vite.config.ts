import { offlineShell } from './build-shell.ts';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const workspaceRoot = resolve(import.meta.dirname, '../..');

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), offlineShell(), {
    name: 'squirrel-browser-csp',
    generateBundle(_, bundle) {
      this.emitFile({type:'asset',fileName:'LICENSE.txt',source:readFileSync(resolve(workspaceRoot,'LICENSE'))});
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk' && Object.keys(chunk.modules).some(id => id.replaceAll('\\', '/').includes('/node_modules/ajv/'))) {
          this.error('AJV runtime code generation is incompatible with the web CSP. Import browser-only helpers instead.');
        }
      }
    },
  }],
  resolve: {
    alias: [
      { find: '@squirrel/modules/renderers', replacement: resolve(workspaceRoot, 'packages/modules/src/renderers.ts') },
      { find: '@squirrel/domain', replacement: resolve(workspaceRoot, 'packages/domain/src/index.ts') },
      { find: '@squirrel/layouts/placement', replacement: resolve(workspaceRoot, 'packages/layouts/src/placement.ts') },
      { find: '@squirrel/layouts', replacement: resolve(workspaceRoot, 'packages/layouts/src/index.ts') },
    ],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3001' },
  },
  build: {
    license: { fileName: 'THIRD-PARTY-NOTICES.txt' },
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const path = id.replaceAll('\\', '/');
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(path)) return 'react';
          if (path.endsWith('/apps/web/src/i18n.ts')) return 'translations';
        },
      },
    },
  },
});
