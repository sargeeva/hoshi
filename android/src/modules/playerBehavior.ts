import { ipcRenderer } from 'electron';
import Store from 'electron-store';

/** Settings > Playback: what the player does by itself */
const STORE = new Store();
const isAndroid = (process as any).platform === 'android';

/* ---------- pausing when Hoshi isn't the active window ---------- */
export type AwayMode = 'off' | 'pause' | 'resume';
const AWAY_KEY = 'pause_when_away';

/** 'resume' also plays again on the way back */
export const getAwayMode = (): AwayMode => {
  const mode = STORE.get(AWAY_KEY, 'off') as AwayMode;
  return mode === 'pause' || mode === 'resume' ? mode : 'off';
};
export const setAwayMode = (mode: AwayMode) => STORE.set(AWAY_KEY, mode);

let active = true;
const listeners = new Set<(active: boolean) => void>();
const changed = (now: boolean) => {
  if (now === active) return;
  active = now;
  listeners.forEach((listener) => listener(now));
};
// the page's own blur event also fires when a web player inside it is
// clicked, so on PC the window itself tells (main.ts)
if (isAndroid) document.addEventListener('visibilitychange', () => changed(!document.hidden));
else ipcRenderer.on('window-active', (_event: unknown, now: boolean) => changed(now));

export const isWindowActive = () => active;
export const onWindowActive = (listener: (active: boolean) => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/* ---------- hiding the controls once the mouse rests ---------- */
const HIDE_KEY = 'controls_hide_delay';
export const HIDE_DELAYS = [500, 1000, 1500, 2000, 3000, 5000];

/** in milliseconds */
export const getHideDelay = (): number => {
  const saved = Number(STORE.get(HIDE_KEY));
  return HIDE_DELAYS.includes(saved) ? saved : 1000;
};
export const setHideDelay = (ms: number) => STORE.set(HIDE_KEY, ms);
