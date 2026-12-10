/**
 * annotations.ts — Annotation layer + middle-click eraser.
 *
 * Tools: text highlight / underline / strikethrough (from the text layer
 * selection), freehand pen, rectangle, and arrow. Sticky notes, text boxes,
 * images ("stamps": select, move, resize, crop) and pdf-lib export.
 *
 * Coordinate model (scale-independent, so annotations survive zoom with no
 * re-render): text marks store page-relative fractions [0..1]; vector strokes
 * store PDF points against an SVG `viewBox="0 0 W H"`. Both layers are sized to
 * the page element, so a browser zoom just rescales them.
 *
 * Middle mouse button = instant eraser. Holding the wheel button and dragging
 * deletes any stroke/mark it passes over, without leaving the current tool —
 * globally when enabled in settings, otherwise only in annotation mode.
 *
 * Drive sync (sync/engine.ts) listens to saves (`onSaved`) and pushes merged
 * results from other devices back in (`applyRemote`).
 */

import { dismiss } from '../ui/motion';
import { icon } from '../ui/icons';
import type { FontFamily } from '../core/schema';

/** Version of the saved annotation format (bump + migrate in load() on change). */
export const ANNOT_FORMAT_VERSION = 1;

/** CSS stacks for the text-box / note font families (local fonts only). */
export const FONT_STACKS: Record<FontFamily, string> = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  serif: 'Georgia, Cambria, "Times New Roman", Times, serif',
  mono: 'ui-monospace, "SF Mono", "Cascadia Mono", Consolas, "Liberation Mono", monospace',
  hand: '"Segoe Print", "Bradley Hand", "Comic Sans MS", "Comic Neue", cursive',
};
import { PDFViewer } from './pdfViewer';
import { settings } from '../core/settings';
import { platform } from '../platform';

const SVGNS = 'http://www.w3.org/2000/svg';

export type AnnotTool =
  | 'none' | 'highlight' | 'underline' | 'strike' | 'pen' | 'rectangle' | 'ellipse' | 'arrow'
  | 'note' | 'textbox' | 'stamp' | 'eraser';

interface FracRect { x: number; y: number; w: number; h: number } // 0..1 of page
interface Pt { x: number; y: number } // PDF points
interface Box { x: number; y: number; w: number; h: number } // PDF points

type Annot =
  | { id: string; page: number; type: 'highlight' | 'underline' | 'strike'; color: string; opacity: number; rects: FracRect[] }
  | { id: string; page: number; type: 'pen'; color: string; width: number; points: Pt[] }
  | { id: string; page: number; type: 'rectangle'; color: string; width: number; box: Box }
  | { id: string; page: number; type: 'ellipse'; color: string; width: number; box: Box }
  | { id: string; page: number; type: 'arrow'; color: string; width: number; from: Pt; to: Pt }
  | { id: string; page: number; type: 'note'; color: string; at: Pt; text: string; fontPts?: number; fontFamily?: FontFamily }
  | { id: string; page: number; type: 'textbox'; color: string; at: Pt; text: string; fontPts: number; fontFamily?: FontFamily }
  | { id: string; page: number; type: 'stamp'; box: Box; dataUrl: string };

interface Overlay { rot: HTMLDivElement; hl: HTMLDivElement; svg: SVGSVGElement; dom: HTMLDivElement; pageW: number; pageH: number }

type StampAnnot = Extract<Annot, { type: 'stamp' }>;
type StampState = { box: Box; dataUrl: string };
type UndoOp =
  | { kind: 'add'; annots: Annot[] }
  | { kind: 'del'; annots: Annot[] }
  /** An image moved, resized or cropped in place (same object, new geometry). */
  | { kind: 'edit'; annot: StampAnnot; before: StampState; after: StampState };

export class AnnotationManager {
  private pdf: PDFViewer;
  private toast: (m: string) => void;

  private annots: Annot[] = [];
  private overlays = new Map<number, Overlay>();
  private undoStack: UndoOp[] = [];
  private redoStack: UndoOp[] = [];

  private active = false;
  private tool: AnnotTool = 'none';
  private idSeq = 0;
  private idTag = Math.random().toString(36).slice(2, 6);
  private savedListeners = new Set<(annots: Annot[]) => void>();
  private saveTimer: number | undefined;

  // drawing gesture state
  private drawing: { pageNum: number; annot: Annot; preview: SVGElement; origin: Pt } | null = null;
  // erasing gesture state
  private erasing: { deleted: Annot[] } | null = null;
  // stamp image awaiting placement
  private pendingStamp: { dataUrl: string; aspect: number } | null = null;

  constructor(pdf: PDFViewer, toast: (m: string) => void = () => {}) {
    this.pdf = pdf;
    this.toast = toast;
    this.tool = settings.get<AnnotTool>('annotation.defaultTool') as AnnotTool;

    // A click anywhere but on the selected image deselects it.
    document.addEventListener('pointerdown', (e) => {
      if (!this.selectedStamp) return;
      const t = e.target as Element | null;
      if (t?.closest?.(`.annot-stamp[data-id="${this.selectedStamp}"], .stamp-crop`)) return;
      this.selectStamp(null);
    }, true);

    // Re-attach overlays whenever a page (re)renders (e.g. after a layout change).
    this.pdf.onPageRendered((pageNum) => void this.renderPage(pageNum));

    // Middle-button eraser works even outside the per-page SVG, so listen high up.
    window.addEventListener('pointerdown', this.onGlobalPointerDown, true);
    window.addEventListener('pointermove', this.onGlobalPointerMove, true);
    window.addEventListener('pointerup', this.onGlobalPointerUp, true);
    // Suppress the browser's middle-click autoscroll puck.
    window.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
    window.addEventListener('mousedown', (e) => { if (e.button === 1 && this.middleEraserAllowed()) e.preventDefault(); });

    // Text marks are captured on mouseup when a text tool is active.
    document.addEventListener('mouseup', () => this.captureSelectionMark());

    // Black/white annotations swap with the theme (see swapBW); re-paint all
    // overlays when dark mode flips (not on every brightness/contrast nudge).
    this.dark = isDarkUi();
    settings.subscribe('darkMode', () => {
      const d = isDarkUi();
      if (d === this.dark) return;
      this.dark = d;
      for (const p of this.overlays.keys()) void this.renderPage(p);
    });
  }

  private dark = false;
  /** Colour to paint a stored annotation colour with in the current theme. */
  private shown(c: string): string {
    return this.dark ? swapBW(c) : c;
  }
  /** Colour to STORE for a colour picked in the current theme. Annotations are
   *  stored in "paper" (light-theme) colours so export and light mode match; a
   *  white pen picked on a dark page is stored as black, and vice versa. */
  private stored(c: string): string {
    return this.dark ? swapBW(c) : c;
  }

  /** Load persisted annotations for the current document and paint them. */
  async load(): Promise<void> {
    const key = this.storageKey();
    const data = await platform.local.get<any>(key);
    // Stored as { version, annots } so the format can evolve with a migration.
    this.annots = Array.isArray(data?.annots) ? data.annots : [];
    this.idSeq = this.annots.reduce((max, a) => Math.max(max, Number(a.id.split('-')[1]) || 0), 0);
    // Overlays for pages with annotations now; every other page gets its
    // overlay when it renders (onPageRendered) — not N overlays up front.
    const pages = new Set(this.annots.map((a) => a.page));
    for (let p = 1; p <= this.pdf.state.pageCount; p++) {
      if (pages.has(p) || this.pdf.getPageCanvas(p)) void this.renderPage(p);
    }
  }

  // ---- Mode & tool ------------------------------------------------------

  toggleMode(): void {
    this.active = !this.active;
    this.applyInteractivity();
    document.body.classList.toggle('annot-active', this.active);
    if (!this.active) document.body.classList.remove('annot-eraser');
    this.emitTool();
    this.toast(this.active ? 'Annotation mode on' : 'Annotation mode off');
  }

  setTool(tool: AnnotTool): void {
    this.active = true;
    this.tool = tool;
    document.body.classList.add('annot-active');
    document.body.classList.toggle('annot-eraser', tool === 'eraser');
    this.applyInteractivity();
    this.emitTool();
    this.toast(`Tool: ${tool}`);
  }

  isActive(): boolean {
    return this.active;
  }

  getTool(): AnnotTool {
    return this.tool;
  }

  private toolListeners = new Set<(tool: AnnotTool, active: boolean) => void>();
  onToolChange(cb: (tool: AnnotTool, active: boolean) => void): () => void {
    this.toolListeners.add(cb);
    return () => this.toolListeners.delete(cb);
  }
  private emitTool(): void {
    this.toolListeners.forEach((cb) => cb(this.tool, this.active));
  }

  /** Settings dot-path whose color the given tool draws with. */
  colorPathForTool(tool: AnnotTool = this.tool): string | null {
    const slot =
      tool === 'highlight' ? 'highlight'
      : tool === 'underline' || tool === 'strike' ? 'mark'
      : tool === 'pen' ? 'pen'
      : tool === 'rectangle' || tool === 'ellipse' || tool === 'arrow' ? 'shape'
      : tool === 'textbox' ? 'text'
      : tool === 'note' ? 'note'
      : null;
    if (slot) return `annotation.colors.${isDarkUi() ? 'dark' : 'light'}.${slot}`;
    return null;
  }

