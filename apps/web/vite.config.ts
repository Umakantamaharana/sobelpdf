/**
 * Web app / PWA build (apps/web/dist), served at sobelpdf.stirixo.com/app/ and
 * wrapped by the Android app. Same reader as the extension; the platform adapter
 * (packages/reader/src/platform) picks IndexedDB storage at runtime.
 *
 * - base './' so the build works under any path (/app/ on the site, / locally).
 * - pdf.js cmaps + standard fonts and THIRD_PARTY_NOTICES.txt (packages/reader/public)
 *   are copied into the output; apps/web/public adds the web manifest and app icons.
 * - A service worker (sw.js) is generated after bundling with the exact list of
 *   hashed files to precache, so the app opens offline. The ONNX WASM and the
 *   voice bundles (~25 MB) are not precached: they are cached the first time
 *   the AI voice is used.
 */
import { defineConfig, mergeConfig, type Plugin } from 'vite';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readerConfig, READER_PUBLIC } from '../../packages/reader/vite.shared.ts';

const root = import.meta.dirname;
const outDir = resolve(root, 'dist');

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
      cpSync(resolve(READER_PUBLIC, 'pdfjs'), resolve(outDir, 'pdfjs'), { recursive: true });
      cpSync(resolve(READER_PUBLIC, 'THIRD_PARTY_NOTICES.txt'), resolve(outDir, 'THIRD_PARTY_NOTICES.txt'));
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

export default defineConfig(
  mergeConfig(readerConfig, {
    root,
    base: './',
    publicDir: resolve(root, 'public'),
    plugins: [webExtras()],
    build: {
      outDir,
      emptyOutDir: true,
      target: 'esnext',
      rolldownOptions: { input: { index: resolve(root, 'index.html') } },
    },
  }),
);
