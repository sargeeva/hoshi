import { faChevronDown, faFilm, faPlay, faTrash } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Store from 'electron-store';
import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';

import { deleteDownloads, DownloadedAnime, DOWNLOADS_EVENT, getDownloads, isOffline } from '../../modules/downloads';
import { isPhone, LOCAL_FLAG, PLAY_CHOICE_EVENT } from '../../modules/downloadSettings';
import { logError } from '../../modules/errorLog';
import { getAnimeHistory } from '../../modules/history';
import { getLocalEntry } from '../../modules/localList';
import { closePlayer, leaveMiniplayer, openPlayer, updatePlayer } from '../../modules/playerSession';
import { getSourceFromProvider, setPlaybackSource } from '../../modules/providers/api';
import { ListAnimeData } from '../../types/anilistAPITypes';

/**
 * Phone: what's downloaded, to play or delete. Needs nothing from the
 * internet: the anime's page can't be opened without it.
 */

const STORE = new Store();

export const sizeText = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
export const plural = (count: number) => `${count} episode${count === 1 ? '' : 's'}`;

const pageOf = (anime: DownloadedAnime): ListAnimeData => {
  const known = getAnimeHistory(anime.id)?.data;
  const media: any = { ...(known?.media ?? anime.media ?? { id: anime.id, title: { english: anime.title } }) };
  const local = getLocalEntry(anime.id);
  if (local)
    media.mediaListEntry = {
      ...media.mediaListEntry,
      id: media.mediaListEntry?.id ?? anime.id,
      mediaId: anime.id,
      status: local.status,
      score: local.score,
      progress: local.progress,
    };
  return { id: null, mediaId: null, progress: null, media };
};

const play = async (anime: DownloadedAnime, episode: number) => {
  leaveMiniplayer();
  // the next episode follows this choice
  if ((STORE.get('dubbed') === true) !== anime.dubbed) {
    STORE.set('dubbed', anime.dubbed);
    window.dispatchEvent(new Event(PLAY_CHOICE_EVENT));
  }
  setPlaybackSource(LOCAL_FLAG);
  const owner = {};
  let left = false;
  const start = async () => {
    try {
      const source: any = await getSourceFromProvider(String(anime.id), episode, LOCAL_FLAG, anime.dubbed);
      if (!source) throw new Error('The file is gone');
      if (!left) updatePlayer(owner, { source });
    } catch (error) {
      logError('Playing a download failed', error);
      if (!left)
        updatePlayer(owner, {
          loading: false,
          externalError: { title: 'Could not play the download', message: 'The downloaded file could not be opened.', error },
        });
    }
  };
  openPlayer(owner, {
    source: null,
    listAnimeData: pageOf(anime),
    providerAnimeId: String(anime.id),
    pickedSource: LOCAL_FLAG,
    animeEpisodeNumber: episode,
    loading: true,
    externalError: null,
    onRetry: () => {
      updatePlayer(owner, { loading: true, externalError: null });
      start();
    },
    onLocalProgressChange: () => {},
    onCancelLoad: () => {
      left = true;
    },
    onClose: () => {
      left = true;
      // Continue Watching
      // eslint-disable-next-line global-require
      require('electron').ipcRenderer.send('update-section', 'history');
      closePlayer(owner);
      setPlaybackSource(null);
    },
  });
  await start();
};

const Cover: React.FC<{ url?: string }> = ({ url }) => {
  const [failed, setFailed] = useState(false);
  return url && !failed ? (
    <img src={url} alt="" onError={() => setFailed(true)} />
  ) : (
    <span className="downloaded-no-cover">
      <FontAwesomeIcon icon={faFilm} />
    </span>
  );
};

const Anime: React.FC<{ anime: DownloadedAnime }> = ({ anime }) => {
  const [open, setOpen] = useState(false);
  const size = anime.episodes.reduce((sum, e) => sum + e.size, 0);
  const erase = async (episodes?: number[]) => {
    const what = episodes ? `episode ${episodes[0]}` : `all ${plural(anime.episodes.length)}`;
    if (!window.confirm(`Delete ${what} of ${anime.title} from this phone?`)) return;
    await deleteDownloads(anime.id, anime.dubbed, episodes);
    toast(`Deleted ${what}`, { id: 'download-delete' });
  };
  return (
    <div className={`downloaded-anime ${open ? 'open' : ''}`}>
      <button className="downloaded-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Cover url={anime.cover} />
        <span className="downloaded-text">
          <b>{anime.title}</b>
          <span>
            {anime.dubbed ? 'Dub' : 'Sub'} · {plural(anime.episodes.length)} · {sizeText(size)}
          </span>
        </span>
        <FontAwesomeIcon className="downloaded-arrow" icon={faChevronDown} />
      </button>
      {open && (
        <div className="downloaded-episodes">
          {anime.episodes.map(({ episode, size: bytes }) => (
            <div key={episode} className="downloaded-episode">
              <button onClick={() => play(anime, episode)}>
                <FontAwesomeIcon icon={faPlay} />
                <span>Episode {episode}</span>
                <small>{sizeText(bytes)}</small>
              </button>
              <button className="downloaded-delete" aria-label={`Delete episode ${episode}`} onClick={() => erase([episode])}>
                <FontAwesomeIcon icon={faTrash} />
              </button>
            </div>
          ))}
          {anime.episodes.length > 1 && (
            <button className="downloaded-all" onClick={() => erase()}>
              Delete all
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export const DownloadedList: React.FC = () => (
  <div className="downloaded-list">
    {getDownloads().map((anime) => (
      <Anime key={`${anime.id}-${anime.dubbed}`} anime={anime} />
    ))}
  </div>
);

/** in the Library, and on top of Discover while there's no internet */
export const DownloadedSection: React.FC<{ offlineOnly?: boolean }> = ({ offlineOnly = false }) => {
  const [, setCount] = useState(0);
  useEffect(() => {
    const refresh = () => setCount((n) => n + 1);
    const events = [DOWNLOADS_EVENT, 'online', 'offline'];
    events.forEach((name) => window.addEventListener(name, refresh));
    return () => events.forEach((name) => window.removeEventListener(name, refresh));
  }, []);
  if (!isPhone || !getDownloads().length || (offlineOnly && !isOffline())) return null;
  return (
    <section className="downloaded-section">
      <h1>Downloaded</h1>
      {offlineOnly && <p>You're offline. These play without the internet.</p>}
      <DownloadedList />
    </section>
  );
};
