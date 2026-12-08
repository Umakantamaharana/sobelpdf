/**
 * darkmode.ts — CSS/SVG-filter dark-mode & color-control engine.
 *
 * Strategy (per the chosen approach): instead of per-pixel canvas work, we drive
 * everything with cheap, GPU-composited CSS filters applied to the page layer:
 *
 *   filter: invert(1) hue-rotate(180deg) brightness(b) contrast(c)
 *
 * The invert+hue-rotate pair flips light/dark while keeping hues roughly correct.
 * (Smart invert is the only mode; the old "Custom colors" tint was removed in
 * settings v2.)
 *
 * `smartImageProtection` keeps photos/diagrams in their original colours: image
 * regions (found from the page's operator list) are copied from the unfiltered
 * page canvas (createImageBitmap, GPU-side) into small unfiltered canvases
 * stacked over the inverted page. They switch instantly (no fade) and are rebuilt on every page render.
 *
 * All values come from settings.darkMode and update live via subscription.
 */

import { settings } from '../core/settings';
import { AppSettings, ColorPreset } from '../core/schema';
import { PDFViewer } from './pdfViewer';

export class DarkModeEngine {
  private root: HTMLElement; // the scroll container whose children are page layers
  private pdf: PDFViewer;
  private styleEl: HTMLStyleElement;
  private unsub: Array<() => void> = [];
  private renderedPages = new Set<number>();

  constructor(root: HTMLElement, pdf: PDFViewer) {
    this.root = root;
    this.pdf = pdf;
    this.styleEl = document.createElement('style');
    this.styleEl.id = 'lumen-darkmode-style';
    document.head.appendChild(this.styleEl);

    this.apply(settings.get<AppSettings['darkMode']>('darkMode'));
    this.unsub.push(settings.subscribe('darkMode', () => this.apply(settings.get('darkMode'))));

    // Re-protect images as each page renders (and after zoom/layout rebuilds).
    this.pdf.onPageRendered((pageNum) => {
      this.renderedPages.add(pageNum);
      void this.updateImageProtection(pageNum);
    });
    // Free the region copies with the page's canvas when it scrolls far away.
    this.pdf.onPageReleased((pageNum) => {
      this.renderedPages.delete(pageNum);
      const wrap = this.pdf.getPageEl(pageNum)?.querySelector<HTMLElement>('.dark-img-wrap');
      if (wrap) this.freeWrap(wrap);
    });
  }

  private activePreset(dm: AppSettings['darkMode']): ColorPreset {
    return dm.presets.find((p) => p.id === dm.activePresetId) ?? dm.presets[0];
  }

  apply(dm: AppSettings['darkMode']): void {
    const on = dm.enabled && dm.mode !== 'off';
    this.root.classList.toggle('dark-active', on);
    // Body-level flag so UI outside the scroller (sidebar thumbnails) follows too.
    document.body.classList.toggle('lumen-dark', on);
    this.root.dataset.darkMode = dm.enabled ? dm.mode : 'off';

    // Image-protection overlays depend on the current dark settings.
    for (const p of this.renderedPages) void this.updateImageProtection(p);

    if (!dm.enabled || dm.mode === 'off') {
      this.styleEl.textContent = '';
      return;
    }

    const b = clamp(dm.brightness, 0.5, 1.5);
    const c = clamp(dm.contrast, 0.5, 1.5);
    const preset = this.activePreset(dm);

    // Page canvases get the inversion filter. The tint layer recolors the result.
    const invertFilter = `invert(1) hue-rotate(180deg) brightness(${b}) contrast(${c})`;

    // What a white page looks like after the filter. Used as the page box
    // background so a page that hasn't painted yet (layout cycle, zoom,
    // scrolling into an evicted page) shows dark instead of flashing white.
    const white = 0;
    const g = Math.round(clamp((white - 0.5) * c + 0.5, 0, 1) * 255);

    const css = `
      @media screen {
        .pdf-scroll.dark-active { background: ${preset.background}; }
        .pdf-scroll.dark-active .pdf-page {
          background: rgb(${g}, ${g}, ${g});
          /* A hairline edge so the whole page (margins included) stays readable
             as a page even when its inverted paper is close to the backdrop. */
          outline: 1px solid rgba(255, 255, 255, 0.14); outline-offset: 0;
        }
        body.lumen-dark { --lumen-bg: ${preset.background}; }
        .pdf-scroll.dark-active .pdf-canvas { filter: ${invertFilter}; }
        body.lumen-dark .sb-thumb { filter: ${invertFilter}; }
      }
    `;
    this.styleEl.textContent = css;
  }

