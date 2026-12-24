import axios from 'axios';
import Store from 'electron-store';

import { Media } from '../types/anilistGraphQLTypes';
import { getAvailableEpisodes } from './utils';

/**
 * Sub / dub episode counts shown on anime cards.
 *
 * The sub count is AniList's aired episodes; the dub count comes from
 * meguanime.com's public language-info endpoint ({ sub, dub }), checked
 * against AniList (see reconcile). If it fails, dub is unknown (hidden).
 *
 * Results are cached (memory + disk) for 12 hours, requests run at most 4
 * at a time, and cards only ask once they are on screen.
 */

export interface EpisodeCounts {
  sub: number | null;
  dub: number | null;
  /** total planned episodes (AniList), if known */
  total: number | null;
}

interface CachedCounts {
  sub: number | null;
  dub: number | null;
  at: number;
  ttl: number;
}

const STORE = new Store();
const STORE_KEY = 'episode_counts_cache';
const TTL_OK = 12 * 60 * 60 * 1000;
const TTL_FALLBACK = 60 * 60 * 1000;
const MAX_PARALLEL = 4;
const MAX_CACHED = 3000;

let cache: Record<string, CachedCounts> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const inFlight = new Map<number, Promise<CachedCounts>>();
const queue: (() => void)[] = [];
let running = 0;

const loadCache = () => {
  if (cache) return cache;
  try {
    cache = (STORE.get(STORE_KEY, {}) as Record<string, CachedCounts>) ?? {};
  } catch {
    cache = {};
  }
  return cache;
};

const saveCacheSoon = () => {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const data = loadCache();
    const keys = Object.keys(data);
    if (keys.length > MAX_CACHED) {
      keys
        .sort((a, b) => data[a].at - data[b].at)
        .slice(0, keys.length - MAX_CACHED)
        .forEach((k) => delete data[k]);
    }
    try {
      STORE.set(STORE_KEY, data);
    } catch {
      // cache is only an optimisation
    }
  }, 3000);
};

const runLimited = <T>(task: () => Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      task()
        .then(resolve, reject)
        .finally(() => {
          running--;
          const next = queue.shift();
          if (next) next();
        });
    };
    if (running < MAX_PARALLEL) start();
    else queue.push(start);
  });

const toCount = (value: any): number | null => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

const airedEpisodes = (media: Media): number | null => {
  // still airing but this copy of the data has no schedule: the planned
  // total is not the number aired, so it is unknown
  if (media.status === 'RELEASING' && !media.nextAiringEpisode && !media.airingSchedule?.edges?.length)
    return null;
  try {
    const aired = getAvailableEpisodes(media);
    return typeof aired === 'number' && aired > 0 ? aired : null;
  } catch {
    return null;
  }
};

const fetchCounts = async (media: Media): Promise<CachedCounts> => {
  const aired = airedEpisodes(media);
  try {
    const response = await axios.get('https://meguanime.com/api/langinfo', {
      params: { al: media.id },
      timeout: 8000,
    });
    const sub = toCount(response.data?.sub);
    const dub = toCount(response.data?.dub);
    if (sub || dub) return { sub, dub: dub || null, at: Date.now(), ttl: TTL_OK };
  } catch {
    // fall through to the AniList-only fallback
  }
  return { sub: aired, dub: null, at: Date.now(), ttl: TTL_FALLBACK };
};

/**
 * meguanime often matches the wrong show (a 3-episode OVA comes back as
 * 12, a 6-episode one as 102) or lags behind. AniList is what the episode
 * list uses, so the sub count comes from AniList whenever it is known, and
 * the dub count is only kept when meguanime's sub count agrees with
 * AniList (same total, or within 2 for a show that is still airing).
 */
const reconcile = (media: Media, hit: { sub: number | null; dub: number | null }): EpisodeCounts => {
  // meguanime has no real data for hentai: it matches them to unrelated
  // shows, and a 1-episode OVA easily "agrees" with some other 1-episode
  // dub. None of those dubs exist, so hentai never get a dub count.
  if (media.genres?.includes('Hentai')) hit = { sub: hit.sub, dub: null };
  const aired = airedEpisodes(media);
  const total = media.episodes ?? null;
  if (aired == null) {
    const plausible = (n: number | null) => n != null && (total == null || n <= total);
    return { sub: plausible(hit.sub) ? hit.sub : null, dub: plausible(hit.dub) ? hit.dub : null, total };
  }
  const airing = media.status === 'RELEASING' || media.nextAiringEpisode != null;
  const agrees = hit.sub != null && (airing ? Math.abs(hit.sub - aired) <= 2 : hit.sub === aired);
  const dub = agrees && hit.dub != null && hit.dub > 0 ? Math.min(hit.dub, aired) : null;
  return { sub: aired, dub, total };
};

/** cached counts right away (or null), without fetching */
export const getCachedEpisodeCounts = (media?: Media | null): EpisodeCounts | null => {
  if (!media?.id) return null;
  const hit = loadCache()[String(media.id)];
  if (!hit || Date.now() - hit.at > hit.ttl) return null;
  return reconcile(media, hit);
};

export const getEpisodeCounts = async (
  media?: Media | null,
): Promise<EpisodeCounts | null> => {
  if (!media?.id) return null;
  if (media.status === 'NOT_YET_RELEASED') return null;

  const cached = getCachedEpisodeCounts(media);
  if (cached) return cached;

  let pending = inFlight.get(media.id);
  if (!pending) {
    pending = runLimited(() => fetchCounts(media)).finally(() =>
      inFlight.delete(media.id as number),
    );
    inFlight.set(media.id, pending);
  }
  const result = await pending;
  loadCache()[String(media.id)] = result;
  saveCacheSoon();
  return reconcile(media, result);
};
