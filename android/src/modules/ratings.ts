import Store from 'electron-store';

import { Media } from '../types/anilistGraphQLTypes';
import { getLocalList, setLocalScore } from './localList';

/**
 * Local ratings (1-10, half steps allowed). Stored on their own so any anime
 * can be rated, on the list or not; scores from the imported list count too.
 * Ratings of 8+ seed the Recommended page, 4 and below push similar titles out.
 */

export interface Rating {
  score: number;
  at: number;
  media: Media;
}

const STORE = new Store();
const STORE_KEY = 'ratings';
const HEAVY_MEDIA_KEYS = ['recommendations', 'relations', 'airingSchedule', 'characters'];

const slim = (media: Media): Media => {
  const copy: any = { ...media };
  HEAVY_MEDIA_KEYS.forEach((key) => delete copy[key]);
  delete copy.mediaListEntry;
  return copy;
};

const readRatings = (): Record<string, Rating> =>
  (STORE.get(STORE_KEY, {}) as Record<string, Rating>) ?? {};

/** the user's score for an anime (rating, else imported list score), or null */
export const getRating = (anilistId?: number | null): number | null => {
  if (!anilistId) return null;
  const own = readRatings()[String(anilistId)];
  if (own?.score) return own.score;
  const listScore = getLocalList()?.entries[String(anilistId)]?.score;
  return listScore && listScore > 0 ? listScore : null;
};

/** set (1-10) or clear (null) the user's score; also updates the list entry */
export const setRating = (media: Media, score: number | null) => {
  if (!media?.id) return;
  const ratings = readRatings();
  const key = String(media.id);
  if (score === null) {
    delete ratings[key];
    // eslint-disable-next-line global-require
    require('./sync').rememberRatingRemoval(key);
  }
  else ratings[key] = { score: Math.min(10, Math.max(0.5, score)), at: Date.now(), media: slim(media) };
  STORE.set(STORE_KEY, ratings);
  setLocalScore(media.id, score ?? 0);
};

/** every rated anime (own ratings win over imported list scores) */
export const getAllRatings = (): Rating[] => {
  const result = new Map<number, Rating>();
  const list = getLocalList();
  Object.values(list?.entries ?? {}).forEach((entry) => {
    if (entry.score > 0 && entry.media?.id)
      result.set(entry.media.id, { score: entry.score, at: entry.updatedAt, media: entry.media });
  });
  Object.values(readRatings()).forEach((rating) => {
    if (rating?.media?.id) result.set(rating.media.id, rating);
  });
  return [...result.values()];
};
