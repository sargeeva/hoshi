import { app, BrowserWindow, dialog, ipcMain, utilityProcess, UtilityProcess } from 'electron';
import path from 'path';

/**
 * Starts the torrent engine (release/app/torrent-worker.mjs) as a utility
 * process the first time it's needed and passes the renderer's commands to
 * it. Only used when Settings > Torrent is on.
 */

let worker: UtilityProcess | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

const workerPath = () =>
  app.isPackaged
    ? path.join(app.getAppPath(), 'torrent-worker.mjs')
    : path.join(__dirname, '../../release/app/torrent-worker.mjs');

const start = () => {
  if (worker) return worker;
  const child = utilityProcess.fork(workerPath(), [], {
    serviceName: 'Hoshi Torrent',
    stdio: 'pipe',
  });
  child.stdout?.on('data', (d) => console.log('[torrent]', String(d).trim()));
  child.stderr?.on('data', (d) => console.error('[torrent]', String(d).trim()));
  child.on('message', (msg: any) => {
    const entry = pending.get(msg?.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error));
  });
  child.on('exit', () => {
    if (worker === child) worker = null;
    pending.forEach((p) => p.reject(new Error('The torrent engine stopped')));
    pending.clear();
  });
  worker = child;
  return child;
};

const send = (cmd: string, args?: any): Promise<any> =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    start().postMessage({ id, cmd, args });
  });

export const initTorrent = () => {
  ipcMain.handle('torrent', async (_event, cmd: string, args?: any) => {
    // nothing running: no need to start the engine just to stop it
    if (['stop', 'stats', 'ranges', 'background', 'subtitles', 'subtitleInfo'].includes(cmd) && !worker) return null;
    return send(cmd, args);
  });

  // Settings > Torrent > download folder
  ipcMain.handle('torrent-pick-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const result = await dialog.showOpenDialog(win!, {
      title: 'Where should torrents be downloaded?',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  // the worker empties its download folder when it stops
  app.on('will-quit', () => {
    if (!worker) return;
    try {
      worker.postMessage({ id: 0, cmd: 'stop', args: { quitting: true } });
    } catch {
      // already gone
    }
    const child = worker;
    setTimeout(() => child.kill(), 1500);
  });
};
