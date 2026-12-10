/**
 * platform/index.ts — The one place that knows where sobelpdf is running.
 *
 * The reader (core/, ui/, viewer/) is shared by every shell: the Chrome
 * extension, the web app / PWA, and later the Android and desktop apps. Anything
 * that differs between them goes through this module:
 *  - key/value storage (`local`, optional `sync`) with change events from other
 *    tabs / contexts. Same keys and value shapes everywhere (formats are frozen);
 *  - URLs of bundled assets (pdf.js cmaps and fonts);
 *  - messages to the extension's service worker (no-ops elsewhere);
 *  - native save / print of a PDF where the browser ones don't work (`files`,
 *    the Android app: its WebView ignores <a download> blobs and window.print());
 *  - full screen (`isFullscreen` / `setFullscreen`): the Fullscreen API, except
 *    in the Android app, whose WebView host closes it at once; there the system
 *    bars are hidden natively instead;
 *  - whether local file:// PDFs can be opened (`fileAccess`, the extension: a
 *    store install starts with "Allow access to file URLs" off);
 *  - Google sign-in for Drive sync (`auth`): the web flow (sync/authWeb.ts) in
 *    browsers, native flows in the Android app, desktop app and extension
 *    (sync/authNative.ts).
 *
 * Extension: chrome.storage + chrome.runtime. Web: IndexedDB (no size limit
 * worth worrying about, like `unlimitedStorage`) and a BroadcastChannel so
 * other open tabs see changes, as chrome.storage.onChanged does.
 */

export type ChangeListener = (key: string, newValue: unknown) => void;

export interface KeyValueStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(entries: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
  /** Changes made in OTHER contexts (and, for the extension, this one too). */
  onChanged(fn: ChangeListener): void;
}

export interface Platform {
  kind: 'extension' | 'web';
  local: KeyValueStore;
  /** Browser-account sync, when the shell has it (extension only). */
  sync: KeyValueStore | null;
  /** Absolute URL of a bundled static asset, e.g. assetUrl('pdfjs/cmaps/'). */
  assetUrl(path: string): string;
  /** Send a message to the extension's service worker; resolves undefined elsewhere. */
  message<T = unknown>(msg: Record<string, unknown>): Promise<T | undefined>;
  /** Native file actions (Android app); null where the browser's own work. */
  files: NativeFiles | null;
  /** Extension only: the "Allow access to file URLs" switch; null elsewhere. */
  fileAccess: FileAccess | null;
  /** Google sign-in for Drive sync (sync/); null where this shell has none yet. */
  auth: CloudAuth | null;
}

export interface CloudAccount {
  email: string;
  name: string;
}

export interface CloudAuth {
  /** Start signing in (may leave the page and come back). */
  signIn(): Promise<void>;
  /** Finish a sign-in this page load returned from; true when it handled one. */
  completeSignIn?(): Promise<boolean>;
  signOut(): Promise<void>;
  /** The signed-in account, or null. */
  account(): Promise<CloudAccount | null>;
  /** A Drive access token; null when signed out. `force` skips the cache. */
  token(force?: boolean): Promise<string | null>;
}

export interface FileAccess {
  allowed(): Promise<boolean>;
  /** Open the browser page where the user can turn it on. */
  openSettings(): void;
}

export interface NativeFiles {
  /** Save under Downloads. 'downloads' = saved there; 'shared' = the share sheet
   *  opened instead (older Android). Rejects on failure. */
  save(bytes: Uint8Array, name: string): Promise<'downloads' | 'shared'>;
  /** Open the system print dialog for this PDF. */
  print(bytes: Uint8Array, name: string): Promise<void>;
}

// ---- Extension ----------------------------------------------------------------

function chromeStore(area: chrome.storage.StorageArea, name: 'local' | 'sync'): KeyValueStore {
  return {
    get: (key) => new Promise((res) => area.get(key, (r) => res(r?.[key]))),
    set: (entries) => new Promise((res) => area.set(entries, () => res())),
    remove: (key) => new Promise((res) => area.remove(key, () => res())),
    onChanged: (fn) =>
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== name) return;
        for (const [k, c] of Object.entries(changes)) fn(k, c.newValue);
      }),
  };
}

function extensionPlatform(): Platform {
  return {
    kind: 'extension',
    local: chromeStore(chrome.storage.local, 'local'),
    sync: chrome.storage.sync ? chromeStore(chrome.storage.sync, 'sync') : null,
    assetUrl: (p) => chrome.runtime.getURL(p),
    message: (msg) => chrome.runtime.sendMessage(msg).catch(() => undefined),
    files: null,
    fileAccess: {
      allowed: () => chrome.extension.isAllowedFileSchemeAccess().catch(() => true),
      openSettings: () => void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }),
    },
    auth: extensionAuth(),
  };
}

// ---- Web (PWA, and the base for Android / desktop shells) ----------------------

const DB_NAME = 'sobelpdf';
const STORE = 'kv';

function openDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

