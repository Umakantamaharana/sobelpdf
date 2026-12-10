/**
 * syncPanel.ts — Settings → "Sync & account": Google sign-in and Drive sync.
 *
 * Signed out: what sync does and a "Sign in with Google" button (Google's
 * branding: white button, the multicolour G, inline SVG so nothing loads
 * from Google's servers). Signed in: the account, live status ("Synced 2 min
 * ago", "Syncing…", errors), the what-to-sync toggles, Sync now, Sign out and
 * Delete synced data. Rendered by ui/settingsView.ts; only shown where the
 * shell can sign in (`platform.auth`).
 */

import { settings } from '../core/settings';
import { syncEngine, type SyncStatus } from '../sync/engine';

const G_LOGO = `<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function syncStatusText(status: SyncStatus, lastSync: number, error = ''): string {
  switch (status) {
    case 'syncing': return 'Syncing…';
    case 'offline': return 'Offline. Will sync when you’re back online.';
    case 'error': return error || 'Sync failed. It will try again.';
    case 'signed-out': return error || 'Not signed in';
    case 'off': return 'Sync is paused';
    default: {
      if (!lastSync) return 'Sync is on';
      const s = Math.round((Date.now() - lastSync) / 1000);
      if (s < 60) return 'Synced just now';
      const m = Math.round(s / 60);
      return m < 60 ? `Synced ${m} min ago` : `Synced at ${new Date(lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }
  }
}

/**
 * The panel. `toggle(path, label)` builds a standard settings switch
 * (settingsView's renderControl), so these look like every other control.
 */
export function renderSyncPanel(toggle: (path: string, label: string) => HTMLElement): HTMLElement | null {
  const engine = syncEngine;
  if (!engine) return null;
  const el = document.createElement('section');
  el.className = 'panel sync-panel';
  el.dataset.search = 'sync account google drive sign in backup cloud devices';

  const draw = () => {
    const acc = engine.account;
    const on = acc && settings.get<boolean>('sync.enabled');
    el.innerHTML = `<h2>Sync &amp; account</h2>`;
    if (!acc) {
      const intro = document.createElement('div');
      intro.className = 'sync-intro';
      intro.innerHTML = `
        <p>Sign in to keep your PDFs, annotations, reading position and settings the same on every device.
        Everything is stored in <b>your own Google Drive</b>: PDFs in a <q>sobelpdf</q> folder, the rest in a hidden app folder.
        We store nothing on our servers.</p>
        ${engine.error ? `<p class="sync-error">${esc(engine.error)}</p>` : ''}
        <button type="button" class="gsi-button">${G_LOGO}<span>Sign in with Google</span></button>`;
      intro.querySelector('.gsi-button')!.addEventListener('click', () => void engine.signIn());
      el.appendChild(intro);
      return;
    }
    const head = document.createElement('div');
    head.className = 'sync-account';
    head.innerHTML = `
      <span class="sync-avatar" aria-hidden="true">${esc((acc.name || acc.email || '?').trim()[0]?.toUpperCase() ?? '?')}</span>
      <span class="sync-who"><b>${esc(acc.name || acc.email)}</b><span>${esc(acc.email)}</span></span>
      <span class="sync-state" data-status="${engine.status}">${esc(syncStatusText(engine.status, engine.lastSync, engine.error))}</span>`;
    el.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'panel-grid';
    grid.append(toggle('sync.enabled', 'Sync with Google Drive'));
    if (on) {
      grid.append(
        toggle('sync.annotations', 'Annotations and reading position'),
        toggle('sync.settings', 'Settings and shortcuts'),
        toggle('sync.pdfs', 'Upload PDFs from this device to Drive'),
      );
    }
    el.appendChild(grid);

    const actions = document.createElement('div');
    actions.className = 'sync-actions';
    actions.innerHTML = `
      ${on ? '<button type="button" class="ghost" data-act="now">Sync now</button>' : ''}
      <button type="button" class="ghost" data-act="out">Sign out</button>
      <button type="button" class="danger" data-act="wipe">Delete synced data</button>`;
    actions.querySelector('[data-act="now"]')?.addEventListener('click', () => void engine.syncNow());
    actions.querySelector('[data-act="out"]')!.addEventListener('click', () => void engine.signOut());
    actions.querySelector('[data-act="wipe"]')!.addEventListener('click', () => {
      if (confirm('Delete the annotations, reading positions and settings synced to your Google Drive?\n\nThey stay on this device, and PDFs in the Drive "sobelpdf" folder are kept. Sync is turned off.')) {
        void engine.deleteCloudData();
      }
    });
    el.appendChild(actions);
  };

  draw();
  let last = '';
  const off = engine.onChange(() => {
    // Redraw on account/status changes; just refresh the status line otherwise.
    const key = `${!!engine.account}|${settings.get('sync.enabled')}|${engine.account ? '' : engine.error}`;
    if (key !== last) {
      last = key;
      draw();
    } else {
      const st = el.querySelector<HTMLElement>('.sync-state');
      if (st) {
        st.dataset.status = engine.status;
        st.textContent = syncStatusText(engine.status, engine.lastSync, engine.error);
      }
    }
  });
  last = `${!!engine.account}|${settings.get('sync.enabled')}|${engine.account ? '' : engine.error}`;
  const offSettings = settings.subscribe('sync.enabled', () => {
    last = `${!!engine.account}|${settings.get('sync.enabled')}|${engine.account ? '' : engine.error}`;
    draw();
  });
  // The settings view rebuilds its panels; drop our listeners when this one goes.
  const mo = new MutationObserver(() => {
    if (!el.isConnected) {
      off();
      offSettings();
      mo.disconnect();
    }
  });
  queueMicrotask(() => el.parentElement && mo.observe(el.parentElement, { childList: true }));
  return el;
}
