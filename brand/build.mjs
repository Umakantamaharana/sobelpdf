/**
 * brand/build.mjs — Renders the sobelpdf logo SVGs into the PNGs the extension and the
 * Chrome Web Store need. Re-run after editing logo.svg / logo-small.svg:
 *
 *   node brand/build.mjs
 *
 * Uses sharp (already in node_modules via @huggingface/transformers).
 *   apps/extension/icons/icon16.png, icon32.png   ← logo-small.svg (simplified for tiny sizes)
 *   apps/extension/icons/icon48.png, icon128.png  ← logo.svg
 *   brand/wordmark.svg/.png, brand/wordmark-dark.png
 *   apps/extension/store/promo-440x280.png, store/marquee-1400x560.png
 *   sobelpdf-chrome-extension/ (website repo): assets/og.png (1200×630 link preview), favicon.png, assets/mark*.svg
 *   apps/web/public/icons/*  (web app / PWA: 192, 512, maskable 512, apple-touch 180, favicon)
 *   apps/android/android/app/src/main/res: launcher icons (mipmap-…) and splash.png files
 *   apps/android/store/  (Play listing: 512 icon, 1024×500 feature graphic)
 *   apps/desktop/build/  (desktop app: icon.png 1024, icons/NxN.png for Linux)
 */
import sharp from 'sharp';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const read = (f) => readFileSync(join(here, f), 'utf8');
const inner = (svg) => svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const FONT = "Inter, 'Segoe UI', system-ui, 'DejaVu Sans', sans-serif";

const mark = read('logo.svg');
const small = read('logo-small.svg');

async function png(svg, w, h, out) {
  await sharp(Buffer.from(svg), { density: 384 }).resize(w, h).png({ compressionLevel: 9 }).toFile(join(root, out));
  console.log('wrote', out);
}

// Mark placed inside a larger canvas (ids are prefixed so several copies can coexist).
const placed = (x, y, size, id = 'm') =>
  `<g transform="translate(${x} ${y}) scale(${size / 128})">${inner(mark).replaceAll('id="', `id="${id}-`).replaceAll('url(#', `url(#${id}-`)}</g>`;

function wordmark({ ink, muted }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 128" width="520" height="128">
  ${placed(0, 0, 128)}
  <text x="150" y="86" font-family="${FONT}" font-size="66" letter-spacing="-1.5">
    <tspan font-weight="700" fill="${ink}">sobel</tspan><tspan font-weight="400" fill="${muted}">pdf</tspan>
  </text>
</svg>`;
}

function promo(w, h) {
  const s = h / 280; // layout designed at 440×280
  const x0 = w * 0.065, mk = 110 * s, tx = x0 + mk + 22 * s;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#23262e"/><stop offset="1" stop-color="#0f1115"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.22" cy="0.5" r="0.45">
      <stop offset="0" stop-color="#ffcc2e" stop-opacity="0.14"/><stop offset="1" stop-color="#ffcc2e" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect width="${w}" height="${h}" fill="url(#glow)"/>
  ${placed(x0, (h - mk) / 2, mk)}
  <g font-family="${FONT}">
    <text x="${tx}" y="${h / 2 - 6 * s}" font-size="${44 * s}" letter-spacing="${-1 * s}">
      <tspan font-weight="700" fill="#ffffff">sobel</tspan><tspan font-weight="400" fill="#a9adb7">pdf</tspan>
    </text>
    <text x="${tx + 2 * s}" y="${h / 2 + 22 * s}" font-size="${13.5 * s}" fill="#c3c6cd">Read, annotate &amp; listen to PDFs.</text>
    <text x="${tx + 2 * s}" y="${h / 2 + 41 * s}" font-size="${13.5 * s}" fill="#c3c6cd">Private. Nothing leaves your device.</text>
    <rect x="${tx + 2 * s}" y="${h / 2 + 56 * s}" width="${48 * s}" height="${4.5 * s}" rx="${2.25 * s}" fill="#ffcc2e"/>
  </g>
</svg>`;
}

await png(small, 16, 16, 'apps/extension/icons/icon16.png');
await png(small, 32, 32, 'apps/extension/icons/icon32.png');
await png(mark, 48, 48, 'apps/extension/icons/icon48.png');
await png(mark, 128, 128, 'apps/extension/icons/icon128.png');

const wmLight = wordmark({ ink: '#16181d', muted: '#6b707b' });
writeFileSync(join(here, 'wordmark.svg'), wmLight);
await png(wmLight, 1040, 256, 'brand/wordmark.png');
await png(wordmark({ ink: '#ffffff', muted: '#a9adb7' }), 1040, 256, 'brand/wordmark-dark.png');

await png(promo(440, 280), 440, 280, 'apps/extension/store/promo-440x280.png');
await png(promo(1400, 560), 1400, 560, 'apps/extension/store/marquee-1400x560.png');

// Website: link-preview image, favicon and the mark as a standalone SVG.
await png(promo(1200, 630), 1200, 630, 'sobelpdf-chrome-extension/assets/og.png');
await png(mark, 180, 180, 'sobelpdf-chrome-extension/assets/apple-touch-icon.png');
await png(small, 32, 32, 'sobelpdf-chrome-extension/favicon.png');
writeFileSync(join(root, 'sobelpdf-chrome-extension/assets/mark.svg'), mark);
writeFileSync(join(root, 'sobelpdf-chrome-extension/assets/mark-small.svg'), small);

