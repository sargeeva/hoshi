import axios from 'axios';
import Store from 'electron-store';

/**
 * Source lists: JSON files that tell Hoshi where episodes come from. The app
 * ships without any; they're added in Settings > Sources, by link or from a
 * file, and kept in the settings ('source_lists').
 *
 *   {
 *     "type": "hoshi-sources",
 *     "version": 1,
 *     "name": "My sources",
 *     "sources": [
 *       {
 *         "id": "example",            letters, digits, - and _; keep it the same between versions
 *         "name": "Example",
 *         "reader": "api",            see READERS (default "api")
 *         "watchUrl": "https://example.org/api/{anilistId}/{episode}/{dub}",
 *         "searchUrl": "", "infoUrl": "",       optional, templates like in ./custom.ts
 *         "headers": { "Referer": "https://example.org/" },
 *         "player": "embedded",       an api whose answer is the site's own player
 *         "noSandbox": true,          embedded players that refuse sandboxed frames
 *         ...                         apiUrl, mediaHosts, servers, embedDubQuery, subOnly (some readers)
 *       }
 *     ]
 *   }
 *
 * The order in the file is the order in the menus and for automatic fallback.
 */

const STORE = new Store();
export const SOURCE_LISTS_KEY = 'source_lists';
const FORMAT = 'hoshi-sources';
const FORMAT_VERSION = 1;

/**
 * api          a JSON API described by URL templates (./custom.ts)
 * embed        the watch URL is a player page; with "apiUrl" ({server} in it) and
 *              "servers" those are asked first
 * ajax-site    sites that answer HTML inside JSON (./ajaxSite.ts)
 * html-site    plain pages with MP4 players (./htmlSite.ts)
 * page-api     a page with the show's name for a JSON API (./pageApi.ts)
 * session-api  a JSON API by MAL id that wants a session first (./sessionApi.ts)
 */
export const READERS = ['api', 'embed', 'ajax-site', 'html-site', 'page-api', 'session-api'] as const;
export type Reader = (typeof READERS)[number];

export interface CustomSource {
  id: string;
  name: string;
  searchUrl: string;
  infoUrl: string;
  watchUrl: string;
  /** JSON object of extra request headers, e.g. {"x-api-key":"..."} */
  headers: string;
  kind?: Reader | 'torrent' | 'local';
  /** embed players that refuse sandboxed frames (main.ts still blocks popups) */
  embedNoSandbox?: boolean;
  /** set automatically once the site has shown a human check */
  needsHumanCheck?: boolean;
  /** page-api: where its API lives; embed: an API to ask before the page */
  apiUrl?: string;
  /** html-site: video servers that want the site's referrer too */
  mediaHosts?: string[];
  /** page-api, embed: its servers in the order to try, for sub and dub */
  servers?: { sub?: string[]; dub?: string[] };
  /** added to the embedded player's link for dub (e.g. "a=1") */
  embedDubQuery?: string;
  /** embed: the page only ever plays sub */
  subOnly?: boolean;
}

export interface ListedSource {
  id: string;
  name: string;
  reader?: Reader;
  player?: 'embedded';
  searchUrl?: string;
  infoUrl?: string;
  watchUrl: string;
  headers?: Record<string, string>;
  noSandbox?: boolean;
  apiUrl?: string;
  mediaHosts?: string[];
  servers?: { sub?: string[]; dub?: string[] };
  embedDubQuery?: string;
  subOnly?: boolean;
}

export interface SourceList {
  id: string;
  name: string;
  /** where it was added from; null for a file */
  link: string | null;
  updatedAt: number;
  sources: ListedSource[];
  /** ids of the sources switched off */
  off: string[];
}

/* ---------------- reading ---------------- */

let cache: { at: number; lists: SourceList[] } | null = null;
/** after the settings were changed by something else (sync) */
export const forgetSourceLists = () => {
  cache = null;
};

/** (the settings file is read from disk each time, and menus ask a lot) */
export const getSourceLists = (): SourceList[] => {
  if (!cache || Date.now() - cache.at > 2000) {
    const saved = STORE.get(SOURCE_LISTS_KEY, []);
    cache = { at: Date.now(), lists: Array.isArray(saved) ? (saved as SourceList[]) : [] };
  }
  return cache.lists;
};

const saveSourceLists = (lists: SourceList[]) => {
  STORE.set(SOURCE_LISTS_KEY, lists);
  forgetSourceLists();
};

/** what a source is saved under (chosen source, saved matches) */
export const flagOf = (id: string) => id.toUpperCase();

