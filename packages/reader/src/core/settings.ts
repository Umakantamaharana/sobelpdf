/**
 * settings.ts — Centralized, reactive settings engine.
 *
 * Responsibilities:
 *  - Load/persist AppSettings via platform storage (chrome.storage in the
 *    extension, IndexedDB in the web app; local by default, sync optional).
 *  - Deep-merge stored data over DEFAULT_SETTINGS so new fields back-fill on upgrade.
 *  - Run schema migrations when SCHEMA_VERSION bumps.
 *  - Notify subscribers (toolbar, viewer, popup, service worker) on any change,
 *    including cross-context changes (other tabs / the service worker).
 *  - Provide typed dot-path get/set, reset, and JSON import/export.
 *
 * Usage:
 *   await settings.init();
 *   const dark = settings.get('darkMode.enabled');
 *   await settings.set('darkMode.enabled', true);
 *   const off = settings.subscribe('darkMode', (val) => applyDarkMode(val));
 */

import { AppSettings, DEFAULT_SETTINGS, SCHEMA_VERSION } from './schema';
import { platform, KeyValueStore } from '../platform';

type Listener = (value: unknown, path: string, all: AppSettings) => void;
type Migration = (prev: any) => any;

const STORAGE_KEY = 'sobelpdf.settings';

/** Deep clone via structuredClone with a JSON fallback for old runtimes. */
function clone<T>(v: T): T {
  return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v));
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Recursively merge `source` over `base`; arrays are replaced, not merged. */
function deepMerge<T>(base: T, source: Partial<T>): T {
  if (!isPlainObject(base) || !isPlainObject(source)) return (source ?? base) as T;
  const out: any = clone(base);
  for (const key of Object.keys(source)) {
    const s = (source as any)[key];
    const b = (out as any)[key];
    out[key] = isPlainObject(s) && isPlainObject(b) ? deepMerge(b, s) : clone(s);
  }
  return out;
}

function getPath(obj: any, path: string): unknown {
  return path.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), obj);
}

function setPath(obj: any, path: string, value: unknown): void {
  const keys = path.split('.');
  const last = keys.pop()!;
  const target = keys.reduce((acc, k) => (acc[k] ??= {}), obj);
  target[last] = value;
}

/**
 * Registered migrations keyed by the version they upgrade *from*.
 * Example for a future v2:
 *   migrations[1] = (s) => { s.tts.voice ??= 'af_bella'; return s; };
 */
const migrations: Record<number, Migration> = {
  // v1 → v2: the "Custom colors" dark mode was removed; fall back to Smart invert.
  1: (s) => {
    if (s?.darkMode?.mode === 'custom-colors') s.darkMode.mode = 'smart-invert';
    return s;
  },
  // v2 → v3: the Find (search) button is shown on the toolbar by default.
  2: (s) => {
    if (s?.ui?.toolbarItems) s.ui.toolbarItems.find = true;
    return s;
  },
};

export class SettingsManager {
  private state: AppSettings = clone(DEFAULT_SETTINGS);
  private listeners = new Map<string, Set<Listener>>();
  private ready = false;
  private storageArea: KeyValueStore = platform.local;
  private initing: Promise<AppSettings> | null = null;

  /** Load from storage, migrate, merge defaults, and wire cross-context sync. */
  init(): Promise<AppSettings> {
    return (this.initing ??= this.doInit());
  }

  private async doInit(): Promise<AppSettings> {
    let loaded: any = await platform.local.get(STORAGE_KEY);

    // If the user switched to sync storage, honor it after the first read.
    if (loaded?.meta?.storageMode === 'sync' && platform.sync) {
      this.storageArea = platform.sync;
      loaded = (await platform.sync.get(STORAGE_KEY)) ?? loaded;
    }

    this.state = this.normalize(loaded);
    await this.persist(); // write back the merged/migrated shape
    this.ready = true;

    const onChange = (store: KeyValueStore) => (key: string, value: unknown) => {
      if (key !== STORAGE_KEY || !value || store !== this.storageArea) return;
      this.diffAndState(this.normalize(value));
    };
    platform.local.onChanged(onChange(platform.local));
    platform.sync?.onChanged(onChange(platform.sync));

    return this.state;
  }

