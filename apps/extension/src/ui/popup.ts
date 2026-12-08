/**
 * popup.ts — Browser-action popup: a single on/off switch (`general.enabled`).
 * On: PDFs open in sobelpdf. Off: the service worker drops its redirects and
 * the browser's own PDF viewer opens them. Follows the reader's light/dark
 * theme (dark while dark mode is on).
 */

import { settings } from '@sobelpdf/reader/core/settings';

const toggle = document.getElementById('enabled') as HTMLInputElement;
const hint = document.getElementById('hint')!;

function render(): void {
  const on = settings.get<boolean>('general.enabled') !== false;
  toggle.checked = on;
  hint.textContent = on
    ? 'On — PDFs open in sobelpdf.'
    : "Off — PDFs open in the browser's built-in viewer.";
}

void settings.init().then(() => {
  const dm = settings.get<any>('darkMode');
  document.body.classList.toggle('lumen-dark', !!dm?.enabled && dm?.mode !== 'off');
  render();
  settings.subscribe('general.enabled', render);
});

toggle.addEventListener('change', () => {
  void settings.set('general.enabled', toggle.checked).then(render);
});
