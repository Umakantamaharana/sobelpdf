/**
 * Chrome extension build (apps/extension/dist). @crxjs handles MV3 bundling: it
 * rewrites manifest paths, bundles the service worker + viewer as ES modules and
 * copies web_accessible_resources. The pdf.js worker and the ONNX/WASM assets are
 * emitted locally so nothing loads remotely (required by the MV3 CSP).
 * Output paths (src/viewer/viewer.html, pdfjs/…) are part of the published
 * extension: keep them stable.
 */
import { defineConfig, mergeConfig } from 'vite';
import { crx } from '@crxjs/vite-plugin';
import { readerConfig, READER_PUBLIC } from '../../packages/reader/vite.shared.ts';
import manifest from './manifest.json' with { type: 'json' };

export default defineConfig(
  mergeConfig(readerConfig, {
    root: import.meta.dirname,
    publicDir: READER_PUBLIC,
    plugins: [crx({ manifest })],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      target: 'esnext', // top-level await + WASM in the viewer and the voice worker
      rolldownOptions: {
        input: {
          viewer: 'src/viewer/viewer.html',
          popup: 'src/ui/popup.html',
        },
      },
    },
  }),
);
