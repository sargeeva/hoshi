import { titleText } from '../../../modules/titles';
import 'react-activity/dist/Dots.css';

import { ISubtitle } from '../../../types/streamTypes';
import {
  faAngleLeft,
  faCircleQuestion,
  faCompress,
  faExpand,
  faServer,
  faUpRightFromSquare,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';

import { ListAnimeData } from '../../../types/anilistAPITypes';
import { EpisodeInfo } from '../../../types/types';
import CastButton from './CastButton';
import { CastTarget } from './castVideo';
import VideoEpisodesChange from './VideoEpisodesChange';
import { AudioChoice } from './audioTracks';
import VideoSettings from './VideoSettings';

interface TopControlsProps {
  videoRef: React.RefObject<HTMLVideoElement>;
  hls?: Hls;
  listAnimeData: ListAnimeData;
  episodesInfo?: EpisodeInfo[];
  episodeNumber: number;
  episodeTitle: string;
  showPreviousEpisodeButton: boolean;
  showNextEpisodeButton: boolean;
  fullscreen: boolean;
  subtitleTracks?: ISubtitle[];
  onSubtitleTrack: (track: ISubtitle) => void;
  currentSubtitle: ISubtitle | null;
  subtitleNote: string | null;
  audioTracks: AudioChoice[];
  currentAudio: number | null;
  onAudioTrack: (id: number) => void;
  /** sub <-> dub without another stream; false when that isn't possible */
  onDubInFile: (dubbed: boolean) => boolean;
  onFullScreentoggle: () => void;
  onPiPToggle: () => void;
  onChangeEpisode: (
    episode: number | null,
    reloadAtPreviousTime?: boolean,
  ) => Promise<boolean>;
  onExit: () => void;
  onClick?: (event: any) => void;
  onDblClick?: (event: any) => void;
  onDropdownToggle: (isDropdownOpen: boolean) => void;
  subtitleOffset: number;
  onSubtitleOffset: (offset: number) => void;
  /** the torrent list or the source list */
  onSources: () => void;
  /** shown for sources that match shows by title */
  onWrongShow?: () => void;
  castTarget: CastTarget | null;
  castConnecting: CastTarget | null;
  onCast: (target: CastTarget) => void;
  onCastStop: () => void;
}

const TopControls: React.FC<TopControlsProps> = ({
  videoRef,
  hls,
  listAnimeData,
  episodesInfo,
  episodeNumber,
  episodeTitle,
  showPreviousEpisodeButton,
  showNextEpisodeButton,
  fullscreen,
  onFullScreentoggle,
  onPiPToggle,
  onChangeEpisode,
  onExit,
  onClick,
  onDblClick,
  onDropdownToggle,
  subtitleTracks,
  onSubtitleTrack,
  currentSubtitle,
  subtitleNote,
  audioTracks,
  currentAudio,
  onAudioTrack,
  onDubInFile,
  subtitleOffset,
  onSubtitleOffset,
  onSources,
  onWrongShow,
  castTarget,
  castConnecting,
  onCast,
  onCastStop,
}) => {
  const settingsRef = useRef<HTMLDivElement>(null);

  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showEpisodesChange, setShowEpisodesChange] = useState<boolean>(false);

  const [showCast, setShowCast] = useState<boolean>(false);

  useEffect(() => {
    onDropdownToggle(showSettings || showEpisodesChange || showCast);
  }, [showSettings, showEpisodesChange, showCast]);

  const closeOthers = () => {
    setShowSettings(false);
    setShowEpisodesChange(false);
    setShowCast(false);
    if (videoRef.current) videoRef.current.focus();
  };

  // a click anywhere else closes the open menu; on the picture it does only that
  const menuOpen = showSettings || showEpisodesChange || showCast;
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPress = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest?.('.settings-content, .other-episodes-content, .cast-content')) return;
      closeOthers();
      if (target.closest?.('button, input, a, .exit-video, .video-timeline, .mini-volume, .video-duration')) return;
      const swallow = (click: MouseEvent) => {
        click.stopPropagation();
        click.preventDefault();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      window.addEventListener('pointerup', () => setTimeout(() => window.removeEventListener('click', swallow, true), 50), {
        once: true,
      });
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => window.removeEventListener('pointerdown', onPress, true);
  }, [menuOpen]);

  return (
    <div className="up-controls" onClick={onClick} onDoubleClick={onDblClick}>
      <div className="left">
        <div className="info exit-video" onClick={onExit}>
          <span className="title">{titleText(listAnimeData.media.title)}</span>
          <span className="back">
            <FontAwesomeIcon className="i" icon={faAngleLeft} />
            <span className="episode">
              {`Ep. ${episodeNumber} - ${episodeTitle}`}
            </span>
          </span>
        </div>
      </div>
      <div className="center" />
      <div className="right">
        <VideoSettings
          show={showSettings}
          subtitleTracks={subtitleTracks?.filter(
            (value) =>
              value.lang &&
              value.lang !== 'Thumbnails' &&
              value.lang !== 'thumbnails',
          )}
          videoRef={videoRef}
          ref={settingsRef}
          hls={hls}
          onSubtitleTrack={onSubtitleTrack}
          currentSubtitle={currentSubtitle}
          subtitleNote={subtitleNote}
          audioTracks={audioTracks}
          currentAudio={currentAudio}
          onAudioTrack={onAudioTrack}
          onDubInFile={onDubInFile}
          onShow={(show) => {
            closeOthers();
            setShowSettings(show);
          }}
          onChangeEpisode={onChangeEpisode}
          subtitleOffset={subtitleOffset}
          onSubtitleOffset={onSubtitleOffset}
        />
        <VideoEpisodesChange
          show={showEpisodesChange}
          onShow={(show) => {
            closeOthers();
            setShowEpisodesChange(show);
          }}
          listAnimeData={listAnimeData}
          episodeNumber={episodeNumber}
          episodesInfo={episodesInfo}
          showPreviousEpisodeButton={showPreviousEpisodeButton}
          showNextEpisodeButton={showNextEpisodeButton}
          onChangeEpisode={onChangeEpisode}
        />
        <button className="b-player" onClick={onSources}>
          <div className="tooltip">
            <FontAwesomeIcon className="i" icon={faServer} />
            <span className="tooltip-text">Sources (B)</span>
          </div>
        </button>
        {onWrongShow && (
          <button className="b-player" onClick={onWrongShow}>
            <div className="tooltip">
              <FontAwesomeIcon className="i" icon={faCircleQuestion} />
              <span className="tooltip-text">Wrong show? Pick the right one</span>
            </div>
          </button>
        )}
        <CastButton
          target={castTarget}
          connecting={castConnecting}
          show={showCast}
          onShow={(show) => {
            closeOthers();
            setShowCast(show);
          }}
          onPick={onCast}
          onStop={onCastStop}
        />
        {!castTarget && <button className="b-player" onClick={onPiPToggle}>
          <div className="tooltip">
            <FontAwesomeIcon className="i" icon={faUpRightFromSquare} />
            <span className="tooltip-text">Picture-in-Picture</span>
          </div>
        </button>}
        <button className="b-player fullscreen" onClick={onFullScreentoggle}>
          <div className="tooltip">
            <FontAwesomeIcon
              className="i"
              icon={fullscreen ? faCompress : faExpand}
            />
            {
              <span className="tooltip-text">
                {fullscreen ? 'Exit Fullscreen (F)' : 'Enter Fullscreen (F)'}
              </span>
            }
          </div>
        </button>
      </div>
    </div>
  );
};

export default TopControls;