function idbStore(): KeyValueStore {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = () => (dbp ??= openDb());
  const tx = async <T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest | void): Promise<T> => {
    const d = await db();
    return new Promise<T>((res, rej) => {
      const t = d.transaction(STORE, mode);
      const req = run(t.objectStore(STORE));
      // Commit now rather than when the event loop idles: writes made from
      // `pagehide` (closing or reloading the tab) are otherwise dropped.
      if (mode === 'readwrite') t.commit?.();
      t.oncomplete = () => res((req ? req.result : undefined) as T);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  };
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sobelpdf-kv') : null;
  const listeners = new Set<ChangeListener>();
  channel?.addEventListener('message', (e) => {
    const { key, value } = e.data ?? {};
    if (typeof key === 'string') listeners.forEach((fn) => fn(key, value));
  });
  return {
    get: (key) => tx('readonly', (s) => s.get(key)),
    async set(entries) {
      // structuredClone strips class instances / proxies the same way chrome.storage's JSON does.
      const plain = JSON.parse(JSON.stringify(entries)) as Record<string, unknown>;
      await tx('readwrite', (s) => {
        for (const [k, v] of Object.entries(plain)) s.put(v, k);
      });
      for (const [k, v] of Object.entries(plain)) channel?.postMessage({ key: k, value: v });
    },
    async remove(key) {
      await tx('readwrite', (s) => s.delete(key));
      channel?.postMessage({ key, value: undefined });
    },
    onChanged: (fn) => void listeners.add(fn),
  };
}

function webPlatform(): Platform {
  // Assets are emitted next to the app (vite `base` is relative), so resolve
  // them against the page's own folder: works at /app/, at /, and in shells.
  const base = new URL('./', document.baseURI).href;
  return {
    kind: 'web',
    local: idbStore(),
    sync: null,
    assetUrl: (p) => new URL(p, base).href,
    message: async () => undefined,
    files: androidFiles(),
    fileAccess: null,
    auth: shellAuth(),
  };
}

// ---- Android app (apps/android MainActivity → window.SobelNative) -----------------

interface AndroidBridge {
  setImmersive?(on: boolean): void;
  fileBegin(): string;
  fileChunk(id: string, base64: string): boolean;
  fileSave(id: string, name: string): string;
  filePrint(id: string, title: string): boolean;
}

function androidFiles(): NativeFiles | null {
  const bridge = (globalThis as { SobelNative?: Partial<AndroidBridge> }).SobelNative;
  if (!bridge?.fileBegin) return null;
  const b = bridge as AndroidBridge;
  // A JavascriptInterface takes strings only: send the bytes as base64 in 1 MB
  // pieces (one huge string would need several copies of the file in memory).
  const upload = async (bytes: Uint8Array): Promise<string> => {
    const id = b.fileBegin();
    if (!id) throw new Error('Could not create the file');
    const CHUNK = 1 << 20;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const url: string = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.onerror = () => rej(r.error);
        r.readAsDataURL(new Blob([bytes.subarray(i, i + CHUNK) as BlobPart]));
      });
      if (!b.fileChunk(id, url.slice(url.indexOf(',') + 1))) throw new Error('Could not write the file');
    }
    return id;
  };
  return {
    async save(bytes, name) {
      const where = b.fileSave(await upload(bytes), name);
      if (where !== 'downloads' && where !== 'shared') throw new Error('Could not save the file');
      return where;
    },
    async print(bytes, name) {
      if (!b.filePrint(await upload(bytes), name)) throw new Error('Could not print');
    },
  };
}

// ---- Full screen ------------------------------------------------------------------

let nativeFullscreen = false;
const immersive = () => (globalThis as { SobelNative?: Partial<AndroidBridge> }).SobelNative?.setImmersive;

export function isFullscreen(): boolean {
  return immersive() ? nativeFullscreen : !!document.fullscreenElement;
}

/** Enter or leave full screen. Listeners hear `fullscreenchange` on document either way. */
export function setFullscreen(on: boolean): void {
  const native = immersive();
  if (native) {
    if (on === nativeFullscreen) return;
    nativeFullscreen = on;
    native.call((globalThis as { SobelNative?: AndroidBridge }).SobelNative, on);
    document.dispatchEvent(new Event('fullscreenchange'));
  } else if (on && !document.fullscreenElement) {
    void document.documentElement.requestFullscreen().catch(() => {});
  } else if (!on && document.fullscreenElement) {
    void document.exitFullscreen();
  }
}

import { webAuth } from '../sync/authWeb';
import { androidAuth, desktopAuth, extensionAuth } from '../sync/authNative';

/**
 * Google sign-in for the web-based shells: Google refuses its sign-in page in
 * embedded WebViews (Android) and the desktop app isn't on the website's
 * origin, so each has its own native flow; real browsers use the web flow.
 */
function shellAuth(): CloudAuth | null {
  const g = globalThis as {
    SobelNative?: { authorize?: (id: string, interactive: boolean) => void };
    sobelDesktop?: { auth?: Parameters<typeof desktopAuth>[0] };
  };
  if (g.SobelNative) return g.SobelNative.authorize ? androidAuth(g.SobelNative as { authorize: (id: string, i: boolean) => void }) : null;
  if (g.sobelDesktop) return g.sobelDesktop.auth?.configured ? desktopAuth(g.sobelDesktop.auth) : null;
  return webAuth();
}

const isExtension = typeof chrome !== 'undefined' && !!chrome.runtime?.id && !!chrome.storage?.local;

/** The platform this bundle is running on. */
export const platform: Platform = isExtension ? extensionPlatform() : webPlatform();
