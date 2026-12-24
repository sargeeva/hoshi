/**
 * A local copy of the signed-in user's AniList list (Settings > AniList >
 * "Keep a local copy of my AniList list").
 *
 * - Reads (lists page, Continue Watching, anime pages, player) use the copy,
 *   so nothing waits on AniList.
 * - Changes are saved to the copy at once and queued (the "outbox", kept on
 *   disk); the queue is sent to AniList in order, at AniList's pace, and
 *   retried when AniList is slow, down or offline.
 * - Changes made elsewhere (the AniList site, another app) are pulled: the
 *   recently updated entries on startup, on window focus and every few
 *   minutes; the whole list once a day; and a light check of which anime are
 *   still on the list (removals) on startup.
 * - Conflicts: a queued change of ours wins; otherwise the newer change wins.
 *
 * localList.ts stores the list in this copy while it's active, so the code
 * that already works with the signed-out local list works with this too.
 */
import Store from 'electron-store';

import { MediaListStatus } from '../types/anilistGraphQLTypes';
import { getOptions, makeRequest } from './requests';

const STORE = new Store();
// its own file: the main settings file is re-read on every setting lookup
const MIRROR = new Store({ name: 'anilist-mirror' });

export const MIRROR_SETTING_KEY = 'anilist_mirror';
export const MIRROR_STATUS_EVENT = 'mirror-status';

const GRAPH_QL_URL = 'https://graphql.anilist.co';
const DAY = 24 * 3600 * 1000;
const PULL_EVERY = 5 * 60 * 1000;
const FOCUS_PULL_GAP = 60 * 1000;

/* ------------------------------ the copy ------------------------------ */

export interface MirrorEntry {
  status: MediaListStatus;
  progress: number;
  score: number; // POINT_10, like the local list
  updatedAt: number; // ms
  entryId?: number; // AniList list entry id (needed to remove it)
  repeat?: number;
  media: any;
}

export interface MirrorList {
  source: 'anilist';
  viewerId: number;
  importedAt: number;
  entries: Record<string, MirrorEntry>;
}

interface MirrorMeta {
  viewerId: number;
  lastFull: number;
  lastPull: number; // ms: newest remote updatedAt seen
  lastCheck: number; // ms: when we last asked AniList
}

export type OutboxOp =
  | {
      kind: 'save';
      mediaId: number;
      status?: MediaListStatus;
      progress?: number;
      score?: number;
      queuedAt: number;
      tries?: number;
    }
  | { kind: 'delete'; mediaId: number; entryId?: number; queuedAt: number; tries?: number };

let cache: MirrorList | null | undefined;
let outboxCache: OutboxOp[] | undefined;

const HEAVY_MEDIA_KEYS = ['recommendations', 'relations', 'airingSchedule', 'characters', 'mediaListEntry'];
const slimMedia = (media: any) => {
  if (!media || typeof media !== 'object') return media;
  const slim = { ...media };
  HEAVY_MEDIA_KEYS.forEach((key) => delete slim[key]);
  return slim;
};

const readList = (): MirrorList | null => {
  if (cache === undefined) cache = (MIRROR.get('list', null) as MirrorList | null) ?? null;
  return cache;
};

const writeList = (list: MirrorList) => {
  cache = list;
  MIRROR.set('list', list);
};

const readMeta = (): MirrorMeta | null => (MIRROR.get('meta', null) as MirrorMeta | null) ?? null;
const writeMeta = (meta: MirrorMeta) => MIRROR.set('meta', meta);

export const getOutbox = (): OutboxOp[] => {
  if (!outboxCache) outboxCache = (MIRROR.get('outbox', []) as OutboxOp[]) ?? [];
  return outboxCache;
};
const writeOutbox = (ops: OutboxOp[]) => {
  outboxCache = ops;
  MIRROR.set('outbox', ops);
  emitStatus();
};

// the signed-in account (told by App on startup); until then, the copy's own
let knownViewer: number | null = null;
const viewerId = (): number | null => knownViewer ?? readList()?.viewerId ?? null;

/** the setting (on unless turned off) */
export const mirrorSetting = () => STORE.get(MIRROR_SETTING_KEY, true) !== false;

/** signed in, setting on, and a copy of this account's list exists */
export const mirrorActive = () => {
  if (STORE.get('logged') !== true || !mirrorSetting()) return false;
  const list = readList();
  return !!list && (!viewerId() || list.viewerId === viewerId());
};

