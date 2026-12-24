import { faVolumeHigh, faVolumeLow, faVolumeXmark } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Store from 'electron-store';
import { useEffect, useRef, useState } from 'react';

const STORE = new Store();

/** mute button and slider: in the player, the miniplayer and the miniplayer's own window */
const VolumeControl: React.FC<{ videoRef: React.RefObject<HTMLVideoElement> }> = ({ videoRef }) => {
  const [level, setLevel] = useState(0);
  const saving = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const update = () => setLevel(video.muted ? 0 : video.volume);
    update();
    video.addEventListener('volumechange', update);
    return () => video.removeEventListener('volumechange', update);
  }, []);

  const change = (volume: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    if (volume > 0) video.muted = false;
    // the settings file is big: only once the slider rests
    if (saving.current) clearTimeout(saving.current);
    saving.current = setTimeout(() => STORE.set('volume', volume), 400);
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    if (!video.muted && video.volume > 0) video.muted = true;
    else if (video.volume > 0) video.muted = false;
    else change(0.5);
  };

  const label = level === 0 ? 'Unmute' : 'Mute';
  return (
    <div
      className="mini-volume"
      // using it must not drag the miniplayer or open the full player
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <button type="button" title={label} aria-label={label} onClick={toggleMute}>
        <FontAwesomeIcon icon={level === 0 ? faVolumeXmark : level <= 0.3 ? faVolumeLow : faVolumeHigh} />
      </button>
      <input
        type="range"
        min="0"
        max="1"
        step="0.01"
        value={level}
        aria-label="Volume"
        style={{ '--level': `${level * 100}%` } as React.CSSProperties}
        onChange={(event) => change(Number(event.target.value))}
        // the arrow keys go back to the player
        onPointerUp={(event) => event.currentTarget.blur()}
      />
    </div>
  );
};

export default VolumeControl;
