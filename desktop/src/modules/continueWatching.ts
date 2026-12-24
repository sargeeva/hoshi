import { ListAnimeData } from '../types/anilistAPITypes';
import { getLastWatchedEpisode } from './history';

/**
 * What goes in Continue Watching, and in which order:
 *   1. what you've watched, the latest first
 *   2. what's marked Watching but hasn't been played yet
 *   3. paused shows that haven't been played
 * Completed shows only count while you've watched them recently.
 */

const RECENT = 14 * 24 * 60 * 60 * 1000;

const statusOf = (item: ListAnimeData) => item.media.mediaListEntry?.status as string | undefined;

/** when an episode of it was last played in Hoshi, 0 = never */
export const lastWatched = (item: ListAnimeData) =>
  getLastWatchedEpisode((item.media.id ?? item.media.mediaListEntry?.id) as number)?.timestamp ?? 0;

export const continueWatching = (items: ListAnimeData[]): ListAnimeData[] => {
  const rows = items
    .map((item) => ({ item, watched: lastWatched(item) }))
    .filter(({ item, watched }) => statusOf(item) !== 'COMPLETED' || Date.now() - watched < RECENT);
  const group = (row: (typeof rows)[number]) => {
    if (row.watched) return 0;
    return statusOf(row.item) === 'PAUSED' ? 2 : 1;
  };
  // equal ones keep the order they came in (latest list change first)
  return rows.sort((a, b) => group(a) - group(b) || b.watched - a.watched).map((row) => row.item);
};
