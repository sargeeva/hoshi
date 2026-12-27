import Store from 'electron-store';

import { ListAnimeData } from '../types/anilistAPITypes';
import { logInfo, withTimeout } from './errorLog';
import { getSourceFromProvider } from './providers/api';
import { getSourceCategory } from './providers/custom';
import { matchIn } from './providers/fallback';
import { findShared, FPS, Match, Print, slicePrint } from './soundMatch';
import { Heard, isResting, Listener, Stream } from './soundPrint';

/**
 * Finds intros and outros nobody has timed (Settings > Experiments, off by
 * default, PC only): an opening or ending sounds the same in every episode,
 * so the beginning and end of this one are compared with the next one's. A
 * song that was found is kept: later episodes only have to be searched for it.
 */

const STORE = new Store();
const ON_KEY = 'experiment_intro_finder';
// its own file: the main settings file is re-read on every setting lookup
let kept: Store | null = null;
const keep = () => {
  kept ??= new Store({ name: 'intros' });
  return kept;
};

export const canFindIntros = () => (process as any).platform !== 'android';
export const isIntroFinderOn = () => canFindIntros() && STORE.get(ON_KEY, false) === true;
export const setIntroFinderOn = (on: boolean) => STORE.set(ON_KEY, on);

export type Part = 'op' | 'ed';
export interface Found {
  start: number;
  end: number;
}
type Parts = Partial<Record<Part, Found | null>>;

/** where they're looked for: this much at the start and at the end */
const HEAD = 390;
const TAIL = 300;
/** how long a song is, in seconds */
const SHORTEST = 40;
const LONGEST = 160;
const SHOWS_KEPT = 200;
const SONGS_KEPT = 4;

interface Song {
  bits: string;
  quiet: string;
}
interface Show {
  at: number;
  songs: Record<Part, Song[]>;
  /** null = it was looked for and isn't there */
  episodes: Record<string, { duration: number } & Parts>;
}

const pack = (bytes: Uint8Array) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(text);
};
const unpack = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const toSong = (print: Print): Song => ({ bits: pack(new Uint8Array(print.bits.buffer)), quiet: pack(print.quiet) });
const toPrint = (song: Song): Print => ({ bits: new Uint32Array(unpack(song.bits).buffer), quiet: unpack(song.quiet) });

const readShow = (id: number): Show => {
  const show = (keep().get('shows', {}) as Record<string, Show>)[id];
  return show ?? { at: 0, songs: { op: [], ed: [] }, episodes: {} };
};
const saveShow = (id: number, change: (show: Show) => void) => {
  const shows = keep().get('shows', {}) as Record<string, Show>;
  const show = shows[id] ?? { at: 0, songs: { op: [], ed: [] }, episodes: {} };
  change(show);
  show.at = Date.now();
  shows[id] = show;
  const ids = Object.keys(shows).sort((a, b) => shows[b].at - shows[a].at);
  ids.slice(SHOWS_KEPT).forEach((old) => delete shows[old]);
  keep().set('shows', shows);
};

/** (the same length: the same cut, so the same times) */
const savedFor = (show: Show, episode: number, duration: number): Parts => {
  const saved = show.episodes[episode];
  return saved && Math.abs(saved.duration - duration) < 1 ? saved : {};
};

const SONG = 89.7;
const timed = (heard: Heard, from: number, length: number): Found => {
  const start = Math.max(0, heard.at + from / FPS);
  const seconds = length / FPS;
  // songs fade out, and silence can't be compared: nearly all of them are a minute and a half
  return { start, end: start + (seconds > 82 && seconds < SONG ? SONG : seconds) };
};

/** one of the songs already known, if it's in there whole */
const findSong = async (heard: Heard, songs: Print[]): Promise<Match | null> => {
  for (const song of songs) {
    const length = song.bits.length / FPS;
    // eslint-disable-next-line no-await-in-loop
    const match = await findShared(heard.print, song, length * 0.7, length + 1);
    if (match) return match;
  }
  return null;
};

export interface Search {
  data: ListAnimeData;
  episode: number;
  /** the last one that's out */
  released: number;
  duration: number;
  stream: Stream;
  flag: string;
  dubbed: boolean;
  /** what isn't known yet */
  missing: Part[];
  isCancelled: () => boolean;
  onFound: (part: Part, found: Found) => void;
}

