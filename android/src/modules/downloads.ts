import Store from 'electron-store';
import toast from 'react-hot-toast';

import { ListAnimeData } from '../types/anilistAPITypes';
import { getDownloadFolder, getDownloadQuality, isDownloadsOn, setAnyDownloads } from './downloadSettings';
import { logError, withTimeout } from './errorLog';
import { getSourceFromProvider } from './providers/api';
import { ensureChosenSource, getSourceCategory, getSourceFlags, getSourceName } from './providers/custom';
import { fallbackOrder, matchIn } from './providers/fallback';
import { toWebVtt } from './subtitles';
import { titleText } from './titles';

/**
 * The download list: one episode at a time, from the chosen source or the
 * next one that has it (torrents and sites' own players can't be saved).
 * main/downloads does the saving. The list survives a restart.
 */

const STORE = new Store();
const QUEUE_KEY = 'downloads_queue';
export const DOWNLOADS_EVENT = 'downloads-changed';

export interface DownloadItem {
  id: string;
  media: any;
  title: string;
  episode: number;
  dubbed: boolean;
  state: 'waiting' | 'finding' | 'downloading' | 'failed';
  /** 0..1 */
  done: number;
  bytes: number;
  error?: string;
}
export interface DownloadedAnime {
  id: number;
  title: string;
  dubbed: boolean;
  folder: string;
  episodes: { episode: number; dubbed: boolean; size: number }[];
}

let queue: DownloadItem[] = [];
let library: DownloadedAnime[] = [];
let have = new Set<string>();
let working = false;

const ipc = () => {
  // eslint-disable-next-line global-require
  return require('electron').ipcRenderer;
};
const keyOf = (animeId: number, episode: number, dubbed: boolean) => `${animeId}-${episode}-${dubbed ? 'dub' : 'sub'}`;
const announce = () => window.dispatchEvent(new Event(DOWNLOADS_EVENT));
const save = () =>
  STORE.set(
    QUEUE_KEY,
    queue.map(({ id, media, title, episode, dubbed, state, error }) => ({
      id, media, title, episode, dubbed, error: error ?? null, state: state === 'failed' ? 'failed' : 'waiting',
    })),
  );

export const getDownloadQueue = () => queue;
export const getDownloads = () => library;
export const isDownloaded = (animeId: number, episode: number, dubbed: boolean) => have.has(keyOf(animeId, episode, dubbed));
export const getDownloadItem = (animeId: number, episode: number, dubbed: boolean) =>
  queue.find((item) => item.id === keyOf(animeId, episode, dubbed));

/** looks at what's in the folder now */
export const refreshDownloads = async () => {
  if (!isDownloadsOn()) return;
  try {
    library = await ipc().invoke('downloads-list', await getDownloadFolder());
  } catch (error) {
    logError('Reading the download folder failed', error);
    return;
  }
  have = new Set(library.flatMap((a) => a.episodes.map((e) => keyOf(a.id, e.episode, e.dubbed))));
  setAnyDownloads(have.size > 0);
  announce();
};

const heightOf = (quality?: string) => Number(/(\d{3,4})/.exec(quality ?? '')?.[1]) || 0;

/** of several files of one episode: the best within the chosen quality */
const pickStream = (sources: any[], maxHeight: number) => {
  const known = sources.filter((s) => heightOf(s.quality));
  if (!known.length) return sources[0];
  const sorted = [...known].sort((a, b) => heightOf(b.quality) - heightOf(a.quality));
  if (!maxHeight) return sorted[0];
  return sorted.find((s) => heightOf(s.quality) <= maxHeight) ?? sorted[sorted.length - 1];
};

const readSubtitles = async (tracks: { url: string; lang: string }[] = []) => {
  const read = await Promise.all(
    tracks.slice(0, 40).map(async ({ url, lang }) => {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
        if (!response.ok) return null;
        const vtt = toWebVtt(await response.text());
        return vtt.includes('-->') ? { lang: String(lang ?? 'Unknown'), vtt } : null;
      } catch {
        return null;
      }
    }),
  );
  return read.filter(Boolean) as { lang: string; vtt: string }[];
};

/** where to download from: the chosen source first */
const sourcesToTry = () => {
  const chosen = STORE.get('source_flag') as string;
  const category = getSourceCategory(chosen);
  return category === 'native' || category === 'hybrid'
    ? [chosen, ...fallbackOrder(chosen)]
    : [...getSourceFlags('native'), ...getSourceFlags('hybrid')];
};

const change = (item: DownloadItem, values: Partial<DownloadItem>) => {
  Object.assign(item, values);
  announce();
};