/** the local (imported) list is in use: signed out, or the copy is active */
export const usesLocalList = () => STORE.get('logged') !== true || mirrorActive();

export const getMirrorList = () => readList();

/** saves the copy (localList.ts calls this while the copy is active) */
export const saveMirrorList = (list: { entries: Record<string, any> }) => {
  const current = readList();
  if (!current) return;
  writeList({ ...current, entries: list.entries });
};

/* ------------------------------ the queue ----------------------------- */

let flushTimer: ReturnType<typeof setTimeout> | null = null;
const scheduleFlush = (ms = 800) => {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushOutbox();
  }, ms);
};

/** queue a status / progress / score change (merged with a queued one for the same anime) */
export const queueSave = (
  mediaId: number,
  change: { status?: MediaListStatus; progress?: number; score?: number },
) => {
  if (!mediaId) return;
  const ops = getOutbox().filter((op) => !(op.kind === 'delete' && op.mediaId === mediaId));
  const existing = ops.find((op) => op.kind === 'save' && op.mediaId === mediaId) as
    | Extract<OutboxOp, { kind: 'save' }>
    | undefined;
  if (existing) Object.assign(existing, change, { queuedAt: Date.now(), tries: 0 });
  else ops.push({ kind: 'save', mediaId, ...change, queuedAt: Date.now() });
  writeOutbox([...ops]);
  scheduleFlush();
};

/** queue removing an anime from the list */
export const queueDelete = (mediaId: number, entryId?: number) => {
  if (!mediaId) return;
  const ops = getOutbox().filter((op) => op.mediaId !== mediaId);
  ops.push({ kind: 'delete', mediaId, entryId, queuedAt: Date.now() });
  writeOutbox(ops);
  scheduleFlush();
};

const authHeaders = () => ({
  Authorization: `Bearer ${STORE.get('access_token')}`,
  'Content-Type': 'application/json',
  Accept: 'application/json',
});

const gql = async (query: string, variables: any = {}) => {
  const data = await makeRequest('POST', GRAPH_QL_URL, authHeaders(), getOptions(query, variables));
  if (data?.errors?.length) {
    const error: any = new Error(data.errors[0].message);
    error.graphql = true;
    throw error;
  }
  return data?.data;
};

/** AniList said no (bad request): retrying won't help */
const isPermanent = (error: any) => {
  const status = error?.response?.status;
  return error?.graphql || (status >= 400 && status < 500 && status !== 408 && status !== 429);
};

let flushing = false;
let lastError = '';
let retryTimer: ReturnType<typeof setTimeout> | null = null;

const sendOne = async (op: OutboxOp) => {
  if (op.kind === 'save') {
    const vars: any = { mediaId: op.mediaId };
    const args = ['mediaId: $mediaId'];
    const defs = ['$mediaId: Int'];
    if (op.status) {
      vars.status = op.status;
      args.push('status: $status');
      defs.push('$status: MediaListStatus');
    }
    if (op.progress !== undefined) {
      vars.progress = op.progress;
      args.push('progress: $progress');
      defs.push('$progress: Int');
    }
    if (op.score !== undefined) {
      vars.scoreRaw = Math.round(op.score * 10);
      args.push('scoreRaw: $scoreRaw');
      defs.push('$scoreRaw: Int');
    }
    const data = await gql(
      `mutation(${defs.join(', ')}) { SaveMediaListEntry(${args.join(', ')}) { id status progress repeat updatedAt } }`,
      vars,
    );
    const saved = data?.SaveMediaListEntry;
    const list = readList();
    const entry = list?.entries[String(op.mediaId)];
    if (list && entry && saved) {
      // AniList may adjust it (e.g. Completed after the last episode)
      entry.entryId = saved.id;
      entry.status = saved.status;
      entry.progress = saved.progress ?? entry.progress;
      entry.repeat = saved.repeat ?? entry.repeat;
      writeList({ ...list });
      dispatch('list-changed', { mediaId: op.mediaId });
    }
    return;
  }
  let entryId = op.entryId;
  if (!entryId) {
    const id = viewerId();
    const data = await gql(`query($u: Int, $m: Int) { MediaList(userId: $u, mediaId: $m) { id } }`, {
      u: id,
      m: op.mediaId,
    }).catch((error) => {
      // already off the list
      if (error?.response?.status === 404 || /not found/i.test(String(error?.message))) return null;
      throw error;
    });
    entryId = data?.MediaList?.id;
    if (!entryId) return;
  }
  await gql(`mutation($id: Int) { DeleteMediaListEntry(id: $id) { deleted } }`, { id: entryId });
};

