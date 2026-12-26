// must stay first: pins the settings folder before any Store is created
import { testProfile } from './userDataPath';
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, session, shell } from 'electron';
import { cancelSniff, sniffEmbed, sniffRequestHeaders, sniffResponse } from './sniffer';
import Store from 'electron-store';
import { installUpdates } from './updates';
import path from 'path';
import { OPEN_NEW_ISSUE_URL } from '../constants/utils';
import { getAccessToken } from '../modules/anilist/anilistApi';
import { getClientData, hasClientData } from '../modules/anilistClient';
import isAppImage from '../modules/packaging/isAppImage';
import MenuBuilder from './menu';
import { resolveHtmlPath } from './util';
import { MultiDiscordPresence } from './discordPresence';
import { OS } from '../modules/os';
import { initSyncServer } from './syncServer';
import { initTorrent } from './torrent';
import { initCast } from './cast';
import { initDownloads } from './downloads';
import { openUrl, readAll } from './webRequest';
import { registerFrameGen } from './framegen';
import { adoptPopout, initPopout, popoutOptions } from './popout';

const STORE = new Store();

app.commandLine.appendSwitch('disable-features', 'OutOfBlinkCors');
// PCs with two graphics chips: always the dedicated card, never the integrated one
app.commandLine.appendSwitch('force_high_performance_gpu');

const getAuthUrl = () => {
  const clientData = getClientData();
  const redirectUri =
    isAppImage || !app.isPackaged
      ? 'https://anilist.co/api/v2/oauth/pin'
      : clientData.redirectUri;
  return `https://anilist.co/api/v2/oauth/authorize?client_id=${clientData.clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code`;
};

let mainWindow: BrowserWindow | null = null;

if (process.env.NODE_ENV === 'production') {
  const sourceMapSupport = require('source-map-support');
  sourceMapSupport.install();
}

const isDebug =
  process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true';

if (isDebug) {
  require('electron-debug')();
}


const installExtensions = async () => {
  const installer = require('electron-devtools-installer');
  const forceDownload = !!process.env.UPGRADE_EXTENSIONS;
  const extensions = ['REACT_DEVELOPER_TOOLS'];

  return installer
    .default(
      extensions.map((name) => installer[name]),
      forceDownload,
    )
    .catch(console.log);
};


/**
 * Extra request headers per host, set by custom sources (Settings > Sources).
 * Chromium won't let page code set headers like Referer, Origin or
 * User-Agent, so they are added here for every request to those hosts:
 * API calls, video playlists and segments alike.
 */
const hostHeaders = new Map<string, Record<string, string>>();
/** the extra headers for an address */
const headersFor = (url: string): Record<string, string> | undefined => {
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    return undefined;
  }
  // exact host first, then domain entries (".example.com" = any
  // subdomain on any port, for video hosts that redirect between servers)
  const exact = hostHeaders.get(host);
  if (exact) return exact;
  const hostname = host.replace(/:\d+$/, '');
  for (const [key, value] of hostHeaders)
    if (key.startsWith('.') && (hostname === key.slice(1) || hostname.endsWith(key))) return value;
  return undefined;
};
/** hosts of streams pulled out of embedded players (see sniff-embed) */
const corsHosts = new Set<string>();

// frame generation runtime download (framegen.ts)
const ASSETS = app.isPackaged ? path.join(process.resourcesPath, 'assets') : path.join(__dirname, '../../assets');
registerFrameGen(ASSETS);
initPopout(() => mainWindow);

ipcMain.handle(
  'set-host-headers',
  (_event, host: string, headers: Record<string, string>) => {
    if (typeof host !== 'string' || !host) return false;
    if (!headers || typeof headers !== 'object' || !Object.keys(headers).length)
      hostHeaders.delete(host);
    else hostHeaders.set(host, headers);
    return true;
  },
);

/**
 * Embedded players: a site that sends "frame-ancestors *" allows embedding
 * anywhere, but "*" doesn't cover file:// pages (which Hoshi uses), so that
 * one directive is dropped. Sites that restrict embedding to specific sites
 * keep their restriction.
 */
