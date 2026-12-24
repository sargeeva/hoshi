import { faExpand, faPause, faPlay, faRotateLeft, faRotateRight, faXmark } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { ipcRenderer } from 'electron';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

import VolumeControl from './VolumeControl';
import { useIdle } from './useIdle';
import { useCanvasSubtitles } from './UpscaleLayer';

const STYLE = `
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; overflow: hidden; background: #000; color: #fff; font-family: 'DM Sans', 'Segoe UI', sans-serif; user-select: none; }
video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
svg { width: 1em; height: 1em; }
.stage { position: fixed; inset: 0; cursor: grab; touch-action: none; }
.stage:active { cursor: grabbing; }
.subs { position: absolute; left: 4%; right: 4%; bottom: 6%; display: flex; flex-direction: column; align-items: center; text-align: center; pointer-events: none; }
.upscale-sub-line { padding: 0 6px; font-size: clamp(12px, 4.4vw, 40px); font-weight: 600; line-height: 1.25; white-space: pre-line; text-shadow: 0 0 4px #000, 0 0 4px #000, 1px 1px 2px #000, -1px -1px 2px #000; }
.top, .middle, .mini-volume { opacity: 0; transition: opacity .15s; }
.stage:hover .top, .stage:hover .middle, .stage:hover .mini-volume, .stage:has(:focus-visible) .top, .stage.busy .top { opacity: 1; }
.stage.idle:not(.busy, :has(:focus-visible)) { cursor: none; }
.stage.idle:not(.busy, :has(:focus-visible)) :is(.top, .middle, .mini-volume) { opacity: 0; }
.mini-volume { position: absolute; left: 10px; bottom: 10px; display: flex; align-items: center; gap: 4px; padding-right: 12px; border-radius: 16px; background: rgba(0,0,0,.55); cursor: default; }
.mini-volume input { width: 84px; height: 16px; margin: 0; background: transparent; cursor: pointer; appearance: none; }
.mini-volume input::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: linear-gradient(to right, var(--accent) var(--level), rgba(255,255,255,.35) var(--level)); }
.mini-volume input::-webkit-slider-thumb { width: 12px; height: 12px; margin-top: -4px; border-radius: 50%; background: #fff; appearance: none; }
.top { position: absolute; inset: 0 0 auto; display: flex; align-items: center; gap: 4px; padding: 8px 8px 24px 12px; background: linear-gradient(rgba(0,0,0,.8), transparent); }
.title { flex: 1; min-width: 0; font-size: 14px; font-weight: 600; }
.title * { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.title small { color: rgba(255,255,255,.75); font-size: 12px; font-weight: 400; }
button { display: flex; flex: none; align-items: center; justify-content: center; width: 32px; height: 32px; border: 0; border-radius: 50%; background: transparent; color: #fff; font-size: 16px; cursor: pointer; }
button:hover { background: rgba(255,255,255,.2); }
.middle { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 18px; pointer-events: none; }
.middle button { pointer-events: auto; width: 40px; height: 40px; background: rgba(0,0,0,.55); }
.middle button.play { width: 54px; height: 54px; font-size: 22px; }
.note { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 20px; font-size: 14px; text-align: center; pointer-events: none; }
.bar { position: absolute; inset: auto 0 0; height: 3px; background: rgba(255,255,255,.25); }
.bar span { display: block; height: 100%; background: var(--accent); }
`;

/** opens the empty window; null when that fails */
export const openPopout = async (): Promise<Window | null> => {
  await ipcRenderer.invoke('popout-allow');
  const win = window.open('about:blank', 'hoshi-popout');
  if (!win) return null;
  const { document: page } = win;
  page.title = 'Hoshi miniplayer';
  const style = page.createElement('style');
  style.textContent = STYLE;
  page.head.appendChild(style);
  const accent = getComputedStyle(document.body).getPropertyValue('--color-important');
  page.documentElement.style.setProperty('--accent', accent || '#fff');
  return win;
};

