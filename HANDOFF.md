# HANDOFF.md

Current status, recent work, open issues and release steps for **sobelpdf**.
Last updated **8 December 2026** · version **1.0.2**.

---

## Status at a glance

- `npm run build` is green (`tsc --noEmit` + `vite build`). There is no automated test
  suite or browser harness, so behaviour is verified manually in Chrome (see the smoke
  test below).
- All major features are implemented (see README → Features).
- Prepared for its first Chrome Web Store submission: unused permissions removed,
  version 1.0.0, privacy policy in `PRIVACY.md`.
- **Web app / PWA** (`npm run build:web` → `apps/web/dist/`, deployed to
  `sobelpdf.stirixo.com/app/`) built from the same code through the platform adapter.
  Built and tested locally; **not deployed yet**.

## What was done in the 1.0 cycle

**Rendering and navigation**

- Fixed concurrent renders onto one canvas. Canvases are double-buffered, so zooming no
  longer flickers.
- Canvases and page offsets are snapped to device pixels, so small text stays crisp at
  125% / 150% display scaling. Pages re-render when the device pixel ratio changes.
- Zoom is a GPU `transform` preview on `.pdf-content`, committed once at the end. Sidebar
  open/close uses the same idea (FLIP).
- Fit width / height / page and 100%. Zoom anchors on the viewport centre, or on the
  cursor for Ctrl+wheel.
- PDF links work (internal destinations, named actions, http/mailto), with Back/Forward
  history.
- The text layer rotates with the page. A pdf.js-style selection guard stops selections
  jumping; selected text keeps the PDF lettering.
- Dark page placeholder, so cycling layouts doesn't flash white.

**Dark mode and theme**

- Single "Soft Night" theme (brightness 1, contrast 0.6); schema v2 migration replaced
  the old presets.
- The UI follows dark mode via `body.lumen-dark` tokens. Neutral accent, cross-fades,
  dark dropdowns.
- Black/white annotation colours swap with the theme (stored in "paper" colours).

**Read aloud**

- ONNX Runtime WASM is served locally. transformers.js pointed it at a CDN, which the
  MV3 CSP blocked, so the neural voice never ran before.
- The voice runs in a worker on GPU or CPU (`tts.device`). WebGPU out-of-memory is
  detected and the voice falls back to the CPU.
- "Read like a person" line filter plus Clean reading rules (`readingText.ts`).
- Look-ahead buffer (`tts.lookahead`); long sentences are synthesised in chunks.

**Annotations**

- Fixed doubled multi-line marks. Text box focus, editing and placement fixed.
- Colour palette popover with per-theme presets. Tool colours are stored per theme.
- Font family and size for text boxes and notes, also used in the exported PDF.
- Erase in view / this page / everything (one undo step each).

**Interface**

- Dock: annotation, read-aloud, night-mode and find bars roll in over the main toolbar.
- Sidebar Contents tab (outline tree) with a slide animation.
- Animated panels (`ui/motion.ts`), custom tooltips, toolbar toggle states.
- Shortcuts remapped to common conventions, with alternatives and ⌘ on macOS. Fixed:
  shifted symbols (`?`, `+`) never matched before.

**Release prep**

- Removed the unused `offscreen` and `downloads` permissions, the never-requested
  optional `tabs` permission, the dead `models/*` and `wasm/*` web-accessible entries,
  and the offscreen-document stub. Dropped the broken `lint` script.
- **Persistent formats frozen for launch** (see "Stable after publishing" below): final
  storage keys, settings schema reset to v1 with unused fields removed, versioned
  annotation format, and dead commands removed (`app.bookmark`, `dark.cyclePreset`).
- Settings toggles that did nothing now work: *Remember last page*, *Restore zoom*
  (per-document view state) and *Use browser voice while model loads*. The *Enable
  annotations / Enable TTS* toggles, which did nothing, were removed.
- Logo: an "s" made of one reading path through the page lines, with the middle line
  highlighted. Sources in `brand/`; `node brand/build.mjs` renders `apps/extension/icons/` (16/32/48/128),
  wordmarks, `apps/extension/store/promo-440x280.png` and `…/marquee-1400x560.png`, and the web app icons.

**Toolbar & settings (latest)**

- Customisable main toolbar (`ui.toolbarItems`, ⋯ menu); position bottom or left
  (`ui.toolbarPosition`). On the left the dock is vertical and rolls on the Y axis.
- Save button on the main toolbar (removed from the annotation bar); Full screen button;
  Edge-style fit toggle (`view.toggleFit`: width ⇄ page); night-mode on/off + settings
  joined in one pill.
- Settings open as a left slide-in panel in the reader (`ui/settingsDrawer.ts`), sharing
  `ui/settingsView.ts` (the Options page was removed in 1.0.2). The keymap editor pauses the reader's
  shortcuts while recording (`body.capturing-keys`).
- Hover glitch: at rest the dock now has no 3D transform or perspective. They exist only
  while a face rolls (`dock.pulse()`), because backdrop-filter in a 3D context flickers in
  Chrome.

**1.0.2: loading, large documents, print**

- Pages honour their own `/Rotate`. pdf.js's `rotation` option *replaces* it, so scanned
  pages stored rotated used to show sideways and short. Annotation overlays and region
  maths use `pdf.pageRotation(n)`; stored annotation coordinates are unchanged.
