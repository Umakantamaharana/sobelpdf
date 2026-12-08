/**
 * print.ts — Dedicated PDF print pipeline.
 *
 * The screen viewer evicts distant canvases (`KEEP_MARGIN = 4`) and sizes
 * pages to the user's current zoom, spread layout, and dark-mode filter.
 * Calling `window.print()` directly would print blank evicted pages, dark
 * inverted pages, and fixed UI overlays.
 *
 * Instead, `printDocument()` renders each page in turn into ONE scratch canvas
 * at 150 DPI (`intent: 'print'`, the page's own /Rotate plus the user's
 * rotation), composites annotations onto it in paper colours, and encodes it
 * to a JPEG blob shown by an `<img>` in a hidden `#print-container` (the same
 * approach as pdf.js's viewer). Memory stays at about one page bitmap however
 * long the document is. A progress panel (page i / n, Cancel, Esc) is updated
 * on every page; screen rendering is paused meanwhile. Then `body.is-printing`
 * is set, `window.print()` runs, and `afterprint` revokes the blobs.
 *
 * Chrome's own Print (⋮ menu) bypasses all this and would print the live
 * screen, where off-screen pages are blank. `installPrintGuard()` catches that:
 * the native preview shows a one-line notice instead, and when it closes the
 * full pipeline runs and reopens the print dialog with every page.
 *
 * Android app (`platform.files`): its WebView ignores window.print(), so the PDF
 * itself (annotations drawn in) goes to the system print dialog: vector output,
 * no page images to render.
 */

import { PDFViewer } from './pdfViewer';
import { AnnotationManager } from './annotations';
import { dismiss } from '../ui/motion';
import { platform } from '../platform';

/** 150 DPI relative to pdf.js's 72 DPI base scale. */
const PRINT_SCALE = 150 / 72;
/** Fallback resolution (and the projected total time that triggers it). */
const SLOW_PRINT_SCALE = 120 / 72;
const SLOW_JOB_MS = 8_000;
/** Cap for one page's longest bitmap edge (huge posters / drawings). */
const MAX_EDGE_PX = 4096;

let printing = false;
let cancelRequested = false;
let currentTask: { cancel(): void } | null = null;

/** True while a print is being prepared (Esc cancels it). */
export function isPreparingPrint(): boolean {
  return printing;
}

/** Abort the print being prepared, if any. */
export function cancelPrint(): void {
  if (!printing) return;
  cancelRequested = true;
  currentTask?.cancel();
}

function getPrintContainer(): HTMLDivElement {
  let el = document.getElementById('print-container') as HTMLDivElement | null;
  if (!el) {
    el = document.createElement('div');
    el.id = 'print-container';
    document.body.appendChild(el);
  }
  return el;
}

function freeContainer(container: HTMLDivElement): void {
  container.querySelectorAll('img').forEach((img) => {
    if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  });
  container.replaceChildren();
}

/** Glass panel: "Preparing to print · i / n", a bar, and Cancel. */
function buildProgress(total: number): { el: HTMLDivElement; set(done: number): void } {
  const el = document.createElement('div');
  el.className = 'print-progress';
  el.setAttribute('role', 'status');
  const label = document.createElement('div');
  label.className = 'print-progress-label';
  const bar = document.createElement('div');
  bar.className = 'print-progress-bar';
  const fill = document.createElement('div');
  fill.className = 'print-progress-fill';
  bar.appendChild(fill);
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'print-progress-cancel';
  cancel.textContent = 'Cancel';
  cancel.title = 'Stop preparing the print (Esc)';
  cancel.addEventListener('click', cancelPrint);
  el.append(label, bar, cancel);
  document.body.appendChild(el);
  const set = (done: number) => {
    label.textContent = `Preparing to print · ${done} / ${total}`;
    fill.style.width = `${Math.round((done / total) * 100)}%`;
  };
  set(0);
  return { el, set };
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    // JPEG, not PNG: Chrome's print engine embeds JPEG data as-is, while every
    // PNG page is decoded and re-compressed — measured 5–12× slower print
    // preview on large documents (546 pages: 4.3 s vs 21.8 s).
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode page'))), 'image/jpeg', 0.92),
  );
}

function loadImage(img: HTMLImageElement, url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Could not load page image'));
    img.src = url;
  });
}

