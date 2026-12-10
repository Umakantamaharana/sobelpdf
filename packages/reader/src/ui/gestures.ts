/**
 * gestures.ts — Touch gestures that make panels feel native on phones.
 *
 * `swipeToDismiss(el, dir, onDismiss)`: the panel follows a finger dragged
 * towards `dir` (left for the sidebar and the settings drawer, down for the
 * phone action grid) and closes when released far or fast enough; otherwise
 * it springs back. The drag only starts once the finger clearly moves that
 * way, so scrolling inside the panel and taps on its buttons still work.
 *
 * While dragging, the panel's transform is set inline with transitions off.
 * On release the inline style is cleared in the same frame as the close, so
 * the panel's own CSS transition carries on from where the finger left it.
 */

export type SwipeDir = 'left' | 'down';

/** Released past this fraction of the panel's size, it closes. */
const DISTANCE = 0.3;
/** …or flicked faster than this (px per ms). */
const VELOCITY = 0.45;
/** Movement before the gesture decides whether it is a swipe. */
const SLOP = 10;

export function swipeToDismiss(el: HTMLElement, dir: SwipeDir, onDismiss: () => void): void {
  let start: { x: number; y: number; t: number } | null = null;
  let dragging = false;
  let offset = 0;
  let last = { d: 0, t: 0 };

  const size = () => (dir === 'left' ? el.offsetWidth : el.offsetHeight) || 1;
  const place = (d: number) => {
    el.style.transform = dir === 'left' ? `translateX(${-d}px)` : `translateY(${d}px)`;
  };
  const reset = () => {
    el.style.transition = '';
    el.style.transform = '';
  };

  el.addEventListener('touchstart', (e) => {
    // Sliders and a text field being edited keep their own horizontal drags.
    const target = e.target as HTMLElement;
    if (e.touches.length !== 1 || target.closest('input[type="range"], textarea, input:focus, [contenteditable="true"]')) {
      start = null;
      return;
    }
    const t = e.touches[0];
    start = { x: t.clientX, y: t.clientY, t: performance.now() };
    dragging = false;
    offset = 0;
  }, { passive: true });

  el.addEventListener('touchmove', (e) => {
    if (!start || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    // Distance travelled in the closing direction, and across it.
    const along = dir === 'left' ? -dx : dy;
    const across = dir === 'left' ? dy : dx;
    if (!dragging) {
      if (Math.abs(along) < SLOP && Math.abs(across) < SLOP) return;
      // A vertical drag on a scrolled list (or the wrong way) is not ours.
      const scroller = dir === 'down' ? (e.target as HTMLElement).closest<HTMLElement>('.qm-sheet') : null;
      if (along <= 0 || Math.abs(along) < Math.abs(across) * 1.2 || (scroller && scroller.scrollTop > 0)) {
        start = null;
        return;
      }
      dragging = true;
      el.style.transition = 'none';
      last = { d: along, t: performance.now() };
    }
    e.preventDefault();
    offset = Math.max(0, along);
    place(offset);
    const now = performance.now();
    if (now - last.t > 16) last = { d: offset, t: now };
  }, { passive: false });

  const end = () => {
    if (!start) return;
    const wasDragging = dragging;
    start = null;
    dragging = false;
    if (!wasDragging) return;
    const dt = performance.now() - last.t;
    const speed = dt > 0 && dt < 120 ? (offset - last.d) / dt : 0;
    if (offset > size() * DISTANCE || speed > VELOCITY) {
      // Clear the inline transform in the same frame the panel closes: the
      // CSS transition then runs from the finger's position to closed.
      el.style.transition = '';
      onDismiss();
      el.style.transform = '';
    } else {
      reset();
    }
  };
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', () => { start = null; dragging = false; reset(); });
}
