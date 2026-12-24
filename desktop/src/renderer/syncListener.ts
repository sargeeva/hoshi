import { ipcRenderer } from 'electron';
import toast from 'react-hot-toast';

import { logError } from '../modules/errorLog';
import { applySyncData, collectSyncData, mergeSyncData } from '../modules/sync';

/** the sync server (main/syncServer.ts) hands us the phone's data to merge */
export const installSyncListener = () => {
  ipcRenderer.on('sync-merge', (_event, id: string, remote: any) => {
    try {
      const merged = mergeSyncData(collectSyncData('PC'), remote);
      const { accountChanged } = applySyncData(merged);
      ipcRenderer.send(`sync-merged-${id}`, merged, null);
      // signed in or out on the phone: the app reads that at start
      if (accountChanged) {
        if (document.querySelector('video')) toast('AniList sign-in changed on your phone. Restart Hoshi to apply it.', { duration: 8000 });
        else setTimeout(() => window.location.reload(), 1000);
      }
    } catch (error: any) {
      logError('Phone sync failed', error);
      ipcRenderer.send(`sync-merged-${id}`, null, error?.message ?? String(error));
    }
  });
};