/** sends the queue in order; stops at the first change that can't go out yet */
export const flushOutbox = async () => {
  if (flushing || STORE.get('logged') !== true) return;
  flushing = true;
  try {
    while (getOutbox().length) {
      const op = getOutbox()[0];
      try {
        // eslint-disable-next-line no-await-in-loop
        await sendOne(op);
        lastError = '';
        writeOutbox(getOutbox().filter((o) => o !== op));
      } catch (error: any) {
        if (isPermanent(error) || (op.tries ?? 0) >= 20) {
          console.log('AniList refused a list change, dropping it:', op, error?.message);
          lastError = `AniList refused a change: ${error?.message ?? error}`;
          writeOutbox(getOutbox().filter((o) => o !== op));
          continue;
        }
        op.tries = (op.tries ?? 0) + 1;
        writeOutbox([...getOutbox()]);
        lastError = 'AniList is not reachable; changes will be sent later.';
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => flushOutbox(), Math.min(30000 * op.tries, 5 * 60 * 1000));
        break;
      }
    }
  } finally {
    flushing = false;
    emitStatus();
  }
};

/* ------------------------------ pulling ------------------------------- */

let mediaData = '';
const getMediaData = () => {
  if (!mediaData) {
    // eslint-disable-next-line global-require
    mediaData = require('./anilist/anilistApi').MEDIA_DATA;
  }
  return mediaData;
};

const ENTRY_FIELDS = () => `id status progress score(format: POINT_10) repeat updatedAt media { ${getMediaData()} }`;

const toEntry = (remote: any): MirrorEntry => ({
  status: remote.status,
  progress: remote.progress ?? 0,
  score: remote.score ?? 0,
  updatedAt: (remote.updatedAt ?? 0) * 1000 || Date.now(),
  entryId: remote.id,
  repeat: remote.repeat ?? 0,
  media: slimMedia(remote.media),
});

const dispatch = (name: string, detail: any = {}) => {
  try {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  } catch {
    /* not in a window */
  }
};

let syncing = false;
let lastPullAt = 0;

/** the whole list (first run, once a day, Sync now) */
const fullSync = async (id: number) => {
  const entries: Record<string, MirrorEntry> = {};
  let newest = 0;
  for (let chunk = 1; chunk < 50; chunk++) {
    // eslint-disable-next-line no-await-in-loop
    const data = await gql(
      `query($u: Int, $c: Int) { MediaListCollection(userId: $u, type: ANIME, chunk: $c, perChunk: 500) {
        hasNextChunk lists { isCustomList entries { ${ENTRY_FIELDS()} } } } }`,
      { u: id, c: chunk },
    );
    const collection = data?.MediaListCollection;
    (collection?.lists ?? [])
      .filter((l: any) => !l.isCustomList)
      .forEach((l: any) =>
        (l.entries ?? []).forEach((e: any) => {
          if (!e?.media?.id) return;
          entries[String(e.media.id)] = toEntry(e);
          newest = Math.max(newest, (e.updatedAt ?? 0) * 1000);
        }),
      );
    if (!collection?.hasNextChunk) break;
  }
  // queued changes of ours stay on top of what AniList had
  const prev = readList();
  getOutbox().forEach((op) => {
    const key = String(op.mediaId);
    if (op.kind === 'delete') delete entries[key];
    else if (prev?.entries[key]) entries[key] = { ...prev.entries[key], entryId: entries[key]?.entryId ?? prev.entries[key].entryId };
  });
  writeList({ source: 'anilist', viewerId: id, importedAt: Date.now(), entries });
  writeMeta({ viewerId: id, lastFull: Date.now(), lastPull: newest, lastCheck: Date.now() });
};

