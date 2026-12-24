import './styles/MiniPlayer.css';

import {
  faChevronLeft,
  faChevronRight,
  faExpand,
  faPause,
  faPlay,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useEffect, useRef } from 'react';

import VolumeControl from './VolumeControl';
import { useIdle } from './useIdle';
import { RESIZE_EDGES, useMiniPlacement } from '../../../modules/miniPlacement';

const isAndroid = (process as any).platform === 'android';

/**
 * What the miniplayer shows on hover. Drag it to move it or tuck it off the
 * side; a click on the picture opens the full player.
 */
const MiniControls: React.FC<{
  videoRef: React.RefObject<HTMLVideoElement>;
  title: string;
  episode: string;
  error?: string;
  /** web players have their own play button and must stay clickable */
  embed?: boolean;
  playing: boolean;
  loading: boolean;
  progress: number;
  onToggle: () => void;
  /** tucked off the side while playing (or it started playing there) */
  onHidden: () => void;
  onExpand: () => void;
  onClose: () => void;
}> = ({ videoRef, title, episode, error, embed, playing, loading, progress, onToggle, onHidden, onExpand, onClose }) => {
  const root = useRef<HTMLDivElement>(null);
  const { idle, onMouseMove } = useIdle();
  const { tucked, untuck, startMove, startResize, wasDragged } = useMiniPlacement(root);

  useEffect(() => {
    if (tucked && playing && !loading) onHidden();
  }, [tucked, playing, loading]);

  const button = (label: string, icon: any, action: () => void, className = '') => (
    <button
      type="button"
      className={className}
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        action();
      }}
    >
      <FontAwesomeIcon icon={icon} />
    </button>
  );

  return (
    <>
      <div
        ref={root}
        className={`mini-controls ${embed ? 'embed' : ''} ${error ? 'failed' : ''} ${idle && !isAndroid ? 'idle' : ''} ${tucked ? `tucked ${tucked}` : ''}`}
        onPointerDown={startMove}
        onMouseMove={isAndroid ? undefined : onMouseMove}
        onClickCapture={(event) => {
          if (wasDragged(event.detail)) event.stopPropagation();
        }}
        onClick={tucked ? untuck : onExpand}
      >
        {tucked ? (
          button('Show the miniplayer', tucked === 'left' ? faChevronRight : faChevronLeft, untuck, 'mini-pull')
        ) : (
          <>
            <div className="mini-top">
              <div className="mini-title">
                <span>{title}</span>
                <small>{episode}</small>
              </div>
              {button('Back to the player', faExpand, onExpand)}
              {button('Close', faXmark, onClose)}
            </div>
            {error && <p className="mini-error">{error}. Click for details.</p>}
            {!embed &&
              !error &&
              !loading &&
              button(playing ? 'Pause' : 'Play', playing ? faPause : faPlay, onToggle, 'mini-play')}
            {/* web players have their own; phones have buttons for it */}
            {!embed && !error && !isAndroid && <VolumeControl videoRef={videoRef} />}
          </>
        )}
        {!embed && (
          <div className="mini-progress">
            <span style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }} />
          </div>
        )}
      </div>
      {!tucked &&
        RESIZE_EDGES.map((edge) => (
          <div key={edge} className={`mini-resize ${edge}`} onPointerDown={startResize(edge)} />
        ))}
    </>
  );
};

export default MiniControls;
