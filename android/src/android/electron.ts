import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

import { HoshiProxy, proxyUrl, setHostHeaders } from './net';

/**
 * Android stand-in for the parts of `electron` the UI uses. ipcRenderer
 * calls that the desktop main process answers are answered here, or do
 * nothing when there's no Android equivalent (Discord, window controls,
 * auto-update, the hidden stream puller).
 */

type Listener = (event: unknown, ...args: any[]) => void;
const listeners = new Map<string, Set<Listener>>();

const emit = (channel: string, ...args: any[]) =>
  listeners.get(channel)?.forEach((listener) => {
    try {
      listener({}, ...args);
    } catch (error) {
      console.log(`ipc listener ${channel} failed`, error);
    }
  });

/** registers a stream's host and the hosts its playlist points to */
const registerStream = async (url: string, isM3U8: boolean, headers: Record<string, string>) => {
  const keep: Record<string, string> = {};
  Object.entries(headers ?? {}).forEach(([key, value]) => {
    if (/^(referer|origin|user-agent|sec-fetch-site)$/i.test(key)) keep[key] = String(value);
  });
  const seen = new Set<string>();
  const register = async (target: string) => {
    try {
      const host = new URL(target).hostname;
      if (seen.has(host)) return;
      seen.add(host);
      await setHostHeaders(host, keep);
    } catch {
      // not a URL
    }
  };
  await register(url);
  if (!isM3U8) return;
  let playlist = url;
  for (let depth = 0; depth < 2; depth++) {
    // eslint-disable-next-line no-await-in-loop
    const text = await fetch(playlist).then((r) => r.text()).catch(() => '');
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const uris = [...text.matchAll(/URI="([^"]+)"/g)].map((m) => m[1]);
    for (const line of [...lines, ...uris]) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await register(new URL(line, playlist).href);
      } catch {
        // skip
      }
    }
    if (!/#EXT-X-STREAM-INF/.test(text) || !lines[0]) break;
    playlist = new URL(lines[0], playlist).href;
  }
};

/** saves a text file to Documents and offers to share it */
const saveTextFile = async (options: { defaultName: string; content: string }) => {
  const path = `Hoshi/${options.defaultName}`;
  await Filesystem.writeFile({
    path,
    data: options.content,
    directory: Directory.Documents,
    encoding: Encoding.UTF8,
    recursive: true,
  });
  try {
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Documents });
    await Share.share({ title: options.defaultName, url: uri });
  } catch {
    // sharing is optional
  }
  return `Documents/${path}`;
};

const handlers: Record<string, (...args: any[]) => any> = {
  'set-host-headers': (host: string, headers: Record<string, string>) => setHostHeaders(host, headers),
  'set-stream-headers': (url: string, isM3U8: boolean, headers: Record<string, string>) =>
    registerStream(url, isM3U8, headers),
  'save-text-file': saveTextFile,
  'copy-image': (dataUrl: string) =>
    HoshiProxy.copyImage({ data: dataUrl.slice(dataUrl.indexOf(',') + 1) }).then(() => true),
  'get-is-packaged': () => true,
  // no hidden browser window on Android: embeds play in a frame
  'sniff-embed': () => null,
  'cancel-sniff': () => null,
  'embed-video': () => null,
  'solve-human-check': () => false,
  // torrents: the engine runs on Node.js inside the app (engine.ts)
  torrent: (cmd: string, args?: unknown) => import('./engine').then((m) => m.torrentCommand(cmd, args)),
  // no folder picking on Android (downloads go to the app's cache or RAM)
  'torrent-pick-folder': () => null,
  // downloaded episodes (downloads.ts)
  ...Object.fromEntries(
    ['download-save', 'download-pause', 'download-cancel', 'download-erase', 'download-play', 'downloads-list', 'downloads-free', 'downloads-folder-access'].map(
      (channel) => [
        channel,
        (...args: any[]) => import('./downloads').then((m) => m.downloadHandlers(emit)[channel](...args)),
      ],
    ),
  ),
  // casting to a TV (cast.ts)
  ...Object.fromEntries(
    ['cast-find', 'cast-connect', 'cast-load', 'cast-command', 'cast-stop'].map((channel) => [
      channel,
      (...args: any[]) => import('./cast').then((m) => m.castHandlers(emit)[channel](...args)),
    ]),
  ),
};

export const ipcRenderer = {
  invoke: async (channel: string, ...args: any[]) => {
    const handler = handlers[channel];
    return handler ? handler(...args) : null;
  },
  send: (channel: string, ...args: any[]) => {
    // the desktop main process echoes this one back to every page
    if (channel === 'update-section') emit('update-section', ...args);
    if (channel === 'open-issues-url') window.open('https://github.com/sargeeva/hoshi/issues', '_blank');
    // AniList sign-in (login.ts; loaded late: it imports the AniList code, which imports this file)
    if (channel === 'open-login-url') import('./login').then((m) => m.openLogin());
    if (channel === 'handle-login') import('./login').then((m) => m.finishLogin(String(args[0] ?? '')));
    if (channel === 'logout') import('./login').then((m) => m.logout());
  },
  on: (channel: string, listener: Listener) => {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel)!.add(listener);
    if (channel === 'download-network') import('./downloads').then((m) => m.watchDownloads(emit));
    return ipcRenderer;
  },
  once: (channel: string, listener: Listener) => {
    const wrapper: Listener = (...args) => {
      ipcRenderer.removeListener(channel, wrapper);
      listener(...args);
    };
    return ipcRenderer.on(channel, wrapper);
  },
  removeListener: (channel: string, listener: Listener) => {
    listeners.get(channel)?.delete(listener);
    return ipcRenderer;
  },
  removeAllListeners: (channel?: string) => {
    if (channel) listeners.delete(channel);
    else listeners.clear();
    return ipcRenderer;
  },
};

export const clipboard = {
  writeText: (text: string) => navigator.clipboard?.writeText(text),
};

/** main-process-only in the desktop app; harmless stand-ins here */
export const app = {
  getPath: () => '/',
  getVersion: () => require('../../package.json').version,
  isPackaged: true,
};
export const webFrame = { setZoomFactor: () => {}, getZoomFactor: () => 1 };

export const shell = {
  openExternal: (url: string) => window.open(url, '_blank'),
};

export { proxyUrl };

export default { ipcRenderer, clipboard, shell, app, webFrame };
export type IpcRendererEvent = any;