  /** Decide which layer should receive pointer events for the current tool. */
  private applyInteractivity(): void {
    // Tools that draw/place on the page capture the pointer via the SVG layer.
    const capturing = this.active && ['pen', 'rectangle', 'ellipse', 'arrow', 'eraser', 'note', 'textbox', 'stamp'].includes(this.tool);
    for (const [pageNum, ov] of this.overlays) {
      ov.svg.style.pointerEvents = capturing ? 'auto' : 'none';
      const tl = this.pdf.getPageEl(pageNum)?.querySelector('.textLayer') as HTMLElement | null;
      // text-mark tools need selectable text; capturing tools must not select text
      if (tl) tl.style.pointerEvents = capturing ? 'none' : '';
    }
  }

  // ---- Overlay creation & rendering ------------------------------------

  private async ensureOverlay(pageNum: number): Promise<Overlay | null> {
    const el = this.pdf.getPageEl(pageNum);
    if (!el) return null;
    let ov = this.overlays.get(pageNum);
    if (ov && el.contains(ov.rot)) return ov;

    const { width: pageW, height: pageH } = await this.pdf.getPageSize(pageNum);
    // Page dimensions drive the rotation wrapper's CSS sizing.
    el.style.setProperty('--page-w', String(pageW));
    el.style.setProperty('--page-h', String(pageH));

    // Wrapper is sized to the UNROTATED page and rotated by CSS to align with
    // the rotated canvas, so annotation coords stay rotation-independent.
    const rot = document.createElement('div');
    rot.className = 'annot-rot';
    const hl = document.createElement('div');
    hl.className = 'annot-hl';
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'annot-svg');
    svg.setAttribute('viewBox', `0 0 ${pageW} ${pageH}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const dom = document.createElement('div');
    dom.className = 'annot-dom';
    rot.append(hl, svg, dom);
    el.appendChild(rot);

    ov = { rot, hl, svg, dom, pageW, pageH };
    this.overlays.set(pageNum, ov);
    this.wireSvgDrawing(pageNum, ov);
    this.applyInteractivity();
    return ov;
  }

  private async renderPage(pageNum: number): Promise<void> {
    const ov = await this.ensureOverlay(pageNum);
    if (!ov) return;
    ov.rot.dataset.rot = String(this.pdf.pageRotation(pageNum)); // keep aligned with the canvas (incl. the page's /Rotate)
    ov.hl.replaceChildren();
    ov.svg.replaceChildren();
    ov.dom.replaceChildren();
    for (const a of this.annots) {
      if (a.page !== pageNum) continue;
      this.renderAnnot(ov, a);
    }
  }

  /**
   * Composite all annotations for `pageNum` directly onto a print `<canvas>` in
   * paper (light-theme) colours. Baking onto the canvas avoids Chrome's
   * "Background graphics" stripping, `body.lumen-dark` blend overrides, and
   * DOM-to-paper scaling drift.
   */
  async drawPageToCanvas(
    pageNum: number,
    canvas: HTMLCanvasElement,
    rotation: number,
    pageW: number,
    pageH: number,
  ): Promise<void> {
    const pageAnnots = this.annots.filter((a) => a.page === pageNum);
    if (!pageAnnots.length) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rot = ((rotation % 360) + 360) % 360;
    const swap = rot === 90 || rot === 270;
    const sx = (swap ? canvas.height : canvas.width) / pageW;
    const sy = (swap ? canvas.width : canvas.height) / pageH;

    ctx.save();
    if (rot === 90) {
      ctx.translate(canvas.width, 0);
      ctx.rotate(Math.PI / 2);
    } else if (rot === 180) {
      ctx.translate(canvas.width, canvas.height);
      ctx.rotate(Math.PI);
    } else if (rot === 270) {
      ctx.translate(0, canvas.height);
      ctx.rotate(-Math.PI / 2);
    }
    ctx.scale(sx, sy);

    for (const a of pageAnnots) {
      if (a.type === 'highlight' || a.type === 'underline' || a.type === 'strike') {
        ctx.save();
        if (a.type === 'highlight') {
          ctx.globalCompositeOperation = 'multiply';
          ctx.globalAlpha = a.opacity;
          ctx.fillStyle = a.color;
          for (const r of a.rects) {
            ctx.fillRect(r.x * pageW, r.y * pageH, r.w * pageW, r.h * pageH);
          }
        } else {
          ctx.fillStyle = a.color;
          for (const r of a.rects) {
            const yLine = a.type === 'underline' ? r.y * pageH + r.h * pageH - 1.5 : r.y * pageH + (r.h * pageH) / 2 - 0.75;
            ctx.fillRect(r.x * pageW, yLine, r.w * pageW, 1.5);
          }
        }
        ctx.restore();
      } else if (a.type === 'pen') {
        if (a.points.length < 2) continue;
        ctx.save();
        ctx.strokeStyle = a.color;
        ctx.lineWidth = a.width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(a.points[0].x, a.points[0].y);
        for (let i = 1; i < a.points.length; i++) ctx.lineTo(a.points[i].x, a.points[i].y);
        ctx.stroke();
        ctx.restore();
      } else if (a.type === 'rectangle') {
        ctx.save();
        ctx.strokeStyle = a.color;
        ctx.lineWidth = a.width;
        ctx.strokeRect(a.box.x, a.box.y, a.box.w, a.box.h);
        ctx.restore();
      } else if (a.type === 'ellipse') {
        ctx.save();
        ctx.strokeStyle = a.color;
        ctx.lineWidth = a.width;
        ctx.beginPath();
        ctx.ellipse(
          a.box.x + a.box.w / 2,
          a.box.y + a.box.h / 2,
          Math.abs(a.box.w / 2),
          Math.abs(a.box.h / 2),
          0,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
        ctx.restore();
      } else if (a.type === 'arrow') {
        ctx.save();
        ctx.strokeStyle = a.color;
        ctx.lineWidth = a.width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const ang = Math.atan2(a.to.y - a.from.y, a.to.x - a.from.x);
        const head = Math.max(8, a.width * 4);
        ctx.beginPath();
        ctx.moveTo(a.from.x, a.from.y);
        ctx.lineTo(a.to.x, a.to.y);
        ctx.moveTo(a.to.x - head * Math.cos(ang - Math.PI / 6), a.to.y - head * Math.sin(ang - Math.PI / 6));
        ctx.lineTo(a.to.x, a.to.y);
        ctx.lineTo(a.to.x - head * Math.cos(ang + Math.PI / 6), a.to.y - head * Math.sin(ang + Math.PI / 6));
        ctx.stroke();
        ctx.restore();
      } else if (a.type === 'note') {
        ctx.save();
        const nr = 7;
        ctx.fillStyle = a.color;
        ctx.beginPath();
        ctx.arc(a.at.x, a.at.y, nr, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)';
        ctx.lineWidth = 0.75;
        ctx.stroke();
        if (a.text) {
          const size = Math.min(a.fontPts ?? 9, 24);
          ctx.fillStyle = '#1a1a1a';
          ctx.font = `${size}px ${FONT_STACKS[a.fontFamily ?? 'sans']}`;
          ctx.textBaseline = 'middle';
          drawWrappedText(ctx, a.text, a.at.x + nr + 5, a.at.y, Math.max(40, pageW - a.at.x - nr - 9), size * 1.3);
        }
        ctx.restore();
      } else if (a.type === 'textbox') {
        if (!a.text) continue;
        ctx.save();
        ctx.fillStyle = a.color;
        ctx.font = `${a.fontPts}px ${FONT_STACKS[a.fontFamily ?? 'sans']}`;
        ctx.textBaseline = 'top';
        drawWrappedText(ctx, a.text, a.at.x + 4, a.at.y + 2, Math.max(40, pageW - a.at.x - 8), a.fontPts * 1.35);
        ctx.restore();
      } else if (a.type === 'stamp') {
        try {
          const img = await loadImage(a.dataUrl);
          ctx.drawImage(img, a.box.x, a.box.y, a.box.w, a.box.h);
        } catch {
          // Ignore broken stamp image data during print.
        }
      }
    }

    ctx.restore();
  }

  private renderAnnot(ov: Overlay, a: Annot): void {
    if (a.type === 'highlight' || a.type === 'underline' || a.type === 'strike') {
      for (const r of a.rects) {
        const d = document.createElement('div');
        d.className = `mark mark-${a.type}`;
        d.style.left = `${r.x * 100}%`;
        d.style.width = `${r.w * 100}%`;
        if (a.type === 'highlight') {
          d.style.top = `${r.y * 100}%`;
          d.style.height = `${r.h * 100}%`;
          d.style.background = this.shown(a.color);
          d.style.opacity = String(a.opacity);
        } else {
          const yLine = a.type === 'underline' ? r.y + r.h : r.y + r.h / 2;
          d.style.top = `${yLine * 100}%`;
          d.style.height = `2px`;
          d.style.marginTop = a.type === 'underline' ? '-2px' : '-1px';
          d.style.background = this.shown(a.color);
        }
        d.dataset.id = a.id;
        ov.hl.appendChild(d);
      }
    } else if (a.type === 'pen') {
      const pl = document.createElementNS(SVGNS, 'polyline');
      pl.setAttribute('points', a.points.map((p) => `${p.x},${p.y}`).join(' '));
      pl.setAttribute('fill', 'none');
      pl.setAttribute('stroke', this.shown(a.color));
      pl.setAttribute('stroke-width', String(a.width));
      pl.setAttribute('stroke-linecap', 'round');
      pl.setAttribute('stroke-linejoin', 'round');
      pl.dataset.id = a.id;
      ov.svg.appendChild(pl);
    } else if (a.type === 'rectangle') {
      const r = document.createElementNS(SVGNS, 'rect');
      r.setAttribute('x', String(a.box.x));
      r.setAttribute('y', String(a.box.y));
      r.setAttribute('width', String(a.box.w));
      r.setAttribute('height', String(a.box.h));
      r.setAttribute('fill', 'none');
      r.setAttribute('stroke', this.shown(a.color));
      r.setAttribute('stroke-width', String(a.width));
      r.dataset.id = a.id;
      ov.svg.appendChild(r);
    } else if (a.type === 'ellipse') {
      const e = document.createElementNS(SVGNS, 'ellipse');
      e.setAttribute('cx', String(a.box.x + a.box.w / 2));
      e.setAttribute('cy', String(a.box.y + a.box.h / 2));
      e.setAttribute('rx', String(a.box.w / 2));
      e.setAttribute('ry', String(a.box.h / 2));
      e.setAttribute('fill', 'none');
      e.setAttribute('stroke', this.shown(a.color));
      e.setAttribute('stroke-width', String(a.width));
      e.dataset.id = a.id;
      ov.svg.appendChild(e);
    } else if (a.type === 'arrow') {
      ov.svg.appendChild(this.arrowPath(a));
    } else if (a.type === 'note') {
      const m = document.createElement('div');
      m.className = 'annot-note';
      m.dataset.id = a.id;
      m.style.left = `${(a.at.x / ov.pageW) * 100}%`;
      m.style.top = `${(a.at.y / ov.pageH) * 100}%`;
      m.style.background = this.shown(a.color);
      m.title = a.text || 'Note';
      m.textContent = '🗨';
      m.addEventListener('click', (e) => { e.stopPropagation(); this.openNoteEditor(a, m); });
      this.makeDraggable(m, a.page, (pt) => { (a as any).at = pt; this.scheduleSave(); });
      ov.dom.appendChild(m);
    } else if (a.type === 'textbox') {
      const t = document.createElement('div');
      t.className = 'annot-textbox';
      t.dataset.id = a.id;
      // plaintext-only: Enter inserts a newline instead of <div>/<br> markup.
      t.contentEditable = 'plaintext-only';
      t.spellcheck = false;
      t.dataset.placeholder = 'Type here…';
      t.textContent = a.text;
      t.style.left = `${(a.at.x / ov.pageW) * 100}%`;
      t.style.top = `${(a.at.y / ov.pageH) * 100}%`;
      t.style.color = this.shown(a.color);
      t.style.fontSize = `calc(var(--scale-factor, 1) * ${a.fontPts}px)`;
      t.style.fontFamily = FONT_STACKS[a.fontFamily ?? 'sans'];
      t.addEventListener('input', () => { (a as any).text = t.textContent ?? ''; this.scheduleSave(); });
      this.wireTextbox(t, a);
      ov.dom.appendChild(t);
    } else if (a.type === 'stamp') {
      ov.dom.appendChild(this.stampEl(a, ov));
    }
  }

  // ---- Images (stamps): select, move, resize, crop ----------------------
  //
  // An image is a frame (.annot-stamp) holding the picture, a corner handle
  // and a small toolbar (Crop / Delete) that show while it's selected in
  // annotation mode. Resizing keeps the aspect ratio (Shift: free). Cropping
  // is applied to the stored image itself (a new data URL, box shrunk to
  // match), so the saved format, export and print are unchanged. Every move,
  // resize and crop is one undo step.

  private selectedStamp: string | null = null;

  private stampEl(a: StampAnnot, ov: Overlay): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'annot-stamp';
    wrap.dataset.id = a.id;
    wrap.tabIndex = -1;
    wrap.classList.toggle('is-selected', this.selectedStamp === a.id);
    this.placeStamp(wrap, a, ov);

    const img = document.createElement('img');
    img.src = a.dataUrl;
    img.alt = '';
    img.draggable = false;

    const handle = document.createElement('div');
    handle.className = 'annot-stamp-handle';
    handle.title = 'Drag to resize (hold Shift to stretch)';

    const tools = document.createElement('div');
    tools.className = 'annot-stamp-tools';
    tools.innerHTML =
      `<button type="button" data-act="crop" title="Crop image">${icon('crop')}</button>` +
      `<button type="button" data-act="delete" title="Delete image">${icon('trash')}</button>`;
    tools.addEventListener('pointerdown', (e) => e.stopPropagation());
    tools.addEventListener('click', (e) => {
      const act = (e.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'crop') this.openCropEditor(a);
      else if (act === 'delete') this.deleteStamp(a);
    });

    wrap.append(img, handle, tools);

    // Select on press; a drag that follows moves it (one undo step).
    wrap.addEventListener('pointerdown', (e) => {
      if (!this.active || e.button !== 0 || this.tool === 'eraser') return;
      this.selectStamp(a.id);
      wrap.focus({ preventScroll: true });
      this.trackStampEdit(a);
    }, true);
    this.makeDraggable(wrap, a.page, (pt) => {
      a.box = { ...a.box, x: pt.x, y: pt.y };
      this.scheduleSave();
    });

    handle.addEventListener('pointerdown', (e) => {
      if (!this.active || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.selectStamp(a.id);
      this.trackStampEdit(a);
      const start = this.clientToPt(ov, a.page, e.clientX, e.clientY);
      const b0 = { ...a.box };
      const aspect = b0.w / b0.h || 1;
      const onPm = (ev: PointerEvent) => {
        const p = this.clientToPt(ov, a.page, ev.clientX, ev.clientY);
        const w = Math.max(12, b0.w + (p.x - start.x));
        const h = ev.shiftKey ? Math.max(12, b0.h + (p.y - start.y)) : w / aspect;
        a.box = { ...a.box, w, h };
        this.placeStamp(wrap, a, ov);
      };
      const onPu = () => {
        window.removeEventListener('pointermove', onPm, true);
        window.removeEventListener('pointerup', onPu, true);
        this.scheduleSave();
      };
      window.addEventListener('pointermove', onPm, true);
      window.addEventListener('pointerup', onPu, true);
    });

    wrap.addEventListener('keydown', (e) => {
      if (!this.active || this.selectedStamp !== a.id) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        this.deleteStamp(a);
      }
    });
    return wrap;
  }

  private placeStamp(el: HTMLElement, a: StampAnnot, ov: Overlay): void {
    el.style.left = `${(a.box.x / ov.pageW) * 100}%`;
    el.style.top = `${(a.box.y / ov.pageH) * 100}%`;
    el.style.width = `${(a.box.w / ov.pageW) * 100}%`;
    el.style.height = `${(a.box.h / ov.pageH) * 100}%`;
  }

  private selectStamp(id: string | null): void {
    if (this.selectedStamp === id) return;
    this.selectedStamp = id;
    document.querySelectorAll('.annot-stamp').forEach((el) =>
      el.classList.toggle('is-selected', !!id && (el as HTMLElement).dataset.id === id),
    );
  }

  /** Snapshot an image before a gesture; on release, record one undo step if it changed. */
  private trackStampEdit(a: StampAnnot): void {
    const before: StampState = { box: { ...a.box }, dataUrl: a.dataUrl };
    const onUp = () => {
      window.removeEventListener('pointerup', onUp, true);
      const b = a.box, o = before.box;
      if (b.x === o.x && b.y === o.y && b.w === o.w && b.h === o.h) return;
      this.pushStampEdit(a, before);
    };
    window.addEventListener('pointerup', onUp, true);
  }

  private pushStampEdit(a: StampAnnot, before: StampState): void {
    this.undoStack.push({ kind: 'edit', annot: a, before, after: { box: { ...a.box }, dataUrl: a.dataUrl } });
    this.redoStack = [];
  }

  private deleteStamp(a: StampAnnot): void {
    this.selectStamp(null);
    this.annots = this.annots.filter((x) => x !== a);
    this.undoStack.push({ kind: 'del', annots: [a] });
    this.redoStack = [];
    this.scheduleSave();
    void this.renderPage(a.page);
    this.toast('Image deleted — Ctrl+Z to undo');
  }

  /**
   * Crop dialog: the image with a crop frame (drag inside to move it, drag a
   * corner or edge to resize). Apply re-encodes just the kept part and
   * shrinks the box to match, so the visible part stays where it was.
   */
  private openCropEditor(a: StampAnnot): void {
    dismiss(document.querySelector('.stamp-crop:not(.is-leaving)'));
    const root = document.createElement('div');
    root.className = 'stamp-crop';
    root.innerHTML = `
      <div class="stamp-crop-panel" role="dialog" aria-label="Crop image">
        <div class="stamp-crop-stage"><img alt="" draggable="false"><div class="stamp-crop-shade"></div><div class="stamp-crop-rect">
          <i data-h="nw"></i><i data-h="n"></i><i data-h="ne"></i><i data-h="e"></i>
          <i data-h="se"></i><i data-h="s"></i><i data-h="sw"></i><i data-h="w"></i>
        </div></div>
        <div class="stamp-crop-actions">
          <button type="button" data-act="reset">Reset</button>
          <span></span>
          <button type="button" data-act="cancel">Cancel</button>
          <button type="button" data-act="apply" class="is-primary">Crop</button>
        </div>
      </div>`;
    const stage = root.querySelector<HTMLElement>('.stamp-crop-stage')!;
    const img = root.querySelector('img')!;
    const rectEl = root.querySelector<HTMLElement>('.stamp-crop-rect')!;
    const shade = root.querySelector<HTMLElement>('.stamp-crop-shade')!;
    img.src = a.dataUrl;
    // Show the image as large as fits (small logos/signatures included).
    void img.decode().then(() => {
      const k = Math.min(640 / img.naturalWidth, (innerHeight * 0.62) / img.naturalHeight, (innerWidth - 80) / img.naturalWidth);
      img.style.width = `${Math.round(img.naturalWidth * k)}px`;
      img.style.height = `${Math.round(img.naturalHeight * k)}px`;
    }).catch(() => {});
    // Crop frame in fractions of the image.
    let r = { x: 0, y: 0, w: 1, h: 1 };
    const MIN = 0.04;
    const draw = () => {
      rectEl.style.left = `${r.x * 100}%`;
      rectEl.style.top = `${r.y * 100}%`;
      rectEl.style.width = `${r.w * 100}%`;
      rectEl.style.height = `${r.h * 100}%`;
      // Dim everything outside the frame (a hole cut with even-odd fill).
      const x1 = `${r.x * 100}%`, y1 = `${r.y * 100}%`, x2 = `${(r.x + r.w) * 100}%`, y2 = `${(r.y + r.h) * 100}%`;
      shade.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1} ${y1}, ${x2} ${y1}, ${x2} ${y2}, ${x1} ${y2}, ${x1} ${y1})`;
    };
    draw();

    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const h = (e.target as HTMLElement).dataset.h ?? (rectEl.contains(e.target as Node) ? 'move' : null);
      if (!h) return;
      const box = stage.getBoundingClientRect();
      const r0 = { ...r };
      const sx = e.clientX, sy = e.clientY;
      stage.setPointerCapture(e.pointerId);
      const onPm = (ev: PointerEvent) => {
        const dx = (ev.clientX - sx) / box.width, dy = (ev.clientY - sy) / box.height;
        let { x, y, w, h: hh } = r0;
        if (h === 'move') {
          x = Math.min(1 - w, Math.max(0, x + dx));
          y = Math.min(1 - hh, Math.max(0, y + dy));
        } else {
          if (h.includes('w')) { const nx = Math.min(x + w - MIN, Math.max(0, x + dx)); w += x - nx; x = nx; }
          if (h.includes('e')) w = Math.min(1 - x, Math.max(MIN, w + dx));
          if (h.includes('n')) { const ny = Math.min(y + hh - MIN, Math.max(0, y + dy)); hh += y - ny; y = ny; }
          if (h.includes('s')) hh = Math.min(1 - y, Math.max(MIN, hh + dy));
        }
        r = { x, y, w, h: hh };
        draw();
      };
      const onPu = () => {
        stage.removeEventListener('pointermove', onPm);
        stage.removeEventListener('pointerup', onPu);
        stage.removeEventListener('pointercancel', onPu);
      };
      stage.addEventListener('pointermove', onPm);
      stage.addEventListener('pointerup', onPu);
      stage.addEventListener('pointercancel', onPu);
    });

    const close = () => {
      window.removeEventListener('keydown', onKey, true);
      dismiss(root);
    };
    const apply = async () => {
      close();
      if (r.x <= 0.001 && r.y <= 0.001 && r.w >= 0.999 && r.h >= 0.999) return;
      try {
        await this.cropStamp(a, r);
      } catch (err) {
        console.warn('sobelpdf: crop failed', err);
        this.toast('Could not crop this image');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'Enter') void apply();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    root.addEventListener('pointerdown', (e) => { if (e.target === root) close(); });
    root.querySelector('.stamp-crop-actions')!.addEventListener('click', (e) => {
      const act = (e.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'cancel') close();
      else if (act === 'apply') void apply();
      else if (act === 'reset') { r = { x: 0, y: 0, w: 1, h: 1 }; draw(); }
    });
    document.body.appendChild(root);
  }

  private async cropStamp(a: StampAnnot, r: { x: number; y: number; w: number; h: number }): Promise<void> {
    const im = new Image();
    im.src = a.dataUrl;
    await im.decode();
    const sx = Math.round(r.x * im.naturalWidth), sy = Math.round(r.y * im.naturalHeight);
    const sw = Math.max(1, Math.round(r.w * im.naturalWidth)), sh = Math.max(1, Math.round(r.h * im.naturalHeight));
    const c = document.createElement('canvas');
    c.width = sw;
    c.height = sh;
    c.getContext('2d')!.drawImage(im, sx, sy, sw, sh, 0, 0, sw, sh);
    const jpeg = /^data:image\/jpe?g/i.test(a.dataUrl);
    const before: StampState = { box: { ...a.box }, dataUrl: a.dataUrl };
    const b = a.box;
    a.dataUrl = jpeg ? c.toDataURL('image/jpeg', 0.92) : c.toDataURL('image/png');
    a.box = { x: b.x + r.x * b.w, y: b.y + r.y * b.h, w: r.w * b.w, h: r.h * b.h };
    this.pushStampEdit(a, before);
    this.scheduleSave();
    await this.renderPage(a.page);
  }

  /**
   * Text box interaction: a left click edits (caret at the click), a left drag
   * moves the box (annotation mode only), right-click does nothing — it used to
   * focus the box for editing *and* open the browser menu. Leaving a box empty
   * removes it; Escape finishes editing.
   */
  private wireTextbox(t: HTMLElement, a: Extract<Annot, { type: 'textbox' }>): void {
    t.addEventListener('contextmenu', (e) => e.preventDefault());
    t.addEventListener('focus', () => this.setActiveText(a));
    t.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); t.blur(); }
      e.stopPropagation(); // typing must not trigger viewer shortcuts
    });
    t.addEventListener('blur', () => {
      window.getSelection()?.removeAllRanges();
      if (!(t.textContent ?? '').trim()) this.discard(a);
    });
    t.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); // never reaches the page / placement handlers
      if (e.button !== 0) { e.preventDefault(); return; } // no focus on right/middle click
      if (document.activeElement === t) return; // already editing: let the caret move
      e.preventDefault(); // decide on pointerup: edit (click) or move (drag)
      const ov = this.overlays.get(a.page);
      const sx = e.clientX, sy = e.clientY;
      const start = ov ? this.clientToPt(ov, a.page, sx, sy) : null;
      const at0 = { ...a.at };
      let dragging = false;
      const onPm = (ev: PointerEvent) => {
        if (!ov || !start || !this.active) return;
        if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        dragging = true;
        const now = this.clientToPt(ov, a.page, ev.clientX, ev.clientY);
        a.at = { x: at0.x + (now.x - start.x), y: at0.y + (now.y - start.y) };
        t.style.left = `${(a.at.x / ov.pageW) * 100}%`;
        t.style.top = `${(a.at.y / ov.pageH) * 100}%`;
      };
      const onPu = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', onPm, true);
        window.removeEventListener('pointerup', onPu, true);
        if (dragging) { this.scheduleSave(); return; }
        t.focus();
        placeCaret(t, ev.clientX, ev.clientY);
      };
      window.addEventListener('pointermove', onPm, true);
      window.addEventListener('pointerup', onPu, true);
    });
  }

  /** Drag a placed DOM annotation; reports the new top-left point (PDF points). */
  private makeDraggable(el: HTMLElement, pageNum: number, onMove: (pt: Pt) => void, editable = false): void {
    el.addEventListener('pointerdown', (e) => {
      if (editable && document.activeElement === el) return; // let the caret work
      if (!this.active) return;
      if ((e as PointerEvent).button !== 0 || this.tool === 'eraser') return;
      e.preventDefault();
      e.stopPropagation();
      const ov = this.overlays.get(pageNum)!;
      const start = this.clientToPt(ov, pageNum, e.clientX, e.clientY);
      const el0 = { x: parseFloat(el.style.left) , y: parseFloat(el.style.top) };
      const onPm = (ev: PointerEvent) => {
        const now = this.clientToPt(ov, pageNum, ev.clientX, ev.clientY);
        const nx = ((el0.x / 100) * ov.pageW) + (now.x - start.x);
        const ny = ((el0.y / 100) * ov.pageH) + (now.y - start.y);
        el.style.left = `${(nx / ov.pageW) * 100}%`;
        el.style.top = `${(ny / ov.pageH) * 100}%`;
        onMove({ x: nx, y: ny });
      };
      const onPu = () => {
        window.removeEventListener('pointermove', onPm, true);
        window.removeEventListener('pointerup', onPu, true);
      };
      window.addEventListener('pointermove', onPm, true);
      window.addEventListener('pointerup', onPu, true);
    });
  }

  private arrowPath(a: Extract<Annot, { type: 'arrow' }>): SVGElement {
    const g = document.createElementNS(SVGNS, 'g');
    g.dataset.id = a.id;
    const line = document.createElementNS(SVGNS, 'line');
    line.setAttribute('x1', String(a.from.x));
    line.setAttribute('y1', String(a.from.y));
    line.setAttribute('x2', String(a.to.x));
    line.setAttribute('y2', String(a.to.y));
    line.setAttribute('stroke', this.shown(a.color));
    line.setAttribute('stroke-width', String(a.width));
    line.setAttribute('stroke-linecap', 'round');
    const ang = Math.atan2(a.to.y - a.from.y, a.to.x - a.from.x);
    const head = Math.max(8, a.width * 4);
    const head1 = { x: a.to.x - head * Math.cos(ang - Math.PI / 6), y: a.to.y - head * Math.sin(ang - Math.PI / 6) };
    const head2 = { x: a.to.x - head * Math.cos(ang + Math.PI / 6), y: a.to.y - head * Math.sin(ang + Math.PI / 6) };
    const poly = document.createElementNS(SVGNS, 'polyline');
    poly.setAttribute('points', `${head1.x},${head1.y} ${a.to.x},${a.to.y} ${head2.x},${head2.y}`);
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', this.shown(a.color));
    poly.setAttribute('stroke-width', String(a.width));
    poly.setAttribute('stroke-linecap', 'round');
    poly.setAttribute('stroke-linejoin', 'round');
    g.append(line, poly);
    return g;
  }

  // ---- Text-selection marks --------------------------------------------

  private captureSelectionMark(): void {
    if (!this.active || !['highlight', 'underline', 'strike'].includes(this.tool)) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const pageEl = (range.startContainer.parentElement as HTMLElement)?.closest('.pdf-page') as HTMLElement | null;
    if (!pageEl) return;
    const pageNum = Number(pageEl.dataset.page);
    const ov = this.overlays.get(pageNum);
    const pw = ov?.pageW ?? 1;
    const ph = ov?.pageH ?? 1;
    // Collect boxes from the selected TEXT only. range.getClientRects() also
    // returns the border box of every fully-selected <span>, on top of the
    // rects of the text inside it, so multi-line selections were painted twice
    // (darker, doubled underlines). Rects are kept in page points so lines can
    // be merged regardless of rotation.
    const boxes: FracRect[] = [];
    for (const cr of textRects(range, pageEl)) {
      if (cr.width < 1 || cr.height < 1) continue;
      // Map two opposite corners through the rotation; a screen-axis-aligned rect
      // stays axis-aligned under 90° steps, so min/extent recovers the rect.
      const a = this.clientToFrac(pageNum, cr.left, cr.top);
      const b = this.clientToFrac(pageNum, cr.right, cr.bottom);
      boxes.push({
        x: Math.min(a.fx, b.fx) * pw,
        y: Math.min(a.fy, b.fy) * ph,
        w: Math.abs(b.fx - a.fx) * pw,
        h: Math.abs(b.fy - a.fy) * ph,
      });
    }
    const rects: FracRect[] = mergeLineRects(boxes).map((r) => ({ x: r.x / pw, y: r.y / ph, w: r.w / pw, h: r.h / ph }));
    if (!rects.length) return;
    const type = this.tool as 'highlight' | 'underline' | 'strike';
    this.add({
      id: this.newId(),
      page: pageNum,
      type,
      color: this.stored(settings.get<string>(this.colorPathForTool(this.tool)!)),
      opacity: settings.get<number>('annotation.highlightOpacity'),
      rects,
    });
    sel.removeAllRanges();
  }

  // ---- Placement (note / textbox / stamp) ------------------------------

  private async placeAt(pageNum: number, ov: Overlay, clientX: number, clientY: number): Promise<void> {
    const at = this.clientToPt(ov, pageNum, clientX, clientY);
    if (this.tool === 'note') {
      const a: Annot = { id: this.newId(), page: pageNum, type: 'note', color: this.stored(settings.get<string>(this.colorPathForTool('note')!)), at, text: '', ...this.defaultTextStyle() };
      await this.add(a);
      const el = this.overlays.get(pageNum)?.dom.querySelector(`[data-id="${a.id}"]`) as HTMLElement | null;
      if (el) this.openNoteEditor(a, el);
    } else if (this.tool === 'textbox') {
      const a: Annot = { id: this.newId(), page: pageNum, type: 'textbox', color: this.stored(settings.get<string>(this.colorPathForTool('textbox')!)), at, text: '', ...this.defaultTextStyle() };
      // add() re-renders the overlay asynchronously; the old code looked the
      // element up before it existed, so the new box never got focus.
      await this.add(a);
      const el = this.overlays.get(pageNum)?.dom.querySelector(`[data-id="${a.id}"]`) as HTMLElement | null;
      el?.focus();
    } else if (this.tool === 'stamp') {
      if (!this.pendingStamp) { void this.loadStamp(); return; }
      const w = 160, h = w / this.pendingStamp.aspect;
      const a: StampAnnot = { id: this.newId(), page: pageNum, type: 'stamp', box: { x: at.x, y: at.y, w, h }, dataUrl: this.pendingStamp.dataUrl };
      this.selectedStamp = a.id;
      await this.add(a);
      this.toast('Drag the corner to resize · Crop from the image toolbar');
    }
  }

  /** Open a file picker for a stamp/signature image, then await a click to place. */
  async loadStamp(): Promise<void> {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const dataUrl = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.readAsDataURL(file); });
      const aspect = await new Promise<number>((res) => { const im = new Image(); im.onload = () => res(im.naturalWidth / im.naturalHeight || 1); im.src = dataUrl; });
      this.pendingStamp = { dataUrl, aspect };
      this.setTool('stamp');
      this.toast('Click on the page to place the image');
    };
    input.click();
  }

  private openNoteEditor(a: Extract<Annot, { type: 'note' }>, marker: HTMLElement): void {
    dismiss(document.querySelector('.annot-note-editor:not(.is-leaving)'));
    const panel = document.createElement('div');
    panel.className = 'annot-note-editor';
    const rect = marker.getBoundingClientRect();
    panel.style.left = `${Math.min(rect.right + 8, window.innerWidth - 260)}px`;
    panel.style.top = `${Math.max(12, rect.top)}px`;
    const ta = document.createElement('textarea');
    ta.value = a.text;
    ta.style.fontFamily = FONT_STACKS[a.fontFamily ?? 'sans'];
    ta.style.fontSize = `${a.fontPts ?? 14}px`;
    this.setActiveText(a);
    ta.placeholder = 'Write a note…';
    ta.addEventListener('input', () => { a.text = ta.value; marker.title = ta.value; this.scheduleSave(); });
    const close = document.createElement('button');
    close.textContent = 'Done';
    close.addEventListener('click', () => dismiss(panel));
    panel.append(ta, close);
    document.body.appendChild(panel);
    ta.focus();
  }

  // ---- Vector drawing ---------------------------------------------------

  private wireSvgDrawing(pageNum: number, ov: Overlay): void {
    ov.svg.addEventListener('pointerdown', (e) => {
      if (e.button === 1) return; // middle button handled globally (eraser)
      if (!this.active) return;
      if (this.tool === 'eraser') {
        this.startErase();
        this.eraseAt(pageNum, e.clientX, e.clientY);
        ov.svg.setPointerCapture(e.pointerId);
        return;
      }
      if (['note', 'textbox', 'stamp'].includes(this.tool)) {
        e.preventDefault();
        if (e.button !== 0) return; // right-click must not place anything
        // A click outside a text box / note being edited just finishes editing;
        // it used to also drop a brand-new box where you clicked.
        const activeEl = document.activeElement as HTMLElement | null;
        const editor = document.querySelector('.annot-note-editor:not(.is-leaving)');
        if (activeEl?.classList.contains('annot-textbox') || editor) {
          activeEl?.blur();
          dismiss(editor);
          return;
        }
        void this.placeAt(pageNum, ov, e.clientX, e.clientY);
        return;
      }
      if (!['pen', 'rectangle', 'ellipse', 'arrow'].includes(this.tool)) return;
      e.preventDefault();
      ov.svg.setPointerCapture(e.pointerId);
      const p = this.clientToPt(ov, pageNum, e.clientX, e.clientY);
      const color = this.stored(settings.get<string>(this.colorPathForTool(this.tool)!));
      const width = settings.get<number>('annotation.penWidth');
      let annot: Annot;
      if (this.tool === 'pen') annot = { id: this.newId(), page: pageNum, type: 'pen', color, width, points: [p] };
      else if (this.tool === 'rectangle') annot = { id: this.newId(), page: pageNum, type: 'rectangle', color, width, box: { x: p.x, y: p.y, w: 0, h: 0 } };
      else if (this.tool === 'ellipse') annot = { id: this.newId(), page: pageNum, type: 'ellipse', color, width, box: { x: p.x, y: p.y, w: 0, h: 0 } };
      else annot = { id: this.newId(), page: pageNum, type: 'arrow', color, width, from: p, to: p };
      const preview = document.createElementNS(SVGNS, 'g');
      ov.svg.appendChild(preview);
      this.drawing = { pageNum, annot, preview, origin: p };
      this.updatePreview(ov, p);
    });

    ov.svg.addEventListener('pointermove', (e) => {
      if (this.erasing) return void this.eraseAt(pageNum, e.clientX, e.clientY);
      if (!this.drawing || this.drawing.pageNum !== pageNum) return;
      const p = this.clientToPt(ov, pageNum, e.clientX, e.clientY);
      const a = this.drawing.annot;
      const o = this.drawing.origin;
      if (a.type === 'pen') a.points.push(p);
      else if (a.type === 'rectangle' || a.type === 'ellipse') a.box = { x: Math.min(o.x, p.x), y: Math.min(o.y, p.y), w: Math.abs(p.x - o.x), h: Math.abs(p.y - o.y) };
      else if (a.type === 'arrow') a.to = p;
      this.updatePreview(ov, p);
    });

    const finish = (e: PointerEvent) => {
      if (this.erasing) return void this.endErase();
      if (!this.drawing) return;
      const a = this.drawing.annot;
      this.drawing.preview.remove();
      this.drawing = null;
      ov.svg.releasePointerCapture?.(e.pointerId);
      const trivial =
        (a.type === 'pen' && a.points.length < 2) ||
        ((a.type === 'rectangle' || a.type === 'ellipse') && a.box.w < 2 && a.box.h < 2) ||
        (a.type === 'arrow' && Math.hypot(a.to.x - a.from.x, a.to.y - a.from.y) < 3);
      if (!trivial) this.add(a);
    };
    ov.svg.addEventListener('pointerup', finish);
    ov.svg.addEventListener('pointercancel', finish);
  }

  private updatePreview(_ov: Overlay, _p: Pt): void {
    if (!this.drawing) return;
    this.drawing.preview.replaceChildren();
    const a = this.drawing.annot;
    const el = this.renderToFragment(a);
    if (el) this.drawing.preview.appendChild(el);
  }

  private renderToFragment(a: Annot): SVGElement | null {
    const tmp = document.createElementNS(SVGNS, 'g');
    const fake: Overlay = { rot: document.createElement('div'), hl: document.createElement('div'), svg: tmp as unknown as SVGSVGElement, dom: document.createElement('div'), pageW: 0, pageH: 0 };
    if (a.type === 'pen' || a.type === 'rectangle' || a.type === 'ellipse' || a.type === 'arrow') {
      this.renderAnnot(fake, a);
      return tmp;
    }
    return null;
  }

  // ---- Eraser -----------------------------------------------------------

  private middleEraserAllowed(): boolean {
    const cfg = settings.get<any>('annotation.middleClickEraser');
    return cfg?.enabled && (cfg.global || this.active);
  }

  private lastMiddleDown = 0;

  private onGlobalPointerDown = (e: PointerEvent) => {
    if (e.button !== 1 || !this.middleEraserAllowed()) return;
    const pageEl = (e.target as HTMLElement)?.closest?.('.pdf-page') as HTMLElement | null;
    if (!pageEl) return;
    e.preventDefault();
    e.stopPropagation();
    // Double middle-click on a page = erase everything (undoable).
    const now = performance.now();
    if (now - this.lastMiddleDown < 350) {
      this.lastMiddleDown = 0;
      this.endErase();
      this.clearAll();
      return;
    }
    this.lastMiddleDown = now;
    this.startErase();
    this.eraseAt(Number(pageEl.dataset.page), e.clientX, e.clientY);
  };
  private onGlobalPointerMove = (e: PointerEvent) => {
    if (!this.erasing || !(e.buttons & 4)) return; // bit 4 = middle button held
    const pageEl = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement)?.closest?.('.pdf-page') as HTMLElement | null;
    if (pageEl) this.eraseAt(Number(pageEl.dataset.page), e.clientX, e.clientY);
  };
  private onGlobalPointerUp = (e: PointerEvent) => {
    if (this.erasing && e.button === 1) this.endErase();
  };

  private startErase(): void {
    if (!this.erasing) this.erasing = { deleted: [] };
  }
  private endErase(): void {
    if (this.erasing?.deleted.length) {
      this.undoStack.push({ kind: 'del', annots: this.erasing.deleted });
      this.redoStack = [];
      this.scheduleSave();
    }
    this.erasing = null;
  }

  private eraseAt(pageNum: number, clientX: number, clientY: number): void {
    const ov = this.overlays.get(pageNum);
    if (!ov) return;
    const p = this.clientToPt(ov, pageNum, clientX, clientY);
    const scale = this.pageScale(pageNum);
    const radiusPx = settings.get<number>('annotation.middleClickEraser.radius') ?? 12;
    const r = radiusPx / scale; // points
    const hits = this.annots.filter((a) => a.page === pageNum && this.hitTest(a, p, r, ov));
    if (!hits.length) return;
    const ids = new Set(hits.map((h) => h.id));
    this.annots = this.annots.filter((a) => !ids.has(a.id));
    if (this.erasing) this.erasing.deleted.push(...hits);
    void this.renderPage(pageNum);
  }

  private hitTest(a: Annot, p: Pt, r: number, ov: Overlay): boolean {
    if (a.type === 'pen') {
      for (let i = 1; i < a.points.length; i++) if (distToSeg(p, a.points[i - 1], a.points[i]) <= r + a.width) return true;
      return false;
    }
    if (a.type === 'arrow') return distToSeg(p, a.from, a.to) <= r + a.width;
    if (a.type === 'rectangle') {
      const b = a.box;
      const near = (v: number, lo: number, hi: number) => v >= lo - r && v <= hi + r;
      const onV = near(p.x, b.x, b.x) || near(p.x, b.x + b.w, b.x + b.w);
      const onH = near(p.y, b.y, b.y) || near(p.y, b.y + b.h, b.y + b.h);
      return (onV && p.y >= b.y - r && p.y <= b.y + b.h + r) || (onH && p.x >= b.x - r && p.x <= b.x + b.w + r);
    }
    if (a.type === 'ellipse') {
      const cx = a.box.x + a.box.w / 2, cy = a.box.y + a.box.h / 2;
      const rx = a.box.w / 2 || 1, ry = a.box.h / 2 || 1;
      const d = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry); // ~1 on the ellipse
      return Math.abs(d - 1) <= r / Math.min(rx, ry);
    }
    if (a.type === 'note') return Math.hypot(p.x - a.at.x, p.y - a.at.y) <= r + 11;
    if (a.type === 'textbox') {
      return p.x >= a.at.x - r && p.x <= a.at.x + 120 + r && p.y >= a.at.y - r && p.y <= a.at.y + a.fontPts * 1.5 + r;
    }
    if (a.type === 'stamp') {
      const b = a.box;
      return p.x >= b.x - r && p.x <= b.x + b.w + r && p.y >= b.y - r && p.y <= b.y + b.h + r;
    }
    // text marks: rects are fractions → convert to points for the hit test
    for (const rc of a.rects) {
      const x = rc.x * ov.pageW, y = rc.y * ov.pageH, w = rc.w * ov.pageW, h = rc.h * ov.pageH;
      if (p.x >= x - r && p.x <= x + w + r && p.y >= y - r && p.y <= y + h + r) return true;
    }
    return false;
  }

  // ---- Mutation / undo / persistence -----------------------------------

  private add(a: Annot): Promise<void> {
    this.annots.push(a);
    this.undoStack.push({ kind: 'add', annots: [a] });
    this.redoStack = [];
    this.scheduleSave();
    return this.renderPage(a.page);
  }

  // ---- Text style (text boxes & sticky notes) ---------------------------

  /** The text box / note being edited (or last edited) — font changes apply to it. */
  private activeText: Extract<Annot, { type: 'textbox' | 'note' }> | null = null;
  private textStyleListeners = new Set<() => void>();

  onTextStyleChange(fn: () => void): void {
    this.textStyleListeners.add(fn);
  }

  private setActiveText(a: Extract<Annot, { type: 'textbox' | 'note' }> | null): void {
    this.activeText = a;
    this.textStyleListeners.forEach((fn) => fn());
  }

  private defaultTextStyle(): { fontPts: number; fontFamily: FontFamily } {
    const st = settings.get<{ family: FontFamily; size: number }>('annotation.textStyle');
    return { fontPts: st.size, fontFamily: st.family };
  }

  /** Style shown in the toolbar: the active text's own style, else the default. */
  currentTextStyle(): { family: FontFamily; size: number } {
    const a = this.activeText && this.annots.includes(this.activeText) ? this.activeText : null;
    const d = settings.get<{ family: FontFamily; size: number }>('annotation.textStyle');
    return a ? { family: a.fontFamily ?? 'sans', size: a.fontPts ?? 14 } : d;
  }

  /**
   * Change font family/size: becomes the default for new text boxes/notes and
   * is applied live to the one being edited (without stealing its focus).
   */
  async setTextStyle(patch: Partial<{ family: FontFamily; size: number }>): Promise<void> {
    const next = { ...settings.get<{ family: FontFamily; size: number }>('annotation.textStyle'), ...patch };
    next.size = Math.max(6, Math.min(72, Math.round(next.size)));
    await settings.set('annotation.textStyle', next);
    const a = this.activeText && this.annots.includes(this.activeText) ? this.activeText : null;
    if (a) {
      if (patch.family) a.fontFamily = next.family;
      if (patch.size != null) a.fontPts = next.size;
      if (a.type === 'textbox') {
        const el = this.overlays.get(a.page)?.dom.querySelector<HTMLElement>(`[data-id="${a.id}"]`);
        if (el) {
          el.style.fontFamily = FONT_STACKS[a.fontFamily ?? 'sans'];
          el.style.fontSize = `calc(var(--scale-factor, 1) * ${a.fontPts}px)`;
        }
      } else {
        const ta = document.querySelector<HTMLTextAreaElement>('.annot-note-editor:not(.is-leaving) textarea');
        if (ta) {
          ta.style.fontFamily = FONT_STACKS[a.fontFamily ?? 'sans'];
          ta.style.fontSize = `${a.fontPts}px`;
        }
      }
      this.scheduleSave();
    }
    this.textStyleListeners.forEach((fn) => fn());
  }

  /** Remove every annotation in this PDF as one undoable step. */
  clearAll(): void {
    this.eraseWhere(() => true, 'in this PDF');
  }

  /** Remove the annotations on the current page (undoable). */
  clearPage(page = this.pdf.state.page): void {
    this.eraseWhere((a) => a.page === page, `on page ${page}`);
  }

  /** Remove the annotations that are (at least partly) visible right now. */
  clearInView(): void {
    const view = (document.getElementById('scroll') ?? document.body).getBoundingClientRect();
    const boxes = new Map<number, { x0: number; y0: number; x1: number; y1: number }>();
    for (const [pageNum, ov] of this.overlays) {
      const el = this.pdf.getPageEl(pageNum);
      if (!el || !el.isConnected) continue;
      const r = el.getBoundingClientRect();
      const ix0 = Math.max(r.left, view.left), iy0 = Math.max(r.top, view.top);
      const ix1 = Math.min(r.right, view.right), iy1 = Math.min(r.bottom, view.bottom);
      if (ix1 <= ix0 || iy1 <= iy0) continue;
      // Visible part of the page, back in unrotated page points.
      const a = this.clientToPt(ov, pageNum, ix0, iy0);
      const b = this.clientToPt(ov, pageNum, ix1, iy1);
      boxes.set(pageNum, { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) });
    }
    this.eraseWhere((a) => {
      const v = boxes.get(a.page);
      const ov = this.overlays.get(a.page);
      if (!v || !ov) return false;
      const bb = annotBounds(a, ov.pageW, ov.pageH);
      return bb.x1 >= v.x0 && bb.x0 <= v.x1 && bb.y1 >= v.y0 && bb.y0 <= v.y1;
    }, 'in view');
  }

  /**
   * Erase a set of annotations as ONE undo step. Erasing is undoable on purpose
   * (instead of an "Are you sure?" dialog): a stray double middle-click or a
   * mis-click can't destroy work, and Ctrl+Z restores everything at once.
   */
  private eraseWhere(pred: (a: Annot) => boolean, where: string): void {
    const removed = this.annots.filter(pred);
    if (!removed.length) {
      this.toast(`No annotations ${where}`);
      return;
    }
    this.annots = this.annots.filter((a) => !removed.includes(a));
    this.undoStack.push({ kind: 'del', annots: removed });
    this.redoStack = [];
    dismiss(document.querySelector('.annot-note-editor:not(.is-leaving)'));
    this.rerenderPages(removed);
    this.scheduleSave();
    this.toast(`Erased ${removed.length} annotation${removed.length === 1 ? '' : 's'} ${where} — Ctrl+Z to undo`);
  }

  /** Drop an annotation without an undo entry (e.g. a text box left empty). */
  private discard(a: Annot): void {
    if (this.activeText === a) this.setActiveText(null);
    this.annots = this.annots.filter((x) => x !== a);
    this.undoStack = this.undoStack.filter((op) => !(op.kind === 'add' && op.annots.length === 1 && op.annots[0] === a));
    this.scheduleSave();
    void this.renderPage(a.page);
  }

  undo(): void {
    const op = this.undoStack.pop();
    if (!op) return;
    if (op.kind === 'edit') Object.assign(op.annot, { box: { ...op.before.box }, dataUrl: op.before.dataUrl });
    else if (op.kind === 'add') this.annots = this.annots.filter((a) => !op.annots.includes(a));
    else this.annots.push(...op.annots);
    this.redoStack.push(op);
    this.rerenderPages(op.kind === 'edit' ? [op.annot] : op.annots);
    this.scheduleSave();
  }
  redo(): void {
    const op = this.redoStack.pop();
    if (!op) return;
    if (op.kind === 'edit') Object.assign(op.annot, { box: { ...op.after.box }, dataUrl: op.after.dataUrl });
    else if (op.kind === 'add') this.annots.push(...op.annots);
    else this.annots = this.annots.filter((a) => !op.annots.includes(a));
    this.undoStack.push(op);
    this.rerenderPages(op.kind === 'edit' ? [op.annot] : op.annots);
    this.scheduleSave();
  }

  private rerenderPages(annots: Annot[]): void {
    for (const p of new Set(annots.map((a) => a.page))) void this.renderPage(p);
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      if (settings.get<boolean>('annotation.autosave')) {
        void platform.local.set({ [this.storageKey()]: { version: ANNOT_FORMAT_VERSION, annots: this.annots } });
        this.savedListeners.forEach((fn) => fn(this.annots));
      }
    }, 400);
  }

  // ---- Geometry helpers -------------------------------------------------

  private pageScale(pageNum: number): number {
    const el = this.pdf.getPageEl(pageNum);
    const ov = this.overlays.get(pageNum);
    if (!el || !ov) return 1;
    return el.getBoundingClientRect().width / ov.pageW;
  }

  /** Client coords → fraction of the UNROTATED page (inverse of the page rotation). */
  private clientToFrac(pageNum: number, clientX: number, clientY: number): { fx: number; fy: number } {
    const pr = this.pdf.getPageEl(pageNum)!.getBoundingClientRect();
    const fx = (clientX - pr.left) / pr.width;
    const fy = (clientY - pr.top) / pr.height;
    switch (this.pdf.pageRotation(pageNum)) {
      case 90: return { fx: fy, fy: 1 - fx };
      case 180: return { fx: 1 - fx, fy: 1 - fy };
      case 270: return { fx: 1 - fy, fy: fx };
      default: return { fx, fy };
    }
  }

  private clientToPt(ov: Overlay, pageNum: number, clientX: number, clientY: number): Pt {
    const { fx, fy } = this.clientToFrac(pageNum, clientX, clientY);
    return { x: fx * ov.pageW, y: fy * ov.pageH };
  }

  /** `a-<n>-<tag>`: the per-window tag keeps ids made on two synced devices apart
   *  (load() still reads <n> to continue the sequence). */
  private newId(): string {
    return `a-${++this.idSeq}-${this.idTag}`;
  }
  private storageKey(): string {
    return `sobelpdf.annotations.${this.pdf.fingerprint()}`;
  }

  getAll(): Annot[] {
    return this.annots;
  }

  /** Called after each save with the saved annotations (Drive sync). */
  onSaved(fn: (annots: Annot[]) => void): void {
    this.savedListeners.add(fn);
  }

  /**
   * Replace every annotation with a merged list from Drive sync (already
   * persisted by the caller) and repaint the pages either list touches.
   * Undo history is dropped: its steps may refer to annotations that changed.
   */
  applyRemote(annots: Annot[]): void {
    const pages = new Set([...this.annots, ...annots].map((a) => a.page));
    this.annots = annots.map((a) => structuredClone(a));
    this.idSeq = Math.max(this.idSeq, ...this.annots.map((a) => Number(a.id.split('-')[1]) || 0));
    this.undoStack = [];
    this.redoStack = [];
    this.selectStamp(null);
    for (const p of pages) void this.renderPage(p);
  }

  // ---- Export (bake annotations into a downloadable PDF) ----------------

  /** File name of the open document (without ".pdf"), for downloads. Set by the viewer. */
  fileName = '';

  /** Number of annotations on the open document. */
  count(): number {
    return this.annots.length;
  }

  private downloadName(suffix = ''): string {
    const base = this.fileName.replace(/\.pdf$/i, '').trim() || `document-${this.pdf.fingerprint().slice(0, 8)}`;
    return `${base}${suffix}.pdf`;
  }

  /** Save a PDF: a browser download, or the Android app's Downloads folder. */
  private async saveBytes(bytes: Uint8Array, name: string, done: string): Promise<void> {
    if (platform.files) {
      try {
        const where = await platform.files.save(bytes, name);
        if (where === 'downloads') this.toast(`Saved to Downloads: ${name}`);
      } catch {
        this.toast('Could not save the PDF');
      }
      return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 4000);
    this.toast(done);
  }

  /** Download the PDF exactly as it was opened (no annotations). */
  async downloadOriginal(): Promise<void> {
    const doc = this.pdf.getDocument();
    if (!doc) return;
    await this.saveBytes(await doc.getData(), this.downloadName(), 'Downloading PDF');
  }

  async exportPdf(): Promise<void> {
    // Nothing to bake in: a plain download of the original file.
    if (!this.annots.length) return this.downloadOriginal();
    if (settings.get<boolean>('general.confirmOnExport') && !confirm(`Download this PDF with ${this.annots.length} annotation(s)?`)) return;
    this.toast('Preparing download…');
    const bytes = await this.pdfBytes();
    if (bytes) await this.saveBytes(bytes, this.downloadName(' (annotated)'), 'Downloaded with annotations ✓');
  }

  /** The open PDF with every annotation drawn into it (the original bytes when
   *  there are none). Used by Download and by native printing. */
  async pdfBytes(): Promise<Uint8Array | null> {
    const doc = this.pdf.getDocument();
    if (!doc) return null;
    if (!this.annots.length) return doc.getData();
    const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
    const srcBytes = await doc.getData();
    const out = await PDFDocument.load(srcBytes);
    const font = await out.embedFont(StandardFonts.Helvetica);
    // Same family in the exported PDF (closest of the 14 standard fonts).
    const fontCache = new Map<FontFamily, Awaited<ReturnType<typeof out.embedFont>>>();
    const fontFor = async (f: FontFamily = 'sans') => {
      if (!fontCache.has(f)) {
        const std = f === 'serif' ? StandardFonts.TimesRoman : f === 'mono' ? StandardFonts.Courier : f === 'hand' ? StandardFonts.HelveticaOblique : StandardFonts.Helvetica;
        fontCache.set(f, f === 'sans' ? font : await out.embedFont(std));
      }
      return fontCache.get(f)!;
    };
    const pages = out.getPages();

    for (const a of this.annots) {
      const page = pages[a.page - 1];
      if (!page) continue;
      const { width: W, height: H } = page.getSize();
      const col = (hex: string) => { const [r, g, b] = hexToRgb(hex); return rgb(r, g, b); };
      const flipY = (y: number) => H - y; // PDF.js top-left → pdf-lib bottom-left

      if (a.type === 'highlight' || a.type === 'underline' || a.type === 'strike') {
        for (const r of a.rects) {
          const x = r.x * W, w = r.w * W, yTop = r.y * H, h = r.h * H;
          if (a.type === 'highlight') {
            page.drawRectangle({ x, y: flipY(yTop + h), width: w, height: h, color: col(a.color), opacity: a.opacity });
          } else {
            const yLine = a.type === 'underline' ? yTop + h : yTop + h / 2;
            page.drawLine({ start: { x, y: flipY(yLine) }, end: { x: x + w, y: flipY(yLine) }, thickness: 1.5, color: col(a.color) });
          }
        }
      } else if (a.type === 'pen') {
        for (let i = 1; i < a.points.length; i++) {
          page.drawLine({ start: { x: a.points[i - 1].x, y: flipY(a.points[i - 1].y) }, end: { x: a.points[i].x, y: flipY(a.points[i].y) }, thickness: a.width, color: col(a.color) });
        }
      } else if (a.type === 'rectangle') {
        const { x, y, w, h } = a.box;
        page.drawRectangle({ x, y: flipY(y + h), width: w, height: h, borderColor: col(a.color), borderWidth: a.width });
      } else if (a.type === 'ellipse') {
        page.drawEllipse({ x: a.box.x + a.box.w / 2, y: flipY(a.box.y + a.box.h / 2), xScale: a.box.w / 2, yScale: a.box.h / 2, borderColor: col(a.color), borderWidth: a.width });
      } else if (a.type === 'arrow') {
        page.drawLine({ start: { x: a.from.x, y: flipY(a.from.y) }, end: { x: a.to.x, y: flipY(a.to.y) }, thickness: a.width, color: col(a.color) });
        const ang = Math.atan2(a.to.y - a.from.y, a.to.x - a.from.x);
        const head = Math.max(8, a.width * 4);
        for (const s of [-1, 1]) {
          const hx = a.to.x - head * Math.cos(ang + (s * Math.PI) / 6);
          const hy = a.to.y - head * Math.sin(ang + (s * Math.PI) / 6);
          page.drawLine({ start: { x: a.to.x, y: flipY(a.to.y) }, end: { x: hx, y: flipY(hy) }, thickness: a.width, color: col(a.color) });
        }
      } else if (a.type === 'note') {
        // Round marker to match the on-screen bubble (the old filled square read
        // as a stray box next to the note text).
        const nr = 7;
        page.drawEllipse({ x: a.at.x + nr, y: flipY(a.at.y + nr), xScale: nr, yScale: nr, color: col(a.color) });
        if (a.text) {
          const size = Math.min(a.fontPts ?? 9, 24);
          page.drawText(a.text, { x: a.at.x + 2 * nr + 5, y: flipY(a.at.y + nr + 3), size, font: await fontFor(a.fontFamily), color: rgb(0.1, 0.1, 0.1), maxWidth: W - a.at.x - 2 * nr - 9 });
        }
      } else if (a.type === 'textbox') {
        page.drawText(a.text, { x: a.at.x, y: flipY(a.at.y + a.fontPts), size: a.fontPts, font: await fontFor(a.fontFamily), color: col(a.color), maxWidth: W - a.at.x });
      } else if (a.type === 'stamp') {
        const { bytes, mime } = dataUrlToBytes(a.dataUrl);
        const img = mime.includes('png') ? await out.embedPng(bytes) : await out.embedJpg(bytes);
        page.drawImage(img, { x: a.box.x, y: flipY(a.box.y + a.box.h), width: a.box.w, height: a.box.h });
      }
    }

    return out.save();
  }

  /** File name for printing / saving the current document. */
  documentName(): string {
    return this.downloadName();
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(v, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mime: string } {
  const [head, b64] = dataUrl.split(',');
  const mime = /data:(.*?);/.exec(head)?.[1] ?? 'image/png';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, mime };
}

function distToSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Client rects of the text nodes a range covers (within `scope`), one per
 *  line fragment — never element border boxes. */
function textRects(range: Range, scope: Element): DOMRect[] {
  const out: DOMRect[] = [];
  const root = range.commonAncestorContainer;
  const walkRoot = root.nodeType === Node.TEXT_NODE ? root.parentNode! : root;
  const walker = document.createTreeWalker(walkRoot, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  if (root.nodeType === Node.TEXT_NODE) nodes.push(root as Text);
  else for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  for (const t of nodes) {
    if (!range.intersectsNode(t) || !scope.contains(t) || !t.data.trim()) continue;
    const r = document.createRange();
    r.selectNodeContents(t);
    if (t === range.startContainer) r.setStart(t, range.startOffset);
    if (t === range.endContainer) r.setEnd(t, range.endOffset);
    if (r.collapsed) continue;
    out.push(...Array.from(r.getClientRects()));
  }
  return out;
}

/** Merge boxes on the same line that overlap or nearly touch, so adjacent
 *  text spans don't stack semi-transparent highlight (dark seams). */
function mergeLineRects(rects: FracRect[]): FracRect[] {
  const sorted = [...rects].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x);
  const out: FracRect[] = [];
  for (const r of sorted) {
    const prev = out.find((o) => {
      const overlapY = Math.min(o.y + o.h, r.y + r.h) - Math.max(o.y, r.y);
      const sameLine = overlapY > 0.5 * Math.min(o.h, r.h);
      const gap = Math.max(o.x, r.x) - Math.min(o.x + o.w, r.x + r.w);
      return sameLine && gap < 0.35 * Math.max(o.h, r.h);
    });
    if (!prev) { out.push({ ...r }); continue; }
    const x0 = Math.min(prev.x, r.x), y0 = Math.min(prev.y, r.y);
    const x1 = Math.max(prev.x + prev.w, r.x + r.w), y1 = Math.max(prev.y + prev.h, r.y + r.h);
    Object.assign(prev, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  }
  return out;
}

/** True when the dark page theme (and therefore the dark UI) is on. */
function isDarkUi(): boolean {
  const dm = settings.get<any>('darkMode');
  return !!dm?.enabled && dm?.mode !== 'off';
}

/**
 * Swap (near-)pure black <-> white; every other colour is left as is. Under dark
 * mode the page itself is inverted, so a black pen stroke would vanish into the
 * dark page and a white one would glare. Swapping just these two keeps ink
 * readable in both themes without disturbing real colours.
 */
export function swapBW(c: string): string {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return c;
  const hex = m[1].length === 3 ? m[1].split('').map((ch) => ch + ch).join('') : m[1];
  const ch = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  if (ch.every((v) => v <= 0x14)) return '#ffffff';
  if (ch.every((v) => v >= 0xeb)) return '#000000';
  return c;
}

/** Put the caret in `el` at the given client point (end of text as fallback). */
function placeCaret(el: HTMLElement, x: number, y: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  const r = (document as any).caretRangeFromPoint?.(x, y) as Range | null;
  if (r && el.contains(r.startContainer)) {
    sel.removeAllRanges();
    sel.addRange(r);
    return;
  }
  const end = document.createRange();
  end.selectNodeContents(el);
  end.collapse(false);
  sel.removeAllRanges();
  sel.addRange(end);
}

/** Bounding box of an annotation in page points. */
function annotBounds(a: Annot, pw: number, ph: number): { x0: number; y0: number; x1: number; y1: number } {
  const box = (x: number, y: number, w: number, h: number) => ({ x0: x, y0: y, x1: x + w, y1: y + h });
  switch (a.type) {
    case 'pen': {
      const xs = a.points.map((p) => p.x), ys = a.points.map((p) => p.y);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
    case 'arrow':
      return { x0: Math.min(a.from.x, a.to.x), y0: Math.min(a.from.y, a.to.y), x1: Math.max(a.from.x, a.to.x), y1: Math.max(a.from.y, a.to.y) };
    case 'rectangle':
    case 'ellipse':
    case 'stamp':
      return box(a.box.x, a.box.y, a.box.w, a.box.h);
    case 'note':
      return box(a.at.x - 8, a.at.y - 8, 16, 16);
    case 'textbox': {
      const lines = Math.max(1, a.text.split('\n').length);
      const w = Math.max(24, Math.max(...a.text.split('\n').map((l) => l.length)) * a.fontPts * 0.55);
      return box(a.at.x, a.at.y, w, lines * a.fontPts * 1.3);
    }
    default: {
      const xs = a.rects.flatMap((r) => [r.x * pw, (r.x + r.w) * pw]);
      const ys = a.rects.flatMap((r) => [r.y * ph, (r.y + r.h) * ph]);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
  }
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
): void {
  let cy = y;
  for (const para of text.split('\n')) {
    if (!para) {
      cy += lineHeight;
      continue;
    }
    let line = '';
    for (const word of para.split(/( +)/)) {
      const test = line + word;
      if (line && ctx.measureText(test).width > maxWidth) {
        ctx.fillText(line.trimEnd(), x, cy);
        line = word.trimStart();
        cy += lineHeight;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, x, cy);
    cy += lineHeight;
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image load failed'));
    img.src = src;
  });
}
