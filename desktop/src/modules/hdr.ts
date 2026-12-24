// HDR filter setting (PC): expands the picture's highlights past SDR white
// on an HDR screen. See player/hdrFilter.ts.
import Store from 'electron-store';

const STORE = new Store();

export type HdrMode = 'off' | 'low' | 'medium' | 'high';
export const HDR_STORE_KEY = 'player_hdr';
export const HDR_EVENT = 'hdr-changed';

/** how much brighter than SDR white the brightest highlights get */
export const HDR_PEAK: Record<Exclude<HdrMode, 'off'>, number> = { low: 1.8, medium: 2.5, high: 3.4 };

export const getHdrMode = (): HdrMode => {
  const value = STORE.get(HDR_STORE_KEY, 'off');
  return value === 'low' || value === 'medium' || value === 'high' ? value : 'off';
};

export const setHdrMode = (mode: HdrMode) => {
  STORE.set(HDR_STORE_KEY, mode);
  window.dispatchEvent(new CustomEvent(HDR_EVENT, { detail: mode }));
};

/** the screen can show HDR (Windows HDR on) and the GPU has WebGPU */
export const canShowHdr = () =>
  !!(navigator as any).gpu && window.matchMedia('(dynamic-range: high)').matches;
