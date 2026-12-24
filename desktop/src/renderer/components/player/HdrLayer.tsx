import React, { useEffect, useRef, useState } from 'react';

import { canReadFrames } from '../../../modules/deband';
import { HDR_PEAK, HdrMode } from '../../../modules/hdr';
import { HdrFilter, startHdrFilter } from './hdrFilter';
import { useCanvasSubtitles } from './UpscaleLayer';

/**
 * The HDR filter (modules/hdr.ts) for the plain video, on a canvas over it;
 * subtitles are redrawn above it like the upscale layer does.
 */
const HdrLayer: React.FC<{
  videoRef: React.RefObject<HTMLVideoElement>;
  mode: HdrMode;
  onError: (error: unknown) => void;
}> = ({ videoRef, mode, onError }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const subsRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HdrFilter | null>(null);
  const [active, setActive] = useState(false);
  const enabled = mode !== 'off';

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!enabled || !video || !canvas) return undefined;
    let cancelled = false;

    const start = async () => {
      if (filterRef.current || video.readyState < 2) return;
      if (!canReadFrames(video)) return; // a cross-origin picture can't be read
      try {
        const filter = await startHdrFilter(video, canvas, HDR_PEAK[mode as Exclude<HdrMode, 'off'>]);
        if (cancelled) {
          filter.stop();
          return;
        }
        filterRef.current = filter;
        setActive(true);
      } catch (error) {
        onError(error);
      }
    };
    const stop = () => {
      filterRef.current?.stop();
      filterRef.current = null;
      setActive(false);
    };
    const restart = () => {
      stop();
      start();
    };

    start();
    video.addEventListener('loadeddata', restart);
    return () => {
      cancelled = true;
      video.removeEventListener('loadeddata', restart);
      stop();
    };
  }, [enabled]);

  useEffect(() => {
    if (enabled) filterRef.current?.setPeak(HDR_PEAK[mode as Exclude<HdrMode, 'off'>]);
  }, [mode]);

  useCanvasSubtitles(videoRef, active, subsRef);

  if (!enabled) return null;
  return (
    <>
      <canvas ref={canvasRef} className={`upscale-canvas hdr-canvas ${active ? 'active' : ''}`} />
      <div ref={subsRef} className="upscale-subs" />
    </>
  );
};

export default HdrLayer;
