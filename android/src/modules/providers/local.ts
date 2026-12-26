import { getDownloadFolder } from '../downloadSettings';

/** "Local": the episodes in the download folder (../downloads.ts), by AniList id */
export default class LocalAPI {
  matchByAniList = (media: any) =>
    media?.id
      ? ({
          id: String(media.id),
          title: media.title?.english ?? media.title?.romaji ?? String(media.id),
          image: media.coverImage?.large ?? media.coverImage?.medium,
        } as any)
      : null;

  searchInProvider = async () => [];

  searchMatchInProvider = async () => null;

  /** only what matches the Sub / Dub choice; anything else is up to the other sources */
  getEpisodeSource = async (anilistId: string, episode: number, dubbed: boolean) => {
    // eslint-disable-next-line global-require
    const { ipcRenderer } = require('electron');
    const found = await ipcRenderer.invoke('download-play', await getDownloadFolder(), Number(anilistId), episode, dubbed);
    if (!found) return null;
    return {
      sources: [{ url: found.url, isM3U8: false, quality: 'default' }],
      subtitles: found.subtitles,
      headers: {},
    } as any;
  };
}