- Large PDFs: page boxes come from page 1's size, and real sizes stream in during idle
  time (`scanPageSizes`). Renders go through a priority queue (2 in flight, nearest
  first, pages scrolled past are dropped). Text layers are re-fitted with
  `TextLayer.update()` on zoom instead of being rebuilt. Thumbnails reuse page canvases
  and wait for the view to go idle. Fit uses the widest/tallest page, as Chrome does.
- Dark-mode image protection copies image regions from the unfiltered page canvas into
  small unfiltered canvases. Images are always the original pixels and switch instantly
  (no backdrop-filter, no fade). Dark pages have a hairline edge.
- Print renders page by page into one scratch canvas → PNG blob → `<img>` (bounded
  memory), with a progress panel (i / n, Cancel, Esc). Screen rendering pauses meanwhile.
- Challenge sites (ResearchGate, ScienceDirect): if the reader gets HTML or a 403, it
  opens the original URL once. A per-tab DNR session ALLOW rule lets the site's check
  run, and the first real PDF response comes back to the reader. Hosts that needed this
  load natively first for the rest of the session. There is a loop guard (one hand-back
  per tab), after which the PDF stays in Chrome's viewer.
- The reader's own PDF fetch now carries the Referer a browser navigation would send
  (`prepare-fetch`, a per-tab DNR modifyHeaders session rule; it also drops the
  `chrome-extension://` Origin). The Referer is the viewer's `document.referrer`, else
  ScienceDirect's base64 `rh`/`tsoh` host, else the file's origin. Without it,
  `pdf.sciencedirectassets.com` returns an HTML error page, which shows as "Invalid PDF
  structure". If the fetch still fails after the site check, the PDF opens in Chrome's
  viewer instead of an error banner.
- `file://` (OneDrive on Windows): one retry after 1.5 s, then a specific message: no
  file access (button to the extension page), or file unreadable (Retry / Choose file…).

**1.0.2, second pass (user feedback)**

- **Popup is just an on/off switch** (`general.enabled`, back-fills to on). Off: the
  service worker removes its DNR redirects and ignores PDF responses, so Chrome's viewer
  opens PDFs. The context menu and Alt+Shift+P still open the reader on request.
- **Options page removed** (`options_ui`, `ui/settings.html/.ts/.css`); settings live only
  in the in-reader panel.
- **Read aloud defaults to the browser voice.** The model downloads only after the user
  presses **Use Free TTS AI** on the bar (`tts.neuralEnabled`, default false); pressing it
  again switches back and frees the model. This replaces the engine dropdown.
- **"Custom colors" dark mode removed.** Settings schema v2; migration `1 → 2` maps
  `custom-colors` to `smart-invert`.
- **Print:** Chrome's own Print (⋮ menu) used to print the live screen, where off-screen
  pages are blank. That was the "content missing" bug. `installPrintGuard` now shows a
  notice in that preview, then runs the full pipeline and reopens the dialog. Page images
  are JPEG (q 0.92) instead of PNG, because Chrome embeds JPEG as-is: print layout took
  4.3 s instead of 21.8 s for 546 pages.
- **Speed:** annotation overlays are created only for annotated or rendered pages (not
  all N at load); `getPageSize` reads the size table; the image-protection copies use
  `createImageBitmap` (no synchronous GPU read-back).
- Measured with a Playwright harness (headless Chromium, the unpacked extension) against
  v1.0.1. Fling through 300 pages: 304 frames vs 67, and 58 ms of long tasks vs 4.6 s.
  First paint is unchanged (~300 ms for 546 pages).

**1.0.2, third pass (user feedback)**

- **The switch acts on open tabs.** Off: each reader tab subscribes to
  `general.enabled` and sends `switch-to-native` with `url#page=N`. The service worker
  removes its redirect rules first, then loads the URL in that tab. A short
  `switchedOffAt` window makes `readerEnabled()` say "off" before the worker's own
  settings copy catches up, so the content-type listener can't bounce the tab back.
  Blob / dropped files can't be reopened natively and just show a toast. On:
  `reopenNativePdfTabs()` moves tabs whose URL path ends in `.pdf` back to the reader.
- **CPU speed check for the AI voice.** `generateAudio` times each clip made on
  `wasm` that didn't overlap another synthesis. Skip the first clip (warm-up), then judge
  on 6 s or more of audio. If synthesis time ÷ audio time is above 1.15 and
  `tts.cpuCheck` is `pending`, it sets `cpuCheck: 'slow'`, turns `tts.neuralEnabled`
  off, frees the model and reads on with the browser voice (the current sentence falls
  back too). Pressing **Use Free TTS AI** after that sets `cpuCheck: 'keep'` and the
  check stops. A factor above 0.6 raises the look-ahead to 5 sentences. New field
  `tts.cpuCheck` back-fills, so no migration.
- **Images can be resized and cropped.** A stamp is now a frame (`.annot-stamp`) holding
  the image, a corner handle (aspect locked, Shift frees it) and a Crop / Delete bar.
  These show while it's selected in annotation mode, and Delete / Backspace also
  removes it. Crop is a dialog; applying it re-encodes the kept region (PNG, or JPEG
  0.92 for JPEG sources) and shrinks the box to match, so the stored format, export and
  print are unchanged. Move, resize and crop are one undo step each (`UndoOp` kind
  `edit`, in memory only).
- Website (`sobelpdf-chrome-extension/`, its own repo): features, guide,
  FAQ, changelog 1.0.1 and 1.0.2, privacy (opt-in voice, Referer, `webRequest`,
  session host list), and an "Android app coming soon on Google Play" section.

