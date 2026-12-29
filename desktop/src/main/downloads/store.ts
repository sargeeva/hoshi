import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';

import { readAll, WebResponse } from '../webRequest';
import { Cancelled, isDiskProblem, saveVideo, Useless } from './save';

/**
 * The download folder: saves episodes into it, keeps track of what's in it
 * and hands finished ones to the player. Used by the PC (./index.ts) and by
 * the phone's Node engine (Hoshi-Android/tools/engine/downloads.ts).
 *
 * <folder>/<anime> [Sub]/Episode 01 [Sub].mp4, its subtitles in Subtitles/, and a
 * hoshi.json that says which anime it is (dubs: <anime> [Dub]). What counts is what's in the
 * folder: an episode deleted there is gone here too.
 */

export interface DownloadedEpisode {
  episode: number;
  dubbed: boolean;
  file: string;
  size: number;
  subtitles: { lang: string; file: string }[];
}
export interface DownloadedAnime {
  id: number;
  title: string;
  dubbed: boolean;
  folder: string;
  /** what the list needs without the internet; only with `saveCovers` */
  media?: any;
  cover?: string;
  episodes: DownloadedEpisode[];
}
export interface EpisodeRequest {
  id: string;
  root: string;
  anime: { id: number; title: string; media?: any };
  episode: number;
  dubbed: boolean;
}
export interface SaveRequest extends EpisodeRequest {
  /** the source it's from: each keeps its own pieces */
  source: string;
  maxHeight: number;
  stream: { url: string; isM3U8: boolean; xorSegments?: boolean };
  subtitles: { lang: string; vtt: string }[];
}

export interface DownloadsHost {
  /** `stream` is the address the player would open; pieces on hosts nobody has seen get its headers */
  open: (url: string, headers: Record<string, string>, stream: string) => Promise<WebResponse>;
  repack: (from: string, to: string, signal: AbortSignal) => Promise<{ seconds: number }>;
  onProgress: (id: string, done: number, bytes: number) => void;
  /** something is being saved, or nothing is anymore */
  onBusy?: (busy: boolean) => void;
  /** also keeps the picture and details, to show the list without the internet */
  saveCovers?: boolean;
}

const INFO = 'hoshi.json';
const SUBTITLES = 'Subtitles';
const COVER = 'cover.jpg';

/** a name Windows, macOS and Linux all take */
const safeName = (name: string) => {
  const clean = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .replace(/[. ]+$/, '');
  return !clean || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) ? `Anime ${clean}`.trim() : clean;
};

const readInfo = async (folder: string): Promise<{ id: number; title: string; dubbed: boolean; media?: any; episodes: any[] } | null> => {
  try {
    const info = JSON.parse(await fs.promises.readFile(path.join(folder, INFO), 'utf8'));
    return Number.isInteger(info?.id) && Array.isArray(info.episodes) ? { ...info, dubbed: info.dubbed === true } : null;
  } catch {
    return null;
  }
};

/** names in hoshi.json stay inside its folder */
const inside = (folder: string, name: unknown) =>
  typeof name === 'string' && name && path.basename(name) === name ? path.join(folder, name) : null;

const list = async (root: string): Promise<DownloadedAnime[]> => {
  const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries
      .filter((e) => e.isDirectory())
      .map(async (entry): Promise<DownloadedAnime | null> => {
        const folder = path.join(root, entry.name);
        const info = await readInfo(folder);
        if (!info) return null;
        const episodes: DownloadedEpisode[] = [];
        for (const e of info.episodes) {
          const file = inside(folder, e?.file);
          // eslint-disable-next-line no-await-in-loop
          const stat = file && (await fs.promises.stat(file).catch(() => null));
          if (!file || !stat || !stat.isFile()) continue;
          episodes.push({
            episode: Number(e.episode),
            dubbed: info.dubbed,
            file,
            size: stat.size,
            subtitles: (Array.isArray(e.subtitles) ? e.subtitles : [])
              .map((s: any) => ({ lang: String(s?.lang ?? 'Unknown'), file: inside(path.join(folder, SUBTITLES), s?.file) }))
              .filter((s: any) => s.file && fs.existsSync(s.file)),
          });
        }
        episodes.sort((a, b) => a.episode - b.episode);
        if (!episodes.length) return null;
        const cover = path.join(folder, COVER);
        return {
          id: info.id,
          title: String(info.title ?? entry.name),
          dubbed: info.dubbed,
          folder,
          episodes,
          ...(info.media ? { media: info.media } : {}),
          ...(fs.existsSync(cover) ? { cover } : {}),
        };
      }),
  );
  return found.filter(Boolean) as DownloadedAnime[];
};

