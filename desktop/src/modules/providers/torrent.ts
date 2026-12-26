import axios from 'axios';
import Store from 'electron-store';

import { searchAniList } from './custom';

/**
 * Torrent source (Settings > Torrent, off by default), done the way Hayase
 * does it (github.com/hayase-app):
 *
 *  - Hoshi ships no torrent sites. The user adds extension repos: a JSON
 *    manifest (Hayase's format, so Hayase extension links work here) that
 *    points at a JS module with single / batch / movie search functions.
 *  - Extension code runs in a Web Worker: no Node, no access to the app,
 *    only fetch. Results are checked before they're used.
 *  - The best result is streamed by the torrent engine in the main process
 *    (release/app/torrent-worker.mjs, WebTorrent) over a local HTTP port.
 */

const STORE = new Store();

export const TORRENT_FLAG = 'TORRENT';
export const TORRENT_ENABLED_KEY = 'torrent_enabled';
export const TORRENT_ACCEPTED_KEY = 'torrent_disclaimer_accepted';
const EXTENSIONS_KEY = 'torrent_extensions';
export const TORRENT_RESOLUTION_KEY = 'torrent_resolution';
/** 'temp' (default) | 'folder' | 'ram' */
export const TORRENT_STORAGE_KEY = 'torrent_storage';
export const TORRENT_FOLDER_KEY = 'torrent_folder';
export const TORRENT_RAM_KEY = 'torrent_ram_mb';
/** folder storage: keep the episode after the player closes */
export const TORRENT_KEEP_KEY = 'torrent_keep';
/** skip the choose-torrent popup and play the best result */
export const TORRENT_AUTOPICK_KEY = 'torrent_autopick';

export type TorrentStorage = 'temp' | 'folder' | 'ram';
export const getTorrentStorage = (): TorrentStorage => {
  const value = STORE.get(TORRENT_STORAGE_KEY, 'temp') as TorrentStorage;
  if (value === 'folder' && !STORE.get(TORRENT_FOLDER_KEY)) return 'temp';
  return ['temp', 'folder', 'ram'].includes(value) ? value : 'temp';
};
export const getTorrentFolder = () => (STORE.get(TORRENT_FOLDER_KEY, '') as string) || '';
// phones (the Android app) get a smaller default: Android closes apps that use too much
const DEFAULT_RAM_MB = (window as any).Capacitor ? 1024 : 4096;
export const getTorrentRamMB = () => Number(STORE.get(TORRENT_RAM_KEY, DEFAULT_RAM_MB)) || DEFAULT_RAM_MB;
export const getTorrentKeep = () => STORE.get(TORRENT_KEEP_KEY, false) === true;
export const isTorrentAutoPick = () => STORE.get(TORRENT_AUTOPICK_KEY, false) === true;

export const isTorrentEnabled = () => STORE.get(TORRENT_ENABLED_KEY, false) === true;

export type Accuracy = 'high' | 'medium' | 'low';

/** Hayase's extension manifest entry */
export interface ExtensionConfig {
  name: string;
  id: string;
  version: string;
  description?: string;
  type: 'torrent' | 'nzb' | 'url' | string;
  accuracy: Accuracy;
  icon?: string;
  media?: 'sub' | 'dub' | 'both';
  languages?: string[];
  update?: string;
  code: string;
}

export interface SavedExtension {
  config: ExtensionConfig;
  /** the manifest link the user added */
  source: string;
  code: string;
  enabled: boolean;
}

export interface TorrentResult {
  title: string;
  link: string;
  hash: string;
  seeders: number;
  leechers: number;
  downloads: number;
  accuracy: Accuracy;
  size: number;
  date: number;
  type?: 'batch' | 'best' | 'alt';
  extension: string;
  /** the title names another season or episode: never picked by itself */
  wrong?: boolean;
}

/* ---------------- extension storage ---------------- */

export const getExtensions = (): SavedExtension[] =>
  (STORE.get(EXTENSIONS_KEY, []) as SavedExtension[]) ?? [];

const saveExtensions = (list: SavedExtension[]) => {
  STORE.set(EXTENSIONS_KEY, list);
  workers.forEach((w) => w.worker.terminate());
  workers.clear();
};

