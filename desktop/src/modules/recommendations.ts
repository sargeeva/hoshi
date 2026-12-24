import { ListAnimeData } from '../types/anilistAPITypes';
import { Media } from '../types/anilistGraphQLTypes';
import { adultQueryFilter, isHiddenMedia } from './adultContent';
import { CARD_DATA } from './anilist/anilistApi';
import { getHistoryEntries } from './history';
import { getLocalList, LocalListEntry } from './localList';
import { getAllRatings, Rating } from './ratings';
import { getOptions, makeRequest } from './requests';
import { getTitle } from './utils';

/**
 * Recommended page rows:
 *   "Your taste"               everything rated or completed, as one profile
 *   "Because you liked X"      AniList recommendations for a title rated 8+
 *   "Because you finished X"   the same for a completed title without a rating
 *   "Because you liked X & Y"  two similar titles, shared picks first
 *   "Because you watched X"    from watch history when the list is empty
 * Titles similar to ones rated 4 or lower are dropped, as are titles already
 * on the list / rated / watched and anything hidden by the 18+ settings.
 */

export interface RecommendationRow {
  title: string;
  items: ListAnimeData[];
}

/** what the rows were made from */
export type RecommendationBasis = 'ratings' | 'completed' | 'both' | 'history';

interface Rec {
  rating: number;
  media: Media;
}

const HIGH = 8;
const LOW = 4;
const CACHE_MS = 60 * 60 * 1000;
let cache: { key: string; at: number; rows: RecommendationRow[] } | null = null;

/** genres + strong (60%+) non-adult tags */
const features = (media: Media) =>
  new Set<string>([
    ...(media.genres ?? []).map((g) => `g:${g}`),
    ...(media.tags ?? [])
      .filter((t) => (t.rank ?? 0) >= 60 && !t.isAdult)
      .map((t) => `t:${t.name}`),
  ]);

const similarity = (a: Media, b: Media) => {
  const fa = features(a);
  const fb = features(b);
  const shared = [...fa].filter((f) => fb.has(f)).length;
  const union = new Set([...fa, ...fb]).size || 1;
  return { score: shared / union, shared };
};

/** AniList recommendations for several titles in one request */
const fetchRecommendations = async (ids: number[]): Promise<Map<number, Rec[]>> => {
  const result = new Map<number, Rec[]>();
  // AniList rejects queries over 500 "complexity" points: 4 titles x 15
  // recommendations per request stays well under it
  for (let i = 0; i < ids.length; i += 4) {
    const chunk = ids.slice(i, i + 4);
    const query = `{ ${chunk
      .map(
        (id, n) => `s${n}: Media(id: ${id}, type: ANIME) {
          id
          recommendations(sort: RATING_DESC, perPage: 15) {
            nodes { rating mediaRecommendation { ${CARD_DATA} } }
          }
        }`,
      )
      .join('\n')} }`;
    // eslint-disable-next-line no-await-in-loop
    const data = await makeRequest(
      'POST',
      'https://graphql.anilist.co',
      { 'Content-Type': 'application/json', Accept: 'application/json' },
      getOptions(query),
      'background',
    );
    Object.values(data?.data ?? {}).forEach((entry: any) => {
      if (!entry?.id) return;
      const recs: Rec[] = (entry.recommendations?.nodes ?? [])
        .filter((n: any) => n?.mediaRecommendation?.id && (n.rating ?? 0) > 0)
        .map((n: any) => ({ rating: n.rating, media: n.mediaRecommendation }));
      result.set(entry.id, recs);
    });
  }
  return result;
};

/** what one title says about the user's taste */
interface Signal {
  media: Media;
  weight: number;
  rated: boolean;
  at: number;
}

/**
 * Every title that shows what the user likes. A rating says most (a 10 counts
 * 3x an 8, below 6.5 says nothing good); finishing something without rating
 * it counts as a mild like, watching it again as a clear one.
 */
