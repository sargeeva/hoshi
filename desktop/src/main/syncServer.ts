import { accountKeyText, joinAccount, splitAccount } from '../modules/syncAccount';
import { BrowserWindow, ipcMain } from 'electron';
import Store from 'electron-store';
import crypto from 'crypto';
import http from 'http';
import os from 'os';
import {
  agreeKey,
  Box,
  clientProof,
  deviceId,
  hostProof,
  joinPc,
  keyId,
  leavePc,
  newExchange,
  seal,
  startAnswering,
  stopAnswering,
  syncHosts,
  syncWithPc,
  unseal,
  updateHost,
} from './pcSync';
import { handleAppDownload, hasAndroidApp, isOffering, mainAddress, startOffer, stopOffer } from './appDownload';

/**
 * Sync server. The Android app talks to it over the home network (other PCs
 * too, see pcSync.ts):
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
  /** a PC's token is its key and never crosses the network */
  kind?: 'pc';
  /** a PC's own id: pairing it again replaces the old entry */
  pcId?: string;
  pairedAt: number;
  lastSync?: number;
}

let server: http.Server | null = null;
let port = 0;
let pairing: { code: string; until: number; failures: number } | null = null;
/** PCs halfway through pairing */
const exchanges = new Map<string, { pub: string; joinerPub: string; privateKey: crypto.KeyObject; until: number }>();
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

/** a merge for a paired device, remembered as its last sync */
const mergeFor = async (token: string, payload: unknown) => {
  const merged = await mergeInWindow(payload);
  saveDevices(devices().map((d) => (d.token === token ? { ...d, lastSync: Date.now() } : d)));
  getWindow()?.webContents.send('sync-devices-changed');
  return merged;
};

const isPairing = () => !!pairing && Date.now() < pairing.until;
const NOT_PAIRING = 'Open Settings > Account & Sync > Pair a device on the other PC first.';

