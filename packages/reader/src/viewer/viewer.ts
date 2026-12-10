/**
 * viewer.ts — Entry point for the reader page.
 *
 * Boots the settings engine, loads the PDF named in ?file=, then wires the
 * render engine, dark-mode engine, command handlers, keyboard engine, toolbar
 * (and the phone quick menu, ui/quickMenu.ts),
 * and command palette together. This is the file that turns command ids into
 * real behavior by registering handlers on the CommandRegistry.
 */

import { settings } from '../core/settings';
import { commands } from '../core/commands';
import { ShortcutManager } from '../core/shortcuts';
import { PDFViewer } from './pdfViewer';
import type { FitMode } from '../core/schema';
import { DarkModeEngine } from './darkmode';
import { SearchController } from './search';
import { AnnotationManager } from './annotations';
import { printDocument, isPreparingPrint, cancelPrint, installPrintGuard } from './print';
import { TtsController } from './tts';
import { Toolbar } from '../ui/toolbar';
import { QuickMenu } from '../ui/quickMenu';
import { platform, isFullscreen, setFullscreen } from '../platform';
import { HomeScreen } from '../ui/home';
import {
  getRecent, putRecent, touchRecent, removeRecent, loadRecentFile, grantRecentAccess, stashPending, takePending,
} from '../core/recents';
import { AnnotationBar } from '../ui/annotationBar';
import { DisplayPanel } from '../ui/displayPanel';
import { SidebarPanel } from '../ui/sidebarPanel';
import { CommandPalette } from '../ui/commandPalette';
import { installTooltips } from '../ui/tooltip';
import { dock } from '../ui/dock';
import { dismiss } from '../ui/motion';
import { SettingsDrawer } from '../ui/settingsDrawer';
import { syncEngine } from '../sync/engine';

/** In-reader settings panel (left slide-in), created on boot. */
let settingsDrawer: SettingsDrawer;
/** Original source URL/path of the currently open PDF (for Copy Link). */
let currentFileUrl: string | null = null;
import './viewer.css';

