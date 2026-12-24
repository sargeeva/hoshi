import axios from 'axios';
import Store from 'electron-store';

import { ListAnimeData } from '../types/anilistAPITypes';
import { Media, MediaListStatus } from '../types/anilistGraphQLTypes';
import { MEDIA_DATA } from './anilist/anilistApi';
import { getMirrorList, mirrorActive, queueDelete, queueSave, saveMirrorList } from './listMirror';

/**
 * A local copy of your anime list, imported from AniList or MyAnimeList
 * without logging in (no developer API client needed). Used when you are
 * not logged in to AniList: Continue Watching, Your List, and episode
 * progress are read from and saved to this list.
 */

const STORE = new Store();
const STORE_KEY = 'local_list';
const ANILIST = 'https://graphql.anilist.co';

export interface LocalListEntry {
  status: MediaListStatus;
  progress: number;
  score: number;
  updatedAt: number;
  media: Media;
  entryId?: number; // AniList list entry (local copy of a signed-in list)
  repeat?: number;
}

export interface LocalList {
  source: 'anilist' | 'mal-username' | 'mal-file';
  username?: string;
  importedAt: number;
  entries: Record<string, LocalListEntry>;
}

export type ImportProgress = (message: string) => void;

export interface ImportResult {
  imported: number;
  skipped: number;
  notes: string[];
}

/**
 * Per-title data the list doesn't need (recommendations alone were ~46 KB a
 * title). Dropping it keeps the settings file small, and every settings read
 * in the app re-reads that whole file. The anime page fetches full details
 * when opened, so nothing visible is lost.
 */
const HEAVY_MEDIA_KEYS = ['recommendations', 'relations', 'airingSchedule', 'characters'];

const slimMedia = (media: any) => {
  if (!media || typeof media !== 'object') return media;
  const slim = { ...media };
  HEAVY_MEDIA_KEYS.forEach((key) => delete slim[key]);
  return slim;
};

const slimList = (list: LocalList): LocalList => ({
  ...list,
  entries: Object.fromEntries(
    Object.entries(list.entries ?? {}).map(([id, entry]) => [
      id,
      { ...entry, media: slimMedia(entry.media) },
    ]),
  ),
});

export const getLocalList = (): LocalList | null => {
  // signed in with the local copy on (listMirror.ts): that copy is the list
  if (mirrorActive()) return getMirrorList() as unknown as LocalList;
  const list = (STORE.get(STORE_KEY, null) as LocalList | null) ?? null;
  // one-time clean-up of lists saved before slimming existed
  if (
    list &&
    Object.values(list.entries ?? {}).some((e: any) =>
      HEAVY_MEDIA_KEYS.some((key) => e?.media && key in e.media),
    )
  ) {
    const slim = slimList(list);
    STORE.set(STORE_KEY, slim);
    return slim;
  }
  return list;
};

export const hasLocalList = () => {
  const list = getLocalList();
  return !!list && Object.keys(list.entries ?? {}).length > 0;
};

export const clearLocalList = () => STORE.delete(STORE_KEY);

/** fired on every change to the list, so open pages (Library) refresh */
export const LIST_CHANGED_EVENT = 'list-changed';
export const notifyListChanged = (detail: { mediaId?: number | null; status?: string | null } = {}) => {
  try {
    window.dispatchEvent(new CustomEvent(LIST_CHANGED_EVENT, { detail }));
  } catch {
    /* not in a window */
  }
};

const saveLocalList = (list: LocalList) => {
  if (mirrorActive()) saveMirrorList(slimList(list));
  else STORE.set(STORE_KEY, slimList(list));
  notifyListChanged();
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** AniList GraphQL without a login (public data only), with rate-limit retry */
const anilistQuery = async (query: string, variables: any): Promise<any> => {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await axios.post(
        ANILIST,
        { query, variables },
        {
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          timeout: 30000,
        },
      );
      return response.data;
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 429 && attempt < 3) {
        const wait = Number(error.response.headers?.['retry-after'] ?? 30);
        await sleep(Math.min(Math.max(wait, 5), 65) * 1000);
        continue;
      }
      const apiMessage: string | undefined =
        error?.response?.data?.errors?.[0]?.message;
      if (apiMessage && /private user/i.test(apiMessage))
        throw new Error(
          'This AniList list is private. Make it public (AniList > Settings > Lists) or import from MyAnimeList instead.',
        );
      if (apiMessage && /not found/i.test(apiMessage))
        throw new Error('No AniList user with that name. Check the spelling.');
      throw new Error(apiMessage ?? error?.message ?? String(error));
    }
  }
  throw new Error('AniList is rate limiting requests. Try again in a minute.');
};