/** Render all pages into `#print-container`, invoke `window.print()`, then free them. */
export async function printDocument(
  pdf: PDFViewer,
  annot: AnnotationManager,
  toast: (msg: string) => void,
): Promise<void> {
  if (printing) return;
  const doc = pdf.getDocument();
  if (!doc) {
    toast('Open a PDF first');
    return;
  }

  if (platform.files) {
    printing = true;
    try {
      const bytes = await annot.pdfBytes();
      if (bytes) await platform.files.print(bytes, annot.documentName());
    } catch {
      toast('Could not print this PDF');
    } finally {
      printing = false;
    }
    return;
  }

  printing = true;
  cancelRequested = false;
  const container = getPrintContainer();
  freeContainer(container);
  const total = doc.numPages;
  const progress = buildProgress(total);
  // Two scratch canvases: while one page is encoded to JPEG (off the main
  // thread) and decoded, the next one is already rendering into the other.
  const scratch = [document.createElement('canvas'), document.createElement('canvas')];
  const jobs: Promise<void>[] = [];
  let dead = false; // set when this run ends, so late jobs free their blobs
  pdf.setRenderingPaused(true);

  const finish = () => {
    dead = true;
    document.body.classList.remove('is-printing');
    freeContainer(container);
    for (const c of scratch) {
      c.width = 0;
      c.height = 0;
    }
    currentTask = null;
    printing = false;
    pdf.setRenderingPaused(false);
  };

  try {
    await nextFrame(); // let the panel paint before the first heavy render
    let lastYield = performance.now();
    const started = performance.now();
    let dpiScale = PRINT_SCALE;
    for (let pageNum = 1; pageNum <= total; pageNum++) {
      // Abort cleanly if cancelled, or the document was closed or swapped.
      if (cancelRequested || pdf.getDocument() !== doc) break;

      // Slow machine? After a few pages, if the whole job would take long, print
      // the rest at 120 DPI (still crisp text, ~35% fewer pixels to render,
      // encode and lay out in the print preview).
      if (pageNum === 4 && total > 12 && dpiScale === PRINT_SCALE) {
        const perPage = (performance.now() - started) / 3;
        if (perPage * total > SLOW_JOB_MS) dpiScale = SLOW_PRINT_SCALE;
      }

      const slot = scratch[pageNum % 2];
      await jobs[pageNum - 2]; // that canvas must be fully encoded before reuse
      if (cancelRequested || pdf.getDocument() !== doc) break;

      const page = await doc.getPage(pageNum);
      const rotation = (page.rotate + pdf.state.rotation) % 360;
      const vpUnrot = page.getViewport({ scale: 1, rotation: 0 });
      const longest = Math.max(vpUnrot.width, vpUnrot.height);
      const scale = Math.min(dpiScale, MAX_EDGE_PX / longest);
      const vpPrint = page.getViewport({ scale, rotation });

      slot.width = Math.max(1, Math.round(vpPrint.width));
      slot.height = Math.max(1, Math.round(vpPrint.height));
      const ctx = slot.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, slot.width, slot.height);
      const sx = slot.width / vpPrint.width;
      const sy = slot.height / vpPrint.height;
      const task = page.render({
        canvas: slot,
        canvasContext: ctx,
        viewport: vpPrint,
        intent: 'print',
        transform: sx !== 1 || sy !== 1 ? [sx, 0, 0, sy, 0, 0] : undefined,
      });
      currentTask = task;
      await task.promise;
      currentTask = null;
      if (cancelRequested) break;

      await annot.drawPageToCanvas(pageNum, slot, rotation, vpUnrot.width, vpUnrot.height);

      // Sheets are added in page order now; the image fills in when encoded.
      const sheet = document.createElement('div');
      sheet.className = 'print-sheet';
      const img = document.createElement('img');
      img.className = 'print-canvas';
      img.alt = '';
      sheet.appendChild(img);
      container.appendChild(sheet);
      jobs[pageNum - 1] = (async () => {
        const blob = await canvasToBlob(slot);
        const url = URL.createObjectURL(blob);
        if (dead) return void URL.revokeObjectURL(url);
        await loadImage(img, url);
      })();
      // Free the page's parsed resources unless it is also shown on screen.
      if (!pdf.getPageCanvas(pageNum)) page.cleanup();

      progress.set(pageNum);
      // Yield to paint (counter, Cancel) about every 80 ms, not after every page.
      if (performance.now() - lastYield > 80) {
        await nextFrame();
        lastYield = performance.now();
      }
    }
    await Promise.all(jobs);

    dismiss(progress.el);
    if (cancelRequested || pdf.getDocument() !== doc) {
      finish();
      if (cancelRequested) toast('Print cancelled');
      return;
    }
    for (const c of scratch) {
      c.width = 0;
      c.height = 0;
    }
    document.body.classList.add('is-printing');
    window.addEventListener('afterprint', finish, { once: true });
    window.print();
  } catch (err: any) {
    dismiss(progress.el);
    finish();
    if (cancelRequested || err?.name === 'RenderingCancelledException') {
      toast('Print cancelled');
      return;
    }
    console.error('Print failed:', err);
    toast('Could not prepare document for printing');
  }
}

/** Route the browser's own Print command through `printDocument` (see header). */
export function installPrintGuard(
  pdf: PDFViewer,
  annot: AnnotationManager,
  toast: (msg: string) => void,
): void {
  let intercepted = false;
  window.addEventListener('beforeprint', () => {
    if (printing || !pdf.getDocument()) return; // our own pipeline, or nothing open
    intercepted = true;
    document.body.classList.add('native-print');
  });
  window.addEventListener('afterprint', () => {
    if (!intercepted) return;
    intercepted = false;
    document.body.classList.remove('native-print');
    toast('Preparing every page for printing…');
    void printDocument(pdf, annot, toast);
  });
}