**1.0.2, fourth pass (user feedback)**

- **Dark-mode flicker on fast scroll fixed.** Evicting a page zeroed its visible
  `alpha:false` canvas. Chrome paints such a canvas opaque black, and the invert filter
  turned that into a light-grey page for a frame or two. `releasePage` now swaps in a
  blank, context-less canvas (transparent, so the dark page background shows). Measured
  with CDP screencast frames while flinging through 546 pages: 63 of 301 frames had a
  light page before, none after.
- **Download button** (toolbar key stays `save`): `file.download` opens a two-item menu
  (with annotations = `annot.export` / without = `file.downloadOriginal`) when the
  document has annotations, and otherwise downloads the original directly. `annot.export`
  with no annotations also downloads the original. Files are named after the document
  (`name.pdf`, `name (annotated).pdf`). New commands are appended to `COMMANDS`.
- **Search button** on the toolbar by default (`ui.toolbarItems.find`). Settings schema
  v3; migration `2 → 3` turns it on for existing users.

**Multi-platform, phase 0 + 1: platform adapter, home screen, web app (unreleased)**

Plan: one shared reader, thin shells (extension → web/PWA → Android via Capacitor →
desktop via Electron). Decisions: web app at `/app/` on the existing site, zero
telemetry, keep TypeScript + Vite + plain DOM + pdf.js; move saving from pdf-lib to
pdf.js `saveDocument()` when real (editable) annotations are built.

- **Platform adapter** `packages/reader/src/platform/index.ts`: storage (`chrome.storage` or IndexedDB
  `sobelpdf`/`kv` + `BroadcastChannel`), asset URLs, messaging. `settings.ts`,
  `annotations.ts`, `viewer.ts`, `pdfViewer.ts` no longer call `chrome.*` directly
  (extension-only paths check `platform.kind`). Storage keys and formats unchanged.
- **Home screen** (`ui/home.ts`), shown when no document is open, in the extension too:
  Continue reading card, recent files grid with first-page thumbnails, Open file
  (`Ctrl+O`), open a link, drop anywhere, one-time quiet "Install app" button (web).
  Toolbar gets a **Home** button (`ui.toolbarItems.home`); setting
  `general.recentFiles` turns the list off. Recents: IndexedDB `sobelpdf-recents`
  (`core/recents.ts`), max 24, local files kept as a file handle where the browser
  allows, else a copy up to 60 MB.
- View state is saved 800 ms after the last change and flushed on `pagehide` /
  `visibilitychange`. IndexedDB writes call `transaction.commit()`; without it the
  flush was lost on reload (found by the web tests).
- **Web build**: `apps/web/` (vite.config.ts, index.html, pwa.ts, sw.template.js,
  manifest with `file_handlers`, icons from `brand/build.mjs`). The service worker
  precaches the shell (~2.5 MB: app, pdf.js worker, icons). The AI voice bundles and
  WASM (~25 MB) are cached on first use. Pages: network first, cached shell offline.
- **Hosting** (`sobelpdf-chrome-extension/vercel.json`): COOP/COEP (cross-origin
  isolated), a strict CSP (`script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self'
  https:`), immutable caching for `/app/assets/`, no-cache for the shell. Only `/app/`
  gets these headers; the rest of the site keeps GTM.
- **Faster AI voice on the web**: cross-origin isolation enables threads
  (`numThreads` up to 8, cores − 1). Measured on the dev box: 2.22× real time with
  one thread, 1.57× with four, 1.22× with eight.
- **Links on the web** are fetched without cookies (`withCredentials` only in the
  extension); with cookies, hosts that allow every site (`Access-Control-Allow-Origin: *`)
  refused. Hosts without CORS show a plain message with "Open original" and "Open a
  file".
- **Touch / phones** (both builds): pinch zoom on the pages only (`touch-action: pan-x
  pan-y`), double-tap zoom 2× / back to fit width, 42 px buttons on coarse pointers,
  safe-area insets, the toolbar and every dock face fit the screen width and scroll
  sideways, the sidebar overlays the pages on screens ≤ 720 px, starts closed and
  closes after a jump. Gestures are off while an annotation tool is active.
- Website: "Open the web app" in the hero, footer link on every page, FAQ entry,
  changelog "Web app" section, privacy section "The web app" plus recent-files storage,
  `/app/` in the sitemap.
- Verified (Playwright, headless Chromium): home flow 9/9 in the extension and on the
  web; PWA 7/7 (service worker, COI, manifest, installable, offline open and render);
  phone emulation 11/11; links (CORS host opens, non-CORS host shows the message);
  extension regression `feat`, `e2e`, `dl` all pass.

**Deploying the web app**

1. `npm run site:app` (builds and copies `apps/web/dist/` into `sobelpdf-chrome-extension/app/`).
2. Commit and push the website repo; Vercel deploys it. Check
   `https://sobelpdf.stirixo.com/app/`: DevTools → Application shows the manifest and
   service worker, and `crossOriginIsolated` is `true` in the console.

---

## Known issues / limitations

1. **Not verified in a real browser by automation.** Animations, the voice worker,
   WebGPU fallback and backdrop-filter effects need a manual check in Chrome.
2. **Voice worker is new.** If it fails to start, the reader falls back to the browser
   voice. Check the console for "Kokoro failed to load" and the reason.
