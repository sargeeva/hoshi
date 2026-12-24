import { smoothScrollBy, stopSmoothScroll } from './smoothScroll';

/**
 * Rows of covers can be grabbed with the mouse and pulled sideways. One
 * listener for the whole app; touch screens scroll by themselves.
 */

const ROW = '.anime-list-wrapper';
const THRESHOLD = 6; // px before a press counts as dragging instead of a click

export const installDragScroll = () => {
  document.addEventListener('dragstart', (event) => {
    if ((event.target as HTMLElement).closest?.(ROW)) event.preventDefault();
  });

  document.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    const row = (event.target as HTMLElement).closest?.(ROW) as HTMLElement | null;
    if (!row || row.scrollWidth <= row.clientWidth) return;

    stopSmoothScroll(row);
    const startX = event.clientX;
    const startScroll = row.scrollLeft;
    let dragging = false;
    let last = { x: startX, at: event.timeStamp };
    let speed = 0; // px per ms

    const move = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      const dx = e.clientX - startX;
      if (!dragging) {
        if (Math.abs(dx) < THRESHOLD) return;
        dragging = true;
        row.setPointerCapture(e.pointerId);
        row.classList.add('dragging');
        row.style.scrollSnapType = 'none';
        row.style.scrollBehavior = 'auto';
      }
      row.scrollLeft = startScroll - dx;
      const elapsed = e.timeStamp - last.at;
      if (elapsed > 0) {
        speed = speed * 0.4 + ((e.clientX - last.x) / elapsed) * 0.6;
        last = { x: e.clientX, at: e.timeStamp };
      }
    };

    const end = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      row.classList.remove('dragging');
      row.style.scrollSnapType = '';
      row.style.scrollBehavior = '';
      // letting go after a pull must not open the cover under the mouse
      const swallow = (click: MouseEvent) => {
        click.stopPropagation();
        click.preventDefault();
      };
      window.addEventListener('click', swallow, true);
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      // keeps gliding when let go mid-throw
      if (e.timeStamp - last.at < 80 && Math.abs(speed) > 0.2) {
        smoothScrollBy(row, -Math.max(-4, Math.min(4, speed)) * 260, 700);
      }
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
};
