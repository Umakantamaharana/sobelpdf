/**
 * Desktop app build: bundles the Electron main process and preload script into
 * dist-electron/ (CommonJS, Node target). The window content is the web app
 * build (apps/web/dist), which electron-builder packs as web/ (see
 * electron-builder.yml); build it first with `npm run build:web`.
 */
import { defineConfig } from 'vite';
import { builtinModules } from 'node:module';
import { resolve } from 'node:path';

const root = import.meta.dirname;

export default defineConfig({
  root,
  build: {
    outDir: 'dist-electron',
    emptyOutDir: true,
    ssr: true,
    target: 'node22',
    minify: false,
    rolldownOptions: {
      input: { main: resolve(root, 'src/main.ts'), preload: resolve(root, 'src/preload.ts') },
      external: ['electron', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
      output: { format: 'cjs', entryFileNames: '[name].cjs' },
    },
  },
});