/**
 * Hayase's link forms:
 *   https://...                      as is
 *   gh:user/repo[/path]              -> https://esm.sh/gh/user/repo[/path]/index.json
 *   npm:package[/path]               -> https://esm.sh/package[/path]/index.json
 */
const manifestUrl = (link: string) => {
  const url = link.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(url)) return url;
  const m = /^(gh|npm):(.+)$/i.exec(url);
  if (!m) throw new Error('Use an https:// link, or gh:user/repo like in Hayase.');
  const processed = `https://esm.sh${m[1].toLowerCase() === 'gh' ? '/gh' : ''}/${m[2]}`;
  return processed.endsWith('.json') ? processed : `${processed}/index.json`;
};

const codeUrl = (link: string) => {
  if (/^https?:\/\//i.test(link)) return link;
  const m = /^(gh|npm):(.+)$/i.exec(link);
  if (!m) throw new Error(`Unsupported code link: ${link}`);
  if (m[1].toLowerCase() === 'gh') {
    const [user, repo, ...rest] = m[2].split('/');
    return `https://esm.sh/gh/${user}/${repo}/es2022/${rest.join('/')}.mjs`;
  }
  const [pkg, ...rest] = m[2].split('/');
  return `https://esm.sh/${pkg}/es2022/${rest.join('/')}.mjs`;
};

const isValidConfig = (c: any): c is ExtensionConfig =>
  !!c &&
  typeof c === 'object' &&
  ['name', 'version', 'id', 'type', 'accuracy', 'code'].every((k) => typeof c[k] === 'string');

/** adds every torrent extension in a manifest; returns the names added */
export const addExtensionRepo = async (link: string): Promise<string[]> => {
  const url = manifestUrl(link);
  const response = await axios.get(url, { timeout: 20000, responseType: 'json' });
  const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
  const configs: any[] = Array.isArray(data) ? data : [data];
  if (!configs.length || !configs.every(isValidConfig))
    throw new Error("That link isn't a Hayase-style extension manifest.");
  const torrentConfigs = configs.filter((c) => c.type === 'torrent');
  if (!torrentConfigs.length)
    throw new Error('This repo has no torrent extensions (Hoshi only supports type "torrent").');

  const list = getExtensions();
  const added: string[] = [];
  for (const config of torrentConfigs) {
    const code = String(
      (await axios.get(codeUrl(config.code), { timeout: 20000, responseType: 'text' })).data ?? '',
    );
    if (!code.trim()) throw new Error(`Could not download ${config.name}`);
    const previous = list.findIndex((e) => e.config.id === config.id);
    const entry: SavedExtension = { config, source: link.trim(), code, enabled: true };
    if (previous >= 0) list[previous] = { ...entry, enabled: list[previous].enabled };
    else list.push(entry);
    added.push(config.name);
  }
  saveExtensions(list);
  return added;
};

export const setExtensionEnabled = (id: string, enabled: boolean) =>
  saveExtensions(getExtensions().map((e) => (e.config.id === id ? { ...e, enabled } : e)));

export const removeExtension = (id: string) =>
  saveExtensions(getExtensions().filter((e) => e.config.id !== id));

/** re-downloads every repo (new versions of the extensions in it) */
export const updateExtensions = async () => {
  const sources = [...new Set(getExtensions().map((e) => e.source))];
  const failed: string[] = [];
  for (const source of sources) {
    try {
      await addExtensionRepo(source);
    } catch {
      failed.push(source);
    }
  }
  return failed;
};

/* ---------------- extension sandbox ---------------- */

/**
 * Runs inside the worker. The extension module is imported from a blob;
 * it gets the query plus fetch, like in Hayase.
 */
const LOADER = `
let mod = null;
// Android: outside requests go through the app's proxy (CORS, headers)
let proxy = '';
const viaProxy = (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const m = proxy && /^(https?):[/][/](.*)$/i.exec(url);
  if (!m) return input;
  const target = proxy + m[1].toLowerCase() + '/' + m[2];
  return typeof input === 'string' || input instanceof URL ? target : new Request(target, input);
};
self.onmessage = async (event) => {
  const { id, method, code, query } = event.data;
  if (event.data.proxy !== undefined) proxy = event.data.proxy;
  try {
    if (method === 'load') {
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      try { mod = (await import(url)).default; } finally { URL.revokeObjectURL(url); }
      if (!mod) throw new Error('The extension has no default export');
      self.postMessage({ id, ok: true });
      return;
    }
    if (!mod || typeof mod[method] !== 'function') throw new Error('Not supported: ' + method);
    const result = await mod[method]({ ...(query || {}), fetch: (input, init) => fetch(viaProxy(input), init) });
    self.postMessage({ id, ok: true, result: JSON.parse(JSON.stringify(result ?? null)) });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error && error.message || error) });
  }
};`;

interface Sandbox {
  worker: Worker;
  ready: Promise<void>;
  call: (method: string, query?: any, timeout?: number) => Promise<any>;
}

const workers = new Map<string, Sandbox>();

const sandboxFor = (extension: SavedExtension): Sandbox => {
  const existing = workers.get(extension.config.id);
  if (existing) return existing;
  const loaderUrl = URL.createObjectURL(new Blob([LOADER], { type: 'text/javascript' }));
  const worker = new Worker(loaderUrl, { type: 'module', name: extension.config.id });
  let next = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  worker.onmessage = (event) => {
    const { id, ok, result, error } = event.data ?? {};
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (ok) entry.resolve(result);
    else entry.reject(new Error(error));
  };
  worker.onerror = (event) => {
    pending.forEach((p) => p.reject(new Error(event.message || 'Extension crashed')));
    pending.clear();
  };
  const call = (method: string, query?: any, timeout = 20000) =>
    new Promise<any>((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      worker.postMessage({
        id,
        method,
        query,
        code: method === 'load' ? extension.code : undefined,
        // set by the Android app (android/net.ts); empty on the PC
        proxy: (window as any).__hoshiProxyBase ?? '',
      });
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`${extension.config.name}: timed out`));
      }, timeout);
    });
  const ready = call('load').then(() => undefined);
  const sandbox = { worker, ready, call };
  workers.set(extension.config.id, sandbox);
  ready.catch(() => {
    worker.terminate();
    workers.delete(extension.config.id);
  });
  return sandbox;
};

