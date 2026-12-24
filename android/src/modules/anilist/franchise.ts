import Store from 'electron-store';

import { getOptions, makeRequest } from '../requests';

/**
 * Seasons / movies / specials of one franchise, for the season dropdown on
 * the info page. Walks the PREQUEL / SEQUEL / PARENT / SIDE_STORY chain a
 * few levels at a time and caches the result for
 * every member, so switching between them costs nothing.
 */

export type FranchiseKind = 'season' | 'movie' | 'special';

export interface FranchiseEntry {
  id: number;
  title: string;
  titles?: { romaji?: string | null; english?: string | null; native?: string | null };
  format: string;
  kind: FranchiseKind;
  status?: string;
  episodes?: number | null;
  start: number; // yyyymmdd for sorting, 99999999 when unknown
  label: string;
}

const STORE: any = new Store();
const GRAPH_QL_URL = 'https://graphql.anilist.co';
const FOLLOW = new Set(['PREQUEL', 'SEQUEL', 'PARENT', 'SIDE_STORY']);
const INCLUDE = new Set([...FOLLOW, 'SUMMARY']);
const MAX_ENTRIES = 60;
const MAX_LEVELS = 6;
const BATCH = 8;

const cache = new Map<number, FranchiseEntry[]>();
const pending = new Map<number, Promise<FranchiseEntry[]>>();

// also kept on disk for a while: seasons rarely change
const SAVED_KEY = 'franchise_cache';
const SAVED_FOR = 3 * 24 * 60 * 60 * 1000;
const MAX_SAVED = 200;
type Saved = { at: number; entries: FranchiseEntry[] };

const readSaved = (): Saved[] => {
  try {
    const list = STORE.get(SAVED_KEY, []);
    return Array.isArray(list) ? list.filter((s) => Date.now() - s.at < SAVED_FOR) : [];
  } catch {
    return [];
  }
};

let savedLoaded = false;
const loadSaved = () => {
  if (savedLoaded) return;
  savedLoaded = true;
  readSaved().forEach(({ entries }) => entries.forEach((e) => cache.set(e.id, entries)));
};

const save = (entries: FranchiseEntry[]) => {
  try {
    const ids = new Set(entries.map((e) => e.id));
    const others = readSaved().filter((s) => !s.entries.some((e) => ids.has(e.id)));
    STORE.set(SAVED_KEY, [{ at: Date.now(), entries }, ...others].slice(0, MAX_SAVED));
  } catch {
    // only an optimisation
  }
};

const FIELDS = `
  id
  type
  format
  status
  episodes
  title { romaji english native }
  startDate { year month day }
`;
// two levels per request (AniList answers deeper ones with empty lists)
const nest = (depth: number): string =>
  depth === 0
    ? FIELDS
    : `${FIELDS} relations { edges { relationType(version: 2) node { ${nest(depth - 1)} } } }`;

const QUERY = `
  query($ids: [Int]) {
    Page(perPage: ${BATCH}) {
      media(id_in: $ids, type: ANIME) { ${nest(2)} }
    }
  }
`;

const kindOf = (format?: string, episodes?: number | null): FranchiseKind =>
  format === 'MOVIE'
    ? 'movie'
    : format === 'TV' || format === 'TV_SHORT' || (format === 'ONA' && (episodes ?? 12) >= 6)
      ? 'season'
      : 'special';

const fetchBatch = async (ids: number[]): Promise<any[]> => {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (STORE.has('access_token'))
    headers.Authorization = `Bearer ${STORE.get('access_token')}`;
  const resp = await makeRequest('POST', GRAPH_QL_URL, headers, getOptions(QUERY, { ids }), 'background');
  return resp?.data?.Page?.media ?? [];
};

// seasons keep their own title (they usually say "Season 2" / "Part 2"
// already, and counting entries gets split cours wrong)
const label = (entries: FranchiseEntry[]) => {
  entries.forEach((entry) => {
    const prefix =
      entry.kind === 'season'
        ? 'TV'
        : entry.kind === 'movie'
          ? 'Movie'
          : entry.format === 'OVA'
            ? 'OVA'
            : 'Special';
    const upcoming = entry.status === 'NOT_YET_RELEASED' ? ' (upcoming)' : '';
    entry.label = `${prefix}: ${entry.title}${upcoming}`;
  });
};

const walk = async (startId: number): Promise<FranchiseEntry[]> => {
  const found = new Map<number, FranchiseEntry>();
  const followed = new Set<number>(); // their relations have been read
  const leaves = new Set<number>(); // summaries: listed, not followed
  let frontier = [startId];

  const add = (m: any) => {
    if (found.has(m.id) || found.size >= MAX_ENTRIES) return;
    const d = m.startDate ?? {};
    found.set(m.id, {
      id: m.id,
      title: m.title?.english || m.title?.romaji || `#${m.id}`,
      titles: m.title,
      format: m.format ?? '',
      kind: kindOf(m.format, m.episodes),
      status: m.status,
      episodes: m.episodes,
      start: d.year ? d.year * 10000 + (d.month ?? 12) * 100 + (d.day ?? 28) : 99999999,
      label: '',
    });
  };

  for (let level = 0; level < MAX_LEVELS && frontier.length; level++) {
    let layer: any[] = [];
    for (let i = 0; i < frontier.length; i += BATCH)
      layer.push(...(await fetchBatch(frontier.slice(i, i + BATCH))));
    layer.forEach(add);
    // nearest first, through everything the answer already contains
    while (layer.length) {
      const next: any[] = [];
      layer.forEach((m) => {
        if (!m.relations || leaves.has(m.id) || followed.has(m.id)) return;
        followed.add(m.id);
        (m.relations.edges ?? []).forEach((edge: any) => {
          const { node } = edge;
          if (!node || node.type !== 'ANIME' || node.format === 'MUSIC') return;
          if (!INCLUDE.has(edge.relationType)) return;
          if (!found.has(node.id) && !FOLLOW.has(edge.relationType)) leaves.add(node.id);
          add(node);
          if (found.has(node.id)) next.push(node);
        });
      });
      layer = next;
    }
    // the ones at the edge of the answer still have to be asked about;
    // specials hang off a season that has been read, so they end there
    frontier =
      found.size >= MAX_ENTRIES
        ? []
        : [...found.values()]
            .filter((e) => !followed.has(e.id) && !leaves.has(e.id) && e.kind !== 'special')
            .map((e) => e.id);
  }

  const entries = [...found.values()].sort((a, b) => a.start - b.start || a.id - b.id);
  label(entries);
  return entries;
};

/** every season / movie / special of the franchise `animeId` belongs to */
export const getFranchise = async (animeId: number): Promise<FranchiseEntry[]> => {
  loadSaved();
  const cached = cache.get(animeId);
  if (cached) return cached;
  const running = pending.get(animeId);
  if (running) return running;

  const job = walk(animeId)
    .then((entries) => {
      // only the walk's own start is guaranteed complete; reuse it for every
      // member anyway, the chain is the same from any point in it
      entries.forEach((entry) => cache.set(entry.id, entries));
      cache.set(animeId, entries);
      if (entries.length) save(entries);
      return entries;
    })
    .finally(() => pending.delete(animeId));
  pending.set(animeId, job);
  return job;
};
