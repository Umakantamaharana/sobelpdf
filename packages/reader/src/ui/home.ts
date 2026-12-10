/**
 * home.ts — The start screen, shown when no document is open.
 *
 * Replaces the old bare drop zone. It is the first thing people see in the
 * web app, the installed app and an empty sobelpdf tab, so it is built to get
 * them reading in one action:
 *  - "Continue reading": the last document, at the page they left;
 *  - Open file (Ctrl+O), drop a PDF anywhere on the window, or paste a link;
 *  - a grid of recent documents (thumbnail, name, page, when) — each can be
 *    removed, or all cleared;
 *  - a quiet "Install app" button when the browser offers installation;
 *  - with Google Drive sync on: documents read on other devices appear in
 *    Recent (a cloud mark when only Drive has the file), a cloud button shows
 *    the sync status, and the list refreshes after each sync;
 *  - extension: a notice while "Allow access to file URLs" is off, since then
 *    PDFs opened from the computer stay in Chrome's own viewer.
 *
 * Recents live in core/recents.ts (this device only). The screen itself holds
 * no document state: picking something calls back into viewer.ts.
 */

import { listRecents, removeRecent, clearRecents, RecentItem } from '../core/recents';
import { settings } from '../core/settings';
import { platform } from '../platform';
import { icon } from './icons';
import { dismiss } from './motion';
import { syncEngine } from '../sync/engine';
import { syncStatusText } from './syncPanel';

export interface HomeActions {
  openFile(file: File, handle?: FileSystemFileHandle | null): void;
  openUrl(url: string): void;
  openRecent(item: RecentItem): Promise<void>;
  command(id: string): void;
}