  /** Merge defaults + run migrations on a possibly-stale stored object. */
  private normalize(loaded: any): AppSettings {
    if (!loaded) return clone(DEFAULT_SETTINGS);
    let working = clone(loaded);
    let version = working?.meta?.schemaVersion ?? 0;
    while (version < SCHEMA_VERSION && migrations[version]) {
      working = migrations[version](working);
      version += 1;
    }
    const merged = deepMerge(DEFAULT_SETTINGS, working);
    merged.meta.schemaVersion = SCHEMA_VERSION;
    return merged;
  }

  private persist(): Promise<void> {
    return this.storageArea.set({ [STORAGE_KEY]: this.state });
  }

  // ---- Public API -------------------------------------------------------

  get all(): AppSettings {
    return this.state;
  }

  isReady(): boolean {
    return this.ready;
  }

  /** Read a value by dot-path. Returns the full object when path is empty. */
  get<T = unknown>(path: string): T {
    return (path ? getPath(this.state, path) : this.state) as T;
  }

  /** Write a value by dot-path, persist, and notify matching subscribers. */
  async set(path: string, value: unknown): Promise<void> {
    setPath(this.state, path, value);
    await this.persist();
    this.notify(path, value);
  }

  /** Apply several dot-path writes atomically (one persist, batched notifies). */
  async patch(entries: Record<string, unknown>): Promise<void> {
    for (const [p, v] of Object.entries(entries)) setPath(this.state, p, v);
    await this.persist();
    for (const [p, v] of Object.entries(entries)) this.notify(p, v);
  }

  /** Reset everything, or a single subtree by path, to defaults. */
  async reset(path?: string): Promise<void> {
    if (!path) {
      this.state = clone(DEFAULT_SETTINGS);
    } else {
      setPath(this.state, path, clone(getPath(DEFAULT_SETTINGS, path)));
    }
    await this.persist();
    this.notify(path ?? '', this.get(path ?? ''));
  }

  /** Move persistence between local and sync storage, copying current state. */
  async setStorageMode(mode: 'local' | 'sync'): Promise<void> {
    this.state.meta.storageMode = mode;
    this.storageArea = mode === 'sync' && platform.sync ? platform.sync : platform.local;
    await this.persist();
  }

  exportJSON(): string {
    return JSON.stringify(this.state, null, 2);
  }

  async importJSON(json: string): Promise<void> {
    const parsed = JSON.parse(json);
    this.state = this.normalize(parsed);
    await this.persist();
    this.notify('', this.state);
  }

  /**
   * Subscribe to a path. Fires when that path, an ancestor, or a descendant
   * changes (so subscribing to 'darkMode' catches 'darkMode.brightness').
   * Returns an unsubscribe function.
   */
  subscribe(path: string, fn: Listener): () => void {
    const set = this.listeners.get(path) ?? new Set<Listener>();
    set.add(fn);
    this.listeners.set(path, set);
    return () => this.listeners.get(path)?.delete(fn);
  }

  // ---- Internal notification plumbing -----------------------------------

  private notify(changedPath: string, _value: unknown): void {
    for (const [subPath, fns] of this.listeners) {
      if (this.pathMatches(subPath, changedPath)) {
        const emitted = subPath ? getPath(this.state, subPath) : this.state;
        fns.forEach((fn) => fn(emitted, changedPath, this.state));
      }
    }
  }

  /** Match when one path is an ancestor/descendant of (or equal to) the other. */
  private pathMatches(sub: string, changed: string): boolean {
    if (!sub || !changed) return true;
    return sub === changed || sub.startsWith(changed + '.') || changed.startsWith(sub + '.');
  }

  /** Replace state from an external (cross-context) change and fan out notifies. */
  private diffAndState(next: AppSettings): void {
    const prev = this.state;
    this.state = next;
    // Coarse fan-out: notify each top-level section whose JSON differs.
    for (const key of Object.keys(next) as (keyof AppSettings)[]) {
      if (JSON.stringify((prev as any)[key]) !== JSON.stringify((next as any)[key])) {
        this.notify(key, (next as any)[key]);
      }
    }
  }
}

/** Shared singleton — import this everywhere. */
export const settings = new SettingsManager();
