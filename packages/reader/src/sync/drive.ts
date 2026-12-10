/**
 * sync/drive.ts — The few Google Drive v3 REST calls sync needs, over fetch.
 *
 *  - app data (hidden appDataFolder, scope drive.appdata): small JSON files —
 *    `settings.json` and one `doc-<fingerprint>.json` per document;
 *  - PDFs (scope drive.file): a visible "sobelpdf" folder in My Drive. Each
 *    upload is tagged `appProperties.fp = <fingerprint>` so any device can
 *    find it again. drive.file only sees files this app created.
 *
 * Every call takes a fresh token from `platform.auth`. A 401 retries once
 * with a forced refresh, then throws `SignedOutError`. 429 / 5xx back off
 * and retry. Network failures throw `OfflineError` (the engine retries later).
 */

import type { CloudAuth } from '../platform';
import { PDF_FOLDER } from './config';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

export class SignedOutError extends Error {}
export class OfflineError extends Error {}

export interface DriveFile {
  id: string;
  name: string;
  modifiedTime: string;
  size?: string;
  appProperties?: Record<string, string>;
}

const FIELDS = 'id,name,modifiedTime,size,appProperties';

export class Drive {
  private folderId: Promise<string> | null = null;

  constructor(private auth: CloudAuth) {}

  /** fetch with auth, one forced token refresh on 401, and backoff on 429/5xx. */
  private async call(url: string, init: RequestInit = {}, attempt = 0, forced = false): Promise<Response> {
    const token = await this.auth.token(forced);
    if (!token) throw new SignedOutError('Signed out');
    let r: Response;
    try {
      r = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } });
    } catch {
      throw new OfflineError('Offline');
    }
    if (r.status === 401 && !forced) return this.call(url, init, attempt, true);
    if (r.status === 401) throw new SignedOutError('Signed out');
    if ((r.status === 429 || r.status >= 500) && attempt < 4) {
      await new Promise((res) => setTimeout(res, 500 * 2 ** attempt + Math.random() * 300));
      return this.call(url, init, attempt + 1, forced);
    }
    if (!r.ok) {
      const msg = await r.text().catch(() => '');
      throw new Error(`Google Drive error ${r.status}: ${msg.slice(0, 200)}`);
    }
    return r;
  }

  private async list(q: string, space: 'appDataFolder' | 'drive'): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken = '';
    do {
      const p = new URLSearchParams({ q, spaces: space, fields: `nextPageToken,files(${FIELDS})`, pageSize: '1000' });
      if (pageToken) p.set('pageToken', pageToken);
      const r = await (await this.call(`${API}/files?${p}`)).json();
      files.push(...(r.files ?? []));
      pageToken = r.nextPageToken ?? '';
    } while (pageToken);
    return files;
  }

  // ---- App data (JSON) --------------------------------------------------------

  /** Every file in the hidden app folder (name, id, modified time). */
  listAppData(): Promise<DriveFile[]> {
    return this.list('trashed = false', 'appDataFolder');
  }

  async readJson<T>(id: string): Promise<T> {
    return (await this.call(`${API}/files/${id}?alt=media`)).json();
  }

  /** Create (no id) or replace a JSON file in the app folder. */
  async writeJson(name: string, data: unknown, id?: string): Promise<DriveFile> {
    const body = JSON.stringify(data);
    if (id) {
      const r = await this.call(`${UPLOAD}/files/${id}?uploadType=media&fields=${FIELDS}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      return r.json();
    }
    return this.multipart({ name, parents: ['appDataFolder'], mimeType: 'application/json' }, new Blob([body], { type: 'application/json' }));
  }

  async remove(id: string): Promise<void> {
    await this.call(`${API}/files/${id}`, { method: 'DELETE' }).catch((e) => {
      if (!String(e).includes(' 404')) throw e;
    });
  }

  private async multipart(meta: Record<string, unknown>, blob: Blob): Promise<DriveFile> {
    const boundary = `sobel${Math.random().toString(36).slice(2)}`;
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
      `--${boundary}\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`,
      blob,
      `\r\n--${boundary}--`,
    ]);
    const r = await this.call(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return r.json();
  }

  // ---- PDFs -------------------------------------------------------------------

  /** The PDF this app uploaded for a fingerprint, if any. */
  async findPdf(fp: string): Promise<DriveFile | null> {
    const safe = fp.replace(/[^a-zA-Z0-9]/g, '');
    const files = await this.list(`appProperties has { key='fp' and value='${safe}' } and trashed = false`, 'drive');
    return files[0] ?? null;
  }

  /** The visible "sobelpdf" folder (created on first upload). */
  private folder(): Promise<string> {
    return (this.folderId ??= (async () => {
      const found = await this.list(
        `name = '${PDF_FOLDER}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
        'drive',
      );
      if (found[0]) return found[0].id;
      const r = await this.call(`${API}/files?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: PDF_FOLDER, mimeType: 'application/vnd.google-apps.folder' }),
      });
      return (await r.json()).id as string;
    })().catch((e) => {
      this.folderId = null;
      throw e;
    }));
  }

  /** Upload a PDF in 8 MB pieces (resumable upload); returns its Drive file. */
  async uploadPdf(fp: string, name: string, blob: Blob, onProgress?: (done: number, total: number) => void): Promise<DriveFile> {
    const meta = {
      name: /\.pdf$/i.test(name) ? name : `${name || 'document'}.pdf`,
      mimeType: 'application/pdf',
      parents: [await this.folder()],
      appProperties: { fp },
    };
    // Small files go in one request.
    if (blob.size <= 5 * 1024 * 1024) {
      const f = await this.multipart(meta, blob.type ? blob : new Blob([blob], { type: 'application/pdf' }));
      onProgress?.(blob.size, blob.size);
      return f;
    }
    const start = await this.call(`${UPLOAD}/files?uploadType=resumable&fields=${FIELDS}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/pdf', 'X-Upload-Content-Length': String(blob.size) },
      body: JSON.stringify(meta),
    });
    const session = start.headers.get('Location');
    if (!session) throw new Error('Google Drive did not start the upload');
    const CHUNK = 8 * 1024 * 1024; // a multiple of 256 KB, as Drive requires
    let offset = 0;
    for (;;) {
      const end = Math.min(offset + CHUNK, blob.size);
      let r: Response;
      try {
        r = await fetch(session, {
          method: 'PUT',
          headers: { 'Content-Range': `bytes ${offset}-${end - 1}/${blob.size}` },
          body: blob.slice(offset, end),
        });
      } catch {
        throw new OfflineError('Offline');
      }
      if (r.status === 308) {
        const range = r.headers.get('Range');
        offset = range ? Number(range.split('-')[1]) + 1 : end;
        onProgress?.(offset, blob.size);
        continue;
      }
      if (!r.ok) throw new Error(`Upload failed (${r.status})`);
      onProgress?.(blob.size, blob.size);
      return r.json();
    }
  }

  async downloadPdf(id: string): Promise<Blob> {
    const r = await this.call(`${API}/files/${id}?alt=media`);
    return new Blob([await r.arrayBuffer()], { type: 'application/pdf' });
  }
}
