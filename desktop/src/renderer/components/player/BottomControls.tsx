import { isStartPaused } from '../../../modules/playerSession';
import SeekPreview from './SeekPreview';
import VolumeControl from './VolumeControl';
import Store from 'electron-store';
import { useEffect, useRef, useState } from 'react';
import { formatTime } from '../../../modules/utils';
import { faPlus } from '@fortawesome/free-solid-svg-icons';
import { ButtonMain } from '../Buttons';
import { SkipEvent } from '../../../types/aniskipTypes';
import { IVideo } from '../../../types/streamTypes';
const STORE = new Store();

interface BottomControlsProps {
  videoRef: React.RefObject<HTMLVideoElement>;
  containerRef: React.RefObject<HTMLDivElement>;
  currentTime?: number;
  duration?: number;
  buffered?: TimeRanges;
  skipEvents?: SkipEvent[];
  /** what is on, for the pictures above the bar */
  playing: { video: IVideo; torrent: boolean } | null;
  playVideo: () => void;
  pauseVideo: () => void;
  onClick?: (event: any) => void;
  onDblClick?: (event: any) => void;
}

const BottomControls: React.FC<BottomControlsProps> = ({
  videoRef,
  containerRef,
  currentTime,
  duration,
  buffered,
  skipEvents,
  playing,
  playVideo,
  pauseVideo,
  onClick,
  onDblClick,
}) => {
  const videoTimelineRef = useRef<HTMLDivElement>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [progressBarWidth, setProgressBarWidth] = useState('0%');
  const [bufferedBarWidth, setBufferedBarWidth] = useState('0%');

  const [videoCurrentTime, setVideoCurrentTime] = useState('00:00');
  const [remainingTime, setRemainingTime] = useState('00:00');
  const [videoDuration, setVideoDuration] = useState('00:00');

  const [hoverTime, setHoverTime] = useState(0);
  const [hoverOffset, setHoverOffset] = useState(0);

  const introSkip = STORE.get('intro_skip_time') as number;
  const [showDuration, setShowDuration] = useState(
    STORE.get('show_duration') as boolean,
  );

  const [isHovering, setIsHovering] = useState(false);

  // op / mixed-op = intro, ed / mixed-ed = outro (recaps / previews skipped)
  const segments = (skipEvents ?? [])
    .map((event) => ({
      label: /op$/.test(event.skipType) ? 'Intro' : /ed$/.test(event.skipType) ? 'Outro' : '',
      start: Math.max(0, event.interval.startTime),
      end: Math.min(duration ?? Infinity, event.interval.endTime),
    }))
    .filter((segment) => segment.label && segment.end > segment.start);
  const hoverSegment = segments.find(
    (segment) => hoverTime >= segment.start && hoverTime <= segment.end,
  );

  useEffect(() => {
    setVideoCurrentTime(formatTime(currentTime ?? 0));
    setVideoDuration(formatTime(duration ?? 0));
    setRemainingTime(formatTime((duration ?? 0) - (currentTime ?? 0)));
  }, [currentTime, duration]);

  useEffect(() => {
    if (!duration || !currentTime) return;

    const progress = (currentTime / duration) * 100;
    setProgressBarWidth(`${progress}%`);

    if (buffered && buffered.length > 0) {
      const bufferedEnd = buffered.end(buffered.length - 1);
      const bufferedProgress = (bufferedEnd / duration) * 100;
      setBufferedBarWidth(`${bufferedProgress}%`);
    }
  }, [currentTime, duration, buffered]);

  // failed attempt to improve performance, gonna keep it here
  const updateTimeOnDragVisually = (event: MouseEvent) => {
    if (!videoTimelineRef.current || !duration) return;

    const rect = videoTimelineRef.current.getBoundingClientRect();
    const offsetX = Math.max(
      0,
      Math.min(event.clientX - rect.left, rect.width),
    );
    const percentage = offsetX / rect.width;
    const newTime = percentage * duration;

    setHoverOffset(offsetX);
    setHoverTime(newTime);

    setProgressBarWidth(`${(newTime / duration) * 100}%`);
    setVideoCurrentTime(formatTime(newTime));
    setRemainingTime(formatTime((duration ?? 0) - newTime));

    return newTime;
  };

  const updateTimeOnDrag = (event: MouseEvent) => {
    const newTime = updateTimeOnDragVisually(event);

    if (!videoRef.current || !newTime) return;
    videoRef.current.currentTime = newTime;
  };

  const dragged = useRef(false);
  useEffect(() => {
    // opened paused at the start: only dragging the bar plays it
    if (isDragging) dragged.current = true;
    if (!dragged.current && isStartPaused()) return;
    if (!isDragging) playVideo();
  }, [isDragging]);

  /**
   * Pointer events cover mouse and touch (touch screens send no mousemove
   * while a finger drags, so the bar couldn't be dragged on phones).
   * Mouse seeks live; touch moves the bar and seeks once on release, so a
   * phone doesn't restart the stream dozens of times during one drag.
   */
  const dragPointer = useRef<number | null>(null);
  const dragTime = useRef<number | null>(null);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.stopPropagation();
    dragPointer.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* capture is only a nicety */
    }
    setIsDragging(true);
    pauseVideo();
    if (event.pointerType === 'mouse') updateTimeOnDrag(event.nativeEvent);
    else dragTime.current = updateTimeOnDragVisually(event.nativeEvent) ?? null;
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointer.current !== event.pointerId) return;
    if (event.pointerType === 'mouse') updateTimeOnDrag(event.nativeEvent);
    else dragTime.current = updateTimeOnDragVisually(event.nativeEvent) ?? dragTime.current;
  };

  const stopDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointer.current !== event.pointerId) return;
    dragPointer.current = null;
    if (event.pointerType !== 'mouse' && dragTime.current != null && videoRef.current)
      videoRef.current.currentTime = dragTime.current;
    dragTime.current = null;
    setIsDragging(false);
  };

  const calculateHoverTime = (event: React.MouseEvent) => {
    if (!videoTimelineRef.current || !duration) return;

    const rect = videoTimelineRef.current.getBoundingClientRect();
    const offsetX = event.clientX - rect.left;
    const percentage = offsetX / rect.width;
    const newHoverTime = percentage * duration;

    setHoverOffset(offsetX);
    setHoverTime(newHoverTime);
  };

  const handleShowDuration = () => {
    const show = !showDuration;
    STORE.set('show_duration', show);
    setShowDuration(show);
  };

  const handleSkipIntro = () => {
    if (videoRef.current) {
      videoRef.current.currentTime += introSkip;
    }
  };

  return (
    <div
      className="bottom-controls"
      onClick={onClick}
      onDoubleClick={onDblClick}
    >
      <div className="skip-button">
        <ButtonMain
          text={introSkip}
          icon={faPlus}
          tint="light"
          onClick={handleSkipIntro}
        />
      </div>

      <p className="current-time">{videoCurrentTime}</p>

      <div
        className={`video-timeline${isDragging ? ' is-dragging' : ''}`}
        ref={videoTimelineRef}
        onMouseMove={calculateHoverTime}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
        onMouseEnter={() => setIsHovering(true)}
        onMouseLeave={() => setIsHovering(false)}
      >
        <SeekPreview
          playing={playing}
          duration={duration}
          // a finger only counts while it drags (a tap leaves "hover" behind)
          active={isDragging || (isHovering && (process as any).platform !== 'android')}
          time={hoverTime}
          offset={hoverOffset}
        />
        <div className="progress-area">
          <div
            className="video-buffered-bar"
            style={{ width: bufferedBarWidth }}
          />
          <div
            className="video-progress-bar"
            style={{
              width: progressBarWidth,
            }}
          />

          {/* intro / outro ranges (AniSkip or the source's own times) */}
          {!!duration &&
            segments.map((segment) => (
              <div
                key={`${segment.label}-${segment.start}`}
                className={`video-event-bar ${segment.label.toLowerCase()}`}
                style={{
                  left: `${(segment.start / duration) * 100}%`,
                  width: `${((segment.end - segment.start) / duration) * 100}%`,
                }}
              />
            ))}

          <span
            className="hover-time-tooltip"
            style={{
              left: `${hoverOffset}px`,
              opacity: isDragging || isHovering ? '1' : '0',
            }}
          >
            {formatTime(hoverTime)}
            {hoverSegment ? ` · ${hoverSegment.label}` : ''}
          </span>
        </div>
      </div>

      <p className="video-duration" onClick={handleShowDuration}>
        {showDuration ? videoDuration : `-${remainingTime}`}
      </p>

      {/* phones have buttons for it */}
      {(process as any).platform !== 'android' && <VolumeControl videoRef={videoRef} />}
    </div>
  );
};

export default BottomControls;