async function main() {
  await settings.init();

  // Back from Google's sign-in page (sync/authWeb.ts): finish, then return to
  // where the user was. Nothing else runs on this page load.
  if (platform.auth?.completeSignIn && new URLSearchParams(location.search).has('state')) {
    try {
      if (await platform.auth.completeSignIn()) return;
    } catch (err) {
      history.replaceState(null, '', location.pathname);
      setTimeout(() => toast(err instanceof Error ? err.message : String(err)), 600);
    }
  }

  // Apply the saved theme instantly on load (no cross-fade from light to dark).
  document.body.classList.add('theme-boot');
  installTooltips();
  const scroll = document.getElementById('scroll')!;
  const pdf = new PDFViewer(scroll);
  const dark = new DarkModeEngine(scroll, pdf);
  const search = new SearchController(pdf);
  const annot = new AnnotationManager(pdf, toast);
  const toolbar = new Toolbar(commands);
  const quick = new QuickMenu(commands, scroll);
  settingsDrawer = new SettingsDrawer();
  new AnnotationBar(commands, annot);
  new SidebarPanel(pdf);
  const display = new DisplayPanel();
  const tts = new TtsController(pdf, toast);
  const shortcuts = new ShortcutManager(
    (id) => commands.dispatch(id),
    (whenExpr) => commands.evalWhen(whenExpr),
  );
  const palette = new CommandPalette(commands, shortcuts);

  // Keep toolbar status + layout attributes in sync with the render state.
  pdf.onChange((s) => {
    toolbar.updateStatus(s);
    quick.updateStatus(s);
    scroll.dataset.layout = s.layout;
  });

  // Android Back (apps/web/native.ts): close the topmost layer if there is one.
  window.addEventListener('sobelpdf:back', (e) => {
    if (quick.isOpen()) quick.close();
    else if (isFullscreen()) setFullscreen(false);
    else if (settingsDrawer.isOpen()) settingsDrawer.close();
    else if (dock().top() !== 'main') void commands.dispatch('app.escape');
    else return;
    e.preventDefault();
  });

  // After a link / contents jump, say where we went and how to come back.
  pdf.onLinkJump((page) => toast(`Page ${page} — Alt+← to go back`));

  // Smooth scrolling (wheel + arrows + programmatic) follows the setting.
  const applySmooth = () => scroll.classList.toggle('smooth', settings.get<boolean>('viewing.smoothScroll'));
  applySmooth();
  settings.subscribe('viewing.smoothScroll', applySmooth);

  // Live-apply layout defaults from settings on boot.
  pdf.state.layout = settings.get('viewing.layoutMode');
  pdf.state.fit = settings.get('viewing.fitMode');
  pdf.state.scale = settings.get('viewing.defaultZoom');
  pdf.state.rotation = settings.get('viewing.defaultRotation');

  registerCommands(pdf, dark, palette, search, annot, display, tts, toolbar);

  // Google Drive sync (sync/engine.ts): annotations saved here go up after a
  // few seconds; merged results from Drive repaint the open document.
  if (syncEngine) {
    void syncEngine.start();
    annot.onSaved((a) => {
      if (pdf.getDocument()) void syncEngine!.noteAnnots(pdf.fingerprint(), a);
    });
    let shown = '';
    syncEngine.onChange(() => {
      const msg = syncEngine!.status === 'signed-out' || syncEngine!.status === 'error' ? syncEngine!.error : '';
      if (msg && msg !== shown) toast(msg);
      shown = msg;
    });
  }
  installPrintGuard(pdf, annot, toast);
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('theme-boot')));

  // Popup switch turned off: hand this tab to the browser's own PDF viewer
  // straight away (no reload needed), keeping the current page.
  settings.subscribe('general.enabled', () => {
    if (platform.kind !== 'extension' || settings.get<boolean>('general.enabled') !== false) return;
    const url = currentFileUrl;
    if (!url || !/^(?:https?|file):/i.test(url)) {
      toast('sobelpdf is off — this file was opened here directly, so it stays in sobelpdf');
      return;
    }
    const target = `${url.split('#')[0]}#page=${pdf.state.page}`;
    void platform.message({ type: 'switch-to-native', url: target }).then((r) => r ?? location.replace(target));
  });

  // Re-apply keybindings whenever the keymap changes in settings.
  settings.subscribe('shortcuts.keymap', () => shortcuts.rebuild());
  shortcuts.attach(window);

  // Debounced re-fit on resize.
  let rt: number | undefined;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = window.setTimeout(() => void pdf.handleResize(), 150);
  });

  // Re-render crisply when devicePixelRatio changes (browser zoom, or dragging
  // the window to a monitor with different scaling) — otherwise canvases stay
  // rasterised for the old DPR and small text looks blurry/jagged.
  const watchDpr = () => {
    const mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener('change', () => {
      void pdf.handleResize(true);
      watchDpr();
    }, { once: true });
  };
  watchDpr();

  // Ctrl/⌘ + wheel, and trackpad pinch (which the browser reports as wheel +
  // ctrlKey), zoom the document. rAF-throttled so a burst of wheel events does
  // at most one re-render per frame.
  let pendingZoom = 0;
  let zoomRaf = 0;
  scroll.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      pendingZoom += -e.deltaY;
      const at = { x: e.clientX, y: e.clientY }; // keep the spot under the cursor still
      if (!zoomRaf) {
        zoomRaf = requestAnimationFrame(() => {
          zoomRaf = 0;
          const factor = Math.exp(pendingZoom * 0.0015);
          pendingZoom = 0;
          void pdf.setZoom(pdf.state.scale * factor, { at });
        });
      }
    },
    { passive: false },
  );

  installTouchZoom(scroll, pdf);

  // ---- Home screen, opening files, recents ----------------------------------
  // Every document opens as its own page load (`?file=`, `?local=`, `?recent=`),
  // so Back returns to the home screen and nothing leaks between documents.
  const home = new HomeScreen({
    openFile: (file, handle) => void navigateToLocal(file, handle),
    openUrl: (url) => location.assign(readerUrl({ file: url })),
    openRecent: async (item) => {
      if (item.source === 'url' && item.url) return location.assign(readerUrl({ file: item.url }));
      // Only Google Drive has it: the reader downloads it on the next page.
      if (item.source === 'drive') return location.assign(readerUrl({ recent: item.fp }));
      // Ask for file access now, while the click still counts as a user gesture.
      if (!(await grantRecentAccess(item.fp))) {
        if (item.driveId && syncEngine?.account) return location.assign(readerUrl({ recent: item.fp }));
        toast(`Couldn't reopen "${item.name}" — choose it again`);
        await removeRecent(item.fp);
        void home.pickFile();
        return;
      }
      location.assign(readerUrl({ recent: item.fp }));
    },
    command: (id) => void commands.dispatch(id),
  });
  home.installDrop();
  commands.registerAll({
    'app.home': () => location.assign(readerUrl({})),
    'app.openFile': () => void home.pickFile(),
  });

  const params = new URLSearchParams(location.search);
  const localId = params.get('local');
  const recentFp = params.get('recent');
  if (localId) {
    const pending = await takePending(localId);
    if (pending) return openLocal(pdf, annot, pending.file, pending.handle);
    // Reloaded after the hand-over: nothing pending any more.
    history.replaceState(null, '', readerUrl({}));
  } else if (recentFp) {
    const item = await getRecent(recentFp);
    if (item?.source === 'url' && item.url) return void location.replace(readerUrl({ file: item.url }));
    const file = item ? await loadRecentFile(recentFp) : null;
    if (item && file) return openLocal(pdf, annot, file, null, item.name);
    if (item?.driveId) {
      const fromDrive = await downloadFromDrive(item.driveId, item.name);
      if (fromDrive) {
        await putRecent({ ...item, source: 'none', openedAt: Date.now() }, fromDrive);
        return openLocal(pdf, annot, fromDrive, null, item.name);
      }
    }
    toast('That file is no longer available — choose it again');
    history.replaceState(null, '', readerUrl({}));
  } else {
    const resolved = resolveFileParam();
    if (resolved) {
      currentFileUrl = resolved.url;
      await openFromUrl(pdf, annot, resolved.url, resolved.initialPage);
      return;
    }
  }

  // Installed web app opened with a file ("Open with sobelpdf", PWA file_handlers).
  const lq = (window as any).launchQueue;
  if (lq?.setConsumer) {
    lq.setConsumer(async (params: { files?: FileSystemFileHandle[] }) => {
      const h = params.files?.[0];
      if (!h || pdf.getDocument()) return;
      home.hide();
      await openLocal(pdf, annot, await h.getFile(), h);
    });
  }
  document.title = 'sobelpdf';
  await home.show();
}

