import axios from 'axios';
import Store from 'electron-store';

/**
 * AniList's tag list (Isekai, Shounen, Time Travel, ...) for the Search
 * page's Tag filter. Fetched from AniList so new tags appear on their own,
 * cached for a week, and the last good copy is used if AniList is down.
 */

export interface AniListTag {
  name: string;
  description: string;
  /** top-level group, e.g. "Setting" from "Setting-Universe" */
  group: string;
  isAdult: boolean;
}

const STORE = new Store();
const CACHE_KEY = 'anilist_tags_cache';
const TTL = 7 * 24 * 60 * 60 * 1000;

let memory: AniListTag[] | null = null;
let pending: Promise<AniListTag[]> | null = null;

const readCache = (): { at: number; tags: AniListTag[] } | null => {
  try {
    const cached = STORE.get(CACHE_KEY, null) as { at: number; tags: AniListTag[] } | null;
    return cached && Array.isArray(cached.tags) && cached.tags.length ? cached : null;
  } catch {
    return null;
  }
};

const fetchTags = async (): Promise<AniListTag[]> => {
  const response = await axios.post(
    'https://graphql.anilist.co',
    { query: '{ MediaTagCollection { name description category isAdult } }' },
    {
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      timeout: 15000,
    },
  );
  const list: any[] = response.data?.data?.MediaTagCollection ?? [];
  return list
    .filter((t) => t?.name)
    .map((t) => ({
      name: String(t.name),
      description: String(t.description ?? ''),
      group: String(t.category ?? 'Other').split('-')[0] || 'Other',
      isAdult: !!t.isAdult,
    }))
    .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
};

/** all tags (cached); never throws: returns [] only if nothing was ever loaded */
export const getAniListTags = async (): Promise<AniListTag[]> => {
  if (memory) return memory;
  const cached = readCache();
  if (cached && Date.now() - cached.at < TTL) {
    memory = cached.tags;
    return memory;
  }
  if (!pending) {
    pending = fetchTags()
      .then((tags) => {
        memory = tags;
        try {
          STORE.set(CACHE_KEY, { at: Date.now(), tags });
        } catch {
          // cache is only an optimisation
        }
        return tags;
      })
      .catch(() => cached?.tags ?? [])
      .finally(() => {
        pending = null;
      });
  }
  return pending;
};
