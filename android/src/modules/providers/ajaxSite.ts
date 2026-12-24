import axios from 'axios';
import {
  UnifiedMediaResult,
  UnifiedSources,
} from '../../types/streamTypes';

import { embedOrSniffed, registerHostHeaders } from './custom';

/**
 * Reader "ajax-site": sites whose API returns HTML inside JSON. The chain is
 *   search  -> /ajax/anime/search?keyword=      (links to /watch/<slug>)
 *   anime   -> /watch/<slug>                    (data-id = internal anime id)
 *   episodes-> /ajax/episode/list/<id>          (<a data-num data-ids>)
 *   servers -> /ajax/server/list?servers=<ids>  (data-type sub|dub, data-link-id)
 *   player  -> /ajax/server?get=<link-id>       ({ result: { url } })
 * The player is shown in embed mode. It refuses sandboxed frames,
 * so it's embedded without a sandbox; the app blocks its pop-ups and stops
 * it from navigating the app window instead (see main.ts).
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

const resultHtml = (data: any): string =>
  typeof data?.result === 'string' ? data.result : data?.result?.html ?? data?.html ?? '';

export default class AjaxSiteAPI {
  private readonly base: string;

  private animeIds = new Map<string, string>();

  constructor(base: string) {
    this.base = base.replace(/\/+$/, '');
  }

  private request = async (path: string, json = true) => {
    const url = `${this.base}${path}`;
    // the site's API only answers requests that come "from" the site
    await registerHostHeaders(url, { Referer: `${this.base}/` });
    const response = await axios.get(url, {
      timeout: 20000,
      headers: json ? { 'X-Requested-With': 'XMLHttpRequest' } : {},
      responseType: json ? 'json' : 'text',
    });
    return response.data;
  };

  searchInProvider = async (
    query: string,
    _dubbed: boolean,
  ): Promise<UnifiedMediaResult[] | null> => {
    try {
      const data = await this.request(`/ajax/anime/search?keyword=${encodeURIComponent(query)}`);
      const html = resultHtml(data);
      const results: any[] = [];
      for (const block of html.split(/<a\s+class="item"/).slice(1)) {
        const slug = block.match(/href="[^"]*\/watch\/([^"\/?#]+)"/)?.[1];
        const title = block.match(/class="name[^"]*"[^>]*>([^<]+)</)?.[1];
        if (!slug || !title) continue;
        const image = block.match(/<img[^>]+src="([^"]+)"/)?.[1];
        const year = block.match(/class="dot">\s*(\d{4})\s*</)?.[1];
        const altTitle = block.match(/data-jp="([^"]+)"/)?.[1];
        results.push({
          id: slug,
          title: decodeEntities(title),
          altTitle: altTitle ? decodeEntities(altTitle) : undefined,
          image,
          releaseDate: year,
        });
      }
      return results;
    } catch (error) {
      console.log('ajax-site search failed:', error);
      return null;
    }
  };

  searchMatchInProvider = async (
    animeTitles: string[],
    index: number,
    dubbed: boolean,
    releaseDate: number,
  ): Promise<UnifiedMediaResult | null> => {
    // 1) an exact title match under ANY of the titles: the site's search
    //    returns only a few results, so one title can miss the right entry
    //    (e.g. "Sousou no Frieren" lists only the sequels and a mini anime,
    //    while "Frieren: Beyond Journey's End" finds season 1)
    const searched: { wanted: string; results: any[] }[] = [];
    for (const animeSearch of animeTitles) {
      const results = await this.searchInProvider(animeSearch, dubbed);
      if (!results?.length) continue;
      const wanted = normalizeTitle(animeSearch);
      searched.push({ wanted, results });
      const exact = results.filter(
        (r: any) =>
          normalizeTitle(r.title) === wanted ||
          (r.altTitle && normalizeTitle(r.altTitle) === wanted),
      )[index];
      if (exact) return exact;
    }
    // 2) same year, closest title (fewest extra words; never a different
    //    season / mini anime / special when a plainer one exists)
    const extraWords = (r: any, wanted: string) =>
      Math.min(
        ...[r.title, r.altTitle]
          .filter(Boolean)
          .map((t: string) => normalizeTitle(t))
          .map((t: string) =>
            t.includes(wanted) ? t.split(' ').length - wanted.split(' ').length : 99,
          ),
      );
    for (const { wanted, results } of searched) {
      const sameYear = results
        .filter((r: any) => String(r.releaseDate) === String(releaseDate))
        .filter((r: any) => extraWords(r, wanted) < 99)
        .sort((a: any, b: any) => extraWords(a, wanted) - extraWords(b, wanted));
      if (sameYear[index]) return sameYear[index];
    }
    return null;
  };

  private animeIdFor = async (slug: string) => {
    const cached = this.animeIds.get(slug);
    if (cached) return cached;
    const page: string = await this.request(`/watch/${slug}`, false);
    const id =
      page.match(/data-anime-id="(\d+)"/)?.[1] ??
      page.match(/id="watch-page"[^>]*data-id="(\d+)"/)?.[1] ??
      page.match(/data-id="(\d+)"/)?.[1];
    if (!id) throw new Error('Could not find the anime on the site page.');
    this.animeIds.set(slug, id);
    return id;
  };

  getEpisodeSource = async (
    slug: string,
    episode: number,
    dubbed: boolean,
  ): Promise<UnifiedSources | null> => {
    try {
      const animeId = await this.animeIdFor(slug);
      const list = resultHtml(await this.request(`/ajax/episode/list/${animeId}`));
      const episodes = [...list.matchAll(/<a\b[^>]*>/g)]
        .map((m) => m[0])
        .map((tag) => ({
          num: Number(tag.match(/data-num="(\d+)"/)?.[1]),
          ids: tag.match(/data-ids="([^"]+)"/)?.[1],
        }))
        .filter((e) => e.ids && Number.isFinite(e.num));
      const ep = episodes.find((e) => e.num === episode);
      if (!ep) return null;

      const serverHtml = resultHtml(
        await this.request(`/ajax/server/list?servers=${encodeURIComponent(ep.ids!)}`),
      );
      const servers: { type: string; link: string; name: string }[] = [];
      for (const block of serverHtml.split(/data-type="/).slice(1)) {
        const type = block.slice(0, block.indexOf('"')).toLowerCase();
        for (const m of block.matchAll(/data-link-id="([^"]+)"[^>]*>([^<]*)</g))
          servers.push({ type, link: m[1], name: m[2].trim() });
      }
      const want = dubbed ? 'dub' : 'sub';
      const ordered = [
        ...servers.filter((s) => s.type === want),
        ...servers.filter((s) => s.type !== want),
      ];

      for (const server of ordered) {
        // eslint-disable-next-line no-await-in-loop
        const data = await this.request(`/ajax/server?get=${encodeURIComponent(server.link)}`);
        const url: string | undefined = data?.result?.url;
        if (typeof url === 'string' && /^https?:\/\//.test(url)) {
          // the player expects to be loaded from the site
          await registerHostHeaders(url, { Referer: `${this.base}/` });
          // pulled into Hoshi's player when possible
          return embedOrSniffed(this.base.replace(/^https?:\/\/(www\.)?/, ''), url, true, `${this.base}/`);
        }
      }
      return null;
    } catch (error) {
      console.log('ajax-site episode lookup failed:', error);
      return null;
    }
  };
}
