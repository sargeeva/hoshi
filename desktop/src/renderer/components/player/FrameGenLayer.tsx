import React, { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { canReadFrames } from '../../../modules/deband';
import { FrameGenMode, getFrameGenDevice, getFrameGenStatus, getScreenHz, rememberFrameGenDevice } from '../../../modules/framegen';
import { FrameGen, FrameGenStats, pickDevice, startFrameGen } from './frameGen';
import { UpscaleMode } from '../../../modules/upscaler';
import { useCanvasSubtitles } from './UpscaleLayer';

/**
 * Frame generation (frameGen.ts) drawn on a canvas over the <video>;
 * subtitles are redrawn above it like the upscale layer does.
 */
const FrameGenLayer: React.FC<{
  videoRef: React.RefObject<HTMLVideoElement>;
  mode: FrameGenMode;
  hdrPeak?: number; // > 1: the HDR filter in the last pass
  upscale: UpscaleMode; // applied to each real frame, like deband
  deband: boolean;
  onMissing: () => void; // not downloaded yet
  onError: (error: unknown) => void;
  onLimit: (what: 'upscale' | 'off', stats: FrameGenStats) => void; // this PC can't keep up
}> = ({ videoRef, mode, hdrPeak = 0, upscale, deband, onMissing, onError, onLimit }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const subsRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<FrameGen | null>(null);
  const [active, setActive] = useState(false);
  const enabled = mode !== 'off';
  const filtersRef = useRef({ upscale, deband });
  filtersRef.current = { upscale, deband };

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!enabled || !video || !canvas) return undefined;
    let cancelled = false;
    let starting = false;

    const start = async () => {
      if (cancelled || engineRef.current || starting || video.readyState < 2) return;
      // a cross-origin picture can't be read: leave the video as is
      if (!canReadFrames(video)) return;
      starting = true;
      try {
        const status = await getFrameGenStatus();
        if (!status?.installed) {
          toast('Frame generation: download it first in Settings > Video quality', { id: 'framegen-missing', duration: 6000 });
          if (!cancelled) onMissing();
          return;
        }
        const { gpus, id } = await getFrameGenDevice();
        const dmlDevice = id ?? (await pickDevice(status.runtime, status.model, gpus.length));
        if (id === null) rememberFrameGenDevice(gpus, dmlDevice);
        const displayHz = await getScreenHz();
        if (cancelled) return;
        let reported = false;
        let seconds = 0;
        const engine = await startFrameGen(video, canvas, {
          runtime: status.runtime,
          model: status.model,
          target: mode === '120' ? 120 : 60,
          hdrPeak,
          dmlDevice,
          displayHz,
          onLimit: (what, stats) => {
            if (!cancelled) onLimit(what, stats);
          },
          filters: filtersRef.current,
          onStats: (stats) => {
            seconds += 1;
            // while it's still finding the right load there's no number to show
            if (reported || stats.sourceFps < 1 || (stats.slow && seconds < 8)) return;
            reported = true;
            toast(`Frame generation: ${stats.sourceFps} → ${stats.shownFps} fps`, { id: 'framegen-on', duration: 4000 });
            console.log('Frame generation', stats);
          },
        });
        if (cancelled) {
          engine.destroy();
          return;
        }
        engineRef.current = engine;
        engine.setFilters(filtersRef.current); // changed while it loaded
        setActive(true);
      } catch (error) {
        onError(error);
      } finally {
        starting = false;
      }
    };

    start();
    video.addEventListener('loadeddata', start);
    return () => {
      cancelled = true;
      video.removeEventListener('loadeddata', start);
      engineRef.current?.destroy();
      engineRef.current = null;
      setActive(false);
    };
  }, [enabled, hdrPeak]);

  useEffect(() => {
    if (enabled) engineRef.current?.setTarget(mode === '120' ? 120 : 60);
  }, [mode]);

  useEffect(() => {
    if (enabled) engineRef.current?.setFilters({ upscale, deband });
  }, [upscale, deband]);

  useCanvasSubtitles(videoRef, active, subsRef);

  if (!enabled) return null;
  return (
    <>
      <canvas ref={canvasRef} className={`upscale-canvas ${active ? 'active' : ''}`} />
      <div ref={subsRef} className="upscale-subs" />
    </>
  );
};

export default FrameGenLayer;
