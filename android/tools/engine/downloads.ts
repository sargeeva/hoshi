import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { createDownloads, DownloadedAnime, EpisodeRequest, SaveRequest } from '../../../desktop/src/main/downloads/store';

/**
 * Downloads on the phone: the PC's download code inside the phone's Node
 * engine, saving to a folder of the app's own or to Downloads/Hoshi
 * (NodeEnginePlugin.java). Both are always looked at, so switching loses nothing.
 *
 * Everything is fetched through the app's own proxy (ProxyServer.java), which
 * adds each site's headers. A save takes minutes, so the page
 * (src/android/downloads.ts) starts it and then asks how it's going.
 */

const argument = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';
const root = argument('downloads');
const sharedRoot = argument('shared-downloads');
const roots = [root, sharedRoot].filter(Boolean);

/** the app's proxy, "http://127.0.0.1:<port>/" */
let proxy = '';
const isLocal = (url: string) => /^http:\/\/127\.0\.0\.1[:/]/.test(url);
const viaProxy = (url: string) => (isLocal(url) || !proxy ? url : proxy + url.replace(/^(https?):\/\//i, (_m, scheme) => `${scheme.toLowerCase()}/`));

interface Job {
  done: number;
  bytes: number;
  result?: object;
}
const jobs = new Map<string, Job>();

/** in a thread of its own, so torrents and casting aren't held up by a big file */
const repack = (from: string, to: string, signal: AbortSignal): Promise<{ seconds: number }> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(path.join(path.dirname(fileURLToPath(import.meta.url)), 'repack.mjs'), { workerData: { from, to } });
    const stop = () => void worker.terminate();
    signal.addEventListener('abort', stop, { once: true });
    worker.once('message', (message: any) => {
      if (message.ok) resolve(message.result);
      else reject(Object.assign(new Error(message.error), { code: message.code }));
    });
    worker.once('error', reject);
    worker.once('exit', () => {
      signal.removeEventListener('abort', stop);
      reject(new Error('Saving the video stopped early'));
    });
  });

const downloads = createDownloads({
  open: (url, headers, stream) =>
    new Promise((resolve, reject) => {
      const site = isLocal(stream) ? '' : new URL(stream).hostname;
      const target = viaProxy(url);
      const request = http
        // (for pieces on a site the proxy has no headers for: use the stream's)
        .get(target, { headers: { ...headers, ...(site ? { 'X-Hoshi-From': site } : {}) } }, (res) => {
          clearTimeout(timer);
          res.on('error', () => {});
          const out = new Headers();
          Object.entries(res.headers).forEach(([k, v]) => v !== undefined && out.set(k, String(v)));
          resolve({ status: res.statusCode ?? 502, headers: out, stream: res as Readable, finalUrl: target, cancel: () => void res.destroy() });
        })
        .once('error', reject);
      const timer = setTimeout(() => request.destroy(new Error('The source did not answer')), 60000);
      request.once('close', () => clearTimeout(timer));
    }),
  repack,
  onProgress: (id, done, bytes) => {
    const job = jobs.get(id);
    if (job) Object.assign(job, { done, bytes });
  },
  saveCovers: true,
});

/** an anime with episodes in both places is one */
const listAll = async () => {
  const all = new Map<string, DownloadedAnime>();
  (await Promise.all(roots.map((r) => downloads.list(r)))).flat().forEach((anime) => {
    const key = `${anime.id} ${anime.dubbed}`;
    const known = all.get(key);
    if (!known) {
      all.set(key, anime);
      return;
    }
    known.cover ??= anime.cover;
    known.media ??= anime.media;
    known.episodes = [
      ...known.episodes,
      ...anime.episodes.filter((e) => !known.episodes.some((k) => k.episode === e.episode)),
    ].sort((a, b) => a.episode - b.episode);
  });
  return [...all.values()];
};

Object.assign(((globalThis as any).hoshiCommands ??= {}), {
  /** returns at once; see download-state */
  'download-start': ({ request, shared, proxy: base }: { request: SaveRequest; shared?: boolean; proxy: string }) => {
    proxy = base;
    const job: Job = { done: 0, bytes: 0 };
    jobs.set(request.id, job);
    const to = (shared && sharedRoot) || root;
    const save = async () => {
      // what was begun in the other place isn't used anymore
      await downloads.cancel(roots.filter((r) => r !== to).map((r) => ({ ...request, root: r })));
      return downloads.start({ ...request, root: to });
    };
    save().then(
      (result) => {
        job.result = result;
      },
      (error) => {
        job.result = { ok: false, error: String(error?.message ?? error) };
      },
    );
  },
  'download-state': ({ id }: { id: string }) => {
    const job = jobs.get(id);
    if (job?.result) jobs.delete(id);
    return job ?? null;
  },
  'download-pause': ({ id }: { id: string }) => downloads.pause(id),
  'download-cancel': ({ requests }: { requests: EpisodeRequest[] }) =>
    downloads.cancel(roots.flatMap((r) => requests.map((request) => ({ ...request, root: r })))),
  'download-erase': async ({ id, dubbed, episodes }: { id: number; dubbed: boolean; episodes?: number[] }) => {
    await Promise.all(roots.map((r) => downloads.erase(r, id, dubbed, episodes)));
  },
  'download-play': async ({ id, episode, dubbed }: { id: number; episode: number; dubbed: boolean }) =>
    (await Promise.all(roots.map((r) => downloads.play(r, id, episode, dubbed)))).find(Boolean) ?? null,
  'downloads-list': async () =>
    Promise.all(
      (await listAll()).map(async ({ cover, ...anime }) => ({
        ...anime,
        ...(cover ? { cover: await downloads.share(cover) } : {}),
      })),
    ),
  /** bytes left on the phone */
  'downloads-free': async () => {
    await fs.promises.mkdir(root, { recursive: true });
    const { bavail, bsize } = await fs.promises.statfs(root);
    return bavail * bsize;
  },
});
