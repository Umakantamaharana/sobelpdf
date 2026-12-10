# CLAUDE.md

Engineering guide for anyone (humans or AI coding assistants) changing this repo. Read
it before making changes. For status and the release checklist see
[HANDOFF.md](./HANDOFF.md); for features see [README.md](./README.md).

## What this is

**sobelpdf** is a keyboard-first PDF reader and annotator, shipped as a Manifest V3
Chrome extension, a web app / PWA (`sobelpdf.stirixo.com/app/`) and an Android app
(Capacitor), all built from the same code.

- **Stack:** TypeScript + Vite 8 (Rolldown; + `@crxjs/vite-plugin` 3 for the extension),
  npm workspaces. Node >= 20.19. No framework; plain DOM and classes.

## Repository layout

```
packages/reader/   the product, shared by every shell
  src/core|ui|viewer|platform|shim   (imported as @sobelpdf/reader/<path>)
  public/pdfjs/    pdf.js cmaps, standard fonts, WASM image decoders, ICC profiles
                   (synced from pdfjs-dist by scripts/sync-pdfjs-assets.mjs)
  vite.shared.ts   aliases / worker settings every app's vite config merges
apps/extension/    MV3 extension: manifest.json, service worker, popup, viewer.html, icons, store tiles
apps/web/          web app / PWA: index.html, pwa.ts, native.ts (Android glue), sw.template.js, manifest
apps/android/      Capacitor project (android/ Gradle project) wrapping apps/web/dist
apps/desktop/      Electron app (Windows/macOS/Linux) wrapping apps/web/dist; electron-builder.yml
brand/             logo sources + build.mjs (generates every icon)
sobelpdf-chrome-extension/   the website (separate git repo, ignored here)
```
Build output goes to `apps/*/dist`. Reader code never imports from `apps/`; an app
imports the reader through `@sobelpdf/reader/...`. Paths like `core/schema.ts` or
`viewer/pdfViewer.ts` below are under `packages/reader/src/`.
- **Runtime libraries:** `pdfjs-dist` 6 (rendering; import the **legacy** build,
  `pdfjs-dist/legacy/build/pdf.mjs`: the modern one calls `URL.parse`, `Map.getOrInsert`…
  unguarded and fails on older Android WebViews and Safari), `pdf-lib` (annotated export),
  `kokoro-js` + `@huggingface/transformers` / `onnxruntime-web` (neural TTS).

## Commands

```bash
npm install --onnxruntime-node-install-cuda=skip   # skip the optional CUDA download
npm run build       # pdf.js asset sync, license notices, tsc --noEmit, THEN the extension → apps/extension/dist
                    # (run this to verify a change)
npm run build:web   # same, THEN the web app → apps/web/dist
npm run build:all   # both
npm run site:app    # build:web, then copy apps/web/dist into the website repo's app/
npm run android:apk # build:web, cap sync, Gradle debug APK (needs `source ~/Android/env.sh`
                    # and Node >= 24 for the Capacitor CLI)
npm run desktop:start # build:web, then run the desktop app from source
npm run desktop:dist  # build:web, then Linux AppImage/deb/rpm/tar.gz → apps/desktop/release
                    # (rpm needs `source ~/.local/opt/rpm/env.sh`; Windows/macOS: the
                    # Release workflow below)
git tag v1.2.3 && git push origin v1.2.3   # Release workflow: every package → GitHub
                    # Release (version-free asset names; see "Making a release" in HANDOFF.md)
VITE_GOOGLE_WEB_CLIENT_ID=<id> npm run build:web   # web build with Drive sync turned on
npm run typecheck   # tsc --noEmit only (one tsconfig at the root covers every package)
npm run dev         # extension, vite build --watch
```

Shared code must build for both targets: run `npm run build` **and**
`npm run build:web` after a change.

There is **no test suite** and **no browser/E2E harness**. Correctness is verified by
`tsc`, a clean `vite build`, small `tsx` scripts for pure logic (e.g. `readingText.ts`),
and the manual smoke test in HANDOFF.md. Run `npm run build` after every change. To
check behaviour, load `apps/extension/dist/` unpacked in `chrome://extensions`.

