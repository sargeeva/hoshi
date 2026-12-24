import { ipcRenderer } from 'electron';

import { logError } from '../modules/errorLog';
import { applySyncData, collectSyncData, isSameSyncData, mergeSyncData } from '../modules/sync';
import { showSynced } from './pcSync';

/** the sync server (main/syncServer.ts) hands us a phone's or another PC's data to merge */
export const installSyncListener = () => {
  ipcRenderer.on('sync-merge', (_event, id: string, remote: any) => {
    try {
      const local = collectSyncData('PC');
      const merged = mergeSyncData(local, remote);
      const applied = isSameSyncData(local, merged) ? null : applySyncData(merged);
      ipcRenderer.send(`sync-merged-${id}`, merged, null);
      if (applied) showSynced(applied);
    } catch (error: any) {
      logError('Device sync failed', error);
      ipcRenderer.send(`sync-merged-${id}`, null, error?.message ?? String(error));
    }
  });
};
