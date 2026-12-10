/**
 * sync/engine.ts — Keeps this device and the user's Google Drive in step.
 *
 * Opt-in (Settings → Sync & account). Once signed in, it syncs:
 *  - settings (minus device-only ones, DEVICE_ONLY) → appData `settings.json`;
 *  - per document → appData `doc-<fingerprint>.json`: annotations (with edit
 *    times and tombstones), reading position, name, page count, thumbnail,
 *    link (for PDFs opened from the web) and the Drive id of the PDF;
 *  - the PDF itself, for files opened from this device, into the visible
 *    "sobelpdf" Drive folder (Settings toggle, up to MAX_PDF_UPLOAD).
 *
 * When:
 *  - a document opening waits (briefly) for its file to be pulled and merged
 *    first (`beforeOpen`), so the reader opens with the latest annotations and
 *    page;
 *  - local edits are noted (`noteAnnots`, `noteView`, `noteInfo`, settings
 *    subscription) and pushed after a few idle seconds;
 *  - everything is pulled on start, when the page becomes visible again, when
 *    the network comes back, and every few minutes. Documents synced from other
 *    devices appear in Recent on the home screen (core/recents.ts, source
 *    'drive' when only Drive has the file).
 *
 * The rules for combining both sides live in sync/merge.ts. This module keeps
 * the bookkeeping per document (base snapshot, edit times, Drive ids, dirty)
 * in its own IndexedDB database `sobelpdf-sync`, and never changes the stored
 * annotation, view or settings formats. All Drive work runs one job at a time.
 */

import { platform, type CloudAccount, type CloudAuth } from '../platform';
import { settings } from '../core/settings';
import { getRecent, putRecent, touchRecent } from '../core/recents';
import { ANNOT_FORMAT_VERSION } from '../viewer/annotations';
import { Drive, OfflineError, SignedOutError, type DriveFile } from './drive';
import { flatten, mergeAnnots, mergeSettings, type Item } from './merge';
import { MAX_PDF_UPLOAD } from './config';

export type SyncStatus = 'off' | 'signed-out' | 'idle' | 'syncing' | 'offline' | 'error';

/** Settings that describe this device or this window, never synced. */
const DEVICE_ONLY = ['meta', 'sync', 'general.enabled', 'viewing.sidebar', 'tts.device', 'tts.cpuCheck', 'tts.gpuUnusable', 'ui.distractionFree'];
const isDeviceOnly = (p: string) => DEVICE_ONLY.some((d) => p === d || p.startsWith(d + '.'));

/** Same keys as viewer/annotations.ts and viewer/viewer.ts (frozen formats). */
const annotKey = (fp: string) => `sobelpdf.annotations.${fp}`;
const viewKey = (fp: string) => `sobelpdf.view.${fp}`;
const docName = (fp: string) => `doc-${fp}.json`;
const SETTINGS_FILE = 'settings.json';

const PUSH_DELAY = 4000;
const PULL_EVERY = 5 * 60_000;
const LIST_TTL = 20_000;

interface View { page: number; fit?: string; scale?: number }
interface DocInfo { name?: string; pageCount?: number; url?: string; thumb?: string }

/** `doc-<fp>.json` in Drive. */
interface DocFile extends DocInfo {
  v: 1;
  fp: string;
  pdfId?: string;
  view?: View & { at: number };
  annots: Item[];
  at: Record<string, number>;
  tombs: Record<string, number>;
  updatedAt: number;
}

/** `settings.json` in Drive. */
interface SettingsFile { v: 1; values: Record<string, string>; at: Record<string, number>; updatedAt: number }

/** Bookkeeping kept on this device per document. */
interface DocState {
  fileId?: string;
  remoteModified?: string;
  /** Agreed annotations at the last sync (id → JSON), with Drive's edit times and tombstones. */
  base: Record<string, string>;
  at: Record<string, number>;
  tombs: Record<string, number>;
  /** Local annotations as last seen (to tell what changed) and when each changed. */
  seen: Record<string, string>;
  localAt: Record<string, number>;
  view?: View & { at: number };
  viewAt?: number;
  info?: DocInfo;
  pdfId?: string;
  dirty?: boolean;
  /** Bumped by every local change (a sync that overlapped one stays dirty). */
  rev: number;
}