3. **CPU voice is single-threaded in the extension.** The web app is cross-origin
   isolated and uses threads; extension pages can't be without side effects on
   loading cross-site PDFs. Slow CPUs are now detected and fall back to the browser voice (`tts.cpuCheck`). The
   check's threshold (1.15) is untested on real slow hardware; the model can't be
   downloaded in the headless test browser.
4. **Clean reading is rule-based.** Removing an equation can leave a sentence that reads
   oddly ("showed that works"). The planned fix is AI rephrasing (see the roadmap).
6. **Bookmarks** are not implemented. The placeholder command was removed; add it back
   (appended to `COMMANDS`) when the feature lands.
7. **Highlights on rotated pages** paint above the text (the rotation wrapper forms a
   stacking context). They are semi-transparent, so still readable.
8. **declarativeNetRequest redirect** substitutes the matched URL (`\0`) without encoding.
   Fine for typical URLs; unusual characters could be mangled.
9. **Printed contents pages without real links** can't be clicked; only PDFs that contain
   link annotations work.

## Roadmap

1. **AI rephrasing for read-aloud** ("Natural" mode). Pipeline: extract → clean rules →
   rewrite one paragraph → validate (numbers and names must come from the source, length
   ≤ 1.3×) → speak, with the look-ahead buffer. Model order: Chrome's built-in AI
   (Prompt / Rewriter API) when available, then Qwen2.5-0.5B-Instruct (4-bit,
   transformers.js, on the CPU in the worker), with Qwen3-0.6B / Llama-3.2-1B as options
   for stronger machines. Make the model download opt-in (400 MB+). The prompt design is
   recorded in the 1.0 development conversation and should be moved into `docs/` when
   this work starts.
2. **Bookmarks** as a third sidebar tab.
4. **Annotation list** in the sidebar (jump to any highlight or note, filter by colour).
5. **Read-aloud progress bar** with click-to-seek.
6. Multi-platform: Edge Add-ons listing (same package), Android (Capacitor; needs the
   Android SDK + JDK 21 on the dev machine), desktop (Electron, CI builds for
   Windows/macOS), then fill forms, real PDF annotations, signatures, page organising.

---

## Stable after publishing (don't break these)

Once the extension has users, these live on their machines and must stay compatible.
Change them only with a migration.

| What | Where | Rule |
|---|---|---|
| Settings storage key `sobelpdf.settings` | `core/settings.ts` | Never rename. |
| Settings shape | `core/schema.ts` (`SCHEMA_VERSION = 3`) | Additive fields back-fill automatically. Renames, removals and type changes need `migrations[n]` + a `SCHEMA_VERSION` bump. |
| Annotation key `sobelpdf.annotations.<fingerprint>` → `{ version, annots }` | `viewer/annotations.ts` (`ANNOT_FORMAT_VERSION = 1`) | Bump the version and migrate in `load()` for any shape change. |
| View-state key `sobelpdf.view.<fingerprint>` → `{ page, fit, scale }` | `viewer/viewer.ts` | Additive only. |
| Web storage: IndexedDB `sobelpdf` (store `kv`, same keys as above) | `platform/index.ts` | Don't rename the database or store. |
| Recents: IndexedDB `sobelpdf-recents` (`items` keyed by `fp`, `files`) | `core/recents.ts` | Additive fields only; schema changes need an IndexedDB version upgrade. |
| Drive sync files: appData `settings.json` `{v,values,at,updatedAt}`, `doc-<fp>.json` `{v,fp,annots,at,tombs,view,…}`; PDF `appProperties.fp` | `sync/engine.ts`, `sync/drive.ts` | Live in users' Drives: additive only, bump `v` + read old versions for changes. |
| Sync bookkeeping: IndexedDB `sobelpdf-sync` (`kv`) | `sync/engine.ts` | Can be rebuilt (a full re-sync), but keep the name. |
| Web app URL `/app/` and manifest `id` | `apps/web/public/manifest.webmanifest` | Installed apps are identified by `id`; changing it makes a new app. |
| `ui.toolbarPosition` values (`bottom`, `left`) and `ui.toolbarItems` keys | `schema.ts` | Add new items/positions; don't rename existing ones. |
| Command ids | `COMMANDS` in `schema.ts` | Persisted in custom keymaps: never rename or reuse, only append. |
| Manifest `commands` names | `apps/extension/manifest.json` | Chrome stores the user's custom shortcuts by these names. |
| Extension name / icon | `apps/extension/manifest.json`, `apps/extension/icons/` | Changing them after publishing goes through review again. |

CSS class names (`lumen-*`), file names and internal APIs are not persisted, so they can
be renamed at any time.

## Smoke test (manual, before every release)

1. Open a PDF link: it opens in sobelpdf and the toolbar is visible at the bottom.
2. Scroll with the arrows and Space (smooth); zoom with Ctrl+wheel and the buttons
   (smooth, then crisp).
3. Toggle the sidebar (`s`): it slides and the pages glide. Open the Contents tab and
   click an entry, then press Alt+← to come back.
3a. Toolbar ⋯: hide/show items, move to Left and back, hover across buttons (no flicker),
   Fit toggle, Full screen, Save. Open Settings (`Ctrl+,`): the panel slides in, changes
   apply live, Esc closes it.
4. Click a link on a contents page or a cross-reference.
5. `Shift+D` dark mode: cross-fade, photos stay positive (instantly, no fade), thumbnails
   go dark. Turn image protection off: photos invert immediately.
