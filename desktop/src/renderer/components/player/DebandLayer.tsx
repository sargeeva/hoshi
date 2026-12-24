import React, { useEffect, useRef, useState } from 'react';
import VideoDeband from 'video-deband';

import { canReadFrames } from '../../../modules/deband';
import { useCanvasSubtitles } from './UpscaleLayer';

/**
 * The debanded picture (modules/deband.ts), drawn on a canvas over the
 * <video>; subtitles are redrawn above it like the upscale layer does.
 */
const DebandLayer: React.FC<{
  videoRef: React.RefObject<HTMLVideoElement>;
  enabled: boolean;
  onError: (error: unknown) => void;
}> = ({ videoRef, enabled, onError }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const subsRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    const box = boxRef.current;
    if (!enabled || !video || !box) return undefined;
    let deband: VideoDeband | null = null;

    const start = () => {
      if (deband || video.readyState < 2) return;
      // a cross-origin picture can't be read by WebGL: leave the video as is
      if (!canReadFrames(video)) {
        setActive(false);
        return;
      }
      try {
        deband = new VideoDeband(video, { alpha: false, powerPreference: 'high-performance' });
        deband.canvas.className = 'upscale-canvas active';
        box.appendChild(deband.canvas);
        setActive(true);
      } catch (error) {
        deband = null;
        setActive(false);
        onError(error);
      }
    };
    const stop = () => {
      deband?.destroy();
      deband = null;
      setActive(false);
    };
    // a new stream (episode change, source fallback) may differ: check again
    const restart = () => {
      stop();
      start();
    };

    start();
    video.addEventListener('loadeddata', restart);
    return () => {
      video.removeEventListener('loadeddata', restart);
      stop();
    };
  }, [enabled]);

  useCanvasSubtitles(videoRef, active, subsRef);

  if (!enabled) return null;
  return (
    <>
      <div ref={boxRef} className="deband-layer" />
      <div ref={subsRef} className="upscale-subs" />
    </>
  );
};

export default DebandLayer;
