import { ipcRenderer } from 'electron';
import toast from 'react-hot-toast';

import { logError } from '../modules/errorLog';
import { LIST_CHANGED_EVENT } from '../modules/localList';
import { applyNavLayout } from '../modules/navLayout';
import {
  applySyncData,
  collectSyncData,
  describeSync,
  isSameSyncData,
  mergeSyncData,
  SyncPayload,
  yieldSettings,
} from '../modules/sync';
import { applyTheme } from '../modules/theme';

/**
 * The PC that joined another one: syncs at the start, when Hoshi gets the
 * focus, shortly after the list or watch history changes, and now and then.
 * The other PC only answers (syncListener.ts); main/pcSync.ts does the
 * talking.
 */

export const PC_SYNC_EVENT = 'hoshi-pc-sync';
const EVERY = 10 * 60 * 1000;
const FOCUS_GAP = 60 * 1000;

export interface JoinedPc {
  id: string;
  name: string;
  host: string;
  pairedAt: number;
  lastSync?: number;
  lastResult?: string;
}

export const getJoinedPcs = async (): Promise<JoinedPc[]> => (await ipcRenderer.invoke('sync-hosts')) ?? [];

/** Electron wraps errors from the main process in its own text */
export const plainError = (error: any) =>
  String(error?.message ?? error).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '');

/** what a sync changed can already be on screen */
export const showSynced = (
  { settings, accountChanged }: { settings: number; accountChanged: boolean },
  restart = false,
) => {
  if (settings) {
    applyTheme();
    applyNavLayout();
  }
  // the sign-in is read at the start; don't stop an episode for it
  if (!accountChanged && !(restart && settings)) return;
  if (document.querySelector('video'))
    toast('Your AniList sign-in or settings changed on another device. Restart Hoshi to apply that.', { duration: 8000 });
  else setTimeout(() => window.location.reload(), 1500);
};

const count = (n: number, one: string) => n && `${n} ${one}${n === 1 ? '' : 's'}`;

let queue: Promise<unknown> = Promise.resolve();
// changes made by a sync itself must not start another one
let appliedAt = 0;
let lastRound = 0;

const syncOnce = async (id: string, first: boolean) => {
  try {
    const sent = collectSyncData('PC');
    const remote = (await ipcRenderer.invoke('sync-with-pc', id, sent)) as SyncPayload;
    // the other PC already merged; again, for anything changed here meanwhile
    const before = collectSyncData('PC');
    const merged = mergeSyncData(before, remote);
    let summary = 'already up to date';
    if (!isSameSyncData(before, merged)) {
      appliedAt = Date.now();
      const applied = applySyncData(merged);
      const { listChanges, episodes } = describeSync(before, merged);
      summary =
        [
          count(listChanges, 'list change'),
          count(episodes, 'episode'),
          count(applied.settings, 'setting'),
          applied.accountChanged && 'AniList sign-in',
        ]
          .filter(Boolean)
          .join(', ') || summary;
      showSynced(applied, first);
    }
    await ipcRenderer.invoke('sync-host-result', id, summary, true);
    return summary;
  } catch (error) {
    const message = plainError(error);
    await ipcRenderer.invoke('sync-host-result', id, message, false);
    throw new Error(message);
  } finally {
    window.dispatchEvent(new CustomEvent(PC_SYNC_EVENT));
  }
};

/** one at a time: two merges at once would undo each other */
export const syncWithPc = (id: string, first = false): Promise<string> => {
  const run = queue.then(() => syncOnce(id, first));
  queue = run.catch(() => {});
  return run;
};

export const joinPc = async (code: string, address: string) => {
  let pc: { id: string; name: string; signedIn: boolean; now: number };
  try {
    pc = await ipcRenderer.invoke('sync-join', code, address);
  } catch (error) {
    throw new Error(plainError(error));
  }
  yieldSettings(pc);
  return { name: pc.name, summary: await syncWithPc(pc.id, true) };
};

export const leavePc = async (id: string) => {
  await ipcRenderer.invoke('sync-leave', id);
  window.dispatchEvent(new CustomEvent(PC_SYNC_EVENT));
};

const syncAll = async () => {
  lastRound = Date.now();
  const pcs = await getJoinedPcs();
  await Promise.all(pcs.map((pc) => syncWithPc(pc.id).catch(() => {}))); // off or away: next time
};
const quietSync = () => syncAll().catch((error) => logError('PC sync failed', error));

const isPlaying = () => [...document.querySelectorAll('video')].some((video) => !video.paused);

let soon: ReturnType<typeof setTimeout> | null = null;
const syncSoon = () => {
  if (Date.now() - appliedAt < 3000) return;
  if (soon) clearTimeout(soon);
  soon = setTimeout(quietSync, 8000);
};

export const installPcSync = () => {
  setTimeout(quietSync, 5000);
  setInterval(() => !isPlaying() && quietSync(), EVERY);
  window.addEventListener('focus', () => {
    if (Date.now() - lastRound > FOCUS_GAP && !isPlaying()) quietSync();
  });
  window.addEventListener(LIST_CHANGED_EVENT, syncSoon);
  // the player sends this when it closes (watch history changed)
  ipcRenderer.on('update-section', (_event, section: string) => {
    if (section === 'history') syncSoon();
  });
};