const installEmbedFrameHook = () => {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    // streams pulled from embeds: their CDNs allow only the embed site's
    // origin; Hoshi's page (file://) gets the same access
    let host = '';
    try {
      host = new URL(details.url).host;
    } catch {
      host = '';
    }
    if (host && corsHosts.has(host) && details.webContentsId === mainWindow?.webContents.id) {
      for (const key of Object.keys(headers))
        if (/^access-control-allow-(origin|credentials)$/i.test(key)) delete headers[key];
      headers['Access-Control-Allow-Origin'] = ['*'];
    }
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() !== 'content-security-policy') continue;
      headers[key] = (headers[key] ?? []).map((value) =>
        value
          .split(';')
          .filter((directive) => !/^\s*frame-ancestors\s+\*\s*$/i.test(directive))
          .join(';'),
      );
    }
    callback({ responseHeaders: headers });
  });
};

/**
 * Human checks (Cloudflare "Just a moment..." etc.): opens a small window
 * where the user completes the check themselves. Resolves true once it's
 * passed; the site's clearance cookie then lets Hoshi's requests through.
 */
let humanCheckWindow: BrowserWindow | null = null;

ipcMain.handle('solve-human-check', async (_event, url: string) => {
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return false;
  if (humanCheckWindow && !humanCheckWindow.isDestroyed()) {
    humanCheckWindow.focus();
    return false;
  }
  const target = new URL(url);
  const siteDomain = target.hostname.split('.').slice(-2).join('.');

  return new Promise<boolean>((resolve) => {
    const win = new BrowserWindow({
      width: 520,
      height: 660,
      parent: mainWindow ?? undefined,
      title: `Human check - ${target.host}`,
      autoHideMenuBar: true,
      icon: path.join(
        app.isPackaged ? path.join(process.resourcesPath, 'assets') : path.join(__dirname, '../../assets'),
        'icon.png',
      ),
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    humanCheckWindow = win;
    const started = Date.now();
    let clearTicks = 0;
    let done = false;

    const isChallengeTitle = (title: string) =>
      /just a moment|attention required|checking|verif|are you human|ddos/i.test(title);

    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearTimeout(limit);
      humanCheckWindow = null;
      if (!win.isDestroyed()) win.close();
      resolve(ok);
    };

    const timer = setInterval(async () => {
      if (win.isDestroyed()) {
        finish(false);
        return;
      }
      if (win.webContents.isLoading()) {
        clearTicks = 0;
        return;
      }
      const title = win.webContents.getTitle();
      if (isChallengeTitle(title)) {
        clearTicks = 0;
        return;
      }
      const cookies = await session.defaultSession.cookies
        .get({ domain: siteDomain, name: 'cf_clearance' })
        .catch(() => []);
      clearTicks += 1;
      // passed: clearance cookie set, or the real page has stayed up a moment
      if ((cookies.length > 0 && clearTicks >= 1) || (clearTicks >= 3 && Date.now() - started > 4000))
        finish(true);
    }, 1000);
    const limit = setTimeout(() => finish(false), 5 * 60 * 1000);

    win.on('closed', () => finish(false));
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadURL(url, { userAgent: session.defaultSession.getUserAgent() });
  });
});

/**
 * Embedded players run in their own frames, which the page itself can't
 * look into. The main process can, so the player asks here for the
 * embedded video's position (to save history / progress) and to seek
 * (to resume where you left off).
 */
ipcMain.handle('embed-video', async (_event, action: 'state' | 'seek' | 'pause' | 'play', time?: number) => {
  if (!mainWindow) return null;
  const main = mainWindow.webContents.mainFrame;
  const frames = main.framesInSubtree.filter((frame) => frame !== main);
  const seekTo = Math.max(0, Number(time) || 0);
  let best: { t: number; d: number; paused: boolean } | null = null;
  for (const frame of frames) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const result: any = await frame.executeJavaScript(
        action === 'seek'
          ? `(() => {
              const v = [...document.querySelectorAll('video')].find((x) => isFinite(x.duration) && x.duration > 60);
              if (!v) return null;
              v.currentTime = ${seekTo};
              return true;
            })()`
          : action !== 'state'
          ? `(() => {
              const v = [...document.querySelectorAll('video')].find((x) => isFinite(x.duration) && x.duration > 60);
              if (!v || v.paused === ${action === 'pause'}) return null;
              v.${action}();
              return true;
            })()`
          : `(() => {
              const v = [...document.querySelectorAll('video')].find((x) => isFinite(x.duration) && x.duration > 0);
              return v ? { t: v.currentTime, d: v.duration, paused: v.paused } : null;
            })()`,
      );
      if (result && action !== 'state') return true;
      if (result && (!best || result.d > best.d)) best = result;
    } catch {
      // frame not ready / navigated away
    }
  }
  return best;
});