/** when an entry last changed; a MyAnimeList import doesn't come with real dates */
export const listChangedAt = (entry: LocalListEntry, list = getLocalList()) =>
  list?.source.startsWith('mal') && entry.updatedAt <= list.importedAt ? undefined : entry.updatedAt;

const toListAnimeData = (entry: LocalListEntry, list: LocalList): ListAnimeData => ({
  updatedAt: listChangedAt(entry, list),
  id: entry.media.id ?? null,
  mediaId: entry.media.id ?? null,
  progress: entry.progress,
  media: {
    ...entry.media,
    mediaListEntry: {
      id: entry.media.id as number,
      mediaId: entry.media.id as number,
      status: entry.status,
      score: entry.score,
      progress: entry.progress,
    },
  },
});

/** list entries with these statuses, most recently updated first */
export const getLocalListAnime = (
  ...statuses: MediaListStatus[]
): ListAnimeData[] => {
  const list = getLocalList();
  if (!list) return [];
  return Object.values(list.entries)
    .filter((e) => statuses.length === 0 || statuses.includes(e.status))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((entry) => toListAnimeData(entry, list));
};

/** the local list entry for an anime, if it is on the list */
export const getLocalEntry = (anilistId: number | null | undefined) =>
  anilistId ? getLocalList()?.entries[String(anilistId)] ?? null : null;

/**
 * Save watch progress to the local list (used when not logged in).
 * Adds the anime as Watching if it isn't on the list yet, and marks it
 * Completed after the last episode.
 */
export const updateLocalProgress = (media: Media, episode: number) => {
  if (!media?.id) return;
  const list: LocalList = getLocalList() ?? {
    source: 'anilist',
    importedAt: Date.now(),
    entries: {},
  };
  const key = String(media.id);
  const existing = list.entries[key];
  const rewatch = existing?.status === 'COMPLETED' || existing?.status === 'REPEATING';
  // a rewatch counts from where it is now (the old total would finish it at once)
  const progress = rewatch ? episode : Math.max(existing?.progress ?? 0, episode);
  let status: MediaListStatus = rewatch ? 'REPEATING' : 'CURRENT';
  if (media.episodes && progress >= media.episodes) status = 'COMPLETED';
  const { mediaListEntry, ...cleanMedia } = media as any;
  list.entries[key] = {
    ...existing,
    status,
    progress,
    score: existing?.score ?? 0,
    updatedAt: Date.now(),
    media: existing?.media ?? cleanMedia,
  };
  saveLocalList(list);
  if (mirrorActive()) queueSave(media.id, { status, progress });
};

/* ---------------------------- AniList import ---------------------------- */

export const importFromAniList = async (
  username: string,
  onProgress?: ImportProgress,
): Promise<ImportResult> => {
  const name = username.trim();
  if (!name) throw new Error('Enter an AniList username.');

  const entries: Record<string, LocalListEntry> = {};
  let chunk = 1;
  let hasNext = true;
  while (hasNext) {
    onProgress?.(`Downloading AniList list (part ${chunk})...`);
    const data = await anilistQuery(
      `query ($userName: String, $chunk: Int) {
        MediaListCollection(userName: $userName, type: ANIME, chunk: $chunk, perChunk: 500) {
          hasNextChunk
          lists {
            entries {
              status
              progress
              score(format: POINT_10)
              updatedAt
              media { ${MEDIA_DATA} }
            }
          }
        }
      }`,
      { userName: name, chunk },
    );
    if (data?.errors?.length) throw new Error(data.errors[0].message);
    const collection = data?.data?.MediaListCollection;
    if (!collection)
      throw new Error(
        `No list found for "${name}". Check the username, and that the list is public.`,
      );
    for (const list of collection.lists ?? [])
      for (const entry of list.entries ?? []) {
        if (!entry?.media?.id) continue;
        const { mediaListEntry, ...media } = entry.media;
        entries[String(entry.media.id)] = {
          status: entry.status,
          progress: entry.progress ?? 0,
          score: entry.score ?? 0,
          updatedAt: (entry.updatedAt ?? 0) * 1000 || Date.now(),
          media,
        };
      }
    hasNext = !!collection.hasNextChunk;
    chunk++;
    if (hasNext) await sleep(800);
  }

  saveLocalList({ source: 'anilist', username: name, importedAt: Date.now(), entries });
  return { imported: Object.keys(entries).length, skipped: 0, notes: [] };
};

