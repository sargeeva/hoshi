import Store from 'electron-store';

import { ListAnimeData } from '../../types/anilistAPITypes';
import { logError, withTimeout } from '../errorLog';
import { getProviderSearchMatch, setProviderSearchMatch } from '../storeVariables';
import { getSourceFromProvider, searchAutomaticMatchInProvider } from './api';
import { getSourceCategory, getSourceFlags, getSourceName } from './custom';

/**
 * Automatic source fallback and source health checks.
 *
 * When the chosen source can't play an episode (no match, no stream, or a
 * stream that dies), the next source is tried: the rest of the same
 * category first (Native or Hybrid), then the other one. Embedded sources
 * are never tried, since there's no way to tell whether they work.
 */

const STORE = new Store();

export const AUTO_FALLBACK_KEY = 'auto_source_fallback';
export const isAutoFallbackEnabled = () => STORE.get(AUTO_FALLBACK_KEY, true) !== false;

const hasStream = (video: any) => !!video && (video.sources?.length > 0 || !!video.embed);

/** sources to try after `flag`, best first */
export const fallbackOrder = (flag: string): string[] => {
  const category = getSourceCategory(flag);
  const native = getSourceFlags('native');
  const hybrid = getSourceFlags('hybrid');
  // not downloaded: any of the others
  if (category === 'local') return [...native, ...hybrid];
  // embeds can't be checked; torrents are only used when picked
  if (category !== 'native' && category !== 'hybrid') return [];
  const same = category === 'hybrid' ? hybrid : native;
  const other = category === 'hybrid' ? native : hybrid;
  const index = same.indexOf(flag);
  const rotated = index < 0 ? same : [...same.slice(index + 1), ...same.slice(0, index)];
  return [...rotated, ...other].filter((f) => f !== flag);
};

/** the source's id for this anime (saved match, or a new automatic match) */
export const matchIn = async (
  flag: string,
  listAnimeData: ListAnimeData,
  episode: number,
  dubbed: boolean = STORE.get('dubbed') as boolean,
): Promise<string | null> => {
  const anilistId = listAnimeData.media.id!;
  const cached = getProviderSearchMatch(anilistId, flag as any, dubbed);
  if (cached?.id) return String(cached.id);
  const match = await searchAutomaticMatchInProvider(listAnimeData, episode, flag, dubbed);
  if (!match?.id) return null;
  setProviderSearchMatch(anilistId, flag as any, dubbed, match);
  return String(match.id);
};

const streamTimeout = (flag: string) =>
  getSourceCategory(flag) === 'hybrid' ? 30000 : 20000;

/* ---------------- health ---------------- */

const HEALTH_TTL = 10 * 60 * 1000;
const health = new Map<string, { ok: boolean; at: number }>();
const healthKey = (anilistId: number, episode: number, flag: string) =>
  `${anilistId}-${episode}-${STORE.get('dubbed') ? 'dub' : 'sub'}-${flag}`;

/** true / false once checked (or played) recently, undefined otherwise */
export const getSourceHealth = (anilistId: number, episode: number, flag: string) => {
  // (a download can finish any moment)
  if (getSourceCategory(flag) === 'local') return undefined;
  const entry = health.get(healthKey(anilistId, episode, flag));
  return entry && Date.now() - entry.at < HEALTH_TTL ? entry.ok : undefined;
};

export const setSourceHealth = (anilistId: number, episode: number, flag: string, ok: boolean) =>
  health.set(healthKey(anilistId, episode, flag), { ok, at: Date.now() });

const running = new Map<string, Promise<boolean>>();

