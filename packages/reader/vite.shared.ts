/**
 * vite.shared.ts — Build settings every shell (extension, web, Android, desktop)
 * needs to bundle the shared reader. Imported by each app's vite.config.ts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UserConfig } from 'vite';

export const READER_DIR = dirname(fileURLToPath(import.meta.url));
/** pdf.js cmaps + standard fonts, served at <app root>/pdfjs/. */
export const READER_PUBLIC = resolve(READER_DIR, 'public');

/** Folder of an installed package, found by walking up node_modules (workspaces hoist). */
function pkgDir(name: string): string {
  for (let d = READER_DIR; ; d = dirname(d)) {
    const p = resolve(d, 'node_modules', name);
    if (existsSync(p)) return p;
    if (dirname(d) === d) throw new Error(`${name} is not installed`);
  }
}

const shim = resolve(READER_DIR, 'src/shim/node-empty.ts');
const version: string = JSON.parse(readFileSync(resolve(READER_DIR, '../../package.json'), 'utf8')).version;

export const readerConfig: UserConfig = {
  // Shown in Settings → About (declared in src/env.d.ts).
  define: { __APP_VERSION__: JSON.stringify(version) },
  resolve: {
    alias: [
      // kokoro-js statically imports these Node built-ins on a dead (server) path.
      { find: /^fs\/promises$/, replacement: shim },
      { find: /^path$/, replacement: shim },
      // The ONNX Runtime WASM is bundled locally (kokoroWorker.ts); its package
      // `exports` hide dist/, so point at the file directly.
      { find: /^onnxruntime-web\/dist\/(.*)$/, replacement: pkgDir('onnxruntime-web') + '/dist/$1' },
    ],
  },
  // Keep heavy, pre-built WASM/ONNX out of the dep optimizer.
  optimizeDeps: { exclude: ['kokoro-js', 'pdfjs-dist'] },
  worker: { format: 'es' },
  // The big chunks are expected: pdf.js (viewer + worker, ~1.9 MB) and the
  // optional AI voice (kokoro / transformers, loaded only when it is used).
  build: { chunkSizeWarningLimit: 1500 },
};
