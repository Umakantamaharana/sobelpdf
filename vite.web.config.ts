/**
 * vite.web.config.ts — Build of the web app / PWA (dist-web/), served at
 * sobelpdf.stirixo.com/app/. Same reader code as the extension; the platform
 * adapter (src/platform) picks IndexedDB storage at runtime.
 *
 * - base './' so the build works under any path (/app/ on the site, / locally).
 * - public/pdfjs (cmaps + standard fonts) is copied into the output; web/public
 *   adds the web manifest and app icons.
 * - A service worker (sw.js) is generated after bundling with the exact list of
 *   hashed files to precache, so the app opens offline. The ONNX WASM and the
 *   voice bundles (~25 MB) are not precached: they are cached the first time
 *   the AI voice is used.
 */
import { defineConfig, type Plugin } from 'vite';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const root = resolve(__dirname, 'web');
const outDir = resolve(__dirname, 'dist-web');

/** Files fetched only by the optional AI voice: cached on first use, not up front. */
const LAZY = /(ort-wasm|kokoro|transformers|onnx)/i;

function webExtras(): Plugin {
  let files: string[] = [];
  return {
    name: 'sobelpdf-web-extras',
    apply: 'build',
    generateBundle(_opts, bundle) {
      files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
    },
    closeBundle() {
      cpSync(resolve(__dirname, 'public/pdfjs'), resolve(outDir, 'pdfjs'), { recursive: true });
      const extras = ['./manifest.webmanifest', './icons/icon-192.png', './icons/favicon-32.png'];
      const precache = ['./', ...extras, ...files.filter((f) => !LAZY.test(f) && f !== 'index.html').map((f) => './' + f)];
      const version = createHash('sha256').update(precache.join('\n')).digest('hex').slice(0, 12);
      const sw = readFileSync(resolve(root, 'sw.template.js'), 'utf8')
        .replace('__VERSION__', version)
        .replace('__PRECACHE__', JSON.stringify(precache));
      writeFileSync(resolve(outDir, 'sw.js'), sw); // closeBundle runs after the write
    },
  };
}

export default defineConfig({
  root,
  base: './',
  publicDir: resolve(root, 'public'),
  plugins: [webExtras()],
  resolve: {
    alias: {
      // kokoro-js statically imports these Node built-ins on a dead (server) path.
      'fs/promises': resolve(__dirname, 'src/shim/node-empty.ts'),
      path: resolve(__dirname, 'src/shim/node-empty.ts'),
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'esnext',
    rollupOptions: { input: { index: resolve(root, 'index.html') } },
  },
  optimizeDeps: { exclude: ['kokoro-js', 'pdfjs-dist'] },
  worker: { format: 'es' },
});
