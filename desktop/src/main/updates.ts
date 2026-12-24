import { app, BrowserWindow, ipcMain } from 'electron';
import { autoUpdater } from 'electron-updater';

import { isNewer, UPDATE_REPO } from '../modules/updateRepo';
import type { UpdateState } from '../modules/updates';

/**
 * Updates on PC, from the releases of UPDATE_REPO. Nothing is downloaded or
 * installed until it's asked for in Settings > General (modules/updates.ts).
 * HOSHI_UPDATE_TEST: a link to look at instead, for trying it out locally.
 */
const TEST_FEED = process.env.HOSHI_UPDATE_TEST;

const plainText = (html: string) =>
  html
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(p|li|h\d|div)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const messageOf = (error: any) => String(error?.message ?? error).split('\n')[0].slice(0, 200);

export const installUpdates = (getWindow: () => BrowserWindow | null) => {
  let state: UpdateState = { status: 'idle' };
  const setState = (next: UpdateState) => {
    state = next;
    getWindow()?.webContents.send('update-state', next);
    return next;
  };

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  if (TEST_FEED) autoUpdater.setFeedURL({ provider: 'generic', url: TEST_FEED });
  else if (UPDATE_REPO) {
    const [owner, repo] = UPDATE_REPO.split('/');
    autoUpdater.setFeedURL({ provider: 'github', owner, repo });
  }

  // failures come back from the calls below; without a listener they'd be thrown
  autoUpdater.on('error', (error) => console.log('Update:', messageOf(error)));
  autoUpdater.on('download-progress', ({ percent }) => {
    const rounded = Math.floor(percent);
    if (state.status === 'downloading' && rounded !== state.percent) setState({ ...state, percent: rounded });
  });

  ipcMain.handle('update-check', async (): Promise<UpdateState> => {
    if (state.status === 'downloading' || state.status === 'ready') return state;
    if (!app.isPackaged || !(TEST_FEED || UPDATE_REPO)) return setState({ status: 'unset' });
    // the download may be started while this is still looking
    const busy = () => ['downloading', 'ready'].includes(state.status);
    try {
      const result = await autoUpdater.checkForUpdates();
      if (busy()) return state;
      const info = result?.updateInfo;
      if (!info || !isNewer(info.version, app.getVersion())) return setState({ status: 'current' });
      const notes = Array.isArray(info.releaseNotes)
        ? info.releaseNotes.map((n) => n.note ?? '').join('\n')
        : info.releaseNotes ?? '';
      return setState({ status: 'available', version: info.version, notes: plainText(notes) });
    } catch (error) {
      // one that's already found can still be downloaded
      if (busy() || state.status === 'available') return state;
      return setState({ status: 'error', error: messageOf(error) });
    }
  });

  ipcMain.handle('update-download', async () => {
    if (state.status !== 'available') return;
    const { version, notes } = state;
    setState({ status: 'downloading', version, notes, percent: 0 });
    try {
      await autoUpdater.downloadUpdate();
      setState({ status: 'ready', version, notes });
    } catch (error) {
      setState({ status: 'error', error: messageOf(error) });
    }
  });

  // the normal installer window, then Hoshi again
  ipcMain.handle('update-install', () => {
    if (state.status === 'ready') autoUpdater.quitAndInstall(false, true);
  });
};
