import { ISubtitle } from '../../../types/streamTypes';
import {
  getSubtitleBackground,
  getSubtitleSize,
  isFileSubtitle,
  rememberSubtitle,
  setSubtitleStyle,
  SUBTITLE_BACKGROUND_KEY,
  SUBTITLE_BACKGROUNDS,
  SUBTITLE_SIZE_KEY,
  SUBTITLE_SIZES,
  SUBTITLES_OFF,
} from '../../../modules/subtitles';
import {
  faClock,
  faClosedCaptioning,
  faGear,
  faWandMagicSparkles,
  faDroplet,
  faSun,
  faForwardFast,
  faLanguage,
  faRotateRight,
  faVideo,
  faVolumeHigh,
  faVolumeLow,
  faVolumeXmark,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Store from 'electron-store';
import Hls from 'hls.js';
import React, {
  ChangeEvent,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import { AudioChoice } from './audioTracks';
import Select from '../Select';
import {
  isWebGPUAvailable,
  UPSCALE_EVENT,
  UPSCALE_MODES,
  UPSCALE_STORE_KEY,
  UpscaleMode,
} from '../../../modules/upscaler';
import { DEBAND_EVENT, isDebandOn, setDeband } from '../../../modules/deband';
import { HDR_EVENT, HdrMode, canShowHdr, getHdrMode, setHdrMode } from '../../../modules/hdr';
import { FRAMEGEN_EVENT, FrameGenMode, getFrameGenMode, setFrameGenMode } from '../../../modules/framegen';

const STORE = new Store();

interface SettingsProps {
  show: boolean;
  onShow: (show: boolean) => void;
  videoRef: React.RefObject<HTMLVideoElement>;
  subtitleTracks?: ISubtitle[];
  onSubtitleTrack: (track: ISubtitle) => void;
  currentSubtitle: ISubtitle | null;
  subtitleNote: string | null;
  audioTracks: AudioChoice[];
  currentAudio: number | null;
  onAudioTrack: (id: number) => void;
  /** sub <-> dub without another stream; false when that isn't possible */
  onDubInFile: (dubbed: boolean) => boolean;
  hls?: Hls;
  onChangeEpisode: (
    episode: number | null,
    reloadAtPreviousTime?: boolean,
  ) => Promise<boolean>;
  subtitleOffset: number;
  onSubtitleOffset: (offset: number) => void;
}

const VideoSettings = forwardRef<HTMLDivElement, SettingsProps>(
  (
    {
      show,
      onShow,
      videoRef,
      hls,
      onChangeEpisode,
      onSubtitleTrack,
      currentSubtitle,
      subtitleNote,
      audioTracks,
      currentAudio,
      onAudioTrack,
      onDubInFile,
      subtitleTracks,
      subtitleOffset,
      onSubtitleOffset,
    },
    ref,
  ) => {
    const [subtitleSize, setSubtitleSize] = useState<string>(getSubtitleSize());
    const [subtitleBackground, setSubtitleBackground] = useState<string>(
      getSubtitleBackground(),
    );
    const shiftSubtitles = (delta: number) =>
      onSubtitleOffset(Math.round((subtitleOffset + delta) * 100) / 100);
    const [hlsData, setHlsData] = useState<Hls>();
    const [watchDubbed, setWatchDubbed] = useState<boolean>(
      STORE.get('dubbed') as boolean,
    );
    const [introSkipTime, setIntroSkipTime] = useState<number>(
      STORE.get('intro_skip_time') as number,
    );
    const [skipTime, setSkipTime] = useState<number>(
      STORE.get('key_press_skip') as number,
    );
    const [isMuted, setIsMuted] = useState(false);
    const [volume, setVolume] = useState<number>(STORE.get('volume') as number);
    const [upscaleMode, setUpscaleMode] = useState<UpscaleMode>(
      () => (STORE.get(UPSCALE_STORE_KEY, 'off') as UpscaleMode) || 'off',
    );
    // keep in sync when the player turns it off after an error
    useEffect(() => {
      const onChange = (event: Event) =>
        setUpscaleMode(((event as CustomEvent).detail as UpscaleMode) || 'off');
      window.addEventListener(UPSCALE_EVENT, onChange);
      return () => window.removeEventListener(UPSCALE_EVENT, onChange);
    }, []);
    const [frameGen, setFrameGen] = useState<FrameGenMode>(getFrameGenMode);
    useEffect(() => {
      const onChange = (event: Event) => setFrameGen(((event as CustomEvent).detail as FrameGenMode) || 'off');
      window.addEventListener(FRAMEGEN_EVENT, onChange);
      return () => window.removeEventListener(FRAMEGEN_EVENT, onChange);
    }, []);
    const [hdr, setHdr] = useState<HdrMode>(getHdrMode);
    useEffect(() => {
      const onChange = (event: Event) => setHdr(((event as CustomEvent).detail as HdrMode) || 'off');
      window.addEventListener(HDR_EVENT, onChange);
      return () => window.removeEventListener(HDR_EVENT, onChange);
    }, []);
    const hdrScreen = canShowHdr();
    const [debandOn, setDebandOn] = useState<boolean>(isDebandOn);
    useEffect(() => {
      const onChange = (event: Event) => setDebandOn((event as CustomEvent).detail === true);
      window.addEventListener(DEBAND_EVENT, onChange);
      return () => window.removeEventListener(DEBAND_EVENT, onChange);
    }, []);
    const [speed, setSpeed] = useState('1');
    const [changeEpisodeLoading, setChangeEpisodeLoading] =
      useState<boolean>(false);

    // useEffect(() => {
    //   console.log('show');
    // }, [show]);
    // useEffect(() => {
    //   console.log('videoRef');
    // }, [videoRef]);
    // useEffect(() => {
    //   console.log('subtitleTracks');
    // }, [subtitleTracks]);
    // useEffect(() => {
    //   console.log('hls');
    // }, [hls]);
    // useEffect(() => {
    //   console.log('onShow');
    // }, [onShow]);
    // useEffect(() => {
    //   console.log('onSubtitleTrack');
    // }, [onSubtitleTrack]);
    // useEffect(() => {
    //   console.log('onChangeEpisode');
    // }, [onChangeEpisode]);

    useEffect(() => {
      if (videoRef.current) {
        videoRef.current.volume = volume;
      }

      const handleVideoVolumeChange = () => {
        if (videoRef.current) {
          setIsMuted(videoRef.current.muted);
          setVolume(videoRef.current.volume);
        }
      };

      const videoElement = videoRef.current;
      if (videoElement) {
        videoElement.addEventListener('volumechange', handleVideoVolumeChange);
      }

      return () => {
        if (videoElement) {
          videoElement.removeEventListener(
            'volumechange',
            handleVideoVolumeChange,
          );
        }
      };
    }, []);

    useEffect(() => {
      setHlsData(hls);
    }, [hls]);

    const toggleShow = useCallback(() => {
      onShow(!show);
    }, [show, onShow]);

    const handleQualityChange = useCallback(
      (index: number) => {
        if (hlsData) {
          hlsData.currentLevel = index;
        }
      },
      [hlsData],
    );

    const toggleMute = useCallback(() => {
      if (videoRef.current) {
        videoRef.current.muted = !videoRef.current.muted;
        setIsMuted(videoRef.current.muted);
        setVolume(videoRef.current.muted ? 0 : videoRef.current.volume);
      }
    }, [videoRef]);

    const handleVolumeChange = (event: ChangeEvent<HTMLInputElement>) => {
      const newVolume = parseFloat(event.target.value);
      if (videoRef.current) {
        STORE.set('volume', newVolume);
        videoRef.current.volume = newVolume;
        setVolume(newVolume);
      }
    };

    const handleSpeedChange = (value: any) => {
      const speedValue = parseFloat(value);
      setSpeed(value);
      if (videoRef.current) {
        videoRef.current.playbackRate = speedValue;
      }
    };

    const handleWatchDubbedChange = async () => {
      // a file with both: only its audio track changes
      if (onDubInFile(!watchDubbed)) {
        STORE.set('dubbed', !watchDubbed);
        setWatchDubbed(!watchDubbed);
        window.dispatchEvent(new Event('play-choice')); // the anime page behind it
        return;
      }
      const previous = STORE.get('dubbed');
      STORE.set('dubbed', !watchDubbed);

      setChangeEpisodeLoading(true);

      if (await onChangeEpisode(null, true)) {
        setWatchDubbed(!watchDubbed);
        window.dispatchEvent(new Event('play-choice'));
        setChangeEpisodeLoading(false);
      } else {
        STORE.set('dubbed', previous);
        setChangeEpisodeLoading(false);
      }
    };

    const handleIntroSkipTimeChange = (value: any) => {
      STORE.set('intro_skip_time', parseInt(value));
      setIntroSkipTime(parseInt(value));
    };

    const handleSkipTimeChange = (value: any) => {
      STORE.set('key_press_skip', parseInt(value));
      setSkipTime(parseInt(value));
    };

    const handleChangeSubtitleTrack = (value: ISubtitle) => {
      rememberSubtitle(value);
      onSubtitleTrack(value);
    };

    return (
      <div className="settings-content">
        <button
          className={`b-player ${show ? 'active' : ''}`}
          onClick={toggleShow}
        >
          <div className="tooltip">
            <FontAwesomeIcon className="i" icon={faGear} />
            <div className="tooltip-text">Settings</div>
          </div>
        </button>
        {show && (
          <div ref={ref} className="dropdown">
            <li className="quality">
              <span>
                <FontAwesomeIcon className="i label" icon={faVideo} />
                Quality
              </span>
              {hlsData && (
                <Select
                  zIndex={29}
                  options={[
                    ...hlsData?.levels?.map((level, index) => ({
                      label: `${level.height}p`,
                      value: index,
                    })),
                  ]}
                  selectedValue={hlsData?.currentLevel}
                  onChange={handleQualityChange}
                  width={110}
                />
              )}
            </li>
            <li className="volume">
              <span onClick={toggleMute}>
                {isMuted ? (
                  <FontAwesomeIcon className="i label" icon={faVolumeXmark} />
                ) : volume <= 0.3 ? (
                  <FontAwesomeIcon className="i label" icon={faVolumeLow} />
                ) : (
                  <FontAwesomeIcon className="i label" icon={faVolumeHigh} />
                )}
                Volume
              </span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.1"
                value={volume}
                onChange={handleVolumeChange}
              />
            </li>
            <li className="playback">
              <span>
                <FontAwesomeIcon className="i label" icon={faClock} />
                Speed
              </span>
              <Select
                zIndex={28}
                options={[
                  { label: '0.25', value: '0.25' },
                  { label: '0.50', value: '0.50' },
                  { label: '0.75', value: '0.75' },
                  { label: '1', value: '1' },
                  { label: '1.25', value: '1.25' },
                  { label: '1.50', value: '1.50' },
                  { label: '1.75', value: '1.75' },
                  { label: '2', value: '2' },
                ]}
                selectedValue={speed}
                onChange={handleSpeedChange}
                width={100}
              />
            </li>
            <li className="skip-time">
              <span>
                <FontAwesomeIcon className="i label" icon={faRotateRight} />
                Skip Time
              </span>
              <Select
                zIndex={27}
                options={[
                  { label: '1', value: 1 },
                  { label: '2', value: 2 },
                  { label: '3', value: 3 },
                  { label: '4', value: 4 },
                  { label: '5', value: 5 },
                ]}
                selectedValue={skipTime}
                onChange={handleSkipTimeChange}
                width={100}
              />
            </li>
            {audioTracks.length > 1 && (
              <li className="audio-tracks">
                <span>
                  <FontAwesomeIcon className="i label" icon={faVolumeHigh} />
                  Audio
                </span>
                <Select
                  zIndex={27}
                  options={audioTracks.map((t) => ({ label: t.label, value: t.id }))}
                  selectedValue={currentAudio ?? undefined}
                  onChange={onAudioTrack}
                  width={170}
                />
              </li>
            )}
            {subtitleNote && !subtitleTracks?.length && (
              <li className="subtitle-tracks">
                <span>
                  <FontAwesomeIcon className="i label" icon={faLanguage} />
                  Subtitles
                </span>
                <Select options={[{ label: subtitleNote, value: 0 }]} selectedValue={0} disabled width={170} />
              </li>
            )}
            {!!subtitleTracks?.length && (
              <li className="subtitle-tracks">
                <span>
                  <FontAwesomeIcon className="i label" icon={faLanguage} />
                  Subtitles
                </span>
                <Select
                  zIndex={26}
                  options={[SUBTITLES_OFF, ...subtitleTracks].map((value) => ({
                    label: value.lang,
                    value: value,
                  }))}
                  selectedValue={currentSubtitle ?? SUBTITLES_OFF}
                  onChange={handleChangeSubtitleTrack}
                  width={isFileSubtitle(subtitleTracks[0]) ? 170 : 100}
                />
              </li>
            )}
            {!!subtitleTracks?.length && (
              <>
                <li className="subtitle-size">
                  <span>
                    <FontAwesomeIcon className="i label" icon={faClosedCaptioning} />
                    Subtitle Size
                  </span>
                  <Select
                    zIndex={25}
                    options={SUBTITLE_SIZES.map((s) => ({ label: s.label, value: s.value }))}
                    selectedValue={subtitleSize}
                    onChange={(value: string) => {
                      setSubtitleStyle(SUBTITLE_SIZE_KEY, value);
                      setSubtitleSize(value);
                    }}
                    width={100}
                  />
                </li>
                <li className="subtitle-background">
                  <span>
                    <FontAwesomeIcon className="i label" icon={faClosedCaptioning} />
                    Subtitle Style
                  </span>
                  <Select
                    zIndex={24}
                    options={SUBTITLE_BACKGROUNDS}
                    selectedValue={subtitleBackground}
                    onChange={(value: string) => {
                      setSubtitleStyle(SUBTITLE_BACKGROUND_KEY, value);
                      setSubtitleBackground(value);
                    }}
                    width={100}
                  />
                </li>
                <li className="subtitle-offset">
                  <span title="Keys: G = earlier, H = later">
                    <FontAwesomeIcon className="i label" icon={faClock} />
                    Subtitle Timing
                  </span>
                  <div className="offset-controls">
                    <button onClick={() => shiftSubtitles(-0.5)} title="Earlier (G)">−</button>
                    <span
                      className="offset-value"
                      title="Click to reset"
                      onClick={() => onSubtitleOffset(0)}
                    >
                      {subtitleOffset > 0 ? '+' : ''}
                      {subtitleOffset.toFixed(2)}s
                    </span>
                    <button onClick={() => shiftSubtitles(0.5)} title="Later (H)">+</button>
                  </div>
                </li>
              </>
            )}
            <li className="intro-skip-time">
              <span>
                <FontAwesomeIcon className="i label" icon={faRotateRight} />
                Intro Skip Time
              </span>
              <Select
                zIndex={23}
                options={[
                  { label: '5', value: 5 },
                  { label: '10', value: 10 },
                  { label: '15', value: 15 },
                  { label: '20', value: 20 },
                ]}
                selectedValue={introSkipTime}
                onChange={handleIntroSkipTimeChange}
                width={100}
              />
            </li>
            {(process as any).platform === 'win32' && (
              <li className="framegen">
                <span>
                  <FontAwesomeIcon className="i label" icon={faForwardFast} />
                  Frame gen
                </span>
                <Select
                  zIndex={22}
                  options={[
                    { label: 'Off', value: 'off' },
                    { label: '60 fps', value: '60' },
                    { label: '120 fps', value: '120' },
                  ]}
                  selectedValue={frameGen}
                  onChange={(value: FrameGenMode) => {
                    setFrameGen(value);
                    setFrameGenMode(value);
                  }}
                  width={100}
                />
              </li>
            )}
            <li className="deband">
              <span>
                <FontAwesomeIcon className="i label" icon={faDroplet} />
                Deband
              </span>
              <Select
                zIndex={21}
                options={[
                  { label: 'Off', value: 'off' },
                  { label: 'On', value: 'on' },
                ]}
                selectedValue={debandOn ? 'on' : 'off'}
                onChange={(value: string) => {
                  setDebandOn(value === 'on');
                  setDeband(value === 'on');
                }}
                width={100}
              />
            </li>
            {isWebGPUAvailable() && (
              <li className="upscaling">
                <span>
                  <FontAwesomeIcon className="i label" icon={faWandMagicSparkles} />
                  Upscaling
                </span>
                <Select
                  zIndex={20}
                  options={UPSCALE_MODES.map((m) => ({ label: m.label, value: m.value }))}
                  selectedValue={upscaleMode}
                  onChange={(value: UpscaleMode) => {
                    STORE.set(UPSCALE_STORE_KEY, value);
                    setUpscaleMode(value);
                    window.dispatchEvent(new CustomEvent(UPSCALE_EVENT, { detail: value }));
                  }}
                  width={100}
                />
              </li>
            )}
            {(process as any).platform === 'win32' && (
              <li className={`hdr ${!hdrScreen ? 'locked' : ''}`}>
                <span>
                  <FontAwesomeIcon className="i label" icon={faSun} />
                  HDR
                </span>
                <Select
                  zIndex={19}
                  options={[
                    { label: 'Off', value: 'off' },
                    { label: 'Low', value: 'low' },
                    { label: 'Medium', value: 'medium' },
                    { label: 'High', value: 'high' },
                  ]}
                  selectedValue={!hdrScreen ? 'off' : hdr}
                  disabled={!hdrScreen}
                  title={
                    !hdrScreen
                        ? 'Needs an HDR screen with HDR turned on in Windows display settings'
                        : undefined
                  }
                  onChange={(value: HdrMode) => {
                    setHdr(value);
                    setHdrMode(value);
                  }}
                  width={100}
                />
              </li>
            )}
          </div>
        )}
      </div>
    );
  },
);

export default VideoSettings;
