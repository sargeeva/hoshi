import { accountKeyText, joinAccount, splitAccount } from '../modules/syncAccount';
import { BrowserWindow, ipcMain } from 'electron';
import Store from 'electron-store';
import crypto from 'crypto';
import http from 'http';
import os from 'os';
import { handleAppDownload, hasAndroidApp, isOffering, mainAddress, startOffer, stopOffer } from './appDownload';

/**
 * Phone sync server. The Android app talks to it over the home network:
 *
 *   POST /pair  { code, device }        -> { token, name }   (pairing screen open)
 *   POST /sync  { payload }  + token    -> { payload }       (merged data)
 *
 * The merge itself runs in the window (modules/sync.ts), which owns the
 * data; this file only moves it. Only phones paired with the 6-digit code
 * shown in Settings get a token, and the server only runs while a phone is
 * paired, or the pairing or "Get the Android app" screen is open.
 */

const STORE = new Store();
const DEVICES_KEY = 'sync_devices';
export const SYNC_PORT = 47821;

interface Device {
  token: string;
  name: string;
  pairedAt: number;
  lastSync?: number;
}

let server: http.Server | null = null;
let port = 0;
let pairing: { code: string; until: number; failures: number } | null = null;
let getWindow: () => BrowserWindow | null = () => null;

const devices = (): Device[] => (STORE.get(DEVICES_KEY, []) as Device[]) ?? [];
const saveDevices = (list: Device[]) => STORE.set(DEVICES_KEY, list);

/** this PC's address on the home network */
export const localAddresses = (): string[] => {
  const result: string[] = [];
  Object.values(os.networkInterfaces()).forEach((list) =>
    (list ?? []).forEach((info) => {
      if (info.family === 'IPv4' && !info.internal) result.push(info.address);
    }),
  );
  // home networks first
  const rank = (ip: string) =>
    ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  return result.sort((a, b) => rank(a) - rank(b));
};

const send = (res: http.ServerResponse, code: number, body: unknown) => {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(text);
};

const readBody = (req: http.IncomingMessage, limit = 80 * 1024 * 1024) =>
  new Promise<any>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });

/** asks the window to merge the phone's data with ours */
const mergeInWindow = (payload: unknown) =>
  new Promise<unknown>((resolve, reject) => {
    const win = getWindow();
    if (!win || win.isDestroyed()) {
      reject(new Error('Hoshi window is not open'));
      return;
    }
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      ipcMain.removeAllListeners(`sync-merged-${id}`);
      reject(new Error('merge timed out'));
    }, 30000);
    ipcMain.once(`sync-merged-${id}`, (_event, merged, error) => {
      clearTimeout(timer);
      if (error) reject(new Error(error));
      else resolve(merged);
    });
    win.webContents.send('sync-merge', id, payload);
  });

/**
 * The AniList sign-in crosses the Wi-Fi encrypted (AES-GCM, key from the
 * pairing token, which only this PC and that phone know). Same scheme as
 * the phone's WebCrypto side (android/syncClient.ts).
 */
const accountKey = (token: string) => crypto.createHash('sha256').update(accountKeyText(token)).digest();

