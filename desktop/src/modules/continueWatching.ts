import { ListAnimeData } from '../types/anilistAPITypes';
import { getLastWatchedEpisode } from './history';

/**
 * What goes in Continue Watching, and in which order:
 *   1. what you've been watching, the latest first: played in Hoshi, or
 *      episodes marked on the list (watched somewhere else)
 *   2. what's marked Watching but hasn't been started yet
 *   3. paused shows that haven't been played
 * Left out:
 *   - finished shows (Completed, or every episode watched); watching one
 *     again makes it Rewatching, which brings it back
 *   - dropped shows
 *   - shows you haven't touched for months, whatever the list calls them
 */

const DAY = 24 * 60 * 60 * 1000;
const FORGOTTEN = 180 * DAY;

const statusOf = (item: ListAnimeData) => item.media.mediaListEntry?.status as string | undefined;

const progressOf = (item: ListAnimeData) =>
  item.media.mediaListEntry?.progress ?? item.progress ?? 0;

/** when an episode of it was last played in Hoshi, 0 = never */
export const lastWatched = (item: ListAnimeData) =>
  getLastWatchedEpisode((item.media.id ?? item.media.mediaListEntry?.id) as number)?.timestamp ?? 0;

const isFinished = (item: ListAnimeData) =>
  statusOf(item) === 'COMPLETED' ||
  (!!item.media.episodes && progressOf(item) >= item.media.episodes);

export const continueWatching = (items: ListAnimeData[]): ListAnimeData[] => {
  const now = Date.now();
  const rows = items
    .map((item) => {
      const watched = lastWatched(item);
      const changed = item.updatedAt ?? 0;
      return { item, watched, changed, touched: Math.max(watched, changed) };
    })
    .filter(({ item, touched }) => {
      if (isFinished(item) || statusOf(item) === 'DROPPED') return false;
      // no date known: can't tell, so it stays
      return !touched || now - touched < FORGOTTEN;
    })
    .map((row) => {
      const paused = statusOf(row.item) === 'PAUSED';
      // a list change only counts as watching once an episode is marked
      const active = !paused && progressOf(row.item) > 0 ? row.touched : row.watched;
      return { ...row, active, group: active ? 0 : paused ? 2 : 1 };
    });
  // equal ones keep the order they came in (latest list change first)
  return rows.sort((a, b) => a.group - b.group || b.active - a.active).map((row) => row.item);
};
