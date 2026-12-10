/**
 * quickMenu.ts — The phone toolbar: a page pill and a round + button.
 *
 * On small or touch-first screens (COMPACT_QUERY) a row of 20 small icons is
 * hard to hit and has to be scrolled sideways, so the main toolbar face is
 * hidden (CSS, `body.compact-ui`) and replaced by:
 *  - a page pill bottom-left ("12 / 40"; tap = go to page);
 *  - a + button bottom-right that opens a grid of large, labelled actions
 *    (the + turns into ×). Tapping one closes the grid and runs its command.
 * Both tuck away while the page scrolls down and come back when it stops.
 * The grid closes with a swipe down too (ui/gestures.ts).
 * Sub-toolbars (annotate, read aloud, find, display) still roll into the dock
 * at the bottom; while one is up, the pill and + step aside.
 *
 * Back (Android button, see apps/web/native.ts) arrives as a cancelable
 * `sobelpdf:back` window event; viewer.ts closes the topmost layer, and this
 * menu goes first while open (`isOpen` / `close`).
 */

import { CommandRegistry } from '../core/commands';
import { settings } from '../core/settings';
import { AppSettings } from '../core/schema';
import { ViewerState } from '../viewer/pdfViewer';
import { icon } from './icons';
import { isFullscreen } from '../platform';
import { dock } from './dock';
import { setOpen } from './motion';
import { swipeToDismiss } from './gestures';

export const COMPACT_QUERY = '(max-width: 720px), (pointer: coarse) and (max-height: 520px)';

interface Tile {
  cmd: string;
  ico: string;
  label: string;
  /** Shows an "on" state (filled tile). */
  on?: () => boolean;
}

const TILES: Tile[] = [
  { cmd: 'app.home', ico: 'home', label: 'Home' },
  { cmd: 'view.toggleSidebar', ico: 'panel-left', label: 'Contents', on: () => settings.get<boolean>('viewing.sidebar.visible') },
  { cmd: 'search.open', ico: 'search', label: 'Find' },
  { cmd: 'annot.toggleMode', ico: 'square-pen', label: 'Annotate', on: () => dock().isOpen('annot') },
  { cmd: 'tts.playPause', ico: 'volume-2', label: 'Read aloud', on: () => dock().isOpen('tts') },
  {
    cmd: 'dark.toggle',
    ico: 'moon',
    label: 'Night mode',
    on: () => {
      const dm = settings.get<AppSettings['darkMode']>('darkMode');
      return dm.enabled && dm.mode !== 'off';
    },
  },
  { cmd: 'dark.panel', ico: 'sliders', label: 'Display', on: () => dock().isOpen('display') },
  { cmd: 'view.toggleFit', ico: 'fit-width', label: 'Fit width' },
  { cmd: 'view.cycleLayout', ico: 'layout-rows', label: 'Layout' },
  { cmd: 'view.rotateCW', ico: 'rotate-cw', label: 'Rotate' },
  { cmd: 'file.download', ico: 'download', label: 'Download' },
  { cmd: 'file.print', ico: 'printer', label: 'Print' },
  { cmd: 'view.presentation', ico: 'maximize', label: 'Full screen', on: () => isFullscreen() },
  { cmd: 'app.settings', ico: 'settings', label: 'Settings' },
];

export class QuickMenu {
  private registry: CommandRegistry;
  private bar: HTMLDivElement;
  private page: HTMLButtonElement;
  private fab: HTMLButtonElement;
  private sheet: HTMLDivElement;
  private tiles = new Map<string, HTMLButtonElement>();
  private mq = matchMedia(COMPACT_QUERY);
  private fit = '';

