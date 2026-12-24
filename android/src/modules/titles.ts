import Store from 'electron-store';

/**
 * The language anime names are shown in (Settings > Appearance). Only for
 * names on screen: sources and torrents are still matched on all of them.
 */
export type TitleLanguage = 'english' | 'romaji' | 'native';

const STORE = new Store();
const KEY = 'title_language';
const ORDER: Record<TitleLanguage, TitleLanguage[]> = {
  english: ['english', 'romaji', 'native'],
  romaji: ['romaji', 'english', 'native'],
  native: ['native', 'romaji', 'english'],
};

// lists ask for thousands of names in a row; settings reads aren't free
let cached: { language: TitleLanguage; at: number } | null = null;

export const getTitleLanguage = (): TitleLanguage => {
  if (!cached || Date.now() - cached.at > 1000) {
    const saved = STORE.get(KEY) as TitleLanguage;
    cached = { language: ORDER[saved] ? saved : 'english', at: Date.now() };
  }
  return cached.language;
};

export const setTitleLanguage = (language: TitleLanguage) => {
  STORE.set(KEY, language);
  cached = null;
};

type Titles = { english?: string | null; romaji?: string | null; native?: string | null };

/** the name in the chosen language, or the next best one it has */
export const titleText = (title?: Titles | null): string => {
  if (!title) return '';
  for (const language of ORDER[getTitleLanguage()]) if (title[language]) return title[language] as string;
  return '';
};
