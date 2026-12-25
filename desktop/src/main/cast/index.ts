import { app, BrowserWindow, ipcMain, powerSaveBlocker } from 'electron';

import { openUrl } from '../webRequest';
import { CastLoad, createCast } from './controller';

/**
 * Casting to a Chromecast / Google TV: the player's cast button
 * (renderer/components/player/castVideo.ts) drives this over IPC.
 */

export const initCast = (
  getWindow: () => BrowserWindow | null,
  headersFor: (url: string) => Record<string, string> | undefined,
) => {
  let awake: number | null = null;
  const cast = createCast({
    emit: (event, data) => {
      const window = getWindow();
      if (window && !window.isDestroyed()) window.webContents.send('cast', event, data);
    },
    // the same per-site headers the player's own requests get (main.ts)
    open: (url, headers) => openUrl(url, { ...(headersFor(url) ?? {}), ...headers }),
    keepAwake: (on) => {
      if (awake !== null) powerSaveBlocker.stop(awake);
      awake = on ? powerSaveBlocker.start('prevent-app-suspension') : null;
    },
    testDevice: process.env.HOSHI_CAST_TEST,
  });

  ipcMain.handle('cast-find', () => cast.find());
  ipcMain.handle('cast-connect', (_event, id: string) => cast.connect(id));
  ipcMain.handle('cast-load', (_event, load: CastLoad) => cast.load(load));
  ipcMain.handle('cast-command', (_event, command: string, value?: any) => cast.command(command, value));
  ipcMain.handle('cast-stop', () => cast.stop());

  // don't leave the TV waiting for a computer that's gone
  let leaving = false;
  app.on('before-quit', (event) => {
    if (!cast.isCasting() || leaving) return;
    leaving = true;
    event.preventDefault();
    cast.stop().finally(() => app.quit());
  });
};