interface SettingsState {
  fileId?: string;
  remoteModified?: string;
  base: Record<string, string>;
  seen: Record<string, string>;
  localAt: Record<string, number>;
  dirty?: boolean;
  rev: number;
}

// ---- Local bookkeeping (IndexedDB sobelpdf-sync / kv) ---------------------------

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((res, rej) => {
    const req = indexedDB.open('sobelpdf-sync', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  }));
}
async function kv<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T> {
  const d = await db();
  return new Promise<T>((res, rej) => {
    const t = d.transaction('kv', mode);
    const req = fn(t.objectStore('kv'));
    if (mode === 'readwrite') t.commit?.();
    t.oncomplete = () => res((req ? req.result : undefined) as T);
    t.onerror = () => rej(t.error);
  });
}
const kvGet = <T>(k: string) => kv<T | undefined>('readonly', (s) => s.get(k));
const kvSet = (k: string, v: unknown) => kv<void>('readwrite', (s) => void s.put(v, k));
const kvClear = () => kv<void>('readwrite', (s) => void s.clear());
const kvKeys = () => kv<IDBValidKey[]>('readonly', (s) => s.getAllKeys());

const newDocState = (): DocState => ({ base: {}, at: {}, tombs: {}, seen: {}, localAt: {}, rev: 0 });
const newSettingsState = (): SettingsState => ({ base: {}, seen: {}, localAt: {}, rev: 0 });

/** The open document, so a sync can read and repaint its live annotations. */
export interface LiveDoc {
  fp: string;
  annots(): Item[];
  apply(annots: Item[]): void;
}

export class SyncEngine {
  status: SyncStatus = 'off';
  error = '';
  lastSync = 0;
  account: CloudAccount | null = null;

  private drive: Drive;
  private listeners = new Set<() => void>();
  private docs = new Map<string, DocState>();
  private settingsState: SettingsState | null = null;
  private files = new Map<string, DriveFile>();
  private listedAt = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pushTimer: number | undefined;
  private live: LiveDoc | null = null;
  private applyingSettings = false;
  private started = false;

  constructor(private auth: CloudAuth) {
    this.drive = new Drive(auth);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }
  private setStatus(s: SyncStatus, error = ''): void {
    this.status = s;
    this.error = error;
    this.emit();
  }

  /** Signed in and turned on. */
  active(): boolean {
    return !!this.account && settings.get<boolean>('sync.enabled') === true && this.status !== 'signed-out';
  }

  /** Read the account and wire triggers; call once settings are loaded. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.account = await this.auth.account();
    this.setStatus(!this.account ? 'signed-out' : settings.get<boolean>('sync.enabled') ? 'idle' : 'off');

    settings.subscribe('', () => this.noteSettings());
    settings.subscribe('sync.enabled', () => {
      if (this.account) this.setStatus(settings.get<boolean>('sync.enabled') ? 'idle' : 'off');
      if (this.active()) void this.syncNow();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - this.lastSync > 30_000) void this.syncNow();
    });
    window.addEventListener('online', () => void this.syncNow());
    setInterval(() => {
      if (document.visibilityState === 'visible') void this.syncNow();
    }, PULL_EVERY);
    // Pushes left over from the last visit (closed before the push timer).
    if (this.active()) setTimeout(() => void this.syncNow(), 1500);
  }

  // ---- Account -------------------------------------------------------------------

  /** Sign in. The web flow leaves the page; the others resolve here, signed in. */
  async signIn(): Promise<void> {
    this.setStatus(this.status);
    await settings.set('sync.enabled', true);
    try {
      await this.auth.signIn();
    } catch (e) {
      if (!this.account) await settings.set('sync.enabled', false);
      this.setStatus(this.account ? this.status : 'signed-out', e instanceof Error ? e.message : String(e));
      return;
    }
    this.account = await this.auth.account();
    if (!this.account) return;
    this.setStatus('idle');
    void this.syncNow();
  }

