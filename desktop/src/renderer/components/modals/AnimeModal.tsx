import { setNextTorrent } from '../../../modules/providers/torrent';
import './styles/AnimeModal.css';

import { faArrowLeft, faCircleExclamation, faStar, faTv, faVolumeHigh, faVolumeXmark, faXmark } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import axios from 'axios';
import Store from 'electron-store';
import React, { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import toast from 'react-hot-toast';

import { EPISODES_INFO_URL } from '../../../constants/utils';
import { AnimeExtras, getAnimeExtras, getAnimeInfo } from '../../../modules/anilist/anilistApi';
import { LastPlaying } from '../../../modules/lastPlaying';
import { ensureChosenSource, resolveSource } from '../../../modules/providers/custom';
import { closeInfoPages, isInfoPageFull } from '../../../modules/infoPage';
import { getAnimeHistory, setAnimeHistory } from '../../../modules/history';
import {
  getPlaybackSource,
  getSourceFromProvider,
  searchAutomaticMatchInProvider,
  setPlaybackSource,
} from '../../../modules/providers/api';
import {
  announceFallback,
  findFallbackSource,
  hasFallbackLeft,
  setSourceHealth,
} from '../../../modules/providers/fallback';
import {
  getProviderSearchMatch,
  setProviderSearchMatch,
} from '../../../modules/storeVariables';
import { getSourceOptions, Provider } from '../../tabs/Tab4';
import {
  getParsedFormat,
  getParsedMeanScore,
  getProgress,
  getTitle,
  getUrlByCoverType,
  relationsToListAnimeData,
} from '../../../modules/utils';
import { ListAnimeData } from '../../../types/anilistAPITypes';
import { MediaFormat, MediaTypes, RelationTypes } from '../../../types/anilistGraphQLTypes';
import { EpisodeInfo } from '../../../types/types';
import AnimeSections from '../AnimeSections';
import { ButtonCircle } from '../Buttons';
import {
  closePlayer,
  isPlayerOpen,
  leaveMiniplayer,
  openPlayer,
  setPlayerMini,
  startPaused,
  updatePlayer,
} from '../../../modules/playerSession';
import { logError, withTimeout } from '../../../modules/errorLog';

/** give up looking for a stream after this long */
const SOURCE_TIMEOUT_MS = 45000;
import {
  AnimeModalDescription,
  AnimeModalEpisodes,
  AnimeModalAudioCounts,
  AnimeModalRating,
  AnimeModalGenres,
  AnimeModalRelease,
  AnimeModalCountry,
  AnimeModalStudios,
  SearchFilter,
  AnimeModalOtherTitles,
  AnimeModalTags,
  openSearchWith,
  AnimeModalStatus,
  AnimeModalWatchButtons,
} from './AnimeModalElements';
import AniListWait from '../AniListWait';
import AutomaticProviderSearchModal from './AutomaticProviderSearchModal';
import Discussions from './Discussions';
import EpisodesSection from './EpisodesSection';
import { ModalPage, ModalPageShadow } from './Modal';

const modalsRoot = document.getElementById('modals-root');
const STORE = new Store();
const style = getComputedStyle(document.body);

interface AnimeModalProps {
  listAnimeData: ListAnimeData;
  show: boolean;
  onClose: () => void;
  /** opened with a card's data; the full details are on their way */
  detailsLoading?: boolean;
  /** play this right away, paused (it was on when Hoshi was closed) */
  resume?: LastPlaying;
  /** swap the page to another season / movie / special of the franchise */
  onSwitchAnime?: (animeId: number) => Promise<void> | void;
  ref?: React.RefObject<HTMLDivElement>;
}

const AnimeModal: React.FC<AnimeModalProps> = ({
  listAnimeData,
  show,
  onClose,
  detailsLoading = false,
  resume,
  onSwitchAnime,
  ref,
}) => {
  const modalRef = useRef<HTMLDivElement>(null);
  const full = isInfoPageFull();
  const trailerRef = useRef<HTMLVideoElement>(null);

  // trailer
  const [trailer, setTrailer] = useState<boolean>(true);
  const [trailerVolumeOn, setTrailerVolumeOn] = useState<boolean>(false);
  const [canRePlayTrailer, setCanRePlayTrailer] = useState<boolean>(false);

  // episodes info
  const [episodesInfoHasFetched, setEpisodesInfoHasFetched] =
    useState<boolean>(false);
  const [episodesInfo, setEpisodesInfo] = useState<EpisodeInfo[]>();

  // before player: search provider matching
  const [showAutomaticProviderSerchModal, setShowAutomaticProviderSerchModal] =
    useState<boolean>(false);
  // "Wrong show?" from the player: pick the right entry on this source
  const [wrongShowFlag, setWrongShowFlag] = useState<string | null>(null);

  // player
  // (it lives at the top of the app and can outlast this page, so what it
  // shows is kept in modules/playerSession.ts, not in this component's state)
  const owner = useRef({}).current;
  const [animeEpisodeNumber, setAnimeEpisodeNumberState] = useState<number>(0);
  const playing = useRef<{ episode: number; providerAnimeId?: string }>({ episode: 0 }).current;
  const setAnimeEpisodeNumber = (episode: number) => {
    playing.episode = episode;
    setAnimeEpisodeNumberState(episode);
    updatePlayer(owner, { animeEpisodeNumber: episode });
  };
  const setProviderAnimeId = (id: string) => {
    playing.providerAnimeId = id;
    updatePlayer(owner, { providerAnimeId: id });
  };

  // other
  const [localProgress, setLocalProgress] = useState<number>();
  const [alternativeBanner, setAlternativeBanner] = useState<string>();
  const playAttempt = useRef<number>(0);
  const [relatedAnime, setRelatedAnime] = useState<ListAnimeData[]>();
  // studios, producers and spoiler-free tags (small extra query)
  const [extras, setExtras] = useState<AnimeExtras | null>(null);
  const [recommendedAnime, setRecommendedAnime] = useState<ListAnimeData[]>();
  const [tab, setTab] = useState<'episodes' | 'discussions'>('episodes');
  const [lastFetchedId, setLastFetchedId] = useState<number>();
  const [onScreen, setOnScreen] = useState<boolean>(true);

  const updateListAnimeData = async () => {
    if (
      !listAnimeData.media?.relations ||
      !listAnimeData.media?.recommendations
    ) {
      if (lastFetchedId === listAnimeData.media.id) return;

      setLastFetchedId(listAnimeData.media.id);

      listAnimeData = {
        id: null,
        mediaId: null,
        progress: null,
        media: await getAnimeInfo(listAnimeData.media.id),
      };

      setLocalProgress(getProgress(listAnimeData.media));
    }
  };

  const getRecommendedAnime = () => {
    const nodes = listAnimeData.media.recommendations?.nodes;
    if (!nodes) return;
    setRecommendedAnime(
      nodes.map((value) => {
        return {
          id: null,
          mediaId: null,
          progress: null,
          media: value.mediaRecommendation,
        };
      }),
    );
  };

  const getRelatedAnime = () => {
    const edges = listAnimeData.media.relations?.edges;
    if (!edges) return;

    const list = edges
      .filter((value) => value.node.type === MediaTypes.Anime)
      .map((value) => {
        value.node.format =
          value.node.format?.substring(0, 2) === 'TV' ||
          value.relationType === RelationTypes.Sequel ||
          value.relationType === RelationTypes.Prequel ||
          value.relationType === RelationTypes.Alternative ||
          // value.relationType === RelationTypes.SideStory ||
          value.relationType === RelationTypes.Parent ||
          value.relationType === RelationTypes.SpinOff
            ? (value.relationType as MediaFormat)
            : value.node.format;

        return value;
      });

    setRelatedAnime(relationsToListAnimeData(list));
  };

  useEffect(() => {
    if (!episodesInfoHasFetched) fetchEpisodesInfo();
  }, []);

  // the page is gone: its "Wrong show?" window can't open any more
  useEffect(() => () => updatePlayer(owner, { onWrongShow: undefined }), []);

  useEffect(() => {
    if (!show || !listAnimeData.media.id) return;
    let cancelled = false;
    getAnimeExtras(listAnimeData.media.id)
      .then((result) => !cancelled && setExtras(result))
      .catch((error) => console.log('Loading studios / tags failed:', error));
    return () => {
      cancelled = true;
    };
  }, [show, listAnimeData.media.id]);

  // genre, tag, season, studio click: close the info page and open Search with it selected
  const searchFor = (filter: SearchFilter) => {
    if (full) closeInfoPages();
    else closeModal(false);
    openSearchWith(filter);
  };

  useEffect(() => {
    if (show && !detailsLoading) {
      setData();
      (async () => {
        await updateListAnimeData();
        getRelatedAnime();
        getRecommendedAnime();
      })().catch((error) => console.log('Loading anime details failed:', error));
    }
  }, [show, detailsLoading]);

  useEffect(() => {
    if (!onScreen) return;
    try {
      if (show && trailerRef.current && canRePlayTrailer)
        trailerRef.current.play();
      setTrailerVolumeOn(STORE.get('trailer_volume_on') as boolean);
    } catch (error) {
      console.log(error);
    }
  }, [show]);

  const closeModal = (updateSection: boolean = true) => {
    if (trailerRef.current) {
      trailerRef.current.pause();
      setTimeout(() => {
        if (trailerRef.current) trailerRef.current.currentTime = 0;
      }, 400);
    }

    // if (updateSection) ipcRenderer.send('update-section', 'history');

    onClose();
  };

  // close modal by clicking shadow area
  const handleClickOutside = (event: any) => {
    if (!onScreen || full) return;
    // selecting the name to copy it, and let go outside the card
    if (window.getSelection()?.toString()) return;
    if (!modalRef.current?.contains(event.target as Node)) {
      closeModal();
    }
  };

  const setData = async () => {
    const animeId = listAnimeData.media.id as number;
    setLocalProgress(getProgress(listAnimeData.media));

    if (listAnimeData.media.nextAiringEpisode !== null) {
      const nextAiringEpisode = listAnimeData.media.nextAiringEpisode;
      if (nextAiringEpisode) {
        const currentTime = Date.now() / 1000;
        nextAiringEpisode.timeUntilAiring = nextAiringEpisode.airingAt
          ? nextAiringEpisode.airingAt - currentTime
          : nextAiringEpisode.timeUntilAiring;
        if (
          nextAiringEpisode.timeUntilAiring < 0 ||
          !nextAiringEpisode.airingAt
        ) {
          /* Not updated history entry. */
          const entry = getAnimeHistory(animeId);
          console.log(entry);
          if (entry) {
            listAnimeData.media = await getAnimeInfo(animeId);
            entry.data = listAnimeData;
            setAnimeHistory(entry);
          }
        }
      }
    }
  };

  const fetchEpisodesInfo = async () => {
    if (STORE.get('light_mode') as boolean) {
      setEpisodesInfoHasFetched(true);
      return;
    }

    axios
      .get(`${EPISODES_INFO_URL}${listAnimeData.media.id}`)
      .then((data) => {
        if (data.data && data.data.episodes)
          setEpisodesInfo(data.data.episodes);
        data.data.images &&
          setAlternativeBanner(
            getUrlByCoverType(data.data.images, 'fanart') ?? undefined,
          );
        setEpisodesInfoHasFetched(true);
      })
      .catch(() => {
        setEpisodesInfoHasFetched(true);
      });
  };

  const handleTrailerPlay = () => {
    if (trailerRef.current) {
      // an episode is on in the miniplayer
      if (isPlayerOpen()) {
        trailerRef.current.pause();
        return;
      }
      trailerRef.current.volume = trailerVolumeOn ? 1 : 0;
    }
  };

  const handleTrailerLoad = () => {
    try {
      if (trailerRef.current) trailerRef.current.play();
      setCanRePlayTrailer(true);
    } catch (error) {
      console.log(error);
    }
  };

  const handleTrailerError = () => {
    setTrailer(false);
  };

  const toggleTrailerVolume = () => {
    const volumeOn = !trailerVolumeOn;

    if (trailerRef.current) {
      trailerRef.current.volume = volumeOn ? 1 : 0;
      setTrailerVolumeOn(volumeOn);
      STORE.set('trailer_volume_on', volumeOn);
    }
  };

  // automatic anilist-provider matching search
  const searchMatch = async (episode: number) => {
    // sources can change without a restart (torrents turned on, a sync)
    ensureChosenSource();
    if (!resolveSource(STORE.get('source_flag') as string)) {
      toast(
        (t) => (
          <button
            className="toast-link"
            onClick={() => {
              toast.dismiss(t.id);
              window.dispatchEvent(new CustomEvent('open-settings', { detail: { page: 'Sources' } }));
            }}
          >
            No source to play from. <b>Add a source list in Settings</b>
          </button>
        ),
        { id: 'no-sources', duration: 7000 },
      );
      return;
    }
    leaveMiniplayer();
    setAnimeEpisodeNumber(episode);
    setPlaybackSource(null);
    const provider = STORE.get('source_flag') as Provider;

    // one source only, or "remember the selected source" is on (default):
    // match it and play right away
    if (getSourceOptions().length === 1 || STORE.get('remember_source') !== false) {
      try {
        const dubbed = STORE.get('dubbed') as boolean;
        const anilistId = listAnimeData.media.id!;
        const cached = getProviderSearchMatch(anilistId, provider, dubbed);
        const match =
          cached ?? (await searchAutomaticMatchInProvider(listAnimeData, episode));
        if (match?.id) {
          if (!cached) setProviderSearchMatch(anilistId, provider, dubbed, match);
          playEpisode(String(match.id), episode, provider);
          return;
        }
      } catch (error) {
        logError('Automatic source match failed', error);
      }

      // the source doesn't have the show: try the other sources
      if (hasFallbackLeft([provider])) {
        const attempt = startLoading();
        if (await playFromFallback([provider], episode, attempt)) return;
        if (attempt !== playAttempt.current) return;
        closePlayer(owner);
      }
    }

    // several sources, or no automatic match: let the user pick
    setShowAutomaticProviderSerchModal(true);
  };

  /** opens the player on its loading screen; returns the attempt number */
  const startLoading = () => {
    if (trailerRef.current) trailerRef.current.pause();
    const attempt = ++playAttempt.current;
    openPlayer(owner, {
      source: null,
      listAnimeData,
      providerAnimeId: playing.providerAnimeId,
      episodesInfo,
      animeEpisodeNumber: playing.episode,
      loading: true,
      externalError: null,
      onRetry: () =>
        playing.providerAnimeId &&
        playEpisode(playing.providerAnimeId, playing.episode, getPlaybackSource()),
      onLocalProgressChange: handleLocalProgressChange,
      onClose: handlePlayerClose,
      onCancelLoad: () => {
        playAttempt.current++;
      },
      onWrongShow: handleWrongShow,
    });
    return attempt;
  };

  /** tries the other sources; true once one of them is playing */
  const playFromFallback = async (
    failed: string[],
    episode: number,
    attempt: number,
  ): Promise<boolean> => {
    const found = await findFallbackSource({
      listAnimeData,
      episode,
      failed,
      isCancelled: () => attempt !== playAttempt.current,
      onTry: announceFallback,
    });
    if (!found || attempt !== playAttempt.current) return false;
    setPlaybackSource(found.flag);
    setProviderAnimeId(found.providerAnimeId);
    updatePlayer(owner, { source: found.video });
    return true;
  };

  const playEpisode = async (
    provAnimeId: string,
    episodeOverride?: number,
    flag: string = STORE.get('source_flag') as string,
  ) => {
    leaveMiniplayer();
    const episodeToPlay = episodeOverride ?? animeEpisodeNumber;
    setAnimeEpisodeNumber(episodeToPlay);
    setPlaybackSource(flag);
    const attempt = startLoading();
    setProviderAnimeId(provAnimeId);

    const context = {
      anime: listAnimeData.media.title?.english ?? listAnimeData.media.title?.romaji,
      anilistId: listAnimeData.media.id,
      providerAnimeId: provAnimeId,
      episode: episodeToPlay,
    };

    let video: any = null;
    let failure: unknown = null;
    try {
      video = await withTimeout(
        getSourceFromProvider(provAnimeId, episodeToPlay, flag),
        // torrents need peers before they can start
        // torrents: the user may take a while in the choose-torrent popup
        flag === 'TORRENT' ? 30 * 60 * 1000 : SOURCE_TIMEOUT_MS,
        'Finding a stream',
      );
    } catch (error) {
      failure = error;
      logError('Loading episode failed', error);
    }
    if (attempt !== playAttempt.current) return; // closed or retried meanwhile
    if (video && (video.sources?.length || video.embed)) {
      setSourceHealth(listAnimeData.media.id!, episodeToPlay, flag, true);
      updatePlayer(owner, { source: video });
      return;
    }

    // nothing here: try the other sources before giving up
    if (hasFallbackLeft([flag]) && (await playFromFallback([flag], episodeToPlay, attempt)))
      return;
    if (attempt !== playAttempt.current) return;

    updatePlayer(owner, {
      loading: false,
      externalError: failure
        ? {
            title: 'Could not load the episode',
            message: 'Something went wrong while finding a stream for this episode.',
            error: failure,
            context,
          }
        : {
            title: 'No stream found',
            message: `No source has a playable stream for episode ${episodeToPlay}. Try another source in Settings, or test this one in Settings > Sources.`,
            context,
          },
    });
  };

  // what was on when Hoshi was closed; the episode names come first, the
  // player only takes them when it opens
  const resumed = useRef(false);
  useEffect(() => {
    if (!resume || resumed.current) return undefined;
    const start = async () => {
      if (resumed.current) return;
      resumed.current = true;
      if (isPlayerOpen()) return; // something else was started meanwhile
      const { episode, flag, torrent, mini } = resume;
      const id = listAnimeData.media.id!;
      const match = getProviderSearchMatch(id, flag as Provider, STORE.get('dubbed') as boolean);
      if (flag === 'TORRENT' && torrent) setNextTorrent(torrent);
      startPaused(true);
      if (flag === 'TORRENT') playEpisode(String(id), episode, flag);
      else if (match?.id) playEpisode(String(match.id), episode, flag);
      else await searchMatch(episode);
      if (mini) setPlayerMini(true);
    };
    if (episodesInfoHasFetched) {
      start();
      return undefined;
    }
    const timer = setTimeout(start, 4000);
    return () => clearTimeout(timer);
  }, [episodesInfoHasFetched]);

  /** "Wrong show?" in the player: close it and pick the right entry */
  const handleWrongShow = (episode: number, flag: string) => {
    setAnimeEpisodeNumber(episode);
    setWrongShowFlag(flag);
    setShowAutomaticProviderSerchModal(true);
  };

  const handleLocalProgressChange = (localProgress: number) => {
    setLocalProgress(localProgress);
  };

  const handlePlayerClose = () => {
    playAttempt.current++; // ignore any lookup still running
    // refresh Continue Watching with what was just watched
    try {
      // eslint-disable-next-line global-require
      require('electron').ipcRenderer.send('update-section', 'history');
    } catch (error) {
      console.log(error);
    }
    closePlayer(owner);
    setPlaybackSource(null);
  };

  // tabs with the episodes and discussions: under the details on a card,
  // next to them on a full page
  const below = (
    <>
      <div className="page-tabs">
        <button className={tab === 'episodes' ? 'on' : ''} onClick={() => setTab('episodes')}>
          Episodes
        </button>
        <button className={tab === 'discussions' ? 'on' : ''} onClick={() => setTab('discussions')}>
          Discussions
        </button>
      </div>
      {tab === 'discussions' && listAnimeData.media.id && (
        <Discussions key={listAnimeData.media.id} animeId={listAnimeData.media.id} />
      )}
      <div style={{ display: tab === 'episodes' ? 'contents' : 'none' }}>
        <EpisodesSection
          episodesInfo={episodesInfo}
          episodesInfoHasFetched={episodesInfoHasFetched}
          listAnimeData={listAnimeData}
          loading={false} // the player has its own loading screen
          onPlay={searchMatch}
          onSwitchAnime={onSwitchAnime}
        />
        {((relatedAnime && relatedAnime.length > 0) ||
          (recommendedAnime && recommendedAnime.length > 0)) && (
          <AnimeSections
            id={'recommended'}
            selectedLabel={(relatedAnime && 'Related') || 'Recommended'}
            onClick={() => {
              if (full) {
                // it opens on top; Back returns here
                trailerRef.current?.pause();
                return;
              }
              setOnScreen(false);
              closeModal(false);
            }}
            options={[
              {
                label: 'Related',
                value: relatedAnime === undefined ? [] : relatedAnime,
              },
              {
                label: 'Recommended',
                value:
                  recommendedAnime === undefined ? [] : recommendedAnime,
              },
            ]}
          />
        )}
      </div>
    </>
  );
  const cover = listAnimeData.media.coverImage;

  return ReactDOM.createPortal(
    <>
      <AutomaticProviderSearchModal
        show={showAutomaticProviderSerchModal}
        onClose={() => {
          setShowAutomaticProviderSerchModal(false);
          setWrongShowFlag(null);
        }}
        listAnimeData={listAnimeData}
        episode={animeEpisodeNumber}
        wrongShowFlag={wrongShowFlag}
        onPlay={(id, flag) => playEpisode(id, animeEpisodeNumber, flag)}
      />

      {!full && <ModalPageShadow show={show} />}
      <ModalPage modalRef={ref} show={show} closeModal={closeModal}>
        <div className={`anime-page ${full ? 'full' : ''}`} data-anime-id={listAnimeData.media.id} onClick={handleClickOutside}>
          <div className="content-wrapper" ref={modalRef}>
            <button className="exit" onClick={() => closeModal()} title={full ? 'Back (Esc)' : undefined}>
              <FontAwesomeIcon className="i" icon={full ? faArrowLeft : faXmark} />
              {full && <span>Back</span>}
            </button>

            <div className="up">
              <AnimeModalWatchButtons
                listAnimeData={listAnimeData}
                localProgress={localProgress}
                onPlay={searchMatch}
                loading={false} // loading disabled
              />

              {canRePlayTrailer && (
                <div className="trailer-volume show-trailer">
                  <ButtonCircle
                    icon={trailerVolumeOn ? faVolumeHigh : faVolumeXmark}
                    tint="empty"
                    shadow
                    tooltipText={trailerVolumeOn ? 'Volume off' : 'Volume on'}
                    onClick={toggleTrailerVolume}
                  />
                </div>
              )}

              {trailer && listAnimeData.media.trailer?.id && (
                <div
                  className={`trailer-wrapper ${
                    canRePlayTrailer ? 'show-opacity' : ''
                  }`}
                >
                  <video
                    ref={trailerRef}
                    src={`https://inv.tux.pizza/latest_version?id=${listAnimeData.media.trailer?.id}&itag=18`}
                    className="trailer"
                    preload="none"
                    loop
                    playsInline
                    autoPlay
                    onPlay={handleTrailerPlay}
                    onLoadedMetadata={handleTrailerLoad}
                    onError={handleTrailerError}
                  />
                </div>
              )}

              <div className="banner-wrapper">
                {(alternativeBanner || listAnimeData.media.bannerImage) &&
                episodesInfoHasFetched ? (
                  <img
                    src={alternativeBanner || listAnimeData.media.bannerImage}
                    className="banner show-opacity"
                    alt="Banner"
                  />
                ) : null}
              </div>
            </div>

            <div className="content">
              <div className="left">
                <h1 className="title">{getTitle(listAnimeData.media)}</h1>
                <ul className="info">
                  {listAnimeData.media.isAdult && (
                    <li style={{ color: '#ff6b6b' }}>
                      <FontAwesomeIcon
                        className="i"
                        icon={faCircleExclamation}
                        style={{ marginRight: 7 }}
                      />
                      Adults
                    </li>
                  )}
                  <li style={{ color: '#e5a639' }}>
                    <FontAwesomeIcon
                      className="i"
                      icon={faStar}
                      style={{ marginRight: 7 }}
                    />
                    {getParsedMeanScore(listAnimeData.media)}%
                  </li>
                  <AnimeModalStatus status={listAnimeData.media.status} />
                  <li>
                    <FontAwesomeIcon
                      className="i"
                      icon={faTv}
                      style={{ marginRight: 7 }}
                    />
                    {getParsedFormat(listAnimeData.media.format)}
                  </li>
                  <AnimeModalEpisodes listAnimeData={listAnimeData} />
                  <AnimeModalAudioCounts listAnimeData={listAnimeData} />
                </ul>
                <AnimeModalRating listAnimeData={listAnimeData} />
                {detailsLoading ? (
                  <AniListWait text="Loading details..." />
                ) : (
                  <AnimeModalDescription listAnimeData={listAnimeData} />
                )}
                {full && below}
              </div>
              <div className="right">
                {full && (cover?.extraLarge || cover?.large) && (
                  <img className="page-cover" src={cover.extraLarge || cover.large} alt="" />
                )}
                <AnimeModalRelease media={listAnimeData.media} onSearch={searchFor} />
                <AnimeModalCountry country={extras?.country} onSearch={searchFor} />
                <AnimeModalStudios
                  label="Studios"
                  studios={extras?.studios ?? []}
                  main
                  onSearch={searchFor}
                />
                <AnimeModalStudios
                  label="Producers"
                  studios={extras?.producers ?? []}
                  main={false}
                  onSearch={searchFor}
                />
                <AnimeModalGenres
                  genres={listAnimeData.media.genres ?? []}
                  onSearch={searchFor}
                />
                <AnimeModalTags
                  tags={
                    extras?.tags ??
                    ((listAnimeData.media as any).tags ?? []).map((t: any) => ({
                      name: t.name,
                      rank: t.rank ?? 0,
                      isAdult: !!t.isAdult,
                    }))
                  }
                  onSearch={searchFor}
                />
                <AnimeModalOtherTitles
                  synonyms={listAnimeData.media.synonyms ?? []}
                />
              </div>
            </div>
            {!full && below}
          </div>
        </div>
      </ModalPage>
    </>,
    modalsRoot!,
  );
};

export default AnimeModal;