/** asks the extension's own test(); true when it says it works */
export const testExtension = async (id: string) => {
  const extension = getExtensions().find((e) => e.config.id === id);
  if (!extension) return false;
  const sandbox = sandboxFor(extension);
  await sandbox.ready;
  return (await sandbox.call('test', undefined, 15000)) === true;
};

/* ---------------- searching ---------------- */

const RANK: Record<Accuracy, number> = { high: 0, medium: 1, low: 2 };

const sanitize = (raw: any, extension: SavedExtension): TorrentResult[] => {
  if (!Array.isArray(raw)) return [];
  const results: TorrentResult[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.hash !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(item.hash)) continue;
    if (typeof item.link !== 'string' || !item.link) continue;
    const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
    // an extension can't claim better accuracy than its manifest says
    const declared = RANK[extension.config.accuracy] ?? 2;
    const claimed = RANK[item.accuracy as Accuracy];
    const accuracy = (claimed !== undefined && claimed >= declared ? item.accuracy : extension.config.accuracy) as Accuracy;
    results.push({
      title: typeof item.title === 'string' ? item.title : '',
      link: item.link,
      hash: item.hash.toLowerCase(),
      seeders: num(item.seeders),
      leechers: num(item.leechers),
      downloads: num(item.downloads),
      accuracy: RANK[accuracy] !== undefined ? accuracy : 'low',
      size: num(item.size),
      date: item.date ? new Date(item.date).getTime() || 0 : 0,
      type: ['batch', 'best', 'alt'].includes(item.type) ? item.type : undefined,
      extension: extension.config.name,
    });
  }
  return results;
};

const mediaCache = new Map<string, any>();