/** the anime's folder (a second show with the same name gets its number added) */
const folderFor = async (root: string, anime: { id: number; title: string }, dubbed: boolean) => {
  const existing = (await list(root)).find((a) => a.id === anime.id && a.dubbed === dubbed);
  if (existing) return existing.folder;
  const kind = dubbed ? '[Dub]' : '[Sub]';
  const folder = path.join(root, `${safeName(anime.title)} ${kind}`);
  const info = await readInfo(folder);
  return info && info.id !== anime.id ? path.join(root, `${safeName(anime.title)} (${anime.id}) ${kind}`) : folder;
};

const nameOf = ({ episode, dubbed }: EpisodeRequest) =>
  `Episode ${String(episode).padStart(2, '0')} [${dubbed ? 'Dub' : 'Sub'}]`;
/** what there is of an unfinished episode, a folder per source */
const partsOf = (folder: string, request: EpisodeRequest) => path.join(folder, `.part ${nameOf(request)}`);
const remove = (folder: string) =>
  fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});

const explain = (error: any) => {
  if (error?.code === 'ENOSPC') return 'There is no space left';
  if (isDiskProblem(error)) return "Hoshi can't write to the download folder";
  if (/^net::ERR_|socket hang up|ECONNRE|aborted/.test(`${error?.message} ${error?.code}`)) return 'The connection was lost';
  return String(error?.message ?? error);
};

