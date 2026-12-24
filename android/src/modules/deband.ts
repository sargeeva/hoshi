// Debanding (Hayase's "Deband" player option): a WebGL shader from the
// video-deband library smooths the colour bands that compression leaves in
// gradients (skies, dark scenes), with a touch of grain to hide the steps.
import Store from 'electron-store';

const STORE = new Store();

export const DEBAND_STORE_KEY = 'player_deband';
export const DEBAND_EVENT = 'deband-changed';

export const isDebandOn = () => STORE.get(DEBAND_STORE_KEY, false) === true;

export const setDeband = (on: boolean) => {
  STORE.set(DEBAND_STORE_KEY, on);
  window.dispatchEvent(new CustomEvent(DEBAND_EVENT, { detail: on }));
};

/** WebGL needs WebGL2 and a picture the page may read (not a tainted cross-origin video) */
export const canReadFrames = (video: HTMLVideoElement): boolean => {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) return false;
    context.drawImage(video, 0, 0, 1, 1);
    context.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
};