5a. A 300+ page PDF: fast first page, smooth scrolling (End/Home, scrollbar drag), zoom.
   Print it: the counter advances on every page, and Cancel / Esc works.
5b. A ResearchGate or ScienceDirect PDF: the site check shows, then sobelpdf opens it.
5c. Popup switch off → open reader tabs move to Chrome's viewer at the same page, and
   new .pdf links open there; on → those tabs come back to sobelpdf.
5d. Chrome menu → Print: the preview shows the notice; close it and the full print
   dialog reopens. Read aloud: browser voice; "Use Free TTS AI" starts the download.
   On a slow machine (or Settings → Voice runs on: CPU), check that a too-slow voice
   switches back with a toast and the button re-enables it.
5e. Image stamp (`Shift+M`): place it, drag the corner (aspect kept, Shift stretches),
   Crop → drag edges → Crop, Ctrl+Z / Ctrl+Y, Delete. Export and print show the result.
6. Annotate (`a`): multi-line highlight (single layer), text box (type, drag, change
   font), sticky note, palette colours, erase this page, then Ctrl+Z.
7. `Ctrl+S` export and check the annotations in the exported PDF.
8. `Ctrl+Shift+U` read aloud: neural voice loads (GPU or CPU), the page stays
   responsive, words are highlighted, no gaps between sentences.
9. Settings: switch the voice to CPU and back; change a shortcut and test it.
10. Check the console for errors.
11. Phone (390 px window or the Android app): page pill + round + button instead of the
    toolbar; + opens the grid; Night mode / Annotate / Full screen from it; Back closes
    the grid, then the sub-toolbar or full screen, then the document. Android: the page
    never runs under the status bar, and the bar colour follows the theme. The page
    fills the width (thin gutter, small gaps); swipe left closes the sidebar (or tap
    the dimmed page) and Settings; swipe down closes the grid.
12. Store install (or turn off "Allow access to file URLs"): the first-run tab and the
    popup offer "Turn on"; with it on, a PDF opened from the file manager opens in
    sobelpdf.
13. Drive sync (web app built with a client ID): Settings → Sign in with Google; open a
    local PDF and annotate; in another browser/profile sign in: the document shows in
    Recent with a cloud mark, opens from Drive with the annotations; edits on either side
    reach the other within ~10 s (or on reload). Sign out; Delete synced data.

---

## Making a release (GitHub Releases + website downloads)

Every installable package is built by `.github/workflows/release.yml` and published as a
GitHub Release of `Umakantamaharana/sobelpdf` (public). The website's
`download.html` and `releases.html` (website repo, `assets/downloads.js`,
`api/releases.mjs`) read those releases; their buttons link to
`https://github.com/Umakantamaharana/sobelpdf/releases/latest/download/<asset>`, so asset
names never contain a version: `sobelpdf-windows-x64-setup.exe`,
`sobelpdf-macos-{arm64,x64}.dmg`, `sobelpdf-linux-x86_64.AppImage`,
`sobelpdf-linux-amd64.deb`, `sobelpdf-linux-x86_64.rpm`, `sobelpdf-linux-x64.tar.gz`,
`sobelpdf-android.apk`, `sobelpdf-extension.zip`, `SHA256SUMS.txt`. Renaming one breaks the
website: change `electron-builder.yml`, `release.yml`, `download.html` and `downloads.js`
together.

1. Bump the version: `npm version <x.y.z> --no-git-tag-version --workspaces
   --include-workspace-root`, and `version` in `apps/extension/manifest.json`.
2. Write `docs/releases/v<x.y.z>.md` (GitHub markdown, shown on the release and on the
   website's Releases page) and a plain-language entry in the website's `changelog.html`.
3. Commit, push, then `git tag v<x.y.z> && git push origin v<x.y.z>`. A tag with a hyphen
   (`v1.1.0-beta.1`) becomes a pre-release and is never "latest".
4. Watch Actions → Release (about 15 minutes). Jobs: desktop (Windows, macOS, Linux),
   android (signed APK), extension (zip), publish. Rerun with "Run workflow" + the tag; an
   existing release gets its files replaced.
5. Check the release has all 10 files, then the website's Download page (its API caches for
   10 minutes).
6. Separately: upload `sobelpdf-extension.zip` to the Chrome Web Store, and the Play bundle
   (`npm run android:aab`) to Play Console.

Repo secrets (Settings → Secrets and variables → Actions): `GOOGLE_DESKTOP_CLIENT_ID`,
`GOOGLE_DESKTOP_CLIENT_SECRET` (desktop sync; optional), `ANDROID_KEYSTORE_BASE64`
(`base64 -w0 ~/Android/keys/sobelpdf-upload.jks`), `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` (`upload`), `ANDROID_KEY_PASSWORD`. The android job writes them to a
temporary properties file passed through `SOBELPDF_SIGNING` (the hook `app/build.gradle`
reads) and deletes it after the build.

Old links: the website's `/downloads/sobelpdf-android.apk` redirects to the latest
release's APK (`vercel.json`).

## Releasing to the Chrome Web Store

### 1. Prepare the package

```bash
# bump "version" in apps/extension/manifest.json and the package.json files for every new upload
npm install --onnxruntime-node-install-cuda=skip
npm run build
cd apps/extension/dist && zip -r ../../../releases/sobelpdf-v1.0.2.zip . && cd ../../..
```

Load `apps/extension/dist/` unpacked once more and run the smoke test before uploading.

### 2. Developer account

- Go to <https://chrome.google.com/webstore/devconsole>, sign in, accept the agreement,
  and pay the one-time US $5 registration fee.
