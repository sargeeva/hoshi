// How an anime opens: as a page of its own that fills the window beside / above
// the navigation, or as a pop-up over the tab (PC, Settings > Appearance; on a
// phone the pop-up already fills the screen).
import Store from 'electron-store';

const STORE = new Store();
const FULL_KEY = 'info_page_full';

export const isInfoPageFull = (): boolean =>
  (process as any).platform !== 'android' && STORE.get(FULL_KEY, true) !== false;
export const setInfoPageFull = (full: boolean) => STORE.set(FULL_KEY, full);

/** closes every open info page (they can be stacked: a related show opens on top) */
export const closeInfoPages = () =>
  document
    .querySelectorAll('.modal-page-wrapper.show-page .anime-page button.exit')
    .forEach((exit) => (exit as HTMLElement).click());

/** is this page under another one? (then Esc isn't meant for it) */
export const isUnderInfoPage = (wrapper: HTMLElement | null): boolean => {
  if (!wrapper?.querySelector(':scope > .anime-page.full')) return false;
  const open = document.querySelectorAll('.modal-page-wrapper.show-page:has(> .anime-page)');
  return open[open.length - 1] !== wrapper;
};
