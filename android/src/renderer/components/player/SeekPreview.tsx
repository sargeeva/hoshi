import { useEffect, useReducer, useRef } from 'react';

import { IVideo } from '../../../types/streamTypes';
import { PreviewFrames } from './previewFrames';

const DELAY = 120; // passing over the bar isn't asking for a picture

/** the picture above the seek bar, for the moment under the pointer */
const SeekPreview: React.FC<{
  playing: { video: IVideo; torrent: boolean } | null;
  duration?: number;
  /** the bar is hovered or dragged */
  active: boolean;
  time: number;
  /** px from the start of the bar */
  offset: number;
}> = ({ playing, duration, active, time, offset }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const framesRef = useRef<PreviewFrames | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!playing || !duration || !Number.isFinite(duration)) return undefined;
    const frames = new PreviewFrames(playing.video, playing.torrent, duration, redraw);
    framesRef.current = frames;
    return () => {
      framesRef.current = null;
      frames.destroy();
    };
  }, [playing, duration]);

  useEffect(() => {
    if (!active) {
      framesRef.current?.rest();
      return undefined;
    }
    const timer = window.setTimeout(() => framesRef.current?.want(time), DELAY);
    return () => window.clearTimeout(timer);
  }, [active, time, playing, duration]);

  const frame = active ? framesRef.current?.get(time) ?? null : null;
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    // while the next one loads, the last one stays, dimmed
    box.classList.toggle('waiting', !frame);
    if (frame) box.replaceChildren(frame);
    if (!active) box.replaceChildren();
    // inside the bar's ends
    const half = box.offsetWidth / 2;
    const width = box.parentElement?.clientWidth ?? 0;
    box.style.left = `${Math.max(half, Math.min(offset, width - half))}px`;
  });

  return <div className="seek-preview" ref={boxRef} />;
};

export default SeekPreview;