  /**
   * Show image regions with their ORIGINAL pixels under smart invert. Each
   * region gets a small canvas holding a copy of those pixels from the freshly
   * rendered (unfiltered) page canvas; it sits above the inverted page canvas
   * and carries no filter, so photos and figures appear exactly as printed.
   * No transition: protection on = original image, off = inverted image.
   * Rebuilt on every render (the page canvas is replaced each time) and freed
   * when the viewer evicts the page.
   */
  private async updateImageProtection(pageNum: number): Promise<void> {
    const el = this.pdf.getPageEl(pageNum);
    if (!el) return;
    const existing = el.querySelector<HTMLElement>('.dark-img-wrap');
    const dm = settings.get<AppSettings['darkMode']>('darkMode');
    const wanted = dm.enabled && dm.mode === 'smart-invert' && dm.smartImageProtection;
    if (!wanted) {
      if (existing) this.freeWrap(existing);
      return;
    }
    const src = this.pdf.getPageCanvas(pageNum);
    if (!src || !src.width) return;
    // Already built from this exact canvas (e.g. a brightness nudge): keep it.
    if (existing && this.wrapSource.get(existing) === src) return;
    const regions = await this.pdf.getImageRegions(pageNum);
    // The page may have re-rendered or been evicted while the regions loaded.
    if (this.pdf.getPageCanvas(pageNum) !== src) return;
    const current = el.querySelector<HTMLElement>('.dark-img-wrap');
    if (current) this.freeWrap(current);
    if (!regions.length) return;

    const rot = this.pdf.pageRotation(pageNum);
    const W = src.width;
    const H = src.height;
    const wrap = document.createElement('div');
    wrap.className = 'dark-img-wrap';
    const jobs: Promise<void>[] = [];
    for (const r of regions) {
      const f = rotateRect(r, rot);
      const x0 = Math.max(0, Math.floor(f.x * W));
      const y0 = Math.max(0, Math.floor(f.y * H));
      const x1 = Math.min(W, Math.ceil((f.x + f.w) * W));
      const y1 = Math.min(H, Math.ceil((f.y + f.h) * H));
      if (x1 - x0 < 2 || y1 - y0 < 2) continue;
      const c = document.createElement('canvas');
      c.className = 'pdf-image-protect';
      c.width = x1 - x0;
      c.height = y1 - y0;
      jobs.push(
        // createImageBitmap copies on the GPU without stalling the page (a
        // 2D drawImage into a small canvas forces a synchronous GPU read-back).
        createImageBitmap(src, x0, y0, c.width, c.height).then((bmp) => {
          const ctx = c.getContext('bitmaprenderer');
          if (ctx) ctx.transferFromImageBitmap(bmp);
          else {
            c.getContext('2d')?.drawImage(bmp, 0, 0);
            bmp.close();
          }
        }),
      );
      c.style.left = `${(x0 / W) * 100}%`;
      c.style.top = `${(y0 / H) * 100}%`;
      c.style.width = `${(c.width / W) * 100}%`;
      c.style.height = `${(c.height / H) * 100}%`;
      wrap.appendChild(c);
    }
    if (!wrap.childElementCount) return;
    await Promise.all(jobs).catch(() => {});
    // Re-check: the page may have re-rendered while the copies were made.
    if (this.pdf.getPageCanvas(pageNum) !== src) return this.freeWrap(wrap);
    el.querySelector<HTMLElement>('.dark-img-wrap')?.remove();
    this.wrapSource.set(wrap, src);
    // Right above the page canvas, below the text layer (selection stays visible).
    src.insertAdjacentElement('afterend', wrap);
  }

  private wrapSource = new WeakMap<HTMLElement, HTMLCanvasElement>();

  private freeWrap(wrap: HTMLElement): void {
    wrap.querySelectorAll('canvas').forEach((c) => {
      c.width = 0;
      c.height = 0;
    });
    wrap.remove();
  }

  // ---- Command-facing controls -----------------------------------------

  async toggle(): Promise<void> {
    await settings.set('darkMode.enabled', !settings.get<boolean>('darkMode.enabled'));
  }

  async nudgeBrightness(delta: number): Promise<void> {
    const v = clamp(settings.get<number>('darkMode.brightness') + delta, 0.5, 1.5);
    await settings.set('darkMode.brightness', round2(v));
  }

  async nudgeContrast(delta: number): Promise<void> {
    const v = clamp(settings.get<number>('darkMode.contrast') + delta, 0.5, 1.5);
    await settings.set('darkMode.contrast', round2(v));
  }

  destroy(): void {
    this.unsub.forEach((u) => u());
    this.styleEl.remove();
  }
}

/** Activate a preset: enable dark mode and restore its brightness/contrast. */
export async function applyPreset(p: ColorPreset): Promise<void> {
  const patch: Record<string, unknown> = { 'darkMode.enabled': true, 'darkMode.activePresetId': p.id };
  if (p.brightness != null) patch['darkMode.brightness'] = p.brightness;
  if (p.contrast != null) patch['darkMode.contrast'] = p.contrast;
  await settings.patch(patch);
}

/** Map a rect in fractions of the unrotated page to the page as displayed
 *  after a clockwise rotation of `rot` degrees. */
function rotateRect(r: { x: number; y: number; w: number; h: number }, rot: number) {
  switch (rot) {
    case 90: return { x: 1 - (r.y + r.h), y: r.x, w: r.h, h: r.w };
    case 180: return { x: 1 - (r.x + r.w), y: 1 - (r.y + r.h), w: r.w, h: r.h };
    case 270: return { x: r.y, y: 1 - (r.x + r.w), w: r.h, h: r.w };
    default: return r;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
