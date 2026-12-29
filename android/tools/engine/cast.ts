import http from 'node:http';
import { Readable } from 'node:stream';

import { CastLoad, createCast } from '../../../desktop/src/main/cast/controller';

/**
 * Casting on the phone: the PC's cast code inside the phone's Node engine.
 * The page (src/android/cast.ts) calls these over the engine's control port
 * and waits on 'cast-events' for news from the TV.
 *
 * Videos from the web arrive here as addresses of the app's own proxy
 * (ProxyServer.java), which adds each site's headers.
 */

interface CastEvent {
  n: number;
  name: string;
  data: object;
}

const POLL_MS = 20000;
/** the page asks for news all the time; when it stopped for long, it is gone */
const PAGE_GONE_MS = 10 * 60000;

let count = 0;
let events: CastEvent[] = [];
const waiting = new Set<() => void>();
let lastPoll = Date.now();

const cast = createCast({
  emit: (name, data) => {
    count += 1;
    events = [...events.slice(-199), { n: count, name, data }];
    waiting.forEach((wake) => wake());
  },
  open: (url, headers) =>
    new Promise((resolve, reject) => {
      http
        .get(url, { headers }, (res) => {
          res.on('error', () => {});
          const out = new Headers();
          Object.entries(res.headers).forEach(([k, v]) => v !== undefined && out.set(k, String(v)));
          resolve({ status: res.statusCode ?? 502, headers: out, stream: res as Readable, finalUrl: url, cancel: () => void res.destroy() });
        })
        .once('error', reject);
    }),
});

setInterval(() => {
  if (cast.isCasting() && !waiting.size && Date.now() - lastPoll > PAGE_GONE_MS) cast.stop().catch(() => {});
}, 10000);

Object.assign(((globalThis as any).hoshiCommands ??= {}), {
  'cast-find': () => cast.find(),
  'cast-connect': ({ id }: { id: string }) => {
    lastPoll = Date.now();
    return cast.connect(id);
  },
  'cast-load': (load: CastLoad) => cast.load(load),
  'cast-command': ({ name, value }: { name: string; value?: unknown }) => cast.command(name, value),
  'cast-stop': () => cast.stop(),
  /** news after number `after` (left out: only says where the count is), waiting for some if asked */
  'cast-events': async ({ after, wait }: { after?: number; wait?: boolean }) => {
    lastPoll = Date.now();
    if (after === undefined) return { n: count, events: [] };
    if (wait && count <= after)
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, POLL_MS);
        waiting.add(done);
      });
    lastPoll = Date.now();
    return { n: count, events: events.filter((e) => e.n > after) };
  },
});