## Hard constraints (MV3 — do not violate)

- **No remote code.** The CSP is `script-src 'self' 'wasm-unsafe-eval'; worker-src
  'self'`, so everything must be bundled. The pdf.js worker, the ONNX Runtime WASM and
  the voice worker are emitted locally by Vite; pdf.js cmaps, standard fonts, WASM
  decoders (`wasmUrl`) and ICC profiles (`iccUrl`) ship in `packages/reader/public/pdfjs/`. Never add CDN scripts, fonts or icons. Icons are inline SVG
  (`ui/icons.ts`) and fonts are local system stacks.
- **ONNX WASM path:** transformers.js sets `env.backends.onnx.wasm.wasmPaths` to a
  jsDelivr URL on import, and ORT would `import()` its `.mjs` glue from there, which the
  CSP blocks. `kokoroWorker.ts` overrides it with `{ wasm: <local ?url> }`. Keep that
  override. The `onnxruntime-web/dist/…?url` import is resolved by an alias in
  `packages/reader/vite.shared.ts` (the package's `exports` hide `dist/`).
- **Reference bundled pdf.js assets by absolute URL** via
  `chrome.runtime.getURL('pdfjs/…')`, never a relative path. The viewer lives under
  `/src/viewer/`, so relative paths 404.
- **No blob: workers.** Workers must be bundled files
  (`new Worker(new URL('./x.ts', import.meta.url), { type: 'module' })`). ORT runs
  single-threaded in the extension (its pages are not cross-origin isolated) and with
  up to 8 threads in the web app, which is (COOP/COEP headers in the site's
  `vercel.json`).
- Anything in `packages/reader/public/` is copied to the extension root. If a page fetches it, it must
  also be listed under `web_accessible_resources`.
- **Permissions are minimal on purpose** (the store rejects unused ones). Don't add a
  permission without code that uses it, and add its justification to HANDOFF.md.
- **License: AGPL-3.0.** Add only dependencies with AGPL-compatible licenses (MIT, BSD,
  Apache-2.0, ISC, GPL-3.0); never one that forbids redistribution. Their license texts
  ship in `THIRD_PARTY_NOTICES.txt` (`scripts/third-party-notices.mjs`, run by every
  build). Keep the source link in Settings → About.
- **Persisted formats are frozen** (published extension). Storage keys
  (`sobelpdf.settings`, `sobelpdf.annotations.<fp>`, `sobelpdf.view.<fp>`), the settings
  shape, the annotation format and command ids live on users' machines. Change them only
  through a migration. See "Stable after publishing" in HANDOFF.md.

## Core architecture & data flow

- **Platform adapter (`platform/index.ts`).** The only place that knows whether
  it runs as the extension or the web app. Shared code uses `platform.local` /
  `platform.sync` (key-value storage: `chrome.storage` in the extension, IndexedDB +
  `BroadcastChannel` on the web), `platform.assetUrl()` and `platform.message()`.
  **Never call `chrome.*` from shared code**; put extension-only behaviour behind
  `platform.kind === 'extension'`.
  - IndexedDB writes call `transaction.commit()`: writes made from `pagehide` are
    otherwise dropped when the tab closes or reloads.
- **Home screen & recents** (`ui/home.ts`, `core/recents.ts`). With no document the
  reader shows the home screen (Continue reading, recent files, open file / link).
  Recents live in IndexedDB `sobelpdf-recents`, with a file handle or a copy (≤60 MB)
  for local files. Every document opens as its own page load (`?file=`, `?local=<id>`
  for a just-picked file handed over through IndexedDB, `?recent=<fp>`), so Back
  returns to the home screen.
- **Web app shell** (`apps/web/`): `index.html` (same markup as the extension's
  `viewer.html`), `main.ts` (imports the reader), `pwa.ts` (service worker
  registration), `sw.template.js` (filled in at build time with the precache list),
  `public/manifest.webmanifest` (with `file_handlers`) and icons made by
  `brand/build.mjs`.
- **Android app** (`apps/android/`): Capacitor around `apps/web/dist`. `apps/web/native.ts`
  (no-op in browsers) opens PDFs handed over by Android (Open with / Share) through
  Capacitor's `/_capacitor_content_/` route, maps the Back button, and handles the launch
  intent once per process. `MainActivity.java` turns Share into a view intent and exposes
  `window.SobelNative`: `displayName()` / `canRead()`, plus file save / print (the
  WebView ignores `<a download>` blobs and `window.print()`). Shared code reaches those
  only through `platform.files` (null in browsers): Download saves to Downloads, Print
  sends the PDF itself (annotations drawn in, `annot.pdfBytes()`) to the system print
  dialog. Handed-over PDFs are copied into recents (the content grant expires when the
  app closes). The Android WebView has no Web Speech API: `tts.ts` installs an inert
  stand-in. Launcher icons, splash and Play artwork come from `brand/build.mjs`.
  - **System bars:** Android 15+ forces edge to edge. `MainActivity` pads the window by
    the bar/keyboard insets (Capacitor's SystemBars handling is off in
    `capacitor.config.json`), and `native.ts` reports the page colour
    (`SobelNative.setBarColor`) so the bars match the theme. Full screen hides the bars
    natively (`setImmersive`, via `setFullscreen()` in `platform/index.ts`): Capacitor
    closes HTML full screen at once. Back fires a cancelable `sobelpdf:back` event first;
    `viewer.ts` closes the top layer (quick menu, full screen, settings, sub-toolbar).

- **Desktop app** (`apps/desktop/`): Electron. `src/main.ts` serves the web build through
  a private `app://sobelpdf/` scheme (a real origin, COOP/COEP headers so the AI voice
  gets threads, the same CSP as the site) and opens PDFs from the OS (command line,
  `file://` args, macOS `open-file`, second instance) as
  `?file=app://sobelpdf/__file/<path>`, which serves only existing `*.pdf` files. One
  instance; web links open in the system browser. Window content is unchanged web code
  (`platform.kind` is `web`); `src/preload.ts` only exposes `window.sobelDesktop`.

- **Google Drive sync** (`sync/`, opt-in, every shell). `platform.auth` (`CloudAuth`)
  is the shell's Google sign-in; null when that shell has no client configured, and then
  no sync UI shows. If `SYNC_PUBLIC` (`sync/config.ts`) is false the web app shows it
  only after `?sync-preview=1`. `platform/index.ts` picks the implementation:
  - extension → `extensionAuth()` (`sync/authNative.ts`): `chrome.identity.launchWebAuthFlow`,
    implicit token with the Web client, redirect `https://<id>.chromiumapp.org/`, silent
    renewal with `prompt=none`. Needs the `identity` permission and a fixed ID (`key` in
    the manifest).
  - Android (`SobelNative.authorize` exists) → `androidAuth()`: `MainActivity.java` asks
    Play services `AuthorizationClient` (play-services-auth) and answers through
    `window.__sobelAuth`. Google matches the Android OAuth client by package + SHA-1.
  - desktop (`sobelDesktop.auth.configured`) → `desktopAuth()`: `apps/desktop/src/auth.ts`
    runs loopback + PKCE with a "Desktop app" client in the main process and keeps the
    refresh token encrypted with `safeStorage`. Client ID/secret are baked in at build time
    from `GOOGLE_DESKTOP_CLIENT_ID/SECRET` (env or `~/.config/sobelpdf/google-oauth.env`).
  - otherwise → `webAuth()`:
    `sync/authWeb.ts`, code flow + PKCE by full-page redirect (popups break under
    COOP), finished by `completeSignIn()` at the top of `viewer.ts main()`. The website's
    `api/auth/{token,refresh,logout}.mjs` (Vercel functions, website repo) hold the client
    secret; the refresh token lives in an HttpOnly cookie, never in page storage.
  - Never commit a client secret. The web secret lives only in Vercel env.
  - `sync/drive.ts`: Drive v3 over fetch. appDataFolder `settings.json` +
    `doc-<fp>.json`; PDFs in a visible `sobelpdf` folder tagged `appProperties.fp`.
  - `sync/merge.ts`: pure three-way merges (annotations by id with tombstones,
    settings per dot-path). Test with tsx before changing it.
  - `sync/engine.ts` (`syncEngine`): bookkeeping in IndexedDB `sobelpdf-sync`, one Drive
    job at a time. Hooks: `annot.onSaved` → `noteAnnots`, view saver → `noteView`,
    `recordRecent` → `noteInfo`, `beforeOpen(fp)` inside `pdf.load`, `attach()` +
    `annot.applyRemote()` for live merges, `ensurePdf` uploads local PDFs. Device-only
    settings (`DEVICE_ONLY`) never sync. Stored annotation/view/settings formats are
    untouched; new annotation ids are `a-<n>-<tag>` so two devices don't collide.
  - UI: `ui/syncPanel.ts` (Settings → Sync & account), home cloud button and badges.

- **`core/schema.ts` is the single source of truth.** It defines `AppSettings`,
  `DEFAULT_SETTINGS` and `COMMANDS` (the command catalogue with default keys).
  - Command **ids are persisted** in keymaps, so keep them stable and add new ones by
    appending.
  - `defaultKeys` may list alternatives separated by `|`.
- **Settings** (`core/settings.ts`) is a reactive singleton.
  - `get(path)` / `set(path, v)` / `patch({...})` use dot-paths.
  - `subscribe(path, fn)` fires for that path, its ancestors and its descendants.
    Changes in other contexts sync via `chrome.storage.onChanged`.
  - Stored data is deep-merged over defaults, so **adding a field auto-back-fills**.
    Arrays are replaced, not merged. Use `migrations[version]` and bump `SCHEMA_VERSION`
    only for shape changes (v1→v2 replaced the colour presets).
- **Commands** (`core/commands.ts`): `commands.dispatch(id)` runs a handler. Handlers
  are registered in **`viewer/viewer.ts` → `registerCommands()`**. The toolbar, bars,
  palette and keyboard all dispatch, so they stay in sync.
- **Shortcuts** (`core/shortcuts.ts`) map canonical chords and sequences to command ids.
  - Every ctrl chord gets a ⌘ twin on macOS.
  - Shifted symbols are matched by their character (`?`, and `plus` for `+`).
  - The Settings keymap capture uses the same `eventToChord`.
- **`viewer/pdfViewer.ts`** owns rendering state (`ViewerState`) and emits `onChange`.
  - Other engines react to `onPageRendered(pageNum)`, which fires when a page's canvas
    and text layer finish. Search re-paints, dark mode re-protects images, annotations
    re-draw.
  - **A per-page overlay must hook `onPageRendered`** to survive zoom, layout changes
    and eviction.
- **The dock** (`ui/dock.ts`) is the single toolbar slot. The main toolbar and every
  sub-toolbar (annotation, read-aloud, night mode, find) are faces of one drum:
  `dock().open(name)` rolls forward, `close(name)` rolls back, and faces stack. Don't
  position a bar yourself; register a face.
- **Dock 3D only while rolling:** `dock().pulse()` adds `.is-rolling`, the only time faces
  have a 3D transform and the dock has perspective. backdrop-filter inside a 3D context
  flickers in Chrome (the old hover glitch), so never leave a resting face transformed.
- **Toolbar** (`ui/toolbar.ts`) is built from `GROUPS`; optional groups map to
  `ui.toolbarItems.<key>`. Position comes from `ui.toolbarPosition` (`bottom` | `left`),
  mirrored on `body[data-toolbar]` for popovers and tooltips (they open beside a left
  bar).
- **Phones** (`ui/quickMenu.ts`, `COMPACT_QUERY`): `body.compact-ui` hides the main face;
  a page pill and a round + button stand in, + opens a grid of labelled actions (add a
  tile to `TILES` when a command matters on a phone). Sub-toolbars still use the dock,
  always at the bottom. Use `isFullscreen()` / `setFullscreen()` from the platform
  module, never `document.fullscreenElement` directly.
  - Page spacing comes from `--page-gap` / `--page-gutter` on `.pdf-scroll` (tight on
    phones); `fitFor` reads the gutter, so change it in CSS only.
  - Panels close with a swipe (`swipeToDismiss` in `ui/gestures.ts`): the sidebar and
    settings to the left, the action grid down. Use it for any new slide-in panel.
- **Settings UI** lives in `ui/settingsView.ts` (`mountSettings(root)`, scoped to its
  root). It is shown in the reader by `ui/settingsDrawer.ts` (there is no Options page;
  the popup is only the on/off switch, `general.enabled`). Add controls to `SECTIONS`.
- **Theme:** `darkmode.ts` toggles `body.lumen-dark`, and every UI colour is a CSS token
  that switches with it (`viewer.css` / `settings.css` / popup).

## Rendering, zoom & layout

- **Pages live in `.pdf-content` inside the scroller.** Append pages to `content`, not
  to the scroller.
- **Double-buffered canvases:** `doRenderPage` draws into a detached canvas and swaps it
  in. Canvases are sized to integer device pixels (`pixelBox`). Don't cache a page's
  `<canvas>`; it's replaced on every render.
- **Render guard:** each entry has `pending` (shared in-flight render) and `gen`
  (invalidation counter). Stale renders discard their result. Keep both when touching
  `renderPage`.
- **Zoom = GPU preview, then commit** (`zoomTo` / `commitZoom`): a `transform: scale()`
  on `.pdf-content`, then the real boxes resize around the same anchor in one frame and
  re-render. `renderPage` does nothing while `animating`.
- **Sidebar resize = FLIP** (`flipResize`): the margin changes instantly, the layout is
  applied once, then the difference plays back as a transform.
- **Centring:** block layout + `margin-left: round(…)` snapped to `--dpx`, not flexbox.
  Flex centring clips the left side of a zoomed page.
- **Smooth scroll** is a rAF tween in `scrollBy` (keys) and `glideTo` (page jumps,
  outline, Back/Forward), gated on the scroller's `.smooth` class. Never use native
  `scrollIntoView({behavior:'smooth'})` for the page: it is re-targeted by layout
  changes while pages render (the old back-and-forth). The tween's clock starts at its
  first frame and progress is clamped to 0..1 (a negative value made easeOutCubic jerk
  backwards). During a `glideTo`, rendering waits until it lands (`gliding` in `pump`)
  and the visibility observer leaves `state.page` alone (`holdPage`).
- **Canvas eviction:** pages more than `KEEP_MARGIN` away are freed and re-render
  (re-firing `onPageRendered`) when they come back.
- **Links:** `renderLinks` places hit boxes in percent of the page. Internal jumps go
  through `followLink` (Back/Forward history); the outline uses it too.
- **Text selection:** `selectionGuard.ts` (ported from pdf.js) must be re-attached
  whenever a text layer re-renders. `::selection` keeps `color: transparent` so the
  fallback font never shows.

## Coordinate model (annotations)

Annotations are stored **independently of scale**:

- Text marks store **page fractions `[0..1]`**. Strokes and shapes store **PDF points**
  against an SVG `viewBox="0 0 W H"`.
- Overlays sit in `.annot-rot`, sized to the **unrotated** page and rotated by CSS.
  Pointer input is inverse-mapped (`clientToFrac`). `getPageSize()` is the unrotated,
  scale-1 size.
- **Colours are stored in "paper" (light-theme) form.** `stored()` and `shown()` swap
  pure black and white in dark mode (`swapBW`). Tool colours in settings are *screen*
  colours, per theme (`annotation.colors.light|dark`).
- **Text marks** take their boxes from text-node ranges only (`textRects`), merged per
  line. Don't use `range.getClientRects()` directly; it doubles the boxes.
- **Images (stamps)** are a `.annot-stamp` frame (img + resize handle + Crop/Delete bar).
  Crop rewrites `dataUrl` and `box`, so the stored shape never changes. In-place edits
  are `UndoOp` kind `edit` (before/after snapshots).
- **Export** (`exportPdf`) uses pdf-lib and flips Y (pdf.js is top-left origin, pdf-lib
  bottom-left). Text boxes and notes use the closest standard font.

## Read aloud

- **`tts.ts` reads `readingText.ts` output, not raw page text.**
  - `buildReadingText` filters non-prose lines.
  - `cleanForSpeech` applies the Clean rules (`tts.readingMode`) on `(text, map)`
    *before* sentence splitting.
  - `map` converts spoken offsets back to page offsets for highlighting. Never index
    page text with spoken offsets.
- **Neural voice:** `KokoroClient` is a handle to `kokoroWorker.ts`; one client is one
  model on one device. `dispose()` frees its memory, including GPU memory.
  - Device order comes from `tts.device` (auto / gpu / cpu).
  - A GPU error or NaN/silent output triggers `fallBackToCpu`.
  - The browser voice is used while loading or if the neural voice fails.
- **Look-ahead buffer** (`fillBuffer`, `tts.lookahead`): one clip at a time, keyed by
  voice|speed|text, cleared on stop and on speed changes.
- **CPU speed check** (`noteCpuSpeed`): non-overlapping `wasm` clips are timed. If it is
  slower than real time, the AI voice is turned off once (`tts.cpuCheck` =
  `pending` → `slow`; the user re-enabling it → `keep`).
- **`shim/node-empty.ts`** stubs `fs/promises` and `path` (aliased in
  `packages/reader/vite.shared.ts`) because kokoro-js imports them on an unused server code path.

## UI conventions

- **Glassmorphism** for every bar, panel and popover: the `--glass-*` tokens.
- **Shared shape and motion tokens:** `--bar-radius`, `--panel-radius`, `--bar-height`,
  `--btn-size`, `--motion-in/out/ease`, `--theme-fade`. Keep bars visually identical.
- **Animate, don't pop:**
  - Popovers leave via `dismiss(el)` and toggle via `setOpen(el, bool)` (`ui/motion.ts`).
  - Bars use the dock.
  - Don't toggle `hidden` or call `.remove()` directly on visible UI.
- **No brand blue:** the accent is a neutral ink (`--accent` / `--accent-ink`). Content
  colours (palettes, search and TTS highlights) are the exception.
- **Tooltips:** set `title`; `ui/tooltip.ts` turns it into the styled tooltip.
- Every file starts with a header comment explaining its role. Keep it current.
- Prefer the existing settings, command and subscribe plumbing over ad-hoc state.

## How to…

- **Add a command:**
  1. Append it to `COMMANDS` in `schema.ts`.
  2. Register its handler in `viewer.ts` → `registerCommands`.
  3. Optionally add a button with `icon(...)`.
- **Add a setting:**
  1. Add the field to `AppSettings` + `DEFAULT_SETTINGS` (it back-fills).
  2. Add a control to `SECTIONS` in `ui/settingsView.ts` if users should edit it.
  3. Read it with `settings.get()` and react with `settings.subscribe()`.
- **Add a sub-toolbar:** build the bar element, then `dock().register('name', el)`. Open
  and close it with `dock().open/close`, and handle Esc in the `app.escape` command.
- **Change the logo:** edit `brand/logo.svg` (48/128 px) or `brand/logo-small.svg`
  (16/32 px), then run `node brand/build.mjs`. It regenerates the extension icons, the web app icons, the
  wordmarks and the store tiles. Don't hand-edit the PNGs.
- **Add an icon:** add the inner SVG paths to `PATHS` in `ui/icons.ts` (24×24,
  stroke-based, `currentColor`).

## Commits

- Author: **Umakanta Maharana** `<umakantamaharana70@gmail.com>` (the repo's git
  config).
- Do **not** add AI attribution trailers (no `Co-Authored-By` lines for assistants).
- Use a short imperative subject line; the body groups changes by area.
- Bump `version` in `apps/extension/manifest.json` + the package.json files for every
  store upload.
