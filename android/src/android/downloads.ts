import { registerPlugin } from '@capacitor/core';

import { DownloadItem, DOWNLOADS_EVENT, getDownloadQueue, isOffline, isWaitingForWifi } from '../modules/downloads';
import { isInDownloads } from '../modules/downloadSettings';
import { torrentCommand as engine } from './engine';

/**
 * Downloads on the phone: answers the same ipcRenderer calls as the PC's main
 * process (main/downloads). The saving is done in the app's Node engine
 * (tools/engine/downloads.ts). This also keeps Hoshi running, with a
 * notification that shows how far it is, while the app isn't open.
 */

interface DownloadServicePlugin {
  /** done: 0-100, -1 = no idea yet */
  show(state: { title: string; text: string; done: number }): Promise<void>;
  hide(): Promise<void>;
  addListener(event: 'network', run: (now: { cellular: boolean }) => void): Promise<{ remove: () => void }>;
  /** may Hoshi use Downloads/Hoshi? `ask` opens Android's prompt first */
  folderAccess(options: { ask: boolean }): Promise<{ granted: boolean }>;
  requestPermissions(options: { permissions: string[] }): Promise<unknown>;
}

const DownloadService = registerPlugin<DownloadServicePlugin>('HoshiDownloads');

type Emit = (channel: string, ...args: any[]) => void;

const POLL_MS = 700;
/** how long Hoshi stays awake for a connection to come back */
const WAIT_MS = 10 * 60000;

const zz = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/* ---- the notification ---- */

let shown = '';
let heldSince = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

const describe = (items: DownloadItem[]) => {
  const item = items.find((i) => i.state === 'downloading' || i.state === 'finding') ?? items[0];
  const more = items.length > 1 ? ` · ${items.length - 1} more` : '';
  const running = item.state === 'downloading';
  const text = isOffline()
    ? 'Waiting for the internet'
    : isWaitingForWifi()
      ? 'Waiting for Wi-Fi'
      : running
        ? `${Math.floor(item.done * 100)}%`
        : 'Finding a stream...';
  return {
    title: `${item.title} · Episode ${item.episode}`,
    text: text + more,
    done: running && item.done ? Math.floor(item.done * 100) : -1,
  };
};

const refresh = () => {
  timer = null;
  const items = getDownloadQueue().filter((i) => i.state !== 'failed');
  const held = items.length > 0 && (isOffline() || isWaitingForWifi());
  if (!held) heldSince = 0;
  else if (!heldSince) {
    heldSince = Date.now();
    setTimeout(refresh, WAIT_MS + 1000);
  }
  if (!items.length || (heldSince && Date.now() - heldSince > WAIT_MS)) {
    if (shown) DownloadService.hide().catch(() => {});
    shown = '';
    return;
  }
  // Android only lets an app that's open start this
  if (!shown && document.visibilityState !== 'visible') return;
  const state = describe(items);
  const key = JSON.stringify(state);
  if (key === shown) return;
  shown = key;
  DownloadService.show(state).catch((error) => {
    console.log('Download service:', error);
    shown = '';
  });
};
/** (progress comes in all the time) */
const refreshSoon = () => {
  timer ??= setTimeout(refresh, 1000);
};

let watching = false;
/** from when downloads are turned on */
export const watchDownloads = (emit: Emit) => {
  if (watching) return;
  watching = true;
  window.addEventListener(DOWNLOADS_EVENT, refreshSoon);
  document.addEventListener('visibilitychange', refreshSoon);
  DownloadService.addListener('network', (now) => emit('download-network', now)).catch(() => {});
};

/* ---- the calls ---- */

let asked = false;
/** Android 13+: the notification only shows if it's allowed; downloads work without */
const askForNotifications = () => {
  if (asked) return;
  asked = true;
  DownloadService.requestPermissions({ permissions: ['notifications'] }).catch(() => {});
};

const save = async (emit: Emit, request: any) => {
  askForNotifications();
  await engine('download-start', { request, shared: isInDownloads(), proxy: (window as any).__hoshiProxyBase ?? '' });
  let failures = 0;
  let last = '';
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    await zz(POLL_MS);
    try {
      // eslint-disable-next-line no-await-in-loop
      const state = (await engine('download-state', { id: request.id })) as { done: number; bytes: number; result?: any } | null;
      failures = 0;
      if (!state) return { ok: false, error: 'The download stopped' };
      if (state.result) return state.result;
      const key = `${state.done} ${state.bytes}`;
      if (key !== last) emit('download-progress', { id: request.id, done: state.done, bytes: state.bytes });
      last = key;
    } catch (error: any) {
      failures += 1;
      if (failures >= 5) return { ok: false, error: `The download stopped (${error?.message ?? error})` };
    }
  }
};

export const downloadHandlers = (emit: Emit): Record<string, (...args: any[]) => Promise<unknown>> => ({
  'download-save': (request: any) => save(emit, request),
  'download-pause': (id: string) => engine('download-pause', { id }),
  'download-cancel': (requests: object[]) => engine('download-cancel', { requests }),
  'download-erase': (_root: string, id: number, dubbed: boolean, episodes?: number[]) =>
    engine('download-erase', { id, dubbed, episodes }),
  'downloads-list': () => engine('downloads-list'),
  'downloads-free': () => engine('downloads-free'),
  'downloads-folder-access': async (ask: boolean) => (await DownloadService.folderAccess({ ask })).granted,
  'download-play': (_root: string, id: number, episode: number, dubbed: boolean) =>
    engine('download-play', { id, episode, dubbed }),
});