const installHostHeaderHook = () => {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const extra = headersFor(details.url);
      if (!extra) {
        sniffRequestHeaders(details.webContentsId, details.url, details.requestHeaders);
        callback({ requestHeaders: details.requestHeaders });
        return;
      }
      const requestHeaders = { ...details.requestHeaders };
      for (const [name, value] of Object.entries(extra)) {
        // replace case-insensitively so we don't send duplicates
        for (const existing of Object.keys(requestHeaders))
          if (existing.toLowerCase() === name.toLowerCase())
            delete requestHeaders[existing];
        requestHeaders[name] = String(value);
      }
      sniffRequestHeaders(details.webContentsId, details.url, requestHeaders);
      callback({ requestHeaders });
    },
  );
  session.defaultSession.webRequest.onResponseStarted(
    { urls: ['http://*/*', 'https://*/*'] },
    (details) => sniffResponse(details),
  );
};

/**
 * Gives a stream's headers to every host it loads from: the playlist host,
 * hosts the page was seen fetching media from, and the hosts named in the
 * playlist and its first variant (segments are often on other CDNs).
 */
const registerStreamHeaders = async (
  url: string,
  isM3U8: boolean,
  headers: Record<string, string>,
  seenHosts: string[] = [],
) => {
  const extra: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {}))
    if (/^(referer|origin|user-agent)$/i.test(name)) extra[name] = String(value);
  const register = (host: string) => {
    if (Object.keys(extra).length)
      hostHeaders.set(host, { ...(hostHeaders.get(host) ?? {}), ...extra });
    corsHosts.add(host);
  };
  const hosts = new Set(seenHosts);
  try {
    hosts.add(new URL(url).host);
  } catch {
    /* ignore */
  }
  hosts.forEach(register);
  if (!isM3U8) return;
  try {
    let playlistUrl = url;
    for (let depth = 0; depth < 2; depth++) {
      // eslint-disable-next-line no-await-in-loop
      const text = (await readAll((await openUrl(playlistUrl, extra)).stream)).toString('utf8');
      const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
      const uris = [...lines, ...[...text.matchAll(/URI="([^"]+)"/g)].map((m) => m[1])];
      uris.forEach((uri) => {
        try {
          register(new URL(uri, playlistUrl).host);
        } catch {
          /* ignore */
        }
      });
      if (!/#EXT-X-STREAM-INF/.test(text) || !lines[0]) break;
      playlistUrl = new URL(lines[0], playlistUrl).href;
    }
  } catch (error) {
    console.log('reading playlist for its hosts failed', error);
  }
};

/** native sources: same as above for a stream an API handed over */
ipcMain.handle(
  'set-stream-headers',
  async (_event, url: string, isM3U8: boolean, headers: Record<string, string>) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return false;
    await registerStreamHeaders(url, !!isM3U8, headers ?? {});
    return true;
  },
);

/**
 * Embed -> native: load the embed hidden, catch the stream it requests (see
 * sniffer.ts) and remember its headers for every host it came from, so
 * hls.js can fetch the playlist and segments the same way.
 */
ipcMain.handle('sniff-embed', async (_event, url: string, referer?: string, framed?: boolean) => {
  const result = await sniffEmbed(url, referer, !!framed);
  if (!result) return null;
  await registerStreamHeaders(result.url, result.isM3U8, result.headers, result.mediaHosts);
  return result;
});

ipcMain.handle('cancel-sniff', () => {
  cancelSniff();
  return true;
});