/** what an extension needs to know about the show (AniList + AniDB ids from ani.zip) */
const queryFor = async (anilistId: string, episode: number, dubbed: boolean) => {
  let media = mediaCache.get(anilistId);
  if (!media) {
    // both at once: AniList for titles, ani.zip for AniDB ids
    const [response, mappings] = await Promise.all([
      axios.post(
        'https://graphql.anilist.co',
        {
          query: `query ($id: Int) { Media(id: $id, type: ANIME) {
            id idMal format episodes synonyms title { romaji english native } } }`,
          variables: { id: Number(anilistId) },
        },
        { timeout: 15000, headers: { 'Content-Type': 'application/json', Accept: 'application/json' } },
      ),
      axios
        .get(`https://api.ani.zip/mappings?anilist_id=${anilistId}`, { timeout: 6000 })
        .then((r) => r.data)
        .catch(() => null),
    ]);
    media = response.data?.data?.Media;
    if (!media) throw new Error('Show not found on AniList');
    media.anidbAid = mappings?.mappings?.anidb_id;
    media.aniEpisodes = mappings?.episodes ?? {};
    mediaCache.set(anilistId, media);
  }
  const titles = [
    media.title?.romaji,
    media.title?.english,
    media.title?.native,
    ...(media.synonyms ?? []),
  ].filter((t: any, i: number, all: any[]) => typeof t === 'string' && t && all.indexOf(t) === i);
  return {
    media,
    query: {
      anilistId: Number(anilistId),
      anidbAid: media.anidbAid || undefined,
      anidbEid: media.aniEpisodes?.[episode]?.anidbEid || undefined,
      titles,
      episode,
      episodeCount: media.episodes ?? undefined,
      resolution: String(STORE.get(TORRENT_RESOLUTION_KEY, '1080')),
      // audio neither Chromium nor Hoshi's own decoders play (DDP/AC3/DTS are decoded, see extraAudio.ts)
      exclusions: ['TrueHD'],
      type: dubbed ? 'dub' : 'sub',
      media: { id: media.id, idMal: media.idMal, format: media.format, episodes: media.episodes, title: media.title },
    },
  };
};

/** season number a title names ("S2", "2nd Season", "Season 2"), or null */
const seasonIn = (title: string): number | null => {
  const m =
    /\bS(\d{1,2})(?:E\d+|\b)/i.exec(title) ??
    /\b(\d{1,2})(?:st|nd|rd|th)\s+Season\b/i.exec(title) ??
    /\bSeason\s+(\d{1,2})\b/i.exec(title);
  return m ? Number(m[1]) : null;
};

