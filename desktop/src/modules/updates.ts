import axios from 'axios';
import { ipcRenderer } from 'electron';
import Store from 'electron-store';
import { useEffect, useState } from 'react';

import { ensureChosenSource } from './providers/custom';
import { refreshSourceLists } from './providers/sourceLists';
import { isNewer, UPDATE_REPO } from './updateRepo';

/**
 * App updates (Settings > General). PC: main/updates.ts finds, downloads and
 * installs them. Phone: looked up here; the browser downloads the APK and
 * Android asks to install it.
 */

export interface UpdateState {
  status: 'idle' | 'unset' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error';
  version?: string;
  notes?: string;
  /** downloading: 0-100 */
  percent?: number;
  error?: string;
  /** what happened to the source lists that have a link */
  lists?: string;
  /** phone: the APK */
  url?: string;
}

const STORE = new Store();
const AUTO_KEY = 'check_updates';
const EVENT = 'update-state';
const isAndroid = (process as any).platform === 'android';

export const isUpdateCheckOn = () => STORE.get(AUTO_KEY, true) !== false;
export const setUpdateCheckOn = (on: boolean) => STORE.set(AUTO_KEY, on);

let state: UpdateState = { status: 'idle' };
const setState = (next: UpdateState) => {
  state = next;
  window.dispatchEvent(new Event(EVENT));
};

export const useUpdateState = () => {
  const [current, setCurrent] = useState<UpdateState>(state);
  useEffect(() => {
    const onChange = () => setCurrent(state);
    onChange();
    window.addEventListener(EVENT, onChange);
    return () => window.removeEventListener(EVENT, onChange);
  }, []);
  return current;
};

/** found, and not installed yet */
export const hasUpdate = ({ status }: UpdateState) => ['available', 'downloading', 'ready'].includes(status);

const checkOnPhone = async (): Promise<UpdateState> => {
  if (!UPDATE_REPO) return { status: 'unset' };
  try {
    const { data } = await axios.get(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { timeout: 20000 });
    const version = String(data?.tag_name ?? '').replace(/^v/i, '');
    const apk = (data?.assets ?? []).find((a: any) => /\.apk$/i.test(a?.name ?? ''));
    // eslint-disable-next-line global-require
    if (!apk || !isNewer(version, require('../../package.json').version)) return { status: 'current' };
    return { status: 'available', version, notes: String(data.body ?? ''), url: apk.browser_download_url };
  } catch (error: any) {
    // 404: no release yet
    if (error?.response?.status === 404) return { status: 'current' };
    return { status: 'error', error: error?.message ?? String(error) };
  }
};

/** the source lists added by link get their latest version too */
const checkLists = async (): Promise<string | undefined> => {
  try {
    const { count, updated, failed } = await refreshSourceLists();
    if (updated.length) ensureChosenSource();
    if (!count) return undefined;
    return [
      updated.length ? `Source list updated: ${updated.join(', ')}.` : '',
      failed.length ? `Couldn't reach the source list: ${failed.join(', ')}.` : '',
      !updated.length && !failed.length ? 'Source lists are up to date.' : '',
    ]
      .filter(Boolean)
      .join(' ');
  } catch (error) {
    console.log('Source lists:', error);
    return undefined;
  }
};

let looking = false;
export const checkForUpdates = async () => {
  if (looking) return state;
  looking = true;
  if (['downloading', 'ready'].includes(state.status)) {
    // the app's part is done; the lists may still have changed
    await checkLists();
    lastCheck = { at: Date.now(), failed: false };
    looking = false;
    return state;
  }
  // one that's already found stays up while looking for a newer one
  const found = state.status === 'available' ? state : null;
  if (!found) setState({ status: 'checking' });
  try {
    const [next, lists]: [UpdateState, string | undefined] = await Promise.all([
      isAndroid ? checkOnPhone() : ipcRenderer.invoke('update-check'),
      checkLists(),
    ]);
    setState({ ...(found && next.status === 'error' ? found : next), lists });
    lastCheck = { at: Date.now(), failed: next.status === 'error' };
  } catch (error: any) {
    setState(found ?? { status: 'error', error: error?.message ?? String(error) });
    lastCheck = { at: Date.now(), failed: true };
  } finally {
    looking = false;
  }
  return state;
};

/** PC: downloads it, then installs it on the second press. Phone: gets the APK */
export const startUpdate = () => {
  if (isAndroid) {
    if (state.url) window.open(state.url, '_system');
  } else ipcRenderer.invoke(state.status === 'ready' ? 'update-install' : 'update-download');
};

const HOUR = 60 * 60 * 1000;
const RETRY = 5 * 60 * 1000;
let lastCheck = { at: 0, failed: false };

/** when the app starts and once an hour after (sooner if there was no connection) */
export const watchForUpdates = () => {
  if (!isAndroid) ipcRenderer.on('update-state', (_event: unknown, next: UpdateState) => setState(next));
  const look = () => {
    if (looking || !isUpdateCheckOn()) return;
    if (lastCheck.at && Date.now() - lastCheck.at < (lastCheck.failed ? RETRY : HOUR)) return;
    // quietly: "nothing new" and "no connection" are only for when you ask
    checkForUpdates().then(() => !hasUpdate(state) && setState({ status: 'idle' }));
  };
  look();
  // by the clock: one long timer would stand still while the PC or phone sleeps
  window.setInterval(look, 60 * 1000);
  document.addEventListener('visibilitychange', () => !document.hidden && look());
};
