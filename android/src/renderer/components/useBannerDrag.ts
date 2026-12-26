import { useRef } from 'react';

const THRESHOLD = 6; // px before a press counts as dragging instead of a click
const FLICK = 0.4; // px per ms: a quick pull is enough, however short

const place = (index: number, offset = 0) => `translateX(calc(${-index * 100}% + ${offset}px))`;

/**
 * The banners on Discover can be pulled sideways with the mouse or a finger.
 * Up and down still scrolls the page (touch-action in Slideshow.css).
 */
export const useBannerDrag = (index: number, count: number, onGo: (index: number) => void) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const onPointerDown = (event: React.PointerEvent) => {
    const wrapper = wrapperRef.current;
    if (!wrapper || !event.isPrimary || event.button !== 0 || count < 2) return;
    // the name can be selected with the mouse to copy it
    if (event.pointerType === 'mouse' && (event.target as HTMLElement).closest('.anime-title')) return;

    const { pointerId, clientX: startX } = event;
    let last = { x: startX, at: event.timeStamp };
    let speed = 0;

    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      if (!dragging.current) {
        if (Math.abs(dx) < THRESHOLD) return;
        dragging.current = true;
        wrapper.setPointerCapture(pointerId);
        wrapper.classList.add('dragging');
      }
      // nothing more on that side: it gives way only a little
      const atEnd = (index === 0 && dx > 0) || (index === count - 1 && dx < 0);
      wrapper.style.transform = place(index, atEnd ? dx * 0.25 : dx);
      const elapsed = e.timeStamp - last.at;
      if (elapsed > 0) {
        speed = speed * 0.4 + ((e.clientX - last.x) / elapsed) * 0.6;
        last = { x: e.clientX, at: e.timeStamp };
      }
    };

    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging.current) return;
      dragging.current = false;
      wrapper.classList.remove('dragging');

      const dx = e.clientX - startX;
      const flicked = e.timeStamp - last.at < 80 && Math.abs(speed) > FLICK && speed * dx > 0;
      let next = index;
      if (e.type === 'pointerup' && (flicked || Math.abs(dx) > wrapper.clientWidth * 0.2))
        next = Math.max(0, Math.min(count - 1, index - Math.sign(dx)));
      wrapper.style.transform = place(next);
      if (next !== index) onGo(next);

      // letting go after a pull must not press what is under the pointer
      const swallow = (click: MouseEvent) => {
        click.stopPropagation();
        click.preventDefault();
      };
      window.addEventListener('click', swallow, true);
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  return { wrapperRef, dragging, onPointerDown, transform: place(index) };
};
