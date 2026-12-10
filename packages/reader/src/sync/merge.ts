/**
 * sync/merge.ts — Pure merge rules for Drive sync (no I/O; tested with tsx).
 *
 * Both merges are three-way: `base` is what this device and Drive agreed on at
 * the last successful sync, so a side that didn't touch an item since then
 * never overrides the side that did. When both sides changed the same item,
 * the later edit wins (edit times are kept by the sync layer, never inside
 * the stored annotation or settings formats).
 *
 *  - Annotations are matched by `id`. Deletions travel as tombstones
 *    (id → time) so a delete on one device isn't undone by the other's copy.
 *    Two devices that created different annotations under the same id (old
 *    `a-<n>` ids, made before sync existed) keep both: the remote one gets a
 *    new id.
 *  - Settings are flattened to dot-paths (arrays and the keymap's bindings are
 *    single values) and merged per path.
 */

export type Item = { id: string } & Record<string, unknown>;

export interface RemoteAnnots {
  annots: Item[];
  /** Last edit time per live annotation id. */
  at: Record<string, number>;
  /** Deleted ids → deletion time. */
  tombs: Record<string, number>;
}

export interface AnnotMerge extends RemoteAnnots {
  /** id → JSON of the merged result: the next base. */
  base: Record<string, string>;
  /** The merged list differs from the local one (apply it here). */
  localChanged: boolean;
  /** The merged list differs from Drive's copy (upload it). */
  remoteChanged: boolean;
}

/** Tombstones older than this are dropped. */
const TOMB_TTL = 180 * 86400_000;

const json = (v: unknown) => JSON.stringify(v);

/** Same keys and values, in any order. */
function sameMap(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => k in b && a[k] === b[k]);
}

/**
 * @param base    id → JSON at the last sync ({} if never synced)
 * @param local   annotations on this device now
 * @param localAt id → time this device last changed (or deleted) it
 * @param remote  Drive's copy, or null when Drive has none (first sync, or
 *                synced data deleted): then nothing local is deleted
 * @param newId   makes an unused id for a colliding remote annotation
 */
export function mergeAnnots(
  base: Record<string, string>,
  local: Item[],
  localAt: Record<string, number>,
  remote: RemoteAnnots | null,
  now: number,
  newId: (taken: Set<string>) => string,
): AnnotMerge {
  const L = new Map(local.map((a) => [a.id, a]));
  const R = new Map((remote?.annots ?? []).map((a) => [a.id, a]));
  const tombs: Record<string, number> = {};
  for (const [id, t] of Object.entries(remote?.tombs ?? {})) if (now - t < TOMB_TTL) tombs[id] = t;
  const at: Record<string, number> = {};
  const out = new Map<string, Item>();
  const extra: Item[] = [];

  const ids = new Set<string>([...Object.keys(base), ...L.keys(), ...R.keys(), ...Object.keys(tombs)]);
  for (const id of ids) {
    const b = base[id];
    const l = L.get(id);
    const r = R.get(id);
    const lj = l ? json(l) : undefined;
    const rj = r ? json(r) : undefined;
    const lChanged = lj !== b;
    // No remote file: treat Drive as unchanged since the base (never a delete).
    const rChanged = remote ? rj !== b : false;
    const lTime = localAt[id] ?? 0;
    const rTime = (r ? remote?.at[id] : tombs[id]) ?? 0;

    let pick: 'l' | 'r';
    if (!rChanged) pick = 'l';
    else if (!lChanged) pick = 'r';
    else if (lj === rj) pick = 'l';
    else if (b === undefined && l && r) {
      // Same new id on both sides, different content: keep both.
      pick = 'l';
      extra.push(r);
    } else pick = lTime >= rTime ? 'l' : 'r';

    const chosen = pick === 'l' ? l : r;
    if (chosen) {
      out.set(id, chosen);
      at[id] = pick === 'l' ? (lChanged ? lTime || now : remote?.at[id] ?? lTime ?? now) : rTime || now;
      delete tombs[id];
    } else if (b !== undefined || tombs[id] !== undefined) {
      tombs[id] = pick === 'l' ? Math.max(lTime, tombs[id] ?? 0) || now : tombs[id] ?? rTime ?? now;
    }
  }

  const taken = new Set([...out.keys(), ...Object.keys(tombs)]);
  for (const r of extra) {
    const id = newId(taken);
    taken.add(id);
    const copy = { ...r, id };
    out.set(id, copy);
    at[id] = remote?.at[r.id] ?? now;
  }

  // Keep the local order; annotations new from Drive follow in Drive's order.
  const merged: Item[] = [];
  for (const a of local) if (out.get(a.id) !== undefined) merged.push(out.get(a.id)!);
  const seen = new Set(merged.map((a) => a.id));
  for (const a of [...(remote?.annots ?? []), ...out.values()]) {
    const m = out.get(a.id);
    if (m && !seen.has(a.id)) {
      merged.push(m);
      seen.add(a.id);
    }
  }

  const nextBase: Record<string, string> = {};
  for (const a of merged) nextBase[a.id] = json(a);
  const sameList = (xs: Item[]) => xs.length === merged.length && xs.every((a) => nextBase[a.id] === json(a));
  return {
    annots: merged,
    at,
    tombs,
    base: nextBase,
    localChanged: !sameList(local),
    remoteChanged: !remote || !sameList(remote.annots) || !sameMap(tombs, remote.tombs ?? {}),
  };
}

// ---- Settings ----------------------------------------------------------------

/** Flatten an object to dot-paths. Arrays and objects under `opaque` paths are leaves. */
export function flatten(obj: unknown, opaque: (path: string) => boolean, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === 'object' && !Array.isArray(obj) && !(prefix && opaque(prefix))) {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      flatten(v, opaque, prefix ? `${prefix}.${k}` : k, out);
    }
  } else if (prefix && obj !== undefined) {
    out[prefix] = json(obj);
  }
  return out;
}

export interface RemoteSettings {
  values: Record<string, string>;
  at: Record<string, number>;
}

export interface SettingsMerge extends RemoteSettings {
  /** Paths to write on this device (JSON values; undefined = remove). */
  apply: Record<string, string | undefined>;
  remoteChanged: boolean;
}

/** Three-way merge of flattened settings. */
export function mergeSettings(
  base: Record<string, string>,
  local: Record<string, string>,
  localAt: Record<string, number>,
  remote: RemoteSettings | null,
  now: number,
): SettingsMerge {
  const values: Record<string, string> = {};
  const at: Record<string, number> = {};
  const apply: Record<string, string | undefined> = {};
  const paths = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote?.values ?? {})]);
  for (const p of paths) {
    const b = base[p];
    const l = local[p];
    const r = remote ? remote.values[p] : b;
    const lChanged = l !== b;
    const rChanged = r !== b;
    const lTime = localAt[p] ?? 0;
    const rTime = remote?.at[p] ?? 0;
    const useRemote = rChanged && (!lChanged || (l !== r && rTime > lTime));
    const v = useRemote ? r : l;
    if (v !== undefined) {
      values[p] = v;
      at[p] = useRemote ? rTime : lChanged ? lTime || now : rTime || lTime || now;
    }
    if (useRemote && v !== l) apply[p] = v;
  }
  const remoteChanged = !remote || !sameMap(values, remote.values);
  return { values, at, apply, remoteChanged };
}
