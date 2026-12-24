// Navigation style (PC, Settings > Appearance): a sidebar on the left that
// collapses to icons (the default), or the floating bar at the bottom. Classes on <html>
// do the layout (styles/MainNavbar.css), so the pages need no changes.
import Store from 'electron-store';

const STORE = new Store();

export type NavLayout = 'bottom' | 'sidebar';
export const NAV_LAYOUT_EVENT = 'nav-layout-changed';
const LAYOUT_KEY = 'nav_layout';
const COLLAPSED_KEY = 'nav_sidebar_collapsed';
const HOVER_KEY = 'nav_sidebar_hover';

export const getNavLayout = (): NavLayout => (STORE.get(LAYOUT_KEY) === 'bottom' ? 'bottom' : 'sidebar');
export const isSidebarCollapsed = () => STORE.get(COLLAPSED_KEY, false) === true;

/**
 * collapsed until the mouse is over it, then it opens over the page. On unless
 * turned off, or the sidebar was already opened / collapsed by hand
 */
export const isSidebarOnHover = () => STORE.get(HOVER_KEY, !STORE.has(COLLAPSED_KEY)) === true;

export const applyNavLayout = () => {
  const sidebar = getNavLayout() === 'sidebar';
  const { classList } = document.documentElement;
  classList.toggle('nav-sidebar', sidebar);
  classList.toggle('nav-collapsed', sidebar && (isSidebarOnHover() || isSidebarCollapsed()));
  classList.toggle('nav-hover', sidebar && isSidebarOnHover());
};

const changed = () => {
  applyNavLayout();
  window.dispatchEvent(new CustomEvent(NAV_LAYOUT_EVENT));
};

export const setNavLayout = (layout: NavLayout) => {
  STORE.set(LAYOUT_KEY, layout);
  changed();
};

export const setSidebarCollapsed = (collapsed: boolean) => {
  STORE.set(COLLAPSED_KEY, collapsed);
  changed();
};

export const setSidebarOnHover = (on: boolean) => {
  STORE.set(HOVER_KEY, on);
  changed();
};
