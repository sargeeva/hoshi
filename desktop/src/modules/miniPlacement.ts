import Store from 'electron-store';
import { MutableRefObject, PointerEvent as ReactPointerEvent, useLayoutEffect, useRef, useState } from 'react';

/**
 * Where the miniplayer sits: drag it anywhere, push it past the left or right
 * edge to tuck it away (a strip stays on screen to pull it back), and on PC
 * resize it from its edges.
 */

interface Placement {
  /** distance to the nearest side and to the top or bottom, so it keeps its corner when the window changes */
  side: 'left' | 'right';
  x: number;
  from: 'top' | 'bottom';
  y: number;
  /** only once resized */
  width?: number;
}

interface Box {
  left: number;
  top: number;
  width: number;
}

const STORE = new Store();
const KEY = 'miniplayer_placement';
const PHONE = (process as any).platform === 'android';
const RATIO = 9 / 16;
const MARGIN = PHONE ? 10 : 20;
/** what stays visible when tucked away; wider on phones, whose edge is also the Back swipe */
const STRIP = PHONE ? 48 : 40;
const MIN_WIDTH = 240;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

const cssPixels = (name: string) => parseFloat(getComputedStyle(document.body).getPropertyValue(name)) || 0;

/** same sizes as --mini-width in the styles */
const defaultWidth = () => {
  if (!PHONE) return clamp(window.innerWidth * 0.24, 320, 480);
  if (window.innerHeight <= 520 && window.innerWidth > window.innerHeight) return 230;
  return clamp(window.innerWidth * 0.56, 200, 300);
};

const maxWidth = () => Math.min(window.innerWidth * 0.7, (window.innerHeight - 100) / RATIO);

/** how close to the top and bottom it may go: clear of the window buttons, status bar and phone navigation */
const limits = () =>
  PHONE
    ? { top: cssPixels('--top') + 8, bottom: cssPixels('--bottom') + 80 }
    : { top: cssPixels('--height-window-controls') + 8, bottom: 20 };

const inside = (box: Box): Box => {
  const { top, bottom } = limits();
  const width = clamp(box.width, PHONE ? 200 : MIN_WIDTH, maxWidth());
  return {
    width,
    left: clamp(box.left, MARGIN, window.innerWidth - width - MARGIN),
    top: clamp(box.top, top, window.innerHeight - width * RATIO - bottom),
  };
};

const toBox = (place: Placement | null): Box => {
  const width = clamp((!PHONE && place?.width) || defaultWidth(), PHONE ? 200 : MIN_WIDTH, maxWidth());
  const x = place?.x ?? MARGIN;
  const y = place?.y ?? limits().bottom;
  return inside({
    width,
    left: place?.side === 'left' ? x : window.innerWidth - width - x,
    top: place?.from === 'top' ? y : window.innerHeight - width * RATIO - y,
  });
};

const toPlacement = (box: Box, width?: number): Placement => {
  const right = window.innerWidth - box.left - box.width;
  const bottom = window.innerHeight - box.top - box.width * RATIO;
  return {
    side: box.left < right ? 'left' : 'right',
    x: Math.min(box.left, right),
    from: box.top < bottom ? 'top' : 'bottom',
    y: Math.min(box.top, bottom),
    width,
  };
};

const read = (): Placement | null => {
  const saved = STORE.get(KEY) as Placement | undefined;
  return saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : null;
};