/** episode number a release title names (" - 05", "E05", "EP05"), or null */
const episodeIn = (title: string): number | null => {
  const m =
    /\bS\d{1,2}E(\d{1,4})\b/i.exec(title) ??
    /\s-\s(\d{1,4})(?:v\d)?(?=\s|\[|\(|\.|$)/.exec(title) ??
    /\b(?:EP?|Episode)\s?(\d{1,4})\b/i.exec(title);
  return m ? Number(m[1]) : null;
};

interface ScoreContext {
  resolution: string;
  episode: number;
  /** the season the show's own titles name (1 when they name none) */
  season: number;
}

const contextFor = (query: any): ScoreContext => ({
  resolution: query.resolution,
  episode: query.episode,
  season: (query.titles as string[]).map(seasonIn).find((n) => n !== null) ?? 1,
});

/** title-matching sites also return other seasons and episodes */
const isWrong = (r: TorrentResult, ctx: ScoreContext) => {
  const season = seasonIn(r.title);
  if (season !== null && season !== ctx.season) return true;
  const episode = r.type === 'batch' ? null : episodeIn(r.title);
  return episode !== null && !!ctx.episode && episode !== ctx.episode;
};

const score = (r: TorrentResult, ctx: ScoreContext) => {
  let s = 0;
  if (r.type === 'best') s += 1000;
  s += (2 - RANK[r.accuracy]) * 300;
  s += Math.min(400, Math.log2(r.seeders + 1) * 60);
  if (ctx.resolution && new RegExp(`\\b${ctx.resolution}p?\\b`, 'i').test(r.title)) s += 120;
  if (r.seeders === 0) s -= 2000;
  // TrueHD can't be decoded (the video would play silent)
  if (/\bTrueHD\b/i.test(r.title)) s -= 1500;
  if (isWrong(r, ctx)) s -= 3000;
  return s;
};

const episodeKey = (anilistId: string, episode: number, dubbed: boolean) => `${anilistId}:${episode}:${dubbed}`;

/** everything found so far, also from sites that answered after one was picked */
const latest = new Map<string, TorrentResult[]>();

const searchCache = new Map<string, { at: number; results: TorrentResult[] }>();

/** results so far and how many extension calls are still running */
export type SearchProgress = (results: TorrentResult[], pending: number) => void;

/**
 * Every enabled extension's results for this episode, best first.
 * onProgress gets the list each time another extension answers, so the
 * popup can show results without waiting for the slowest site.
 */
export const searchTorrents = async (
  anilistId: string,
  episode: number,
  dubbed: boolean,
  fresh = false,
  onProgress?: SearchProgress,
): Promise<TorrentResult[]> => {
  const key = episodeKey(anilistId, episode, dubbed);
  const cached = searchCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < 10 * 60 * 1000) {
    onProgress?.(cached.results, 0);
    return cached.results;
  }
  warmEngine();
  const results = await runSearch(anilistId, episode, dubbed, onProgress);
  if (results.length) searchCache.set(key, { at: Date.now(), results });
  return results;
};

const runSearch = async (
  anilistId: string,
  episode: number,
  dubbed: boolean,
  onProgress?: SearchProgress,
) => {
  const enabled = getExtensions().filter((e) => e.enabled && e.config.type === 'torrent');
  if (!enabled.length) return [];
  // load every extension while AniList answers
  enabled.forEach((extension) => sandboxFor(extension));
  const { media, query } = await queryFor(anilistId, episode, dubbed);
  const methods = media.format === 'MOVIE' ? ['movie'] : ['single', 'batch'];
  const found = new Map<string, TorrentResult>();
  const ctx = contextFor(query);
  const sorted = () =>
    [...found.values()].sort((a, b) => score(b, ctx) - score(a, ctx));
  const calls = enabled.flatMap((extension) => methods.map((method) => ({ extension, method })));
  let pending = calls.length;
  onProgress?.([], pending);
  await Promise.all(
    calls.map(async ({ extension, method }) => {
      try {
        const sandbox = sandboxFor(extension);
        await sandbox.ready;
        for (const r of sanitize(await sandbox.call(method, query, 15000), extension)) {
          r.wrong = isWrong(r, ctx);
          const existing = found.get(r.hash);
          // the same torrent from two sites: keep the more trusted entry
          if (!existing || score(r, ctx) > score(existing, ctx)) found.set(r.hash, r);
        }
      } catch (error) {
        console.log(`Torrent: ${extension.config.name} ${method} failed`, error);
      }
      pending -= 1;
      latest.set(episodeKey(anilistId, episode, dubbed), sorted());
      onProgress?.(sorted(), pending);
    }),
  );
  return sorted();
};

/**
 * For "pick automatically": doesn't wait for slow sites once good results
 * are in (a few seconds after the first ones, or right away for a SeaDex best).
 */
const searchForAutoPick = (anilistId: string, episode: number, dubbed: boolean) =>
  new Promise<TorrentResult[]>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let latest: TorrentResult[] = [];
    let settled = false;
    const done = (list: TorrentResult[]) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(list);
    };
    searchTorrents(anilistId, episode, dubbed, false, (results, pending) => {
      latest = results;
      if (!results.length || pending === 0) return;
      if (results[0].type === 'best' && results[0].seeders > 0) timer ??= setTimeout(() => done(latest), 1500);
      timer ??= setTimeout(() => done(latest), 5000);
    })
      .then(done)
      .catch((error) => (settled ? null : reject(error)));
  });

/* ---------------- playing ---------------- */

const engine = (cmd: string, args?: any): Promise<any> => {
  // eslint-disable-next-line global-require
  const { ipcRenderer } = require('electron');
  return ipcRenderer.invoke('torrent', cmd, args);
};

export const torrentStats = () => engine('stats').catch(() => null);
/** abandon: it never got to play, so it isn't kept either */
export const stopTorrent = (abandon = false) => {
  search += 1; // and don't start the next one either
  finding = 0;
  return engine('stop', { abandon }).catch(() => null);
};
/** what is downloaded of the file that's on: [from, to] parts, 0 to 1 */
export const torrentRanges = (): Promise<[number, number][]> =>
  engine('ranges')
    .then((ranges) => ranges ?? [])
    .catch(() => []);
