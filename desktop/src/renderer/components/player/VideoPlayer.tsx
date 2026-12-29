import { attachAudio, AudioChoice, AudioHandle, forgetAudio, pickAudio, rememberAudio } from './audioTracks';
import './styles/VideoPlayer.css';
import { XorFragmentLoader } from '../../../modules/xorLoader';
import 'react-activity/dist/Dots.css';

import { ISource, ISubtitle, IVideo } from '../../../types/streamTypes';
import {
  faArrowLeft,
  faPlay,
  faCheck,
  faChevronLeft,
  faChevronRight,
  faFastForward,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import axios from 'axios';
import { ipcRenderer } from 'electron';
import Store from 'electron-store';
import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import toast from 'react-hot-toast';

import { EPISODES_INFO_URL } from '../../../constants/utils';
import {
  getAnimeInfo,
  updateAnimeFromList,
  updateAnimeProgress,
} from '../../../modules/anilist/anilistApi';
import AniSkip from '../../../modules/aniskip';
import { getAnimeHistory, setAnimeHistory } from '../../../modules/history';
import {
  getPlaybackSource,
  getSourceFromProvider,
  setPlaybackSource,
  usesTitleMatching,
} from '../../../modules/providers/api';
import { getSourceName } from '../../../modules/providers/custom';
import {
  announceFallback,
  findFallbackSource,
  FoundSource,
  hasFallbackLeft,
  matchIn,
  setSourceHealth,
} from '../../../modules/providers/fallback';
import {
  getAvailableEpisodes,
  getRandomDiscordPhrase,
  getSequel,
} from '../../../modules/utils';
import { ListAnimeData } from '../../../types/anilistAPITypes';
import { chapterSkips, readChapters } from '../../../modules/mkvChapters';
import { findIntros } from '../../../modules/introFinder';
import { SkipEvent, SkipEventTypes } from '../../../types/aniskipTypes';
import { EpisodeInfo } from '../../../types/types';
import { ButtonMain } from '../Buttons';
import ErrorScreen from '../ErrorScreen';
import {
  applySubtitleStyle,
  isSubtitlesOff,
  pickStartingSubtitle,
  shiftTrackCues,
  shiftVtt,
  toWebVtt,
  vttEnd,
} from '../../../modules/subtitles';
import { updateLocalProgress } from '../../../modules/localList';
import { ErrorDetails, logError, withTimeout } from '../../../modules/errorLog';
import BottomControls from './BottomControls';
import MidControls from './MidControls';
import TopControls from './TopControls';
import UpscaleLayer from './UpscaleLayer';
import DebandLayer from './DebandLayer';
import FrameGenLayer from './FrameGenLayer';
import HdrLayer from './HdrLayer';
import MiniControls from './MiniControls';
import SourcePicker from './SourcePicker';
import {
  askForTorrent,
  describePlayingTorrent,
  getPlayingTorrent,
  isTorrentStarting,
  setNextTorrent,
  TORRENT_FLAG,
  skipPlayingTorrent,
  stopTorrent,
  TorrentChoice,
} from '../../../modules/providers/torrent';
import {
  isMiniplayerOn,
  isStartPaused,
  openInfoPage,
  setPlayerExit,
  setPlayerShrink,
  startPaused,
} from '../../../modules/playerSession';
import { forgetPlaying, rememberPlaying } from '../../../modules/lastPlaying';
import { titleText } from '../../../modules/titles';
import { LOCAL_FLAG } from '../../../modules/downloadSettings';
import { getAwayMode, getHideDelay, isWindowActive, onWindowActive } from '../../../modules/playerBehavior';
import { CastSubtitle, CastTarget, CastVideo } from './castVideo';
import { mirrorActive } from '../../../modules/listMirror';
import { HDR_EVENT, HDR_PEAK, HdrMode, canShowHdr, getHdrMode } from '../../../modules/hdr';
import { FRAMEGEN_EVENT, FrameGenMode, getFrameGenMode } from '../../../modules/framegen';
import PopoutPlayer, { openPopout } from './PopoutPlayer';
import { DEBAND_EVENT, isDebandOn } from '../../../modules/deband';
import {
  UPSCALE_EVENT,
  UPSCALE_STORE_KEY,
  UpscaleMode,
} from '../../../modules/upscaler';

const STORE = new Store();
const style = getComputedStyle(document.body);
const videoPlayerRoot = document.getElementById('video-player-root');

/** the "Choose a torrent" / "Choose a source" list is over the player */
const isPopupOpen = () => !!document.querySelector('.torrent-picker-backdrop');
/** Fill screen (M), kept for the next episodes */
let fillScreen = false;
const debounces: { [key: string]: NodeJS.Timeout } = {};

/** Settings > Playback: skip intros / outros without pressing the button */
export const AUTO_SKIP_INTRO_KEY = 'auto_skip_intro';
export const AUTO_SKIP_OUTRO_KEY = 'auto_skip_outro';
/** a prefetched next episode is used only if it's at most this old */
const PREFETCH_TTL = 15 * 60 * 1000;
const hasStream = (video: any) => !!video && (video.sources?.length > 0 || !!video.embed);

const debounce = (id: string, func: () => void, delay: number) => {
  const timeoutId = debounces[id];
  if (timeoutId) clearTimeout(timeoutId);
  debounces[id] = setTimeout(() => {
    func();
    delete debounces[id];
  }, delay);
};

const VideoPlayer: React.FC<{
  source: ISource | null;
  listAnimeData: ListAnimeData;
  providerAnimeId?: string;
  /** picked for this one, instead of the source from the settings */
  pickedSource?: string;
  episodesInfo?: EpisodeInfo[];
  animeEpisodeNumber: number;
  show: boolean;
  loading: boolean;
  /** an error from loading the first episode (shown as the error screen) */
  externalError?: ErrorDetails | null;
  onRetry?: () => void;

  // when progress updates from video player,
  // this helps displaying the correct progress value
  onLocalProgressChange: (localprogress: number) => void;
  onChangeLoading: (value: boolean) => void;
  onClose: () => void;
  /** shrunk to a corner while the app is browsed */
  mini?: boolean;
  onMini?: (mini: boolean) => void;
  /** came back from the miniplayer: Back shows the anime's page */
  resumed?: boolean;
  /** "Wrong show?": pick the right entry on the current source */
  onWrongShow?: (episode: number, flag: string) => void;
  /** stops the page's lookup of the first episode */
  onCancelLoad?: () => void;
}> = ({
  source,
  listAnimeData,
  providerAnimeId,
  pickedSource,
  episodesInfo,
  animeEpisodeNumber,
  show,
  loading,
  externalError,
  onRetry,
  onLocalProgressChange,
  onChangeLoading,
  onClose,
  mini = false,
  onMini,
  resumed = false,
  onWrongShow,
  onCancelLoad,
}) => {
  // casting to a TV (castVideo.ts): the <video> stands in for it meanwhile
  const castRef = useRef<CastVideo | null>(null);
  const [castTarget, setCastTarget] = useState<CastTarget | null>(null);
  const [castConnecting, setCastConnecting] = useState<CastTarget | null>(null);
  /** what was started last, to move it to the TV and back */
  const playingRef = useRef<{ video: IVideo; headers?: any; subtitles?: ISubtitle[]; torrent: boolean } | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Anime4K upscaling (Settings > Playback, or the player's gear menu)
  const [upscaleMode, setUpscaleMode] = useState<UpscaleMode>(
    () => (STORE.get(UPSCALE_STORE_KEY, 'off') as UpscaleMode) || 'off',
  );
  useEffect(() => {
    const onChange = (event: Event) =>
      setUpscaleMode(((event as CustomEvent).detail as UpscaleMode) || 'off');
    window.addEventListener(UPSCALE_EVENT, onChange);
    return () => window.removeEventListener(UPSCALE_EVENT, onChange);
  }, []);

  // frame generation (PC, modules/framegen.ts), changed from the player settings
  const [frameGenMode, setFrameGenModeState] = useState<FrameGenMode>(getFrameGenMode);
  // frame gen that can't run must not keep the other filters off
  const [frameGenFailed, setFrameGenFailed] = useState(false);
  const frameGenOn = !castTarget && !mini && frameGenMode !== 'off' && !frameGenFailed;
  useEffect(() => {
    const onChange = (event: Event) => setFrameGenModeState(((event as CustomEvent).detail as FrameGenMode) || 'off');
    window.addEventListener(FRAMEGEN_EVENT, onChange);
    return () => window.removeEventListener(FRAMEGEN_EVENT, onChange);
  }, []);

  // HDR filter (modules/hdr.ts), changed from the player settings
  const [hdrMode, setHdrModeState] = useState<HdrMode>(getHdrMode);
  useEffect(() => {
    const onChange = (event: Event) => setHdrModeState(((event as CustomEvent).detail as HdrMode) || 'off');
    window.addEventListener(HDR_EVENT, onChange);
    return () => window.removeEventListener(HDR_EVENT, onChange);
  }, []);
  // how bright highlights get (0: HDR off); the last effect canvas applies it
  const hdrPeak = !castTarget && !mini && hdrMode !== 'off' && canShowHdr() ? HDR_PEAK[hdrMode] : 0;

  // debanding (modules/deband.ts), changed from the player settings
  const [debandOn, setDebandOn] = useState<boolean>(isDebandOn);
  // tried again with other settings
  useEffect(() => setFrameGenFailed(false), [frameGenMode, upscaleMode, debandOn]);
  useEffect(() => {
    const onChange = (event: Event) => setDebandOn((event as CustomEvent).detail === true);
    window.addEventListener(DEBAND_EVENT, onChange);
    return () => window.removeEventListener(DEBAND_EVENT, onChange);
  }, []);

  const [hlsData, setHlsData] = useState<Hls>();
  const hlsRef = useRef<Hls | null>(null);

  // error screen (stream errors, failed episode changes, stuck loading)
  const [playerError, setPlayerError] = useState<
    (ErrorDetails & { retry?: () => void; stuck?: boolean }) | null
  >(null);
  const shownError = playerError ?? externalError ?? null;

  // status line on the loading backdrop ("still preparing...", from sources)
  const [streamStatus, setStreamStatus] = useState<string>('');
  useEffect(() => {
    const onStatus = (event: Event) => setStreamStatus(String((event as CustomEvent).detail ?? ''));
    window.addEventListener('stream-status', onStatus);
    return () => window.removeEventListener('stream-status', onStatus);
  }, []);
  useEffect(() => {
    if (!loading) setStreamStatus('');
  }, [loading]);

  const errorContext = (extra?: Record<string, any>) => ({
    anime: listAnimeData.media.title?.english ?? listAnimeData.media.title?.romaji,
    anilistId: listAnimeData.media.id,
    providerAnimeId,
    episode: episodeNumber || animeEpisodeNumber,
    ...(extra ?? {}),
  });

  const destroyHls = () => {
    try {
      hlsRef.current?.destroy();
    } catch (error) {
      logError('Destroying player failed', error);
    }
    hlsRef.current = null;
  };

  // a stream pulled out of an embedded player: if our player can't play it,
  // show the site's own player instead of an error
  const embedFallbackRef = useRef<{ url: string; noSandbox: boolean } | null>(null);
  const rememberEmbedFallback = (src: any) => {
    embedFallbackRef.current = src?.embedFallback
      ? { url: src.embedFallback, noSandbox: !!src.embedNoSandbox }
      : null;
  };
  const fallBackToEmbed = (): boolean => {
    const fallback = embedFallbackRef.current;
    if (!fallback) return false;
    embedFallbackRef.current = null;
    logError('Pulled stream failed, using the embedded player', fallback.url);
    destroyHls();
    videoRef.current?.pause();
    setEmbedNoSandbox(fallback.noSandbox);
    setEmbedUrl(fallback.url);
    onChangeLoading(false);
    return true;
  };

  // clean up the stream when the player closes
  useEffect(
    () => () => {
      changeRequest.current += 1; // nothing still being looked for may start now
      destroyHls();
      // stop pulling a stream out of an embed if the player closed meanwhile
      ipcRenderer.invoke('cancel-sniff').catch(() => {});
    },
    [],
  );

  // const [title, setTitle] = useState<string>(animeTitle); // may be needed in future features
  const [episodeNumber, setEpisodeNumber] = useState<number>(0);
  const [episodeTitle, setEpisodeTitle] = useState<string>('');
  // embed mode: the source's own player page shown in a frame
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  // some players refuse sandboxed frames; main.ts guards instead
  const [embedNoSandbox, setEmbedNoSandbox] = useState<boolean>(false);
  const [episodeDescription, setEpisodeDescription] = useState<string>('');
  const [progressUpdated, setProgressUpdated] = useState<boolean>(false);
  const [activity, setActivity] = useState<boolean>(false);
  const [listAnime, setListAnime] = useState<ListAnimeData>(listAnimeData);
  const [episodeList, setEpisodeList] = useState<EpisodeInfo[] | undefined>(
    episodesInfo,
  );

  // latest values for callbacks created by earlier renders (hls.js events)
  const episodeRef = useRef<number>(0);
  episodeRef.current = episodeNumber;
  const listAnimeRef = useRef<ListAnimeData>(listAnimeData);
  listAnimeRef.current = listAnime;
  const episodeListRef = useRef<EpisodeInfo[] | undefined>(episodesInfo);
  episodeListRef.current = episodeList;
  // the source's id for this show (changes when a fallback source takes over)
  const providerIdRef = useRef<string | undefined>(providerAnimeId);
  useEffect(() => {
    providerIdRef.current = providerAnimeId;
  }, [providerAnimeId]);
  // sources that failed for the current episode
  const failedSourcesRef = useRef<{ episode: number; flags: string[] }>({
    episode: 0,
    flags: [],
  });
  // the next episode's stream, looked up while this one plays
  const prefetchRef = useRef<{
    episode: number;
    flag: string;
    providerId: string;
    dubbed: boolean;
    at: number;
    promise: Promise<any>;
  } | null>(null);
  // intros / outros already auto-skipped (seeking back doesn't skip again)
  const autoSkippedRef = useRef<Set<string>>(new Set());
  // subtitle timing, seconds (positive = later)
  const [subtitleOffset, setSubtitleOffset] = useState<number>(0);
  const subtitleOffsetRef = useRef<number>(0);
  subtitleOffsetRef.current = subtitleOffset;
  useEffect(() => {
    applySubtitleStyle();
  }, []);
  useEffect(() => {
    const track = videoRef.current?.querySelector('track');
    if (track) shiftTrackCues(track, subtitleOffset);
    if (!castRef.current) return undefined;
    // the TV needs the whole track again: wait until the buttons are left alone
    const timer = setTimeout(() => sendCastSubtitle(), 900);
    return () => clearTimeout(timer);
  }, [subtitleOffset]);

  // "Playing from X" when a fallback source took over
  const announcedSource = useRef<string | null>(null);
  const announceSourceIfChanged = () => {
    const flag = getPlaybackSource();
    const chosen = pickedSource ?? (STORE.get('source_flag') as string);
    if (flag === chosen || announcedSource.current === flag) return;
    announcedSource.current = flag;
    const why =
      chosen === LOCAL_FLAG
        ? `this episode isn't downloaded as ${STORE.get('dubbed') === true ? 'Dub' : 'Sub'}`
        : `${getSourceName(chosen)} couldn't play it`;
    toast(`Playing from ${getSourceName(flag)} (${why})`, {
      duration: 5000,
    });
  };

  const isPlaying = () =>
    videoRef.current &&
    videoRef.current.currentTime > 0 &&
    !videoRef.current.paused &&
    !videoRef.current.ended &&
    videoRef.current.readyState > videoRef.current.HAVE_CURRENT_DATA;

  /**
   * Discord: "Watching <series>", "Season 2 · Episode 5 of 12" and the
   * series cover. Never mentions the source. Re-sent on every episode
   * change and on pause/resume (time bar only while playing).
   */
  const sendWatchingPresence = (paused: boolean) => {
    const media = listAnime.media;
    const episode = episodeNumber || animeEpisodeNumber;
    if (!media || !episode) return;
    const title =
      titleText(media.title);
    const titles = `${media.title?.english ?? ''} ${media.title?.romaji ?? ''}`;
    const seasonMatch =
      titles.match(/season\s*(\d+)/i) ??
      titles.match(/(\d+)(?:st|nd|rd|th)\s+season/i);
    const partMatch = titles.match(/\bpart\s*(\d+)/i);
    const total = media.episodes;
    const state = [
      paused ? 'Paused' : null,
      seasonMatch ? `Season ${seasonMatch[1]}` : null,
      partMatch && !seasonMatch ? `Part ${partMatch[1]}` : null,
      media.format === 'MOVIE' ? 'Movie' : `Episode ${episode}${total ? ` of ${total}` : ''}`,
    ]
      .filter(Boolean)
      .join(' · ');

    const video = videoRef.current;
    const position = video && !Number.isNaN(video.currentTime) ? video.currentTime : 0;
    const length = video && Number.isFinite(video.duration) ? video.duration : 0;
    const start = Date.now() - position * 1000;

    ipcRenderer.send('update-presence', {
      watching: true,
      details: title,
      state,
      largeImageKey: media.coverImage?.extraLarge ?? media.coverImage?.large,
      largeImageText: title,
      startTimestamp: paused ? undefined : start,
      endTimestamp: paused || !length ? undefined : start + length * 1000,
    });
  };

  // controls
  const [showControls, setShowControls] = useState<boolean>(false);
  const [showPauseInfo, setShowPauseInfo] = useState<boolean>(false);
  const [showCursor, setShowCursor] = useState<boolean>(false);
  const [playing, setPlaying] = useState<boolean>(true);
  const [fullscreen, setFullscreen] = useState<boolean>(false);
  const [isSettingsShowed, setIsSettingsShowed] = useState<boolean>(false);
  const [showNextEpisodeButton, setShowNextEpisodeButton] =
    useState<boolean>(true);
  const [showPreviousEpisodeButton, setShowPreviousEpisodeButton] =
    useState<boolean>(true);
  const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);

  // timeline
  const [currentTime, setCurrentTime] = useState<number>();
  const currentTimeRef = useRef<number>();
  currentTimeRef.current = currentTime;
  const [fill, setFill] = useState<boolean>(fillScreen);
  const [showSources, setShowSources] = useState<boolean>(false);
  const [popout, setPopout] = useState<Window | null>(null);
  useEffect(() => {
    if (!mini) setPopout(null);
  }, [mini]);
  const [duration, setDuration] = useState<number>();
  const [buffered, setBuffered] = useState<TimeRanges>();
  // skip events
  const [skipEvents, setSkipEvents] = useState<SkipEvent[]>();
  const [showSkipEvent, setShowSkipEvent] = useState<boolean>(false);
  const [skipEvent, setSkipEvent] = useState<string>('Skip Intro ');
  const [previousSkipEvent, setPreviousSkipEvent] = useState<string>('');
  const [currentSubtitle, setCurrentSubtitle] = useState<ISubtitle | null>(null);
  // torrents: why there is nothing to choose
  const [subtitleNote, setSubtitleNote] = useState<string | null>(null);
  const [audioTracks, setAudioTracks] = useState<AudioChoice[]>([]);
  const [currentAudio, setCurrentAudio] = useState<number | null>(null);
  const [subtitleTracks, setSubtitleTracks] = useState<
    ISubtitle[] | undefined
  >();

  // keydown handlers
  const handleVideoPlayerKeydown = async (
    event: KeyboardEvent | React.KeyboardEvent<HTMLVideoElement>,
  ) => {
    if (event.keyCode === 229 || !videoRef?.current) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    // a list (torrents, sources) is open over the player
    if (isPopupOpen()) return;

    const video = videoRef.current;

    switch (event.code) {
      case 'Space': {
        event.preventDefault();
        togglePlaying();
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        video.currentTime -= STORE.get('key_press_skip') as number;
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        video.volume = Math.min(video.volume + 0.1, 1);
        break;
      }
      case 'ArrowRight': {
        event.preventDefault();
        video.currentTime += STORE.get('key_press_skip') as number;
        break;
      }
      case 'ArrowDown': {
        event.preventDefault();
        video.volume = Math.max(video.volume - 0.1, 0);
        break;
      }
      case 'F11': {
        event.preventDefault();
        toggleFullScreen();
        break;
      }
    }
    const key = event.key.toLowerCase();
    if (event.repeat && 'fmbspn'.includes(key)) return;
    switch (key) {
      case 'f': {
        event.preventDefault();
        toggleFullScreen();
        break;
      }
      case 'm': {
        event.preventDefault();
        if (event.shiftKey) toggleMute();
        else toggleFill();
        break;
      }
      case 'b': {
        event.preventDefault();
        openSources();
        break;
      }
      case 's': {
        event.preventDefault();
        skipNow();
        break;
      }
      case 'p': {
        event.preventDefault();
        canPreviousEpisode(episodeNumber) &&
          (await changeEpisode(episodeNumber - 1));
        break;
      }
      case 'n': {
        event.preventDefault();
        canNextEpisode(episodeNumber) &&
          (await changeEpisode(episodeNumber + 1));
        break;
      }
      case 'g':
      case 'h': {
        // subtitle timing: g = earlier, h = later
        event.preventDefault();
        const next = Math.round((subtitleOffsetRef.current + (key === 'h' ? 0.25 : -0.25)) * 100) / 100;
        setSubtitleOffset(next);
        toast(`Subtitle timing: ${next > 0 ? '+' : ''}${next.toFixed(2)}s`, {
          id: 'subtitle-offset',
          duration: 1500,
        });
        break;
      }
    }
  };

  // latest versions for the document key listener below (it is set up once)
  const exitRef = useRef<() => void>(() => onClose());
  /** Back: the miniplayer, or out (when it's turned off or nothing plays) */
  const backRef = useRef<() => void>(() => onClose());
  const shrinkRef = useRef<() => void>(() => onClose());
  // the page has the keyboard while it's the miniplayer
  /** paused because Hoshi isn't the active window */
  const awayRef = useRef({
    paused: false,
    /** played on purpose from another window */
    wanted: false,
    hold: () => false as boolean,
    leave: async () => {},
    back: () => {},
  });
  const miniRef = useRef<boolean>(false);
  miniRef.current = mini;
  const errorShownRef = useRef<boolean>(false);
  errorShownRef.current = !!shownError;

  useEffect(() => {
    const handleDocumentKeydown = (event: KeyboardEvent) => {
      if (miniRef.current || isPopupOpen()) return;
      // Esc always leaves the player (outside fullscreen, where Esc
      // already exits fullscreen), even while loading or on an error
      if (event.key === 'Escape' && !document.fullscreenElement) {
        event.preventDefault();
        backRef.current();
        return;
      }
      if (errorShownRef.current) return;
      if (videoRef.current) {
        handleVideoPlayerKeydown(event);
      }
    };

    document.addEventListener('keydown', handleDocumentKeydown);

    return () => {
      document.removeEventListener('keydown', handleDocumentKeydown);
    };
  }, [handleVideoPlayerKeydown]);

  useEffect(() => {
    const video = videoRef.current;
    const handleSeeked = () => {
      // console.log('seeked');
      onChangeLoading(false);
      handleHistoryUpdate();
      setSkipEvent(skipEvent + ' '); /* little hacky but it'll do for now. */
      setPreviousSkipEvent('');
      handleSkipEvents();
      if (!video?.paused) setPlaying(true);
    };

    const handleWaiting = () => {
      // console.log('waiting');
      onChangeLoading(true);
      setPlaying(false);
    };

    if (video) {
      video.addEventListener('seeked', handleSeeked);
      video.addEventListener('waiting', handleWaiting);

      return () => {
        video.removeEventListener('seeked', handleSeeked);
        video.removeEventListener('waiting', handleWaiting);
      };
    }
  }, []);

  useEffect(() => {
    onChangeLoading(loading);
  }, [loading]);

  // bumps on every episode change so late skip-time answers are ignored
  const skipRequest = useRef(0);

  const getSkipEvents = async (episode: number, video: IVideo) => {
    const request = ++skipRequest.current;
    setSkipEvents([]);
    setShowSkipEvent(false);

    // the video's length decides which community timings fit this release
    const waitForDuration = () =>
      new Promise<number>((resolve) => {
        const current = videoRef.current?.duration;
        if (current && Number.isFinite(current)) {
          resolve(current);
          return;
        }
        const started = Date.now();
        const timer = setInterval(() => {
          const d = videoRef.current?.duration;
          if ((d && Number.isFinite(d)) || Date.now() - started > 20000) {
            clearInterval(timer);
            resolve(d && Number.isFinite(d) ? d : 0);
          }
        }, 500);
      });
    const duration = await waitForDuration();
    if (request !== skipRequest.current) return; // moved on meanwhile

    const sane = (list: SkipEvent[]) =>
      list.filter((event) => {
        const { startTime, endTime } = event.interval ?? ({} as any);
        if (!(endTime > startTime) || endTime - startTime < 5) return false;
        if (duration > 0 && (startTime < 0 || startTime > duration)) return false;
        // timings submitted for a different-length release don't line up
        if (duration > 0 && event.episodeLength > 0 && Math.abs(event.episodeLength - duration) > 20)
          return false;
        return true;
      });

    const isCurrent = () => request === skipRequest.current;
    const event = (skipType: 'op' | 'ed', startTime: number, endTime: number, skipId: string): SkipEvent => ({
      episodeLength: duration,
      interval: { startTime, endTime },
      skipId,
      skipType,
    });
    let known: SkipEvent[] = [];
    const missing = () => (['op', 'ed'] as const).filter((part) => !known.some((e) => e.skipType.endsWith(part)));
    /** keeps what's there already: the first to know a part is the most reliable */
    const add = (list: SkipEvent[]) => {
      const wanted: string[] = missing();
      known = [
        ...known,
        ...sane(list).filter((e) =>
          e.skipType === 'recap' ? !known.some((k) => k.skipType === 'recap') : wanted.includes(e.skipType.replace('mixed-', '')),
        ),
      ];
      setSkipEvents(known);
    };

    // 1. the source's own times, or the chapters in the torrent's file
    const own = video?.skipEvents as { intro?: { start: number; end: number }; outro?: { start: number; end: number } } | undefined;
    add([
      ...(own?.intro ? [event('op', own.intro.start, own.intro.end, 'NON-API')] : []),
      ...(own?.outro ? [event('ed', own.outro.start, own.outro.end, 'NON-API')] : []),
    ]);
    const flag = getPlaybackSource();
    if (flag === TORRENT_FLAG && duration > 0 && missing().length) {
      const chapters = await readChapters(video.url).catch((error) => {
        logError('Reading the chapters failed', error);
        return [];
      });
      if (!isCurrent()) return;
      add(chapterSkips(chapters, duration));
    }

    // 2. what other viewers sent in
    if (missing().length && listAnimeRef.current.media.idMal) {
      const found = await AniSkip.getSkipEvents(
        listAnimeRef.current.media.idMal,
        episode ?? episodeNumber ?? animeEpisodeNumber,
        duration,
      );
      if (!isCurrent()) return;
      add(AniSkip.tidy(found, duration));
    }

    // 3. nobody knows: listen for the songs (Settings > Experiments)
    if (missing().length && duration > 0 && flag)
      await findIntros({
        data: listAnimeRef.current,
        episode,
        released: getAvailableEpisodes(listAnimeRef.current.media) ?? 0,
        duration,
        stream: { url: video.url, isM3U8: !!video.isM3U8, xorSegments: !!video.xorSegments },
        flag,
        dubbed: STORE.get('dubbed') === true,
        missing: missing(),
        isCancelled: () => !isCurrent(),
        onFound: (part, { start, end }) => isCurrent() && add([event(part, start, end, 'HEARD')]),
      });
  };

  useEffect(() => {
    if (source === null) return;
    pendingRef.current = null;
    try {
      setPlayerError(null);
      const embed = (source as any).embed as string | undefined;
      if (embed) {
        destroyHls();
        playingRef.current = null;
        setEmbedNoSandbox(!!(source as any).embedNoSandbox);
        setEmbedUrl(embed);
        setEpisodeNumber(animeEpisodeNumber);
        setEpisodeTitle(
          episodeList?.[animeEpisodeNumber]?.title?.en ?? `Episode ${animeEpisodeNumber}`,
        );
        setShowNextEpisodeButton(canNextEpisode(animeEpisodeNumber));
        setShowPreviousEpisodeButton(canPreviousEpisode(animeEpisodeNumber));
        onChangeLoading(false);
        return;
      }
      setEmbedUrl(null);
      rememberEmbedFallback(source);
      announceSourceIfChanged();
      const torrent = (source as any).torrent;
      if (torrent?.file)
        toast(
          torrent.savePath ? `Torrent: ${torrent.file}\nKeeping it in ${torrent.savePath.replace(/[\\/][^\\/]+$/, '')}` : `Torrent: ${torrent.file}`,
          { id: 'torrent-file', duration: 6000 },
        );
      const bestVideo = getBestQualityVideo(source.sources);
      if (!bestVideo) throw new Error('The source returned no video links.');
      episodeRef.current = animeEpisodeNumber;
      playSource(bestVideo, source.headers, source.subtitles);
      followTorrentSubtitles(source, bestVideo.url);

      // resume from tracked progress
      const animeId = (listAnime.media.id ||
        (listAnime.media.mediaListEntry &&
          listAnime.media.mediaListEntry.id)) as number;
      const animeHistory = getAnimeHistory(animeId);

      if (animeHistory !== undefined) {
        const currentEpisode = animeHistory.history[animeEpisodeNumber];
        if (currentEpisode !== undefined && videoRef?.current) {
          videoRef.current.currentTime = currentEpisode.time;
        }
      }
      setEpisodeNumber(animeEpisodeNumber);
      // ani.zip doesn't have every episode of every series: never assume
      setEpisodeTitle(
        episodeList?.[animeEpisodeNumber]?.title?.en ??
          `Episode ${animeEpisodeNumber}`,
      );
      setEpisodeDescription(episodeList?.[animeEpisodeNumber]?.summary ?? '');

      setShowNextEpisodeButton(canNextEpisode(animeEpisodeNumber));
      setShowPreviousEpisodeButton(canPreviousEpisode(animeEpisodeNumber));
      getSkipEvents(animeEpisodeNumber, bestVideo).catch((error) =>
        logError('Loading skip times failed', error),
      );
    } catch (error) {
      logError('Starting playback failed', error);
      onChangeLoading(false);
      setPlayerError({
        title: 'Could not start playback',
        message: 'The stream was found, but the player could not start it.',
        error,
        context: errorContext(),
        retry: onRetry,
      });
    }
  }, [source, listAnime]);

  /** the chosen subtitles, for the TV */
  const subtitleRef = useRef<ISubtitle | null>(null);
  const isLiveSubtitle = (track: ISubtitle) => /^http:\/\/127\.0\.0\.1:\d+\/subs\//.test(track.url);

  /** the TV's copy: plain WebVTT text with the offset already applied */
  const castSubtitle = async (track: ISubtitle | null): Promise<CastSubtitle | null> => {
    if (!track || isSubtitlesOff(track)) return null;
    const response = await fetch(track.url);
    if (!response.ok) throw new Error(`subtitles: HTTP ${response.status}`);
    const vtt = shiftVtt(toWebVtt(await response.text()), subtitleOffsetRef.current);
    return { vtt, name: track.lang ?? 'Subtitles', lang: 'en' };
  };

  const sendCastSubtitle = () => {
    const cast = castRef.current;
    const track = subtitleRef.current;
    if (!cast) return;
    castSubtitle(track)
      .then((copy) => {
        if (castRef.current === cast && subtitleRef.current === track) cast.setSubtitles(copy);
      })
      .catch((error) => {
        logError('Subtitles for the TV failed', error);
        toast.error("These subtitles couldn't be sent to the TV", { id: 'cast-subs' });
      });
  };

  const setSubtitleTrack = (subtitleTrack: ISubtitle) => {
    setCurrentSubtitle(subtitleTrack);
    subtitleRef.current = subtitleTrack;
    if (castRef.current) {
      sendCastSubtitle();
      return;
    }
    if (!videoRef.current) return;

    let track;
    if ((track = videoRef.current.querySelector('track'))) {
      track.track.mode = 'disabled';
      track.remove();
    }

    // "Off": leave no track attached
    if (isSubtitlesOff(subtitleTrack)) return;

    track = document.createElement('track');
    track.setAttribute('kind', 'captions');
    const element = track;
    // torrent subtitles come out of the file as it downloads (torrent-worker.mjs)
    const live = isLiveSubtitle(subtitleTrack);
    element.addEventListener('load', () => {
      shiftTrackCues(element, subtitleOffsetRef.current);
      if (live) return; // still growing: they always "end early"
      // a subtitle file that stops long before the video ends belongs to
      // another video (a source sometimes hands out another show's file):
      // turn it off rather than show the wrong lines
      const checkFits = () => {
        const video = videoRef.current;
        const cues = element.track.cues;
        if (!video || !cues?.length || !element.isConnected) return;
        const lastEnd = cues[cues.length - 1].endTime;
        if (video.duration > 600 && lastEnd < video.duration * 0.4) {
          element.track.mode = 'disabled';
          console.log(`Subtitles end at ${Math.round(lastEnd / 60)} min of a ${Math.round(video.duration / 60)} min video: turned off`);
          toast("These subtitles don't match this video, so they're turned off", { id: 'subs-mismatch' });
        }
      };
      if (Number.isFinite(videoRef.current?.duration)) checkFits();
      else videoRef.current?.addEventListener('loadedmetadata', checkFits, { once: true });
    });
    videoRef.current.appendChild(track);

    track.track.mode = 'showing';

    // <track> only reads WebVTT: fetch the file and convert SRT / ASS
    // (fansubs) first; if that fails, let the <track> load it as before
    fetch(subtitleTrack.url)
      .then((response) => {
        if (!response.ok) throw new Error(`subtitles: HTTP ${response.status}`);
        return response.text();
      })
      .then((text) => {
        if (!element.isConnected) return; // another track was picked meanwhile
        element.setAttribute('src', URL.createObjectURL(new Blob([toWebVtt(text)], { type: 'text/vtt' })));
        element.track.mode = 'showing';
        if (!live) return;
        // re-read while the download catches up
        let last = text.length;
        let checks = 0;
        const timer = window.setInterval(async () => {
          if (!element.isConnected) {
            window.clearInterval(timer);
            return;
          }
          // often while there are no lines for this moment yet (just started
          // or skipped ahead), otherwise every 15 seconds
          checks += 1;
          const now = videoRef.current?.currentTime ?? 0;
          const ready = (Array.from(element.track.cues ?? []) as TextTrackCue[]).some((c) => c.endTime > now && c.startTime < now + 40);
          if (ready && checks % 5) return;
          try {
            const next = await (await fetch(subtitleTrack.url)).text();
            if (next.length === last || !element.isConnected) return;
            last = next.length;
            const old = element.getAttribute('src');
            element.setAttribute('src', URL.createObjectURL(new Blob([toWebVtt(next)], { type: 'text/vtt' })));
            element.track.mode = 'showing';
            if (old?.startsWith('blob:')) URL.revokeObjectURL(old);
          } catch {
            window.clearInterval(timer); // the torrent stopped
          }
        }, 3000);
      })
      .catch((error) => {
        console.log('Subtitles: loading directly', error);
        if (element.isConnected) element.setAttribute('src', subtitleTrack.url);
      });
  };

  const getBestQualityVideo = (videos: IVideo[]): IVideo => {
    const qualityOrder = ['1080p', '720p', '480p', '360p', 'default', 'backup'];

    videos.sort((a, b) => {
      const indexA = qualityOrder.indexOf(a.quality || 'default');
      const indexB = qualityOrder.indexOf(b.quality || 'default');

      if (indexA < indexB) return -1;
      if (indexA > indexB) return 1;
      return 0;
    });

    return videos[0];
  };

  /** torrents: an MKV's subtitle tracks can show up a moment after the stream starts */
  const followTorrentSubtitles = (src: any, playingUrl: string) => {
    if (!src?.torrent || src.subtitles?.length) return;
    const moved = () => playingRef.current?.video.url !== playingUrl;
    setSubtitleNote('Looking...');
    let tries = 0;
    const timer = window.setInterval(async () => {
      tries += 1;
      if (moved() || tries > 200) {
        window.clearInterval(timer);
        return;
      }
      const list = ((await ipcRenderer.invoke('torrent', 'subtitles').catch(() => null)) ?? []) as ISubtitle[];
      if (moved()) return;
      if (!list.length) {
        const info = await ipcRenderer.invoke('torrent', 'subtitleInfo').catch(() => null);
        if (!info?.ready || moved()) return;
        window.clearInterval(timer);
        setSubtitleNote(info.pictures ? 'Not supported' : 'None in file');
        if (info.pictures)
          toast("This release's subtitles are images (PGS / VobSub), which Hoshi can't show. Pick another release for subtitles.", {
            id: 'picture-subs',
            duration: 9000,
          });
        return;
      }
      window.clearInterval(timer);
      if (playingRef.current) playingRef.current.subtitles = list;
      setSubtitleNote(null);
      setSubtitleTracks(list);
      const track = pickStartingSubtitle(list, STORE.get('subtitle_language') as string);
      if (track) setSubtitleTrack(track);
    }, 1500);
  };

  /** the file's audio tracks (audioTracks.ts) */
  const extraAudioRef = useRef<AudioHandle | null>(null);
  const stopExtraAudio = () => {
    extraAudioRef.current?.destroy();
    extraAudioRef.current = null;
    setAudioTracks([]);
    setCurrentAudio(null);
  };
  const chooseAudio = (id: number) => {
    const track = audioTracks.find((t) => t.id === id);
    if (!track) return;
    rememberAudio(listAnimeRef.current.media.id, track);
    extraAudioRef.current?.select(id);
  };
  /** sub <-> dub inside the same file; false when it needs another stream */
  const switchDubInFile = (dubbed: boolean): boolean => {
    if (audioTracks.length < 2) return false;
    forgetAudio();
    const track = pickAudio(audioTracks, dubbed);
    if (!track || track.id === currentAudio) return false;
    extraAudioRef.current?.select(track.id);
    return true;
  };
  useEffect(() => stopExtraAudio, []);

  /** shows what's playing on the TV (its currentTime can still be set right after) */
  const castPlaying = (options: { startAt?: number; paused?: boolean } = {}) => {
    const playing = playingRef.current;
    const cast = castRef.current;
    if (!playing || !cast) return;
    const { media } = listAnimeRef.current;
    cast.load(
      {
        media: {
          url: playing.video.url,
          isM3U8: !!playing.video.isM3U8,
          xorSegments: !!(playing.video as any).xorSegments,
          wantDub: STORE.get('dubbed') === true,
        },
        title: titleText(media.title) || 'Hoshi',
        subtitle: `Episode ${episodeRef.current || animeEpisodeNumber}`,
        image: media.coverImage?.extraLarge ?? media.coverImage?.large ?? undefined,
      },
      { ...options, track: castSubtitle(subtitleRef.current) },
    );
  };

  /** moves the video from the TV back to this screen */
  const endCast = (reason?: string) => {
    const cast = castRef.current;
    if (!cast) return;
    const { position, isPaused } = cast;
    castRef.current = null;
    setCastTarget(null);
    cast.stop();
    if (reason) toast.error(`${reason}. Back on this screen.`, { id: 'cast', duration: 6000 });
    const playing = playingRef.current;
    const video = videoRef.current;
    if (!playing || !video) return;
    const subtitle = subtitleRef.current;
    playSource(playing.video, playing.headers, playing.subtitles);
    video.currentTime = position;
    // the same subtitles and play state as on the TV
    video.addEventListener(
      'loadeddata',
      () => {
        if (subtitle) setTimeout(() => setSubtitleTrack(subtitle), 0);
        if (isPaused) setTimeout(() => pauseRef.current(), 1100); // starting plays after a second
      },
      { once: true },
    );
  };
  const endCastRef = useRef(endCast);
  endCastRef.current = endCast;
  const pauseRef = useRef<() => void>(() => {});

  const startCast = async (target: CastTarget) => {
    const video = videoRef.current;
    if (!video) return;
    if (!playingRef.current) {
      toast.error("This source uses a web player, which can't be cast. Pick another source in Settings.", { id: 'cast' });
      return;
    }
    if (castRef.current) {
      // from one TV to another
      const { position, isPaused } = castRef.current;
      const old = castRef.current;
      castRef.current = null;
      await old.stop();
      video.currentTime = position;
      if (isPaused) video.pause();
    }
    setCastConnecting(target);
    toast.loading(`Connecting to ${target.name}...`, { id: 'cast' });
    try {
      const startAt = video.currentTime;
      const wasPaused = video.paused;
      video.pause();
      let cast: CastVideo;
      try {
        cast = await CastVideo.connect(video, target, (reason) => endCastRef.current(reason || 'Casting stopped'));
      } catch (error) {
        if (!wasPaused) video.play().catch(() => {});
        throw error;
      }
      if (videoRef.current !== video) {
        await cast.stop(); // the player was closed meanwhile
        return;
      }
      castRef.current = cast;
      setCastTarget(target);
      toast.dismiss('cast');
      // nothing more to load here
      stopExtraAudio();
      destroyHls();
      video.querySelector('track')?.remove();
      video.removeAttribute('src');
      video.load();
      castPlaying({ startAt, paused: wasPaused });
    } catch (error) {
      logError('Casting failed', error);
      toast.error(`Could not cast to ${target.name}: ${error instanceof Error ? error.message : String(error)}`, {
        id: 'cast',
        duration: 6000,
      });
    } finally {
      setCastConnecting(null);
    }
  };

  // closing the player ends casting
  useEffect(() => {
    if (show) return undefined;
    const cast = castRef.current;
    castRef.current = null;
    setCastTarget(null);
    cast?.stop();
    return undefined;
  }, [show]);
  useEffect(
    () => () => {
      castRef.current?.stop();
      castRef.current = null;
    },
    [],
  );

  // a torrent's subtitles grow as it downloads, but a TV reads them once:
  // send them again shortly before the TV runs out of lines
  useEffect(() => {
    if (!castTarget) return undefined;
    let sentUntil = 0;
    let sentFor: ISubtitle | null = null;
    const timer = window.setInterval(async () => {
      const cast = castRef.current;
      const track = subtitleRef.current;
      if (!cast || !track || !isLiveSubtitle(track)) return;
      const copy = await castSubtitle(track).catch(() => null);
      if (!copy || castRef.current !== cast || subtitleRef.current !== track) return;
      const end = vttEnd(copy.vtt);
      if (sentFor !== track) {
        sentFor = track;
        sentUntil = end;
      } else if (end > sentUntil + 60 && cast.position > sentUntil - 30) {
        sentUntil = end;
        cast.setSubtitles(copy);
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [castTarget, episodeNumber]);

  const playSource = (
    video: IVideo,
    headers?: any,
    subtitles?: ISubtitle[],
  ) => {
    stopExtraAudio();
    // nothing of the last episode's subtitles stays behind
    videoRef.current?.querySelector('track')?.remove();
    setCurrentSubtitle(null);
    setSubtitleNote(null);
    const started = { video, headers, subtitles, torrent: /^http:\/\/127\.0\.0\.1:\d+\/webtorrent\//.test(video?.url ?? '') };
    playingRef.current = started;
    if (castRef.current) {
      const tracks = (subtitles ?? []).filter((t) => t.lang && !/^thumbnails$/i.test(t.lang));
      setSubtitleTracks(tracks);
      subtitleRef.current = tracks.length
        ? (pickStartingSubtitle(tracks, STORE.get('subtitle_language') as string) ?? null)
        : null;
      castPlaying();
      return;
    }
    if (video?.isM3U8) {
      playHlsVideo(video, headers, subtitles);
    } else if (videoRef.current) {
      // a plain video file (torrents, mp4 links)
      destroyHls();
      const element = videoRef.current;
      element.src = video.url;
      element.addEventListener('loadedmetadata', () => playVideoAndSetTime(), { once: true });
      const src = element.src;
      extraAudioRef.current = attachAudio(element, src, {
        wantDub: () => STORE.get('dubbed') === true,
        anime: listAnimeRef.current.media.id,
        onChange: (list, current) => {
          setAudioTracks(list);
          setCurrentAudio(current);
        },
        onDecoding: (codec) =>
          toast(`${codec.toUpperCase()} audio: decoded by Hoshi`, { id: 'extra-audio', duration: 4000 }),
        onError: (error) => logError('Reading the audio tracks failed', error),
      });
      const tracks = (subtitles ?? []).filter((t) => t.lang && !/^thumbnails$/i.test(t.lang));
      setSubtitleTracks(tracks);
      if (tracks.length)
        element.addEventListener(
          'loadeddata',
          () => {
            if (playingRef.current !== started) return; // another source took over
            const currentTrack = pickStartingSubtitle(tracks, STORE.get('subtitle_language') as string);
            if (currentTrack) setSubtitleTrack(currentTrack);
          },
          { once: true },
        );
    }
  };

  const playHlsVideo = (
    video: IVideo,
    headers?: any,
    subtitles?: ISubtitle[],
  ) => {
    const url = video.url;
    try {
      if (Hls.isSupported() && videoRef.current) {
        destroyHls(); // never keep two streams loading at once
        // scrambled segments: unscrambled as they load
        var hls = new Hls((video as any).xorSegments ? { fLoader: XorFragmentLoader } : {});
        hlsRef.current = hls;

        // recover from what can be recovered, show the error screen otherwise
        let networkRetries = 0;
        let mediaRecoveries = 0;
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) {
            logError('Stream warning', `${data.type} / ${data.details}`);
            return;
          }
          logError('Stream error', `${data.type} / ${data.details} ${data.response?.code ?? ''} ${data.url ?? ''}`);
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
            networkRetries++;
            // startLoad does nothing when the playlist itself never arrived
            if (/^manifest/.test(data.details)) hls.loadSource(url);
            else hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
            mediaRecoveries++;
            hls.recoverMediaError();
            return;
          }
          if (fallBackToEmbed()) return;
          if (tryNextSource()) return;
          destroyHls();
          onChangeLoading(false);
          setPlayerError({
            title: 'The video stopped loading',
            message:
              data.type === Hls.ErrorTypes.NETWORK_ERROR
                ? 'The stream could not be downloaded (the link may have expired, or the server refused it).'
                : 'The stream could not be played.',
            error: `${data.type} / ${data.details}${data.response?.code ? ` (HTTP ${data.response.code})` : ''}`,
            context: errorContext({ streamUrl: url }),
            retry: () => {
              setPlayerError(null);
              changeEpisode(null, true);
            },
          });
        });

        // Many streams carry several audio tracks with Japanese as the
        // default, even when dub was asked for: pick
        // English for dub and Japanese for sub when the stream has both.
        const pickAudioTrack = () => {
          const tracks = hls.audioTracks ?? [];
          if (tracks.length < 2) return;
          const wantDub = STORE.get('dubbed') === true;
          const isEnglish = (t: any) =>
            /^(en|eng)/i.test(t.lang ?? '') || /english/i.test(t.name ?? '');
          const isJapanese = (t: any) =>
            /^(ja|jpn)/i.test(t.lang ?? '') || /japanese|native/i.test(t.name ?? '');
          const index = tracks.findIndex(wantDub ? isEnglish : isJapanese);
          if (index >= 0 && hls.audioTrack !== index) {
            console.log(`Audio track: ${tracks[index].name ?? tracks[index].lang} (${wantDub ? 'dub' : 'sub'})`);
            hls.audioTrack = index;
          }
        };
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, pickAudioTrack);

        hls.loadSource(url);
        if (
          subtitles?.some(
            (value) =>
              value.lang &&
              value.lang !== 'Thumbnails' &&
              value.lang !== 'thumbnails',
          )
        ) {
          const tracks = subtitles;
          const started = playingRef.current;
          setSubtitleTracks(tracks);

          videoRef.current.addEventListener('loadeddata', () => {
            if (!videoRef.current || playingRef.current !== started) return;

            const currentTrack = pickStartingSubtitle(
              tracks,
              STORE.get('subtitle_language') as string,
            );
            if (currentTrack) setSubtitleTrack(currentTrack);
          });
        }
        hls.attachMedia(videoRef.current);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (videoRef.current) {
            hls.currentLevel = hls.levels.length - 1;
            playVideoAndSetTime();
            setHlsData(hls);
          }
        });
      }
    } catch (error) {
      console.log(error);
    }
  };

  /** saves the position of the current episode (Continue Watching, resume) */
  const saveHistory = (cTime: number, dTime?: number, episode = episodeNumber) => {
    const animeId = (listAnime.media.id ||
      (listAnime.media.mediaListEntry &&
        listAnime.media.mediaListEntry.id)) as number;
    if (animeId === null || animeId === undefined || !episode) return;

    const entry = getAnimeHistory(animeId) ?? {
      history: {},
      data: listAnime,
    };

    entry.history[episode] = {
      time: cTime,
      timestamp: Date.now(),
      duration: dTime,
      data: episodeList?.[episode] as EpisodeInfo,
    };

    setAnimeHistory(entry);
  };

  const handleHistoryUpdate = () => {
    const video = videoRef.current;
    const cTime = video?.currentTime;
    if (cTime === undefined || !episodeNumber) return;
    saveHistory(cTime, video?.duration);
    onLocalProgressChange(episodeNumber - 1);
  };

  // opened again at the start of the app: a web player isn't loaded until
  // Play is pressed (it would start by itself)
  const [, setReleased] = useState(0);
  const embedWaits = !!embedUrl && isStartPaused();

  const playVideo = () => {
    startPaused(false);
    awayRef.current.paused = false;
    if (embedWaits) {
      setReleased((count) => count + 1);
      return;
    }
    if (videoRef.current) {
      try {
        if (!isPlaying()) {
          setPlaying(true);
          videoRef.current.play();
        }
      } catch (error) {
        console.log(error);
      }
    }
  };

  const pauseVideo = () => {
    if (videoRef.current) {
      try {
        setPlaying(false);
        videoRef.current.pause();
        handleHistoryUpdate();
      } catch (error) {
        console.log(error);
      }
    }
  };

  pauseRef.current = pauseVideo;


  // Settings > Playback: pause while another window is the active one
  // (the miniplayer in its own window is there to be watched meanwhile)
  awayRef.current.hold = () =>
    !isWindowActive() &&
    !awayRef.current.wanted &&
    getAwayMode() !== 'off' &&
    !popout &&
    !castRef.current &&
    !document.pictureInPictureElement;
  awayRef.current.leave = async () => {
    if (!awayRef.current.hold()) return;
    if (embedUrl) awayRef.current.paused = !embedWaits && !!(await ipcRenderer.invoke('embed-video', 'pause'));
    else if (videoRef.current && !videoRef.current.paused) {
      pauseVideo();
      awayRef.current.paused = true;
    }
  };
  awayRef.current.back = () => {
    const { paused } = awayRef.current;
    awayRef.current.paused = false;
    awayRef.current.wanted = false;
    if (!paused || getAwayMode() !== 'resume') return;
    if (embedUrl) ipcRenderer.invoke('embed-video', 'play');
    else playVideo();
  };

  const togglePlayingWithoutPropagation = (event: any) => {
    if (event.target !== event.currentTarget) return;
    playing && !embedWaits ? pauseVideo() : playVideo();
  };

  const togglePlaying = () => {
    try {
      playing && !embedWaits ? pauseVideo() : playVideo();
    } catch (error) {
      console.log(error);
    }
  };

  const playVideoAndSetTime = () => {
    try {
      if (videoRef.current) {
        const started = playingRef.current;
        setTimeout(() => {
          if (playingRef.current !== started) return; // another source took over
          if (isStartPaused()) {
            setPlaying(false);
            setShowControls(true);
          } else playVideo();
          setCurrentTime(videoRef.current?.currentTime);
          setDuration(videoRef.current?.duration);
          onChangeLoading(false);
        }, 1000);
      }
    } catch (error) {
      console.log(error);
    }
  };

  const updateCurrentProgress = (completed: boolean = true) => {
    if (!episodeNumber || episodeNumber < 1) return; // nothing loaded yet
    const status = listAnime.media.mediaListEntry?.status;
    if (!completed) {
      // closed before the end: the episode isn't watched, only the resume point (history) moves
      onLocalProgressChange(episodeNumber - 1);
      return;
    }
    // signed in without the local copy: straight to AniList (else the copy queues it)
    if ((STORE.get('logged') as boolean) && !mirrorActive()) {
      switch (status) {
        case 'CURRENT': {
          updateAnimeProgress(listAnime.media.id!, episodeNumber);
          break;
        }
        case 'REPEATING':
        case 'COMPLETED': {
          // AniList's name for Rewatching ('REWATCHING' doesn't exist and failed)
          updateAnimeFromList(
            listAnime.media.id,
            'REPEATING',
            undefined,
            episodeNumber,
          );
          break;
        }
        default: {
          updateAnimeFromList(
            listAnime.media.id,
            'CURRENT',
            undefined,
            episodeNumber,
          );
        }
      }
    } else {
      // not logged in: keep progress in the local (imported) list
      try {
        updateLocalProgress(listAnime.media, episodeNumber);
      } catch (error) {
        logError('Saving local progress failed', error);
      }
    }

    setProgressUpdated(true);
    onLocalProgressChange(completed ? episodeNumber : episodeNumber - 1);
  };

  /** where an episode counts as watched: the outro's start, or 85% */
  const watchedAt = (length: number) => {
    const outro = skipEvents?.find((event) => event.skipType === SkipEventTypes.Outro);
    const start = outro?.interval?.startTime ?? 0;
    return start > length * 0.5 && start < length ? start : length * 0.85;
  };

  /** jump past an intro / outro (an outro at the very end goes to the next episode) */
  const skipPast = (event: SkipEvent) => {
    const video = videoRef.current;
    if (!video) return;
    if (event.skipType === SkipEventTypes.Outro) {
      const left = video.duration - event.interval.endTime;
      if (STORE.get('autoplay_next') && left < 10) {
        if (canNextEpisode(episodeNumber)) changeEpisode(episodeNumber + 1);
        else video.currentTime = event.interval.endTime;
        return;
      }
    }
    video.currentTime = event.interval.endTime;
  };

  const autoSkip = (time: number) => {
    if (!skipEvents?.length) return;
    const event = AniSkip.getCurrentEvent(time, skipEvents);
    if (!event) return;
    const isIntro = event.skipType === SkipEventTypes.Intro;
    const isOutro = event.skipType === SkipEventTypes.Outro;
    const enabled =
      (isIntro && STORE.get(AUTO_SKIP_INTRO_KEY) === true) ||
      (isOutro && STORE.get(AUTO_SKIP_OUTRO_KEY) === true);
    // found by ear (introFinder.ts): good enough for a button, not to skip unasked
    if (event.skipId === 'HEARD') return;
    if (!enabled || time > event.interval.endTime - 1) return;
    const key = `${episodeNumber}-${event.skipType}-${event.interval.startTime}`;
    if (autoSkippedRef.current.has(key)) return;
    autoSkippedRef.current.add(key);
    toast(isIntro ? 'Skipped the intro' : 'Skipped the outro', { id: 'auto-skip', duration: 2000 });
    skipPast(event);
  };

  /** looks up the next episode's stream ahead of time */
  const prefetchNextEpisode = () => {
    const next = episodeNumber + 1;
    const flag = getPlaybackSource();
    const providerId = providerIdRef.current;
    if (!providerId || prefetchRef.current?.episode === next) return;
    // a torrent engine plays one torrent at a time: looking ahead would stop this one
    if (flag === 'TORRENT') return;
    // a jump to the sequel needs a new match; that isn't worth guessing early
    const available = getAvailableEpisodes(listAnime.media);
    if (!available || next > available) return;
    prefetchRef.current = {
      episode: next,
      flag,
      providerId,
      dubbed: STORE.get('dubbed') === true,
      at: Date.now(),
      promise: getSourceFromProvider(providerId, next, flag).catch(() => null),
    };
  };

  /** the prefetched stream for this episode, if it's still usable */
  const takePrefetched = (episode: number) => {
    const prefetched = prefetchRef.current;
    if (
      !prefetched ||
      prefetched.episode !== episode ||
      prefetched.flag !== getPlaybackSource() ||
      prefetched.providerId !== providerIdRef.current ||
      prefetched.dubbed !== (STORE.get('dubbed') === true) ||
      Date.now() - prefetched.at > PREFETCH_TTL
    )
      return null;
    prefetchRef.current = null;
    return prefetched.promise;
  };

  const handleSkipEvents = () => {
    const video = videoRef.current;
    if (!video || previousSkipEvent === skipEvent) return;

    if (skipEvents && skipEvents.length > 0) {
      const currentEvent = AniSkip.getCurrentEvent(
        currentTime ?? 0,
        skipEvents,
      );

      if (currentEvent) {
        const eventName = AniSkip.getEventName(currentEvent);
        if (skipEvent !== `Skip ${eventName}`) {
          debounce(
            'skip',
            () => {
              setShowSkipEvent(false);
              setPreviousSkipEvent(`Skip ${eventName}`);
            },
            5000,
          );
        }

        setShowSkipEvent(true);
        setSkipEvent(`Skip ${eventName}`);
      } else {
        setShowSkipEvent(false);
      }
    }
  };

  const handleTimeUpdate = () => {
    if (!videoRef.current?.paused) {
      setPlaying(true);
      onChangeLoading(false);
    }

    const cTime = videoRef.current?.currentTime;
    const dTime = videoRef.current?.duration;

    handleSkipEvents();
    if (cTime) autoSkip(cTime);

    try {
      if (cTime && dTime) {
        setShowPauseInfo(false);
        setCurrentTime(cTime);
        setDuration(dTime);
        setBuffered(videoRef.current?.buffered);
        // handleHistoryUpdate();

        if (
          cTime >= watchedAt(dTime) &&
          (STORE.get('update_progress') as boolean) &&
          !progressUpdated
        ) {
          // when updating progress, put the anime in current if it wasn't there
          updateCurrentProgress();
        }

        // look up the next episode near the end, so Next starts right away
        if (cTime > dTime * 0.7 && canNextEpisode(episodeNumber)) prefetchNextEpisode();
      }
    } catch (error) {
      console.log(error);
    }
  };

  /** how long the controls stay, by what the mouse rests on */
  const hideDelay = () => {
    const on = (selector: string) => !!containerRef.current?.querySelector(selector);
    // looking at the pictures above the seek bar, which can take a moment to load
    if (on('.video-timeline:hover')) return Math.max(8000, getHideDelay());
    if (on('.up-controls button:hover, .bottom-controls button:hover, .bottom-controls .mini-volume:hover'))
      return Math.max(2000, getHideDelay());
    return getHideDelay();
  };

  const handleVideoPause = () => {
    setPlaying(false); // also when paused by media keys / the OS overlay
    setShowPauseInfo(false);
    setShowControls(true);
    setShowCursor(true);
    debounce(
      'pauseInfo',
      () => {
        !isSettingsShowed && !isDropdownOpen && setShowPauseInfo(true); // first one maybe useless
      },
      7500,
    );
    debounce(
      'pauseControl',
      () => {
        // never hide the controls while the cursor is on them (a click
        // would otherwise fall through to the video, e.g. on Next)
        const hovered = containerRef.current?.querySelector(
          '.up-controls:hover, .mid-controls:hover, .bottom-controls:hover, .skip-button:hover',
        );
        if (!isDropdownOpen && !hovered) {
          setShowControls(false);
          setShowCursor(false);
        }
      },
      // resting on a button: a click there must not fall through to the video
      hideDelay(),
    );
  };

  const handleVideoEnd = () => {
    if ((STORE.get('autoplay_next') as boolean) === true) {
      canNextEpisode(episodeNumber) && changeEpisode(episodeNumber + 1);
    }
  };

  const handleMouseMove = () => {
    if (!showControls) {
      setShowPauseInfo(false);
      setShowControls(true);
      setShowCursor(true);
    }

    debounce(
      'pauseInfo',
      () => {
        try {
          if (videoRef.current && videoRef.current.paused && !isDropdownOpen) {
            setShowPauseInfo(true);
          }
        } catch (error) {
          console.log(error);
        }
      },
      7500,
    );

    debounce(
      'pauseControl',
      () => {
        if (!isDropdownOpen) {
          setShowControls(false);
          setShowCursor(false);
        }
      },
      // resting on a button: a click there must not fall through to the video
      hideDelay(),
    );

    const video = videoRef.current;
    if (!video) return;

    if (skipEvents && skipEvents.length > 0) {
      const currentEvent = AniSkip.getCurrentEvent(
        currentTime ?? 0,
        skipEvents,
      );

      if (!currentEvent) return;

      const eventName = AniSkip.getEventName(currentEvent);
      setShowSkipEvent(true);
      debounce(
        'skip',
        () => {
          setShowSkipEvent(false);
          setPreviousSkipEvent(`Skip ${eventName}`);
        },
        5000,
      );
    }
  };

  const handleExit = async () => {
    if (document.fullscreenElement) {
      setFullscreen(false);
      document.exitFullscreen();
    }

    if (
      videoRef.current &&
      videoRef.current === document.pictureInPictureElement
    ) {
      document.exitPictureInPicture().catch(() => {});
    }

    onClose();
    // a torrent stops sharing and its temp files go once the player closes
    stopTorrent();
    // only when an episode actually played (a failed load has no length)
    if (STORE.get('update_progress') && episodeNumber > 0 && (duration ?? 0) > 0)
      updateCurrentProgress((currentTime ?? 0) >= watchedAt(duration ?? 0));

    ipcRenderer.send('update-presence', { idle: true });
  };

  const goBack = () => {
    // the page it was started from may be long gone
    if (resumed) openInfoPage(listAnimeRef.current);
    shrink();
  };
  backRef.current = goBack;

  const shrink = () => {
    if (!onMini || !isMiniplayerOn() || shownError || videoRef.current?.ended) {
      exitRef.current();
      return;
    }
    if (document.fullscreenElement) {
      setFullscreen(false);
      document.exitFullscreen();
    }
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    (document.activeElement as HTMLElement | null)?.blur?.();
    if ((duration ?? 0) > 0) handleHistoryUpdate();
    ipcRenderer.send('update-section', 'history'); // Continue Watching
    onMini(true);
  };
  shrinkRef.current = shrink;

  const leaveMini = () => {
    setShowControls(true);
    setShowCursor(true);
    onMini?.(false);
  };

  const toggleFullScreenWithoutPropagation = (event: any) => {
    if (event.target !== event.currentTarget) return;
    toggleFullScreen();
  };

  const handleDropdownToggle = (isDropdownOpen: boolean) => {
    // console.log(isDropdownOpen);
    setIsDropdownOpen(isDropdownOpen);
  };

  /** crops the picture so it fills the screen (kept until Hoshi closes) */
  const toggleFill = () => {
    fillScreen = !fill;
    setFill(fillScreen);
    toast(fillScreen ? 'Fill screen: on' : 'Fill screen: off', { id: 'fill-screen', duration: 1500 });
  };

  const skipNow = () => {
    const event = AniSkip.getCurrentEvent(videoRef.current?.currentTime ?? 0, skipEvents ?? []);
    if (event) skipPast(event);
    else toast('No intro or outro here', { id: 'skip-now', duration: 1500 });
  };

  const openTorrentList = async () => {
    const choice = await askForTorrent({
      anilistId: String(listAnimeRef.current.media.id),
      episode: wantedEpisode(),
      dubbed: STORE.get('dubbed') as boolean,
      playing: getPlaybackSource() === 'TORRENT' ? describePlayingTorrent() : null,
      onOtherSources: () => setShowSources(true),
    });
    if (choice) switchSource('TORRENT', choice);
  };

  /** B: the torrents for this episode while watching one, else the sources */
  const openSources = () => {
    if (getPlaybackSource() === 'TORRENT') openTorrentList();
    else setShowSources(true);
  };

  /** the newest switch, while it's looking; keeps: what's on plays until it's found */
  const switchRef = useRef<{ flag: string; keeps: boolean } | null>(null);

  /** a click in the source list */
  const pickSource = (flag: string) => {
    const switching = switchRef.current;
    if (switching?.flag === flag) return;
    if (flag !== getPlaybackSource() || (switching && !switching.keeps)) {
      switchSource(flag);
      return;
    }
    if (!switching) return;
    // back to the one that's still playing
    changeRequest.current += 1;
    switchRef.current = null;
    toast.dismiss('switch-source');
  };

  /**
   * Plays this episode from another source, from the same spot. What's on keeps
   * playing until it's found; what is still loading stops right away.
   */
  const switchSource = async (flag: string, torrent?: TorrentChoice) => {
    const from = getPlaybackSource();
    const episode = wantedEpisode();
    const name = getSourceName(flag);
    const pending = pendingRef.current;
    const first = !pending && !episodeRef.current; // the page is still looking for it
    const started = !!embedUrl || !!castRef.current || (videoRef.current?.readyState ?? 0) >= 2;
    const loadingOld = first || !!pending || !started;
    const position = () => (embedUrl ? currentTimeRef.current : videoRef.current?.currentTime) ?? 0;
    const watchedTo = () => getAnimeHistory(listAnimeRef.current.media.id as number)?.history[episode]?.time ?? 0;
    let resumeAt = pending ? pending.startAt ?? 0 : (!first && position()) || (started ? 0 : watchedTo());

    // the newest choice wins: anything still being looked for is dropped
    const request = ++changeRequest.current;
    const stale = () => changeRequest.current !== request;
    const mine = { flag, keeps: !loadingOld && !torrent };
    switchRef.current = mine;
    onCancelLoad?.();

    /** ends the old picture (or its download) */
    const clearOld = () => {
      destroyHls();
      stopExtraAudio();
      playingRef.current = null;
      setEmbedUrl(null);
      videoRef.current?.pause();
      videoRef.current?.removeAttribute('src');
      videoRef.current?.load();
    };
    if (loadingOld) {
      setPlayerError(null);
      ipcRenderer.invoke('cancel-sniff').catch(() => {});
      if (from === 'TORRENT' && !torrent) stopTorrent(true);
      pendingRef.current = { episode, startAt: resumeAt };
      if (!started) clearOld();
      onChangeLoading(true);
      setStreamStatus(torrent ? 'Starting the torrent...' : `Looking on ${name}...`);
    }

    let told = false;
    toast.loading(torrent ? 'Starting the torrent...' : `Looking on ${name}...`, { id: 'switch-source' });
    try {
      const id = await withTimeout(matchIn(flag, listAnimeRef.current, episode), 15000, 'Matching');
      if (stale()) return;
      if (!id) throw new Error('No match');
      if (torrent) {
        // the engine plays one torrent at a time, so the old picture goes now
        if (!loadingOld) resumeAt = position();
        pendingRef.current = { episode, startAt: resumeAt };
        setNextTorrent(torrent);
        setPlayerError(null);
        clearOld();
        onChangeLoading(true);
      }
      if (!mine.keeps) {
        setPlaybackSource(flag);
        providerIdRef.current = id;
        prefetchRef.current = null;
      }
      const video: any = await withTimeout(
        getSourceFromProvider(id, episode, flag),
        torrent ? 30 * 60 * 1000 : 45000,
        'Finding a stream',
      );
      if (stale()) return;
      if (!hasStream(video)) throw new Error('No stream');
      if (mine.keeps) resumeAt = position();
      setPlaybackSource(flag);
      providerIdRef.current = id;
      prefetchRef.current = null;
      failedSourcesRef.current = { episode, flags: [] };
      announcedSource.current = flag;
      setPlayerError(null);
      destroyHls();
      showSource(video, episode, episodeListRef.current, resumeAt > 5 ? resumeAt : undefined);
      if (from === 'TORRENT' && flag !== 'TORRENT' && !loadingOld) stopTorrent();
      told = true;
      toast.success(`Playing from ${name}`, { id: 'switch-source', duration: 2500 });
    } catch (error) {
      if (stale()) return;
      logError(`Switching to ${name} failed`, error);
      told = true;
      toast.error(`${name} doesn't have episode ${episode}`, { id: 'switch-source', duration: 4000 });
      if (mine.keeps) return;
      // nothing is on any more: another source, or say so
      const found = await runFallback(episode, listAnimeRef.current, [flag], stale).catch(() => null);
      if (stale()) return;
      if (found) {
        showSource(found.video, episode, episodeListRef.current, resumeAt > 5 ? resumeAt : undefined);
        return;
      }
      onChangeLoading(false);
      setPlayerError({
        title: 'No stream found',
        message: `${name} has no playable stream for episode ${episode}.`,
        error,
        context: errorContext({ requestedEpisode: episode }),
        retry: () => {
          setPlayerError(null);
          switchSource(flag, torrent);
        },
      });
    } finally {
      if (switchRef.current === mine) {
        switchRef.current = null;
        if (torrent) setNextTorrent(null);
        if (!told) toast.dismiss('switch-source');
      }
    }
  };

  const toggleMute = () => {
    if (videoRef.current) {
      videoRef.current.muted = !videoRef.current.muted;
    }
  };

  const toggleFullScreen = () => {
    if (document.fullscreenElement) {
      setFullscreen(false);
      document.exitFullscreen();
    } else {
      if (document.documentElement.requestFullscreen) {
        setFullscreen(true);
        document.documentElement.requestFullscreen();
      }
    }
  };

  /** Picture-in-Picture: the miniplayer in its own window, for any monitor */
  const togglePiP = async () => {
    if (document.fullscreenElement) {
      setFullscreen(false);
      document.exitFullscreen();
    }
    if ((duration ?? 0) > 0) handleHistoryUpdate();
    try {
      setPopout(await openPopout());
    } catch (error) {
      logError('Opening the pop-out player failed', error);
    }
    onMini?.(true); // without the window it's the miniplayer inside Hoshi
  };

  const getEpisodeCount = () => {
    const episodes =
      episodeList &&
      Object.values(episodeList).filter(
        (value) => !Number.isNaN(parseInt(value.episode ?? '0')),
      );

    return episodes?.length ?? 0;
  };

  // bumps on every episode change; a slower earlier lookup can't undo a newer click
  const changeRequest = useRef(0);
  /** the episode that's being looked for, until it's shown */
  const pendingRef = useRef<{ episode: number; startAt?: number } | null>(null);
  /** what is on, or will be in a moment */
  const wantedEpisode = () => pendingRef.current?.episode || episodeRef.current || animeEpisodeNumber;

  const changeEpisode = async (
    episode: number | null, // null to play the current episode
    reloadAtPreviousTime?: boolean,
  ): Promise<boolean> => {
    setPlayerError(null);
    if (episode !== null) startPaused(false);
    const request = ++changeRequest.current;
    onCancelLoad?.();
    try {
      return await changeEpisodeUnsafe(episode, reloadAtPreviousTime, request);
    } catch (error) {
      logError('Changing episode failed', error);
      onChangeLoading(false);
      setPlayerError({
        title: 'Could not load the episode',
        message: `Something went wrong while loading episode ${episode ?? episodeNumber}.`,
        error,
        context: errorContext({ requestedEpisode: episode ?? episodeNumber }),
        retry: () => {
          setPlayerError(null);
          changeEpisode(episode, reloadAtPreviousTime);
        },
      });
      return false;
    }
  };

  const changeEpisodeUnsafe = async (
    episode: number | null,
    reloadAtPreviousTime?: boolean,
    request?: number,
  ): Promise<boolean> => {
    onChangeLoading(true);
    skipRequest.current += 1; // and stops looking for them
    setSkipEvents([]);
    setShowSkipEvent(false);
    const stale = () => request !== undefined && request !== changeRequest.current;

    const sequel = getSequel(listAnime.media);
    const episodeCount = getEpisodeCount();

    let episodeToPlay = episode || episodeNumber || animeEpisodeNumber;
    let episodes = episodeList;
    let anime = listAnime;

    console.log({ episodeCount, episodeToPlay });

    // jump to the sequel only when going past the real last episode.
    // (ani.zip's list was used before; for shows it doesn't cover the count
    // was 0, so every episode change jumped to the newest sequel)
    const totalEpisodes =
      listAnime.media.episodes ??
      (listAnime.media.status === 'FINISHED' ? getAvailableEpisodes(listAnime.media) : null);
    if (
      episode !== null &&
      totalEpisodes &&
      totalEpisodes > 0 &&
      episodeToPlay > Math.max(totalEpisodes, episodeCount) &&
      sequel
    ) {
      const animeId = sequel.id;
      const media = await getAnimeInfo(sequel.id);
      if (stale()) return false;

      anime = {
        id: null,
        mediaId: null,
        progress: null,
        media: media,
      };
      setListAnime(anime);

      episodeToPlay = 1;
      animeEpisodeNumber = 1;

      const data = await axios.get(`${EPISODES_INFO_URL}${animeId}`);

      if (data.data && data.data.episodes) {
        episodes = data.data.episodes;
        setEpisodeList(episodes);
      }

      // the sequel has its own id on the source
      listAnimeRef.current = anime;
      const sequelId = await matchIn(getPlaybackSource(), anime, 1).catch(() => null);
      if (sequelId) providerIdRef.current = sequelId;
    }

    var previousTime = 0;
    if (reloadAtPreviousTime && videoRef.current)
      previousTime = videoRef.current?.currentTime;
    if (stale()) return false;
    pendingRef.current = { episode: episodeToPlay, startAt: reloadAtPreviousTime ? previousTime : undefined };

    let source: any = null;
    try {
      const prefetched = takePrefetched(episodeToPlay);
      if (prefetched) source = await prefetched;
      if (!hasStream(source))
        source = await withTimeout(
          getSourceFromProvider(providerIdRef.current!, episodeToPlay),
          getPlaybackSource() === 'TORRENT' ? 30 * 60 * 1000 : 45000,
          'Finding a stream',
        );
    } catch (error) {
      logError('Finding a stream failed', error);
    }
    if (stale()) return false; // a newer episode change took over

    if (!hasStream(source)) {
      // the source has nothing: try the others
      const found = await runFallback(episodeToPlay, anime, [getPlaybackSource()], stale);
      if (stale()) return false;
      if (found) source = found.video;
    }

    if (!hasStream(source)) {
      onChangeLoading(false);
      setPlayerError({
        title: 'No stream found',
        message: `No source has a playable stream for episode ${episodeToPlay}. Try another source in Settings, or test this one in Settings > Sources.`,
        context: errorContext({ requestedEpisode: episodeToPlay }),
        retry: () => {
          setPlayerError(null);
          changeEpisode(episode, reloadAtPreviousTime);
        },
      });
      return false;
    }

    showSource(source, episodeToPlay, episodes, reloadAtPreviousTime ? previousTime : undefined);
    return true;
  };

  /** runs automatic fallback; on success the found source becomes the current one */
  const runFallback = async (
    episode: number,
    anime: ListAnimeData,
    failed: string[],
    stale: () => boolean,
  ): Promise<FoundSource | null> => {
    const previous = failedSourcesRef.current;
    const allFailed = Array.from(
      new Set([...(previous.episode === episode ? previous.flags : []), ...failed]),
    );
    failedSourcesRef.current = { episode, flags: allFailed };
    if (!hasFallbackLeft(allFailed)) return null;
    const found = await findFallbackSource({
      listAnimeData: anime,
      episode,
      failed: allFailed,
      isCancelled: stale,
      onTry: announceFallback,
    });
    if (!found || stale()) return null;
    setPlaybackSource(found.flag);
    providerIdRef.current = found.providerAnimeId;
    prefetchRef.current = null;
    announceSourceIfChanged();
    return found;
  };

  /** the torrent that's on can't be played: the next one, from the same spot */
  const tryNextTorrent = (): boolean => {
    if (getPlaybackSource() !== 'TORRENT' || !skipPlayingTorrent()) return false;
    logError('Torrent could not be played', 'trying the next one');
    changeEpisode(null, true);
    return true;
  };

  /**
   * The current stream died and there's no embed to fall back to: carry on
   * from the same spot on the next source. Returns false when automatic
   * fallback is off or nothing is left to try.
   */
  const tryNextSource = (): boolean => {
    if (tryNextTorrent()) return true;
    const episode = episodeRef.current || animeEpisodeNumber;
    const previous = failedSourcesRef.current;
    const failed = Array.from(
      new Set([...(previous.episode === episode ? previous.flags : []), getPlaybackSource()]),
    );
    if (!hasFallbackLeft(failed)) return false;
    setSourceHealth(listAnimeRef.current.media.id!, episode, getPlaybackSource(), false);
    const resumeAt = videoRef.current?.currentTime ?? 0;
    destroyHls();
    setPlayerError(null);
    onChangeLoading(true);
    const request = ++changeRequest.current;
    const stale = () => request !== changeRequest.current;
    pendingRef.current = { episode, startAt: resumeAt };
    (async () => {
      const found = await runFallback(episode, listAnimeRef.current, failed, stale);
      if (stale()) return;
      if (!found) {
        onChangeLoading(false);
        setPlayerError({
          title: 'The video stopped loading',
          message: 'The stream failed and no other source could play this episode.',
          context: errorContext({ triedSources: failedSourcesRef.current.flags.join(', ') }),
          retry: () => {
            setPlayerError(null);
            changeEpisode(null, true);
          },
        });
        return;
      }
      showSource(found.video, episode, episodeListRef.current, resumeAt > 5 ? resumeAt : undefined);
    })().catch((error) => logError('Switching source failed', error));
    return true;
  };

  /** shows a found stream (or embed) for an episode */
  const showSource = (
    source: any,
    episodeToPlay: number,
    episodes: EpisodeInfo[] | undefined,
    startAt?: number,
  ) => {
    pendingRef.current = null;
    setEpisodeNumber(episodeToPlay);
    episodeRef.current = episodeToPlay; // the TV's title is read before the next render
    setEpisodeTitle(episodes?.[episodeToPlay]?.title?.en ?? `Episode ${episodeToPlay}`);
    setEpisodeDescription(episodes?.[episodeToPlay]?.summary ?? '');
    setShowNextEpisodeButton(canNextEpisode(episodeToPlay));
    setShowPreviousEpisodeButton(canPreviousEpisode(episodeToPlay));
    setProgressUpdated(false);

    const embed = (source as any).embed as string | undefined;
    if (embed) {
      destroyHls();
      playingRef.current = null;
      if (castRef.current) {
        endCast();
        toast("Casting stopped: this source uses a web player, which can't be cast", { id: 'cast', duration: 6000 });
      }
      videoRef.current?.pause();
      setEmbedNoSandbox(!!(source as any).embedNoSandbox);
      setEmbedUrl(embed);
      onChangeLoading(false);
      return;
    }
    setEmbedUrl(null);
    rememberEmbedFallback(source);

    const bestVideo = getBestQualityVideo(source.sources);
    playSource(bestVideo, source.headers, source.subtitles);
    followTorrentSubtitles(source, bestVideo.url);
    getSkipEvents(episodeToPlay, bestVideo).catch((error) =>
      logError('Loading skip times failed', error),
    );
    try {
      if (videoRef.current && startAt !== undefined) videoRef.current.currentTime = startAt;
    } catch (error) {
      console.log(error);
    }
    onChangeLoading(false);
  };

  const canPreviousEpisode = (episode: number): boolean => {
    return episode !== 1;
  };

  const canNextEpisode = (episode: number): boolean => {
    const media = listAnimeRef.current.media;
    const hasNext = episode !== getAvailableEpisodes(media);

    if (!hasNext) {
      const sequel = getSequel(media);

      if (!sequel) return false;
      return getAvailableEpisodes(sequel) !== null;
    }

    return hasNext;
  };

  const handleSkipEvent = () => {
    const video = videoRef.current;
    if (!video || !skipEvents) return;
    const currentEvent = AniSkip.getCurrentEvent(currentTime ?? 0, skipEvents);
    if (!currentEvent) return;
    skipPast(currentEvent);
  };

  /** closes the player, then lets the user pick the right show */
  const wrongShow = () => {
    const episode = episodeNumber || animeEpisodeNumber;
    const flag = getPlaybackSource();
    exitRef.current();
    onWrongShow?.(episode, flag);
  };

  exitRef.current = () => {
    handleExit().catch((error) => {
      logError('Closing the player failed', error);
      onClose();
    });
  };

  // so another episode can take over from the miniplayer (playerSession.ts)
  useEffect(() => {
    setPlayerExit(() => exitRef.current());
    setPlayerShrink(() => shrinkRef.current());
    return () => {
      setPlayerExit(null);
      setPlayerShrink(null);
    };
  }, []);

  // what to open again at the next start, until the player is closed
  const rememberRef = useRef(() => {});
  rememberRef.current = () => {
    const flag = getPlaybackSource();
    if (!episodeNumber || !flag || embedWaits) return;
    const video = videoRef.current;
    const time = embedUrl ? currentTimeRef.current : video?.currentTime;
    // still loading: keep what was there
    if (!embedUrl && !(video && video.duration > 0 && (time ?? 0) > 0)) return;
    const length = embedUrl ? duration : video?.duration;
    rememberPlaying(listAnime, {
      episode: episodeNumber,
      flag,
      torrent: flag === 'TORRENT' ? getPlayingTorrent() : null,
      mini,
      time: time || undefined,
      duration: length && Number.isFinite(length) ? length : undefined,
    });
  };
  useEffect(() => {
    const remember = () => rememberRef.current();
    const timer = setInterval(remember, 3000);
    window.addEventListener('pagehide', remember);
    document.addEventListener('visibilitychange', remember);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', remember);
      document.removeEventListener('visibilitychange', remember);
      forgetPlaying();
    };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = onWindowActive((active) => {
      if (timer) clearTimeout(timer);
      if (active) awayRef.current.back();
      // the miniplayer's own window takes the focus a moment before it counts as open
      else if ((process as any).platform === 'android') awayRef.current.leave();
      else timer = setTimeout(() => awayRef.current.leave(), 250);
    });
    return () => {
      if (timer) clearTimeout(timer);
      stop();
    };
  }, []);

  // keep Discord in sync: new episode, pause/resume, length known
  useEffect(() => {
    if (!show || loading || shownError || !episodeNumber) return;
    sendWatchingPresence(!playing);
  }, [show, loading, shownError, episodeNumber, playing, duration, listAnime]);

  // embed mode: read the embedded player's time (via the main process) to
  // save history, resume where you left off, and mark progress at 85%
  const embedResumed = useRef<string | null>(null);
  useEffect(() => {
    if (!embedUrl || !episodeNumber) return undefined;
    const episode = episodeNumber;
    // show up in Continue Watching right away, even if time can't be read
    const animeId = listAnime.media.id as number;
    if (!getAnimeHistory(animeId)?.history?.[episode]) saveHistory(0, undefined, episode);

    let stopped = false;
    const tick = async () => {
      try {
        const state = await ipcRenderer.invoke('embed-video', 'state');
        if (stopped || !state || !(state.d > 0)) return;
        if (state.paused === false && awayRef.current.hold()) awayRef.current.leave();
        setCurrentTime(state.t);
        setDuration(state.d);
        // resume once per episode (only near the start, so a manual seek wins)
        if (embedResumed.current !== embedUrl) {
          embedResumed.current = embedUrl;
          const saved = getAnimeHistory(animeId)?.history?.[episode]?.time ?? 0;
          if (saved > 30 && saved < state.d - 60 && state.t < 15)
            await ipcRenderer.invoke('embed-video', 'seek', saved);
          return;
        }
        if (state.t > 1) saveHistory(state.t, state.d, episode);
        if (
          state.t / state.d > 0.85 &&
          (STORE.get('update_progress') as boolean) &&
          !progressUpdated
        )
          updateCurrentProgress(true);
      } catch (error) {
        logError('Reading embedded player time failed', error);
      }
    };
    const timer = setInterval(tick, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [embedUrl, episodeNumber, progressUpdated]);

  // media keys / Windows media overlay: play, pause, next & previous episode
  const mediaKeyActions = useRef<{
    play: () => void;
    pause: () => void;
    next: () => void;
    previous: () => void;
  }>({ play: () => {}, pause: () => {}, next: () => {}, previous: () => {} });
  mediaKeyActions.current = {
    play: () => {
      awayRef.current.wanted = true; // a media key, from any window
      playVideo();
    },
    pause: () => pauseVideo(),
    next: () => {
      if (canNextEpisode(episodeNumber)) changeEpisode(episodeNumber + 1);
    },
    previous: () => {
      if (canPreviousEpisode(episodeNumber)) changeEpisode(episodeNumber - 1);
    },
  };
  useEffect(() => {
    const session = (navigator as any).mediaSession;
    if (!session || !show) return undefined;
    const set = (action: string, handler: (() => void) | null) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // action not supported
      }
    };
    set('play', () => mediaKeyActions.current.play());
    set('pause', () => mediaKeyActions.current.pause());
    set('nexttrack', () => mediaKeyActions.current.next());
    set('previoustrack', () => mediaKeyActions.current.previous());
    return () => {
      ['play', 'pause', 'nexttrack', 'previoustrack'].forEach((a) => set(a, null));
    };
  }, [show]);

  useEffect(() => {
    const session = (navigator as any).mediaSession;
    const MediaMetadataCtor = (window as any).MediaMetadata;
    if (!session || !MediaMetadataCtor || !show || !episodeNumber) return;
    const cover = listAnime.media.coverImage?.large;
    try {
      session.metadata = new MediaMetadataCtor({
        title: titleText(listAnime.media.title),
        artist: episodeTitle || `Episode ${episodeNumber}`,
        album: 'Hoshi',
        artwork: cover ? [{ src: cover, sizes: '460x650', type: 'image/jpeg' }] : [],
      });
    } catch {
      // metadata is optional
    }
  }, [show, episodeNumber, episodeTitle, listAnime]);

  // watchdog: never leave the user on an endless spinner
  useEffect(() => {
    if (!loading || shownError) return undefined;
    let since = Date.now();
    const timer = setInterval(() => {
      // choosing a torrent, or going through them until one starts
      if (getPlaybackSource() === 'TORRENT' && (isPopupOpen() || isTorrentStarting())) since = Date.now();
      if (Date.now() - since < 60000) return;
      clearInterval(timer);
      if (tryNextTorrent()) return;
      logError('Loading watchdog', 'still loading after 60 seconds');
      setPlayerError({
        title: 'Still loading...',
        message:
          'This is taking much longer than usual (over 60 seconds). The source may be down or very slow.',
        context: errorContext(),
        stuck: true,
        retry: () => {
          setPlayerError(null);
          changeEpisode(null, true);
        },
      });
    }, 2000);
    return () => clearInterval(timer);
  }, [loading, shownError, streamStatus]);

  const miniControls = (
    <MiniControls
      videoRef={videoRef}
      title={titleText(listAnime.media.title)}
      episode={episodeNumber ? `Episode ${episodeNumber}` : ''}
      error={shownError?.title}
      embed={!!embedUrl}
      playing={playing}
      loading={!!loading}
      progress={duration ? (currentTime ?? 0) / duration : 0}
      onToggle={togglePlaying}
      // while casting it's only the remote: the TV keeps playing
      onHidden={() => !castTarget && !embedUrl && pauseVideo()}
      onExpand={leaveMini}
      onClose={() => exitRef.current()}
    />
  );

  return ReactDOM.createPortal(
    show && (
      <>
        {shownError && !mini && (
          <ErrorScreen
            details={shownError}
            backLabel="Close player"
            onBack={() => exitRef.current()}
            onRetry={
              playerError?.retry ??
              (externalError && onRetry ? () => onRetry() : undefined)
            }
            onDismiss={playerError?.stuck ? () => setPlayerError(null) : undefined}
            zIndex={100000}
          />
        )}
        {showSources && !mini && (
          <SourcePicker
            listAnimeData={listAnime}
            episode={wantedEpisode()}
            current={getPlaybackSource()}
            torrentName={getPlaybackSource() === 'TORRENT' ? describePlayingTorrent()?.title : undefined}
            onClose={() => setShowSources(false)}
            onPick={(flag) => {
              setShowSources(false);
              if (flag === 'TORRENT') openTorrentList();
              else pickSource(flag);
            }}
          />
        )}
        {embedUrl && (
          <div className={`embed-player ${mini ? 'mini' : ''}`}>
            {mini && miniControls}
            <div className="embed-topbar">
              <button className="embed-back" onClick={goBack} title="Back (Esc)">
                <FontAwesomeIcon icon={faArrowLeft} />
              </button>
              <div className="embed-title">
                <span>{titleText(listAnime.media.title)}</span>
                <small>
                  {loading ? 'Loading episode...' : episodeTitle} · embedded player
                </small>
              </div>
              <div className="embed-actions">
                <button onClick={openSources}>Sources</button>
                {showPreviousEpisodeButton && (
                  <button disabled={loading} onClick={() => changeEpisode(episodeNumber - 1)}>
                    <FontAwesomeIcon icon={faChevronLeft} /> Previous
                  </button>
                )}
                <button
                  className={progressUpdated ? 'done' : ''}
                  disabled={progressUpdated}
                  title="Embedded players can't report progress, so mark it yourself"
                  onClick={() => updateCurrentProgress(true)}
                >
                  <FontAwesomeIcon icon={faCheck} />{' '}
                  {progressUpdated ? 'Marked as watched' : 'Mark as watched'}
                </button>
                {showNextEpisodeButton && (
                  <button disabled={loading} onClick={() => changeEpisode(episodeNumber + 1)}>
                    Next <FontAwesomeIcon icon={faChevronRight} />
                  </button>
                )}
                {onWrongShow && usesTitleMatching(getPlaybackSource()) && (
                  <button
                    title="Pick the right show on this source"
                    onClick={wrongShow}
                  >
                    Wrong show?
                  </button>
                )}
              </div>
            </div>
            {embedWaits ? (
              <button className="embed-waits" onClick={playVideo}>
                <FontAwesomeIcon icon={faPlay} />
                <span>Continue episode {episodeNumber}</span>
              </button>
            ) : (
            <iframe
              key={embedUrl}
              className="embed-frame"
              src={embedUrl}
              title="Embedded player"
              allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
              allowFullScreen
              // no popups / no taking over the app window (main.ts also guards)
              sandbox={
                embedNoSandbox
                  ? undefined
                  : 'allow-scripts allow-same-origin allow-forms allow-presentation'
              }
            />
            )}
          </div>
        )}
        <div
          className={`container ${showControls ? 'show-controls' : ''} ${showPauseInfo ? 'show-pause-info' : ''} ${loading && !shownError && !embedUrl ? 'preparing' : ''} ${mini ? 'mini' : ''} ${fill ? 'fill' : ''} ${popout && !embedUrl ? 'popped' : ''}`}
          onMouseMove={handleMouseMove}
          ref={containerRef}
        >
          {mini && !embedUrl && !popout && miniControls}
          {mini && popout && (
            <PopoutPlayer
              win={popout}
              videoRef={videoRef}
              title={titleText(listAnime.media.title)}
              episode={episodeTitle}
              error={shownError?.title ?? (embedUrl ? "This source's web player can't be popped out" : undefined)}
              playing={playing}
              loading={!!loading}
              progress={duration ? (currentTime ?? 0) / duration : 0}
              onToggle={togglePlaying}
              onSeek={(seconds) => {
                if (videoRef.current) videoRef.current.currentTime += seconds;
              }}
              onKey={(event) => {
                if (event.key === ' ' || /^(Arrow|[nps]$)/i.test(event.key)) handleVideoPlayerKeydown(event);
              }}
              onExpand={() => {
                ipcRenderer.send('popout-show-main');
                leaveMini();
              }}
              onClose={() => exitRef.current()}
              onGone={() => setPopout(null)}
            />
          )}
          {loading && !shownError && !embedUrl && (
            <div className="loading-backdrop">
              {(listAnime.media.bannerImage || listAnime.media.coverImage?.extraLarge || listAnime.media.coverImage?.large) && (
                <img
                  className="backdrop-art"
                  src={listAnime.media.bannerImage || listAnime.media.coverImage?.extraLarge || listAnime.media.coverImage?.large}
                  alt=""
                />
              )}
              <div className="backdrop-center">
                <div className="spinner" />
                <div className="backdrop-title">
                  {titleText(listAnime.media.title)}
                </div>
                <div className="backdrop-status">
                  {streamStatus || (episodeNumber ? `Preparing episode ${episodeNumber}...` : 'Preparing stream...')}
                </div>
              </div>
            </div>
          )}
          <div className="pause-info">
            <div className="content">
              <h1 className="you-are-watching">You are watching</h1>
              <h1 id="pause-info-anime-title">
                {titleText(listAnime.media.title)}
              </h1>
              <h1 id="pause-info-episode-title">{episodeTitle}</h1>
              <h1 id="pause-info-episode-description">{episodeDescription}</h1>
            </div>
          </div>
          {showSkipEvent && !/ $/.test(skipEvent) && (
            <div
              className="skip-button"
              style={{
                zIndex: '1000',
                marginRight: '10px',
                marginBottom: '20px',
              }}
            >
              <ButtonMain
                text={skipEvent}
                icon={faFastForward}
                tint="light"
                onClick={handleSkipEvent}
              />
            </div>
          )}
          <div
            className={`shadow-controls ${showCursor ? 'show-cursor' : ''}`}
            onClick={togglePlayingWithoutPropagation}
            onDoubleClick={toggleFullScreenWithoutPropagation}
          >
            <TopControls
              videoRef={videoRef}
              hls={hlsData}
              listAnimeData={listAnime}
              episodesInfo={episodeList}
              episodeNumber={episodeNumber}
              episodeTitle={episodeTitle}
              subtitleTracks={subtitleTracks}
              showNextEpisodeButton={showNextEpisodeButton}
              showPreviousEpisodeButton={showPreviousEpisodeButton}
              fullscreen={fullscreen}
              onSubtitleTrack={setSubtitleTrack}
              currentSubtitle={currentSubtitle}
              subtitleNote={subtitleNote}
              audioTracks={audioTracks}
              currentAudio={currentAudio}
              onAudioTrack={chooseAudio}
              onDubInFile={switchDubInFile}
              onFullScreentoggle={toggleFullScreen}
              onPiPToggle={togglePiP}
              onChangeEpisode={changeEpisode}
              onExit={goBack}
              onClick={togglePlayingWithoutPropagation}
              onDblClick={toggleFullScreenWithoutPropagation}
              onDropdownToggle={handleDropdownToggle}
              subtitleOffset={subtitleOffset}
              onSubtitleOffset={setSubtitleOffset}
              onSources={openSources}
              onWrongShow={
                onWrongShow && usesTitleMatching(getPlaybackSource())
                  ? wrongShow
                  : undefined
              }
              castTarget={castTarget}
              castConnecting={castConnecting}
              onCast={startCast}
              onCastStop={() => endCast()}
            />
            <MidControls
              videoRef={videoRef}
              playing={playing}
              playVideo={playVideo}
              pauseVideo={pauseVideo}
              loading={loading}
              onClick={togglePlayingWithoutPropagation}
              onDblClick={toggleFullScreenWithoutPropagation}
            />
            <BottomControls
              videoRef={videoRef}
              containerRef={containerRef}
              currentTime={currentTime}
              duration={duration}
              skipEvents={skipEvents}
              playing={playingRef.current}
              buffered={buffered}
              playVideo={playVideo}
              pauseVideo={pauseVideo}
              onClick={togglePlayingWithoutPropagation}
              onDblClick={toggleFullScreenWithoutPropagation}
            />
          </div>
          {castTarget && (
            <div className="cast-screen">
              {(listAnime.media.bannerImage || listAnime.media.coverImage?.extraLarge) && (
                <img
                  className="cast-art"
                  src={listAnime.media.bannerImage || listAnime.media.coverImage?.extraLarge}
                  alt=""
                />
              )}
              <div>
                Playing on {castTarget.name}
                <br />
                <small>Keep Hoshi open: it sends the video to the TV</small>
              </div>
            </div>
          )}
          <video
            id="video"
            playsInline
            ref={videoRef}
            onTimeUpdate={handleTimeUpdate}
            onPause={handleVideoPause}
            onPlay={() => {
              // loaded, or went on to the next episode, while Hoshi isn't the active window
              if (awayRef.current.hold()) {
                pauseVideo();
                awayRef.current.paused = true;
              } else setPlaying(true);
            }}
            onEnded={handleVideoEnd}
            onError={() => {
              // direct (non-HLS) videos; HLS errors are handled by hls.js
              if (hlsRef.current || !videoRef.current?.error) return;
              const mediaError = videoRef.current.error;
              logError('Video element error', `${mediaError.code} ${mediaError.message}`);
              if (fallBackToEmbed()) return;
              if (tryNextSource()) return;
              onChangeLoading(false);
              setPlayerError({
                title: 'The video could not be played',
                message: 'The video file failed to load or is in an unsupported format.',
                error: `MediaError ${mediaError.code}: ${mediaError.message || 'unknown'}`,
                context: errorContext({ videoUrl: videoRef.current.currentSrc }),
                retry: () => {
                  setPlayerError(null);
                  changeEpisode(null, true);
                },
              });
            }}
            crossOrigin="anonymous"
          ></video>
          <DebandLayer
            videoRef={videoRef}
            // the plain video only: Frame gen and Anime4K deband it themselves
            enabled={!castTarget && !mini && debandOn && !hdrPeak && upscaleMode === 'off' && !frameGenOn}
            onError={(error) => {
              logError('Debanding failed', String(error));
              toast.error(`Debanding is not available: ${error instanceof Error ? error.message : String(error)}`, {
                id: 'deband-error',
                duration: 6000,
              });
            }}
          />
          <FrameGenLayer
            videoRef={videoRef}
            mode={frameGenOn ? frameGenMode : 'off'}
            hdrPeak={hdrPeak}
            upscale={upscaleMode}
            deband={debandOn}
            onMissing={() => setFrameGenFailed(true)}
            onLimit={(what, stats) => {
              logError(
                what === 'off' ? 'Frame generation turned off: too slow' : 'Frame generation: upscaling left out, too slow',
                JSON.stringify({ ...stats, target: frameGenMode, upscale: upscaleMode, deband: debandOn }),
              );
              if (what === 'off') setFrameGenFailed(true);
              toast(
                what === 'off'
                  ? "Frame generation turned off: this PC can't keep up with it right now"
                  : 'Upscaling paused: too heavy together with frame generation on this PC',
                { id: 'framegen-limit', duration: 6000 },
              );
            }}
            onError={(error) => {
              setFrameGenFailed(true);
              logError('Frame generation failed', String(error));
              toast.error(`Frame generation stopped: ${error instanceof Error ? error.message : String(error)}`, {
                id: 'framegen-error',
                duration: 6000,
              });
            }}
          />
          <UpscaleLayer
            videoRef={videoRef}
            // Frame gen upscales its own frames (frameGen.ts)
            mode={!frameGenOn && !castTarget && !mini ? upscaleMode : 'off'}
            hdrPeak={hdrPeak}
            deband={debandOn}
            onError={(error) => {
              logError('Upscaling failed', String(error));
              // off for this session only; the saved setting stays
              setUpscaleMode('off');
              window.dispatchEvent(new CustomEvent(UPSCALE_EVENT, { detail: 'off' }));
              toast.error(
                `Upscaling stopped: ${
                  error instanceof Error ? error.message : String(error)
                }`,
                { duration: 6000 },
              );
            }}
          />
          <HdrLayer
            videoRef={videoRef}
            // the plain video only: Anime4K / Frame gen apply HDR themselves
            mode={hdrPeak && !frameGenOn && upscaleMode === 'off' ? hdrMode : 'off'}
            onError={(error) => {
              logError('HDR filter failed', String(error));
              toast.error(`HDR filter is not available: ${error instanceof Error ? error.message : String(error)}`, {
                id: 'hdr-error',
                duration: 6000,
              });
            }}
          />
        </div>
      </>
    ),
    videoPlayerRoot!,
  );
};

export default VideoPlayer;
