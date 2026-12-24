/**
 * Slides a row horizontally with an eased animation. CSS smooth scrolling
 * isn't reliable here (Chromium drops it when Windows animations are off,
 * and snap points can make it jump), so the scroll is animated by hand.
 * Clicking again mid-slide continues from where the last slide was heading.
 */
const targets = new WeakMap<HTMLElement, { target: number; frame: number }>();

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

/** stops a slide where it is (the row was grabbed) */
export const stopSmoothScroll = (el: HTMLElement) => {
  const running = targets.get(el);
  if (!running) return;
  cancelAnimationFrame(running.frame);
  targets.delete(el);
  el.style.scrollSnapType = '';
  el.style.scrollBehavior = '';
};

export const smoothScrollBy = (el: HTMLElement, dx: number, duration = 450) => {
  const running = targets.get(el);
  if (running) cancelAnimationFrame(running.frame);

  const max = el.scrollWidth - el.clientWidth;
  const from = el.scrollLeft;
  const target = Math.max(0, Math.min(max, (running?.target ?? from) + dx));
  if (target === from) {
    targets.delete(el);
    return;
  }

  // snap points / CSS smooth scrolling would fight the animation
  el.style.scrollSnapType = 'none';
  el.style.scrollBehavior = 'auto';

  const start = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / duration);
    el.scrollLeft = from + (target - from) * easeOutCubic(t);
    if (t < 1) {
      targets.set(el, { target, frame: requestAnimationFrame(step) });
    } else {
      targets.delete(el);
      el.style.scrollSnapType = '';
      el.style.scrollBehavior = '';
    }
  };
  targets.set(el, { target, frame: requestAnimationFrame(step) });
};
