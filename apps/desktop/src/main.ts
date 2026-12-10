/**
 * main.ts — Electron main process for the sobelpdf desktop app (Windows, macOS, Linux).
 *
 * The window shows the web app build (apps/web/dist, packed as `web/`) through a
 * private `app://sobelpdf/` scheme rather than file://, so the reader gets a real
 * origin: IndexedDB storage, ES module workers, and cross-origin isolation
 * (COOP/COEP headers below) for the multi-threaded AI voice.
 *
 * PDFs handed over by the OS (double-click / "Open with" / drag onto the dock
 * icon, or a path on the command line) open as `?file=app://sobelpdf/__file/<path>`:
 * the same `?file=` URL flow as the web app, so recents and "Continue reading"
 * work unchanged. That route serves only existing *.pdf files.
 *
 * One instance: a second launch passes its file to the running window.
 * External links open in the system browser; the window never navigates away.
 *
 * Google sign-in for Drive sync runs here (auth.ts), reached from the page only
 * through the `auth:*` IPC calls that preload.ts exposes as sobelDesktop.auth.
 */
import { app, BrowserWindow, ipcMain, Menu, net, protocol, shell } from 'electron';
import * as auth from './auth';
import { existsSync, statSync } from 'node:fs';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ORIGIN = 'app://sobelpdf';
// Packaged: web/ inside the app (electron-builder.yml). From source: the web build.
const WEB_ROOT = app.isPackaged ? join(__dirname, '..', 'web') : resolve(__dirname, '..', '..', 'web', 'dist');
const FILE_ROUTE = '/__file/';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

/** Same policy as the hosted web app (sobelpdf-chrome-extension/vercel.json). */
const SECURITY_HEADERS: Record<string, string> = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' https: blob: data:; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.icc': 'application/vnd.iccprofile',
  '.onnx': 'application/octet-stream', '.bin': 'application/octet-stream',
};

async function serveFile(path: string): Promise<Response> {
  const res = await net.fetch(pathToFileURL(path).href);
  const headers = new Headers(SECURITY_HEADERS);
  headers.set('Content-Type', TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream');
  const len = res.headers.get('Content-Length');
  if (len) headers.set('Content-Length', len);
  return new Response(res.body, { status: res.status, headers });
}

const notFound = () => new Response('Not found', { status: 404, headers: SECURITY_HEADERS });

function handleApp(request: Request): Promise<Response> | Response {
  const url = new URL(request.url);
  if (url.host !== 'sobelpdf') return notFound();
  const path = decodeURIComponent(url.pathname);
  if (path.startsWith(FILE_ROUTE)) {
    const file = path.slice(FILE_ROUTE.length);
    if (!isPdf(file)) return notFound();
    return serveFile(file);
  }
  const target = normalize(join(WEB_ROOT, path === '/' ? 'index.html' : path));
  if (!target.startsWith(WEB_ROOT + sep) || !existsSync(target) || statSync(target).isDirectory()) return notFound();
  return serveFile(target);
}

function isPdf(p: string): boolean {
  try {
    return extname(p).toLowerCase() === '.pdf' && statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The reader URL for a local PDF (or the home screen). */
function readerUrl(file?: string): string {
  if (!file) return `${ORIGIN}/`;
  const src = `${ORIGIN}${FILE_ROUTE}${encodeURIComponent(file).replace(/%2F/g, '/')}`;
  return `${ORIGIN}/?file=${encodeURIComponent(src)}&name=${encodeURIComponent(basename(file))}`;
}

/** First *.pdf among command-line arguments: paths (resolved against the launch
 *  folder) or file:// URLs (Linux file managers pass those for `Exec=… %U`). */
function pdfFromArgs(argv: string[], cwd = process.cwd()): string | undefined {
  for (const a of argv.slice(1)) {
    if (a.startsWith('-')) continue;
    let p: string;
    try {
      p = /^file:/i.test(a) ? fileURLToPath(a) : resolve(cwd, a);
    } catch {
      continue;
    }
    if (isPdf(p)) return p;
  }
  return undefined;
}

let win: BrowserWindow | null = null;
let pendingFile: string | undefined = pdfFromArgs(process.argv);

function openFile(file: string): void {
  if (!win) {
    pendingFile = file;
    return;
  }
  void win.loadURL(readerUrl(file));
  if (win.isMinimized()) win.restore();
  win.focus();
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 420,
    minHeight: 480,
    show: false,
    backgroundColor: '#1a1c22',
    autoHideMenuBar: true,
    title: 'sobelpdf',
    icon: process.platform === 'linux' ? join(__dirname, '..', 'build', 'icon.png') : undefined,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => (win = null));

  // Links to the web open in the browser; the window itself stays on the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(`${ORIGIN}/`)) return;
    e.preventDefault();
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  });

  void win.loadURL(readerUrl(pendingFile));
  pendingFile = undefined;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    const file = pdfFromArgs(argv, cwd);
    if (file) openFile(file);
    else if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  // macOS: Finder "Open with" and drops on the dock icon (may arrive before ready).
  app.on('open-file', (e, path) => {
    e.preventDefault();
    if (isPdf(path)) openFile(path);
  });

  app.whenReady().then(() => {
    protocol.handle('app', handleApp);
    // Only the app's own page may use sign-in.
    const fromApp = (e: Electron.IpcMainInvokeEvent) => e.senderFrame?.url.startsWith(`${ORIGIN}/`) === true;
    ipcMain.on('auth:configured', (e) => {
      e.returnValue = e.senderFrame?.url.startsWith(`${ORIGIN}/`) === true && auth.authConfigured();
    });
    ipcMain.handle('auth:signIn', async (e) => {
      if (!fromApp(e)) throw new Error('denied');
      await auth.signIn();
      win?.show();
      win?.focus();
    });
    ipcMain.handle('auth:token', (e, force: boolean) => (fromApp(e) ? auth.getToken(!!force) : null));
    ipcMain.handle('auth:signedIn', (e) => fromApp(e) && auth.signedIn());
    ipcMain.handle('auth:signOut', (e) => (fromApp(e) ? auth.signOut() : undefined));
    // Windows/Linux: no menu bar (the reader has its own toolbar, palette and
    // shortcuts). macOS keeps the standard app menu for Quit, Copy/Paste, Hide.
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
    createWindow();
    app.on('activate', () => {
      if (!win) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