/* ------------------------------ MAL import ------------------------------ */

interface MalEntry {
  malId: number;
  status: MediaListStatus;
  progress: number;
  score: number;
  title?: string;
}

const MAL_STATUS_BY_NAME: Record<string, MediaListStatus> = {
  watching: 'CURRENT',
  completed: 'COMPLETED',
  'on-hold': 'PAUSED',
  'on hold': 'PAUSED',
  dropped: 'DROPPED',
  'plan to watch': 'PLANNING',
};
const MAL_STATUS_BY_NUMBER: Record<number, MediaListStatus> = {
  1: 'CURRENT',
  2: 'COMPLETED',
  3: 'PAUSED',
  4: 'DROPPED',
  6: 'PLANNING',
};

/** MAL ids -> AniList media, 50 at a time */
const malToAniList = async (
  malEntries: MalEntry[],
  source: LocalList['source'],
  username: string | undefined,
  onProgress?: ImportProgress,
): Promise<ImportResult> => {
  const entries: Record<string, LocalListEntry> = {};
  const notes: string[] = [];
  const byMal = new Map(malEntries.map((e) => [e.malId, e]));
  const ids = [...byMal.keys()];
  const found = new Set<number>();
  // keep MAL's order: earlier entries count as more recently updated
  const order = new Map(malEntries.map((e, index) => [e.malId, index]));
  const now = Date.now();

  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    onProgress?.(
      `Matching with AniList: ${Math.min(i + 50, ids.length)} of ${ids.length}...`,
    );
    const data = await anilistQuery(
      `query ($ids: [Int]) {
        Page(perPage: 50) {
          media(idMal_in: $ids, type: ANIME) { ${MEDIA_DATA} }
        }
      }`,
      { ids: batch },
    );
    if (data?.errors?.length) throw new Error(data.errors[0].message);
    for (const media of data?.data?.Page?.media ?? []) {
      const mal = byMal.get(media.idMal);
      if (!mal || !media.id) continue;
      found.add(mal.malId);
      const { mediaListEntry, ...clean } = media;
      entries[String(media.id)] = {
        status: mal.status,
        progress: mal.progress,
        score: mal.score,
        updatedAt: now - (order.get(mal.malId) ?? 0) * 1000,
        media: clean,
      };
    }
    if (i + 50 < ids.length) await sleep(800);
  }

  const missing = malEntries.filter((e) => !found.has(e.malId));
  if (missing.length)
    notes.push(
      `${missing.length} title(s) aren't on AniList and were skipped${
        missing.some((m) => m.title)
          ? `: ${missing
              .slice(0, 10)
              .map((m) => m.title ?? m.malId)
              .join(', ')}${missing.length > 10 ? ', ...' : ''}`
          : '.'
      }`,
    );

  saveLocalList({ source, username, importedAt: Date.now(), entries });
  return { imported: Object.keys(entries).length, skipped: missing.length, notes };
};

/**
 * MyAnimeList export file (myanimelist.net/panel.php?go=export, unzip the
 * .xml.gz). Plain XML is expected; a .gz is decompressed first.
 */
export const importFromMalExport = async (
  fileContent: string,
  onProgress?: ImportProgress,
): Promise<ImportResult> => {
  const xml = new DOMParser().parseFromString(fileContent, 'text/xml');
  if (xml.querySelector('parsererror'))
    throw new Error('This is not a valid MyAnimeList export (XML) file.');
  const animeNodes = [...xml.querySelectorAll('anime')];
  if (animeNodes.length === 0)
    throw new Error('No anime found in this file. Is it the anime list export?');

  const text = (node: Element, tag: string) =>
    node.querySelector(tag)?.textContent?.trim() ?? '';
  const malEntries: MalEntry[] = animeNodes
    .map((node) => ({
      malId: Number(text(node, 'series_animedb_id')),
      status: MAL_STATUS_BY_NAME[text(node, 'my_status').toLowerCase()] ?? 'PLANNING',
      progress: Number(text(node, 'my_watched_episodes')) || 0,
      score: Number(text(node, 'my_score')) || 0,
      title: text(node, 'series_title') || undefined,
    }))
    .filter((e) => e.malId > 0);

  onProgress?.(`Found ${malEntries.length} anime in the file.`);
  return malToAniList(malEntries, 'mal-file', undefined, onProgress);
};

