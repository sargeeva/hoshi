import { registerPlugin } from '@capacitor/core';

import { torrentCommand as engine } from './engine';
import { hasLocalNetworkAccess, proxyUrl } from './net';

/**
 * Casting on the phone: answers the same ipcRenderer calls as the PC's main
 * process (main/cast). The work is done in the app's Node engine
 * (tools/engine/cast.ts); its news from the TV is fetched from here.
 */

interface CastServicePlugin {
  start(options: { name: string }): Promise<void>;
  stop(): Promise<void>;
}

/** keeps the app running while the phone is locked or another app is open */
const CastService = registerPlugin<CastServicePlugin>('CastService');

type Emit = (channel: string, ...args: any[]) => void;
interface News {
  n: number;
  events: { n: number; name: string; data: any }[];
}

const names = new Map<string, string>();
let emit: Emit = () => {};
let seen: number | undefined;
let connected = false;
let listening = false;

const setConnected = (on: boolean, name = '') => {
  if (on === connected) return;
  connected = on;
  (on ? CastService.start({ name }) : CastService.stop()).catch((error) => console.log('Cast service:', error));
};

const pass = (news: News) => {
  news.events.forEach((event) => {
    if (seen !== undefined && event.n <= seen) return; // two answers can overlap
    seen = event.n;
    if (event.name === 'device') names.set(event.data.id, event.data.name);
    if (event.name === 'closed') setConnected(false);
    emit('cast', event.name, event.data);
  });
};

const catchUp = async () => {
  if (seen === undefined) seen = ((await engine('cast-events')) as News).n;
  else pass((await engine('cast-events', { after: seen })) as News);
};

const listen = async (wanted: () => boolean) => {
  if (listening) return;
  listening = true;
  let failures = 0;
  while (wanted()) {
    try {
      // eslint-disable-next-line no-await-in-loop
      pass((await engine('cast-events', { after: seen, wait: true })) as News);
      failures = 0;
    } catch (error) {
      failures += 1;
      if (failures >= 5) {
        if (connected) {
          setConnected(false);
          emit('cast', 'closed', { reason: 'Lost the connection to the TV' });
        }
        break;
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  listening = false;
};

let searching = 0;
const wanted = () => connected || searching > 0;

export const castHandlers = (send: Emit): Record<string, (...args: any[]) => Promise<unknown>> => {
  emit = send;
  return {
    'cast-find': async () => {
      if (!(await hasLocalNetworkAccess(true)))
        throw new Error("Hoshi isn't allowed to look for devices on your Wi-Fi. Allow it in Android's settings: Apps > Hoshi > Permissions.");
      await catchUp();
      searching += 1;
      listen(wanted);
      try {
        await engine('cast-find');
        await catchUp();
      } finally {
        searching -= 1;
      }
    },
    'cast-connect': async (id: string) => {
      await catchUp();
      await engine('cast-connect', { id });
      setConnected(true, names.get(id) ?? 'TV');
      listen(wanted);
    },
    'cast-load': (load: any) => engine('cast-load', { ...load, media: { ...load.media, url: proxyUrl(load.media.url) } }),
    'cast-command': (name: string, value?: unknown) => engine('cast-command', { name, value }),
    'cast-stop': async () => {
      if (!connected) return;
      setConnected(false);
      await engine('cast-stop');
    },
  };
};