/**
 * Touch screens: pinch zooms the document (not the whole UI; CSS
 * `touch-action: pan-x pan-y` on the scroller hands pinches to us), anchored
 * on the point between the fingers, through the same GPU-preview zoom as
 * Ctrl+wheel. Double-tap zooms in 2× at the tap, or back to fit width.
 * Both stay out of the way while an annotation tool is active.
 */
function installTouchZoom(scroll: HTMLElement, pdf: PDFViewer): void {
  let pinch: { dist: number; scale: number; at: { x: number; y: number } } | null = null;
  let lastTap = { t: 0, x: 0, y: 0 };
  let tapStart: { x: number; y: number; moved: boolean } | null = null;
  const dist = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const busy = () => document.body.classList.contains('annot-active') || !pdf.getDocument();

  scroll.addEventListener('touchstart', (e) => {
    if (busy()) return;
    if (e.touches.length === 2) {
      const [a, b] = [e.touches[0], e.touches[1]];
      pinch = {
        dist: dist(a, b) || 1,
        scale: pdf.state.scale,
        at: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 },
      };
      tapStart = null;
    } else if (e.touches.length === 1) {
      tapStart = { x: e.touches[0].clientX, y: e.touches[0].clientY, moved: false };
    }
  }, { passive: true });

  scroll.addEventListener('touchmove', (e) => {
    if (tapStart && e.touches.length === 1) {
      const t = e.touches[0];
      if (Math.hypot(t.clientX - tapStart.x, t.clientY - tapStart.y) > 12) tapStart.moved = true;
    }
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const ratio = dist(e.touches[0], e.touches[1]) / pinch.dist;
    void pdf.setZoom(pinch.scale * ratio, { at: pinch.at });
  }, { passive: false });

  scroll.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) pinch = null;
    if (e.touches.length > 0 || !tapStart || tapStart.moved || busy()) {
      if (e.touches.length === 0) tapStart = null;
      return;
    }
    const { x, y } = tapStart;
    tapStart = null;
    const now = performance.now();
    if (now - lastTap.t < 320 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30) {
      lastTap.t = 0;
      e.preventDefault(); // no synthetic dblclick (word selection)
      if (pdf.state.fit === 'actual') void pdf.setFit('width');
      else void pdf.setZoom(pdf.state.scale * 2, { animate: true, at: { x, y } });
    } else {
      lastTap = { t: now, x, y };
    }
  });
}

/** URL of this reader page with one of: a link, a pending local file, a recent document. */
function readerUrl(q: { file?: string; local?: string; recent?: string }): string {
  const base = location.pathname;
  if (q.file) return `${base}?file=${encodeURIComponent(q.file)}`;
  if (q.local) return `${base}?local=${encodeURIComponent(q.local)}`;
  if (q.recent) return `${base}?recent=${encodeURIComponent(q.recent)}`;
  return base;
}

async function navigateToLocal(file: File, handle?: FileSystemFileHandle | null): Promise<void> {
  try {
    const id = await stashPending(file, handle);
    location.assign(readerUrl({ local: id }));
  } catch {
    toast("Couldn't open that file here — storage is blocked in this window");
  }
}

/** Open a File (picked, dropped, from Recent or from the OS) in this page. */
async function openLocal(
  pdf: PDFViewer,
  annot: AnnotationManager,
  file: File,
  handle: FileSystemFileHandle | null,
  name = file.name,
): Promise<void> {
  const url = URL.createObjectURL(file);
  currentFileUrl = url;
  try {
    await openDocument(pdf, annot, url, name, undefined, { file, handle });
    // Reloading the tab reopens it from Recent (the pending hand-over is gone).
    if (settings.get<boolean>('general.recentFiles') !== false) {
      history.replaceState(null, '', readerUrl({ recent: pdf.fingerprint() }));
    }
  } catch (err) {
    logOpenFailure(err);
    showError(String(err));
  }
}