/** reads a MAL export as downloaded (.xml.gz) or unzipped (.xml) */
export const importFromMalExportFile = async (
  filePath: string,
  onProgress?: ImportProgress,
): Promise<ImportResult> => {
  // eslint-disable-next-line global-require
  const fsModule = require('fs');
  // eslint-disable-next-line global-require
  const zlib = require('zlib');
  let buffer: Buffer = fsModule.readFileSync(filePath);
  if (buffer[0] === 0x1f && buffer[1] === 0x8b) buffer = zlib.gunzipSync(buffer);
  return importFromMalExport(buffer.toString('utf8'), onProgress);
};

/** a public MyAnimeList list, by username (no login) */
export const importFromMalUsername = async (
  username: string,
  onProgress?: ImportProgress,
): Promise<ImportResult> => {
  const name = username.trim();
  if (!name) throw new Error('Enter a MyAnimeList username.');

  const malEntries: MalEntry[] = [];
  for (let offset = 0; offset < 20000; offset += 300) {
    onProgress?.(`Downloading MyAnimeList list (${malEntries.length} so far)...`);
    let page: any[];
    try {
      const response = await axios.get(
        `https://myanimelist.net/animelist/${encodeURIComponent(name)}/load.json`,
        { params: { offset, status: 7 }, timeout: 30000 },
      );
      page = response.data;
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 400 || status === 404)
        throw new Error(
          `No public list found for "${name}". Check the username and that the list is public, or use the export file instead.`,
        );
      throw new Error(
        `MyAnimeList refused the request (${status ?? error?.message}). Use the export file option instead.`,
      );
    }
    if (!Array.isArray(page))
      throw new Error('MyAnimeList returned something unexpected. Use the export file option instead.');
    for (const item of page)
      malEntries.push({
        malId: Number(item.anime_id),
        status: MAL_STATUS_BY_NUMBER[Number(item.status)] ?? 'PLANNING',
        progress: Number(item.num_watched_episodes) || 0,
        score: Number(item.score) || 0,
        title: item.anime_title ? String(item.anime_title) : undefined,
      });
    if (page.length < 300) break;
    await sleep(1500);
  }

  if (malEntries.length === 0)
    throw new Error(`"${name}"'s list is empty or private.`);
  return malToAniList(malEntries, 'mal-username', name, onProgress);
};

/* -------------------------------- export -------------------------------- */

const MAL_STATUS_NAME: Record<MediaListStatus, string> = {
  CURRENT: 'Watching',
  REPEATING: 'Watching',
  COMPLETED: 'Completed',
  PAUSED: 'On-Hold',
  DROPPED: 'Dropped',
  PLANNING: 'Plan to Watch',
};

const MAL_TYPE: Record<string, string> = {
  TV: 'TV',
  TV_SHORT: 'TV',
  MOVIE: 'Movie',
  SPECIAL: 'Special',
  OVA: 'OVA',
  ONA: 'ONA',
  MUSIC: 'Music',
};

const xmlEscape = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Hoshi backup: the whole local list as JSON (re-importable in Hoshi) */
export const exportLocalListJson = (): string => {
  const list = getLocalList();
  if (!list) throw new Error('There is no local list to export.');
  return JSON.stringify({ format: 'hoshi-local-list', version: 1, ...list }, null, 2);
};

/**
 * MyAnimeList export format (XML). MyAnimeList (Import list) and AniList
 * (Settings > Import) both accept it. Titles without a MAL id are skipped.
 */