  constructor(registry: CommandRegistry, scroller: HTMLElement) {
    this.registry = registry;

    this.bar = document.createElement('div');
    this.bar.className = 'qm';
    this.page = document.createElement('button');
    this.page.type = 'button';
    this.page.className = 'qm-page';
    this.page.title = 'Go to page';
    this.page.addEventListener('click', () => {
      this.close();
      void this.registry.dispatch('nav.gotoPage');
    });
    this.fab = document.createElement('button');
    this.fab.type = 'button';
    this.fab.className = 'qm-fab';
    this.fab.innerHTML = icon('plus');
    this.fab.setAttribute('aria-label', 'Menu');
    this.fab.setAttribute('aria-haspopup', 'menu');
    this.fab.setAttribute('aria-expanded', 'false');
    this.fab.addEventListener('click', () => (this.isOpen() ? this.close() : this.open()));
    this.bar.append(this.page, this.fab);

    this.sheet = document.createElement('div');
    this.sheet.className = 'qm-sheet';
    this.sheet.setAttribute('role', 'menu');
    this.sheet.setAttribute('aria-label', 'Actions');
    for (const t of TILES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'qm-tile';
      b.setAttribute('role', 'menuitem');
      b.innerHTML = `<span class="qm-ico">${icon(t.ico)}</span><span class="qm-label">${t.label}</span>`;
      b.addEventListener('click', () => {
        this.close();
        // Let the grid start closing before a panel or sub-toolbar opens.
        requestAnimationFrame(() => void this.registry.dispatch(t.cmd));
      });
      this.tiles.set(t.cmd, b);
      this.sheet.appendChild(b);
    }
    setOpen(this.sheet, false);
    swipeToDismiss(this.sheet, 'down', () => this.close());
    document.body.append(this.sheet, this.bar);

    const applyCompact = () => {
      document.body.classList.toggle('compact-ui', this.mq.matches);
      if (!this.mq.matches) this.close();
    };
    applyCompact();
    this.mq.addEventListener('change', applyCompact);

    // Step aside while a sub-toolbar is up.
    dock().onChange((top) => {
      this.bar.classList.toggle('is-away', top !== 'main');
      if (top !== 'main') this.close();
      this.refresh();
    });
    settings.subscribe('viewing.sidebar', () => this.refresh());
    settings.subscribe('darkMode', () => this.refresh());
    document.addEventListener('fullscreenchange', () => this.refresh());

    // Tuck away while reading downwards; back once scrolling stops.
    let lastTop = scroller.scrollTop;
    let idle: number | undefined;
    scroller.addEventListener(
      'scroll',
      () => {
        const top = scroller.scrollTop;
        if (top > lastTop + 4 && !this.isOpen()) this.bar.classList.add('is-tucked');
        else if (top < lastTop - 4) this.bar.classList.remove('is-tucked');
        lastTop = top;
        clearTimeout(idle);
        idle = window.setTimeout(() => this.bar.classList.remove('is-tucked'), 900);
      },
      { passive: true },
    );

    document.addEventListener('pointerdown', (e) => {
      if (!this.isOpen()) return;
      const t = e.target as Node;
      if (this.sheet.contains(t) || this.fab.contains(t)) return;
      this.close();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen()) {
        e.stopPropagation();
        this.close();
      }
    }, true);
    this.refresh();
  }

  isOpen(): boolean {
    return this.sheet.classList.contains('is-open');
  }

  open(): void {
    this.refresh();
    this.bar.classList.remove('is-tucked');
    setOpen(this.sheet, true);
    this.fab.classList.add('is-open');
    this.fab.setAttribute('aria-expanded', 'true');
    this.fab.setAttribute('aria-label', 'Close menu');
  }

  close(): void {
    if (!this.isOpen()) return;
    setOpen(this.sheet, false);
    this.fab.classList.remove('is-open');
    this.fab.setAttribute('aria-expanded', 'false');
    this.fab.setAttribute('aria-label', 'Menu');
  }

  /** On/off state of the toggle tiles. */
  private refresh(): void {
    for (const t of TILES) {
      if (!t.on) continue;
      const b = this.tiles.get(t.cmd)!;
      const on = t.on();
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }

  updateStatus(s: ViewerState): void {
    this.page.textContent = s.pageCount ? `${s.page} / ${s.pageCount}` : '';
    // The fit tile says what a tap will do, like the toolbar button.
    const fitKey = s.fit === 'width' ? 'width' : 'other';
    if (fitKey !== this.fit) {
      this.fit = fitKey;
      const b = this.tiles.get('view.toggleFit')!;
      b.querySelector('.qm-ico')!.innerHTML = icon(fitKey === 'width' ? 'fit-page' : 'fit-width');
      b.querySelector('.qm-label')!.textContent = fitKey === 'width' ? 'Fit page' : 'Fit width';
    }
  }
}