/** Record the open document on the home screen (and its thumbnail, once idle). */
async function recordRecent(
  pdf: PDFViewer,
  name: string,
  url: string,
  local?: { file?: File | null; handle?: FileSystemFileHandle | null },
): Promise<void> {
  if (settings.get<boolean>('general.recentFiles') === false) return;
  const fp = pdf.fingerprint();
  // Android app: a PDF handed over by another app (content:// served through
  // Capacitor's local route) is readable only while this app is alive, so keep
  // a copy like a locally picked file, and reload this page from that copy.
  const handedOver = url.includes('/_capacitor_content_/');
  if (handedOver && !local?.file) {
    const data = await pdf.getDocument()?.getData().catch(() => null);
    if (data) local = { file: new File([data as BlobPart], name || 'document.pdf', { type: 'application/pdf' }) };
  }
  const remote = !handedOver && /^(?:https?|file):/i.test(url);
  const prev = await getRecent(fp);
  await putRecent(
    {
      fp,
      name: name || prev?.name || 'Untitled PDF',
      url: remote ? url : undefined,
      source: remote ? 'url' : 'none',
      page: pdf.state.page,
      pageCount: pdf.state.pageCount,
      openedAt: Date.now(),
      thumb: prev?.thumb,
    },
    remote ? null : (local?.handle ?? local?.file ?? null),
  );
  if (handedOver && local?.file && local.file.size <= 60 * 1024 * 1024) {
    history.replaceState(null, '', readerUrl({ recent: fp }));
    // web/native.ts reopens this copy when Android re-sends an expired intent.
    try {
      const map = JSON.parse(localStorage.getItem('sobelpdf.handedOver') || '{}');
      map[url] = fp;
      localStorage.setItem('sobelpdf.handedOver', JSON.stringify(map));
    } catch {
      /* storage blocked: the copy still shows in recent files */
    }
  }
  if (prev?.thumb) return void syncEngine?.noteInfo(fp, { thumb: prev.thumb });
  await pdf.whenIdle();
  const thumb = await makeThumb(pdf);
  if (thumb) {
    await touchRecent(fp, { thumb });
    void syncEngine?.noteInfo(fp, { thumb });
  }
}

/**
 * Drive sync: describe the open document (name, pages, link) and, for a PDF
 * from this device, upload it once so other devices can open it too.
 */
function noteForSync(pdf: PDFViewer, name: string, url: string): void {
  if (!syncEngine?.account) return;
  const fp = pdf.fingerprint();
  const remote = !url.includes('/_capacitor_content_/') && /^https?:/i.test(url);
  void syncEngine.noteInfo(fp, { name, pageCount: pdf.state.pageCount, url: remote ? url : undefined });
  if (!remote) {
    void pdf.whenIdle().then(() =>
      syncEngine!.ensurePdf(fp, name, async () => {
        const data = await pdf.getDocument()?.getData().catch(() => null);
        return data ? new Blob([data as BlobPart], { type: 'application/pdf' }) : null;
      }),
    );
  }
}

/** Fetch a PDF that only Google Drive has, with the loading pill showing. */
async function downloadFromDrive(driveId: string, name: string): Promise<File | null> {
  if (!syncEngine?.account) return null;
  const wrap = document.getElementById('loading');
  const pill = wrap?.querySelector<HTMLElement>('.load-pill');
  wrap?.querySelector<HTMLElement>('.load-progress')?.classList.add('is-indeterminate');
  if (wrap && pill) {
    wrap.hidden = false;
    pill.textContent = 'Downloading from Google Drive…';
  }
  try {
    const blob = await syncEngine.downloadPdf(driveId);
    return blob ? new File([blob], name || 'document.pdf', { type: 'application/pdf' }) : null;
  } finally {
    if (wrap) wrap.hidden = true;
  }
}

/** Small JPEG of page 1 for the home screen (rendered off-screen, ~220 px wide). */
async function makeThumb(pdf: PDFViewer): Promise<string | undefined> {
  try {
    const doc = pdf.getDocument();
    if (!doc) return;
    const page = await doc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 220 / vp1.width });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    await page.render({ canvas: c, canvasContext: c.getContext('2d', { alpha: false })!, viewport: vp }).promise;
    const out = c.toDataURL('image/jpeg', 0.72);
    c.width = 0;
    return out;
  } catch {
    return undefined;
  }
}

/**
 * Open the ?file= URL, recovering from the two common failures:
 *  - http(s) answered with an HTML/403 page (Cloudflare or bot checks on
 *    ResearchGate, ScienceDirect, …): open the original URL in this tab once,
 *    so the site's check runs natively; the service worker brings the real PDF
 *    back here afterwards.
 *  - file:// unreadable (no file access, or a OneDrive Files-On-Demand file
 *    that is still downloading on Windows): retry once, then explain and offer
 *    Retry / Choose file.
 */