const search = async ({ data, episode, released, duration, stream, flag, dubbed, missing, isCancelled, onFound }: Search) => {
  const id = data.media.id!;
  const saved = savedFor(readShow(id), episode, duration);
  const left = missing.filter((part) => {
    if (saved[part]) onFound(part, saved[part]!);
    return saved[part] === undefined;
  });
  // (shorts have no room for them, and films nothing to compare with)
  if (!left.length || duration < 600 || released < 2 || isResting(stream.url)) return;

  const open: Listener[] = [];
  const watch = window.setInterval(() => {
    if (isCancelled()) open.forEach((listener) => listener.close());
  }, 500);
  const stopped = () => {
    if (isCancelled()) throw new Error('stopped');
  };
  const listenTo = (target: Stream) => {
    const listener = new Listener(target, dubbed);
    open.push(listener);
    return listener;
  };
  const hear = (listener: Listener, part: Part, length: number, enough: (heard: Heard) => Promise<boolean> | boolean) =>
    part === 'op' ? listener.listen(0, HEAD, enough) : listener.listen(Math.max(0, length - TAIL), length, enough);

  /** the same show's other episodes on this source, looked up once */
  const others = new Map<number, Promise<Listener | null>>();
  const openOther = (other: number) => {
    if (!others.has(other)) {
      const find = async () => {
        const show = await withTimeout(matchIn(flag, data, other, dubbed), 20000, 'Matching');
        stopped();
        if (!show) return null;
        const video: any = await withTimeout(getSourceFromProvider(show, other, flag, dubbed), 35000, 'Finding a stream');
        stopped();
        return video?.sources?.length ? listenTo(video.sources[0]) : null;
      };
      const looking = find();
      looking.catch(() => {}); // whoever waits for it hears about it
      others.set(other, looking);
    }
    return others.get(other)!;
  };
  // the next episode, or the one before
  const neighbours = [episode + 1, episode - 1].filter((other) => other >= 1 && other <= released);
  const settle = (part: Part, found: Found | null) =>
    saveShow(id, (show) => {
      show.episodes[episode] = { ...savedFor(show, episode, duration), duration, [part]: found };
    });

  /** a match that stops where the sound heard so far does may go on */
  const isWhole = (at: number, length: number, print: Print) => at + length < print.bits.length - 5 * FPS;

  const findPart = async (own: Listener, part: Part): Promise<Found | null> => {
    const songs = readShow(id).songs[part].map(toPrint);
    // looked up while this one is being listened to
    if (!songs.length) openOther(neighbours[0]);
    let known: Match | null = null;
    const mine = await hear(own, part, duration, async (soFar) => {
      if (songs.length) known = await findSong(soFar, songs);
      return !!known && isWhole(known.a, known.length, soFar.print);
    });
    stopped();
    if (songs.length) known = await findSong(mine, songs);
    if (known) return timed(mine, (known as Match).a, (known as Match).length);

    for (const other of neighbours) {
      // eslint-disable-next-line no-await-in-loop
      const theirs = await openOther(other);
      if (!theirs) continue;
      // eslint-disable-next-line no-await-in-loop
      const length = part === 'ed' ? await theirs.duration() : 0;
      let shared: Match | null = null;
      const compare = (sound: Heard) => findShared(mine.print, sound.print, SHORTEST, Infinity);
      // eslint-disable-next-line no-await-in-loop
      const sound = await hear(theirs, part, length, async (soFar) => {
        shared = await compare(soFar);
        return !!shared && isWhole(shared.b, shared.length, soFar.print);
      });
      stopped();
      // eslint-disable-next-line no-await-in-loop
      shared = await compare(sound);
      // the source gave the same video for both: this says nothing
      if (shared && shared.length > LONGEST * FPS) throw new Error('both episodes are the same video');
      if (shared) {
        const { a, b, length: size } = shared;
        const alsoFound = timed(sound, b, size);
        // eslint-disable-next-line no-await-in-loop
        const theirLength = await theirs.duration();
        saveShow(id, (show) => {
          show.songs[part] = [toSong(slicePrint(mine.print, a, size)), ...show.songs[part]].slice(0, SONGS_KEPT);
          show.episodes[other] = { ...savedFor(show, other, theirLength), duration: theirLength, [part]: alsoFound };
        });
        return timed(mine, a, size);
      }
      // it has the show's song, just not in this episode: another one won't tell more
      if (songs.length) break;
    }
    return null;
  };

  try {
    const own = listenTo(stream);
    // the intro first: it's needed soonest
    for (const part of left) {
      // eslint-disable-next-line no-await-in-loop
      const found = await findPart(own, part);
      stopped();
      settle(part, found);
      if (found) onFound(part, found);
    }
  } finally {
    window.clearInterval(watch);
    open.forEach((listener) => listener.close());
  }
};

/** looks for what's missing; quiet about anything that goes wrong */
export const findIntros = async (options: Search) => {
  if (!isIntroFinderOn()) return;
  const category = getSourceCategory(options.flag);
  if (!['native', 'hybrid', 'local'].includes(category ?? '')) return;
  try {
    await search(options);
  } catch (error: any) {
    if (!options.isCancelled()) logInfo(`Looking for the intro and outro ended early: ${error?.message ?? error}`);
  }
};