const run = async (item: DownloadItem): Promise<void> => {
  const gone = () => !queue.includes(item);
  const flags = sourcesToTry();
  if (!flags.length) throw new Error('No source can be downloaded from. Torrents and embedded players are left out.');
  const data = { id: null, mediaId: null, progress: null, media: item.media } as unknown as ListAnimeData;
  let problem = '';
  for (const flag of flags) {
    if (gone()) return;
    try {
      change(item, { state: 'finding', done: 0, bytes: 0 });
      // eslint-disable-next-line no-await-in-loop
      const id = await withTimeout(matchIn(flag, data, item.episode, item.dubbed), 20000, 'Matching');
      if (!id) continue;
      // eslint-disable-next-line no-await-in-loop
      const video: any = await withTimeout(getSourceFromProvider(id, item.episode, flag, item.dubbed), 35000, 'Finding a stream');
      if (!video?.sources?.length) continue;
      const stream = pickStream(video.sources, getDownloadQuality());
      // eslint-disable-next-line no-await-in-loop
      const subtitles = await readSubtitles(video.subtitles);
      // eslint-disable-next-line no-await-in-loop
      const root = await getDownloadFolder();
      if (gone()) return;
      change(item, { state: 'downloading' });
      // eslint-disable-next-line no-await-in-loop
      const result = await ipc().invoke('download-save', {
        id: item.id,
        root,
        anime: { id: item.media.id, title: item.title },
        episode: item.episode,
        dubbed: item.dubbed,
        maxHeight: getDownloadQuality(),
        stream: { url: stream.url, isM3U8: !!stream.isM3U8, xorSegments: !!stream.xorSegments },
        subtitles,
      });
      if (result.ok || result.cancelled) return;
      problem = result.final ? result.error : `${getSourceName(flag)}: ${result.error}`;
      if (result.final) break;
    } catch (error: any) {
      problem = `${getSourceName(flag)}: ${error?.message ?? error}`;
      logError(`Downloading from ${getSourceName(flag)} failed`, error);
    }
  }
  throw new Error(problem || `No source has a ${item.dubbed ? 'dubbed' : 'subbed'} stream that can be downloaded`);
};

const work = async () => {
  if (working) return;
  working = true;
  let finished = 0;
  let last: DownloadItem | undefined;
  try {
    for (;;) {
      const item = isDownloadsOn() ? queue.find((i) => i.state === 'waiting') : undefined;
      if (!item) break;
      try {
        // eslint-disable-next-line no-await-in-loop
        await run(item);
        if (queue.includes(item)) {
          queue = queue.filter((i) => i !== item);
          finished += 1;
          last = item;
        }
        // eslint-disable-next-line no-await-in-loop
        await refreshDownloads();
      } catch (error: any) {
        if (queue.includes(item)) {
          change(item, { state: 'failed', error: error?.message ?? String(error) });
          toast.error(`Couldn't download episode ${item.episode} of ${item.title}`, { id: 'download-failed' });
        }
      }
      save();
      announce();
    }
  } finally {
    working = false;
  }
  if (finished && last)
    toast.success(finished === 1 ? `Downloaded episode ${last.episode} of ${last.title}` : `${finished} episodes downloaded`, {
      id: 'download-done',
    });
};

/** what finding the show on a source needs, and no more */
const smallMedia = (media: any) => ({
  id: media.id,
  idMal: media.idMal,
  title: media.title,
  synonyms: media.synonyms,
  startDate: media.startDate,
  format: media.format,
  episodes: media.episodes,
  status: media.status,
  coverImage: media.coverImage,
});

export const downloadEpisodes = (media: any, episodes: number[], dubbed: boolean) => {
  const wanted = episodes.filter((episode) => !isDownloaded(media.id, episode, dubbed));
  const ids = new Set(wanted.map((episode) => keyOf(media.id, episode, dubbed)));
  // a failed one gets another go
  queue = queue.filter((item) => item.state !== 'failed' || !ids.has(item.id));
  wanted.forEach((episode) => {
    const id = keyOf(media.id, episode, dubbed);
    if (queue.some((item) => item.id === id)) return;
    const title = titleText(media.title) || `Anime ${media.id}`;
    queue.push({ id, media: smallMedia(media), title, episode, dubbed, state: 'waiting', done: 0, bytes: 0 });
  });
  save();
  announce();
  work();
};

/** one, a whole anime's, or all of them */
export const cancelDownloads = (which: (item: DownloadItem) => boolean) => {
  const leaving = queue.filter(which);
  if (!leaving.length) return;
  queue = queue.filter((item) => !leaving.includes(item));
  leaving.forEach((item) => item.state === 'downloading' && ipc().invoke('download-cancel', item.id));
  save();
  announce();
};

export const retryDownload = (item: DownloadItem) => {
  change(item, { state: 'waiting', error: undefined });
  save();
  work();
};

let started = false;
/** at launch and when it's turned on: goes on where it left off */
export const startDownloads = () => {
  if (!isDownloadsOn()) return;
  if (!started) {
    started = true;
    ipc().on('download-progress', (_event: unknown, { id, done, bytes }: { id: string; done: number; bytes: number }) => {
      const item = queue.find((i) => i.id === id);
      if (item) change(item, { done, bytes });
    });
    queue = ((STORE.get(QUEUE_KEY, []) as DownloadItem[]) ?? []).map((item) => ({
      ...item,
      error: item.error ?? undefined,
      done: 0,
      bytes: 0,
    }));
  }
  refreshDownloads().then(work);
};

/** turned off: nothing goes on in the background, and Local is no longer a source */
export const stopDownloads = () => {
  cancelDownloads(() => true);
  ensureChosenSource();
  announce();
};

export const openDownloadFolder = async (animeId?: number, dubbed?: boolean) =>
  ipc().invoke('downloads-open-folder', await getDownloadFolder(), animeId, dubbed);
