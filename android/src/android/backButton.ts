import { App } from '@capacitor/app';

/**
 * Android back gesture: shrinks (or closes) the player, then closes the top-most open page or
 * dialog; on the home screen it sends the app to the background.
 */
const click = (element: Element | null | undefined) => {
  if (!element) return false;
  (element as HTMLElement).click();
  return true;
};

const closePlayer = () => {
  const root = document.getElementById('video-player-root');
  if (!root || !root.children.length) return false;
  // the miniplayer stays: Back is for the page behind it
  if (root.querySelector('.container.mini, .embed-player.mini')) return false;
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
    return true;
  }
  return (
    click(root.querySelector('.embed-back')) ||
    click(root.querySelector('.exit-video')) ||
    // error screen and loading: the player listens for Esc
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) ||
    true
  );
};

const closeTopModal = () => {
  const open = [...document.querySelectorAll('.modal-page-wrapper.show-page')].filter(
    (element) => (element as HTMLElement).style.display !== 'none',
  );
  if (!open.length) return false;
  // highest z-index wins, then the last one in the page
  const top = open
    .map((element, index) => ({
      element,
      index,
      z: Number(getComputedStyle(element).zIndex) || 0,
    }))
    .sort((a, b) => b.z - a.z || b.index - a.index)[0].element;
  // an open discussion goes back to the list of them first
  return click(top.querySelector('.thread-back')) || click(top.querySelector('.exit'));
};

export const installBackButton = () => {
  App.addListener('backButton', () => {
    if (closePlayer()) return;
    if (closeTopModal()) return;
    // any open dropdown
    if (document.querySelector('.audio-select.open, .list-status-button.open')) {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return;
    }
    // a settings page goes back to the list of them
    const back = document.querySelector<HTMLElement>('.settings-back');
    if (back?.offsetParent && click(back)) return;
    // other tabs go back to Home first
    const home = document.querySelector('nav.main a[href="/"]');
    const onHome = home?.querySelector('li')?.classList.contains('active');
    if (home && !onHome) {
      click(home);
      return;
    }
    App.minimizeApp();
  }).catch(() => {});
};