const tasteSignals = (ratings: Rating[], entries: LocalListEntry[]): Signal[] => {
  const signals = new Map<number, Signal>();
  entries.forEach((entry) => {
    if (!entry.media?.id || (entry.status !== 'COMPLETED' && entry.status !== 'REPEATING')) return;
    const again = (entry.repeat ?? 0) + (entry.status === 'REPEATING' ? 1 : 0);
    signals.set(entry.media.id, {
      media: entry.media,
      weight: 0.5 + Math.min(again, 2) * 0.5,
      rated: false,
      at: entry.updatedAt ?? 0,
    });
  });
  ratings.forEach(({ media, score, at }) => {
    const weight = score >= HIGH ? score - 7 : score >= 6.5 ? 0.5 : 0;
    signals.delete(media.id as number);
    // the list's copy can have tags the rating's copy lacks
    const listed = entries.find((e) => e.media?.id === media.id)?.media;
    if (weight) signals.set(media.id as number, { media: listed ?? media, weight, rated: score >= HIGH, at });
  });
  return [...signals.values()].filter((s) => !isHiddenMedia(s.media));
};

/** always the same name, whatever language they're shown in */
const seriesTitle = (media: Media) => media.title?.english || media.title?.romaji || '';

/** "Attack on Titan Season 3 Part 2" -> "attack on titan": one row per series */
const seriesName = (media: Media) =>
  seriesTitle(media)
    .toLowerCase()
    .replace(/(:\s|\s[-–(]).*$/, '')
    .replace(/\b(the )?(final|\d+(st|nd|rd|th)|first|second|third|fourth)? ?(season|part|cour|movie)\b.*$/, '')
    .replace(/\s+(\d+|i{2,3}|iv|v)$/, '')
    .trim() || seriesTitle(media).toLowerCase();

/**
 * The titles that get rows of their own: highest rated first, then finished
 * ones without a rating (watched again, closest to the overall taste, recent).
 */
const pickSeeds = (signals: Signal[], profile: Map<string, number>, norm: number, max = 12): Signal[] => {
  const newest = Math.max(0, ...signals.map((s) => s.at));
  const year = 365 * 24 * 3600 * 1000;
  const fit = (s: Signal) =>
    s.weight + tasteMatch(s.media, profile, norm) + 0.5 * Math.max(0, 1 - (newest - s.at) / year);
  const rated = signals.filter((s) => s.rated).sort((a, b) => b.weight - a.weight || b.at - a.at);
  const finished = signals.filter((s) => !s.rated).sort((a, b) => fit(b) - fit(a));
  const seen = new Set<string>();
  const pick = (from: Signal[], count: number) => {
    const out: Signal[] = [];
    from.forEach((s) => {
      const name = seriesName(s.media);
      if (out.length >= count || seen.has(name)) return;
      seen.add(name);
      out.push(s);
    });
    return out;
  };
  // room is kept for finished titles, so one early rating doesn't hide them
  const first = pick(rated, finished.length ? max - 4 : max);
  return [...first, ...pick(finished, max - first.length)];
};

/** "Your taste": each genre / strong tag adds weight, by how much the title was liked */
const tasteProfile = (signals: Signal[]) => {
  const profile = new Map<string, number>();
  signals.forEach(({ media, weight }) => {
    (media.genres ?? []).forEach((g) =>
      profile.set(`g:${g}`, (profile.get(`g:${g}`) ?? 0) + weight),
    );
    (media.tags ?? [])
      .filter((t) => (t.rank ?? 0) >= 60 && !t.isAdult)
      .forEach((t) =>
        profile.set(`t:${t.name}`, (profile.get(`t:${t.name}`) ?? 0) + weight * ((t.rank ?? 60) / 100)),
      );
  });
  return profile;
};

/** cosine similarity between a title's features and the taste profile */
const tasteMatch = (media: Media, profile: Map<string, number>, profileNorm: number) => {
  const feats = features(media);
  if (!feats.size || !profileNorm) return 0;
  let dot = 0;
  feats.forEach((f) => {
    dot += profile.get(f) ?? 0;
  });
  return dot / (Math.sqrt(feats.size) * profileNorm);
};

/** shows matching the strongest genres/tags directly (finds what no single show links to) */
const searchByTaste = async (profile: Map<string, number>): Promise<Media[]> => {
  const top = [...profile.entries()].sort((a, b) => b[1] - a[1]);
  const genres = top.filter(([k]) => k.startsWith('g:')).slice(0, 3).map(([k]) => k.slice(2));
  const tags = top.filter(([k]) => k.startsWith('t:')).slice(0, 3).map(([k]) => k.slice(2));
  const filters: string[] = [];
  for (let i = 0; i < Math.max(genres.length, tags.length); i++) {
    const g = genres[i] ? `genre_in: [${JSON.stringify(genres[i])}]` : '';
    const t = tags[i] ? `tag_in: [${JSON.stringify(tags[i])}]` : '';
    if (g || t) filters.push([g, t].filter(Boolean).join(', '));
  }
  if (!filters.length) return [];
  // one search per request (keeps each under AniList's complexity limit)
  const found: Media[] = [];
  for (const f of filters) {
    const query = `{ Page(perPage: 30) {
      media(${f}, type: ANIME, sort: SCORE_DESC, popularity_greater: 15000${adultQueryFilter()}) { ${CARD_DATA} }
    } }`;
    try {
      // eslint-disable-next-line no-await-in-loop
      const data = await makeRequest(
        'POST',
        'https://graphql.anilist.co',
        { 'Content-Type': 'application/json', Accept: 'application/json' },
        getOptions(query),
        'background',
      );
      found.push(...(data?.data?.Page?.media ?? []));
    } catch (error) {
      console.log('Taste search failed:', error);
    }
  }
  return found;
};

const toListAnimeData = (media: Media): ListAnimeData => ({
  id: null,
  mediaId: null,
  progress: null,
  media,
});

export const buildRecommendations = async (
  forceRefresh = false,
): Promise<{ rows: RecommendationRow[]; basis: RecommendationBasis }> => {
  const ratings = getAllRatings();
  const low = ratings.filter((r) => r.score <= LOW);

  // already seen / known: on the list, rated, or in watch history
  const known = new Set<number>();
  const entries = Object.values(getLocalList()?.entries ?? {});
  entries.forEach((e) => e.media?.id && known.add(e.media.id));
  ratings.forEach((r) => known.add(r.media.id as number));
  const history = Object.values(getHistoryEntries() ?? {});
  history.forEach((h: any) => h?.data?.media?.id && known.add(h.data.media.id));

  // what the user likes: ratings and finished titles
  const signals = tasteSignals(ratings, entries);
  const profile = tasteProfile(signals);
  const norm = Math.sqrt([...profile.values()].reduce((sum, v) => sum + v * v, 0));
  const picked = pickSeeds(signals, profile, norm);
  const liked = new Set(picked.filter((s) => s.rated).map((s) => s.media.id));
  const basis: RecommendationBasis = !picked.length
    ? 'history'
    : liked.size === picked.length
      ? 'ratings'
      : liked.size
        ? 'both'
        : 'completed';

  // nothing rated or finished yet: recently watched
  const seeds: Media[] = picked.length
    ? picked.map((s) => s.media)
    : history
        .map((h: any) => ({
          media: h?.data?.media as Media,
          last: Math.max(0, ...Object.values(h?.history ?? {}).map((e: any) => e?.timestamp ?? 0)),
        }))
        .filter((h) => h.media?.id && !isHiddenMedia(h.media))
        .sort((a, b) => b.last - a.last)
        .slice(0, 6)
        .map((h) => h.media);
  if (seeds.length === 0) return { rows: [], basis };

  const key = `${seeds.map((m) => m.id).join(',')}|${low.map((r) => r.media.id).join(',')}|${known.size}|${signals.length}`;
  if (!forceRefresh && cache && cache.key === key && Date.now() - cache.at < CACHE_MS)
    return { rows: cache.rows, basis };

  const recMap = await fetchRecommendations(seeds.map((m) => m.id as number));

  const allowed = (media: Media) => {
    if (!media?.id || known.has(media.id) || isHiddenMedia(media)) return false;
    // rated low: skip close matches
    return !low.some((r) => {
      const sim = similarity(r.media, media);
      return sim.score >= 0.5 && sim.shared >= 3;
    });
  };

  const used = new Map<number, number>();
  const take = (items: Media[], max: number) => {
    const out: ListAnimeData[] = [];
    for (const media of items) {
      if (out.length >= max) break;
      if ((used.get(media.id as number) ?? 0) >= 2) continue;
      used.set(media.id as number, (used.get(media.id as number) ?? 0) + 1);
      out.push(toListAnimeData(media));
    }
    return out;
  };

  const verb = (...media: Media[]) => {
    if (basis === 'history') return 'watched';
    return media.every((m) => liked.has(m.id)) ? 'liked' : 'finished';
  };
  const rows: RecommendationRow[] = [];

  // "Your taste": everything rated and finished combined
  if (signals.length >= 2) {
    try {
      const extra = await searchByTaste(profile);
      const pool = new Map<number, { media: Media; votes: number }>();
      recMap.forEach((recs) =>
        recs.forEach((r) => {
          const current = pool.get(r.media.id as number);
          if (current) current.votes += r.rating;
          else pool.set(r.media.id as number, { media: r.media, votes: r.rating });
        }),
      );
      extra.forEach((media) => {
        if (media?.id && !pool.has(media.id)) pool.set(media.id, { media, votes: 0 });
      });
      const ranked = [...pool.values()]
        .filter((c) => allowed(c.media))
        .map((c) => ({
          media: c.media,
          score:
            tasteMatch(c.media, profile, norm) * 0.7 +
            ((c.media.meanScore ?? c.media.averageScore ?? 60) / 100) * 0.2 +
            Math.min(1, c.votes / 150) * 0.1,
        }))
        .sort((a, b) => b.score - a.score)
        .map((c) => c.media);
      const items = take(ranked, 20);
      if (items.length >= 6) rows.push({ title: 'Your taste', items });
    } catch (error) {
      console.log('Your taste row failed:', error);
    }
  }

  // paired rows: two similar titles
  if (basis !== 'history') {
    const pairs: { a: Media; b: Media; score: number }[] = [];
    for (let i = 0; i < Math.min(seeds.length, 8); i++)
      for (let j = i + 1; j < Math.min(seeds.length, 8); j++) {
        const sim = similarity(seeds[i], seeds[j]);
        if (sim.score >= 0.4 && sim.shared >= 3) pairs.push({ a: seeds[i], b: seeds[j], score: sim.score });
      }
    pairs.sort((x, y) => y.score - x.score);
    const pairUse = new Map<number, number>();
    for (const pair of pairs) {
      if (rows.length >= 3) break;
      if ((pairUse.get(pair.a.id as number) ?? 0) >= 2 || (pairUse.get(pair.b.id as number) ?? 0) >= 2) continue;
      const recsA = recMap.get(pair.a.id as number) ?? [];
      const recsB = recMap.get(pair.b.id as number) ?? [];
      const combined = new Map<number, { media: Media; score: number; both: boolean }>();
      [...recsA, ...recsB].forEach((r) => {
        const current = combined.get(r.media.id as number);
        if (current) {
          current.score += r.rating;
          current.both = true;
        } else combined.set(r.media.id as number, { media: r.media, score: r.rating, both: false });
      });
      const ranked = [...combined.values()]
        .filter((c) => allowed(c.media))
        .sort((x, y) => Number(y.both) - Number(x.both) || y.score - x.score)
        .map((c) => c.media);
      const items = take(ranked, 20);
      if (items.length >= 5) {
        rows.push({ title: `Because you ${verb(pair.a, pair.b)} ${getTitle(pair.a)} & ${getTitle(pair.b)}`, items });
        pairUse.set(pair.a.id as number, (pairUse.get(pair.a.id as number) ?? 0) + 1);
        pairUse.set(pair.b.id as number, (pairUse.get(pair.b.id as number) ?? 0) + 1);
      }
    }
  }

  // single rows
  for (const seed of seeds) {
    if (rows.length >= 12) break;
    const ranked = (recMap.get(seed.id as number) ?? [])
      .filter((r) => allowed(r.media))
      .sort((x, y) => y.rating - x.rating)
      .map((r) => r.media);
    const items = take(ranked, 20);
    if (items.length >= 4) rows.push({ title: `Because you ${verb(seed)} ${getTitle(seed)}`, items });
  }

  cache = { key, at: Date.now(), rows };
  return { rows, basis };
};