async function openFromUrl(pdf: PDFViewer, annot: AnnotationManager, url: string, initialPage?: number): Promise<void> {
  const attempt = () => openDocument(pdf, annot, url, new URLSearchParams(location.search).get('name') || undefined, initialPage);
  if (/^https?:/i.test(url)) {
    // Send the Referer the file server expects with the reader's own fetch.
    await platform.message({ type: 'prepare-fetch', url, referer: expectedReferer(url) });
  }
  try {
    await attempt();
    void platform.message({ type: 'reader-opened' });
    return;
  } catch (err) {
    logOpenFailure(err);
    const msg = String(err);
    // Extension only: a site check / refusal is handed to the service worker.
    // (The web app can't open the site in-place; it shows the error with an
    // "Open original" link instead.)
    if (platform.kind === 'extension' && /^https?:/i.test(url) && /InvalidPDF|UnexpectedResponse|MissingPDF|Failed to fetch|NetworkError/i.test(msg)) {
      const guard = `sobelpdf.autoBypass:${url}`;
      if (!sessionStorage.getItem(guard)) {
        sessionStorage.setItem(guard, '1');
        toast('This site wants a browser check first — opening the original page…');
        setTimeout(() => void platform.message({ type: 'open-original-bypass', url, auto: true }), 700);
        return;
      }
      // Already tried the site's own page and the reader is still refused:
      // show the PDF in Chrome's viewer rather than leave a dead end.
      toast("This site won't let sobelpdf download the PDF — opening it in Chrome's viewer…");
      setTimeout(() => void platform.message({ type: 'open-original-bypass', url, auto: false }), 900);
      return;
    }
    if (/^file:/i.test(url)) {
      // OneDrive may still be fetching a cloud-only file: give it a moment.
      await new Promise((r) => setTimeout(r, 1500));
      try {
        await attempt();
        return;
      } catch (err2) {
        logOpenFailure(err2);
        await showFileError(pdf, annot, url, initialPage, String(err2));
        return;
      }
    }
    showError(msg);
  }
}

/**
 * The Referer a browser navigation to `url` would have carried: the page the
 * link was clicked on (this page's referrer survives the DNR redirect), else a
 * referring host the URL itself names (ScienceDirect's `rh` / `tsoh`, base64),
 * else the file's own origin.
 */
function expectedReferer(url: string): string {
  if (/^https?:/i.test(document.referrer)) return document.referrer;
  try {
    const u = new URL(url);
    for (const key of ['rh', 'tsoh']) {
      const v = u.searchParams.get(key);
      if (!v) continue;
      try {
        const host = atob(v.replace(/-/g, '+').replace(/_/g, '/'));
        if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) return `https://${host}/`;
      } catch {
        // not base64
      }
    }
    return `${u.origin}/`;
  } catch {
    return '';
  }
}

/**
 * A PDF that couldn't be opened is reported in the page (banner / automatic
 * fallback), so log it as a one-line warning with its message. console.error
 * of the pdf.js exception object showed up on chrome://extensions → Errors as
 * an unreadable "[object Object]".
 */
function logOpenFailure(err: unknown): void {
  const e = err as { name?: string; message?: string } | null;
  console.warn(`sobelpdf: could not open the PDF (${e?.name ?? 'Error'}: ${e?.message ?? String(err)})`);
}

/** Explain a local-file failure and offer the fixes that apply. */
async function showFileError(
  pdf: PDFViewer,
  annot: AnnotationManager,
  url: string,
  initialPage: number | undefined,
  msg: string,
): Promise<void> {
  let allowed = true;
  try {
    allowed = await chrome.extension.isAllowedFileSchemeAccess();
  } catch {
    // keep the generic message
  }
  if (!allowed) {
    showError('sobelpdf needs "Allow access to file URLs" to open files from your computer.', [
      {
        label: 'Open extension settings',
        run: () => void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }),
      },
      { label: 'Choose file…', run: () => pickLocalFile(pdf, annot, url) },
    ], false);
    return;
  }
  showError(
    `Couldn't read this file. If it is in OneDrive, it may still be downloading or be "online-only" — ` +
      `make it available offline, or choose it directly. (${msg})`,
    [
      { label: 'Retry', run: () => void openFromUrl(pdf, annot, url, initialPage) },
      { label: 'Choose file…', run: () => pickLocalFile(pdf, annot, url) },
    ],
    false,
  );
}

/** Let the user pick the file (reading it through the picker works even when
 *  the file:// fetch does not). Annotations follow the PDF's fingerprint. */
function pickLocalFile(pdf: PDFViewer, annot: AnnotationManager, originalUrl: string): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/pdf,.pdf';
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (!f) return;
    hideError();
    const blobUrl = URL.createObjectURL(f);
    currentFileUrl = originalUrl;
    openDocument(pdf, annot, blobUrl, f.name).catch((err) => {
      logOpenFailure(err);
      showError(String(err));
    });
  });
  input.click();
}