export const torrentBackground = () => engine('background').catch(() => null);
/** tracks the MKV header revealed after the stream started */
export const torrentSubtitles = () => engine('subtitles').catch(() => []);
/** starts the engine (DHT, trackers) ahead of the first torrent */
export const warmEngine = () => {
  engine('warm').catch(() => null);
};

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const base32ToHex = (text: string) => {
  let bits = '';
  for (const c of text.toUpperCase()) {
    const v = BASE32.indexOf(c);
    if (v < 0) return '';
    bits += v.toString(2).padStart(5, '0');
  }
  let hex = '';
  for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex.slice(0, 40);
};

/**
 * What the user pasted: a magnet link, a bare info hash or a link to a
 * .torrent file. Returns null if it's none of those.
 */
export const parseTorrentLink = (text: string): { link: string; hash: string } | null => {
  const value = text.trim();
  if (/^[0-9a-f]{40}$/i.test(value)) return { link: value.toLowerCase(), hash: value.toLowerCase() };
  if (/^magnet:\?/i.test(value)) {
    const xt = /xt=urn:btih:([0-9a-z]+)/i.exec(value)?.[1] ?? '';
    const hash = xt.length === 40 ? xt.toLowerCase() : xt.length === 32 ? base32ToHex(xt) : '';
    return hash ? { link: value, hash } : null;
  }
  if (/^https?:\/\/\S+$/i.test(value)) return { link: value, hash: '' };
  return null;
};

/** the title of a choice made from a pasted link */
export const PASTED_TITLE = 'Pasted link';

export interface TorrentChoice {
  link: string;
  hash: string;
  title?: string;
  /** overrides the "keep" setting for this one (folder storage only) */
  keep?: boolean;
}

/** plays a chosen torrent with the storage settings */
export const playTorrent = (choice: TorrentChoice, episode: number, readyTimeout = 45000) =>
  engine('play', {
    readyTimeout,
    link: choice.link,
    hash: choice.hash,
    episode,
    storage: getTorrentStorage(),
    folder: getTorrentFolder(),
    ramMB: getTorrentRamMB(),
    keep: choice.keep ?? getTorrentKeep(),
  });

/* ---------------- when one doesn't start: the next one ---------------- */

/** goes up when the player closes or wants something else; an older search then stops */
let search = 0;
/** the search that's still looking (0: none) */
let finding = 0;
let foundAt = 0;

/** a torrent is still being looked for, or only just started: not stuck yet */
export const isTorrentStarting = () => finding !== 0 || Date.now() - foundAt < 45000;

const FAILED_TTL = 10 * 60 * 1000;
const failedTorrents = new Map<string, number>();
const failedKey = (key: string, hash: string) => `${key}:${hash}`;

/** didn't start for this episode a moment ago */
export const isTorrentFailed = (anilistId: string, episode: number, dubbed: boolean, hash: string) =>
  hasFailed(episodeKey(anilistId, episode, dubbed), hash);
const hasFailed = (key: string, hash: string) =>
  Date.now() - (failedTorrents.get(failedKey(key, hash)) ?? 0) < FAILED_TTL;

/** what's left to try, best first */
const torrentsLeft = (key: string) => {
  const list = (latest.get(key) ?? []).filter((r) => !r.wrong && !hasFailed(key, r.hash));
  const seeded = list.filter((r) => r.seeders > 0);
  // sites can be behind on their counts: without any seeds listed, one try
  return seeded.length ? seeded : list.slice(0, latest.get(key)?.some((r) => r.seeders > 0) ? 0 : 1);
};

/** how many of this episode's torrents didn't start */
const failedCount = (key: string) => (latest.get(key) ?? []).filter((r) => hasFailed(key, r.hash)).length;

export interface PlayingTorrent {
  title: string;
  hash: string;
  /** the video file inside it */
  file: string;
}