const createWindow = async () => {
  installHostHeaderHook();
  installEmbedFrameHook();
  if (isDebug) {
    await installExtensions();
  }

  const RESOURCES_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'assets')
    : path.join(__dirname, '../../assets');

  const getAssetPath = (...paths: string[]): string => {
    return path.join(RESOURCES_PATH, ...paths);
  };

  mainWindow = new BrowserWindow({
    show: false,
    width: 1300,
    height: 850,
    minWidth: 1280,
    minHeight: 720,
    autoHideMenuBar: true,
    frame: OS.isMac,
    titleBarStyle: 'hidden',
    icon: getAssetPath('icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: false,
      allowRunningInsecureContent: false,
      // lets the player switch between a file's audio tracks
      enableBlinkFeatures: 'AudioVideoTracks',
    },
  });

  mainWindow.loadURL(resolveHtmlPath('index.html'));

  // if the page freezes or crashes, offer a way out instead of a dead window
  let unresponsiveDialogOpen = false;
  mainWindow.on('unresponsive', async () => {
    if (!mainWindow || unresponsiveDialogOpen) return;
    unresponsiveDialogOpen = true;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Hoshi is not responding',
      message: 'The app has stopped responding.',
      detail:
        'You can wait for it to recover, or reload the app (your settings and history are kept).',
      buttons: ['Wait', 'Reload app'],
      defaultId: 0,
      cancelId: 0,
    });
    unresponsiveDialogOpen = false;
    if (response === 1 && mainWindow) mainWindow.webContents.reloadIgnoringCache();
  });

  mainWindow.webContents.on('render-process-gone', async (_event, details) => {
    console.log('renderer gone:', details.reason, details.exitCode);
    if (!mainWindow || details.reason === 'clean-exit') return;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Hoshi crashed',
      message: 'The app crashed and needs to be reloaded.',
      detail: `Reason: ${details.reason} (exit code ${details.exitCode})`,
      buttons: ['Reload app', 'Quit'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 0 && mainWindow) mainWindow.webContents.reload();
    else app.quit();
  });
  // mainWindow.setBackgroundColor('#0c0b0b');

  mainWindow.on('ready-to-show', () => {
    if (!mainWindow) {
      throw new Error('"mainWindow" is not defined');
    }
    if (process.env.START_MINIMIZED) {
      mainWindow.minimize();
    } else {
      mainWindow.show();
      mainWindow.maximize();

      if (STORE.get('logged') !== true) STORE.set('logged', false);

      // no update checks: updates would come from the original akuse
      // project and replace Hoshi (and all its changes) with stock akuse
    }
  });

  // Settings > Playback: pause when another window is the active one
  const tellActive = (active: boolean) => () => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('window-active', active);
  };
  mainWindow.on('focus', tellActive(true));
  mainWindow.on('blur', tellActive(false));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const menuBuilder = new MenuBuilder(mainWindow);
  menuBuilder.buildMenu();

  // Open urls in the user's browser
  mainWindow.webContents.on('did-create-window', (win) => mainWindow && adoptPopout(mainWindow, win));
  mainWindow.webContents.setWindowOpenHandler((edata) => {
    const popout = mainWindow && popoutOptions(mainWindow, edata.frameName, edata.url);
    if (popout) return { action: 'allow', overrideBrowserWindowOptions: popout };
    // links from Hoshi's own pages open in the browser; pop-ups from
    // embedded players (usually ads) are silently blocked
    const from = edata.referrer?.url ?? '';
    const fromApp = from === '' || from.startsWith('file:') || from.startsWith('http://localhost');
    if (fromApp && /^https?:\/\//.test(edata.url)) shell.openExternal(edata.url);
    return { action: 'deny' };
  });

  // embedded players must never navigate the app window away from Hoshi
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file:') && !url.startsWith('http://localhost')) event.preventDefault();
  });
};

/** "Save as" dialog for exports (e.g. the local list); returns the path or null */
ipcMain.handle(
  'save-text-file',
  async (
    _event,
    options: { defaultName: string; content: string; filters?: { name: string; extensions: string[] }[] },
  ) => {
    const dialogOptions = {
      defaultPath: path.join(app.getPath('documents'), options.defaultName),
      filters: options.filters ?? [{ name: 'All files', extensions: ['*'] }],
    };
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions);
    if (result.canceled || !result.filePath) return null;
    require('fs').writeFileSync(result.filePath, options.content, 'utf8');
    return result.filePath;
  },
);

