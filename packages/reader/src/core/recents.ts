/**
 * recents.ts — Recently opened documents, for the home screen.
 *
 * Kept in its own IndexedDB database (available in the extension and the web
 * app alike) because it stores things the JSON key/value settings store can't:
 *  - `items`: one record per document (fingerprint) — name, where it came from,
 *    last page, page count, when it was opened, a small JPEG thumbnail;
 *  - `files`: how to reopen a local file without asking again — a
 *    FileSystemFileHandle where the browser supports it, otherwise a copy of
 *    the file (only up to MAX_COPY_BYTES; bigger files must be picked again).
 *
 * With Drive sync on (sync/engine.ts), documents read on other devices are
 * added here too, and a PDF only Drive has is downloaded when opened.
 *
 * Turning off Settings → General → "Show
 * recent files" stops recording; "Clear" on the home screen deletes it all.
 */

/** 'drive': synced from another device; only Google Drive has the file (driveId). */
export type RecentSource = 'url' | 'handle' | 'copy' | 'none' | 'drive';

export interface RecentItem {
  fp: string;
  name: string;
  /** http(s) / file URL to reopen from (source 'url'). */
  url?: string;
  source: RecentSource;
  page: number;
  pageCount: number;
  openedAt: number;
  thumb?: string;
  /** Drive file id of the PDF, when Drive sync uploaded it (sync/engine.ts). */
  driveId?: string;
}

const DB = 'sobelpdf-recents';
const MAX_ITEMS = 24;
const MAX_COPY_BYTES = 60 * 1024 * 1024;

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((res, rej) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('items', { keyPath: 'fp' });
      req.result.createObjectStore('files');
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  }));
}

function run<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest | void): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((res, rej) => {
        const t = d.transaction(stores, mode);
        const req = fn(t);
        t.oncomplete = () => res((req ? req.result : undefined) as T);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      }),
  );
}

/** Newest first. */
export async function listRecents(): Promise<RecentItem[]> {
  try {
    const all = await run<RecentItem[]>(['items'], 'readonly', (t) => t.objectStore('items').getAll());
    return all.sort((a, b) => b.openedAt - a.openedAt);
  } catch {
    return [];
  }
}

export async function getRecent(fp: string): Promise<RecentItem | undefined> {
  return run<RecentItem | undefined>(['items'], 'readonly', (t) => t.objectStore('items').get(fp)).catch(() => undefined);
}

/** Add or update a document; trims the list to MAX_ITEMS. */
export async function putRecent(item: RecentItem, file?: File | FileSystemFileHandle | null): Promise<void> {
  try {
    let source = item.source;
    let payload: Blob | FileSystemFileHandle | null = null;
    if (file && 'kind' in file && file.kind === 'file') {
      payload = file;
      source = 'handle';
    } else if (file instanceof Blob && file.size <= MAX_COPY_BYTES) {
      payload = file;
      source = 'copy';
    }
    const rec = { ...item, source };
    await run(['items', 'files'], 'readwrite', (t) => {
      t.objectStore('items').put(rec);
      if (payload) t.objectStore('files').put(payload, item.fp);
    });
    const all = await listRecents();
    for (const old of all.slice(MAX_ITEMS)) await removeRecent(old.fp);
  } catch {
    // Private windows / storage blocked: recents are a convenience only.
  }
}

/** Update a few fields (page, thumbnail…) of an existing record. */
export async function touchRecent(fp: string, patch: Partial<RecentItem>): Promise<void> {
  // Read and write in one transaction: this runs from `pagehide`, and a second
  // transaction started after the first completes may never run once the page unloads.
  await run(['items'], 'readwrite', (t) => {
    const items = t.objectStore('items');
    const req = items.get(fp);
    req.onsuccess = () => {
      if (req.result) items.put({ ...req.result, ...patch });
      t.commit?.(); // see platform idbStore: survive pagehide
    };
  }).catch(() => {});
}

export async function removeRecent(fp: string): Promise<void> {
  await run(['items', 'files'], 'readwrite', (t) => {
    t.objectStore('items').delete(fp);
    t.objectStore('files').delete(fp);
  }).catch(() => {});
}

export async function clearRecents(): Promise<void> {
  await run(['items', 'files'], 'readwrite', (t) => {
    t.objectStore('items').clear();
    t.objectStore('files').clear();
  }).catch(() => {});
}

/**
 * Hand a picked/dropped file to the next page load. Every document opens as a
 * fresh page (so Back returns to the home screen, and no reader state leaks
 * between documents); a File can't survive the navigation, so it waits here.
 */
export async function stashPending(file: File, handle?: FileSystemFileHandle | null): Promise<string> {
  const id = Math.random().toString(36).slice(2, 10);
  await run(['files'], 'readwrite', (t) => t.objectStore('files').put({ file, handle: handle ?? null }, `pending:${id}`));
  return id;
}

export async function takePending(id: string): Promise<{ file: File; handle: FileSystemFileHandle | null } | null> {
  const key = `pending:${id}`;
  const v = await run<{ file: File; handle: FileSystemFileHandle | null } | undefined>(['files'], 'readonly', (t) =>
    t.objectStore('files').get(key),
  ).catch(() => undefined);
  if (v) await run(['files'], 'readwrite', (t) => t.objectStore('files').delete(key)).catch(() => {});
  return v ?? null;
}

/** Ask for read access to a stored file handle now, while a click is in progress. */
export async function grantRecentAccess(fp: string): Promise<boolean> {
  return (await loadRecentFile(fp)) !== null;
}

/**
 * The stored file for a local document, ready to open: re-asks for read
 * permission on a file handle (must run inside a click). Null when the file is
 * gone, permission was refused, or nothing was stored.
 */
export async function loadRecentFile(fp: string): Promise<File | null> {
  const stored = await run<Blob | FileSystemFileHandle | undefined>(['files'], 'readonly', (t) =>
    t.objectStore('files').get(fp),
  ).catch(() => undefined);
  if (!stored) return null;
  if (stored instanceof Blob) return stored instanceof File ? stored : new File([stored], 'document.pdf');
  try {
    const h = stored as FileSystemFileHandle & {
      queryPermission?: (d: { mode: string }) => Promise<PermissionState>;
      requestPermission?: (d: { mode: string }) => Promise<PermissionState>;
    };
    let perm = (await h.queryPermission?.({ mode: 'read' })) ?? 'granted';
    if (perm !== 'granted') perm = (await h.requestPermission?.({ mode: 'read' })) ?? 'denied';
    if (perm !== 'granted') return null;
    return await h.getFile();
  } catch {
    return null; // moved or deleted since
  }
}
