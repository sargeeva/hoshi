import { ISource } from '../types/streamTypes';
import Store from 'electron-store';
import { useSyncExternalStore } from 'react';

import { ListAnimeData } from '../types/anilistAPITypes';
import { EpisodeInfo } from '../types/types';
import type { ErrorDetails } from './errorLog';

/**
 * The one video player. It is shown by PlayerHost at the top of the app, not
 * by the page that started it, so it can shrink to a miniplayer and keep
 * going while that page is left. Pages open and update it through here;
 * "owner" is any object that identifies the page.
 */

export interface PlayerProps {
  source: ISource | null;
  listAnimeData: ListAnimeData;
  providerAnimeId?: string;
  /** picked for this one, instead of the source from the settings */
  pickedSource?: string;
  episodesInfo?: EpisodeInfo[];
  animeEpisodeNumber: number;
  loading: boolean;
  externalError?: ErrorDetails | null;
  onRetry?: () => void;
  onLocalProgressChange: (progress: number) => void;
  /** must call closePlayer */
  onClose: () => void;
  onWrongShow?: (episode: number, flag: string) => void;
  /** the player found something else to play: drop the page's own lookup */
  onCancelLoad?: () => void;
}

export interface PlayerSession {
  id: number;
  owner: object;
  mini: boolean;
  /** it came back from the miniplayer, so the page behind it can be any page */
  resumed: boolean;
  props: PlayerProps;
}

const STORE = new Store();
const MINIPLAYER_KEY = 'miniplayer';

/** Settings > Playback: Back shrinks the player instead of closing it */
export const isMiniplayerOn = () => STORE.get(MINIPLAYER_KEY, true) !== false;
export const setMiniplayerOn = (on: boolean) => STORE.set(MINIPLAYER_KEY, on);

let session: PlayerSession | null = null;
let nextId = 1;
let exit: (() => void) | null = null;
const listeners = new Set<() => void>();

let pausedStart = false;
/** the next episode that loads waits for Play (what was open when Hoshi was closed) */
export const startPaused = (paused: boolean) => {
  pausedStart = paused;
};
export const isStartPaused = () => pausedStart;

const change = (next: PlayerSession | null) => {
  if (!next) pausedStart = false;
  session = next;
  listeners.forEach((listener) => listener());
};

export const usePlayerSession = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => session,
  );

export const isPlayerOpen = () => session !== null;
/** covering the app, not the miniplayer */
export const isPlayerFull = () => session !== null && !session.mini;

export const INFO_PAGE_EVENT = 'hoshi-open-info-page';
/** opens an anime's info page over whatever is open (InfoPageHost.tsx) */
export const openInfoPage = (listAnimeData: ListAnimeData) =>
  window.dispatchEvent(new CustomEvent(INFO_PAGE_EVENT, { detail: listAnimeData }));

let shrink: (() => void) | null = null;
/** the player's own way to the miniplayer (or out, when that is off) */
export const setPlayerShrink = (run: (() => void) | null) => {
  shrink = run;
};
export const shrinkPlayer = () => {
  if (isPlayerFull()) shrink?.();
};

/** the player's own way out: saves progress, stops the torrent, then calls onClose */
export const setPlayerExit = (leave: (() => void) | null) => {
  exit = leave;
};

export const leavePlayer = () => {
  const leaving = session;
  if (!leaving) return;
  try {
    exit?.();
  } catch (error) {
    console.log('Leaving the player failed', error);
  }
  if (session === leaving) leaving.props.onClose();
  if (session === leaving) change(null);
};

/** something else is about to play: properly end what the miniplayer shows */
export const leaveMiniplayer = () => {
  if (session?.mini) leavePlayer();
};

export const openPlayer = (owner: object, props: PlayerProps) => {
  if (session && session.owner === owner && !session.mini) {
    change({ ...session, props });
    return;
  }
  leavePlayer();
  change({ id: nextId++, owner, mini: false, resumed: false, props });
};

export const updatePlayer = (owner: object, patch: Partial<PlayerProps>) => {
  if (session?.owner !== owner) return;
  const { props } = session;
  const keys = Object.keys(patch) as (keyof PlayerProps)[];
  if (keys.every((key) => props[key] === patch[key])) return;
  change({ ...session, props: { ...props, ...patch } });
};

export const closePlayer = (owner: object) => {
  if (session?.owner === owner) change(null);
};

export const setPlayerMini = (mini: boolean) => {
  if (session && session.mini !== mini) change({ ...session, mini, resumed: session.resumed || !mini });
};
