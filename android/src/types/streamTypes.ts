/** what the source readers hand to the player */

export interface IVideo {
  url: string;
  quality?: string;
  isM3U8?: boolean;
  size?: number;
  [key: string]: any;
}
export interface ISubtitle {
  id?: string;
  url: string;
  lang: string;
}
export interface ISource {
  headers?: { [key: string]: string };
  intro?: { start: number; end: number };
  outro?: { start: number; end: number };
  subtitles?: ISubtitle[];
  sources: IVideo[];
  download?: string;
  embedURL?: string;
  [key: string]: any;
}

export interface UnifiedMediaResult {
  id: string;
  title: string;
  image?: string;
  [key: string]: any;
}
export interface UnifiedEpisode {
  id: string;
  number: number;
  title?: string;
  [key: string]: any;
}
export interface UnifiedEpisodeResult {
  episodes?: UnifiedEpisode[];
  [key: string]: any;
}
export interface UnifiedSources {
  sources: { url: string; quality?: string; isM3U8?: boolean; [key: string]: any }[];
  subtitles?: { url: string; lang: string; [key: string]: any }[];
  headers?: { [key: string]: string };
  intro?: { start: number; end: number };
  outro?: { start: number; end: number };
  [key: string]: any;
}
export type UnifiedSubtitle = { url: string; lang: string };
