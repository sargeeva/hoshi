// Frame generation setting (PC): off, 60 or 120 fps. The runtime is a
// download (Settings > Playback); see main/framegen.ts and player/frameGen.ts.
import Store from 'electron-store';

const STORE = new Store();

export type FrameGenMode = 'off' | '60' | '120';
export const FRAMEGEN_STORE_KEY = 'framegen_target';
export const FRAMEGEN_EVENT = 'framegen-changed';

export interface FrameGenStatus {
  supported: boolean;
  installed: boolean;
  version: string | null;
  runtime: string;
  model: string;
  downloadSize: number;
}

export const getFrameGenMode = (): FrameGenMode => {
  const value = STORE.get(FRAMEGEN_STORE_KEY, 'off');
  return value === '60' || value === '120' ? value : 'off';
};

export const setFrameGenMode = (mode: FrameGenMode) => {
  STORE.set(FRAMEGEN_STORE_KEY, mode);
  window.dispatchEvent(new CustomEvent(FRAMEGEN_EVENT, { detail: mode }));
};

const DEVICE_KEY = 'framegen_device';

/** the graphics chips in this PC, and which one RIFE runs on (null: not tried yet) */
export const getFrameGenDevice = async (): Promise<{ gpus: string[]; id: number | null }> => {
  // eslint-disable-next-line global-require
  const { ipcRenderer } = require('electron');
  const gpus: string[] = await ipcRenderer.invoke('framegen-gpus').catch(() => []);
  const saved = STORE.get(DEVICE_KEY, null) as { gpus: string; id: number } | null;
  return { gpus, id: saved && saved.gpus === gpus.join() ? saved.id : null };
};
export const rememberFrameGenDevice = (gpus: string[], id: number) => STORE.set(DEVICE_KEY, { gpus: gpus.join(), id });

/** the refresh rate of the screen Hoshi is on */
export const getScreenHz = (): Promise<number> => {
  // eslint-disable-next-line global-require
  const { ipcRenderer } = require('electron');
  return ipcRenderer.invoke('screen-hz').catch(() => 60);
};

let cached: Promise<FrameGenStatus | null> | null = null;
/** the runtime's state (asked once per run: installing restarts Hoshi) */
export const getFrameGenStatus = (): Promise<FrameGenStatus | null> => {
  if ((process as any).platform !== 'win32') return Promise.resolve(null);
  if (!cached) {
    // eslint-disable-next-line global-require
    const { ipcRenderer } = require('electron');
    cached = ipcRenderer.invoke('framegen-status').catch(() => null);
  }
  return cached!;
};