const unsealAccount = (payload: any, token: string) => {
  if (!payload?.sealed) return;
  try {
    const iv = Buffer.from(payload.sealed.iv, 'base64');
    const data = Buffer.from(payload.sealed.data, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', accountKey(token), iv);
    decipher.setAuthTag(data.subarray(data.length - 16));
    const text = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8');
    joinAccount(payload, JSON.parse(text));
  } catch (error) {
    console.log('Sync: could not read the phone sign-in', error);
    delete payload.sealed;
  }
};

const sealAccount = (payload: any, token: string) => {
  const part = payload ? splitAccount(payload) : null;
  if (!part) return;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', accountKey(token), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(part), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  payload.sealed = { iv: iv.toString('base64'), data: data.toString('base64') };
};

const timingSafeEqual = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      });
      res.end();
      return;
    }
    if (handleAppDownload(req, res)) return;
    const url = req.url ?? '/';
    if (req.method === 'GET' && url === '/hello') {
      send(res, 200, { app: 'hoshi', name: os.hostname() });
      return;
    }
    if (req.method === 'POST' && url === '/pair') {
      const body = await readBody(req, 64 * 1024);
      if (!pairing || Date.now() > pairing.until) {
        send(res, 403, { error: 'Open Settings > Account & Sync > Pair a phone on your PC first.' });
        return;
      }
      if (!timingSafeEqual(String(body.code ?? ''), pairing.code)) {
        pairing.failures += 1;
        if (pairing.failures >= 8) pairing = null; // too many guesses: start over
        send(res, 403, { error: 'Wrong code.' });
        return;
      }
      const device: Device = {
        token: crypto.randomBytes(32).toString('hex'),
        name: String(body.device ?? 'Phone').slice(0, 60),
        pairedAt: Date.now(),
      };
      saveDevices([...devices(), device]);
      pairing = null;
      getWindow()?.webContents.send('sync-devices-changed');
      send(res, 200, { token: device.token, name: os.hostname() });
      return;
    }
    if (req.method === 'POST' && url === '/sync') {
      const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      const list = devices();
      const device = list.find((d) => timingSafeEqual(d.token, token));
      if (!device) {
        send(res, 401, { error: 'This phone is not paired (it may have been removed on the PC).' });
        return;
      }
      const body = await readBody(req);
      unsealAccount(body.payload, device.token);
      const merged = await mergeInWindow(body.payload);
      sealAccount(merged, device.token);
      device.lastSync = Date.now();
      saveDevices(list);
      getWindow()?.webContents.send('sync-devices-changed');
      send(res, 200, { payload: merged, name: os.hostname() });
      return;
    }
    send(res, 404, { error: 'not found' });
  } catch (error: any) {
    send(res, 500, { error: error?.message ?? String(error) });
  }
};

const startServer = () =>
  new Promise<number>((resolve, reject) => {
    if (server) {
      resolve(port);
      return;
    }
    const tryPort = (candidate: number, attemptsLeft: number) => {
      const instance = http.createServer((req, res) => {
        handle(req, res);
      });
      instance.once('error', (error: any) => {
        if (error.code === 'EADDRINUSE' && attemptsLeft > 0) tryPort(candidate + 1, attemptsLeft - 1);
        else reject(error);
      });
      instance.listen(candidate, '0.0.0.0', () => {
        server = instance;
        port = candidate;
        resolve(port);
      });
    };
    tryPort(SYNC_PORT, 5);
  });

const stopServerIfIdle = () => {
  if (server && !devices().length && !pairing && !isOffering()) {
    server.close();
    server = null;
    port = 0;
  }
};

export const initSyncServer = (windowGetter: () => BrowserWindow | null) => {
  getWindow = windowGetter;
  if (devices().length) startServer().catch((error) => console.log('Sync server failed', error));

  ipcMain.handle('sync-start-pairing', async () => {
    const listening = await startServer();
    pairing = {
      code: String(crypto.randomInt(0, 1000000)).padStart(6, '0'),
      until: Date.now() + 10 * 60 * 1000,
      failures: 0,
    };
    return { code: pairing.code, port: listening, addresses: localAddresses(), until: pairing.until };
  });
  ipcMain.handle('app-download-start', async () => {
    if (!hasAndroidApp()) throw new Error('This copy of Hoshi came without the Android app.');
    const listening = await startServer();
    const { key, until } = startOffer();
    const main = await mainAddress();
    const addresses = localAddresses();
    if (addresses.includes(main)) addresses.unshift(...addresses.splice(addresses.indexOf(main), 1));
    return { urls: addresses.map((address) => `http://${address}:${listening}/app/${key}`), until };
  });
  ipcMain.handle('app-download-stop', () => {
    stopOffer();
    stopServerIfIdle();
  });
  ipcMain.handle('sync-stop-pairing', () => {
    pairing = null;
    stopServerIfIdle();
  });
  ipcMain.handle('sync-devices', () =>
    devices().map(({ token, ...rest }) => ({ ...rest, id: token.slice(0, 8) })),
  );
  ipcMain.handle('sync-remove-device', (_event, id: string) => {
    saveDevices(devices().filter((d) => !d.token.startsWith(id)));
    stopServerIfIdle();
  });
};