/** Register every command id this page knows how to perform. */
function registerCommands(
  pdf: PDFViewer,
  dark: DarkModeEngine,
  palette: CommandPalette,
  search: SearchController,
  annot: AnnotationManager,
  display: DisplayPanel,
  tts: TtsController,
  toolbar: Toolbar,
) {
  commands.registerAll({
    // Navigation
    'nav.nextPage': () => pdf.nextPage(),
    'nav.prevPage': () => pdf.prevPage(),
    'nav.firstPage': () => pdf.firstPage(),
    'nav.back': () => pdf.back(),
    'nav.forward': () => pdf.forward(),
    'nav.lastPage': () => pdf.lastPage(),
    'nav.gotoPage': () => {
      const v = prompt('Go to page:', String(pdf.state.page));
      const n = Number(v);
      if (v?.trim() && Number.isInteger(n)) void pdf.goToPage(n); // Cancel leaves the page alone
    },
    'nav.scrollDown': () => pdf.scrollBy(window.innerHeight * 0.9),
    'nav.scrollUp': () => pdf.scrollBy(-window.innerHeight * 0.9),
    'nav.lineDown': () => pdf.scrollBy(120),
    'nav.lineUp': () => pdf.scrollBy(-120),

    // View
    'view.zoomIn': () => pdf.zoomIn(),
    'view.zoomOut': () => pdf.zoomOut(),
    'view.fitWidth': () => pdf.setFit('width'),
    'view.fitPage': () => pdf.setFit('page'),
    'view.fitHeight': () => pdf.setFit('height'),
    // Edge-style single button: fit width ⇄ fit whole page.
    'view.toggleFit': () => pdf.setFit(pdf.state.fit === 'width' ? 'page' : 'width'),
    'view.actualSize': () => pdf.actualSize(),
    'view.rotateCW': () => pdf.rotate(90),
    'view.rotateCCW': () => pdf.rotate(-90),
    'view.cycleLayout': () => pdf.cycleLayout(),
    'view.presentation': () => togglePresentation(),
    'view.toggleSidebar': () => toggleSetting('viewing.sidebar.visible'),
    'view.toggleToolbar': () => toggleSetting('ui.toolbarVisible'),
    'view.distractionFree': () => toggleSetting('ui.distractionFree'),

    // Dark mode
    'dark.toggle': () => dark.toggle(),
    'dark.panel': () => display.toggle(),
    'dark.brightnessUp': () => dark.nudgeBrightness(0.1),
    'dark.brightnessDown': () => dark.nudgeBrightness(-0.1),

    // Annotation
    'annot.toggleMode': () => annot.toggleMode(),
    'annot.highlight': () => annot.setTool('highlight'),
    'annot.underline': () => annot.setTool('underline'),
    'annot.strike': () => annot.setTool('strike'),
    'annot.pen': () => annot.setTool('pen'),
    'annot.rectangle': () => annot.setTool('rectangle'),
    'annot.ellipse': () => annot.setTool('ellipse'),
    'annot.arrow': () => annot.setTool('arrow'),
    'annot.note': () => annot.setTool('note'),
    'annot.textbox': () => annot.setTool('textbox'),
    'annot.stamp': () => annot.loadStamp(),
    'annot.eraser': () => annot.setTool('eraser'),
    'annot.clearAll': () => annot.clearAll(),
    'annot.clearPage': () => annot.clearPage(),
    'annot.clearView': () => annot.clearInView(),
    'annot.undo': () => annot.undo(),
    'annot.redo': () => annot.redo(),
    'annot.export': () => annot.exportPdf(),
    'file.print': () => void printDocument(pdf, annot, toast),
    'file.copyUrl': () => void copyCurrentUrl(),
    // Download: with annotations there's a choice (with / without); without
    // any, the original file downloads straight away.
    'file.download': () => {
      if (!pdf.getDocument()) return;
      if (annot.count() > 0) toolbar.openDownloadMenu();
      else void annot.downloadOriginal();
    },
    'file.downloadOriginal': () => void annot.downloadOriginal(),

    // Search
    'search.open': () => search.show(window.getSelection()?.toString().trim() || ''),
    'search.openSlash': () => search.show(),
    'search.next': () => search.next(),
    'search.prev': () => search.prev(),

    // TTS
    'tts.playPause': () => tts.playPause(),
    'tts.stop': () => tts.stop(),
    'tts.nextSentence': () => tts.nextSentence(),
    'tts.prevSentence': () => tts.prevSentence(),
    'tts.speedUp': () => tts.speedUp(),
    'tts.speedDown': () => tts.speedDown(),
    'tts.readFromCursor': () => tts.readFromCursor(),

    // General
    'app.commandPalette': () => palette.toggle(),
    'app.settings': () => settingsDrawer.toggle(),
    'app.help': () => palette.show(),
    // Esc rolls the topmost sub-toolbar back to the main toolbar (fields like
    // the search box and the palette handle their own Esc first).
    'app.escape': () => {
      if (isPreparingPrint()) return cancelPrint();
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName))) return;
      if (settingsDrawer.isOpen()) return settingsDrawer.close();
      const top = dock().top();
      if (top === 'display') display.close();
      else if (top === 'search') search.close();
      else if (top === 'tts') tts.close();
      else if (top === 'annot' && annot.isActive()) annot.toggleMode();
    },

  });
}