/** just what changed since the last pull: usually one small request */
const incrementalSync = async (id: number) => {
  const meta = readMeta();
  const list = readList();
  if (!meta || !list) return;
  const pending = new Set(getOutbox().map((op) => op.mediaId));
  let newest = meta.lastPull;
  let changed = false;
  for (let page = 1; page <= 10; page++) {
    // eslint-disable-next-line no-await-in-loop
    const data = await gql(
      `query($u: Int, $p: Int) { Page(page: $p, perPage: 50) { pageInfo { hasNextPage }
        mediaList(userId: $u, type: ANIME, sort: UPDATED_TIME_DESC) { ${ENTRY_FIELDS()} } } }`,
      { u: id, p: page },
    );
    const items: any[] = data?.Page?.mediaList ?? [];
    let reachedOld = false;
    items.forEach((remote) => {
      const updated = (remote.updatedAt ?? 0) * 1000;
      if (updated <= meta.lastPull) {
        reachedOld = true;
        return;
      }
      newest = Math.max(newest, updated);
      const mediaId = remote.media?.id;
      if (!mediaId || pending.has(mediaId)) return; // our queued change wins
      const local = list.entries[String(mediaId)];
      if (local && local.updatedAt > updated) return; // ours is newer
      list.entries[String(mediaId)] = toEntry(remote);
      changed = true;
    });
    if (reachedOld || !data?.Page?.pageInfo?.hasNextPage) break;
  }
  if (changed) writeList({ ...list });
  writeMeta({ ...meta, lastPull: newest, lastCheck: Date.now() });
  if (changed) dispatch('list-changed', {});
};

/** anime removed on the site: a light list of what's still on it */
const removalCheck = async (id: number) => {
  const data = await gql(
    `query($u: Int) { MediaListCollection(userId: $u, type: ANIME) { lists { isCustomList entries { mediaId } } } }`,
    { u: id },
  );
  const lists = data?.MediaListCollection?.lists;
  if (!Array.isArray(lists)) return;
  const onList = new Set<number>();
  lists.filter((l: any) => !l.isCustomList).forEach((l: any) => (l.entries ?? []).forEach((e: any) => onList.add(e.mediaId)));
  const list = readList();
  if (!list) return;
  const pending = new Set(getOutbox().map((op) => op.mediaId));
  let removed = false;
  Object.keys(list.entries).forEach((key) => {
    if (!onList.has(Number(key)) && !pending.has(Number(key))) {
      delete list.entries[key];
      removed = true;
    }
  });
  if (removed) {
    writeList({ ...list });
    dispatch('list-changed', {});
  }
};

/** gets the copy up to date; `full` forces the whole list */
export const syncMirror = async (options: { full?: boolean; removals?: boolean } = {}) => {
  const id = viewerId();
  if (!id || STORE.get('logged') !== true || !mirrorSetting() || syncing) return;
  syncing = true;
  emitStatus();
  const wasActive = mirrorActive();
  try {
    // send ours first, so a pull doesn't bring back what we just changed
    await flushOutbox();
    const meta = readMeta();
    const list = readList();
    if (options.full || !list || !meta || meta.viewerId !== id || list.viewerId !== id || Date.now() - meta.lastFull > DAY) {
      await fullSync(id);
    } else {
      await incrementalSync(id);
      if (options.removals) await removalCheck(id);
    }
    lastPullAt = Date.now();
    lastError = getOutbox().length ? lastError : '';
  } catch (error: any) {
    console.log('AniList list sync failed:', error?.message ?? error);
    lastError = `Could not update from AniList: ${error?.message ?? error}`;
  } finally {
    syncing = false;
    emitStatus();
  }
  // first copy made: everything switches over to it
  if (!wasActive && mirrorActive()) dispatch('mirror-ready', {});
};

/* ------------------------------ status -------------------------------- */

export interface MirrorStatus {
  active: boolean;
  syncing: boolean;
  pending: number;
  lastCheck: number | null;
  entries: number;
  error: string;
}

export const getMirrorStatus = (): MirrorStatus => ({
  active: mirrorActive(),
  syncing,
  pending: getOutbox().length,
  lastCheck: readMeta()?.lastCheck ?? null,
  entries: Object.keys(readList()?.entries ?? {}).length,
  error: lastError,
});

function emitStatus() {
  dispatch(MIRROR_STATUS_EVENT, getMirrorStatus());
}

/** forget the copy and the queue (setting turned off, or signed out) */
export const clearMirror = () => {
  cache = null;
  outboxCache = [];
  MIRROR.clear();
  emitStatus();
};

/* ------------------------------ running ------------------------------- */

let started = false;
/** called once the app knows who's signed in */
export const startListMirror = (id: number) => {
  knownViewer = id || null;
  if (started) return;
  started = true;
  // removals are checked on startup only (a bigger request)
  syncMirror({ removals: true });
  setInterval(() => syncMirror(), PULL_EVERY);
  const onBack = () => {
    if (Date.now() - lastPullAt > FOCUS_PULL_GAP) syncMirror();
  };
  window.addEventListener('focus', onBack);
  // phone: the app comes back to the foreground
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') onBack();
  });
  window.addEventListener('online', () => flushOutbox());
};
