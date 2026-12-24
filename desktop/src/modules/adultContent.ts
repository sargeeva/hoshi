import Store from 'electron-store';

import { ListAnimeData } from '../types/anilistAPITypes';
import { Media } from '../types/anilistGraphQLTypes';

/**
 * Settings > General > "Show 18+ content". Applied to every AniList query
 * (adultQueryFilter) and, as a final check, to every list of cards
 * (hideAdult), using isMatureMedia below.
 */

const STORE = new Store();

/**
 * Settings reads go through electron-store, which re-reads the whole settings
 * file each time; these checks run per title (hundreds at once), so the two
 * values are read at most every 2 seconds.
 */
let cachedSettings = { at: 0, adult: true, hentai: true };
const settings = () => {
  const now = Date.now();
  if (now - cachedSettings.at > 2000)
    cachedSettings = {
      at: now,
      adult: STORE.get('adult_content') !== false,
      hentai: STORE.get('hide_hentai') !== false,
    };
  return cachedSettings;
};

export const showAdultContent = () => settings().adult;

/** Settings > General > "Hide Hentai" (on unless turned off; independent of the 18+ setting) */
export const hideHentai = () => settings().hentai;

/** extra media(...) arguments for the 18+ / Hide Hentai settings */
export const adultQueryFilter = () => {
  if (!showAdultContent()) return ', isAdult: false';
  return hideHentai() ? ', genre_not_in: ["Hentai"]' : '';
};

/**
 * AniList only flags hentai as isAdult. Explicit ecchi isn't flagged, so an
 * Ecchi title also counts as 18+ when it has strong nudity (80%+) or a
 * sexual tag at 50%+. (AniList's "adult" tags also include non-sexual ones
 * like Amputation or Masochism, so those are deliberately not used.)
 */
const SEXUAL_TAGS = ['Hypersexuality', 'Exhibitionism', 'Femdom', 'Bondage', 'Sex Toys'];

export const isMatureMedia = (media?: Media | null): boolean => {
  if (!media) return false;
  if (media.isAdult || media.genres?.includes('Hentai')) return true;
  if (!media.genres?.includes('Ecchi')) return false;
  return (media.tags ?? []).some(
    (tag) =>
      (tag.name === 'Nudity' && (tag.rank ?? 0) >= 80) ||
      (SEXUAL_TAGS.includes(tag.name) && (tag.rank ?? 0) >= 50),
  );
};

/** badge text for a poster: "Hentai", "18+", or null */
export const matureLabel = (media?: Media | null): string | null => {
  if (!media) return null;
  if (media.genres?.includes('Hentai')) return 'Hentai';
  return isMatureMedia(media) ? '18+' : null;
};

/** true when a title should be hidden by the 18+ or Hide Hentai settings */
export const isHiddenMedia = (media?: Media | null): boolean => {
  if (!media) return false;
  if (!showAdultContent() && isMatureMedia(media)) return true;
  return hideHentai() && !!media.genres?.includes('Hentai');
};

/** drops titles hidden by the 18+ / Hide Hentai settings */
export const hideAdult = <T extends ListAnimeData>(list: T[] | undefined): T[] | undefined =>
  !list || (showAdultContent() && !hideHentai())
    ? list
    : list.filter((item) => !isHiddenMedia(item?.media));

/** hentai (AniList flags only hentai as isAdult, so either check works) */
export const isHentai = (media?: Media | null): boolean =>
  !!media && (media.isAdult === true || !!media.genres?.includes('Hentai'));

/** Continue Watching never shows hentai, whatever the 18+ settings are */
export const withoutHentai = <T extends ListAnimeData>(list: T[]): T[] =>
  list.filter((item) => !isHentai(item?.media));