/**
 * The miniplayer in its own always-on-top window (main/popout.ts). The real
 * player keeps running, hidden, in the main window; this shows its picture and
 * draws the subtitles. Drag it anywhere, resize it from its edges.
 */
const PopoutPlayer: React.FC<{
  win: Window;
  videoRef: React.RefObject<HTMLVideoElement>;
  title: string;
  episode: string;
  error?: string;
  playing: boolean;
  loading: boolean;
  progress: number;
  onToggle: () => void;
  onSeek: (seconds: number) => void;
  onKey: (event: KeyboardEvent) => void;
  onExpand: () => void;
  onClose: () => void;
  /** the window was closed by itself (Alt+F4) */
  onGone: () => void;
}> = ({ win, videoRef, title, episode, error, playing, loading, progress, onToggle, onSeek, onKey, onExpand, onClose, onGone }) => {
  const pictureRef = useRef<HTMLVideoElement>(null);
  const subsRef = useRef<HTMLDivElement>(null);
  const { idle, onMouseMove } = useIdle();
  const latest = useRef({ onKey, onGone });
  latest.current = { onKey, onGone };

  useCanvasSubtitles(videoRef, true, subsRef);

  useEffect(() => {
    const video = videoRef.current as any;
    const picture = pictureRef.current;
    if (!video || !picture) return undefined;
    const attach = () => {
      try {
        // sound keeps coming from the player itself
        const stream = new MediaStream(video.captureStream().getVideoTracks());
        if (!stream.getVideoTracks().length) return;
        picture.srcObject = stream;
        picture.play().catch(() => {});
      } catch (reason) {
        console.log('Showing the picture in the pop-out failed', reason);
      }
    };
    attach();
    // another episode or source
    video.addEventListener('loadeddata', attach);
    return () => {
      video.removeEventListener('loadeddata', attach);
      (picture.srcObject as MediaStream | null)?.getTracks().forEach((track) => track.stop());
      picture.srcObject = null;
    };
  }, [win]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => latest.current.onKey(event);
    win.document.addEventListener('keydown', onKeyDown);
    const watch = window.setInterval(() => win.closed && latest.current.onGone(), 300);
    const close = () => win.close();
    window.addEventListener('beforeunload', close);
    return () => {
      window.clearInterval(watch);
      window.removeEventListener('beforeunload', close);
      win.close();
    };
  }, [win]);

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest?.('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    ipcRenderer.send('popout-drag', 'start');
  };
  const drag = (phase: 'move' | 'end') => (event: React.PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    ipcRenderer.send('popout-drag', phase);
  };

  const button = (label: string, icon: any, action: () => void, className = '') => (
    <button type="button" className={className} title={label} aria-label={label} onClick={action}>
      <FontAwesomeIcon icon={icon} />
    </button>
  );

  return createPortal(
    <div
      className={`stage ${loading || error ? 'busy' : ''} ${idle ? 'idle' : ''}`}
      onMouseMove={onMouseMove}
      onPointerDown={startDrag}
      onPointerMove={drag('move')}
      onPointerUp={drag('end')}
      onDoubleClick={(event) => !(event.target as Element).closest?.('button') && onExpand()}
    >
      <video ref={pictureRef} muted playsInline />
      <div ref={subsRef} className="subs" />
      {(error || loading) && <div className="note">{error ?? 'Loading...'}</div>}
      <div className="top">
        <div className="title">
          <span>{title}</span>
          <small>{episode}</small>
        </div>
        {button('Back to the player', faExpand, onExpand)}
        {button('Close', faXmark, onClose)}
      </div>
      {!error && !loading && (
        <div className="middle">
          {button('Back 10 seconds', faRotateLeft, () => onSeek(-10))}
          {button(playing ? 'Pause' : 'Play', playing ? faPause : faPlay, onToggle, 'play')}
          {button('Forward 10 seconds', faRotateRight, () => onSeek(10))}
        </div>
      )}
      {!error && <VolumeControl videoRef={videoRef} />}
      <div className="bar">
        <span style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }} />
      </div>
    </div>,
    win.document.body,
  );
};

export default PopoutPlayer;