export const exportLocalListMalXml = (): { xml: string; exported: number; skipped: string[] } => {
  const list = getLocalList();
  if (!list) throw new Error('There is no local list to export.');
  const entries = Object.values(list.entries);
  const skipped: string[] = [];
  const counts = { watching: 0, completed: 0, onhold: 0, dropped: 0, plantowatch: 0 };
  const items: string[] = [];

  entries.forEach((entry) => {
    const media = entry.media;
    const title = media.title?.romaji ?? media.title?.english ?? String(media.id);
    if (!media.idMal) {
      skipped.push(title);
      return;
    }
    const status = MAL_STATUS_NAME[entry.status] ?? 'Plan to Watch';
    if (status === 'Watching') counts.watching++;
    else if (status === 'Completed') counts.completed++;
    else if (status === 'On-Hold') counts.onhold++;
    else if (status === 'Dropped') counts.dropped++;
    else counts.plantowatch++;
    items.push(
      [
        '  <anime>',
        `    <series_animedb_id>${media.idMal}</series_animedb_id>`,
        `    <series_title><![CDATA[${title.replace(/]]>/g, ']]]]><![CDATA[>')}]]></series_title>`,
        `    <series_type>${MAL_TYPE[media.format ?? ''] ?? 'Unknown'}</series_type>`,
        `    <series_episodes>${media.episodes ?? 0}</series_episodes>`,
        `    <my_watched_episodes>${entry.progress ?? 0}</my_watched_episodes>`,
        `    <my_score>${Math.round(entry.score ?? 0)}</my_score>`,
        `    <my_status>${xmlEscape(status)}</my_status>`,
        `    <my_times_watched>${entry.status === 'REPEATING' ? 1 : 0}</my_times_watched>`,
        `    <my_rewatching>${entry.status === 'REPEATING' ? 1 : 0}</my_rewatching>`,
        '    <update_on_import>1</update_on_import>',
        '  </anime>',
      ].join('\n'),
    );
  });

  const xml = [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    '<myanimelist>',
    '  <myinfo>',
    '    <user_export_type>1</user_export_type>',
    `    <user_total_anime>${items.length}</user_total_anime>`,
    `    <user_total_watching>${counts.watching}</user_total_watching>`,
    `    <user_total_completed>${counts.completed}</user_total_completed>`,
    `    <user_total_onhold>${counts.onhold}</user_total_onhold>`,
    `    <user_total_dropped>${counts.dropped}</user_total_dropped>`,
    `    <user_total_plantowatch>${counts.plantowatch}</user_total_plantowatch>`,
    '  </myinfo>',
    ...items,
    '</myanimelist>',
    '',
  ].join('\n');

  return { xml, exported: items.length, skipped };
};

/** restores a Hoshi backup (.json) made with exportLocalListJson */
export const importFromHoshiBackup = (content: string): ImportResult => {
  let data: any;
  try {
    data = JSON.parse(content);
  } catch {
    throw new Error('This is not a valid Hoshi backup file.');
  }
  if (data?.format !== 'hoshi-local-list' || typeof data.entries !== 'object')
    throw new Error('This is not a Hoshi list backup (.json from "Export backup").');
  const { format, version, ...list } = data;
  saveLocalList({ ...(list as LocalList), importedAt: Date.now() });
  return { imported: Object.keys(list.entries ?? {}).length, skipped: 0, notes: [] };
};

/* --------------------------- edit from the app -------------------------- */

/** add an anime to the local list or change its status (e.g. Plan to Watch) */
export const setLocalStatus = (media: Media, status: MediaListStatus) => {
  if (!media?.id) return;
  const list: LocalList = getLocalList() ?? {
    source: 'anilist',
    importedAt: Date.now(),
    entries: {},
  };
  const key = String(media.id);
  const existing = list.entries[key];
  const { mediaListEntry, ...cleanMedia } = media as any;
  const progress =
    status === 'COMPLETED' && media.episodes ? media.episodes : existing?.progress ?? 0;
  list.entries[key] = {
    ...existing,
    status,
    progress,
    score: existing?.score ?? 0,
    updatedAt: Date.now(),
    media: existing?.media ?? cleanMedia,
  };
  saveLocalList(list);
  if (mirrorActive()) queueSave(media.id, { status, progress });
};

/** take an anime off the local list (watch history is kept) */
export const removeLocalEntry = (anilistId: number | null | undefined) => {
  if (!anilistId) return;
  const list = getLocalList();
  if (!list || !list.entries[String(anilistId)]) return;
  const { entryId } = list.entries[String(anilistId)];
  delete list.entries[String(anilistId)];
  if (mirrorActive()) queueDelete(anilistId, entryId);
  // eslint-disable-next-line global-require
  else require('./sync').rememberListRemoval(anilistId);
  saveLocalList(list);
};

/** set the score of a list entry (0 = no score); ignored if not on the list */
export const setLocalScore = (anilistId: number | null | undefined, score: number) => {
  if (!anilistId) return;
  const list = getLocalList();
  const entry = list?.entries[String(anilistId)];
  if (!list || !entry) return;
  entry.score = score;
  entry.updatedAt = Date.now();
  saveLocalList(list);
  if (mirrorActive()) queueSave(anilistId, { score });
};
