/**
 * platform/index.ts — The one place that knows where sobelpdf is running.
 *
 * The reader (core/, ui/, viewer/) is shared by every shell: the Chrome
 * extension, the web app / PWA, and later the Android and desktop apps. Anything
 * that differs between them goes through this module:
 *  - key/value storage (`local`, optional `sync`) with change events from other
 *    tabs / contexts. Same keys and value shapes everywhere (formats are frozen);
 *  - URLs of bundled assets (pdf.js cmaps and fonts);
 *  - messages to the extension's service worker (no-ops elsewhere).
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
  };
}

const isExtension = typeof chrome !== 'undefined' && !!chrome.runtime?.id && !!chrome.storage?.local;

/** The platform this bundle is running on. */
export const platform: Platform = isExtension ? extensionPlatform() : webPlatform();