  async signOut(): Promise<void> {
    await this.auth.signOut();
    this.account = null;
    await this.forget();
    await settings.set('sync.enabled', false);
    this.setStatus('signed-out');
  }

  /** Delete the synced annotations and settings from Drive (PDFs stay) and stop syncing. */
  async deleteCloudData(): Promise<void> {
    await settings.set('sync.enabled', false);
    await this.enqueue(async () => {
      for (const f of await this.drive.listAppData()) await this.drive.remove(f.id);
    });
    await this.forget();
    this.setStatus(this.account ? 'off' : 'signed-out');
  }

  private async forget(): Promise<void> {
    this.docs.clear();
    this.settingsState = null;
    this.files.clear();
    this.listedAt = 0;
    await kvClear().catch(() => {});
  }

  // ---- Notes from the reader --------------------------------------------------------

  attach(live: LiveDoc | null): void {
    this.live = live;
  }

  private async docState(fp: string): Promise<DocState> {
    let st = this.docs.get(fp);
    if (!st) {
      st = (await kvGet<DocState>(`doc:${fp}`)) ?? newDocState();
      this.docs.set(fp, this.docs.get(fp) ?? st);
      st = this.docs.get(fp)!;
    }
    return st;
  }
  private saveDoc(fp: string, st: DocState): Promise<void> {
    return kvSet(`doc:${fp}`, st).catch(() => {});
  }

  /** Annotations of `fp` were saved on this device. */
  async noteAnnots(fp: string, annots: Item[]): Promise<void> {
    if (!this.account || !settings.get<boolean>('sync.annotations')) return;
    const st = await this.docState(fp);
    const now = Date.now();
    const next: Record<string, string> = {};
    for (const a of annots) {
      const j = JSON.stringify(a);
      next[a.id] = j;
      if (st.seen[a.id] !== j) st.localAt[a.id] = now;
    }
    for (const id of Object.keys(st.seen)) if (!(id in next)) st.localAt[id] = now;
    st.seen = next;
    this.touch(fp, st);
  }

  /** The reading position of `fp` changed (the viewer saved it). */
  async noteView(fp: string): Promise<void> {
    if (!this.account) return;
    const st = await this.docState(fp);
    st.viewAt = Date.now();
    this.touch(fp, st);
  }

  /** Name / page count / link / thumbnail of `fp` (from Recent). */
  async noteInfo(fp: string, info: DocInfo): Promise<void> {
    if (!this.account) return;
    const st = await this.docState(fp);
    const merged = { ...st.info, ...Object.fromEntries(Object.entries(info).filter(([, v]) => v !== undefined && v !== '')) };
    if (JSON.stringify(merged) === JSON.stringify(st.info)) return;
    st.info = merged;
    this.touch(fp, st);
  }

  private touch(fp: string, st: DocState): void {
    st.dirty = true;
    st.rev++;
    void this.saveDoc(fp, st);
    this.schedulePush();
  }

  private localSettings(): Record<string, string> {
    const flat = flatten(settings.get(''), () => false);
    for (const p of Object.keys(flat)) if (isDeviceOnly(p)) delete flat[p];
    return flat;
  }

  private async noteSettings(): Promise<void> {
    if (this.applyingSettings || !this.account || !settings.get<boolean>('sync.settings')) return;
    const st = (this.settingsState ??= (await kvGet<SettingsState>('settings')) ?? newSettingsState());
    const now = Date.now();
    const cur = this.localSettings();
    let changed = false;
    for (const p of new Set([...Object.keys(cur), ...Object.keys(st.seen)])) {
      if (cur[p] !== st.seen[p]) {
        st.localAt[p] = now;
        changed = true;
      }
    }
    if (!changed) return;
    st.seen = cur;
    st.dirty = true;
    st.rev++;
    void kvSet('settings', st).catch(() => {});
    this.schedulePush();
  }

