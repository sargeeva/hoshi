import axios from 'axios';
import Store from 'electron-store';

import { isLocalOn, LOCAL_FLAG } from '../downloadSettings';
import {
  UnifiedMediaResult,
  UnifiedSources,
} from '../../types/streamTypes';

import { CustomSource, getListedSources, getSourceLists, isEmbedKind } from './sourceLists';
import { nameSubtitles } from './subtitleNames';

export type { CustomSource } from './sourceLists';

/**
 * User-defined sources.
 *
 * A custom source is any HTTP JSON API (e.g. a self-hosted Consumet instance)
 * described by three URL templates. Placeholders available in every template:
 *
 *   {query}     search text, spaces as %20 (one%20piece) - search URL
 *   {query+}    search text, spaces as +   (one+piece)   - search URL
 *   {query-}    search text as a slug      (one-piece)   - search URL
 *   {id}        anime id returned by the search      - info + watch URLs
 *   {episodeId} episode id returned by the info call - watch URL
 *   {episode}   episode number                       - info + watch URLs
 *   {dub}       "dub" or "sub"                       - every URL
 *   {dub01}     "1" for dub, "0" for sub             - every URL
 *   {anilistId} AniList id of the anime              - info + watch URLs
 *
 * AniList mode: leave the search URL empty and use {anilistId} in the
 * watch (or info) URL. The app then matches anime by AniList id, and
 * manual search uses AniList itself, for sites whose API is keyed by
 * AniList id (e.g. .../api/stream?ani={anilistId}&ep={episode}).
 *
 * Expected responses (Consumet-style, but lenient):
 *   search -> [{ id, title, image? }]          or { results: [...] }
 *   info   -> { episodes: [{ id, number }] }   or [{ id, number }]
 *   watch  -> { sources: [{ url, quality?, isM3U8? }], headers?, subtitles? }
 *             or { url } / a plain URL string
 *
 * If the info URL is left empty, the watch URL is called directly with
 * {id} and {episode} (useful for APIs that don't need an episode lookup).
 */

export const CUSTOM_PREFIX = 'CUSTOM:';
const STORE_KEY = 'custom_sources';

const STORE = new Store();

export const isCustomProvider = (value: string | null | undefined) =>
  !!value && value.startsWith(CUSTOM_PREFIX);

export const getCustomSources = (): CustomSource[] =>
  (STORE.get(STORE_KEY, []) as CustomSource[]) ?? [];

/**
 * Torrent (Settings > Torrent, off by default): not in a source list, so
 * it never shows up as a normal source or a fallback. See ./torrent.ts.
 */
export const TORRENT_SOURCE_FLAG = 'TORRENT';
export const TORRENT_SOURCE: CustomSource = {
  id: 'torrent',
  name: 'Torrent',
  searchUrl: '',
  infoUrl: '',
  watchUrl: '',
  headers: '',
  kind: 'torrent',
};
const isTorrentOn = () => STORE.get('torrent_enabled', false) === true;

/** downloaded episodes (Settings > Experiments), once there are any. See ./local.ts */
const LOCAL_SOURCE: CustomSource = { ...TORRENT_SOURCE, id: 'local', name: 'Local', kind: 'local' };

/** the source config for a source_flag value (from a source list, or user-added) */
export const resolveSource = (value: string | null | undefined): CustomSource | null => {
  if (!value) return null;
  if (value === TORRENT_SOURCE_FLAG) return isTorrentOn() ? TORRENT_SOURCE : null;
  if (value === LOCAL_FLAG) return isLocalOn() ? LOCAL_SOURCE : null;
  if (isCustomProvider(value)) return getCustomSource(value);
  return getListedSources()[value] ?? null;
};

export const getCustomSource = (providerValue: string) =>
  getCustomSources().find(
    (s) => CUSTOM_PREFIX + s.id === providerValue,
  ) ?? null;

export const saveCustomSource = (source: CustomSource) => {
  const sources = getCustomSources();
  const index = sources.findIndex((s) => s.id === source.id);
  if (index === -1) sources.push(source);
  else sources[index] = source;
  STORE.set(STORE_KEY, sources);
};

export const deleteCustomSource = (id: string) => {
  STORE.set(
    STORE_KEY,
    getCustomSources().filter((s) => s.id !== id),
  );
  ensureChosenSource();
};

export const newCustomSourceId = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** no search URL: anime are identified by their AniList id */
export const isAniListMode = (source: CustomSource) => !source.searchUrl.trim();

/** search AniList itself (used by AniList-mode sources) */
export const searchAniList = async (
  query: string,
): Promise<UnifiedMediaResult[]> => {
  const response = await axios.post(
    'https://graphql.anilist.co',
    {
      query: `query ($search: String) {
        Page(perPage: 10) {
          media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
            id
            title { romaji english }
            coverImage { large }
            startDate { year }
          }
        }
      }`,
      variables: { search: query },
    },
    {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      timeout: 15000,
    },
  );
  const media: any[] = response.data?.data?.Page?.media ?? [];
  return media.map((m) => ({
    id: String(m.id),
    title: m.title?.english ?? m.title?.romaji ?? String(m.id),
    image: m.coverImage?.large,
    releaseDate: m.startDate?.year ? String(m.startDate.year) : undefined,
  })) as any;
};

/**
 * Tell the main process to add these headers to every request to the
 * URL's host. Needed because Chromium silently drops Referer, Origin and
 * User-Agent when page code sets them, and because the video player
 * (hls.js) can't send custom headers at all.
 */
/** like registerHostHeaders, for a whole domain (".example.org"): every
 *  subdomain on any port, for video hosts that redirect between servers */
export const registerDomainHeaders = async (
  domain: string,
  headers: Record<string, string>,
) => {
  try {
    // eslint-disable-next-line global-require
    const { ipcRenderer } = require('electron');
    if (ipcRenderer) await ipcRenderer.invoke('set-host-headers', `.${domain.replace(/^\./, '')}`, headers);
  } catch {
    // not running inside Electron (tests) - ignore
  }
};

export const registerHostHeaders = async (
  url: string,
  headers: Record<string, string>,
) => {
  if (!headers || !Object.keys(headers).length) return;
  try {
    const host = new URL(url).host;
    // eslint-disable-next-line global-require
    const { ipcRenderer } = require('electron');
    if (ipcRenderer) await ipcRenderer.invoke('set-host-headers', host, headers);
  } catch {
    // not running inside Electron (tests) - ignore
  }
};