/** finds out whether a source has a stream for this episode */
export const checkSourceHealth = (
  listAnimeData: ListAnimeData,
  episode: number,
  flag: string,
): Promise<boolean> => {
  const anilistId = listAnimeData.media.id!;
  const known = getSourceHealth(anilistId, episode, flag);
  if (known !== undefined) return Promise.resolve(known);
  const key = healthKey(anilistId, episode, flag);
  const pending = running.get(key);
  if (pending) return pending;
  const check = (async () => {
    let ok = false;
    try {
      const id = await withTimeout(matchIn(flag, listAnimeData, episode), 15000, 'Matching');
      if (id) {
        const video = await withTimeout(
          getSourceFromProvider(id, episode, flag),
          15000,
          'Finding a stream',
        );
        ok = hasStream(video);
      }
    } catch {
      ok = false;
    }
    setSourceHealth(anilistId, episode, flag, ok);
    running.delete(key);
    return ok;
  })();
  running.set(key, check);
  return check;
};

/**
 * Checks every native source (a few at a time). Hybrid sources would each
 * need a hidden browser window, so they aren't checked.
 */
export const checkNativeSources = async (
  listAnimeData: ListAnimeData,
  episode: number,
  onResult: (flag: string, ok: boolean) => void,
) => {
  const queue = [...getSourceFlags('native')];
  const worker = async () => {
    while (queue.length) {
      const flag = queue.shift()!;
      // eslint-disable-next-line no-await-in-loop
      const ok = await checkSourceHealth(listAnimeData, episode, flag);
      onResult(flag, ok);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
};

/* ---------------- fallback ---------------- */

export interface FoundSource {
  flag: string;
  providerAnimeId: string;
  video: any;
}

/**
 * Tries the sources after the failed one(s) in turn. Returns the first that
 * has a stream, or null when none does (or `isCancelled` says to stop).
 */
export const findFallbackSource = async (options: {
  listAnimeData: ListAnimeData;
  episode: number;
  /** sources that already failed for this episode */
  failed: string[];
  isCancelled?: () => boolean;
  onTry?: (flag: string, previous: string) => void;
}): Promise<FoundSource | null> => {
  const { listAnimeData, episode, failed, isCancelled = () => false, onTry } = options;
  const anilistId = listAnimeData.media.id!;
  failed.forEach((flag) => setSourceHealth(anilistId, episode, flag, false));
  let previous = failed[failed.length - 1];
  // always ordered from the source the user chose, even when an earlier
  // fallback is the one that just failed
  const chosen = STORE.get('source_flag') as string;
  for (const flag of [chosen, ...fallbackOrder(chosen)]) {
    if (isCancelled()) return null;
    if (failed.includes(flag)) continue;
    if (getSourceHealth(anilistId, episode, flag) === false) continue;
    onTry?.(flag, previous);
    try {
      // eslint-disable-next-line no-await-in-loop
      const id = await withTimeout(matchIn(flag, listAnimeData, episode), 15000, 'Matching');
      if (id) {
        // eslint-disable-next-line no-await-in-loop
        const video = await withTimeout(
          getSourceFromProvider(id, episode, flag),
          streamTimeout(flag),
          'Finding a stream',
        );
        if (hasStream(video)) {
          setSourceHealth(anilistId, episode, flag, true);
          if (isCancelled()) return null;
          return { flag, providerAnimeId: id, video };
        }
      }
    } catch (error) {
      logError(`Fallback: ${getSourceName(flag)} failed`, error);
    }
    setSourceHealth(anilistId, episode, flag, false);
    previous = flag;
  }
  return null;
};

/** "X didn't work, trying Y..." on the loading screen */
export const announceFallback = (flag: string, previous: string) =>
  window.dispatchEvent(
    new CustomEvent('stream-status', {
      detail: `${getSourceName(previous)} didn't work, trying ${getSourceName(flag)}...`,
    }),
  );

/** whether any source is left to try after these failed */
export const hasFallbackLeft = (failed: string[]) => {
  if (!isAutoFallbackEnabled()) return false;
  const chosen = STORE.get('source_flag') as string;
  return [chosen, ...fallbackOrder(chosen)].some((flag) => !failed.includes(flag));
};
