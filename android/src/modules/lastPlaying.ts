import Store from 'electron-store';

import { ListAnimeData } from '../types/anilistAPITypes';
import { isHentai, isHiddenMedia } from './adultContent';
import { getAnimeHistory, setAnimeHistory } from './history';
import type { TorrentChoice } from './providers/torrent';

/**
 * What the player had open when Hoshi was closed, to open it again (paused)
 * at the next start (Settings > Playback). Kept in localStorage, not in the
 * settings: it changes every few seconds, belongs to this device only, and
 * the settings file holds the whole history and is slow to write.
 */
export interface LastPlaying {
  animeId: number;
  episode: number;
  /** the source it was playing on */
  flag: string;
  torrent?: TorrentChoice | null;
  mini: boolean;
  time?: number;
  duration?: number;
  at: number;
}

const STORE = new Store();
const REOPEN_KEY = 'reopen_last';
const PLAYING_KEY = 'last-playing';
const ANIME_KEY = 'last-playing-anime';

export const isReopenOn = (): boolean => STORE.get(REOPEN_KEY, false) === true;
export const setReopenOn = (on: boolean) => STORE.set(REOPEN_KEY, on);

let savedAnime: ListAnimeData['media'] | null = null;

export const rememberPlaying = (anime: ListAnimeData, state: Omit<LastPlaying, 'animeId' | 'at'>) => {
  const { media } = anime;
  if (!media?.id || isHentai(media)) return;
  try {
    if (savedAnime !== media) {
      localStorage.setItem(ANIME_KEY, JSON.stringify(anime));
      savedAnime = media;
    }
    localStorage.setItem(PLAYING_KEY, JSON.stringify({ ...state, animeId: media.id, at: Date.now() }));
  } catch (error) {
    console.log('Remembering what is playing failed:', error);
  }
};

/** the player was closed: nothing to open next time */
export const forgetPlaying = () => {
  savedAnime = null;
  localStorage.removeItem(PLAYING_KEY);
  localStorage.removeItem(ANIME_KEY);
};

/** at the start: what was open last time, with its position back in the history */
export const takeLastPlaying = (): { anime: ListAnimeData; last: LastPlaying } | null => {
  try {
    const last: LastPlaying | null = JSON.parse(localStorage.getItem(PLAYING_KEY) ?? 'null');
    const anime: ListAnimeData | null = JSON.parse(localStorage.getItem(ANIME_KEY) ?? 'null');
    if (!last || !anime || anime.media?.id !== last.animeId || !(last.episode > 0)) return null;
    if (!isReopenOn() || isHiddenMedia(anime.media)) {
      forgetPlaying();
      return null;
    }
    // closed in the middle of it: the history only has the last pause
    const entry = getAnimeHistory(last.animeId);
    const saved = entry?.history[last.episode];
    if (entry && saved && last.time && last.at > (saved.timestamp ?? 0)) {
      entry.history[last.episode] = { ...saved, time: last.time, duration: last.duration ?? saved.duration };
      setAnimeHistory(entry);
    } else if (!saved && last.time) {
      setAnimeHistory({
        ...(entry ?? { data: anime }),
        history: {
          ...(entry?.history ?? {}),
          [last.episode]: { time: last.time, timestamp: last.at, duration: last.duration, data: undefined as any },
        },
      });
    }
    return { anime, last };
  } catch (error) {
    console.log('Opening the last anime failed:', error);
    return null;
  }
};
