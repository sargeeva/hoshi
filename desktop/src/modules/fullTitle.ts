/**
 * PC: hovering a title that is cut off ("The Exiled Heavy Knight Knows How t...")
 * shows all of it in a bubble over the title. One listener for the whole app.
 */
const TITLES = '.anime-entry .anime-title';
const DELAY = 250; // the cover has grown to its hover size by then

export const installFullTitles = () => {
  let bubble: HTMLElement | null = null;
  let on: HTMLElement | null = null;
  let timer = 0;

  const hide = () => {
    window.clearTimeout(timer);
    on = null;
    bubble?.remove();
    bubble = null;
  };

  const show = (title: HTMLElement) => {
    if (!title.isConnected || title.scrollHeight <= title.clientHeight + 2) return;
    const box = title.getBoundingClientRect();
    bubble = document.createElement('div');
    bubble.className = 'full-title';
    bubble.textContent = title.textContent;
    bubble.style.width = `${box.width + 20}px`;
    document.body.append(bubble);
    const { offsetWidth, offsetHeight } = bubble;
    bubble.style.left = `${Math.max(8, Math.min(box.left - 10, window.innerWidth - offsetWidth - 8))}px`;
    bubble.style.top = `${Math.max(8, Math.min(box.top - 6, window.innerHeight - offsetHeight - 8))}px`;
  };

  document.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse') return;
    const title = (event.target as HTMLElement).closest?.(TITLES) as HTMLElement | null;
    if (title === on) return;
    hide();
    if (!title || event.buttons) return;
    on = title;
    timer = window.setTimeout(() => show(title), DELAY);
  });
  document.documentElement.addEventListener('pointerleave', hide);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
};