let playingTorrent: { key: string; hash: string; choice: TorrentChoice; name: string; file: string } | null = null;
/** the one that's on, to start the same one next time */
export const getPlayingTorrent = (): TorrentChoice | null => playingTorrent?.choice ?? null;
/** what to call the one that's on: a pasted link goes by the torrent's own name */
export const describePlayingTorrent = (): PlayingTorrent | null =>
  playingTorrent && { title: playingTorrent.name, hash: playingTorrent.hash, file: playingTorrent.file };
/** the next lookup of this episode goes on down the list without asking */
let goOn = '';

/**
 * The player couldn't play the torrent that's on. True when there's another
 * one: looking up the episode again then starts it.
 */
export const skipPlayingTorrent = (): boolean => {
  if (!playingTorrent) return false;
  const { key, hash } = playingTorrent;
  if (!(latest.get(key) ?? []).some((r) => r.hash === hash)) return false; // a pasted link
  failedTorrents.set(failedKey(key, hash), Date.now());
  playingTorrent = null;
  if (!torrentsLeft(key).length) return false;
  goOn = key;
  return true;
};

const FIRST_DATA_MS = 20000;
const FIRST_DATA_MAX_MS = 90000;

/**
 * Peers can hand out the file list and then never send the video. Waits for
 * the start of the file; a slow torrent gets longer as long as data comes in.
 */
const waitForVideo = async (url: string) => {
  const abort = new AbortController();
  const started = Date.now();
  let lastData = started;
  let bytes = 0;
  const timer = setInterval(async () => {
    const stats = await torrentStats();
    if (stats?.downloaded > bytes) lastData = Date.now();
    bytes = Math.max(bytes, stats?.downloaded ?? 0);
    const now = Date.now();
    if (now - lastData > FIRST_DATA_MS || now - started > FIRST_DATA_MAX_MS) abort.abort();
  }, 1000);
  try {
    const response = await fetch(url, { headers: { Range: 'bytes=0-65535' }, signal: abort.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    reader.cancel().catch(() => {});
    if (!value?.length) throw new Error('empty');
  } catch {
    throw new Error('no peers sent the video');
  } finally {
    clearInterval(timer);
  }
};

/* ---------------- the choose-torrent popup (TorrentPicker.tsx) ---------------- */

export const TORRENT_PICK_EVENT = 'hoshi-torrent-pick';
/** the user closed the popup: the player closes too (AnimeModal) */
export const TORRENT_CANCEL_EVENT = 'hoshi-torrent-cancel';

export interface TorrentPickRequest {
  anilistId: string;
  episode: number;
  dubbed: boolean;
  /** why the popup is back (the last pick failed) */
  error?: string;
  /** the one that's on now, marked in the list */
  playing?: PlayingTorrent | null;
  /** adds an "Other sources" button (opened from the player) */
  onOtherSources?: () => void;
  resolve: (choice: TorrentChoice | null) => void;
}

/** picked while something is playing: the next episode lookup plays it without asking */
let nextTorrent: TorrentChoice | null = null;
export const setNextTorrent = (choice: TorrentChoice | null) => {
  nextTorrent = choice;
};

export const askForTorrent = (request: Omit<TorrentPickRequest, 'resolve'>) =>
  new Promise<TorrentChoice | null>((resolve) =>
    window.dispatchEvent(new CustomEvent(TORRENT_PICK_EVENT, { detail: { ...request, resolve } })),
  );

const withTimeout = <T,>(promise: Promise<T>, ms: number, what: string) =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms)),
  ]);

export default class TorrentAPI {
  matchByAniList = (media: any) =>
    media?.id
      ? ({
          id: String(media.id),
          title: media.title?.english ?? media.title?.romaji ?? String(media.id),
          image: media.coverImage?.large ?? media.coverImage?.medium,
        } as any)
      : null;

  searchInProvider = async (query: string) => searchAniList(query);

  searchMatchInProvider = async () => null;

  private toSources = (played: any, title: string) =>
    ({
      sources: [{ url: played.url, isM3U8: false, quality: 'default' }],
      subtitles: played.subtitles ?? [],
      headers: {},
      torrent: { title, file: played.name, savePath: played.savePath },
    }) as any;

