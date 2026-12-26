import Store from 'electron-store';

import { ListAnimeData } from '../../types/anilistAPITypes';
import { animeCustomTitles } from '../animeCustomTitles';
import { getParsedAnimeTitles } from '../utils';
import AjaxSiteAPI from './ajaxSite';
import CustomSourceAPI, { isAniListMode, resolveSource } from './custom';
import HtmlSiteAPI from './htmlSite';
import PageApi from './pageApi';
import LocalAPI from './local';
import SessionApi from './sessionApi';
import TorrentAPI from './torrent';

/**
 * Sources come from source lists (./sourceLists.ts) and the ones added by
 * hand; both are in Settings > Sources. Most run through CustomSourceAPI
 * (./custom.ts), some sites need a reader of their own.
 */

const STORE = new Store();

/**
 * The source the open player is using. Normally the selected source, but
 * automatic fallback (./fallback.ts) can switch it for one viewing without
 * changing the saved choice.
 */
let playbackFlag: string | null = null;
export const setPlaybackSource = (flag: string | null) => {
  playbackFlag = flag;
};
export const getPlaybackSource = () =>
  playbackFlag ?? (STORE.get('source_flag') as string);

const currentSource = (flagOverride?: string, dubbedOverride?: boolean) => {
  const flag = flagOverride ?? getPlaybackSource();
  const dubbed = dubbedOverride ?? (STORE.get('dubbed') as boolean);
  const source = resolveSource(flag);
  const readers = {
    torrent: () => new TorrentAPI(),
    local: () => new LocalAPI(),
    'ajax-site': () => new AjaxSiteAPI(source!.watchUrl),
    'html-site': () => new HtmlSiteAPI(source!),
    'page-api': () => new PageApi(source!),
    'session-api': () => new SessionApi(source!),
    api: () => new CustomSourceAPI(source!),
    embed: () => new CustomSourceAPI(source!),
  };
  const api = source ? readers[source.kind ?? 'api']() : null;
  return { flag, dubbed, api, source };
};

export const searchInProvider = async (query: string, flag?: string) => {
  const { dubbed, api } = currentSource(flag);
  return api ? api.searchInProvider(query, dubbed) : null;
};

export const searchAutomaticMatchInProvider = async (
  listAnimeData: ListAnimeData,
  episode: number,
  flagOverride?: string,
  /** a download keeps the Sub / Dub choice it was started with */
  dubbedOverride?: boolean,
) => {
  const { flag, dubbed, api, source } = currentSource(flagOverride, dubbedOverride);
  if (!api || !source) return null;

  // AniList-keyed sources need no title matching
  if (isAniListMode(source) && 'matchByAniList' in api)
    return (api as any).matchByAniList(listAnimeData.media);

  // build custom titles
  const customTitle =
    animeCustomTitles[flag] && animeCustomTitles[flag][listAnimeData.media?.id!];
  const animeTitles = getParsedAnimeTitles(listAnimeData.media);
  if (customTitle) animeTitles.unshift(customTitle.title);

  return api.searchMatchInProvider(
    animeTitles,
    customTitle ? customTitle.index : 0,
    dubbed,
    listAnimeData.media.startDate?.year ?? 0,
  );
};

export const getSourceFromProvider = async (
  providerAnimeId: string,
  episode: number,
  flag?: string,
  dubbedOverride?: boolean,
) => {
  const { dubbed, api } = currentSource(flag, dubbedOverride);
  return api ? api.getEpisodeSource(providerAnimeId, episode, dubbed) : null;
};

/** sources that match by AniList id can't pick the wrong show */
export const usesTitleMatching = (flag?: string) => {
  const { source } = currentSource(flag);
  return !!source && !isAniListMode(source);
};
