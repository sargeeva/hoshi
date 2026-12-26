import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { unscramble } from '../cast/relay';
import { readAll, WebResponse } from '../webRequest';
import { isMaster, Part, pickVariant, Playlist, readPlaylist, withoutDisguise } from './hls';

/** Saves a stream to disk as one video file. */

export type Open = (url: string, headers: Record<string, string>) => Promise<WebResponse>;

export interface SaveOptions {
  url: string;
  isM3U8: boolean;
  xorSegments?: boolean;
  wantDub: boolean;
  /** 0 = the best there is */
  maxHeight: number;
  /** without an extension */
  file: string;
  /** a folder of its own for the pieces; removed afterwards */
  temp: string;
  open: Open;
  repack: (from: string, to: string, signal: AbortSignal) => Promise<{ seconds: number }>;
  signal: AbortSignal;
  /** 0..1 and what's been downloaded so far */
  onProgress: (done: number, bytes: number) => void;
}

const AT_ONCE = 6;
const TRIES = 4;

/** the source said no: asking again won't change that */
class Refused extends Error {}
const refused = (status: number) => {
  const text = `The source refused the video (HTTP ${status})`;
  return status < 500 && status !== 408 && status !== 429 ? new Refused(text) : new Error(text);
};

export class Cancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}
const check = (signal: AbortSignal) => {
  if (signal.aborted) throw new Cancelled();
};
const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
/** no use trying again, or another source */
export const isDiskProblem = (error: any) =>
  ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'EBUSY'].includes(error?.code);

const retry = async <T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    check(signal);
    try {
      // eslint-disable-next-line no-await-in-loop
      return await run();
    } catch (error) {
      check(signal);
      if (attempt >= (error instanceof Refused ? 2 : TRIES) || isDiskProblem(error)) throw error;
      // eslint-disable-next-line no-await-in-loop
      await wait(700 * attempt * attempt);
    }
  }
};

/** the whole answer; gives up when nothing comes in for a while */
const fetchPart = (options: SaveOptions, part: Part): Promise<{ body: Buffer; finalUrl: string }> =>
  retry(options.signal, async () => {
    const headers: Record<string, string> = {};
    if (part.range) headers.Range = `bytes=${part.range.start}-${part.range.start + part.range.length - 1}`;
    const response = await options.open(part.url, headers);
    const stop = () => {
      response.cancel();
      response.stream.destroy();
    };
    const timer = setTimeout(stop, 90000);
    options.signal.addEventListener('abort', stop, { once: true });
    try {
      if (response.status >= 400) {
        response.cancel();
        throw refused(response.status);
      }
      const body = await readAll(response.stream);
      const length = Number(response.headers.get('content-length'));
      if (length && !response.headers.get('content-encoding') && body.length < length)
        throw new Error('The connection to the source broke off');
      if (part.range && response.status === 200)
        return { body: body.subarray(part.range.start, part.range.start + part.range.length), finalUrl: response.finalUrl };
      return { body, finalUrl: response.finalUrl };
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener('abort', stop);
    }
  });

const saveHls = async (options: SaveOptions): Promise<string> => {
  const { temp, signal } = options;
  const text = async (url: string) => {
    const { body, finalUrl } = await fetchPart(options, { url });
    return { text: body.toString('utf8'), base: finalUrl };
  };
  const first = await text(options.url);
  const lists: { name: string; playlist: Playlist }[] = [];
  if (isMaster(first.text)) {
    const picked = pickVariant(first.text, first.base, options.maxHeight, options.wantDub);
    const video = await text(picked.video);
    lists.push({ name: 'v', playlist: readPlaylist(video.text, video.base) });
    if (picked.audio) {
      const audio = await text(picked.audio);
      lists.push({ name: 'a', playlist: readPlaylist(audio.text, audio.base) });
    }
  } else lists.push({ name: 'v', playlist: readPlaylist(first.text, first.base) });

  // everything there is to fetch, in order
  const keys = new Map<string, Promise<Buffer>>();
  const getKey = (url: string) => {
    if (!keys.has(url)) keys.set(url, fetchPart(options, { url }).then((r) => r.body));
    return keys.get(url)!;
  };
  const jobs: { part: Part; file: string; key?: { url: string; iv: Buffer }; plain: boolean }[] = [];
  for (const { name, playlist } of lists) {
    const maps = new Map<string, string>();
    const out = ['#EXTM3U', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...playlist.segments.map((s) => s.seconds), 1))}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD'];
    let lastMap = '';
    playlist.segments.forEach((segment, i) => {
      if (segment.jump) out.push('#EXT-X-DISCONTINUITY');
      if (segment.map) {
        const id = `${segment.map.url} ${segment.map.range?.start ?? ''}`;
        if (!maps.has(id)) {
          maps.set(id, `${name}-map${maps.size}.mp4`);
          jobs.push({ part: segment.map, file: maps.get(id)!, plain: true });
        }
        if (id !== lastMap) out.push(`#EXT-X-MAP:URI="${maps.get(id)}"`);
        lastMap = id;
      }
      const file = `${name}${i}.${segment.map ? 'm4s' : 'ts'}`;
      jobs.push({ part: segment, file, key: segment.key, plain: !!segment.map });
      out.push(`#EXTINF:${segment.seconds.toFixed(5)},`, file);
    });
    out.push('#EXT-X-ENDLIST', '');
    // eslint-disable-next-line no-await-in-loop
    await fs.promises.writeFile(path.join(temp, `${name}.m3u8`), out.join('\n'));
  }

  let bytes = 0;
  let done = 0;
  let next = 0;
  /** one piece, readable; busy sites sometimes answer with something else */
  const fetchVideo = async (job: (typeof jobs)[number]) => {
    for (let attempt = 1; ; attempt++) {
      // eslint-disable-next-line no-await-in-loop
      let { body } = await fetchPart(options, job.part);
      const { length } = body;
      if (job.key) {
        // eslint-disable-next-line no-await-in-loop
        const decipher = crypto.createDecipheriv('aes-128-cbc', await getKey(job.key.url), job.key.iv);
        body = Buffer.concat([decipher.update(body), decipher.final()]);
      }
      if (options.xorSegments && !job.plain) body = unscramble(body);
      if (!job.plain) body = withoutDisguise(body);
      if (job.plain || !job.file.startsWith('v') || body[0] === 0x47) {
        bytes += length;
        return body;
      }
      if (attempt >= 3) throw new Error('The source sent something other than video');
      // eslint-disable-next-line no-await-in-loop
      await wait(1500 * attempt);
      check(signal);
    }
  };
  let failed = false;
  const worker = async () => {
    while (next < jobs.length && !failed) {
      const job = jobs[next++];
      try {
        // eslint-disable-next-line no-await-in-loop
        const body = await fetchVideo(job);
        // eslint-disable-next-line no-await-in-loop
        await fs.promises.writeFile(path.join(temp, job.file), body);
      } catch (error) {
        failed = true;
        throw error;
      }
      done += 1;
      options.onProgress((done / jobs.length) * 0.97, bytes);
    }
  };
  const results = await Promise.allSettled(Array.from({ length: AT_ONCE }, worker));
  check(signal);
  const problem = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
  if (problem) throw problem.reason;

  let entry = path.join(temp, 'v.m3u8');
  if (lists.length > 1) {
    entry = path.join(temp, 'master.m3u8');
    await fs.promises.writeFile(
      entry,
      '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="a",DEFAULT=YES,AUTOSELECT=YES,URI="a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="a"\nv.m3u8\n',
    );
  }
  const packed = path.join(temp, 'done.mp4');
  const { seconds } = await options.repack(entry, packed, signal);
  check(signal);
  const expected = lists[0].playlist.seconds;
  if (expected && seconds < expected * 0.95 - 5)
    throw new Error(`Only ${Math.round(seconds / 60)} of ${Math.round(expected / 60)} minutes could be saved`);
  return packed;
};