  /** starts one; throws unless its video is really coming in */
  private start = async (choice: TorrentChoice, key: string, episode: number, readyTimeout: number, mine: number) => {
    const played = await withTimeout(playTorrent(choice, episode, readyTimeout), readyTimeout + 30000, 'Starting the torrent');
    if (mine !== search) throw new Error('stopped');
    await waitForVideo(played.url);
    if (mine !== search) throw new Error('stopped');
    const listed = choice.title && choice.title !== PASTED_TITLE ? choice.title : '';
    playingTorrent = {
      key,
      hash: choice.hash,
      choice,
      name: listed || played.torrentName || played.name || choice.title || choice.hash,
      file: played.name ?? '',
    };
    failedTorrents.delete(failedKey(key, choice.hash));
    return this.toSources(played, choice.title ?? played.torrentName);
  };

  getEpisodeSource = async (anilistId: string, episode: number, dubbed: boolean) => {
    search += 1;
    const mine = search;
    finding = mine;
    try {
      return await this.find(anilistId, episode, dubbed, mine);
    } finally {
      if (finding === mine) {
        finding = 0;
        foundAt = Date.now();
      }
    }
  };

  private find = async (anilistId: string, episode: number, dubbed: boolean, mine: number) => {
    const key = episodeKey(anilistId, episode, dubbed);
    const auto = isTorrentAutoPick();
    let picked = nextTorrent;
    nextTorrent = null;
    let next = !picked && goOn === key; // the player gave up on the last one
    goOn = '';
    playingTorrent = null;
    let error: string | undefined;
    let tried = next ? 1 : 0;

    if (auto && !picked && !next) {
      const results = await searchForAutoPick(anilistId, episode, dubbed);
      if (!latest.has(key)) latest.set(key, results);
      // every one failed a moment ago and it's being tried again: start over
      if (!torrentsLeft(key).length) results.forEach((r) => failedTorrents.delete(failedKey(key, r.hash)));
      next = true;
    }

    // best first, down the list until one plays; the popup only (re)opens
    // for the first pick and when nothing is left
    for (;;) {
      if (mine !== search) return null;
      let choice: TorrentChoice | null = picked;
      picked = null;
      const chosen = !!choice || !next;
      if (!choice && next) {
        // last time's torrent didn't start and nothing was searched yet
        if (auto && !latest.has(key)) {
          const results = await searchForAutoPick(anilistId, episode, dubbed);
          if (mine !== search) return null;
          if (!latest.has(key)) latest.set(key, results);
        }
        choice = torrentsLeft(key)[0] ?? null;
        if (choice && tried) {
          window.dispatchEvent(
            new CustomEvent('stream-status', {
              detail: `That torrent didn't start. Trying the next one (${failedCount(key) + 1})...`,
            }),
          );
        }
        if (!choice && auto) {
          stopTorrent();
          return null;
        }
        if (!choice && failedCount(key) > 1) error = `None of the ${failedCount(key)} torrents tried would play`;
      }
      if (!choice) {
        choice = await askForTorrent({ anilistId, episode, dubbed, error });
        if (mine !== search) return null;
        if (!choice) {
          window.dispatchEvent(new CustomEvent(TORRENT_CANCEL_EVENT));
          return null;
        }
        tried = 0;
      }
      // the engine needs longest for its first one, while it's still finding its way
      const readyTimeout = chosen ? 45000 : tried ? 20000 : 30000;
      try {
        return await this.start(choice, key, episode, readyTimeout, mine);
      } catch (e: any) {
        if (mine !== search) return null;
        const reason = String(e?.message ?? e).replace(/^Error invoking remote method 'torrent': (Error: )?/, '');
        console.log(`Torrent: ${choice.title} failed`, reason);
        error = `${choice.title ?? 'That torrent'}: ${reason}`;
        tried += 1;
        // the next one would run into this too
        const general = /download folder doesn't exist/i.test(reason);
        const listed = (latest.get(key) ?? []).some((r) => r.hash === choice!.hash);
        if ((listed || auto) && !general) failedTorrents.set(failedKey(key, choice.hash), Date.now());
        if (general && auto) throw new Error(reason);
        next = !general && (listed || auto); // a pasted link that fails: ask again
      }
    }
  };
}