// pages can't use Electron's clipboard any more
ipcMain.handle('copy-text', (_event, text: string) => clipboard.writeText(String(text)));

ipcMain.handle('get-is-packaged', async () => {
  return app.isPackaged;
});

ipcMain.on('open-login-url', () => {
  if (!hasClientData()) {
    dialog.showErrorBox(
      'AniList client not set up',
      'Enter your AniList API client ID and secret in Settings > Account & Sync > AniList API client, then try logging in again.',
    );
    return;
  }
  const { redirectUri } = getClientData();
  // http://127.0.0.1:<port>/... : the browser comes back to a small local
  // server (works in every browser); hoshi:// relies on the browser
  // handing the link to Windows, which some browsers (Opera GX) don't
  if (/^http:\/\/(127\.0\.0\.1|localhost):\d+/i.test(redirectUri)) listenForLogin(redirectUri);
  require('electron').shell.openExternal(getAuthUrl());
});

// last resort: sign in inside a Hoshi window (button in the sign-in box)
ipcMain.on('open-login-window', () => {
  if (hasClientData()) openLoginWindow();
});

/** waits (10 minutes) for the browser to come back to the local redirect address */
let loginServer: import('http').Server | null = null;
const listenForLogin = (redirectUri: string) => {
  const target = new URL(redirectUri);
  loginServer?.close();
  // eslint-disable-next-line global-require
  const server = require('http').createServer((req: any, res: any) => {
    const url = new URL(req.url ?? '/', redirectUri);
    const code = url.searchParams.get('code');
    if (url.pathname !== target.pathname || !code) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><meta charset="utf-8"><title>Hoshi</title><body style="font-family:sans-serif;background:#16161e;color:#eee;display:flex;align-items:center;justify-content:center;height:90vh"><div style="text-align:center"><h2>Signed in to Hoshi</h2><p>You can close this tab and go back to Hoshi.</p></div>',
    );
    server.close();
    loginServer = null;
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    handleLogin(code).then(() => mainWindow?.reload());
  });
  server.on('error', (error: any) => {
    dialog.showErrorBox(
      'AniList sign-in',
      `Hoshi couldn't listen on ${target.host} for the sign-in (${error?.code ?? error}). Close whatever uses that port, or use "Sign in inside Hoshi".`,
    );
  });
  server.listen(Number(target.port) || 80, target.hostname === 'localhost' ? '127.0.0.1' : target.hostname);
  setTimeout(() => {
    if (loginServer === server) {
      server.close();
      loginServer = null;
    }
  }, 10 * 60 * 1000);
  loginServer = server;
};

/**
 * AniList sign-in inside Hoshi: some browsers (Opera GX) never hand the
 * hoshi://index?code=... redirect to the app, so the authorize page opens
 * in a Hoshi window and the redirect is caught here instead. The AniList
 * session is kept (persist:anilist), so it's one click next time.
 */
let loginWindow: BrowserWindow | null = null;
const openLoginWindow = () => {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.focus();
    return;
  }
  const { redirectUri } = getClientData();
  loginWindow = new BrowserWindow({
    width: 560,
    height: 760,
    parent: mainWindow ?? undefined,
    modal: false,
    autoHideMenuBar: true,
    title: 'Sign in to AniList',
    webPreferences: { partition: 'persist:anilist', nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  const win = loginWindow;
  let done = false;
  const catchRedirect = (event: Electron.Event, url: string) => {
    if (done || !url.toLowerCase().startsWith(redirectUri.toLowerCase())) return;
    event.preventDefault();
    done = true;
    const code = /[?&]code=([^&#]+)/.exec(url)?.[1];
    win.close();
    handleLogin(code).then(() => mainWindow?.reload());
  };
  win.webContents.on('will-redirect', catchRedirect);
  win.webContents.on('will-navigate', catchRedirect);
  // links to other sites (sign-up, password reset) open in the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    require('electron').shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => {
    loginWindow = null;
  });
  win.loadURL(getAuthUrl()).catch(() => {});
};

/** "Copy card" on the profile page */
ipcMain.handle('copy-image', async (_event, dataUrl: string) => {
  const [head, data] = String(dataUrl).split(',');
  if (head !== 'data:image/png;base64' || !data) return false;
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([Buffer.from(data, 'base64')], { type: 'image/png' }) })]);
  return true;
});