  private schedulePush(): void {
    if (!this.active()) return;
    clearTimeout(this.pushTimer);
    this.pushTimer = window.setTimeout(() => void this.push(), PUSH_DELAY);
  }

  // ---- Jobs -------------------------------------------------------------------------

  /** Run one Drive job at a time, keeping the status up to date. */
  private enqueue<T>(job: () => Promise<T>): Promise<T | undefined> {
    const run = async (): Promise<T | undefined> => {
      this.setStatus('syncing');
      try {
        const out = await job();
        this.lastSync = Date.now();
        this.setStatus(settings.get<boolean>('sync.enabled') ? 'idle' : 'off');
        return out;
      } catch (e) {
        if (e instanceof SignedOutError) {
          this.account = await this.auth.account();
          this.setStatus('signed-out', 'Signed out of Google. Sign in again to keep syncing.');
        } else if (e instanceof OfflineError) {
          this.setStatus('offline');
        } else {
          console.warn('[sobelpdf sync]', e);
          this.setStatus('error', e instanceof Error ? e.message : String(e));
        }
        return undefined;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Pull everything that changed in Drive and push everything changed here. */
  syncNow(): Promise<void> {
    if (!this.active()) return Promise.resolve();
    clearTimeout(this.pushTimer);
    return this.enqueue(async () => {
      await this.list(true);
      await this.syncSettings();
      // Documents changed elsewhere, then documents changed here.
      const todo = new Set<string>();
      for (const [name, f] of this.files) {
        const m = /^doc-(.+)\.json$/.exec(name);
        if (!m) continue;
        const st = await this.docState(m[1]);
        if (f.modifiedTime !== st.remoteModified) todo.add(m[1]);
      }
      for (const fp of await this.dirtyDocs()) todo.add(fp);
      for (const fp of todo) await this.syncDoc(fp);
    }).then(() => undefined);
  }

  private push(): Promise<void> {
    if (!this.active()) return Promise.resolve();
    return this.enqueue(async () => {
      await this.list(false);
      if (this.settingsState?.dirty) await this.syncSettings();
      for (const fp of await this.dirtyDocs()) await this.syncDoc(fp);
    }).then(() => undefined);
  }

  private async dirtyDocs(): Promise<string[]> {
    const out = new Set<string>();
    for (const [fp, st] of this.docs) if (st.dirty) out.add(fp);
    for (const k of await kvKeys().catch(() => [] as IDBValidKey[])) {
      const key = String(k);
      if (!key.startsWith('doc:')) continue;
      const fp = key.slice(4);
      if ((await this.docState(fp)).dirty) out.add(fp);
    }
    return [...out];
  }

  /**
   * Before a document renders: pull and merge its Drive copy so it opens with
   * the latest annotations and page. Gives up after `timeoutMs` (the reader
   * opens anyway; the sync finishes in the background).
   */
  async beforeOpen(fp: string, timeoutMs = 2500): Promise<void> {
    if (!this.active()) return;
    const job = this.enqueue(async () => {
      await this.list(false);
      await this.syncDoc(fp);
    });
    await Promise.race([job, new Promise((r) => setTimeout(r, timeoutMs))]);
  }

  private async list(force: boolean): Promise<void> {
    if (!force && Date.now() - this.listedAt < LIST_TTL) return;
    const files = await this.drive.listAppData();
    this.files = new Map(files.map((f) => [f.name, f]));
    this.listedAt = Date.now();
  }

  private async syncSettings(): Promise<void> {
    if (!settings.get<boolean>('sync.settings')) return;
    const st = (this.settingsState ??= (await kvGet<SettingsState>('settings')) ?? newSettingsState());
    const file = this.files.get(SETTINGS_FILE);
    if (file && file.modifiedTime === st.remoteModified && !st.dirty) return;
    const rev0 = st.rev;
    const started = Date.now();
    const remote: SettingsFile | null = file
      ? file.modifiedTime === st.remoteModified
        ? { v: 1, values: st.base, at: {}, updatedAt: 0 }
        : await this.drive.readJson<SettingsFile>(file.id)
      : null;
    const local = this.localSettings();
    const m = mergeSettings(st.base, local, st.localAt, remote ? { values: remote.values ?? {}, at: remote.at ?? {} } : null, Date.now());
    const entries = Object.entries(m.apply).filter(([p]) => !isDeviceOnly(p));
    if (entries.length) {
      this.applyingSettings = true;
      try {
        await settings.patch(Object.fromEntries(entries.map(([p, v]) => [p, v === undefined ? undefined : JSON.parse(v)])));
      } finally {
        this.applyingSettings = false;
      }
    }
    if (m.remoteChanged) {
      const out = await this.drive.writeJson(SETTINGS_FILE, { v: 1, values: m.values, at: m.at, updatedAt: Date.now() } satisfies SettingsFile, file?.id);
      this.files.set(SETTINGS_FILE, out);
      st.fileId = out.id;
      st.remoteModified = out.modifiedTime;
    } else if (file) {
      st.remoteModified = file.modifiedTime;
    }
    st.base = m.values;
    if (st.rev === rev0) {
      st.seen = this.localSettings();
      st.localAt = {};
      st.dirty = false;
    } else {
      for (const [p, t] of Object.entries(st.localAt)) if (t < started) delete st.localAt[p];
    }
    await kvSet('settings', st).catch(() => {});
  }

  private async syncDoc(fp: string): Promise<void> {
    const st = await this.docState(fp);
    const file = this.files.get(docName(fp));
    const rev0 = st.rev;
    const started = Date.now();
    const unchanged = !!file && file.modifiedTime === st.remoteModified;
    if (unchanged && !st.dirty) return;

    // Drive's copy: unchanged since our last sync = what we agreed on then.
    const remote: DocFile | null = !file
      ? null
      : unchanged
        ? {
            v: 1, fp, annots: Object.values(st.base).map((j) => JSON.parse(j)), at: st.at, tombs: st.tombs,
            view: st.view, pdfId: st.pdfId, ...st.info, updatedAt: 0,
          }
        : await this.drive.readJson<DocFile>(file.id);

    // Annotations.
    const syncAnnots = settings.get<boolean>('sync.annotations') !== false;
    const isLive = this.live?.fp === fp;
    const local: Item[] = isLive
      ? this.live!.annots()
      : ((await platform.local.get<{ annots?: Item[] }>(annotKey(fp)))?.annots ?? []);
    const m = syncAnnots
      ? mergeAnnots(st.base, local, st.localAt, remote, Date.now(), (taken) => {
          let id: string;
          do id = `s-${Math.random().toString(36).slice(2, 8)}`;
          while (taken.has(id));
          return id;
        })
      : null;
    if (m?.localChanged) {
      await platform.local.set({ [annotKey(fp)]: { version: ANNOT_FORMAT_VERSION, annots: m.annots } });
      if (this.live?.fp === fp) this.live.apply(m.annots);
    }

    // Reading position: the latest wins.
    const localView = await platform.local.get<View>(viewKey(fp));
    let view = st.view;
    if (localView && (st.viewAt ?? 0) > (remote?.view?.at ?? 0)) {
      view = { ...localView, at: st.viewAt! };
    } else if (remote?.view && remote.view.at > (st.viewAt ?? 0)) {
      view = remote.view;
      const { at: _at, ...v } = remote.view;
      // Not while it is open here: jumping under the reader would be rude.
      if (!isLive) await platform.local.set({ [viewKey(fp)]: v });
    }

    const info: DocInfo = { ...remote, ...st.info };
    const pdfId = st.pdfId ?? remote?.pdfId;
    const doc: DocFile = {
      v: 1, fp,
      name: info.name, pageCount: info.pageCount, url: info.url, thumb: info.thumb,
      pdfId, view,
      annots: m ? m.annots : remote?.annots ?? [],
      at: m ? m.at : remote?.at ?? {},
      tombs: m ? m.tombs : remote?.tombs ?? {},
      updatedAt: Date.now(),
    };
    const meta = (d: Partial<DocFile> | null) => JSON.stringify([d?.name, d?.pageCount, d?.url, d?.thumb, d?.pdfId, d?.view]);
    const needUpload = !remote || (m?.remoteChanged ?? false) || meta(doc) !== meta(remote);
    if (needUpload && (doc.annots.length || doc.view || doc.pdfId || doc.url || Object.keys(doc.tombs).length)) {
      const out = await this.drive.writeJson(docName(fp), doc, file?.id);
      this.files.set(docName(fp), out);
      st.fileId = out.id;
      st.remoteModified = out.modifiedTime;
    } else if (file) {
      st.remoteModified = file.modifiedTime;
    }

    if (m) {
      st.base = m.base;
      st.at = m.at;
      st.tombs = m.tombs;
    }
    st.view = view;
    st.pdfId = pdfId;
    st.info = { ...st.info, ...Object.fromEntries(Object.entries({ name: info.name, pageCount: info.pageCount, url: info.url, thumb: info.thumb }).filter(([, v]) => v !== undefined)) };
    if (st.rev === rev0) {
      st.seen = m ? m.base : st.seen;
      st.localAt = {};
      st.dirty = false;
    } else {
      for (const [id, t] of Object.entries(st.localAt)) if (t < started) delete st.localAt[id];
    }
    await this.saveDoc(fp, st);
    if (remote && !unchanged) await this.toRecents(fp, doc);
  }

  /** Show a document synced from another device in Recent on the home screen. */
  private async toRecents(fp: string, doc: DocFile): Promise<void> {
    if (settings.get<boolean>('general.recentFiles') === false) return;
    const prev = await getRecent(fp);
    const openedAt = doc.view?.at ?? doc.updatedAt;
    if (!prev) {
      if (!doc.url && !doc.pdfId) return; // nothing this device could open it from
      await putRecent({
        fp,
        name: doc.name || 'Untitled PDF',
        url: doc.url,
        source: doc.url ? 'url' : 'drive',
        driveId: doc.pdfId,
        page: doc.view?.page ?? 1,
        pageCount: doc.pageCount ?? 0,
        openedAt,
        thumb: doc.thumb,
      });
      return;
    }
    const patch: Record<string, unknown> = {};
    if (doc.pdfId && prev.driveId !== doc.pdfId) patch.driveId = doc.pdfId;
    if (!prev.thumb && doc.thumb) patch.thumb = doc.thumb;
    if (doc.view && openedAt > prev.openedAt) Object.assign(patch, { page: doc.view.page, openedAt });
    if (Object.keys(patch).length) await touchRecent(fp, patch);
  }

  // ---- PDFs ---------------------------------------------------------------------------

  /** Upload this device's PDF once (if PDF sync is on and Drive doesn't have it). */
  async ensurePdf(fp: string, name: string, getBlob: () => Promise<Blob | null>): Promise<void> {
    if (!this.active() || !settings.get<boolean>('sync.pdfs')) return;
    const st = await this.docState(fp);
    if (st.pdfId) return;
    await this.enqueue(async () => {
      const found = await this.drive.findPdf(fp);
      let id = found?.id;
      if (!id) {
        const blob = await getBlob();
        if (!blob || blob.size > MAX_PDF_UPLOAD) return;
        id = (await this.drive.uploadPdf(fp, name, blob)).id;
      }
      st.pdfId = id;
      await touchRecent(fp, { driveId: id });
      this.touch(fp, st);
    });
  }

  /** Download a PDF that only Drive has. */
  async downloadPdf(driveId: string): Promise<Blob | null> {
    if (!this.account) return null;
    return (await this.enqueue(() => this.drive.downloadPdf(driveId))) ?? null;
  }
}

/** The app's sync engine, or null where this shell can't sign in. */
export const syncEngine: SyncEngine | null = platform.auth ? new SyncEngine(platform.auth) : null;
