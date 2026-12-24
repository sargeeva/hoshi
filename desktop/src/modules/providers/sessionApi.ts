import axios from 'axios';
import { UnifiedSources } from '../../types/streamTypes';

import { registerDomainHeaders, searchAniList } from './custom';
import { CustomSource } from './sourceLists';

/**
 * Reader "session-api", keyed by MAL id:
 *   token     -> POST /api/session { malId, episode }  -> { token }
 *   playlist  -> /playlists/<malId>_ep<n>/master.direct.pls?lang=sub|dub&t=<token>
 *   subtitles -> /api/subtitles/<malId>/<n>?lang=sub|dub&t=<token>
 * Every request (the segments' servers too) wants the site's referrer and a
 * same-origin Sec-Fetch-Site, so they're set for the whole domain. Segments
 * come XOR-scrambled; the player unscrambles them.
 */

const malIds = new Map<string, number>();

/** AniList id -> MAL id (one tiny AniList query, cached) */
const malIdFor = async (anilistId: string): Promise<number | null> => {
  const cached = malIds.get(anilistId);
  if (cached) return cached;
  const { data } = await axios.post(
    'https://graphql.anilist.co',
    { query: 'query($id:Int){Media(id:$id,type:ANIME){idMal}}', variables: { id: Number(anilistId) } },
    { timeout: 15000 },
  );
  const malId = data?.data?.Media?.idMal;
  if (malId) malIds.set(anilistId, malId);
  return malId ?? null;
};

export default class SessionApi {
  private readonly site: string;

  private readonly source: CustomSource;

  constructor(source: CustomSource) {
    this.source = source;
    this.site = new URL(source.watchUrl).origin;
  }

  matchByAniList = (media: any) =>
    media?.id
      ? ({
          id: String(media.id),
          title: media.title?.english ?? media.title?.romaji ?? String(media.id),
          image: media.coverImage?.large ?? media.coverImage?.medium,
        } as any)
      : null;

  // manual search (source picker): AniList itself, since ids are AniList's
  searchInProvider = async (query: string) => searchAniList(query);

  searchMatchInProvider = async () => null;

  getEpisodeSource = async (
    anilistId: string,
    episode: number,
    dubbed: boolean,
  ): Promise<UnifiedSources | null> => {
    try {
      const malId = await malIdFor(anilistId);
      if (!malId) return null;
      const lang = dubbed ? 'dub' : 'sub';
      const headers = { Referer: `${this.site}/embed/mal/${malId}/${episode}/${lang}` };
      // the site refuses requests that look cross-site ("player required")
      await registerDomainHeaders(new URL(this.site).hostname.replace(/^www\./, ''), {
        ...headers,
        Origin: this.site,
        'Sec-Fetch-Site': 'same-origin',
      });

      const session = await axios.post(
        `${this.site}/api/session`,
        { malId, episode },
        { timeout: 15000, headers: { 'Content-Type': 'application/json' } },
      );
      const token: string | undefined = session.data?.token;
      if (!token) return null;

      const playlist = `${this.site}/playlists/${malId}_ep${episode}/master.direct.pls?lang=${lang}&t=${encodeURIComponent(token)}`;
      // make sure this episode / language exists before handing it over
      const check = await axios.get(playlist, { timeout: 15000, responseType: 'text' });
      if (!String(check.data).startsWith('#EXTM3U')) return null;

      let subtitles: { url: string; lang: string }[] = [];
      try {
        const subs = await axios.get(`${this.site}/api/subtitles/${malId}/${episode}`, {
          params: { lang, t: token },
          timeout: 15000,
        });
        subtitles = (subs.data?.tracks ?? [])
          .filter((t: any) => t?.url)
          .sort((a: any, b: any) => Number(!!b.default) - Number(!!a.default))
          .map((t: any) => ({ url: new URL(t.url, this.site).href, lang: t.label ?? t.lang ?? 'Subtitles' }));
      } catch {
        // subtitles are optional (dub)
      }

      console.log(`${this.source.name}: ${lang} stream for MAL ${malId} episode ${episode}`);
      return {
        // segments are XOR-scrambled TS (see xorLoader.ts)
        sources: [{ url: playlist, isM3U8: true, quality: 'default', xorSegments: true }],
        subtitles,
        headers: {},
      } as any;
    } catch (error) {
      console.log(`${this.source.name} lookup failed:`, error);
      return null;
    }
  };
}
