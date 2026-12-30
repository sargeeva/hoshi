import axios from 'axios';
import { UnifiedSources } from '../../types/streamTypes';

import { registerDomainHeaders, registerHostHeaders, searchAniList } from './custom';
import { CustomSource } from './sourceLists';

/**
 * Reader "page-api": the site's player has a JSON API that answers with the
 * HLS link, the headers it needs, subtitles and intro/outro times.
 *   slug     -> any /watch/<x>-<anilistId>-episode-1 page has
 *               animeId:"<slug>",anilistId:<id> in it
 *   sources  -> <apiUrl>/sources?id=<slug>&epNum=<n>&type=sub|dub&providerId=<server>
 * The servers, and the order to try them in, come from the source list.
 */

const slugs = new Map<string, string>();

const domainOf = (url: string) => new URL(url).hostname.split('.').slice(-2).join('.');

/** headers for the playlist host and every segment host in it (main.ts) */
const setStreamHeaders = async (url: string, headers: Record<string, string>) => {
  try {
    // eslint-disable-next-line global-require
    const { ipcRenderer } = require('electron');
    await ipcRenderer?.invoke('set-stream-headers', url, true, headers);
  } catch {
    // not running inside Electron (tests)
  }
};

export default class PageApi {
  private readonly site: string;

  private readonly api: string;

  private readonly source: CustomSource;

  constructor(source: CustomSource) {
    this.source = source;
    this.site = new URL(source.watchUrl).origin;
    this.api = (source.apiUrl ?? '').replace(/\/+$/, '');
  }

  private siteHeaders = () => ({ Referer: `${this.site}/`, Origin: this.site });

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

  private slugFor = async (anilistId: string) => {
    const cached = slugs.get(anilistId);
    if (cached) return cached;
    await registerHostHeaders(this.site, this.siteHeaders());
    const html = String(
      (await axios.get(`${this.site}/watch/anime-${anilistId}-episode-1`, { timeout: 20000, responseType: 'text' }))
        .data ?? '',
    );
    const slug =
      html.match(new RegExp(`animeId:"([^"]+)",anilistId:${anilistId}\\b`))?.[1] ??
      html.match(new RegExp(`slug:"([^"]+)",idMal:\\d+[^}]*?\\bid:${anilistId}\\b`))?.[1];
    if (slug) slugs.set(anilistId, slug);
    return slug ?? null;
  };

  getEpisodeSource = async (
    anilistId: string,
    episode: number,
    dubbed: boolean,
  ): Promise<UnifiedSources | null> => {
    try {
      const slug = await this.slugFor(anilistId);
      if (!slug) return null;
      await registerHostHeaders(this.api, this.siteHeaders());
      const type = dubbed ? 'dub' : 'sub';
      const providers = (dubbed ? this.source.servers?.dub : this.source.servers?.sub) ?? [];

      for (const provider of providers) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const { data } = await axios.get(`${this.api}/sources`, {
            params: { id: slug, epNum: episode, type, providerId: provider },
            timeout: 20000,
          });
          const url: string | undefined = data?.sources?.[0]?.url;
          // (some servers answer with something only the site's player can read)
          if (!url || !/^https?:\/\//i.test(url)) continue;

          // the stream's own headers, for its host and its CDN domain
          const headers: Record<string, string> = {};
          Object.entries(data.headers ?? {}).forEach(([k, v]) => {
            if (/^(referer|origin|user-agent)$/i.test(k)) headers[k] = String(v);
          });
          // none given: the stream wants to be opened from the site
          if (!Object.keys(headers).length) Object.assign(headers, this.siteHeaders());
          // eslint-disable-next-line no-await-in-loop
          await setStreamHeaders(url, headers);

          const chapter = (name: string) =>
            (data.chapters ?? []).find((c: any) => new RegExp(name, 'i').test(c.title ?? ''));
          const intro = chapter('intro|opening');
          const outro = chapter('outro|ending');

          const subtitles = (data.tracks ?? [])
            .filter((t: any) => t?.url && (t.kind ?? 'captions') !== 'thumbnails')
            .map((t: any) => ({ url: t.url, lang: t.label ?? t.lang ?? 'Subtitles' }));
          // subtitle files can sit on yet another CDN
          for (const track of subtitles.slice(0, 1))
            if (Object.keys(headers).length) {
              // eslint-disable-next-line no-await-in-loop
              await registerDomainHeaders(domainOf(track.url), headers);
            }

          console.log(`${this.source.name}: ${provider} ${type} stream for episode ${episode}`);
          return {
            sources: [
              {
                url,
                isM3U8: true,
                quality: 'default',
                thumbnails: (data.tracks ?? []).find((t: any) => t?.url && t.kind === 'thumbnails')?.url,
                skipEvents: {
                  ...(intro ? { intro: { start: intro.start, end: intro.end } } : {}),
                  ...(outro ? { outro: { start: outro.start, end: outro.end } } : {}),
                },
              },
            ],
            subtitles,
            headers: {},
          } as any;
        } catch (error) {
          console.log(`${this.source.name} ${provider} failed:`, error);
        }
      }
      return null;
    } catch (error) {
      console.log(`${this.source.name} lookup failed:`, error);
      return null;
    }
  };
}