ipcMain.on('logout', () => {
  STORE.set('logged', false);
  STORE.delete('access_token');
  console.log('Logged Out! Relaunching app...');

  if (mainWindow) mainWindow.reload();
});

ipcMain.on('handle-login', async (event, code) => {
  await handleLogin(code);

  if (mainWindow) {
    mainWindow.reload();
  }
});

ipcMain.on('open-issues-url', () => {
  require('electron').shell.openExternal(OPEN_NEW_ISSUE_URL);
});

app.on('window-all-closed', () => {
  // Respect the OSX convention of having the application in memory even
  // after all windows have been closed
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app
  .whenReady()
  .then(() => {
    createWindow();
    // phone sync over the home network (only runs once a phone is paired)
    initSyncServer(() => mainWindow);
    initTorrent();
    initCast(() => mainWindow, headersFor);
    initDownloads(() => mainWindow, headersFor);
    app.on('activate', () => {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      if (mainWindow === null) createWindow();
    });
  })
  .catch(console.log);

// hoshi:// is the sign-in return address; akuse:// still works for
// AniList clients set up before the rename
['hoshi', 'akuse'].forEach((scheme) => {
  if (testProfile) return; // the links belong to the installed app
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(scheme, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    }
  } else {
    app.setAsDefaultProtocolClient(scheme);
  }
});

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', async (event, commandLine, workingDirectory) => {
    // Someone tried to run a second instance, we should focus our window.
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }

    try {
      let code = commandLine
        .find((el) => el.includes('?code='))
        ?.split('?code=')[1];

      await handleLogin(code);

      if (mainWindow) {
        mainWindow.reload();
      }
    } catch (error: any) {
      console.log('something went wrong second-instance', error.message);
    }
  });
}

// Handle the protocol. In this case, we choose to show an Error Box.
app.on('open-url', async (event, url) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }

  try {
    let code = url;

    if (code.includes('?code=')) {
      code = code.split('?code=')[1];

      await handleLogin(code);

      if (mainWindow) {
        mainWindow.reload();
      }
    } else {
      throw new Error('Login code not found in deep link url');
    }
  } catch (error: any) {
    // the commandLine is array of strings in which last element is deep link url
    dialog.showErrorBox(
      'Login failed',
      'An error occurred while trying to log in.',
    );
    console.log('login failed error:', error.message);
  }
});

async function handleLogin(code: any) {
  try {
    if (!code) throw new Error('The sign-in link had no code in it.');
    const token = await getAccessToken(decodeURIComponent(String(code).split('&')[0].trim()));
    if (!token) throw new Error('AniList sent no token.');
    STORE.set('access_token', token);
    STORE.set('logged', true);
  } catch (error: any) {
    // AniList's own reason (wrong secret, redirect URL mismatch, expired code)
    const data = error?.response?.data;
    const reason = data?.hint || data?.message || data?.error_description || data?.error || error?.message || String(error);
    console.log('login failed with error: ' + reason);
    dialog.showErrorBox(
      'AniList sign-in failed',
      `${reason}\n\nCheck Settings > Account & Sync > AniList API client: the client ID and secret must match your client at anilist.co/settings/developer, and its redirect URL must be exactly ${getClientData().redirectUri}`,
    );
  }
}

// Handle window controls via IPC
ipcMain.on('shell:open', () => {
  const pageDirectory = __dirname.replace('app.asar', 'app.asar.unpacked')
  const pagePath = path.join('file://', pageDirectory, 'index.html');
  shell.openExternal(pagePath);
});

// controls handlers

ipcMain.on('minimize-window', () => {
  mainWindow?.minimize();
});

ipcMain.on('toggle-maximize-window', () => {
  mainWindow?.isMaximized() ? mainWindow.unmaximize() : mainWindow?.maximize();
});

