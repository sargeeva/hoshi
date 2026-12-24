import Store from 'electron-store';

import { ListAnimeData } from '../types/anilistAPITypes';
import { AnimeHistoryEntry, EpisodeHistoryEntry } from '../types/historyTypes';
import { hideHentai, showAdultContent } from './adultContent';
import { CARD_DATA, getViewerId } from './anilist/anilistApi';
import { getHistoryEntries } from './history';
import { getLocalList } from './localList';
import { makeRequest } from './requests';

/**
 * Numbers for the profile page. AniList counts the totals (all of the list,
 * wherever it was watched); the local copy of the list stands in when AniList
 * can't be reached. What was watched per day comes from Hoshi's own history.
 */

const STORE = new Store();

export interface ProfileStats {
  minutes: number;
  episodes: number;
  /** out of 10; 0 = nothing scored */
  meanScore: number;
  statuses: Record<string, number>;
  genres: { name: string; count: number; minutes: number }[];
  /** how many titles got each score, lowest first */
  scores: { label: string; count: number }[];
}

export interface Profile {
  name?: string;
  avatar?: string;
  banner?: string;
  url?: string;
  since?: number;
  stats: ProfileStats;
  favourites: ListAnimeData[];
  /** false: worked out from the local copy of the list */
  fromAniList: boolean;
}

const PROFILE_QUERY = `
  query($userId: Int) {
    User(id: $userId) {
      name
      avatar { large }
      bannerImage
      siteUrl
      createdAt
      mediaListOptions { scoreFormat }
      statistics {
        anime {
          meanScore
          minutesWatched
          episodesWatched
          statuses { status count }
          scores { score count }
          genres { genre count minutesWatched }
        }
      }
      favourites {
        anime(perPage: 25) { nodes { ${CARD_DATA} } }
      }
    }
  }
`;

/** one column per score; AniList counts them in the account's own rating system */
const scoreColumns = (format?: string) => {
  const labels =
    format === 'POINT_3'
      ? ['🙁', '😐', '🙂']
      : Array.from({ length: format === 'POINT_5' ? 5 : 10 }, (_, i) => `${i + 1}${format === 'POINT_5' ? '★' : ''}`);
  const step = format === 'POINT_100' || format === 'POINT_10_DECIMAL' ? 10 : 1;
  const columns = labels.map((label) => ({ label, count: 0 }));
  const add = (score: number, count: number) => {
    if (score > 0) columns[Math.min(columns.length, Math.ceil(score / step)) - 1].count += count;
  };
  return { columns, add };
};

const showGenre = (name: string) => name !== 'Hentai' || (showAdultContent() && !hideHentai());

const fromAniList = async (viewerId: number | null): Promise<Profile> => {
  const data = await makeRequest(
    'POST',
    'https://graphql.anilist.co',
    {
      Authorization: `Bearer ${STORE.get('access_token')}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    { query: PROFILE_QUERY, variables: { userId: viewerId ?? (await getViewerId()) } },
  );
  const user = data.data.User;
  const anime = user.statistics.anime;
  const scores = scoreColumns(user.mediaListOptions?.scoreFormat);
  (anime.scores ?? []).forEach(({ score, count }: any) => scores.add(score, count));
  return {
    name: user.name,
    avatar: user.avatar?.large,
    banner: user.bannerImage ?? undefined,
    url: user.siteUrl,
    since: user.createdAt ? new Date(user.createdAt * 1000).getFullYear() : undefined,
    stats: {
      minutes: anime.minutesWatched ?? 0,
      episodes: anime.episodesWatched ?? 0,
      meanScore: (anime.meanScore ?? 0) / 10,
      statuses: Object.fromEntries((anime.statuses ?? []).map(({ status, count }: any) => [status, count])),
      genres: (anime.genres ?? [])
        .map(({ genre, count, minutesWatched }: any) => ({ name: genre, count, minutes: minutesWatched }))
        .filter(({ name }: any) => showGenre(name))
        .sort((a: any, b: any) => b.minutes - a.minutes),
      scores: scores.columns,
    },
    favourites: (user.favourites?.anime?.nodes ?? []).map((media: any) => ({
      id: null,
      mediaId: null,
      progress: null,
      media,
    })),
    fromAniList: true,
  };
};

/** the same numbers from the list on this device */
export const localStats = (): ProfileStats => {
  const scores = scoreColumns();
  const stats: ProfileStats = { minutes: 0, episodes: 0, meanScore: 0, statuses: {}, genres: [], scores: scores.columns };
  const genres = new Map<string, { name: string; count: number; minutes: number }>();
  let scored = 0;
  let total = 0;
  Object.values(getLocalList()?.entries ?? {}).forEach((entry: any) => {
    const watched = (entry.progress ?? 0) + (entry.repeat ?? 0) * (entry.media?.episodes ?? 0);
    const minutes = watched * (entry.media?.duration ?? 0);
    stats.episodes += watched;
    stats.minutes += minutes;
    if (entry.status) stats.statuses[entry.status] = (stats.statuses[entry.status] ?? 0) + 1;
    if (entry.score > 0) {
      scores.add(entry.score, 1);
      scored += 1;
      total += entry.score;
    }
    if (watched)
      (entry.media?.genres ?? []).filter(showGenre).forEach((name: string) => {
        const genre = genres.get(name) ?? { name, count: 0, minutes: 0 };
        genre.count += 1;
        genre.minutes += minutes;
        genres.set(name, genre);
      });
  });
  stats.meanScore = scored ? total / scored : 0;
  stats.genres = [...genres.values()].sort((a, b) => b.minutes - a.minutes);
  return stats;
};

let last: Profile | null = null;
/** what the page showed last time, so it opens at once */
export const lastProfile = () => last;

export const loadProfile = async (viewerId: number | null): Promise<Profile> => {
  try {
    last = await fromAniList(viewerId);
    return last;
  } catch (error) {
    console.log('Profile: AniList did not answer', error);
    // older numbers from AniList are still better than none
    return last ?? { stats: localStats(), favourites: [], fromAniList: false };
  }
};

export interface WatchDay {
  date: Date;
  minutes: number;
  episodes: number;
}

/**
 * The last days in Hoshi, oldest first. An episode counts on the day it was
 * last watched, for as far as it was watched.
 */
export const watchDays = (count: number): WatchDay[] => {
  const days: WatchDay[] = [];
  const byDay = new Map<string, WatchDay>();
  const today = new Date();
  for (let back = count - 1; back >= 0; back--) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
    const day = { date, minutes: 0, episodes: 0 };
    days.push(day);
    byDay.set(date.toDateString(), day);
  }
  Object.values(getHistoryEntries()).forEach((entry) =>
    Object.values((entry as AnimeHistoryEntry)?.history ?? {}).forEach((episode: EpisodeHistoryEntry) => {
      const day = byDay.get(new Date(episode?.timestamp ?? 0).toDateString());
      const seconds = Math.min(episode?.time || 0, episode?.duration || Infinity);
      if (!day || seconds <= 0) return;
      day.minutes += seconds / 60;
      day.episodes += 1;
    }),
  );
  return days;
};
