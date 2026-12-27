import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, shell, utilityProcess } from 'electron';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';

import { openUrl } from '../webRequest';
import { Cancelled, isDiskProblem, saveVideo, Useless } from './save';

/**
 * Downloads (Settings > Experiments). The page finds the stream and decides
 * what's next (modules/downloads.ts); this saves it, keeps track of what's in
 * the folder and hands finished episodes to the player.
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
  episodes: DownloadedEpisode[];
}
interface EpisodeRequest {
  id: string;
  root: string;
  anime: { id: number; title: string };
  episode: number;
  dubbed: boolean;
}
interface SaveRequest extends EpisodeRequest {
  /** the source it's from: each keeps its own pieces */
  source: string;
  maxHeight: number;
  stream: { url: string; isM3U8: boolean; xorSegments?: boolean };
  subtitles: { lang: string; vtt: string }[];
}

const INFO = 'hoshi.json';
const SUBTITLES = 'Subtitles';
const running = new Map<string, { abort: AbortController; ended: Promise<void> }>();

/** being cleaned up after a cancel */
const leaving = new Map<string, Promise<void>>();

const defaultRoot = () => path.join(app.getPath('videos'), 'Hoshi');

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

const readInfo = async (folder: string): Promise<{ id: number; title: string; dubbed: boolean; episodes: any[] } | null> => {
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
        return { id: info.id, title: String(info.title ?? entry.name), dubbed: info.dubbed, folder, episodes };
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

const runRepack = (from: string, to: string, signal: AbortSignal): Promise<{ seconds: number }> => {
  const worker = path.join(__dirname, 'repackWorker.js');
  // (a development run has no bundle of its own for it)
  if (!fs.existsSync(worker)) return import('./repack').then(({ repack }) => repack(from, to));
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(worker, [], { serviceName: 'Hoshi Downloads', stdio: 'ignore' });
    const stop = () => child.kill();
    signal.addEventListener('abort', stop, { once: true });
    child.once('message', (message: any) => {
      if (message?.ok) resolve(message.result);
      else reject(new Error(message?.error ?? 'Saving the video failed'));
      child.kill();
    });
    child.once('exit', () => {
      signal.removeEventListener('abort', stop);
      reject(new Error('Saving the video stopped early'));
    });
    child.postMessage({ from, to });
  });
};

const explain = (error: any) => {
  if (error?.code === 'ENOSPC') return 'The disk is full';
  if (isDiskProblem(error)) return "Hoshi can't write to the download folder";
  if (/^net::ERR_/.test(error?.message ?? '')) return 'The connection was lost';
  return String(error?.message ?? error);
};

export const initDownloads = (
  getWindow: () => BrowserWindow | null,
  headersFor: (url: string) => Record<string, string> | undefined,
) => {
  let awake: number | null = null;
  const keepAwake = () => {
    if (running.size && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
    else if (!running.size && awake !== null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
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
      // the same headers the player's requests get; pieces can be on hosts
      // nobody has seen yet, those get the playlist's
      open: (target, headers) => openUrl(target, { ...(headersFor(target) ?? headersFor(url) ?? {}), ...headers }),
      repack: runRepack,
      signal,
      onProgress: (done, bytes) => {
        if (Date.now() - last < 400) return;
        last = Date.now();
        const window = getWindow();
        if (window && !window.isDestroyed()) window.webContents.send('download-progress', { id: request.id, done, bytes });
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
    await fs.promises.writeFile(path.join(folder, INFO), JSON.stringify(info, null, 2));
  };

  ipcMain.handle('download-save', async (_event, request: SaveRequest) => {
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
    keepAwake();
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
      keepAwake();
    }
  });
  // taken off the list: what there is of them goes too
  ipcMain.handle('download-cancel', async (_event, requests: EpisodeRequest[]) => {
    await Promise.all(
      requests.map(async (request) => {
        const active = running.get(request.id);
        active?.abort.abort();
        const clean = (async () => {
          await active?.ended;
          await remove(partsOf(await folderFor(path.resolve(request.root), request.anime, request.dubbed), request));
        })().catch(() => {});
        leaving.set(request.id, clean);
        await clean;
        if (leaving.get(request.id) === clean) leaving.delete(request.id);
      }),
    );
  });
  ipcMain.handle('downloads-default-folder', () => defaultRoot());
  ipcMain.handle('downloads-list', (_event, root: string) => list(path.resolve(root)));
  ipcMain.handle('downloads-pick-folder', async (event, current: string) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: 'Where should episodes be downloaded?',
      defaultPath: fs.existsSync(current) ? current : undefined,
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
    };
    const result = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('downloads-open-folder', async (_event, root: string, animeId?: number, dubbed?: boolean) => {
    const anime = animeId
      ? (await list(path.resolve(root))).find((a) => a.id === animeId && a.dubbed === dubbed)
      : undefined;
    const folder = anime?.folder ?? path.resolve(root);
    await fs.promises.mkdir(folder, { recursive: true }).catch(() => {});
    return shell.openPath(folder);
  });

  /* ---- the finished files, for the player (and a TV, see cast/relay.ts) ---- */

  const key = crypto.randomBytes(16).toString('hex');
  const shared = new Map<string, string>();
  let server: Promise<string> | null = null;
  const TYPES: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.vtt': 'text/vtt; charset=utf-8',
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

  ipcMain.handle('download-play', async (_event, root: string, id: number, episode: number, dubbed: boolean) => {
    const found = (await list(path.resolve(root)))
      .find((a) => a.id === id && a.dubbed === dubbed)
      ?.episodes.find((e) => e.episode === episode);
    if (!found) return null;
    const base = await startServer();
    const share = (file: string) => {
      const token = crypto.createHash('sha1').update(key + file).digest('hex').slice(0, 20);
      shared.set(token, file);
      return `${base}/${token}/${encodeURIComponent(path.basename(file))}`;
    };
    return {
      url: share(found.file),
      subtitles: found.subtitles.map((s) => ({ lang: s.lang, url: share(s.file) })),
    };
  });
};
