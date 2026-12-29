import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { createDownloads, EpisodeRequest, SaveRequest } from '../../../desktop/src/main/downloads/store';

/**
 * Downloads on the phone: the PC's download code inside the phone's Node
 * engine, saving to a folder of the app's own (NodeEnginePlugin.java).
 *
 * Everything is fetched through the app's own proxy (ProxyServer.java), which
 * adds each site's headers. A save takes minutes, so the page
 * (src/android/downloads.ts) starts it and then asks how it's going.
 */

const root = process.argv.find((a) => a.startsWith('--downloads='))?.slice('--downloads='.length) ?? '';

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

Object.assign(((globalThis as any).hoshiCommands ??= {}), {
  /** returns at once; see download-state */
  'download-start': ({ request, proxy: base }: { request: SaveRequest; proxy: string }) => {
    proxy = base;
    const job: Job = { done: 0, bytes: 0 };
    jobs.set(request.id, job);
    downloads.start({ ...request, root }).then(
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
    downloads.cancel(requests.map((request) => ({ ...request, root }))),
  'download-erase': ({ id, dubbed, episodes }: { id: number; dubbed: boolean; episodes?: number[] }) =>
    downloads.erase(root, id, dubbed, episodes),
  'download-play': ({ id, episode, dubbed }: { id: number; episode: number; dubbed: boolean }) =>
    downloads.play(root, id, episode, dubbed),
  'downloads-list': async () =>
    Promise.all(
      (await downloads.list(root)).map(async ({ cover, ...anime }) => ({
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
