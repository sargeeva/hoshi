import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, shell, utilityProcess } from 'electron';
import fs from 'fs';
import path from 'path';

import { openUrl } from '../webRequest';
import { createDownloads, EpisodeRequest, SaveRequest } from './store';

/**
 * Downloads (Settings > Experiments). The page finds the stream and decides
 * what's next (modules/downloads.ts); this saves it (./store.ts).
 */

const defaultRoot = () => path.join(app.getPath('videos'), 'Hoshi');

const runRepack = (from: string, to: string, signal: AbortSignal): Promise<{ seconds: number }> => {
  const worker = path.join(__dirname, 'repackWorker.js');
  // (a development run has no bundle of its own for it)
  if (!fs.existsSync(worker)) return import('./repack').then(({ repack }) => repack(from, to));
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(worker, [], { serviceName: 'Hoshi Downloads', stdio: 'ignore' });
    const stop = () => child.kill();
    signal.addEventListener('abort', stop, { once: true });
    child.once('message', (message: any) => {
      if (message?.ok) resolve(message.result);
      else reject(new Error(message?.error ?? 'Saving the video failed'));
      child.kill();
    });
    child.once('exit', () => {
      signal.removeEventListener('abort', stop);
      reject(new Error('Saving the video stopped early'));
    });
    child.postMessage({ from, to });
  });
};

export const initDownloads = (
  getWindow: () => BrowserWindow | null,
  headersFor: (url: string) => Record<string, string> | undefined,
) => {
  let awake: number | null = null;
  const downloads = createDownloads({
    // the same headers the player's requests get
    open: (url, headers, stream) => openUrl(url, { ...(headersFor(url) ?? headersFor(stream) ?? {}), ...headers }),
    repack: runRepack,
    onProgress: (id, done, bytes) => {
      const window = getWindow();
      if (window && !window.isDestroyed()) window.webContents.send('download-progress', { id, done, bytes });
    },
    onBusy: (busy) => {
      if (busy && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
      else if (!busy && awake !== null) {
        powerSaveBlocker.stop(awake);
        awake = null;
      }
    },
  });

  ipcMain.handle('download-save', (_event, request: SaveRequest) => downloads.start(request));
  ipcMain.handle('download-cancel', (_event, requests: EpisodeRequest[]) => downloads.cancel(requests));
  ipcMain.handle('download-pause', (_event, id: string) => downloads.pause(id));
  ipcMain.handle('download-erase', (_event, root: string, id: number, dubbed: boolean, episodes?: number[]) =>
    downloads.erase(root, id, dubbed, episodes),
  );
  ipcMain.handle('downloads-default-folder', () => defaultRoot());
  ipcMain.handle('downloads-list', (_event, root: string) => downloads.list(root));
  ipcMain.handle('download-play', (_event, root: string, id: number, episode: number, dubbed: boolean) =>
    downloads.play(root, id, episode, dubbed),
  );
  ipcMain.handle('downloads-pick-folder', async (event, current: string) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: 'Where should episodes be downloaded?',
      defaultPath: fs.existsSync(current) ? current : undefined,
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
    };
    const result = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('downloads-open-folder', async (_event, root: string, animeId?: number, dubbed?: boolean) => {
    const anime = animeId
      ? (await downloads.list(root)).find((a) => a.id === animeId && a.dubbed === dubbed)
      : undefined;
    const folder = anime?.folder ?? path.resolve(root);
    await fs.promises.mkdir(folder, { recursive: true }).catch(() => {});
    return shell.openPath(folder);
  });
};