/** returns an error message, or null if the source is valid */
export const validateCustomSource = (source: CustomSource): string | null => {
  if (!source.name.trim()) return 'Name is required.';
  if (isAniListMode(source)) {
    if (!/\{anilistId\}/.test(source.watchUrl + source.infoUrl))
      return 'Without a Search URL, the Watch URL (or Info URL) must contain {anilistId}.';
  } else {
    if (!/^https?:\/\//.test(source.searchUrl.trim()))
      return 'Search URL must start with http:// or https://';
    if (!/\{query[+-]?\}/.test(source.searchUrl))
      return 'Search URL must contain {query}, {query+} or {query-}.';
  }
  if (!/^https?:\/\//.test(source.watchUrl.trim()))
    return 'Watch URL must start with http:// or https://';
  if (source.infoUrl.trim() && !/^https?:\/\//.test(source.infoUrl.trim()))
    return 'Info URL must start with http:// or https://';
  if (source.headers.trim()) {
    try {
      const parsed = JSON.parse(source.headers);
      if (typeof parsed !== 'object' || Array.isArray(parsed) || !parsed)
        return 'Headers must be a JSON object.';
    } catch {
      return 'Headers must be valid JSON.';
    }
  }
  return null;
};

const toSlug = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const fillTemplate = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)([+-]?)\}/g, (match, key, style) => {
    if (!(key in values)) return match;
    const value = values[key];
    if (style === '-') return toSlug(value);
    const encoded = encodeURIComponent(value);
    return style === '+' ? encoded.replace(/%20/g, '+') : encoded;
  });

const parseHeaders = (source: CustomSource): Record<string, string> => {
  try {
    return source.headers.trim() ? JSON.parse(source.headers) : {};
  } catch {
    return {};
  }
};

const normalizeResults = (data: any): UnifiedMediaResult[] => {
  const list = Array.isArray(data)
    ? data
    : data?.results ?? data?.data?.animes ?? data?.data ?? data?.animes ?? [];
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => r && r.id !== undefined && r.id !== null)
    .map((r) => ({
      ...r,
      id: String(r.id),
      title:
        typeof r.title === 'string'
          ? r.title
          : r.title?.english ?? r.title?.romaji ?? r.name ?? String(r.id),
      image: r.image ?? r.poster ?? r.coverImage?.large,
    }));
};

const normalizeEpisodes = (data: any): any[] => {
  const list = Array.isArray(data)
    ? data
    : data?.episodes ?? data?.data?.episodes ?? [];
  return Array.isArray(list)
    ? list.map((e) => ({
        ...e,
        id: e.id ?? e.episodeId,
        number: e.number ?? e.episode ?? e.num,
      }))
    : [];
};

const looksLikeUrl = (value: string) => /^https?:\/\/\S+$/.test(value.trim());

const resolveUrl = (value: string, base: string) => {
  try {
    return new URL(value, base).href;
  } catch {
    return value;
  }
};

export interface NormalizedSources {
  sources: {
    url: string;
    isM3U8: boolean;
    quality?: string;
    server?: string;
    /** this stream's own subtitles, when the API gives them per stream */
    subtitles?: { url: string; lang: string }[];
    /** WebVTT with pictures for the seek bar */
    thumbnails?: string;
  }[];
  subtitles: { url: string; lang: string }[];
  headers?: Record<string, string>;
  intro?: any;
  outro?: any;
}

/**
 * Accepts the common shapes video APIs return:
 *   { sources: [{ url | file, quality?, isM3U8? | type: "hls" }] }
 *   { streams: [{ url, ... }] }          { data: { sources: [...] } }
 *   { source: "https://...m3u8" }        { url: "https://..." }
 *   "https://...m3u8"
 * Subtitles from subtitles / tracks / captions ({ url | file, lang | label }).
 * Relative links are resolved against the URL that returned them.
 */