export type Tucked = 'left' | 'right' | null;
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const RESIZE_EDGES: ResizeEdge[] = PHONE ? [] : ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** ref: an element directly inside the player's own box, which is what moves */
export const useMiniPlacement = (ref: MutableRefObject<HTMLElement | null>) => {
  const place = useRef<Placement | null>(read());
  const [tucked, setTuckedState] = useState<Tucked>(null);
  const tuckedRef = useRef<Tucked>(null);
  const dragged = useRef(false);
  const stopRef = useRef<(() => void) | null>(null);

  const setTucked = (side: Tucked) => {
    tuckedRef.current = side;
    setTuckedState(side);
  };

  const element = () => ref.current?.parentElement ?? null;

  const paint = (box: Box) => {
    const target = element();
    if (!target) return;
    target.style.left = `${box.left}px`;
    target.style.top = `${box.top}px`;
    target.style.width = `${box.width}px`;
    target.style.height = `${box.width * RATIO}px`;
  };

  /** where it rests: its place, or that place pushed off the side */
  const restingBox = (): Box => {
    const box = toBox(place.current);
    if (tuckedRef.current === 'left') return { ...box, left: STRIP - box.width };
    if (tuckedRef.current === 'right') return { ...box, left: window.innerWidth - STRIP };
    return box;
  };

  useLayoutEffect(() => {
    const target = element();
    const settle = () => paint(restingBox());
    settle();
    window.addEventListener('resize', settle);
    return () => {
      window.removeEventListener('resize', settle);
      stopRef.current?.();
      // back to the full player's own size
      ['left', 'top', 'width', 'height'].forEach((name) => target?.style.removeProperty(name));
    };
  }, []);

  /** follows the pointer until it is let go; "done" also runs when the drag is interrupted */
  const follow = (
    event: ReactPointerEvent,
    move: (dx: number, dy: number) => void,
    done: (speedX: number, pointerX: number) => void,
  ) => {
    if (event.button !== 0 || !event.isPrimary || stopRef.current) return;
    const { pointerId, clientX, clientY } = event;
    const grip = event.currentTarget as HTMLElement;
    const box = element();
    let last = { x: clientX, time: event.timeStamp };
    let speed = 0;
    let moving = false;
    dragged.current = false;

    const onMove = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      const dx = next.clientX - clientX;
      const dy = next.clientY - clientY;
      if (!moving) {
        if (Math.hypot(dx, dy) < (PHONE ? 8 : 5)) return;
        moving = true;
        dragged.current = true;
        // keeps the drag going over web players and outside the window
        try {
          grip.setPointerCapture(pointerId);
        } catch {
          // already let go
        }
        box?.classList.add('moving');
      }
      const elapsed = next.timeStamp - last.time;
      if (elapsed > 0) speed = (next.clientX - last.x) / elapsed;
      last = { x: next.clientX, time: next.timeStamp };
      move(dx, dy);
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      box?.classList.remove('moving');
      stopRef.current = null;
    };
    const onEnd = (end: PointerEvent) => {
      if (end.pointerId !== pointerId) return;
      stop();
      // a pause before letting go is not a flick
      if (moving) done(end.timeStamp - last.time < 60 ? speed : 0, last.x);
    };
    stopRef.current = stop;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const save = (box: Box, width = place.current?.width) => {
    place.current = toPlacement(inside(box), width);
    STORE.set(KEY, JSON.parse(JSON.stringify(place.current)));
  };

  const startMove = (event: ReactPointerEvent) => {
    const start = restingBox();
    const from = tuckedRef.current;
    const { top, bottom } = limits();
    let box = start;
    follow(
      event,
      (dx, dy) => {
        box = {
          ...start,
          left: clamp(start.left + dx, STRIP - start.width, window.innerWidth - STRIP),
          top: clamp(start.top + dy, top, window.innerHeight - start.width * RATIO - bottom),
        };
        paint(box);
      },
      (speed, pointerX) => {
        // a flick carries on a little: enough to tuck it from near the edge
        const left = box.left + clamp(speed * 100, -0.4 * box.width, 0.4 * box.width);
        const hiddenLeft = -left / box.width;
        const hiddenRight = (left + box.width - window.innerWidth) / box.width;
        // pulled out again: a short pull is enough
        const pulled = from && Math.abs(box.left - start.left) > 40;
        const limit = pulled ? 0.8 : 0.3;
        // or held near its edge and pushed as far as the pointer goes
        const atLeft = !pulled && pointerX < 24 && box.left < 0;
        const atRight = !pulled && pointerX > window.innerWidth - 24 && box.left + box.width > window.innerWidth;
        if (hiddenLeft > limit || atLeft) setTucked('left');
        else if (hiddenRight > limit || atRight) setTucked('right');
        else setTucked(null);
        // tucked away it remembers the same side, fully on screen
        save(box);
        paint(restingBox());
      },
    );
  };

  const startResize = (edge: ResizeEdge) => (event: ReactPointerEvent) => {
    event.stopPropagation();
    const start = restingBox();
    const { top, bottom } = limits();
    const west = edge.includes('w');
    const north = edge.includes('n');
    // the opposite side stays put, so that is how far it can grow
    const roomX = west ? start.left + start.width - MARGIN : window.innerWidth - MARGIN - start.left;
    const roomY = north
      ? start.top + start.width * RATIO - top
      : window.innerHeight - bottom - start.top;
    let box = start;
    follow(
      event,
      (dx, dy) => {
        const byX = edge.includes('e') ? dx : west ? -dx : 0;
        const byY = (edge.includes('s') ? dy : north ? -dy : 0) / RATIO;
        const grow = Math.abs(byX) > Math.abs(byY) ? byX : byY;
        const width = clamp(start.width + grow, MIN_WIDTH, Math.min(maxWidth(), roomX, roomY / RATIO));
        box = {
          width,
          left: west ? start.left + start.width - width : start.left,
          top: north ? start.top + (start.width - width) * RATIO : start.top,
        };
        paint(box);
      },
      () => save(box, box.width),
    );
  };

  const untuck = () => {
    setTucked(null);
    paint(restingBox());
  };

  /** the click that ends a drag is not a click */
  const wasDragged = (detail: number) => {
    const was = dragged.current && detail > 0;
    dragged.current = false;
    return was;
  };

  return { tucked, untuck, startMove, startResize, wasDragged };
};