/** ajax-site: always ends in an embedded player */
export const isEmbedKind = (kind?: string) => kind === 'embed' || kind === 'ajax-site';

const toSource = (s: ListedSource): CustomSource => ({
  id: s.id,
  // the tag says whether it plays in Hoshi's player [N] or the site's [E]
  name: `${s.name} [${isEmbedKind(s.reader) || s.player === 'embedded' ? 'E' : 'N'}]`,
  searchUrl: s.searchUrl ?? '',
  infoUrl: s.infoUrl ?? '',
  watchUrl: s.watchUrl,
  headers: s.headers && Object.keys(s.headers).length ? JSON.stringify(s.headers) : '',
  kind: s.reader ?? 'api',
  embedNoSandbox: s.noSandbox,
  apiUrl: s.apiUrl,
  mediaHosts: s.mediaHosts,
  servers: s.servers,
  embedDubQuery: s.embedDubQuery,
  subOnly: s.subOnly === true,
});

/** every source that's switched on, by flag, in order (the first list wins a tie) */
export const getListedSources = (): Record<string, CustomSource> => {
  const found: Record<string, CustomSource> = {};
  getSourceLists().forEach((list) =>
    list.sources.forEach((s) => {
      if (!list.off.includes(s.id) && !(flagOf(s.id) in found)) found[flagOf(s.id)] = toSource(s);
    }),
  );
  return found;
};

/* ---------------- adding ---------------- */

const isLink = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  try {
    // the placeholders aren't valid everywhere in a link
    return /^https?:$/.test(new URL(value.replace(/\{[^}]*\}/g, 'x')).protocol);
  } catch {
    return false;
  }
};
const isText = (value: unknown) => value === undefined || typeof value === 'string';
const isTextList = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.every((v) => typeof v === 'string'));

/** what's wrong with an entry, or null */
const problemWith = (s: any): string | null => {
  if (!s || typeof s !== 'object') return 'is not an object';
  if (typeof s.id !== 'string' || !/^[a-z0-9_-]{2,40}$/i.test(s.id) || ['TORRENT', 'LOCAL'].includes(flagOf(s.id)))
    return 'has no usable "id"';
  if (typeof s.name !== 'string' || !s.name.trim()) return 'has no "name"';
  if (s.reader !== undefined && !READERS.includes(s.reader))
    return `needs a newer Hoshi (reader "${s.reader}")`;
  if (!isLink(s.watchUrl)) return 'has no valid "watchUrl"';
  if (![s.searchUrl, s.infoUrl, s.apiUrl].every((url) => !url || isLink(url))) return 'has a link that is not http(s)';
  if (s.reader === 'page-api' && !s.apiUrl) return 'has no "apiUrl"';
  if (
    s.headers !== undefined &&
    (typeof s.headers !== 'object' ||
      !s.headers ||
      Array.isArray(s.headers) ||
      !Object.values(s.headers).every((v) => typeof v === 'string'))
  )
    return 'has "headers" that are not text';
  if (!isTextList(s.mediaHosts) || !isTextList(s.servers?.sub) || !isTextList(s.servers?.dub) || !isText(s.embedDubQuery))
    return 'has a field of the wrong kind';
  return null;
};

const parseList = (data: any, fallbackName: string) => {
  let parsed = data;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error("That isn't a source list (it's not valid JSON).");
    }
  }
  if (parsed?.type !== FORMAT || !Array.isArray(parsed.sources))
    throw new Error(`That isn't a Hoshi source list (it needs "type": "${FORMAT}" and "sources").`);
  if (Number(parsed.version) > FORMAT_VERSION)
    throw new Error('This list was made for a newer Hoshi. Update the app first.');
  const sources: ListedSource[] = [];
  const skipped: string[] = [];
  parsed.sources.forEach((s: any, index: number) => {
    const problem = sources.some((other) => flagOf(other.id) === flagOf(String(s?.id)))
      ? 'is in there twice'
      : problemWith(s);
    if (problem) skipped.push(`${s?.name || `Source ${index + 1}`} ${problem}`);
    else sources.push(s);
  });
  if (!sources.length)
    throw new Error(`No usable sources in that list${skipped.length ? `: ${skipped.join('; ')}` : ''}.`);
  const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : fallbackName;
  return { name, sources, skipped };
};

export interface AddedList {
  name: string;
  count: number;
  skipped: string[];
}

/**
 * adds a list, or replaces the one it's a new version of
 * (refresh: only replaces, and only when something in it changed)
 */