const MARK = `<svg viewBox="0 0 128 128" aria-hidden="true"><rect width="128" height="128" rx="26" fill="#1a1c22"/><rect x="20" y="10" width="88" height="108" rx="12" fill="#fff"/><rect x="26" y="53" width="76" height="22" rx="5" fill="#ffcc2e"/><path d="M86 36H50a14 14 0 0 0 0 28H78a14 14 0 0 1 0 28H42" fill="none" stroke="#1a1d23" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** `beforeinstallprompt` event, kept until the user asks to install. */
let installEvent: (Event & { prompt(): Promise<void>; userChoice: Promise<unknown> }) | null = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // no browser mini-infobar; we offer a quiet button instead
  installEvent = e as typeof installEvent;
  document.querySelector<HTMLElement>('.home-install')?.removeAttribute('hidden');
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  document.querySelector<HTMLElement>('.home-install')?.setAttribute('hidden', '');
});

function ago(t: number): string {
  const s = Math.round((t - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(Math.round(s), 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day');
  return new Date(t).toLocaleDateString();
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export class HomeScreen {
  private root: HTMLElement;
  private actions: HomeActions;
  private dropOverlay: HTMLElement;
  private dragDepth = 0;

  constructor(actions: HomeActions) {
    this.actions = actions;
    this.root = document.createElement('section');
    this.root.className = 'home';
    this.root.setAttribute('aria-label', 'Home');
    this.root.hidden = true;
    document.getElementById('app')!.appendChild(this.root);

    this.dropOverlay = document.createElement('div');
    this.dropOverlay.className = 'home-drop';
    this.dropOverlay.innerHTML = `<div>${icon('download')}<p>Drop to open</p></div>`;
    this.dropOverlay.hidden = true;
    document.body.appendChild(this.dropOverlay);

    // A sync that finishes while the home screen is up may have brought documents.
    let was = syncEngine?.status;
    syncEngine?.onChange(() => {
      const now = syncEngine!.status;
      if (this.isShown() && was === 'syncing' && now !== 'syncing') void this.render();
      const chip = this.root.querySelector<HTMLElement>('.home-sync');
      if (chip) {
        chip.dataset.status = now;
        chip.title = syncStatusText(now, syncEngine!.lastSync, syncEngine!.error);
      }
      was = now;
    });
  }

  /** Window-wide drag & drop of PDFs (also works while a document is open). */
  installDrop(): void {
    const isFileDrag = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (this.dragDepth++ === 0) this.dropOverlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (isFileDrag(e)) e.preventDefault();
    });
    window.addEventListener('dragleave', (e) => {
      if (!isFileDrag(e)) return;
      if (--this.dragDepth <= 0) this.hideDrop();
    });
    window.addEventListener('drop', async (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      this.hideDrop();
      const item = [...(e.dataTransfer?.items ?? [])].find((i) => i.kind === 'file');
      // A handle (where supported) lets the file reopen from Recent without a copy.
      const handle = (await (item as any)?.getAsFileSystemHandle?.().catch(() => null)) as FileSystemHandle | null;
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) return;
      this.actions.openFile(file, handle?.kind === 'file' ? (handle as FileSystemFileHandle) : null);
    });
  }

  private hideDrop(): void {
    this.dragDepth = 0;
    this.dropOverlay.hidden = true;
  }

  isShown(): boolean {
    return !this.root.hidden;
  }

  async show(): Promise<void> {
    document.body.classList.add('home-active');
    this.root.hidden = false;
    await this.render();
  }

  hide(): void {
    document.body.classList.remove('home-active');
    this.root.hidden = true;
  }

  /** File picker: a handle where supported (reopens from Recent later), else <input>. */
  async pickFile(): Promise<void> {
    const w = window as any;
    if (typeof w.showOpenFilePicker === 'function') {
      try {
        const [h] = await w.showOpenFilePicker({
          types: [{ description: 'PDF documents', accept: { 'application/pdf': ['.pdf'] } }],
          excludeAcceptAllOption: false,
        });
        if (h) this.actions.openFile(await h.getFile(), h);
      } catch {
        // cancelled
      }
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf,.pdf';
    input.onchange = () => {
      const f = input.files?.[0];
      if (f) this.actions.openFile(f, null);
    };
    input.click();
  }

  private async render(): Promise<void> {
    const remember = settings.get<boolean>('general.recentFiles') !== false;
    const items = remember ? await listRecents() : [];
    const [last, ...rest] = items;
    const noFileAccess = platform.fileAccess ? !(await platform.fileAccess.allowed()) : false;
    const fmtPage = (r: RecentItem) =>
      r.pageCount ? `Page ${Math.min(r.page, r.pageCount)} of ${r.pageCount}` : `Page ${r.page}`;
    const pct = (r: RecentItem) => (r.pageCount > 1 ? Math.round(((r.page - 1) / (r.pageCount - 1)) * 100) : 0);
    const thumb = (r: RecentItem) =>
      (r.thumb ? `<img src="${r.thumb}" alt="" draggable="false">` : `<div class="home-thumb-empty">${icon('files')}</div>`) +
      (r.source === 'drive' ? `<span class="home-cloud" title="In your Google Drive">${icon('cloud')}</span>` : '');
    const synced = !!syncEngine?.account && settings.get<boolean>('sync.enabled');

    this.root.innerHTML = `
      <header class="home-top">
        <div class="home-brand">${MARK}<span><b>sobel</b>pdf</span></div>
        <div class="home-top-actions">
          <button type="button" class="home-install" ${installEvent ? '' : 'hidden'} title="Install sobelpdf as an app">${icon('download')}<span>Install app</span></button>
          ${synced ? `<button type="button" class="home-icon-btn home-sync" data-cmd="app.settings" data-status="${syncEngine!.status}" title="${esc(syncStatusText(syncEngine!.status, syncEngine!.lastSync, syncEngine!.error))}" aria-label="Sync status">${icon('cloud')}</button>` : ''}
          <button type="button" class="home-icon-btn" data-cmd="dark.toggle" title="Night mode (Shift+D)" aria-label="Night mode">${icon('moon')}</button>
          <button type="button" class="home-icon-btn" data-cmd="app.settings" title="Settings (Ctrl+,)" aria-label="Settings">${icon('settings')}</button>
        </div>
      </header>

      <div class="home-body">
        <section class="home-open" aria-label="Open a document">
          <h1>Open a PDF</h1>
          <p class="home-sub">${matchMedia('(hover: none) and (pointer: coarse)').matches ? 'Choose a PDF or paste a link.' : 'Drop a file anywhere in this window, choose one, or paste a link.'}</p>
          <div class="home-open-row">
            <button type="button" class="home-primary" data-act="pick">${icon('files')}<span>Open file</span><kbd>Ctrl+O</kbd></button>
            <form class="home-url" autocomplete="off">
              <input type="url" name="url" placeholder="https://…/paper.pdf" aria-label="PDF link" required>
              <button type="submit">Open link</button>
            </form>
          </div>
        </section>

        ${
          noFileAccess
            ? `<section class="home-notice" role="note">
          ${icon('shield')}
          <div><b>Open PDFs from your computer</b>
          <span>Chrome keeps local PDFs in its own viewer until you turn on <q>Allow access to file URLs</q> for sobelpdf.</span></div>
          <button type="button" class="home-primary" data-act="file-access">Turn on</button>
        </section>`
            : ''
        }

        ${
          last
            ? `<section class="home-continue" aria-label="Continue reading">
          <button type="button" class="home-continue-card" data-fp="${esc(last.fp)}">
            <span class="home-continue-thumb">${thumb(last)}</span>
            <span class="home-continue-text">
              <span class="home-eyebrow">Continue reading</span>
              <span class="home-continue-name">${esc(last.name)}</span>
              <span class="home-meta">${fmtPage(last)} · ${ago(last.openedAt)}</span>
              <span class="home-progress" aria-hidden="true"><i style="width:${pct(last)}%"></i></span>
            </span>
            <span class="home-resume">Resume ${icon('chevron-right')}</span>
          </button>
        </section>`
            : ''
        }

        ${
          rest.length
            ? `<section class="home-recent" aria-label="Recent documents">
          <div class="home-section-head"><h2>Recent</h2><button type="button" class="home-link" data-act="clear">Clear</button></div>
          <ul class="home-grid">
            ${rest
              .map(
                (r) => `<li class="home-card" data-fp="${esc(r.fp)}">
              <button type="button" class="home-card-open" data-fp="${esc(r.fp)}" title="${esc(r.name)}">
                <span class="home-card-thumb">${thumb(r)}</span>
                <span class="home-card-name">${esc(r.name)}</span>
                <span class="home-meta">${fmtPage(r)} · ${ago(r.openedAt)}</span>
              </button>
              <button type="button" class="home-card-remove" data-remove="${esc(r.fp)}" title="Remove from recent" aria-label="Remove ${esc(r.name)} from recent">${icon('x')}</button>
            </li>`,
              )
              .join('')}
          </ul>
        </section>`
            : ''
        }

        ${
          !items.length
            ? `<section class="home-empty">
          <div class="home-tips">
            <div>${icon('moon')}<b>Night mode</b><span><i class="home-key">Shift+D — </i>Photos keep their colours</span></div>
            <div>${icon('square-pen')}<b>Annotate</b><span><i class="home-key">A — </i>Highlight, draw, notes, images</span></div>
            <div>${icon('volume-2')}<b>Read aloud</b><span><i class="home-key">Ctrl+Shift+U — </i>Word-by-word highlight</span></div>
            <div class="home-keys-only">${icon('command')}<b>Every action</b><span>Ctrl+K — search all commands</span></div>
          </div>
        </section>`
            : ''
        }
      </div>

      <footer class="home-foot">${icon('shield')}<span>${
        synced
          ? 'Synced through your own Google Drive. Nothing is stored on our servers.'
          : 'Your files never leave this device. No account, no upload.'
      }</span></footer>`;

    this.root.querySelector('[data-act="pick"]')!.addEventListener('click', () => void this.pickFile());
    this.root.querySelector('[data-act="file-access"]')?.addEventListener('click', () => platform.fileAccess?.openSettings());
    this.root.querySelector<HTMLFormElement>('.home-url')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = (new FormData(e.target as HTMLFormElement).get('url') as string).trim();
      if (v) this.actions.openUrl(v);
    });
    this.root.querySelector('.home-install')?.addEventListener('click', async () => {
      if (!installEvent) return;
      await installEvent.prompt();
      installEvent = null;
    });
    this.root.querySelectorAll<HTMLElement>('[data-cmd]').forEach((b) =>
      b.addEventListener('click', () => this.actions.command(b.dataset.cmd!)),
    );
    this.root.querySelectorAll<HTMLElement>('.home-continue-card, .home-card-open').forEach((b) =>
      b.addEventListener('click', () => {
        const item = items.find((r) => r.fp === b.dataset.fp);
        if (item) void this.actions.openRecent(item);
      }),
    );
    this.root.querySelectorAll<HTMLElement>('[data-remove]').forEach((b) =>
      b.addEventListener('click', async () => {
        const card = b.closest('.home-card') as HTMLElement | null;
        await removeRecent(b.dataset.remove!);
        if (card) {
          dismiss(card);
          setTimeout(() => {
            if (!this.root.querySelector('.home-card:not(.is-leaving)')) void this.render();
          }, 280);
        }
      }),
    );
    this.root.querySelector('[data-act="clear"]')?.addEventListener('click', async () => {
      await clearRecents();
      void this.render();
    });
  }
}
