/**
 * print.ts — Dedicated PDF print pipeline.
 *
 * The screen viewer evicts distant canvases (`KEEP_MARGIN = 4`) and sizes
 * pages to the user's current zoom, spread layout, and dark-mode filter.
 * Calling `window.print()` directly would print blank evicted pages, dark
 * inverted pages, and fixed UI overlays.
 *
 * Instead, `printDocument()` renders every page into a hidden `#print-container`
 * at 150 DPI (`intent: 'print'`), composites annotations onto each print canvas
 * in paper colours, activates `body.is-printing`, calls `window.print()`, and
 * frees the print canvases on `afterprint`.
 */

import { PDFViewer } from './pdfViewer';
import { AnnotationManager } from './annotations';

/** 150 DPI relative to pdf.js's 72 DPI base scale. */
const PRINT_SCALE = 150 / 72;

let printing = false;

function getPrintContainer(): HTMLDivElement {
  let el = document.getElementById('print-container') as HTMLDivElement | null;
  if (!el) {
    el = document.createElement('div');
    el.id = 'print-container';
    document.body.appendChild(el);
  }
  return el;
}

function cleanupPrint(container: HTMLDivElement): void {
  document.body.classList.remove('is-printing');
  container.querySelectorAll('canvas').forEach((c) => {
    c.width = 0;
    c.height = 0;
  });
  container.replaceChildren();
  printing = false;
}

/** Render all pages into `#print-container`, invoke `window.print()`, then free bitmaps. */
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

  printing = true;
  const container = getPrintContainer();
  container.replaceChildren();

  const total = doc.numPages;
  const rotation = pdf.state.rotation;
  if (total > 3) toast(`Preparing print (1 / ${total})…`);

  try {
    for (let pageNum = 1; pageNum <= total; pageNum++) {
      // Abort cleanly if the document was closed or swapped mid-preparation.
      if (pdf.getDocument() !== doc) {
        cleanupPrint(container);
        return;
      }

      if (total > 10 && pageNum > 1 && pageNum % 10 === 0) {
        toast(`Preparing print (${pageNum} / ${total})…`);
      }

      const page = await doc.getPage(pageNum);
      const vpUnrot = page.getViewport({ scale: 1, rotation: 0 });
      const vpPrint = page.getViewport({ scale: PRINT_SCALE, rotation });

      const sheet = document.createElement('div');
      sheet.className = 'print-sheet';

      const canvas = document.createElement('canvas');
      canvas.className = 'print-canvas';
      canvas.width = Math.max(1, Math.round(vpPrint.width));
      canvas.height = Math.max(1, Math.round(vpPrint.height));

      const ctx = canvas.getContext('2d', { alpha: false })!;
      const sx = canvas.width / vpPrint.width;
      const sy = canvas.height / vpPrint.height;
      await page.render({
        canvasContext: ctx,
        viewport: vpPrint,
        intent: 'print',
        transform: sx !== 1 || sy !== 1 ? [sx, 0, 0, sy, 0, 0] : undefined,
      }).promise;

      await annot.drawPageToCanvas(pageNum, canvas, rotation, vpUnrot.width, vpUnrot.height);
      sheet.appendChild(canvas);
      container.appendChild(sheet);
    }

    document.body.classList.add('is-printing');
    window.addEventListener('afterprint', () => cleanupPrint(container), { once: true });
    window.print();
  } catch (err) {
    console.error('Print failed:', err);
    cleanupPrint(container);
    toast('Could not prepare document for printing');
  }
}
