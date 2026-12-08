// Copies the pdf.js runtime assets (cmaps, standard fonts, WASM image decoders,
// ICC profiles) from the installed pdfjs-dist into packages/reader/public/pdfjs,
// so they always match the library version. Runs before every build.
// Skipped on purpose: quickjs (PDF JavaScript, which we never enable) and the
// *_nowasm_fallback.js decoders (WASM is always available: the extension CSP
// allows 'wasm-unsafe-eval', and the fallbacks would be blocked there anyway).
import { cpSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'packages/reader/package.json'));
const src = dirname(require.resolve('pdfjs-dist/package.json'));
const out = join(root, 'packages/reader/public/pdfjs');

for (const dir of ['cmaps', 'standard_fonts', 'iccs', 'wasm']) {
  rmSync(join(out, dir), { recursive: true, force: true });
  mkdirSync(join(out, dir), { recursive: true });
  for (const name of readdirSync(join(src, dir))) {
    if (dir === 'wasm' && (/quickjs/i.test(name) || name.endsWith('_nowasm_fallback.js'))) continue;
    cpSync(join(src, dir, name), join(out, dir, name), { recursive: true });
  }
}
console.log(`pdf.js assets synced from pdfjs-dist ${require('pdfjs-dist/package.json').version}`);
