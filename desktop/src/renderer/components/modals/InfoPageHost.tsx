import { useEffect, useRef, useState } from 'react';

import { getAnimeInfo } from '../../../modules/anilist/anilistApi';
import { closeInfoPages } from '../../../modules/infoPage';
import { getLocalEntry } from '../../../modules/localList';
import { LastPlaying, takeLastPlaying } from '../../../modules/lastPlaying';
import { INFO_PAGE_EVENT } from '../../../modules/playerSession';
import { ListAnimeData } from '../../../types/anilistAPITypes';
import AnimeModal from './AnimeModal';

const pageOf = (media: ListAnimeData['media']): ListAnimeData => ({ id: null, mediaId: null, progress: null, media });

/** whether the page the user would see right now is already this anime's */
const isOnTop = (animeId: number) => {
  const open = [...document.querySelectorAll('.modal-page-wrapper.show-page')].filter(
    (element) => (element as HTMLElement).style.display !== 'none',
  );
  const page = open[open.length - 1]?.querySelector('.anime-page') as HTMLElement | null | undefined;
  return page?.dataset.animeId === String(animeId);
};

/**
 * Info page that belongs to no card: Back from the player opens the anime's
 * page here when the one it was started from is gone.
 */
const InfoPageHost: React.FC = () => {
  const [page, setPage] = useState<{
    key: number;
    data: ListAnimeData;
    loading: boolean;
    /** start this again, paused */
    resume?: LastPlaying;
  } | null>(null);
  const [show, setShow] = useState(false);
  const keys = useRef(0);

  const load = async (key: number, animeId: number, entry?: any) => {
    let media: any = null;
    try {
      media = await getAnimeInfo(animeId);
    } catch (error) {
      console.log('Loading anime details failed:', error);
    }
    setPage((current) => {
      if (current?.key !== key) return current;
      if (!media) return { ...current, loading: false };
      return {
        ...current,
        loading: false,
        data: { ...current.data, media: { ...media, mediaListEntry: entry ?? media.mediaListEntry } },
      };
    });
  };

  useEffect(() => {
    const onOpen = (event: Event) => {
      const data = (event as CustomEvent<ListAnimeData>).detail;
      const { media } = data;
      if (!media?.id || isOnTop(media.id)) return;
      const key = ++keys.current;
      const loading = media.relations === undefined;
      setPage({ key, data, loading });
      setShow(true);
      if (loading) load(key, media.id, media.mediaListEntry);
    };
    window.addEventListener(INFO_PAGE_EVENT, onOpen);

    // what was playing when Hoshi was closed (Settings > Playback)
    const previous = takeLastPlaying();
    if (previous) {
      const { anime, last } = previous;
      const local = getLocalEntry(last.animeId);
      if (local && anime.media.mediaListEntry)
        Object.assign(anime.media.mediaListEntry, {
          status: local.status,
          score: local.score,
          progress: local.progress,
        });
      const key = ++keys.current;
      const loading = anime.media.relations === undefined;
      setPage({ key, data: anime, loading, resume: last });
      setShow(!last.mini);
      if (loading) load(key, last.animeId, anime.media.mediaListEntry);
    }
    return () => window.removeEventListener(INFO_PAGE_EVENT, onOpen);
  }, []);

  // the navigation stays usable next to a full page; using it leaves the page
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.('nav.main') || !target.closest('a, li, .img-wrapper')) return;
      if (document.querySelector('.modal-page-wrapper.show-page > .anime-page.full')) closeInfoPages();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  const switchAnime = async (animeId: number) => {
    try {
      const media = await getAnimeInfo(animeId);
      if (media) setPage({ key: ++keys.current, data: pageOf(media), loading: false });
    } catch (error) {
      console.log('Switching season failed:', error);
    }
  };

  if (!page) return null;
  return (
    <AnimeModal
      key={page.key}
      listAnimeData={page.data}
      show={show}
      detailsLoading={page.loading}
      resume={page.resume}
      onSwitchAnime={switchAnime}
      onClose={() => setShow(false)}
    />
  );
};

export default InfoPageHost;