export const createDownloads = (host: DownloadsHost) => {
  const running = new Map<string, { abort: AbortController; ended: Promise<void> }>();
  /** being cleaned up after a cancel */
  const leaving = new Map<string, Promise<void>>();

  const saveCover = async (folder: string, images?: Record<string, string>) => {
    const url = images?.large ?? images?.medium;
    const file = path.join(folder, COVER);
    if (!url || fs.existsSync(file)) return;
    const response = await host.open(url, {}, url);
    if (response.status !== 200) {
      response.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    await fs.promises.writeFile(file, await readAll(response.stream));
  };

  const save = async (request: SaveRequest, signal: AbortSignal) => {
    const root = path.resolve(request.root);
    await fs.promises.mkdir(root, { recursive: true });
    const folder = await folderFor(root, request.anime, request.dubbed);
    await fs.promises.mkdir(folder, { recursive: true });
    const name = nameOf(request);
    const parts = partsOf(folder, request);
    let last = 0;
    const { url, isM3U8, xorSegments } = request.stream;
    const file = await saveVideo({
      url,
      isM3U8,
      xorSegments,
      wantDub: request.dubbed,
      maxHeight: request.maxHeight,
      file: path.join(folder, name),
      temp: path.join(parts, crypto.createHash('sha1').update(request.source).digest('hex').slice(0, 12)),
      open: (target, headers) => host.open(target, headers, url),
      repack: host.repack,
      signal,
      onProgress: (done, bytes) => {
        if (Date.now() - last < 400) return;
        last = Date.now();
        host.onProgress(request.id, done, bytes);
      },
    });
    await remove(parts);
    const subtitles: { lang: string; file: string }[] = [];
    if (request.subtitles.length) await fs.promises.mkdir(path.join(folder, SUBTITLES), { recursive: true });
    for (const { lang, vtt } of request.subtitles) {
      const subtitle = `${name} ${safeName(`${subtitles.length + 1} ${lang}`)}.vtt`;
      // eslint-disable-next-line no-await-in-loop
      await fs.promises.writeFile(path.join(folder, SUBTITLES, subtitle), vtt);
      subtitles.push({ lang, file: subtitle });
    }
    const info = (await readInfo(folder)) ?? {
      id: request.anime.id,
      title: request.anime.title,
      dubbed: request.dubbed,
      episodes: [],
    };
    info.episodes = info.episodes.filter((e) => e.episode !== request.episode);
    info.episodes.push({ episode: request.episode, file: path.basename(file), subtitles });
    if (host.saveCovers && request.anime.media) {
      info.media = request.anime.media;
      await saveCover(folder, request.anime.media.coverImage).catch((error) => console.log('No cover saved:', error?.message));
    }
    await fs.promises.writeFile(path.join(folder, INFO), JSON.stringify(info, null, 2));
  };

  const start = async (request: SaveRequest) => {
    // the page was reloaded in the middle of it
    const before = running.get(request.id);
    before?.abort.abort();
    await before?.ended;
    await leaving.get(request.id);
    const abort = new AbortController();
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    running.set(request.id, { abort, ended });
    host.onBusy?.(true);
    try {
      await save(request, abort.signal);
      return { ok: true };
    } catch (error: any) {
      if (!(error instanceof Cancelled)) console.log('Download failed:', error?.message ?? error);
      return {
        ok: false,
        cancelled: abort.signal.aborted,
        // another source wouldn't help
        final: isDiskProblem(error),
        // nothing of it was kept
        useless: error instanceof Useless,
        error: explain(error),
      };
    } finally {
      running.delete(request.id);
      end();
      host.onBusy?.(running.size > 0);
    }
  };

  /** taken off the list: what there is of them goes too */
  const cancel = async (requests: EpisodeRequest[]) => {
    await Promise.all(
      requests.map(async (request) => {
        const active = running.get(request.id);
        active?.abort.abort();
        // (the phone cancels in both of its folders at once)
        const before = leaving.get(request.id);
        const clean = (async () => {
          await active?.ended;
          await before;
          await remove(partsOf(await folderFor(path.resolve(request.root), request.anime, request.dubbed), request));
        })().catch(() => {});
        leaving.set(request.id, clean);
        await clean;
        if (leaving.get(request.id) === clean) leaving.delete(request.id);
      }),
    );
  };

  /** stops for now; what there is stays for the next try */
  const pause = async (id: string) => {
    const active = running.get(id);
    active?.abort.abort();
    await active?.ended;
  };

  /** deletes finished episodes (all of that anime's when none are named); only what Hoshi put there */
  const erase = async (root: string, id: number, dubbed: boolean, numbers?: number[]) => {
    const anime = (await list(path.resolve(root))).find((a) => a.id === id && a.dubbed === dubbed);
    if (!anime) return;
    const gone = anime.episodes.filter((e) => !numbers || numbers.includes(e.episode));
    for (const file of gone.flatMap((e) => [e.file, ...e.subtitles.map((s) => s.file)]))
      // eslint-disable-next-line no-await-in-loop
      await fs.promises.rm(file, { force: true, maxRetries: 5, retryDelay: 200 });
    const info = await readInfo(anime.folder);
    if (!info) return;
    info.episodes = info.episodes.filter((e) => !gone.some((g) => g.episode === Number(e.episode)));
    if (info.episodes.length) {
      await fs.promises.writeFile(path.join(anime.folder, INFO), JSON.stringify(info, null, 2));
      return;
    }
    await fs.promises.rm(path.join(anime.folder, INFO), { force: true });
    await fs.promises.rm(path.join(anime.folder, COVER), { force: true });
    // (these stay when something else is in them)
    await fs.promises.rmdir(path.join(anime.folder, SUBTITLES)).catch(() => {});
    await fs.promises.rmdir(anime.folder).catch(() => {});
  };

  /* ---- the finished files, for the player (and a TV, see cast/relay.ts) ---- */

  const key = crypto.randomBytes(16).toString('hex');
  const shared = new Map<string, string>();
  let server: Promise<string> | null = null;
  const TYPES: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.vtt': 'text/vtt; charset=utf-8',
    '.jpg': 'image/jpeg',
  };
  const startServer = () => {
    server ??= new Promise<string>((resolve, reject) => {
      const s = http.createServer(async (req, res) => {
        const [, given, id] = (req.url ?? '').split('?')[0].split('/');
        const file = given === key ? shared.get(id) : undefined;
        const stat = file ? await fs.promises.stat(file).catch(() => null) : null;
        if (!file || !stat) {
          res.writeHead(404).end();
          return;
        }
        const headers: Record<string, string | number> = {
          'Access-Control-Allow-Origin': '*',
          'Accept-Ranges': 'bytes',
          'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        };
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
        let start = 0;
        let end = stat.size - 1;
        if (range && (range[1] || range[2])) {
          if (range[1]) {
            start = Number(range[1]);
            if (range[2]) end = Math.min(end, Number(range[2]));
          } else start = Math.max(0, stat.size - Number(range[2]));
          if (start > end) {
            res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
            return;
          }
          headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
        }
        headers['Content-Length'] = end - start + 1;
        res.writeHead(headers['Content-Range'] ? 206 : 200, headers);
        if (req.method === 'HEAD' || !stat.size) {
          res.end();
          return;
        }
        const stream = fs.createReadStream(file, { start, end });
        stream.on('error', () => res.destroy());
        res.on('close', () => stream.destroy());
        stream.pipe(res);
      });
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(s.address() as any).port}/${key}`));
    });
    return server;
  };

  /** an address for a file */
  const share = async (file: string) => {
    const base = await startServer();
    const token = crypto.createHash('sha1').update(key + file).digest('hex').slice(0, 20);
    shared.set(token, file);
    return `${base}/${token}/${encodeURIComponent(path.basename(file))}`;
  };

  const play = async (root: string, id: number, episode: number, dubbed: boolean) => {
    const found = (await list(path.resolve(root)))
      .find((a) => a.id === id && a.dubbed === dubbed)
      ?.episodes.find((e) => e.episode === episode);
    if (!found) return null;
    return {
      url: await share(found.file),
      subtitles: await Promise.all(found.subtitles.map(async (s) => ({ lang: s.lang, url: await share(s.file) }))),
    };
  };

  return { start, pause, cancel, erase, list: (root: string) => list(path.resolve(root)), share, play };
};