const extensionOf = (url: string, type: string | null) => {
  const known = /\.(mp4|mkv|webm|m4v)$/i.exec(url.split(/[?#]/)[0])?.[1].toLowerCase();
  if (known) return known === 'm4v' ? 'mp4' : known;
  if (/matroska/i.test(type ?? '')) return 'mkv';
  if (/webm/i.test(type ?? '')) return 'webm';
  return 'mp4';
};

const saveFile = async (options: SaveOptions): Promise<string> => {
  const { signal } = options;
  const part = path.join(options.temp, 'video.part');
  let have = 0;
  let total = 0;
  let extension = 'mp4';
  let stuck = 0;
  // goes on where it broke off
  for (;;) {
    check(signal);
    const before = have;
    let response: WebResponse | null = null;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      response?.cancel();
      response?.stream.destroy();
    };
    const listen = () => {
      clearTimeout(quiet);
      quiet = setTimeout(stop, 30000);
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      // eslint-disable-next-line no-await-in-loop
      response = await options.open(options.url, { Range: `bytes=${have}-` });
      const type = response.headers.get('content-type');
      if (response.status >= 400) throw refused(response.status);
      if (/^text\/|json/i.test(type ?? '')) throw new Error('The source sent a page instead of a video');
      if (response.status !== 206) have = 0; // it can only start over
      total =
        Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1]) ||
        (Number(response.headers.get('content-length')) || 0) + have;
      extension = extensionOf(options.url, type);
      // eslint-disable-next-line no-await-in-loop
      const out = await fs.promises.open(part, have ? 'r+' : 'w');
      listen();
      try {
        // eslint-disable-next-line no-await-in-loop
        for await (const chunk of response.stream) {
          const data = Buffer.from(chunk);
          await out.write(data, 0, data.length, have);
          have += data.length;
          listen();
          options.onProgress(total ? Math.min(have / total, 1) : 0, have);
        }
      } finally {
        // eslint-disable-next-line no-await-in-loop
        await out.close();
      }
      check(signal);
      if (have && (!total || have >= total)) break;
      throw new Error('The connection to the source broke off');
    } catch (error) {
      check(signal);
      if (isDiskProblem(error)) throw error;
      stuck = have > before ? 0 : stuck + 1;
      if (stuck >= (error instanceof Refused ? 2 : TRIES)) throw error;
      // eslint-disable-next-line no-await-in-loop
      await wait(1000 * (stuck + 1));
    } finally {
      clearTimeout(quiet);
      signal.removeEventListener('abort', stop);
    }
  }
  if (have < 200000) throw new Error('The source sent no real video');
  const done = path.join(options.temp, `done.${extension}`);
  await fs.promises.rename(part, done);
  return done;
};

/** returns the finished file's path */
export const saveVideo = async (options: SaveOptions): Promise<string> => {
  await fs.promises.rm(options.temp, { recursive: true, force: true });
  await fs.promises.mkdir(options.temp, { recursive: true });
  try {
    const done = await (options.isM3U8 ? saveHls(options) : saveFile(options));
    const target = options.file + path.extname(done);
    await fs.promises.rm(target, { force: true });
    await fs.promises.rename(done, target);
    options.onProgress(1, (await fs.promises.stat(target)).size);
    return target;
  } finally {
    await fs.promises.rm(options.temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
};
