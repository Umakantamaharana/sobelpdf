<p align="center"><img src="brand/wordmark.png" alt="sobelpdf" width="360"></p>

# sobelpdf — Keyboard-First PDF Reader & Annotator

A fast, private PDF reader and annotator, as a Chrome extension (Manifest V3) and as an
installable web app (`sobelpdf.stirixo.com/app/`, works offline) built from the same
code. Everything runs on your device: rendering, annotations, dark mode and even the
neural read-aloud voice. No page content is ever sent to a server.

Built with TypeScript, Vite and `@crxjs/vite-plugin`, on top of
[pdf.js](https://mozilla.github.io/pdf.js/) (rendering), [pdf-lib](https://pdf-lib.js.org/)
(annotated export) and [Kokoro-82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX)
via `kokoro-js` (on-device text-to-speech).

> **Status:** v1.0.0 · private repository · © Umakanta Maharana, all rights reserved.

---

## Contents

- [Features](#features)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Install from source](#install-from-source)
- [Building a release](#building-a-release)
- [Settings](#settings)
- [Privacy](#privacy)
- [Architecture](#architecture)
- [Project docs](#project-docs)
- [License](#license)

---

## Features

### Reading

- **Opens PDFs automatically.** Any `.pdf` link or tab opens in sobelpdf. You can also
  right-click → *Open in sobelpdf*, press `Alt+Shift+P` on a PDF tab, or drag a file
  onto the empty reader. The toolbar popup is an on/off switch: off, PDFs open in the
  browser's built-in viewer, and tabs already open in sobelpdf move there at the same
  page (and come back when it's turned on), with no reload. Local files work
  once *Allow access to file URLs* is turned on for the extension.
- **Home screen** when nothing is open: *Continue reading* at the page you left, recent
  files with a preview of the first page, Open file (`Ctrl+O`), open a link, or drop a
  file anywhere. Local files reopen in one click. Recents stay on the device and can be
  turned off.
- **Touch:** pinch to zoom the page, double-tap to zoom in and back to fit width, larger
  buttons, and a toolbar and sidebar that fit a phone screen.
- **Web app:** the same reader at `sobelpdf.stirixo.com/app/`. Install it to open PDFs
  from the file manager; it works offline. Opening links needs the host to allow other
  sites (CORS); the extension has no such limit.
- **Three layouts:** continuous scroll, single page, and two-page spread (`l` cycles).
- **Fit width, fit height, fit whole page, 100%**, plus zoom in/out. Zoom is animated on
  the GPU, so it stays smooth on low-end laptops. Ctrl + scroll and trackpad pinch zoom
  around the cursor.
- **Crisp text at every size:** pages are drawn at the screen's exact pixel density,
  including 125% / 150% display scaling, and redrawn if the window moves to another
  monitor.
- **Smooth scrolling** on arrow keys, Space and page jumps.
- **Rotation** in 90° steps, with annotations, links and text selection kept aligned.
- **Working PDF links:** contents pages, cross-references, footnotes and web links are
  clickable. Back / Forward (`Alt+←` / `Alt+→`) return you to where you were, like a
  browser.
- **Sidebar** (`s`) with two tabs:
  - *Pages:* live thumbnails; the current page is highlighted.
  - *Contents:* the PDF's table of contents as a collapsible tree. It jumps to the exact
    heading and marks the section you're reading.
- **Find in document** (`Ctrl+F`): case-sensitive, whole-word and regex modes, with every
  match highlighted.
- **Smooth text selection:** dragging across gaps between words no longer jumps to the
  rest of the page, and selected text keeps the PDF's own lettering.
- **Large documents stay fast:** pages are drawn lazily and off-screen pages release
  their memory.
- **Picks up where you left off:** each PDF reopens at the page and zoom you last used
  (both can be turned off in Settings).

### Night mode

- **One-key dark mode** (`Shift+D`) using *smart invert*. The page is inverted on the
  GPU, and photos and diagrams are re-inverted so they don't look like negatives.
- **"Soft Night" theme** (brightness 1, contrast 0.6): light-grey text on charcoal,
  easy on the eyes.
- **Night-mode toolbar** (`Alt+Shift+D`): mode, theme, live brightness and contrast
  sliders, and image protection.
- **The whole interface follows the theme:** toolbars, sidebar, menus, the Settings panel
  and the popup switch between light and dark with a gentle cross-fade.
- **Sidebar thumbnails** are dark in dark mode too.

### Annotations

- **Tools:** highlight, underline, strikethrough, pen, box, circle, arrow, sticky note,
  text box, and image/signature stamp.
- **Images:** select an image to move it, resize it from the corner (aspect kept; Shift
  stretches) or crop it in a crop dialog. Each change is one undo step.
- **Colour palette:** preset swatches tuned to the current theme (deep inks on paper,
  bright inks on a dark page, highlighter pastels), a hue slider and a shade slider, and
  a custom colour picker.
- **Sensible defaults per theme:** black ink in light mode; white ink and a green pen in
  dark mode; yellow highlighter. Black and white annotations swap automatically when you
  change theme, so ink always stays visible.
- **Text boxes and notes** with font family (Sans, Serif, Mono, Handwriting) and size
  (6–72 pt). Changes apply live to the box you're editing.
- **Editing:** click a text box to type, drag to move, Esc to finish. Empty boxes
  disappear on their own.
- **Erasing:** eraser tool, middle-click to erase, and an erase menu for *what's in
  view*, *this page* or *everything*. Every erase can be undone.
- **Undo / redo,** autosave per document, and a **Download** button: with annotations it
  offers *with annotations* (a new PDF with every annotation baked in, `Ctrl+S`) or
  *without* (the original file); with none, it downloads the original directly.

### Read aloud

- **Browser voice by default.** Press **Use Free TTS AI** on the read-aloud bar to
  download the on-device neural voice (Kokoro-82M, 7 voices) once; it then runs offline.
  The browser voice reads while it downloads. Press it again to switch back.
- **Slow-CPU detection:** on the CPU, the first sentences are timed. If the voice can't
  keep up with speech, sobelpdf switches to the browser voice and says so; pressing the
  button again keeps the AI voice anyway.
- **Runs on GPU or CPU** (choose in Settings). It works in a background worker, so the
  page never freezes. If the graphics card runs out of memory, it switches to the CPU
  automatically.
- **Reads like a person:** skips chart and axis labels, tables of numbers, running
  headers and footers, page numbers, and text over images. Words split across lines are
  joined, and it pauses after headings.
- **Clean reading style:** drops citations ([12], (Smith et al., 2019)), links and DOIs,
  references such as "(see Table 3)", statistics such as "(p < 0.05)", footnote marks and
  inline maths. Symbols and abbreviations are read as words: "%" → *percent*, "±" →
  *plus or minus*, "e.g." → *for example*, "Fig." → *figure*, "α" → *alpha*.
- **Prepare-ahead buffer:** the next 1–5 sentences are generated while the current one
  plays, so there are no gaps between sentences.
- **Live highlighting** of the current sentence and word, with automatic scrolling.
- **Speed control** (`[` / `]`), sentence skip, read from a selection, and media keys.

### Interface

- **One toolbar slot.** The annotation, read-aloud, night-mode and find bars roll in over
  the main toolbar and roll back out when closed (×, or Esc).
- **Your toolbar, your size.** The ⋯ button shows or hides each item: sidebar, zoom,
  fit, layout, rotate, annotate, night mode, read aloud, find, save, full screen,
  command palette and settings. Page navigation always stays.
- **Bottom or left.** The ⋯ menu also moves the toolbar. On the left it becomes a
  vertical bar that rolls sideways and moves aside when the sidebar opens.
- **One-click essentials:** **Save** (a copy with your annotations), **Full screen**,
  and an Edge-style **Fit** button that flips between fit width and fit page.
- **Night mode as a pair:** the on/off button and its settings button sit together in
  one pill.
- **The toolbar shows the state of toggles** (sidebar, dark mode, annotate, full
  screen…) and can be hidden with `t`.
- **Settings without leaving the page:** a panel slides in from the left with search,
  import/export and the shortcut editor. Changes apply live.
- **Command palette** (`Ctrl+K`): fuzzy search across every action.
- **Animated panels and tooltips** that wait for a deliberate hover.
- **Fully re-bindable keyboard shortcuts,** including Vim-style sequences (`g g`,
  `z z`) and multiple keys per action. On macOS every `Ctrl` shortcut also works with
  `⌘`.

---

## Keyboard shortcuts

Shortcuts follow common conventions (Adobe Acrobat, Chrome's PDF viewer, browsers,
VS Code, Edge Read Aloud). All of them can be changed in **Settings → Shortcut keymap**,
and `?` shows them in the reader.

| Action | Keys |
|---|---|
| Next / previous page | `→` / `←` (also `j` / `k`) |
| First / last page | `Home` / `End` (also `g g` / `Shift+G`) |
| Scroll one screen down / up | `Space` / `Shift+Space` (also `d` / `u`) |
| Go to page | `Ctrl+G` |
| Back / forward after a link | `Alt+←` / `Alt+→` |
| Zoom in / out / 100% | `Ctrl+=` / `Ctrl+−` / `Ctrl+1` |
| Fit height / width / whole page | `Ctrl+0` / `Ctrl+2` (also `w`) / `Ctrl+3` |
| Rotate right / left | `Ctrl+]` / `Ctrl+[` (also `r` / `Shift+R`) |
| Cycle layout | `l` |
| Sidebar / toolbar | `F4` or `s` / `F8` or `t` |
| Presentation (full screen) / distraction-free | `F5` / `z z` |
| Find, next, previous | `Ctrl+F` or `/`, `F3`, `Shift+F3` |
| Dark mode / night-mode toolbar | `Shift+D` / `Alt+Shift+D` |
| Brightness up / down | `Alt+]` / `Alt+[` |
| Annotation mode | `a` |
| Highlight · underline · strike | `h` · `Shift+U` · `Shift+S` |
| Pen · box · circle · arrow | `p` · `Shift+O` · `Shift+C` · `Shift+A` |
| Note · text box · stamp · eraser | `n` · `Shift+T` · `Shift+M` · `e` |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` or `Ctrl+Y` |
| Erase this page / everything | `Shift+Del` / `Ctrl+Shift+Del` |
| Download with annotations | `Ctrl+S` |
| Read aloud play / pause | `Ctrl+Shift+U` (also the media play key) |
| Previous / next sentence | `Ctrl+←` / `Ctrl+→` |
| Slower / faster | `[` / `]` |
| Read from selection | `Shift+Enter` |
| Command palette | `Ctrl+K` or `Ctrl+Shift+P` |
| Settings | `Ctrl+,` |
| Shortcut list | `?` or `Ctrl+/` |
| Close the current bar / leave a mode | `Esc` |

---

## Install from source

Requirements: Node 20.19+ (22 recommended) and Chrome / Chromium 116+.

```bash
npm install --onnxruntime-node-install-cuda=skip
npm run build        # type-checks, then builds the extension into ./dist
```

The `--onnxruntime-node-install-cuda=skip` flag avoids an optional CUDA download that
fails on machines without NVIDIA tooling. The extension never uses it.

Load it in Chrome:

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and choose the **`apps/extension/dist/`** folder
4. Optional: on the extension's card, click **Details** and enable **Allow access to file
   URLs** to open local PDFs

After rebuilding, click **reload ↻** on the extension card.

| Script | What it does |
|---|---|
| `npm run build` | Type-check, then the extension into `apps/extension/dist/` |
| `npm run build:web` | Web app / PWA into `apps/web/dist/` (serve it with COOP/COEP headers, see the site's `vercel.json`) |
| `npm run build:all` | Both |
| `npm run android:apk` | Web build + Capacitor sync + debug APK (`apps/android/android/app/build/outputs/apk/debug/`) |
| `npm run site:app` | `build:web`, then copy it into the website repo's `app/` folder |
| `npm run dev` | Rebuilds the extension on every change (then reload the extension) |
| `npm run typecheck` | Type-check only |

---

## Building a release

```bash
npm run build
cd apps/extension/dist && zip -r ../../../releases/sobelpdf-v$(node -p "require('../manifest.json').version").zip . && cd ../../..
```

Upload the zip in the Chrome Web Store Developer Dashboard. The version in
`apps/extension/manifest.json` (and the package.json files) must go up for every new upload. See
[HANDOFF.md](./HANDOFF.md#releasing-to-the-chrome-web-store) for the full checklist and
the permission justifications.

---

## Settings

Open them with `Ctrl+,` or the gear on the toolbar: a panel slides in from the left
inside the reader. The toolbar popup has a single on/off switch: off sends PDFs to the
browser's built-in viewer. Settings are stored in
`chrome.storage`, on this device by default or synced to your Chrome account if you
choose. You can export and import them as JSON.

| Section | Highlights |
|---|---|
| General | Remember last page, restore zoom, storage (local / sync), confirm before export |
| Viewing | Default layout, default fit, smooth scrolling & zoom animation, sidebar |
| Dark mode | On/off, mode, image protection, brightness, contrast, theme |
| Annotation | Highlight and pen colours per theme, opacity, middle-click eraser |
| Read aloud | Engine, voice, speed, word/sentence highlight, **runs on GPU / CPU**, **reading style (clean / verbatim)**, **prepare-ahead buffer**, skip non-prose |
| Interface | Toolbar visibility, position (bottom / left), which items it shows, density |
| Shortcut keymap | Re-bind any action, with conflict detection |

---

## Privacy

- sobelpdf reads **only the PDF you open**, inside your browser. Page content is never
  uploaded anywhere.
- Settings and annotations are kept in `chrome.storage`, on this device by default or
  synced through your own Chrome account if you enable sync. The web app keeps them in
  the browser's IndexedDB. Recent files (name, page, first-page preview) stay on the
  device too, and can be turned off.
- The web app loads no analytics; its service worker caches only the app itself.
- The **only network request** sobelpdf makes on its own is a one-time download of the
  open-source Kokoro voice model (about 80–330 MB) from Hugging Face. It happens only
  after you press *Use Free TTS AI*, and the model is cached afterwards. It is a data
  file; no code is downloaded. Everything else is bundled with the extension.
- No analytics, no tracking, no accounts.

---

## Architecture

```
packages/reader/      The reader, shared by every app (imported as @sobelpdf/reader/...)
 src/
  core/
    schema.ts        Single source of truth: settings model, defaults, command catalogue + default keys
    settings.ts      Reactive settings (platform storage, deep-merge over defaults, migrations, subscribe)
    recents.ts       Recent files + home-screen hand-over (IndexedDB)
  platform/
    index.ts         Extension vs web: storage, asset URLs, messaging
    commands.ts      Command registry: ids → handlers
    shortcuts.ts     Keyboard engine (chords, Vim sequences, alternatives, ⌘ mirroring)
  viewer/
    viewer.ts        Entry point: wires every engine, registers command handlers
    pdfViewer.ts     Rendering: lazy double-buffered canvases, layouts, fit/zoom (GPU preview),
                     rotation, eviction, links + back/forward history, smooth scroll
    selectionGuard.ts  Keeps text selection from jumping across span gaps (from pdf.js)
    darkmode.ts      Smart-invert dark mode, image protection, theme flag for the UI
    annotations.ts   Annotation layer, tools, eraser scopes, undo/redo, pdf-lib export
    search.ts        Find in document (CSS Custom Highlight API)
    tts.ts           Read-aloud controller: sentences, highlighting, buffer, engine fallback
    readingText.ts   Prose detection + clean-reading rules (keeps a map back to page text)
    kokoroWorker.ts  Neural voice in a worker (GPU or CPU); kokoroClient.ts is its handle
  ui/
    home.ts          Home screen: continue reading, recent files, open file / link, install
    dock.ts          The toolbar slot: main toolbar + sub-toolbars with the roll animation
    settingsView.ts  The settings UI (mounted in settingsDrawer.ts)
    toolbar.ts  annotationBar.ts  displayPanel.ts (night mode)  sidebarPanel.ts
    colorPicker.ts  commandPalette.ts  tooltip.ts  motion.ts  icons.ts (inline SVG)
  shim/node-empty.ts Stubs Node built-ins that kokoro-js imports on an unused server path
 public/pdfjs/       Bundled pdf.js character maps, standard fonts, WASM decoders, ICC profiles
 vite.shared.ts      Build settings every app merges (aliases, worker format)
apps/extension/       Chrome / Edge extension: manifest.json, src/background/service-worker.ts
                      (PDF redirect, context menu, commands), src/ui/popup (on/off switch),
                      src/viewer/viewer.html, icons/, store/ (listing tiles, not shipped)
apps/web/             Web app / PWA: index.html, pwa.ts, sw.template.js, public/ (manifest, icons),
                      native.ts (Android glue: open-with / share, Back button)
apps/android/         Capacitor project wrapping apps/web/dist (android/ = Gradle project)
brand/                Logo sources (logo.svg, logo-small.svg, wordmark) + build.mjs → every icon
```

Everything the extension runs is bundled: the pdf.js worker, the ONNX Runtime WASM file
and the pdf.js fonts are emitted locally, as the Manifest V3 security policy requires.

---

## Project docs

- **[HANDOFF.md](./HANDOFF.md):** current status, known issues, roadmap and the
  release checklist.
- **[CLAUDE.md](./CLAUDE.md):** engineering guide: constraints, architecture,
  conventions and gotchas, for anyone (human or AI assistant) changing the code.
- **[PRIVACY.md](./PRIVACY.md):** the privacy policy for the store listing.

---

## License

sobelpdf is copyright © 2026 Umakanta Maharana and is free software under the
**GNU Affero General Public License v3.0** ([LICENSE](./LICENSE)). You may use, study,
change and share it. If you distribute a changed version, or run one for others over a
network, you must publish your changes under the same license.

The name **sobelpdf** and the logo are not covered by the license: a fork must use its
own name and icon.

Third-party software and data that sobelpdf ships are listed, with their licenses, in
`THIRD_PARTY_NOTICES.txt`. It is generated by `npm run notices` (part of every build) and
linked from Settings → About in every app.

**Contributions:** by sending a pull request you agree that your contribution is
licensed under the AGPL-3.0 and that the author may also release it under other terms
(for example in a commercial edition). This keeps a future paid edition possible.

