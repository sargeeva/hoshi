// The pop-out player (the Picture-in-Picture button): a small window that stays
// on top and can go to any monitor. The page opens it with window.open and draws
// into it (renderer/components/player/PopoutPlayer.tsx); this side sizes and moves it.
import { BrowserWindow, BrowserWindowConstructorOptions, ipcMain, Rectangle, screen } from 'electron';
import Store from 'electron-store';

const STORE = new Store();
const NAME = 'hoshi-popout';
const BOUNDS_KEY = 'popout_bounds';
const RATIO = 16 / 9;

let popout: BrowserWindow | null = null;
/** web players in the page may not open this window: only Hoshi's own page can ask */
let allowedUntil = 0;

const startBounds = (main: BrowserWindow): Rectangle => {
  const saved = STORE.get(BOUNDS_KEY) as Rectangle | undefined;
  if (saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) {
    // that monitor may be unplugged by now
    const middle = { x: saved.x + saved.width / 2, y: saved.y + saved.height / 2 };
    const visible = screen.getAllDisplays().some(({ workArea: a }) =>
      middle.x > a.x && middle.x < a.x + a.width && middle.y > a.y && middle.y < a.y + a.height);
    if (visible) return saved;
  }
  const area = screen.getDisplayMatching(main.getBounds()).workArea;
  const width = 480;
  const height = Math.round(width / RATIO);
  return { x: area.x + area.width - width - 24, y: area.y + area.height - height - 24, width, height };
};

/** window options when this window.open is ours, else null */
export const popoutOptions = (main: BrowserWindow, frameName: string, url: string): BrowserWindowConstructorOptions | null => {
  const allowed = Date.now() < allowedUntil;
  if (frameName !== NAME || url !== 'about:blank' || !allowed) return null;
  allowedUntil = 0;
  return {
    ...startBounds(main),
    minWidth: 256,
    minHeight: 144,
    frame: false,
    titleBarStyle: 'default',
    alwaysOnTop: true,
    skipTaskbar: false,
    maximizable: false,
    fullscreenable: false,
    resizable: true,
    backgroundColor: '#000000',
    show: true,
    title: 'Hoshi miniplayer',
    // the page can only draw into a window with its own settings (window.open
    // returns null otherwise); nothing but Hoshi's own page gets this far
    webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false },
  };
};

export const initPopout = (getMain: () => BrowserWindow | null) => {
  ipcMain.handle('popout-allow', (event) => {
    const main = getMain();
    if (!main || event.senderFrame !== main.webContents.mainFrame) return;
    allowedUntil = Date.now() + 3000;
  });

  ipcMain.on('popout-show-main', () => {
    const main = getMain();
    if (!main) return;
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
  });

  let drag: { cursor: Electron.Point; bounds: Rectangle } | null = null;
  ipcMain.on('popout-drag', (_event, phase: 'start' | 'move' | 'end') => {
    if (!popout || popout.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    if (phase === 'start') drag = { cursor, bounds: popout.getBounds() };
    else if (drag) {
      const { bounds } = drag;
      // with its size: monitors with different scaling would change it otherwise
      popout.setBounds({
        x: bounds.x + cursor.x - drag.cursor.x,
        y: bounds.y + cursor.y - drag.cursor.y,
        width: bounds.width,
        height: bounds.height,
      });
      if (phase === 'end') drag = null;
    }
  });
};

export const adoptPopout = (main: BrowserWindow, win: BrowserWindow) => {
  popout = win;
  win.setMenu(null);
  // it may never keep Hoshi running by itself
  const closeToo = () => !win.isDestroyed() && win.destroy();
  main.once('closed', closeToo);
  win.setAspectRatio(RATIO);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  // the picture comes from the main window, which may be minimized meanwhile
  main.webContents.setBackgroundThrottling(false);
  win.on('close', () => STORE.set(BOUNDS_KEY, win.getBounds()));
  win.on('closed', () => {
    if (!main.isDestroyed()) main.removeListener('closed', closeToo);
    if (popout === win) popout = null;
    if (!main.isDestroyed()) main.webContents.setBackgroundThrottling(true);
  });
};