ipcMain.on('close-window', () => {
  mainWindow?.close();
});

installUpdates(() => mainWindow);

ipcMain.on('update-section', (event, ...args) => {
  if(!mainWindow) return;
  mainWindow.webContents.send('update-section', ...args);
});

/* DISCORD RICH PRESENCE */

/**
 * Shows what you're watching on Discord: the series, season/episode and its
 * cover. Reconnects on its own when Discord starts later or restarts, and
 * re-sends the current activity after reconnecting.
 *
 * Setting (Settings > General): `rich_presence` (on/off).
 * Uses Hoshi's own Discord application, so Discord shows "Hoshi" and its
 * star icon above the activity.
 */
const HOSHI_DISCORD_CLIENT_ID = '1573711106135036026';

/** small log file for diagnosing presence: <settings folder>/discord.log */
const discordLog = (message: string) => {
  try {
    const fsModule = require('fs');
    const file = path.join(app.getPath('userData'), 'discord.log');
    if (fsModule.existsSync(file) && fsModule.statSync(file).size > 200000)
      fsModule.renameSync(file, `${file}.old`);
    fsModule.appendFileSync(file, `[${new Date().toISOString()}] ${message}
`);
  } catch {
    // logging must never break the app
  }
};

let currentActivity: Record<string, any> | null = null;

const presenceEnabled = () => STORE.get('rich_presence', true) !== false;
const discordClientId = () => HOSHI_DISCORD_CLIENT_ID;

/** Discord rejects text under 2 or over 128 characters */
const fitText = (value: any, max = 128): string | undefined => {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  if (text.length < 2) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const idleActivity = () => ({
  type: 0, // browsing: normal status ("Watching" is only for episodes)
  details: 'Browsing anime',
  assets: { large_image: 'icon', large_text: 'Hoshi' },
  timestamps: { start: Date.now() },
  instance: false,
});

/** turns the renderer's presence data into a Discord activity */
const buildActivity = (data: any): Record<string, any> => {
  if (!data || data.idle) return idleActivity();
  const largeImage = /^https:\/\//.test(String(data.largeImageKey ?? ''))
    ? String(data.largeImageKey)
    : 'icon';
  const activity: Record<string, any> = {
    type: data.watching ? 3 : 0, // 3 = "Watching", only while an episode plays
    details: fitText(data.details),
    state: fitText(data.state),
    assets: {
      large_image: largeImage,
      large_text: fitText(data.largeImageText),
    },
    instance: false,
  };
  if (data.startTimestamp) {
    activity.timestamps = { start: Math.floor(data.startTimestamp) };
    if (data.endTimestamp && data.endTimestamp > data.startTimestamp)
      activity.timestamps.end = Math.floor(data.endTimestamp);
  }
  // drop empty values (Discord rejects nulls)
  Object.keys(activity).forEach((k) => activity[k] === undefined && delete activity[k]);
  Object.keys(activity.assets).forEach(
    (k) => activity.assets[k] === undefined && delete activity.assets[k],
  );
  return activity;
};

const presence = new MultiDiscordPresence(discordLog);

/** sends the current activity (or clears it when presence is turned off) */
const applyActivity = () => {
  presence.setActivity(presenceEnabled() ? currentActivity ?? idleActivity() : null);
};

if (presenceEnabled()) {
  presence.start(discordClientId());
  applyActivity(); // "Browsing anime" until an episode plays (sent as each Discord connects)
}

ipcMain.on('update-presence', (_event, data) => {
  discordLog(
    `update from app: ${data?.idle ? 'idle' : `${data?.details ?? ''} | ${data?.state ?? ''}`} (Discord clients: ${presence.readyCount})`,
  );
  currentActivity = buildActivity(data);
  applyActivity();
});

/** presence toggled in Settings: connect, or clear and disconnect */
ipcMain.on('discord-settings-changed', () => {
  if (!presenceEnabled()) {
    presence.stop();
    discordLog('presence turned off');
    return;
  }
  if (presence.currentClientId !== discordClientId() || presence.readyCount === 0)
    presence.start(discordClientId());
  else applyActivity();
});