async function toggleSetting(path: string) {
  await settings.set(path, !settings.get<boolean>(path));
}

function togglePresentation() {
  setFullscreen(!isFullscreen());
}

const RAW_SCHEME_RE = /^(?:https?|file|blob|data):/i;
const ENCODED_SCHEME_RE = /^(?:https?|file|blob|data)%3A/i;

interface ResolvedFile {
  url: string;
  initialPage?: number;
}

function resolveFileParam(): ResolvedFile | null {
  const search = location.search;
  const match = search.match(/^\?file=([\s\S]*)$/);
  if (!match) return null;
  const raw = match[1];
  if (!raw) return null;

  let url: string;
  if (RAW_SCHEME_RE.test(raw)) {
    // Unencoded redirect from declarativeNetRequest: preserve &, +, and %XX intact.
    url = raw;
  } else if (ENCODED_SCHEME_RE.test(raw)) {
    // Encoded by viewerUrl(): stop before any extra extension query param if present.
    const amp = raw.indexOf('&');
    const encoded = amp === -1 ? raw : raw.slice(0, amp);
    try {
      url = decodeURIComponent(encoded);
    } catch {
      url = encoded;
    }
  } else {
    const p = new URLSearchParams(search).get('file');
    if (!p) return null;
    try {
      url = decodeURIComponent(p);
    } catch {
      url = p;
    }
  }

  if (/^file:/i.test(url)) url = normalizeFileUrl(url);

  let initialPage: number | undefined;
  const hashIdx = url.indexOf('#');
  const hashSource = location.hash || (hashIdx >= 0 ? url.slice(hashIdx) : '');
  if (hashSource) {
    const pageMatch = hashSource.match(/(?:^|[#&])page=(\d+)/i);
    if (pageMatch) initialPage = Number(pageMatch[1]);
  }

  return { url, initialPage };
}

/** Windows paths pasted or passed in odd forms: backslashes, `file://C:/…`. */
function normalizeFileUrl(url: string): string {
  return url.replace(/\\/g, '/').replace(/^file:\/*([a-z]:)/i, 'file:///$1');
}

/** Per-document view state (page + zoom), restored on reopen when enabled. */
const viewKey = (fp: string) => `sobelpdf.view.${fp}`;
let viewSaver: (() => void) | null = null;

function filenameFromUrl(url: string): string {
  if (url.startsWith('blob:') || url.startsWith('data:')) return '';
  try {
    const seg = new URL(url, location.href).pathname.split('/').pop() ?? '';
    return decodeURIComponent(seg);
  } catch {
    return '';
  }
}

async function openDocument(
  pdf: PDFViewer,
  annot: AnnotationManager,
  url: string,
  displayName?: string,
  initialPage?: number,
  local?: { file?: File | null; handle?: FileSystemFileHandle | null },
): Promise<void> {
  const loadWrap = document.getElementById('loading');
  const loadBar = loadWrap?.querySelector<HTMLElement>('.load-progress');
  const loadFill = loadWrap?.querySelector<HTMLElement>('.load-progress-fill');
  const loadPill = loadWrap?.querySelector<HTMLElement>('.load-pill');
  if (loadWrap && loadBar && loadFill && loadPill) {
    loadWrap.hidden = false;
    loadBar.classList.add('is-indeterminate');
    loadFill.style.width = '';
    loadPill.textContent = 'Loading PDF…';
  }

  try {
    await pdf.load(
      url,
      async (fp) => {
        // Drive sync: pull this document's annotations and page first (briefly).
        await syncEngine?.beforeOpen(fp);
        const saved = await platform.local.get<{ page?: number; fit?: FitMode; scale?: number }>(viewKey(fp));
        if (saved) {
          if (settings.get<boolean>('general.rememberLastPage') && saved.page) pdf.state.page = saved.page;
          if (settings.get<boolean>('general.restoreZoom') && saved.fit) {
            pdf.state.fit = saved.fit;
            if (saved.fit === 'actual' && saved.scale) pdf.state.scale = saved.scale;
          }
        }
        if (initialPage && initialPage >= 1) pdf.state.page = initialPage;
      },
      (loaded, total) => {
        if (!loadBar || !loadFill || !loadPill) return;
        if (total > 0) {
          const pct = Math.min(100, Math.round((loaded / total) * 100));
          loadBar.classList.remove('is-indeterminate');
          loadFill.style.width = `${pct}%`;
          loadPill.textContent = `Loading PDF… ${pct}%`;
        } else if (loaded > 0) {
          const mb = (loaded / (1024 * 1024)).toFixed(1);
          loadPill.textContent = `Loading PDF… ${mb} MB`;
        }
      },
    );
    await annot.load();
    syncEngine?.attach({ fp: pdf.fingerprint(), annots: () => annot.getAll(), apply: (a) => annot.applyRemote(a as never) });
    annot.fileName = displayName ?? filenameFromUrl(url);
    void pdf.getTitle(displayName ?? filenameFromUrl(url)).then((title) => {
      document.title = title ? `${title} — sobelpdf` : 'sobelpdf';
      void recordRecent(pdf, displayName ?? (filenameFromUrl(url) || title), url, local);
      noteForSync(pdf, displayName ?? (filenameFromUrl(url) || title), url);
    });
  } finally {
    if (loadWrap) loadWrap.hidden = true;
  }

  // Remember where the reader is (debounced) for next time.
  if (!viewSaver) {
    let t: number | undefined;
    const save = () => {
      clearTimeout(t);
      t = undefined;
      if (!pdf.getDocument()) return;
      const { page, fit, scale } = pdf.state;
      void platform.local.set({ [viewKey(pdf.fingerprint())]: { page, fit, scale } });
      void syncEngine?.noteView(pdf.fingerprint());
      void touchRecent(pdf.fingerprint(), { page, pageCount: pdf.state.pageCount, openedAt: Date.now() });
    };
    viewSaver = () => {
      clearTimeout(t);
      t = window.setTimeout(save, 800);
    };
    pdf.onChange(viewSaver);
    // Closing / reloading / switching away within the debounce still saves.
    const flush = () => {
      if (t !== undefined) save();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }
}

interface ErrorAction { label: string; run: () => void }

function hideError(): void {
  const el = document.getElementById('error');
  if (el) el.hidden = true;
}

/**
 * Show the error banner. `actions` replace the default "Open original URL"
 * button; pass `prefix = false` when `msg` is already a full sentence.
 */
function showError(msg: string, actions?: ErrorAction[], prefix = true) {
  const el = document.getElementById('error')!;
  el.hidden = false;
  el.replaceChildren();

  const text = document.createElement('span');
  const isNonPdf = /InvalidPDFException|UnexpectedResponseException|MissingPDFException/i.test(msg);
  // Web app: most websites don't let other sites read their files (CORS), and
  // the browser reports that only as a failed fetch. Say what to do instead.
  const blockedByHost =
    platform.kind === 'web' && prefix && !actions && /Failed to fetch|NetworkError/i.test(msg) &&
    !!currentFileUrl && /^https?:/i.test(currentFileUrl) && new URL(currentFileUrl).origin !== location.origin;
  if (blockedByHost) {
    text.textContent = `${new URL(currentFileUrl!).hostname} doesn't let other websites open its PDFs. ` +
      'Open it there and download it, then open the downloaded file here. (The Chrome extension can open it directly.)';
    actions = [
      { label: 'Open original', run: () => void window.open(currentFileUrl!, '_blank', 'noopener') },
      { label: 'Open a file', run: () => commands.dispatch('app.openFile') },
    ];
    prefix = false;
  } else {
    text.textContent = !prefix
      ? msg
      : isNonPdf
        ? `Could not open PDF: ${msg} (The server may have returned an HTML page, login wall, or security check.)`
        : `Could not open PDF: ${msg}`;
  }
  el.appendChild(text);

  const list: ErrorAction[] =
    actions ??
    (currentFileUrl && /^(?:https?|file):/i.test(currentFileUrl)
      ? [{
          label: 'Open original URL',
          run: () =>
            platform.kind === 'extension'
              ? void platform.message({ type: 'open-original-bypass', url: currentFileUrl })
              : void window.open(currentFileUrl!, '_blank', 'noopener'),
        }]
      : []);
  for (const a of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'error-banner-btn';
    btn.textContent = a.label;
    btn.addEventListener('click', a.run);
    el.appendChild(btn);
  }
}

async function copyCurrentUrl(): Promise<void> {
  if (!currentFileUrl) {
    toast('Open a PDF first');
    return;
  }
  if (currentFileUrl.startsWith('blob:') || currentFileUrl.startsWith('data:')) {
    toast('Dropped local file has no shareable URL');
    return;
  }
  try {
    await navigator.clipboard.writeText(currentFileUrl);
    toast('Copied PDF link ✓');
  } catch {
    toast('Could not copy link');
  }
}

/** One message at a time, above the toolbar; fades in and out (ui/motion.ts). */
function toast(msg: string) {
  document.querySelectorAll('.lumen-toast:not(.is-leaving)').forEach((t) => dismiss(t));
  const t = document.createElement('div');
  t.className = 'lumen-toast';
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => dismiss(t), Math.min(4000, 1400 + msg.length * 30));
}

void main();