const addList = (data: any, link: string | null, fallbackName: string, refresh = false): AddedList => {
  const { name, sources, skipped } = parseList(data, fallbackName);
  if (refresh) forgetSourceLists();
  const lists = [...getSourceLists()];
  const index = lists.findIndex((l) => (link ? l.link === link : !l.link && l.name === name));
  const previous = lists[index];
  if (refresh) {
    const same =
      previous && previous.name === name && JSON.stringify(previous.sources) === JSON.stringify(sources);
    // (gone: it was removed while the new one was downloading)
    if (!previous || same) return { name, count: sources.length, skipped };
  }
  const list: SourceList = {
    id: previous?.id ?? Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name,
    link,
    updatedAt: Date.now(),
    sources,
    off: (previous?.off ?? []).filter((id) => sources.some((s) => s.id === id)),
  };
  if (previous) lists[index] = list;
  else lists.push(list);
  saveSourceLists(lists);
  return { name, count: sources.length, skipped };
};

/**
 * The files a link can mean:
 *   https://...                       as is (GitHub pages of a file: the file itself)
 *   gh:user/repo                      index.json or hoshi-sources.json in the repo
 *   gh:user/repo/path/list.json       that file
 */
export const listUrls = (link: string): string[] => {
  const raw = (path: string) => `https://raw.githubusercontent.com/${path}`;
  const url = link.trim().replace(/\/+$/, '');
  const page = /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/(?:blob|raw)\/(.+))?$/i.exec(url);
  const short = /^gh:([^/\s]+)\/([^/\s]+)(?:\/(\S+))?$/i.exec(url);
  if (page?.[3]) return [raw(`${page[1]}/${page[2]}/${page[3]}`)];
  if (short?.[3]?.endsWith('.json')) return [raw(`${short[1]}/${short[2]}/HEAD/${short[3]}`)];
  const repo = page ?? short;
  if (repo) {
    const folder = `${repo[1]}/${repo[2]}/HEAD/${repo[3] ? `${repo[3]}/` : ''}`;
    return [raw(`${folder}index.json`), raw(`${folder}hoshi-sources.json`)];
  }
  if (/^https?:\/\/\S+$/i.test(url)) return [url];
  throw new Error('Use a link to the list (https://…), or gh:user/repo.');
};

export const addSourceListFromLink = async (link: string, refresh = false): Promise<AddedList> => {
  let failure: any = null;
  for (const url of listUrls(link)) {
    let data: any;
    try {
      // eslint-disable-next-line no-await-in-loop
      data = (await axios.get(url, { timeout: 20000, responseType: 'text', params: { t: Date.now() } })).data;
    } catch (error: any) {
      failure = failure ?? error;
      continue;
    }
    return addList(data, link.trim(), new URL(url).hostname, refresh);
  }
  throw new Error(
    failure?.response?.status === 404
      ? 'There is no source list at that link.'
      : `Couldn't download the list: ${failure?.message ?? 'unknown error'}`,
  );
};

export const addSourceListFromText = (text: string, fileName: string) =>
  addList(text, null, fileName.replace(/\.json$/i, ''));

/** downloads every list that has a link again; returns the names that failed */
export const updateSourceLists = async () => {
  const failed: string[] = [];
  for (const list of getSourceLists().filter((l) => l.link)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await addSourceListFromLink(list.link!);
    } catch {
      failed.push(list.name);
    }
  }
  return failed;
};

export const LISTS_CHANGED = 'source-lists-changed';

/**
 * with every check for updates: quietly gets the latest version of the lists
 * that have a link. One that can't be reached stays as it is.
 */
export const refreshSourceLists = async () => {
  const links = getSourceLists().filter((l) => l.link);
  const version = (id: string) => getSourceLists().find((l) => l.id === id)?.updatedAt;
  const results = await Promise.all(
    links.map(async (list) => {
      try {
        await addSourceListFromLink(list.link!, true);
        const now = version(list.id);
        return now !== undefined && now !== list.updatedAt ? 'updated' : 'same';
      } catch (error) {
        console.log(`Source list ${list.name}:`, error);
        return 'failed';
      }
    }),
  );
  const names = (result: string) => links.filter((_, i) => results[i] === result).map((l) => l.name);
  if (names('updated').length) window.dispatchEvent(new Event(LISTS_CHANGED));
  return { count: links.length, updated: names('updated'), failed: names('failed') };
};

export const removeSourceList = (id: string) => saveSourceLists(getSourceLists().filter((l) => l.id !== id));

export const setListedSourceOn = (listId: string, sourceId: string, on: boolean) =>
  saveSourceLists(
    getSourceLists().map((l) =>
      l.id === listId ? { ...l, off: on ? l.off.filter((id) => id !== sourceId) : [...l.off, sourceId] } : l,
    ),
  );
