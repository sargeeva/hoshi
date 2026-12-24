import { App } from '@capacitor/app';
import Store from 'electron-store';

import { LIST_CHANGED_EVENT } from '../modules/localList';
import { getViewerId } from '../modules/anilist/anilistApi';
import {
  accountKeyText,
  applySyncData,
  collectSyncData,
  describeSync,
  joinAccount,
  mergeSyncData,
  setWithoutSyncing,
  splitAccount,
  SyncPayload,
} from '../modules/sync';
import { findPairingPcs, hasLocalNetworkAccess } from './net';

/**
 * Phone side of PC sync: pairs with the desktop app (main/syncServer.ts)
 * and syncs on start, when the app comes back to the front, and shortly
 * after the list or watch history changes.
 */

const STORE = new Store();
const PC_KEY = 'sync_pc';
export const SYNC_EVENT = 'hoshi-sync-status';

export interface PairedPc {
  host: string;
  port: number;
  token: string;
  name: string;
  lastSync?: number;
  lastResult?: string;
}

export const getPairedPc = (): PairedPc | null => (STORE.get(PC_KEY, null) as PairedPc | null) ?? null;

const setStatus = (pc: PairedPc | null) => {
  if (pc) STORE.set(PC_KEY, pc);
  else STORE.delete(PC_KEY);
  window.dispatchEvent(new CustomEvent(SYNC_EVENT));
};

const deviceName = () => {
  const model = navigator.userAgent.match(/Android [\d.]+; ([^;)]+)/)?.[1];
  return model && model !== 'K' ? model : 'Android phone';
};

const post = async (url: string, body: unknown, token?: string, timeout = 20000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error ?? `The PC answered ${response.status}.`);
    return data;
  } catch (error: any) {
    if (error?.name === 'AbortError')
      throw new Error("Couldn't reach the PC. Is Hoshi open on it, on the same Wi-Fi?");
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

const NEEDS_ACCESS =
  'Hoshi needs the "nearby devices / local network" permission to reach your PC. Allow it in Android settings > Apps > Hoshi > Permissions.';

/** pairs with only the code: looks for the PC that's showing one */
export const pairWithCode = async (code: string) => {
  if (!(await hasLocalNetworkAccess(true))) throw new Error(NEEDS_ACCESS);
  const pcs = await findPairingPcs().catch(() => []);
  if (!pcs.length)
    throw new Error(
      "Couldn't find a PC that's showing a code. Check that both are on the same Wi-Fi, or type the address it shows.",
    );
  // the code must only go to the right one
  if (pcs.length > 1)
    throw new Error(`More than one PC is showing a code (${pcs.map((pc) => pc.name).join(', ')}). Type the address of yours.`);
  return pairWithPc([pcs[0].host], pcs[0].port, code);
};

/** pairs with the PC; hosts = its addresses (the QR code lists them all) */
export const pairWithPc = async (hosts: string[], port: number, code: string) => {
  if (!(await hasLocalNetworkAccess(true)))
    throw new Error(NEEDS_ACCESS);
  let lastError: unknown = null;
  for (const host of hosts) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const data = await post(`http://${host}:${port}/pair`, { code: code.trim(), device: deviceName() }, undefined, 8000);
      setStatus({ host, port, token: data.token, name: data.name ?? 'PC' });
      return syncNow();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('Pairing failed.');
};

/** reads a scanned QR code ({ app: 'hoshi-sync', hosts, port, code }) */
export const parsePairingCode = (text: string) => {
  const data = JSON.parse(text);
  if (data?.app !== 'hoshi-sync' || !Array.isArray(data.hosts)) throw new Error('That is not a Hoshi pairing code.');
  return { hosts: data.hosts as string[], port: Number(data.port), code: String(data.code) };
};

export const unpairPc = () => setStatus(null);

/*
 * The AniList sign-in crosses the Wi-Fi encrypted (AES-GCM, key from the
 * pairing token). Same scheme as the PC side (main/syncServer.ts).
 */
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const accountKey = async (token: string) =>
  crypto.subtle.importKey(
    'raw',
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(accountKeyText(token))),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  );

const sealAccount = async (payload: SyncPayload, token: string) => {
  const part = splitAccount(payload);
  if (!part) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await accountKey(token),
    new TextEncoder().encode(JSON.stringify(part)),
  );
  payload.sealed = { iv: b64(iv), data: b64(new Uint8Array(data)) };
};