const normalizeSources = (
  raw: any,
  baseUrl: string,
): NormalizedSources | null => {
  if (typeof raw === 'string') {
    const url = raw.trim();
    return looksLikeUrl(url)
      ? { sources: [{ url, isM3U8: url.includes('.m3u8') }], subtitles: [] }
      : null;
  }
  const data =
    raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
      ? { ...raw.data, ...raw }
      : raw;
  if (!data || typeof data !== 'object') return null;

  let list: any[] = [];
  if (Array.isArray(data.sources)) list = data.sources;
  else if (Array.isArray(data.data?.sources)) list = data.data.sources;
  else if (Array.isArray(data.streams)) list = data.streams;
  else if (typeof data.source === 'string') list = [{ url: data.source }];
  else if (typeof data.url === 'string') list = [{ url: data.url }];
  else if (typeof data.file === 'string') list = [{ url: data.file }];

  const sources = list
    .map((item) => {
      const value = typeof item === 'string' ? item : item?.url ?? item?.file ?? item?.src;
      if (typeof value !== 'string' || !value.trim()) return null;
      const url = resolveUrl(value.trim(), baseUrl);
      if (!looksLikeUrl(url)) return null;
      return {
        url,
        isM3U8:
          item?.isM3U8 ??
          (item?.type === 'hls' || /\.m3u8|playlist|\/hls\//i.test(url)),
        quality:
          item?.quality !== undefined ? String(item.quality) : item?.label,
        server: item?.serverName ?? item?.server ?? item?.name,
      };
    })
    .filter(Boolean) as NormalizedSources['sources'];
  if (sources.length === 0) return null;

  const findThumbnails = (trackList: any): string | undefined => {
    if (!Array.isArray(trackList)) return undefined;
    const track = trackList.find((t) => t && /thumbnail/i.test(`${t.kind ?? ''} ${t.lang ?? ''} ${t.label ?? ''}`));
    const url = resolveUrl(String(track?.url ?? track?.file ?? ''), baseUrl);
    return track && looksLikeUrl(url) ? url : undefined;
  };
  const toTracks = (trackList: any[]) =>
    trackList
      .filter(
        (t) =>
          t &&
          !/thumbnail/i.test(`${t.kind ?? ''} ${t.lang ?? ''} ${t.label ?? ''}`),
      )
      .map((t) => ({
        url: resolveUrl(String(t.url ?? t.file ?? ''), baseUrl),
        lang: String(t.lang ?? t.label ?? t.srclang ?? 'Unknown'),
      }))
      .filter((t) => looksLikeUrl(t.url));

  // per-stream subtitles differ by server and belong to that
  // server's video: kept with each stream (see pickPlayable), never mixed
  sources.forEach((source, i) => {
    const item = list.find((x) => x && (x.url ?? x.file ?? x.src) && resolveUrl(String(x.url ?? x.file ?? x.src).trim(), baseUrl) === source.url) ?? list[i];
    if (Array.isArray(item?.subtitles)) source.subtitles = toTracks(item.subtitles);
    source.thumbnails = findThumbnails(item?.subtitles) ?? findThumbnails(item?.tracks);
  });
  const shared: any[] =
    (Array.isArray(data.subtitles) && data.subtitles) ||
    (Array.isArray(data.tracks) && data.tracks) ||
    (Array.isArray(data.captions) && data.captions) ||
    [];
  [data.subtitles, data.tracks, data.captions].forEach((tracks) => {
    // (not when every stream could be another cut)
    if (sources.length === 1) sources[0].thumbnails ??= findThumbnails(tracks);
  });
  const subtitles = shared.length ? toTracks(shared) : sources[0].subtitles ?? [];

  return {
    sources,
    subtitles,
    headers:
      data.headers && typeof data.headers === 'object' ? data.headers : undefined,
    intro: data.intro,
    outro: data.outro,
  };
};

export interface StreamCheck {
  ok: boolean;
  reason: string;
  minutes?: number;
}

/**
 * Fetches an m3u8 the way the player will (with the source's headers) and
 * checks it is a real playlist. Also registers the headers for the hosts the
 * playlist points to, so variants and segments get them too.
 */
const checkStream = async (
  url: string,
  headers: Record<string, string>,
): Promise<StreamCheck> => {
  const fetchText = async (target: string) => {
    await registerHostHeaders(target, headers);
    const response = await axios.get(target, {
      headers,
      timeout: 8000,
      responseType: 'text',
      transformResponse: (x) => x,
      validateStatus: () => true,
    });
    return {
      status: response.status,
      body: typeof response.data === 'string' ? response.data : '',
    };
  };

  try {
    let { status, body } = await fetchText(url);
    if (status < 200 || status >= 300)
      return {
        ok: false,
        reason: `HTTP ${status}${status === 403 ? ' (probably needs a Referer header)' : ''}`,
      };
    if (!body.trimStart().startsWith('#EXTM3U'))
      return {
        ok: false,
        reason: `not a normal playlist (starts with "${body.trimStart().slice(0, 12)}"), likely scrambled for their own player`,
      };

    let playlistUrl = url;
    if (body.includes('#EXT-X-STREAM-INF')) {
      const variant = body.split('\n').find((l) => l.trim() && !l.startsWith('#'));
      if (!variant) return { ok: false, reason: 'master playlist has no variants' };
      playlistUrl = resolveUrl(variant.trim(), url);
      ({ status, body } = await fetchText(playlistUrl));
      if (status < 200 || status >= 300)
        return { ok: false, reason: `quality playlist returned HTTP ${status}` };
      if (!body.trimStart().startsWith('#EXTM3U'))
        return {
          ok: false,
          reason: `quality playlist is not a playlist (starts with "${body.trimStart().slice(0, 15)}")`,
        };
    }
    if (!/#EXTINF/.test(body))
      return { ok: false, reason: 'playlist has no video segments' };

    const segment = body.split('\n').find((l) => l.trim() && !l.startsWith('#'));
    if (segment) await registerHostHeaders(resolveUrl(segment.trim(), playlistUrl), headers);
    const keyUri = body.match(/#EXT-X-KEY:[^\n]*URI="([^"]+)"/);
    if (keyUri) await registerHostHeaders(resolveUrl(keyUri[1], playlistUrl), headers);

    const seconds = [...body.matchAll(/#EXTINF:([\d.]+)/g)].reduce(
      (sum, m) => sum + Number(m[1]),
      0,
    );
    const minutes = seconds / 60;
    if (seconds > 0 && seconds < 60)
      return {
        ok: false,
        minutes,
        reason: `only ${Math.round(seconds)} seconds long, likely a decoy/preview stream`,
      };
    return { ok: true, minutes, reason: 'playable' };
  } catch (error: any) {
    return { ok: false, reason: `request failed: ${error?.message ?? error}` };
  }
};

/** keeps only streams that really play, best (longest) first */
/** the API says it's still gathering streams (more will show up shortly) */
const stillPreparing = (data: any): boolean => {
  const d = data?.data && typeof data.data === 'object' ? { ...data.data, ...data } : data;
  if (!d || typeof d !== 'object') return false;
  return ['partial', 'mainPending', 'primaryPending', 'loadingMore', 'pending'].some(
    (key) => d[key] === true,
  );
};

const pickPlayable = async (
  found: NormalizedSources,
  headers: Record<string, string>,
  log?: (s: NormalizedSources['sources'][number], check: StreamCheck) => void,
): Promise<NormalizedSources | null> => {
  // check up to 6 streams at the same time (each check is time-limited)
  const candidates = found.sources.slice(0, 6);
  const checks = await Promise.all(
    candidates.map(async (source): Promise<StreamCheck> => {
      if (!source.isM3U8) {
        await registerHostHeaders(source.url, headers);
        return { ok: true, reason: 'direct video file (not checked)', minutes: 0 };
      }
      return checkStream(source.url, headers);
    }),
  );
  const playable: { source: NormalizedSources['sources'][number]; minutes: number }[] = [];
  candidates.forEach((source, i) => {
    log?.(source, checks[i]);
    if (checks[i].ok) playable.push({ source, minutes: checks[i].minutes ?? 0 });
  });
  if (playable.length === 0) return null;
  playable.sort((a, b) => b.minutes - a.minutes);
  const ordered = playable.map((p) => p.source);
  // per-stream subtitles: play a stream that has its own (often only some
  // servers do) and show that stream's subtitles, not another server's
  if (ordered.some((s) => s.subtitles !== undefined)) {
    const withSubs = ordered.filter((s) => s.subtitles?.length);
    const rest = ordered.filter((s) => !s.subtitles?.length);
    const sources = [...withSubs, ...rest];
    return { ...found, sources, subtitles: sources[0].subtitles ?? [] };
  }
  return { ...found, sources: ordered };
};

/**
 * Embed mode: when a source returns no direct video, look for a player page
 * meant to be embedded, e.g. { servers: [{ dataLink, dataType: "sub" }] },
 * { embed }, { iframe } or { link }. Prefers the server matching sub/dub.
 * The player shows it in a frame (no decryption: it's the site's own player).
 */
export const extractEmbed = (raw: any, baseUrl: string, dubbed: boolean): string | null => {
  const data = raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? { ...raw.data, ...raw } : raw;
  if (!data || typeof data !== 'object') return null;
  const want = dubbed ? 'dub' : 'sub';
  const candidates: { url: string; type?: string }[] = [];
  const push = (value: any, type?: any) => {
    if (typeof value !== 'string' || !value.trim()) return;
    const url = resolveUrl(value.trim(), baseUrl);
    if (looksLikeUrl(url) && !/\.(m3u8|mp4|webm)(\?|$)/i.test(url))
      candidates.push({ url, type: typeof type === 'string' ? type.toLowerCase() : undefined });
  };
  ['servers', 'embeds', 'players', 'links'].forEach((key) => {
    if (Array.isArray(data[key]))
      data[key].forEach((item: any) =>
        push(item?.dataLink ?? item?.embed ?? item?.iframe ?? item?.link ?? item?.url, item?.dataType ?? item?.type ?? item?.audio),
      );
  });
  push(data.embed);
  push(data.iframe);
  push(data.embedUrl);
  push(data.link);
  if (candidates.length === 0) return null;
  return (candidates.find((c) => c.type === want) ?? candidates[0]).url;
};

const toPlayerSources = (found: NormalizedSources): UnifiedSources =>
  ({
    sources: found.sources.map((s) => ({
      url: s.url,
      isM3U8: s.isM3U8,
      quality: s.quality,
      thumbnails: s.thumbnails,
    })),
    subtitles: found.subtitles,
    headers: found.headers,
    intro: found.intro,
    outro: found.outro,
  }) as any;

/** Settings > Sources: pull streams out of embedded players (default on) */
export const EMBED_NATIVE_KEY = 'embed_native_player';
export const isEmbedNativeEnabled = () => STORE.get(EMBED_NATIVE_KEY, true) !== false;

/**
 * Native   - plays in Hoshi's player
 * Hybrid   - an embed whose stream is pulled into Hoshi's player
 * Embedded - the site's own player in a frame
 */
export type SourceCategory = 'native' | 'hybrid' | 'embed' | 'torrent' | 'local';
export const getSourceCategory = (flag: string | null | undefined): SourceCategory | null => {
  const source = resolveSource(flag);
  if (!source) return null;
  if (source.kind === 'torrent') return 'torrent';
  if (source.kind === 'local') return 'local';
  const hybridOn = isEmbedNativeEnabled();
  if (isCustomProvider(flag)) {
    if (hybridOn && source.kind === 'embed') return 'hybrid';
    return isEmbedKind(source.kind) ? 'embed' : 'native';
  }
  // the [E] tag is what counts (an API's answer can be an embedded player
  // that the stream can't be pulled out of)
  if (hybridOn && isEmbedKind(source.kind)) return 'hybrid';
  if (isEmbedKind(source.kind) || /\[E\]\s*$/.test(source.name)) return 'embed';
  return 'native';
};

/** every source flag of a category, in the order of the lists */
export const getSourceFlags = (category: SourceCategory): string[] =>
  [
    ...Object.keys(getListedSources()),
    ...getCustomSources().map((s) => CUSTOM_PREFIX + s.id),
  ].filter((flag) => getSourceCategory(flag) === category);

/** the chosen source is gone (or none was chosen yet): choose the first one */
export const ensureChosenSource = () => {
  const chosen = STORE.get('source_flag') as string | undefined;
  if (resolveSource(chosen)) return;
  const first = [
    ...getSourceFlags('native'),
    ...getSourceFlags('hybrid'),
    ...getSourceFlags('embed'),
    // only torrents: those
    ...(isTorrentOn() ? [TORRENT_SOURCE_FLAG] : []),
    ...(isLocalOn() ? [LOCAL_FLAG] : []),
  ][0];
  // nothing to play from yet: the choice stays, for when its list is added
  const waiting = chosen && ![TORRENT_SOURCE_FLAG, LOCAL_FLAG].includes(chosen) && !isCustomProvider(chosen);
  if (waiting && !first && !getSourceLists().length) return;
  STORE.set('source_flag', first ?? '');
};

export const getSourceName = (flag: string) =>
  (resolveSource(flag)?.name ?? flag).replace(/\s*\[[NE]\]\s*$/, '');

/**
 * Embed -> native: the main process loads the embed hidden and catches the
 * stream it requests (main/sniffer.ts). Returns sources for Hoshi's own
 * player (with the embed kept as a fallback), or the plain embed if nothing
 * was caught.
 */
export const embedOrSniffed = async (
  sourceName: string,
  embed: string,
  embedNoSandbox: boolean,
  referer?: string,
): Promise<UnifiedSources> => {
  const plain = { sources: [], embed, embedNoSandbox } as any;
  if (!isEmbedNativeEnabled()) return plain;
  try {
    // eslint-disable-next-line global-require
    const { ipcRenderer } = require('electron');
    if (!ipcRenderer) return plain;
    try {
      window.dispatchEvent(
        new CustomEvent('stream-status', {
          detail: `Pulling the stream from ${sourceName.replace(/\s*\[.\]$/, '')}'s player...`,
        }),
      );
    } catch {
      /* not in a window */
    }
    const result = await ipcRenderer.invoke('sniff-embed', embed, referer);
    if (!result?.url) {
      console.log(`${sourceName}: no stream caught from the embed, showing its player`);
      return plain;
    }
    console.log(`${sourceName}: pulled ${result.isM3U8 ? 'HLS' : 'MP4'} stream from the embed`, result.url);
    return {
      sources: [{ url: result.url, isM3U8: result.isM3U8, quality: 'default' }],
      subtitles: await nameSubtitles(result.subtitles ?? []),
      headers: {},
      embedFallback: embed,
      embedNoSandbox,
    } as any;
  } catch (error) {
    console.log(`${sourceName}: pulling the stream failed`, error);
    return plain;
  }
};

/* ------------------------------------------------------------------ */
/* Human checks (Cloudflare "Just a moment..."): the user solves them  */
/* ------------------------------------------------------------------ */

export class HumanCheckError extends Error {
  constructor(readonly url: string) {
    super(`${new URL(url).host} needs a human check that wasn't completed.`);
  }
}

/** a response that is a "prove you're human" page instead of data */
export const isHumanCheck = (status: number, headers: any, data: any): boolean => {
  if (![403, 429, 503].includes(status)) return false;
  if (String(headers?.['cf-mitigated'] ?? '').includes('challenge')) return true;
  return (
    typeof data === 'string' &&
    /Just a moment|cf-chl|challenge-platform|cf_chl_opt|Attention Required|Checking your browser/i.test(
      data,
    )
  );
};

/**
 * Opens a small window with the site's check for the user to complete.
 * Resolves true once it's passed (the site then remembers this app).
 */
export const solveHumanCheck = async (url: string): Promise<boolean> => {
  try {
    // eslint-disable-next-line global-require
    const { ipcRenderer } = require('electron');
    return !!(await ipcRenderer.invoke('solve-human-check', url));
  } catch {
    return false;
  }
};

/** remember (for the warning label) that a custom source uses human checks */
const markNeedsHumanCheck = (source: CustomSource) => {
  if (source.needsHumanCheck) return;
  const saved = getCustomSources().find((s) => s.id === source.id);
  if (saved) saveCustomSource({ ...saved, needsHumanCheck: true });
  source.needsHumanCheck = true;
};

/**
 * GET with human-check handling: if the site shows a check, ask the user to
 * complete it in a popup, then retry once. Cookies are sent so the site
 * recognises the completed check.
 */
const getWithHumanCheck = async (
  url: string,
  headers: Record<string, string>,
  source?: CustomSource,
  onCheck?: () => void,
) => {
  await registerHostHeaders(url, headers);
  const get = () =>
    axios.get(url, {
      headers,
      timeout: 20000,
      withCredentials: true,
      validateStatus: () => true,
    });
  let response = await get();
  if (isHumanCheck(response.status, response.headers, response.data)) {
    if (source) markNeedsHumanCheck(source);
    onCheck?.();
    if (await solveHumanCheck(url)) response = await get();
    if (isHumanCheck(response.status, response.headers, response.data))
      throw new HumanCheckError(url);
  }
  return response;
};

class CustomSourceAPI {
  private source: CustomSource;

  constructor(source: CustomSource) {
    this.source = source;
  }

  private request = async (url: string) => {
    const response = await getWithHumanCheck(url, parseHeaders(this.source), this.source);
    if (response.status < 200 || response.status >= 300)
      throw new Error(`HTTP ${response.status} from ${url}`);
    return response.data;
  };

  /** AniList-mode sources: the "match" is the anime's own AniList id */
  matchByAniList = (media: any): UnifiedMediaResult | null =>
    media?.id
      ? ({
          id: String(media.id),
          title:
            media.title?.english ?? media.title?.romaji ?? String(media.id),
          image: media.coverImage?.large ?? media.coverImage?.medium,
        } as any)
      : null;

  searchInProvider = async (
    query: string,
    dubbed: boolean,
  ): Promise<UnifiedMediaResult[] | null> => {
    try {
      if (isAniListMode(this.source)) return await searchAniList(query);
      const data = await this.request(
        fillTemplate(this.source.searchUrl, {
          query,
          dub: dubbed ? 'dub' : 'sub',
          dub01: dubbed ? '1' : '0',
        }),
      );
      return normalizeResults(data);
    } catch (error) {
      console.log(error);
      return null;
    }
  };

  searchMatchInProvider = async (
    animeTitles: string[],
    index: number,
    dubbed: boolean,
    releaseDate: number,
  ): Promise<UnifiedMediaResult | null> => {
    for (const animeSearch of animeTitles) {
      const results = await this.searchInProvider(animeSearch, dubbed);
      if (!results) continue;

      const match =
        results.filter(
          (result: any) =>
            result.title?.toLowerCase().trim() ===
              animeSearch.toLowerCase().trim() ||
            String(result.releaseDate) === releaseDate.toString(),
        )[index] ?? null;

      if (match) return match;
    }
    return null;
  };

  /**
   * embed with "apiUrl": the API's servers, in the list's order ({server} in
   * the link). An answer can hold both: { sub: { sources }, dub: { sources } }
   */
  private fromServers = async (
    values: Record<string, string>,
    dubbed: boolean,
    headers: Record<string, string>,
  ): Promise<UnifiedSources | null> => {
    const servers = (dubbed ? this.source.servers?.dub : this.source.servers?.sub) ?? [];
    for (const server of servers) {
      try {
        const url = fillTemplate(this.source.apiUrl!, { ...values, server });
        // eslint-disable-next-line no-await-in-loop
        const data = await this.request(url);
        const wanted = data?.sub || data?.dub ? data[dubbed ? 'dub' : 'sub'] : data;
        const found = normalizeSources(wanted, url);
        // eslint-disable-next-line no-await-in-loop
        const playable = found && (await pickPlayable(found, { ...headers, ...(found.headers ?? {}) }));
        if (playable) {
          // the subtitle files want the video's headers as well
          const hosts = new Map(playable.subtitles.map((t) => [new URL(t.url).host, t.url]));
          // eslint-disable-next-line no-await-in-loop
          await Promise.all(
            [...hosts.values()].map((sub) => registerHostHeaders(sub, { ...headers, ...(found.headers ?? {}) })),
          );
          console.log(`${this.source.name}: ${server} ${values.dub} stream for episode ${values.episode}`);
          return toPlayerSources(playable);
        }
      } catch (error) {
        console.log(`${this.source.name} ${server} failed:`, error);
      }
    }
    return null;
  };

  getEpisodeSource = async (
    animeId: string,
    episode: number,
    dubbed: boolean,
  ): Promise<UnifiedSources | null> => {
    try {
      const headers = parseHeaders(this.source);
      const values: Record<string, string> = {
        id: animeId,
        episode: episode.toString(),
        dub: dubbed ? 'dub' : 'sub',
          dub01: dubbed ? '1' : '0',
        episodeId: '',
      };
      if (isAniListMode(this.source)) values.anilistId = animeId;

      if (this.source.infoUrl.trim()) {
        const info = await this.request(
          fillTemplate(this.source.infoUrl, values),
        );
        const ep = normalizeEpisodes(info).find(
          (e) => Number(e.number) === episode,
        );
        if (!ep) return null;
        values.episodeId = String(ep.id);
      }

      const watchUrl = fillTemplate(this.source.watchUrl, values);
      if (this.source.kind === 'embed') {
        // e.g. a Referer the player insists on (sent to the player's host)
        if (Object.keys(headers).length) await registerHostHeaders(watchUrl, headers);
        // a site with an open API as well: its servers know sub from dub
        // (the page itself would always play sub)
        if (this.source.apiUrl) {
          const direct = await this.fromServers(values, dubbed, headers);
          if (direct || dubbed) return direct;
        }
        if (dubbed && this.source.subOnly) return null;
        return embedOrSniffed(this.source.name, watchUrl, !!this.source.embedNoSandbox, headers.Referer);
      }
      // Some APIs answer at once with what's ready and keep
      // preparing the rest ("partial", "mainPending", "loadingMore"): the
      // first answer may hold only streams we can't play. Ask again shortly
      // instead of failing; the retry delays fit the player's 45 s limit.
      const RETRY_DELAYS_MS = [1500, 2000, 2500, 3000, 4000, 5000];
      let data: any;
      // playable but no subtitles yet: servers with subtitles often show up a
      // few seconds later, so (sub only) ask twice more before settling
      let noSubsYet: NormalizedSources | null = null;
      let subWaits = 0;
      for (let attempt = 0; ; attempt++) {
        data = await this.request(watchUrl);
        const found = normalizeSources(data, watchUrl);
        if (found) {
          const streamHeaders = { ...headers, ...(found.headers ?? {}) };
          const playable = await pickPlayable(found, streamHeaders);
          if (playable) {
            if (playable.subtitles.length || dubbed || !stillPreparing(data) || subWaits >= 2)
              return toPlayerSources(playable);
            noSubsYet = playable;
            subWaits++;
            await new Promise((resolve) => setTimeout(resolve, subWaits === 1 ? 1500 : 2000));
            continue;
          }
        }
        if (noSubsYet) return toPlayerSources(noSubsYet);
        if (!stillPreparing(data) || attempt >= RETRY_DELAYS_MS.length) break;
        console.log(
          `${this.source.name}: no playable stream yet, the site is still preparing it (retry ${attempt + 1})`,
        );
        try {
          window.dispatchEvent(
            new CustomEvent('stream-status', {
              detail: `${this.source.name.replace(/\s*\[.\]$/, '')} is still preparing the stream...`,
            }),
          );
        } catch {
          /* not in a window */
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
      }

      // no direct video: fall back to the site's embeddable player
      let embed = extractEmbed(data, watchUrl, dubbed);
      if (!embed) return null;
      // sub and dub can be one video with two audio tracks; the list says how
      // to ask its player to start on the dub track
      const dubQuery = dubbed ? this.source.embedDubQuery : undefined;
      if (dubQuery && !new URL(embed).searchParams.has(dubQuery.split('=')[0]))
        embed += `${embed.includes('?') ? '&' : '?'}${dubQuery}`;
      // the embedded player loads as if opened from the source's site
      const embedReferer = headers.Referer ?? `${new URL(watchUrl).origin}/`;
      await registerHostHeaders(embed, { Referer: embedReferer });
      // (not pulled into Hoshi's player: these never hand their stream
      // over, so trying would only add a 20 s wait)
      return { sources: [], embed } as any;
    } catch (error) {
      console.log(error);
      // tell the user the check wasn't completed (shown on the error screen)
      if (error instanceof HumanCheckError) throw error;
      return null;
    }
  };
}

export default CustomSourceAPI;

/* ------------------------------------------------------------------ */
/* Quick setup: turn example links copied from a site into templates  */
/* ------------------------------------------------------------------ */

export interface InferResult {
  template: string | null;
  notes: string[];
}

const SEARCH_PARAM_NAMES = [
  'keyword',
  'keywords',
  'keyw',
  'q',
  'query',
  'search',
  's',
  'term',
  'title',
  'name',
  'k',
];
const SEARCH_PATH_WORDS = ['search', 'filter', 'browse', 'find', 'results'];
const GENERIC_PATH_WORDS = [
  'watch',
  'anime',
  'video',
  'videos',
  'stream',
  'play',
  'player',
  'series',
  'title',
  'show',
  'v',
  'a',
  'api',
  'ajax',
];

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join(' ');

const safeDecode = (text: string) => {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
};

/** picks the placeholder style that matches how the example wrote the text */
const queryStyle = (raw: string): string => {
  if (raw.includes('+')) return '{query+}';
  if (/%20/i.test(raw)) return '{query}';
  if (raw.includes('-') && !/[%+ ]/.test(raw)) return '{query-}';
  return '{query}';
};

const parseUrl = (text: string): URL | null => {
  try {
    const url = new URL(text.trim());
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
};

/** raw (still encoded) query string pairs, so we can see + vs %20 */
const rawParams = (url: URL) =>
  url.search
    .replace(/^\?/, '')
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const index = pair.indexOf('=');
      return index === -1
        ? { key: pair, value: '' }
        : { key: pair.slice(0, index), value: pair.slice(index + 1) };
    });

const buildUrl = (
  url: URL,
  pathSegments: string[],
  params: { key: string; value: string }[],
) =>
  `${url.origin}/${pathSegments.join('/')}${
    params.length ? `?${params.map((p) => `${p.key}=${p.value}`).join('&')}` : ''
  }`;

/**
 * e.g. https://site.to/filter?keyword=one+piece -> https://site.to/filter?keyword={query+}
 *      https://site.to/search/one-piece         -> https://site.to/search/{query-}
 *
 * searchTerm (optional) is what was typed into the site; it makes the
 * detection exact when a URL has several parameters.
 */
export const inferSearchTemplate = (
  example: string,
  searchTerm = '',
): InferResult => {
  const notes: string[] = [];
  const url = parseUrl(example);
  if (!url)
    return {
      template: null,
      notes: ['Search link must be a full URL starting with http:// or https://'],
    };

  const term = words(searchTerm);
  const params = rawParams(url);
  const segments = url.pathname.split('/').filter(Boolean);

  // 1. query parameter
  let paramIndex = term
    ? params.findIndex((p) => p.value && words(safeDecode(p.value)) === term)
    : -1;
  if (paramIndex === -1)
    paramIndex = params.findIndex(
      (p) => SEARCH_PARAM_NAMES.includes(p.key.toLowerCase()) && p.value,
    );
  if (paramIndex === -1 && !term)
    paramIndex = params.findIndex((p) => /[a-z]/i.test(safeDecode(p.value)));

  if (paramIndex !== -1) {
    const param = params[paramIndex];
    const style = queryStyle(param.value);
    const newParams = params.map((p, i) =>
      i === paramIndex ? { key: p.key, value: style } : p,
    );
    notes.push(
      `Search text found in the "${param.key}" parameter ("${safeDecode(param.value)}"), written as ${style}.`,
    );
    const others = params.filter((_, i) => i !== paramIndex);
    if (others.length)
      notes.push(
        `Kept the other parameters as they were: ${others.map((p) => p.key).join(', ')}.`,
      );
    return { template: buildUrl(url, segments, newParams), notes };
  }

  // 2. path segment
  let segIndex = term
    ? segments.findIndex((s) => words(safeDecode(s)) === term)
    : -1;
  if (segIndex === -1) {
    const keyword = segments.findIndex((s) =>
      SEARCH_PATH_WORDS.includes(s.toLowerCase()),
    );
    if (keyword !== -1 && keyword + 1 < segments.length) segIndex = keyword + 1;
  }
  if (segIndex !== -1) {
    const raw = segments[segIndex];
    const style = queryStyle(raw);
    const newSegments = segments.map((s, i) => (i === segIndex ? style : s));
    notes.push(
      `Search text found in the path ("${safeDecode(raw)}"), written as ${style}.`,
    );
    return { template: buildUrl(url, newSegments, params), notes };
  }

  return {
    template: null,
    notes: [
      'Could not find the search text in this link. Fill in "Searched for" with exactly what you typed on the site, or edit the Search URL by hand.',
    ],
  };
};

const EPISODE_PARAM_NAMES = ['ep', 'episode', 'e', 'epnum', 'ep_num', 'episode_number'];
const ID_PARAM_NAMES = ['id', 'anime', 'anime_id', 'animeid', 'aid', 'slug', 'title'];
const ANILIST_PARAM_NAMES = ['ani', 'anilist', 'anilistid', 'anilist_id', 'alid', 'al_id'];

/**
 * e.g. https://site.to/watch/lupin-iii-part-ii-bd466/ep-1
 *        -> https://site.to/watch/{id}/ep-{episode}
 *      https://site.to/one-piece-episode-12 -> https://site.to/{id}-episode-{episode}
 *      https://site.to/watch?id=abc&ep=3     -> https://site.to/watch?id={id}&ep={episode}
 */
export const inferWatchTemplate = (example: string): InferResult => {
  const notes: string[] = [];
  const url = parseUrl(example);
  if (!url)
    return {
      template: null,
      notes: ['Watch link must be a full URL starting with http:// or https://'],
    };

  const segments = url.pathname.split('/').filter(Boolean);
  const params = rawParams(url);
  let episodeValue: string | null = null;
  let idValue: string | null = null;
  let episodeSegment = -1;

  // --- episode ---
  // a) ?ep=1
  const epParam = params.findIndex(
    (p) => EPISODE_PARAM_NAMES.includes(p.key.toLowerCase()) && /^\d+$/.test(p.value),
  );
  if (epParam !== -1) {
    episodeValue = params[epParam].value;
    params[epParam] = { key: params[epParam].key, value: '{episode}' };
  }

  // b) /ep-1, /episode-1, /e1, /ep1
  if (episodeValue === null) {
    for (let i = segments.length - 1; i >= 0; i--) {
      const m = segments[i].match(/^(ep|episode|e)([-_]?)(\d+)$/i);
      if (m) {
        episodeValue = m[3];
        segments[i] = `${m[1]}${m[2]}{episode}`;
        episodeSegment = i;
        break;
      }
    }
  }

  // c) /one-piece-episode-12 (id and episode in one segment)
  if (episodeValue === null) {
    for (let i = segments.length - 1; i >= 0; i--) {
      const m = segments[i].match(/^(.+?)([-_](?:episode|ep|e)[-_]?)(\d+)$/i);
      if (m) {
        episodeValue = m[3];
        idValue = m[1];
        segments[i] = `{id}${m[2]}{episode}`;
        episodeSegment = i;
        break;
      }
    }
  }

  // d) last path segment is just a number: /watch/abc/1
  if (episodeValue === null && segments.length >= 2) {
    const last = segments.length - 1;
    if (/^\d+$/.test(segments[last])) {
      episodeValue = segments[last];
      segments[last] = '{episode}';
      episodeSegment = last;
    }
  }

  // --- sub / dub ---
  let dubValue: string | null = null;
  params.forEach((p, i) => {
    if (/^(sub|dub)$/i.test(p.value)) {
      dubValue = p.value;
      params[i] = { key: p.key, value: '{dub}' };
    }
  });
  segments.forEach((s, i) => {
    if (/^(sub|dub)$/i.test(s)) {
      dubValue = s;
      segments[i] = '{dub}';
    }
  });
  if (dubValue) notes.push(`Audio: "${dubValue}" became {dub} (sub or dub, from the Watch dubbed setting).`);

  // --- AniList id parameter (?ani=21, ?anilistId=21) ---
  let anilist = false;
  const alParam = params.findIndex(
    (p) => ANILIST_PARAM_NAMES.includes(p.key.toLowerCase()) && /^\d+$/.test(p.value),
  );
  if (alParam !== -1) {
    idValue = params[alParam].value;
    params[alParam] = { key: params[alParam].key, value: '{anilistId}' };
    anilist = true;
  }

  // --- anime id ---
  if (idValue === null) {
    const idParam = params.findIndex(
      (p) => ID_PARAM_NAMES.includes(p.key.toLowerCase()) && p.value && p.value !== '{episode}',
    );
    if (idParam !== -1) {
      idValue = safeDecode(params[idParam].value);
      params[idParam] = { key: params[idParam].key, value: '{id}' };
    }
  }
  if (idValue === null) {
    // closest non-generic segment before the episode (or the last one)
    const end = episodeSegment === -1 ? segments.length : episodeSegment;
    for (let i = end - 1; i >= 0; i--) {
      if (!GENERIC_PATH_WORDS.includes(segments[i].toLowerCase()) && !segments[i].includes('{')) {
        idValue = safeDecode(segments[i]);
        segments[i] = '{id}';
        break;
      }
    }
  }

  if (idValue === null) {
    notes.push('Could not find which part of the link is the anime ID. Put {id} in the Watch URL by hand.');
  } else if (anilist) {
    notes.push(
      `AniList id: "${idValue}" became {anilistId}. Leave the Search URL empty (AniList mode).`,
    );
  } else {
    notes.push(
      `Anime ID: "${idValue}" became {id}. Search results must use exactly this kind of ID.`,
    );
  }

  if (episodeValue === null) {
    notes.push('Could not find the episode number. Put {episode} in the Watch URL by hand.');
  } else {
    notes.push(`Episode number: "${episodeValue}" became {episode}.`);
    if (Number(episodeValue) > 2000)
      notes.push(
        `"${episodeValue}" is large for an episode number. If it is an internal episode ID, use {episodeId} and add an Info URL instead.`,
      );
  }

  return { template: buildUrl(url, segments, params), notes };
};

/** suggests a name from the domain: https://www.my-site.to -> "My Site" */
export const suggestSourceName = (example: string) => {
  const url = parseUrl(example);
  if (!url) return '';
  const parts = url.hostname.replace(/^www\./, '').split('.');
  const base = parts.length > 1 ? parts[parts.length - 2] : parts[0];
  return base
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
};

/* ------------------------------------------------------------------ */
/* Diagnostics: Settings > Sources > Test source                      */
/* ------------------------------------------------------------------ */

export type TestLogLevel = 'info' | 'ok' | 'warn' | 'error' | 'data';
export type TestLogger = (level: TestLogLevel, message: string) => void;

const preview = (data: any, max = 600) => {
  let text: string;
  if (typeof data === 'string') text = data;
  else {
    try {
      text = JSON.stringify(data, null, 2);
    } catch {
      text = String(data);
    }
  }
  if (text === undefined) text = String(data);
  return text.length > max
    ? `${text.slice(0, max)}\n... (${text.length - max} more characters)`
    : text;
};

const describeType = (data: any, contentType: string) => {
  if (typeof data === 'string') {
    if (/^\s*</.test(data)) return 'an HTML/XML page (not JSON)';
    return 'plain text';
  }
  if (Array.isArray(data)) return `a JSON array (${data.length} items)`;
  if (data && typeof data === 'object')
    return `a JSON object with keys: ${Object.keys(data).slice(0, 15).join(', ') || '(none)'}`;
  return contentType || typeof data;
};

const loggedRequest = async (
  step: string,
  url: string,
  headers: Record<string, string>,
  log: TestLogger,
  source?: CustomSource,
): Promise<any | undefined> => {
  log('info', `${step}: GET ${url}`);
  const started = Date.now();
  try {
    const response = await getWithHumanCheck(url, headers, source, () =>
      log(
        'warn',
        `${step}: this site asks for a human check. Complete it in the window that opened; this source will be marked "needs human check".`,
      ),
    );
    const ms = Date.now() - started;
    const contentType = String(response.headers?.['content-type'] ?? '');
    const ok = response.status >= 200 && response.status < 300;
    log(
      ok ? 'ok' : 'error',
      `${step}: HTTP ${response.status} in ${ms} ms, content-type: ${contentType || 'unknown'}`,
    );
    log('info', `${step}: response is ${describeType(response.data, contentType)}`);
    log('data', preview(response.data));
    if (!ok) {
      if (response.status === 403)
        log('warn', 'HTTP 403: the server refused the request. It may need headers (Referer, User-Agent, API key), or it blocks apps.');
      if (response.status === 404)
        log('warn', 'HTTP 404: this URL does not exist. Check the path and the placeholders.');
      if (response.status === 429)
        log('warn', 'HTTP 429: too many requests. Wait a bit and try again.');
      return undefined;
    }
    if (typeof response.data === 'string' && /^\s*</.test(response.data))
      log('warn', 'This URL returned a web page, not data. In DevTools > Network (Fetch/XHR), look for the JSON request the page makes and use that URL instead.');
    return response.data;
  } catch (error: any) {
    log('error', `${step}: request failed: ${error?.message ?? error}`);
    if (error?.code === 'ECONNABORTED') log('warn', 'Timed out after 20 seconds.');
    if (/Network Error/i.test(error?.message ?? ''))
      log('warn', 'Network error: wrong domain, no connection, an SSL problem, or the server blocked the request.');
    return undefined;
  }
};

/**
 * Runs search -> info -> watch -> stream checks for a source and logs
 * every step. Returns true if a playable video was found.
 */
export const testCustomSource = async (
  source: CustomSource,
  query: string,
  episode: number,
  dubbed: boolean,
  log: TestLogger,
): Promise<boolean> => {
  const validation = validateCustomSource(source);
  if (validation) {
    log('error', `Source settings are invalid: ${validation}`);
    return false;
  }

  const headers = parseHeaders(source);
  if (Object.keys(headers).length)
    log('info', `Using headers: ${Object.keys(headers).join(', ')}`);
  const dub = dubbed ? 'dub' : 'sub';
  const anilistMode = isAniListMode(source);

  // 1. search
  let results: UnifiedMediaResult[] = [];
  if (anilistMode) {
    log('info', `--- Step 1: AniList mode (no Search URL), looking up "${query}" on AniList ---`);
    try {
      results = await searchAniList(query);
    } catch (error: any) {
      log('error', `AniList search failed: ${error?.message ?? error}`);
      return false;
    }
    if (results.length === 0) {
      log('error', `AniList found nothing for "${query}".`);
      return false;
    }
    log('ok', `AniList: ${results.length} result(s). First ones:`);
  } else {
    log('info', `--- Step 1: search for "${query}" (${dub}) ---`);
    const searchData = await loggedRequest(
      'Search',
      fillTemplate(source.searchUrl, { query, dub }),
      headers,
      log,
      source,
    );
    if (searchData === undefined) return false;

    results = normalizeResults(searchData);
    if (results.length === 0) {
      log('error', 'Search: found 0 results. Expected an array of { id, title }, or { results: [...] } or { data: [...] }.');
      return false;
    }
    log('ok', `Search: ${results.length} result(s). First ones:`);
  }
  results
    .slice(0, 5)
    .forEach((r, i) => log('info', `  ${i + 1}. id="${r.id}"  title="${r.title}"`));
  const anime = results[0];
  log('info', `Using result 1 (${anilistMode ? 'AniList id' : 'id'}="${anime.id}") for the next steps.`);

  const values: Record<string, string> = {
    id: anime.id,
    episode: episode.toString(),
    dub,
    episodeId: '',
  };
  if (anilistMode) values.anilistId = anime.id;
  else if (/\{anilistId\}/.test(source.watchUrl + source.infoUrl))
    log('warn', '{anilistId} only works without a Search URL (AniList mode). Clear the Search URL, or use {id}.');

  // 2. info
  if (source.infoUrl.trim()) {
    log('info', `--- Step 2: episode list, looking for episode ${episode} ---`);
    const infoData = await loggedRequest(
      'Info',
      fillTemplate(source.infoUrl, values),
      headers,
      log,
      source,
    );
    if (infoData === undefined) return false;

    const episodes = normalizeEpisodes(infoData);
    if (episodes.length === 0) {
      log('error', 'Info: found 0 episodes. Expected { episodes: [{ id, number }] } or an array of { id, number }.');
      return false;
    }
    log('ok', `Info: ${episodes.length} episode(s).`);
    const ep = episodes.find((e) => Number(e.number) === episode);
    if (!ep) {
      const numbers = episodes.slice(0, 10).map((e) => e.number);
      log('error', `Info: no episode with number ${episode}. First "number" values: ${JSON.stringify(numbers)}`);
      return false;
    }
    if (ep.id === undefined || ep.id === null) {
      log('error', `Info: episode ${episode} has no "id" field: ${preview(ep, 200)}`);
      return false;
    }
    values.episodeId = String(ep.id);
    log('ok', `Info: episode ${episode} has id="${values.episodeId}".`);
  } else {
    log('info', '--- Step 2: skipped (no Info URL) ---');
    if (source.watchUrl.includes('{episodeId}'))
      log('warn', 'Watch URL uses {episodeId}, but there is no Info URL, so it will be empty. Use {id}/{anilistId} and {episode}, or add an Info URL.');
  }

  // 3. watch
  log('info', `--- Step 3: video sources for episode ${episode} ---`);
  const watchUrl = fillTemplate(source.watchUrl, values);
  if (source.kind === 'embed') {
    log('info', `Player page: ${watchUrl}`);
    const page = await loggedRequest('Player page', watchUrl, headers, log, source);
    if (page === undefined) return false;
    log('ok', 'Test passed: this source plays in embed mode (the site’s own player inside Hoshi).');
    return true;
  }
  const watchData = await loggedRequest('Watch', watchUrl, headers, log, source);
  if (watchData === undefined) return false;

  const found = normalizeSources(watchData, watchUrl);
  if (!found) {
    const embed = extractEmbed(watchData, watchUrl, dubbed);
    if (embed) {
      log('ok', `Watch: no direct video, but an embeddable player was found: ${embed}`);
      log('info', "This source will play in embed mode (the site's own player inside Hoshi). Progress, skip-intro and auto-next aren't available in embed mode.");
      log('ok', 'Test passed: this source should work (embed mode).');
      return true;
    }
    log('error', 'Watch: no video found. Expected { sources: [{ url | file }] }, { streams: [...] }, { source }, { url }, a plain video URL, or an embeddable player link.');
    return false;
  }
  log('ok', `Watch: ${found.sources.length} video source(s), ${found.subtitles.length} subtitle track(s).`);
  found.sources
    .slice(0, 8)
    .forEach((v, i) =>
      log('info', `  ${i + 1}. ${v.server ? `${v.server} ` : ''}${v.quality ?? 'default'}${v.isM3U8 ? ' (m3u8)' : ''}: ${v.url}`),
    );
  if (found.subtitles.length)
    log('info', `Subtitles: ${found.subtitles.map((t) => t.lang).join(', ')}`);
  const streamHeaders = { ...headers, ...(found.headers ?? {}) };
  if (found.headers && Object.keys(found.headers).length)
    log('info', `Player headers from the source: ${preview(found.headers, 300)}`);

  // 4. check every stream the way the player will
  log('info', '--- Step 4: checking each stream (up to 6) ---');
  const playable = await pickPlayable(found, streamHeaders, (s, check) => {
    const name = s.server ?? s.quality ?? 'stream';
    const length = check.minutes ? `, ${check.minutes.toFixed(1)} min` : '';
    log(check.ok ? 'ok' : 'warn', `  ${name}: ${check.reason}${length}`);
  });
  if (!playable) {
    log('error', 'No stream is playable. If you see HTTP 403, add a Referer header, e.g. {"Referer": "https://site/"}.');
    return false;
  }
  log('ok', `${playable.sources.length} playable stream(s). The player will use: ${playable.sources[0].server ?? playable.sources[0].quality ?? ''} ${playable.sources[0].url}`);
  log('ok', 'Test passed: this source should work.');
  return true;
};