/** requests from other PCs (pcSync.ts); false: not one of those */
const handlePc = async (req: http.IncomingMessage, res: http.ServerResponse, url: string) => {
  if (req.method !== 'POST' || !url.startsWith('/pc/')) return false;
  // never from a web page: Hoshi itself sends no origin
  if (req.headers.origin) {
    send(res, 403, { error: 'not allowed' });
    return true;
  }

  if (url === '/pc/hello') {
    const body = await readBody(req, 64 * 1024);
    if (!isPairing()) {
      send(res, 403, { error: NOT_PAIRING });
      return true;
    }
    exchanges.forEach((other, id) => other.until < Date.now() && exchanges.delete(id));
    if (exchanges.size >= 8) {
      send(res, 429, { error: 'Too many tries. Wait a minute.' });
      return true;
    }
    const { pub, privateKey } = newExchange();
    const id = crypto.randomUUID();
    exchanges.set(id, { pub, privateKey, joinerPub: String(body.pub ?? ''), until: Date.now() + 60000 });
    send(res, 200, { exchange: id, pub });
    return true;
  }

  if (url === '/pc/pair') {
    const body = await readBody(req, 64 * 1024);
    const exchange = exchanges.get(String(body.exchange));
    exchanges.delete(String(body.exchange)); // one try each
    const current = pairing;
    if (!exchange || exchange.until < Date.now() || !current || !isPairing()) {
      send(res, 403, { error: NOT_PAIRING });
      return true;
    }
    // counted before the slow part, so tries at the same time count too
    current.failures += 1;
    if (current.failures > 8) {
      pairing = null;
      send(res, 403, { error: 'Too many wrong codes. Start over on the other PC.' });
      return true;
    }
    const key = await agreeKey(exchange.privateKey, exchange.joinerPub, current.code, exchange.joinerPub, exchange.pub);
    if (pairing !== current || !timingSafeEqual(String(body.proof ?? ''), clientProof(key))) {
      send(res, 403, { error: 'Wrong code.' });
      return true;
    }
    pairing = null;
    exchanges.clear();
    const pcId = String(body.id ?? '').slice(0, 32);
    saveDevices([
      ...devices().filter((d) => !pcId || d.pcId !== pcId),
      { token: key, kind: 'pc', pcId, name: String(body.device ?? 'PC').slice(0, 60), pairedAt: Date.now() },
    ]);
    getWindow()?.webContents.send('sync-devices-changed', true);
    const info = { id: deviceId(), name: os.hostname(), signedIn: STORE.get('logged') === true, now: Date.now() };
    send(res, 200, { proof: hostProof(key), box: seal(key, info, 'paired') });
    return true;
  }

  const id = String(req.headers['x-hoshi-device'] ?? '');
  const device = devices().find((d) => d.kind === 'pc' && timingSafeEqual(keyId(d.token), id));
  if (!device) {
    send(res, 401, { error: 'This PC is not paired any more. Unpair it here and pair again.' });
    return true;
  }
  const box = (await readBody(req)) as Box;
  let value: any;
  try {
    value = unseal(device.token, box, url);
  } catch {
    send(res, 401, { error: 'Unreadable message.' });
    return true;
  }
  const answer = (result: unknown) => send(res, 200, seal(device.token, result, `${url} ${box.iv}`));
  if (url === '/pc/sync') answer(await mergeFor(device.token, value));
  else if (url === '/pc/leave') {
    saveDevices(devices().filter((d) => d.token !== device.token));
    getWindow()?.webContents.send('sync-devices-changed');
    answer({});
    res.once('finish', stopServerIfIdle);
  } else send(res, 404, { error: 'not found' });
  return true;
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
    if (await handlePc(req, res, url)) return;
    if (req.method === 'GET' && url === '/hello') {
      send(res, 200, { app: 'hoshi', name: os.hostname() });
      return;
    }
    if (req.method === 'POST' && url === '/pair') {
      const body = await readBody(req, 64 * 1024);
      if (!pairing || Date.now() > pairing.until) {
        send(res, 403, { error: 'Open Settings > Account & Sync > Pair a device on your PC first.' });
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
      getWindow()?.webContents.send('sync-devices-changed', true);
      send(res, 200, { token: device.token, name: os.hostname() });
      return;
    }
    if (req.method === 'POST' && url === '/sync') {
      const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      const device = devices().find((d) => d.kind !== 'pc' && timingSafeEqual(d.token, token));
      if (!device) {
        send(res, 401, { error: 'This phone is not paired (it may have been removed on the PC).' });
        return;
      }
      const body = await readBody(req);
      unsealAccount(body.payload, device.token);
      const merged = await mergeFor(device.token, body.payload);
      sealAccount(merged, device.token);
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
        startAnswering(port, isPairing);
        resolve(port);
      });
    };
    tryPort(SYNC_PORT, 5);
  });

const stopServerIfIdle = () => {
  if (server && !devices().length && !pairing && !isOffering()) {
    server.close();
    stopAnswering();
    server = null;
    port = 0;
  }
};

/** names a device to the window without giving away its token */
const deviceKey = (token: string) => crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);

export const initSyncServer = (windowGetter: () => BrowserWindow | null) => {
  getWindow = windowGetter;
  if (devices().length) startServer().catch((error) => console.log('Sync server failed', error));

  ipcMain.handle('sync-start-pairing', async () => {
    const listening = await startServer();
    exchanges.clear();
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
    devices().map(({ token, ...rest }) => ({ ...rest, id: deviceKey(token) })),
  );
  ipcMain.handle('sync-hosts', () => syncHosts().map(({ key, ...rest }) => rest));
  ipcMain.handle('sync-join', (_event, code: string, address: string) => joinPc(code, address, SYNC_PORT));
  ipcMain.handle('sync-with-pc', (_event, id: string, payload: unknown) => syncWithPc(id, payload));
  ipcMain.handle('sync-host-result', (_event, id: string, lastResult: string, ok: boolean) =>
    updateHost(id, ok ? { lastResult, lastSync: Date.now() } : { lastResult }),
  );
  ipcMain.handle('sync-leave', (_event, id: string) => leavePc(id));
  ipcMain.handle('sync-remove-device', (_event, id: string) => {
    saveDevices(devices().filter((d) => deviceKey(d.token) !== id));
    stopServerIfIdle();
  });
};