- Verify the contact email. Optionally add a publisher display name ("Umakanta
  Maharana").

### 3. Create the item

**Upload**

1. Click **New item** and upload `sobelpdf-v1.0.2.zip`.

**Store listing**

1. Name and summary come from the manifest. Add a detailed description; the README
   *Features* section is a good basis.
2. Choose a category (Productivity / Tools) and a language.
3. Add at least one screenshot, 1280×800 or 640×400. Suggested set: light mode, dark
   mode, annotations, the Contents sidebar, the read-aloud bar.
4. Add the small promo tile (`apps/extension/store/promo-440x280.png`, 440×280) and the 128×128 icon
   (`apps/extension/icons/icon128.png`). Optionally add the marquee tile (`apps/extension/store/marquee-1400x560.png`).

**Privacy practices tab**

1. **Single purpose:** "View, search, annotate and read aloud PDF documents."
2. **Remote code:** "No, I am not using remote code." The voice model is a data file;
   all JavaScript and WASM are bundled.
3. **Data usage:** declare that no user data is collected. Tick the certifications that
   data is not sold or transferred.
4. **Privacy policy URL:** `https://sobelpdf.stirixo.com/privacy.html` (the website in
   `sobelpdf-chrome-extension/`, its own repo; keep it in sync with `PRIVACY.md`). Use `https://sobelpdf.stirixo.com`
   as the listing's homepage and `/support.html` as the support URL.

**Permission justifications** (paste per permission):

| Permission | Justification |
|---|---|
| `storage` | Saves the user's settings and annotations locally. |
| `unlimitedStorage` | Annotations can include images (signatures/stamps), and the optional on-device voice model (up to ~330 MB) is cached for offline use. |
| `declarativeNetRequest` | Opens links to `.pdf` files in the extension's PDF viewer instead of the default viewer. |
| `webRequest` | Inspects response `Content-Type` headers on top-level navigations so PDFs without a `.pdf` URL extension (such as arXiv or IEEE Xplore) also open in the viewer. |
| `contextMenus` | Adds "Open in sobelpdf" to the right-click menu for PDF links. |
| `identity` | Lets the user sign in with Google (optional) to sync their own settings, annotations and PDFs to their own Google Drive. Used only when the user presses "Sign in with Google". |
| Host permission `<all_urls>` | The reader must fetch and display PDF files from whichever website the user opens them on. Content is processed locally and never transmitted. |

**Distribution**

1. Choose Public or Unlisted, and the regions.

### 4. Submit and review

- Click **Submit for review**. Broad host access (`<all_urls>`) usually triggers a
  longer, in-depth review: from a few days to a few weeks.
- If rejected, the email names the policy. Usual causes are an unjustified permission, a
  missing privacy policy or a vague single purpose. Fix it, bump the version, rebuild,
  re-zip and upload.

### 5. Updates

Bump the version, rebuild and zip, then open the item → **Package** → **Upload new
package** → **Submit for review**. Users update automatically.

---

## Repo / git

- `main` is the release branch. Feature work happens on short-lived branches that are
  merged into `main`.
- Commits are authored by **Umakanta Maharana** (`umakantamaharana70@gmail.com`), with no
  AI attribution trailers.
- `node_modules/`, `apps/*/dist/` and the root `/releases/` folder are git-ignored
  (`docs/releases/` notes are tracked). `packages/reader/public/pdfjs/` **is** committed, so the
  repo builds self-contained; every build re-syncs it from `pdfjs-dist`
  (`scripts/sync-pdfjs-assets.mjs`), so commit it after a pdf.js upgrade.
- Remote: `Umakantamaharana/sobelpdf` (public; the old name `pdf-reader` redirects).
  Pushing uses SSH (`git@github-pdfreader:…`); the `gh` CLI (in `~/.local/bin`) is
  logged in for releases and secrets.
- **License:** AGPL-3.0-only (`LICENSE`), copyright Umakanta Maharana. See "License and
  monetization" below.

## License and monetization (decided 10 December 2026)

- **License:** the reader is AGPL-3.0-only. It was chosen over closed source because the
  AI voice bundles eSpeak NG (GPL-3.0, through `phonemizer`), and over MIT so nobody can
  ship a closed rebrand. The name and logo are not licensed (forks must rename).
- **Every dependency must be AGPL-compatible** (MIT, BSD, Apache-2.0, ISC, GPL-3.0…).
  `scripts/third-party-notices.mjs` writes `THIRD_PARTY_NOTICES.txt` on every build;
  extend its `NODE_ONLY` list if a server-only package shows up.
- **Settings → About** links the source code (the AGPL's network clause for the web
  app), the license and the notices. Keep it.
- **Contributions:** README states contributors allow relicensing. Before accepting
  outside pull requests at scale, add a CLA bot.
- **Plan (not started):** grow first; no paywall until a few thousand weekly users.
  Everything free today stays free. Pro (a separate, private code base, via the dual
  license) would hold costly or power features: AI summaries / ask / translate, premium
  cloud voices, OCR, page editing (merge, reorder, sign, forms), study exports.
  Price idea: about $3.99/month, $29/year, $69 lifetime, with regional prices.
  Payments: Paddle or Lemon Squeezy on web/desktop, Google Play Billing on Android, the
  extension unlocks through the account (the Web Store has no payments). Entitlement tied
  to the Google sign-in, checked by a Vercel function. Soon: a donation link and a
  "Notify me about Pro" list. No ads.
- Competitor prices (December 2026): Acrobat Standard $14.99/mo, Pro $19.99/mo; PDF
  Expert Premium $49.99/yr; Xodo Pro about $9.99/mo; Speechify about $139/yr; Readwise
  Reader about $9.99/mo; Kami Teacher about $149/yr.

## Repo layout and roadmap (December 2026)

The repo is an npm-workspaces monorepo: `packages/reader` (the shared reader) and
`apps/extension`, `apps/web`, `apps/android` (thin shells). See CLAUDE.md → "Repository
layout". Stack decision after review: keep TypeScript + Vite + plain DOM + pdf.js;
Electron for desktop (Linux WebKitGTK rules out Tauri for now); Capacitor for mobile.
npm workspaces rather than pnpm: same layout, no extra tool, and the voice stack relies
on hoisted transitive packages (transformers → onnxruntime-web).

Next, in order:
1. ~~pdf.js and Vite upgrade~~ done (pdf.js 6.5 legacy build, Vite 8, @crxjs 3; builds
   ~4× faster). pdf.js 6 needs `canvas` in `render()`, dropped
   `convertToViewportRectangle`, and decodes JBIG2 / JPEG 2000 with WASM (`wasmUrl`).
2. Android release: ~~icon + splash, signing, AAB, listing text, native Download/Print~~
   done (see "Android app"); left: upload to Play Console, screenshots, closed test.
3. ~~`apps/desktop` (Electron)~~ built: Linux AppImage/deb/rpm here, Windows/macOS in
   GitHub Actions (see "Desktop app"). Left: code signing, auto-update (needs a public
   place for the installers), public downloads.
4. Opt-in "Sync with Google Drive": `drive.appdata` (non-sensitive scope), settings +
   annotations (merge by annotation id) + reading positions + recents metadata; auth per
   shell (GIS on the web, `chrome.identity` in the extension, Google sign-in on Android,
   loopback PKCE on desktop). Needs a Google Cloud project and OAuth clients.
5. PDFium-WASM (EmbedPDF) spike behind an engine interface → forms, real annotations,
   signatures, organise pages; replace pdf-lib.
6. Pro: an `entitlements` module first; payments (web/desktop store + Play Billing) later.

## Desktop app (Electron)

- `apps/desktop/`: `src/main.ts` (main process), `src/preload.ts`, `vite.config.ts` (bundles
  both to `dist-electron/*.cjs`), `electron-builder.yml` (targets, PDF file association,
  icons from `brand/build.mjs` in `build/`). Electron is pinned to an exact version
  (electron-builder needs it).
- `npm run desktop:start` runs it from source; `npm run desktop:dist` builds
  `apps/desktop/release/sobelpdf-linux-x86_64.AppImage`, `sobelpdf-linux-amd64.deb`,
  `sobelpdf-linux-x86_64.rpm` and a portable `sobelpdf-linux-x64.tar.gz` (unpack, run
  `./sobelpdf`). Names carry no version on purpose (see "Making a release"). Snap, Flatpak
  and pacman need system tools not installed here. The rpm needs `source ~/.local/opt/rpm/env.sh` first
  (rpmbuild extracted from Ubuntu debs into the user's home, no sudo).
- Windows (NSIS installer) and macOS (dmg, arm64 + x64): built by the Release workflow (below),
  or for a test build GitHub → Actions → "Desktop app" → Run workflow (installers are the run's
  artifacts). All unsigned:
  Windows shows SmartScreen ("More info → Run anyway"), macOS needs right-click → Open
  (or `xattr -dr com.apple.quarantine`). Signing: macOS = Apple Developer Program
  (Developer ID + notarization, $99/yr); Windows = Microsoft Store (Store signs) or an OV
  certificate (Azure Artifact Signing does not take individuals outside US/Canada).
- Tested headless here (`--ozone-platform=headless`, CDP; Playwright's Electron launcher
  times out with Electron 45): opens a PDF from the command line and from a `file://` URL,
  renders, cross-origin isolated, pdf.js WASM served, recents/Continue reading, second
  launch hands its file to the running window, no navigation away from the app.
  Unpacked build, AppImage and from-source all pass. Not yet tried on a real desktop
  session, Windows or macOS.

## Google Drive sync (all apps)

- Code: `packages/reader/src/sync/` (see CLAUDE.md), UI `ui/syncPanel.ts`, website
  functions `sobelpdf-chrome-extension/api/auth/*.mjs`. Web client ID is the default in
  `sync/config.ts` (public). `SYNC_PUBLIC = true` (consent screen published): sync shows
  to everyone; set it to false to put the web UI back behind `?sync-preview=1`.
- Google Cloud (Google Auth Platform → Clients), one client per shell:
  - **Web application**: origins `https://sobelpdf.stirixo.com`, `http://localhost:8796`;
    redirects `https://sobelpdf.stirixo.com/app/`, `http://localhost:8796/app/` **and**
    `https://mhiodncllncjjeoneicdgbamklejgpkn.chromiumapp.org/` (the extension). Secret in
    Vercel env `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and
    `~/.config/sobelpdf/google-oauth.env`.
  - **Android**: package `com.stirixo.sobelpdf`, one client per signing key: upload key
    `D8:0F:CF:C3:6C:97:11:B3:59:4D:32:2F:21:BA:32:A7:E9:2F:61:74`, debug key
    `46:1B:5D:76:BB:7E:5D:8D:D6:69:7B:C4:65:C5:54:50:EE:37:44:BC`, and the Play App
    Signing key (Play Console → App integrity) once the app is on Play.
  - **Desktop app**: ID + secret in `~/.config/sobelpdf/google-oauth.env` as
    `GOOGLE_DESKTOP_CLIENT_ID` / `GOOGLE_DESKTOP_CLIENT_SECRET` and as GitHub Actions
    secrets of the same names (`.github/workflows/desktop.yml`). Google treats a desktop
    secret as non-confidential; it ships in the app. Without them the desktop build hides
    sync.
  - Consent screen: External, scopes `openid email profile drive.file drive.appdata`
    (all non-sensitive). In Testing only test users can sign in and sessions expire after
    7 days; publish + brand verification before setting `SYNC_PUBLIC = true`.
- **Extension ID / `key`:** `manifest.json` carries a dev `key` (private key
  `~/.config/sobelpdf/extension-key.pem`, never commit it) so the unpacked ID is
  `mhiodncllncjjeoneicdgbamklejgpkn`. The Chrome Web Store assigns its own ID at the first
  upload. Then copy the public key from the dashboard's Package tab into `key` (so unpacked
  builds share the store ID) and add `https://<store-id>.chromiumapp.org/` to the Web
  client's redirects. Until then sign-in works only in the unpacked dev build.
- Privacy policy section "Google Drive sync" (website `privacy.html#sync`) includes the
  Limited Use statement Google's verification asks for.
- Tested with a fake Google: web two-profile e2e (32 checks), extension ↔ web cross-sync
  (10), desktop loopback flow with a fake Electron (10), merge logic (19). Android: the
  emulator reaches Google's real sign-in screen; cancel is reported. Not yet tried against
  real Google accounts end to end.

## Android app (Capacitor)

- `apps/android/` is the Capacitor project (`capacitor.config.json`, appId `com.stirixo.sobelpdf`,
  webDir `../web/dist`). The web build is the app; `apps/web/native.ts` opens PDFs the OS hands
  over (Open with / Share, via `MainActivity.java` + the manifest intent filters) and
  maps the Back button. The service worker is skipped inside the app.
- Toolchain (user-local, no sudo): `source ~/Android/env.sh` (JDK 21 in `~/.local/opt/jdk-21`,
  SDK in `~/Android/Sdk`, platform 35/36). Capacitor 9's CLI needs Node >= 24
  (`~/.local/opt/node-v24.22.3-linux-x64/bin` on PATH).
- `npm run android:apk` builds `apps/android/android/app/build/outputs/apk/debug/app-debug.apk`.
- `npm run android:aab` builds the signed Play bundle
  `apps/android/android/app/build/outputs/bundle/release/app-release.aab`
  (`npm run apk:release -w @sobelpdf/android` for an installable release APK).
  versionName/versionCode come from `apps/android/package.json` (1.0.2 → 10002); bump it
  for every upload.
- **Upload key**: `~/Android/keys/sobelpdf-upload.jks` + `sobelpdf-upload.properties`
  (passwords; chmod 600; never committed; `SOBELPDF_SIGNING` can point elsewhere). With
  Play App Signing, Google holds the app signing key and this is only the upload key: if
  it is lost, Play support can reset it, but **back both files up** (password manager /
  offline copy). Without the properties file the release build is unsigned.
- Play listing text, data-safety answers and release steps: `apps/android/store/listing.md`
  (artwork next to it, from `brand/build.mjs`).
- Emulator (user-local, AVD `pixel`, Android 35 x86_64): needs `/dev/kvm` access (a udev rule
  `KERNEL=="kvm", GROUP="kvm", MODE="0666"` was added by the admin). Boot it with
  `-gpu guest` (swiftshader_indirect kills the emulator as soon as a PDF renders) and run the
  whole session inside ONE shell call (the emulator does not outlive the tool call). Test script:
  boot, install, `am start --grant-read-uri-permission -a VIEW -d content://media/external/file/<id> -t application/pdf`
  (and a `SEND` with `--eu android.intent.extra.STREAM`), screenshots with `adb exec-out screencap -p`.
- Verified on the emulator: home screen, Open with, Share, file name from the content URI
  (`SobelNative.displayName`), reading, page buttons, sidebar overlay, Back (sidebar → home → background).
- A PDF handed over by another app is copied into recent files (<= 60 MB, `recordRecent`), the page
  is re-addressed as `?recent=<fp>`, and `localStorage['sobelpdf.handedOver']` maps the content URL to
  that copy: when Android re-sends an expired intent after a restart, `native.ts` asks
  `SobelNative.canRead()` and opens the copy instead. The launch intent is handled once per process
  (`sessionStorage`), otherwise Back to the home screen reopened the document.
- Emulator screenshots with `-gpu guest` can show stale or blended frames: check state through the
  WebView's DevTools socket instead (`adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`,
  raw CDP `Runtime.evaluate`; Playwright's connectOverCDP does not work with WebView).
- Download saves into Downloads through MediaStore (Android 10+; the share sheet on 8–9),
  Print opens the system print dialog with the PDF itself (verified: all pages, vector).
  The release build is minified (R8); the `@JavascriptInterface` methods survive it
  (default ProGuard rules), verified on the emulator.
- Not done yet: screenshots for the listing, touch text selection / annotation UX on a
  real device, COOP/COEP threads (not available in the WebView; the AI voice runs
  single-threaded there).