/** false when the PC sent a sign-in this phone couldn't read */
const unsealAccount = async (payload: SyncPayload, token: string) => {
  if (!payload?.sealed) return true;
  try {
    const text = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(payload.sealed.iv) },
      await accountKey(token),
      unb64(payload.sealed.data),
    );
    joinAccount(payload, JSON.parse(new TextDecoder().decode(text)));
    return true;
  } catch (error) {
    console.log('Sync: could not read the PC sign-in', error);
    delete payload.sealed;
    return false;
  }
};

/**
 * After the PC's sign-in arrived: check it works here; if it doesn't, drop
 * it on this phone only and offer to sign in here.
 */
const takeOverAccount = async (unreadable: boolean) => {
  let works = false;
  if (!unreadable && STORE.get('logged') === true && STORE.get('access_token')) {
    try {
      works = Boolean(await getViewerId());
    } catch {
      works = false;
    }
  }
  if (!works && (unreadable || STORE.get('logged') === true)) {
    setWithoutSyncing('logged', false);
    setWithoutSyncing('access_token', undefined);
    // eslint-disable-next-line no-alert
    if (window.confirm("Your PC's AniList sign-in couldn't be used on this phone. Sign in to AniList here?")) {
      (await import('./login')).openLogin();
      return;
    }
  }
  // the app reads the sign-in at start; don't yank an open player
  if (!document.querySelector('video')) window.location.reload();
};

let running: Promise<string> | null = null;
// changes caused by a sync itself must not start another sync
let appliedAt = 0;

/** one sync round; resolves to a short summary */
export const syncNow = (ask = true): Promise<string> => {
  if (running) return running;
  running = (async () => {
    const pc = getPairedPc();
    if (!pc) throw new Error('Not paired with a PC.');
    if (!(await hasLocalNetworkAccess(ask)))
      throw new Error('Allow Hoshi to find devices on your local network (Android settings > Apps > Hoshi > Permissions).');
    try {
      const before = collectSyncData(deviceName());
      const outgoing = collectSyncData(deviceName());
      await sealAccount(outgoing, pc.token);
      const data = await post(`http://${pc.host}:${pc.port}/sync`, { payload: outgoing }, pc.token, 60000);
      const fromPc = data.payload as SyncPayload;
      const readable = await unsealAccount(fromPc, pc.token);
      // the PC already merged; merging again keeps anything changed here meanwhile
      const merged = mergeSyncData(collectSyncData(deviceName()), fromPc);
      appliedAt = Date.now();
      const { settings, accountChanged } = applySyncData(merged);
      const { listChanges, episodes } = describeSync(before, merged);
      const parts = [
        listChanges && `${listChanges} list change${listChanges === 1 ? '' : 's'}`,
        episodes && `${episodes} episode${episodes === 1 ? '' : 's'}`,
        settings && `${settings} setting${settings === 1 ? '' : 's'}`,
        accountChanged && 'AniList sign-in',
      ].filter(Boolean);
      const summary = parts.length ? `Synced: ${parts.join(', ')}.` : 'Synced: already up to date.';
      setStatus({ ...pc, name: data.name ?? pc.name, lastSync: Date.now(), lastResult: summary });
      if (accountChanged || !readable) setTimeout(() => takeOverAccount(!readable), 300);
      return summary;
    } catch (error: any) {
      const current = getPairedPc();
      if (current) setStatus({ ...current, lastResult: error?.message ?? String(error) });
      throw error;
    }
  })().finally(() => {
    running = null;
  });
  return running;
};

const quietSync = () => {
  if (getPairedPc()) syncNow(false).catch(() => {});
};

let changeTimer: ReturnType<typeof setTimeout> | null = null;
const syncSoon = () => {
  if (!getPairedPc() || Date.now() - appliedAt < 3000) return;
  if (changeTimer) clearTimeout(changeTimer);
  changeTimer = setTimeout(quietSync, 8000);
};

export const installAutoSync = () => {
  setTimeout(quietSync, 4000);
  App.addListener('appStateChange', ({ isActive }) => {
    if (isActive) quietSync();
  }).catch(() => {});
  window.addEventListener(LIST_CHANGED_EVENT, syncSoon);
  // the player sends this when it closes (watch history changed)
  // eslint-disable-next-line global-require
  require('electron').ipcRenderer.on('update-section', (_event: unknown, section: string) => {
    if (section === 'history') syncSoon();
  });
};