// Web app (PWA). "Maskable" icons are cropped to a circle or squircle by the OS,
// so the mark sits inside the central 80% safe zone on the brand colour.
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#1a1c22"/>${placed(16, 16, 128, 'k')}</svg>`;
await png(mark, 192, 192, 'apps/web/public/icons/icon-192.png');
await png(mark, 512, 512, 'apps/web/public/icons/icon-512.png');
await png(maskable, 512, 512, 'apps/web/public/icons/icon-maskable-512.png');
await png(mark, 180, 180, 'apps/web/public/icons/apple-touch-icon.png');
await png(small, 32, 32, 'apps/web/public/icons/favicon-32.png');

// Android app (apps/android). minSdk 26, so launchers use the adaptive icon:
// a 108dp foreground (the page, kept inside the ~66dp safe circle) over a
// background (the tile gradient), plus a one-colour layer for Android 13+
// themed icons. The legacy square/round PNGs are for launchers that ignore it.
// The splash is the mark on the dark brand colour (Android 12+ draws its own
// from the adaptive icon and windowSplashScreenBackground in styles.xml).
const RES = 'apps/android/android/app/src/main/res';
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const pageOnly = inner(mark)
  .replace(/<rect width="128"[^>]*\/>/, '') // tile
  .replace(/<rect x="0.75"[^>]*\/>/, ''); // tile edge
const centred = (scale, cx = 54, cy = 54) => `<g transform="translate(${cx} ${cy}) scale(${scale}) translate(-65 -64)">${pageOnly}</g>`;
const tileBg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2d35"/><stop offset="1" stop-color="#121419"/></linearGradient></defs><rect width="108" height="108" fill="url(#t)"/></svg>`;
const fg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108">${centred(0.62)}</svg>`;
const mono = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><defs><mask id="cut"><rect width="108" height="108" fill="#fff"/><g transform="translate(54 54) scale(0.62) translate(-65 -64)"><path d="M79 46H55a9 9 0 0 0 0 18H73a9 9 0 0 1 0 18H49" fill="none" stroke="#000" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></g></mask></defs><g mask="url(#cut)" transform="translate(54 54) scale(0.62) translate(-65 -64)"><path d="M40 18H80L98 36V102a8 8 0 0 1-8 8H40a8 8 0 0 1-8-8V26a8 8 0 0 1 8-8Z" fill="#fff"/></g></svg>`;
const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2d35"/><stop offset="1" stop-color="#121419"/></linearGradient></defs><circle cx="54" cy="54" r="54" fill="url(#t)"/>${centred(0.72)}</svg>`;
for (const [d, k] of Object.entries(DENSITIES)) {
  await png(fg, 108 * k, 108 * k, `${RES}/mipmap-${d}/ic_launcher_foreground.png`);
  await png(tileBg, 108 * k, 108 * k, `${RES}/mipmap-${d}/ic_launcher_background.png`);
  await png(mono, 108 * k, 108 * k, `${RES}/mipmap-${d}/ic_launcher_monochrome.png`);
  await png(mark, 48 * k, 48 * k, `${RES}/mipmap-${d}/ic_launcher.png`);
  await png(round, 48 * k, 48 * k, `${RES}/mipmap-${d}/ic_launcher_round.png`);
}
const splash = (w, h) => {
  const m = Math.round(Math.min(w, h) * 0.28);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#1a1c22"/>${placed((w - m) / 2, (h - m) / 2, m, 's')}</svg>`;
};
const SPLASH = { drawable: [480, 320], 'drawable-land-mdpi': [480, 320], 'drawable-land-hdpi': [800, 480], 'drawable-land-xhdpi': [1280, 720], 'drawable-land-xxhdpi': [1600, 960], 'drawable-land-xxxhdpi': [1920, 1280], 'drawable-port-mdpi': [320, 480], 'drawable-port-hdpi': [480, 800], 'drawable-port-xhdpi': [720, 1280], 'drawable-port-xxhdpi': [960, 1600], 'drawable-port-xxxhdpi': [1280, 1920] };
for (const [dir, [w, h]] of Object.entries(SPLASH)) await png(splash(w, h), w, h, `${RES}/${dir}/splash.png`);
// Play Store listing: 512×512 icon (full square; Play applies its own mask).
await png(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108">${tileBg.replace(/^<svg[^>]*>|<\/svg>$/g, '')}${centred(0.78)}</svg>`, 512, 512, 'apps/android/store/icon-512.png');
// Play feature graphic 1024×500.
await png(promo(1024, 500), 1024, 500, 'apps/android/store/feature-1024x500.png');

// Desktop app (apps/desktop, electron-builder): one 1024 px icon (Windows .ico
// and macOS .icns are made from it) plus the Linux icon set.
await png(mark, 1024, 1024, 'apps/desktop/build/icon.png');
for (const s of [16, 32, 48, 64, 128, 256, 512]) await png(s <= 32 ? small : mark, s, s, `apps/desktop/build/icons/${s}x${s}.png`);
