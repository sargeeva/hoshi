import axios from 'axios';
import {
  UnifiedMediaResult,
  UnifiedSources,
} from '../../types/streamTypes';

import { registerDomainHeaders, registerHostHeaders } from './custom';
import { CustomSource } from './sourceLists';

/**
 * Reader "html-site": plain HTML pages with MP4 files.
 *   search   -> /search/?q=<title>       (<a href="/series/<slug>"> <h2>Title</h2>, "Alt Titles : a; b")
 *   series   -> /series/<slug>           (<a href="/<ep-slug>-episode-<n>">)
 *   episode  -> /<ep-slug>-episode-<n>   (<a data-id="…" data-version="subbed|dubbed">)
 *   player   -> /embed/<id>              (videoSources = [{ file: "/play/…", label: "1080p" }])
 * The files can sit on other servers that want the site's referrer
 * ("mediaHosts" in the source list).
 */

const decodeEntities = (text: string) =>
  text
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .trim();

const normalizeTitle = (text: string) =>
  decodeEntities(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export default class HtmlSiteAPI {
  private readonly base: string;

  private readonly source: CustomSource;

  constructor(source: CustomSource) {
    this.source = source;
    this.base = new URL(source.watchUrl).origin;
  }

  private episodeLinks = new Map<string, Map<number, string>>();

  private request = async (path: string): Promise<string> => {
    const url = path.startsWith('http') ? path : `${this.base}${path}`;
    await registerHostHeaders(url, { Referer: `${this.base}/` });
    const response = await axios.get(url, { timeout: 20000, responseType: 'text' });
    return String(response.data ?? '');
  };

  searchInProvider = async (
    query: string,
    _dubbed: boolean,
  ): Promise<UnifiedMediaResult[] | null> => {
    try {
      const html = await this.request(`/search/?q=${encodeURIComponent(query)}`);
      const results: any[] = [];
      for (const block of html.split(/<a href="\/series\//).slice(1)) {
        const slug = block.slice(0, block.indexOf('"'));
        const title = block.match(/<h2>([^<]+)<\/h2>/)?.[1];
        if (!slug || !title) continue;
        const alt = block.match(/Alt Titles\s*:\s*([^<]*)</)?.[1] ?? '';
        results.push({
          id: slug,
          title: decodeEntities(title),
          altTitles: alt.split(';').map((t) => decodeEntities(t)).filter(Boolean),
          image: block.match(/<img src="([^"]+)"/)?.[1],
        });
      }
      return results;
    } catch (error) {
      console.log(`${this.source.name} search failed:`, error);
      return null;
    }
  };

  searchMatchInProvider = async (
    animeTitles: string[],
    index: number,
    dubbed: boolean,
    _releaseDate: number,
  ): Promise<UnifiedMediaResult | null> => {
    for (const animeSearch of animeTitles) {
      // eslint-disable-next-line no-await-in-loop
      const results = await this.searchInProvider(animeSearch, dubbed);
      if (!results?.length) continue;
      const wanted = normalizeTitle(animeSearch);
      const match = results.filter(
        (r: any) =>
          normalizeTitle(r.title) === wanted ||
          (r.altTitles ?? []).some((t: string) => normalizeTitle(t) === wanted),
      )[index];
      if (match) return match;
    }
    return null;
  };

  private episodesFor = async (slug: string) => {
    const cached = this.episodeLinks.get(slug);
    if (cached) return cached;
    const html = await this.request(`/series/${slug}`);
    const map = new Map<number, string>();
    for (const m of html.matchAll(/href="(\/[^"]+-episode-(\d+))"/g))
      if (!map.has(Number(m[2]))) map.set(Number(m[2]), m[1]);
    this.episodeLinks.set(slug, map);
    return map;
  };

  getEpisodeSource = async (
    slug: string,
    episode: number,
    dubbed: boolean,
  ): Promise<UnifiedSources | null> => {
    try {
      const episodes = await this.episodesFor(slug);
      const path = episodes.get(episode);
      if (!path) return null;

      const page = await this.request(path);
      const players = [...page.matchAll(/<a\b[^>]*data-id=['"](\d+)['"][^>]*data-version="(\w+)"/g)].map(
        (m) => ({ id: m[1], version: m[2].toLowerCase() }),
      );
      const want = dubbed ? 'dubbed' : 'subbed';
      const ordered = [
        ...players.filter((p) => p.version === want),
        ...players.filter((p) => p.version !== want),
      ];

      for (const player of ordered) {
        // eslint-disable-next-line no-await-in-loop
        const embed = await this.request(`/embed/${player.id}`);
        const list = embed.match(/videoSources\s*=\s*\[([\s\S]*?)\];/)?.[1] ?? '';
        const sources = [...list.matchAll(/file:\s*"([^"]+)"[^}]*?label:\s*"([^"]+)"/g)].map((m) => ({
          url: new URL(m[1], this.base).href,
          quality: m[2],
          isM3U8: false,
        }));
        if (sources.length) {
          // these redirect to other servers, which want the referrer too
          await registerHostHeaders(sources[0].url, { Referer: `${this.base}/embed/${player.id}` });
          for (const host of this.source.mediaHosts ?? [])
            await registerDomainHeaders(host, { Referer: `${this.base}/` });
          return { sources: sources.reverse() } as any; // best quality first
        }
      }
      return null;
    } catch (error) {
      console.log(`${this.source.name} episode lookup failed:`, error);
      return null;
    }
  };
}
