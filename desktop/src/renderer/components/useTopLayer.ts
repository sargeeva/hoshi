import '../../styles/topLayer.css';

import { RefObject, useLayoutEffect, useRef } from 'react';

/**
 * Puts an open menu in the browser's top layer: above everything on the page
 * and never cut off, whatever z-index or overflow its parents have. It stays
 * where it is in the DOM, so its styles and outside-click checks keep working.
 */
export const showOnTop = (element: HTMLElement | null) => {
  if (!element?.showPopover) return;
  element.classList.add('top-layer');
  element.popover = 'manual';
  if (!element.matches(':popover-open')) element.showPopover();
};

/** ref for a right-click menu: on top, and moved back inside the window if it sticks out */
export const showMenuAt = (x: number, y: number) => (element: HTMLElement | null) => {
  if (!element) return;
  showOnTop(element);
  const { style } = element;
  style.left = `${Math.max(8, Math.min(x, window.innerWidth - element.offsetWidth - 8))}px`;
  style.top = `${Math.max(8, Math.min(y, window.innerHeight - element.offsetHeight - 8))}px`;
};

interface TopLayerOptions {
  align?: 'left' | 'right';
  /** space between the anchor and the menu */
  gap?: number;
  minWidth?: number;
}

const EDGE = 8;

/** for a menu that hangs from a button or field: give the returned ref to the menu */
export const useTopLayer = (
  open: boolean,
  anchorRef: RefObject<HTMLElement>,
  { align = 'left', gap = 0, minWidth = 0 }: TopLayerOptions = {},
) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const anchor = anchorRef.current;
    if (!open || !menu?.showPopover || !anchor) return undefined;
    showOnTop(menu);
    const cssMaxHeight = parseFloat(getComputedStyle(menu).maxHeight) || Infinity;

    const place = () => {
      const box = anchor.getBoundingClientRect();
      const { style } = menu;
      style.setProperty('--anchor-width', `${box.width}px`);
      style.minWidth = `${Math.max(box.width, minWidth)}px`;

      // below the anchor, or above it when there's more room there
      const below = window.innerHeight - box.bottom - gap - EDGE;
      const above = box.top - gap - EDGE;
      const wanted = Math.min(menu.scrollHeight, cssMaxHeight);
      const up = wanted > below && above > below;
      menu.toggleAttribute('data-up', up);
      style.top = up ? 'auto' : `${box.bottom + gap}px`;
      style.bottom = up ? `${window.innerHeight - box.top + gap}px` : 'auto';
      style.maxHeight = `${Math.max(80, Math.min(cssMaxHeight, up ? above : below))}px`;

      const left = align === 'right' ? box.right - menu.offsetWidth : box.left;
      style.right = 'auto';
      // inside the window, but never pushed off an anchor that spans all of it
      const min = Math.min(EDGE, box.left);
      const max = Math.max(window.innerWidth - EDGE, box.right) - menu.offsetWidth;
      style.left = `${Math.max(min, Math.min(left, max))}px`;

      // the anchor faded out (player controls): the menu goes with it
      const seen = anchor.checkVisibility?.({ opacityProperty: true } as any) ?? true;
      style.visibility = seen && inView ? '' : 'hidden';
    };

    // ...and when it's scrolled out of its list
    let inView = true;
    const viewObserver = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      place();
    });
    viewObserver.observe(anchor);
    const sizeObserver = new ResizeObserver(place);
    sizeObserver.observe(anchor);
    sizeObserver.observe(menu);
    const onScroll = (event: Event) => {
      if (!menu.contains(event.target as Node)) place();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    // for anything that moves without a scroll or resize (animations, fading)
    const timer = window.setInterval(place, 250);
    place();
    return () => {
      viewObserver.disconnect();
      sizeObserver.disconnect();
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
      window.clearInterval(timer);
    };
  }, [open, align, gap, minWidth]);

  return menuRef;
};
