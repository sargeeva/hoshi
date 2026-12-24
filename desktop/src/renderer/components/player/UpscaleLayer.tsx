import React, { useEffect, useRef, useState } from 'react';

import { UpscaleMode, Upscaler } from '../../../modules/upscaler';

/**
 * Canvas over the <video> showing the Anime4K-upscaled picture. Native
 * captions are drawn inside the video element (now covered), so while this
 * is on, subtitle tracks are switched to "hidden" and their cues drawn here.
 */
/**
 * While a canvas covers the <video>, the native captions drawn inside it are
 * hidden too: switch the showing tracks to "hidden" and draw their cues in box.
 */
export const useCanvasSubtitles = (
  videoRef: React.RefObject<HTMLVideoElement>,
  active: boolean,
  subsRef: React.RefObject<HTMLDivElement>,
) => {
  useEffect(() => {
    const video = videoRef.current;
    if (!active || !video) return undefined;
    const managed = new Set<TextTrack>();

    const renderCues = () => {
      const box = subsRef.current;
      if (!box) return;
      box.replaceChildren();
      managed.forEach((track) => {
        if (track.mode !== 'hidden' || !track.activeCues) return;
        Array.from(track.activeCues).forEach((cue: any) => {
          const line = document.createElement('div');
          line.className = 'upscale-sub-line';
          if (cue.getCueAsHTML) line.appendChild(cue.getCueAsHTML());
          else line.textContent = cue.text ?? '';
          box.appendChild(line);
        });
      });
    };

    const sync = () => {
      Array.from(video.textTracks).forEach((track) => {
        if (track.mode === 'showing') {
          track.mode = 'hidden';
          managed.add(track);
        }
        if (managed.has(track)) track.oncuechange = renderCues;
      });
      renderCues();
    };

    sync();
    video.textTracks.addEventListener('change', sync);
    video.textTracks.addEventListener('addtrack', sync);
    return () => {
      video.textTracks.removeEventListener('change', sync);
      video.textTracks.removeEventListener('addtrack', sync);
      managed.forEach((track) => {
        track.oncuechange = null;
        if (track.mode === 'hidden') track.mode = 'showing';
      });
      subsRef.current?.replaceChildren();
    };
  }, [active]);

};

const UpscaleLayer: React.FC<{
  videoRef: React.RefObject<HTMLVideoElement>;
  mode: UpscaleMode;
  hdrPeak?: number; // > 1: the HDR filter in the last pass
  deband?: boolean; // deband the picture before upscaling it
  onError: (error: unknown) => void;
}> = ({ videoRef, mode, hdrPeak = 0, deband = false, onError }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const subsRef = useRef<HTMLDivElement>(null);
  const upscalerRef = useRef<Upscaler | null>(null);
  const [active, setActive] = useState(false);
  const enabled = mode !== 'off';

  // start / stop the GPU renderer (mode changes reuse the running one)
  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!enabled || !video || !canvas) return undefined;

    const upscaler = new Upscaler(
      video,
      canvas,
      mode as any,
      (error) => {
        setActive(false);
        onError(error);
      },
      hdrPeak,
      deband,
    );
    upscalerRef.current = upscaler;
    upscaler
      .start()
      .then(() => setActive(true))
      .catch((error) => {
        upscaler.stop();
        setActive(false);
        onError(error);
      });
    return () => {
      upscaler.stop();
      upscalerRef.current = null;
      setActive(false);
    };
  }, [enabled, hdrPeak]);

  useEffect(() => {
    if (enabled) upscalerRef.current?.setMode(mode as any);
  }, [mode]);

  useEffect(() => {
    if (enabled) upscalerRef.current?.setDeband(deband);
  }, [deband]);

  useCanvasSubtitles(videoRef, active, subsRef);

  if (!enabled) return null;
  return (
    <>
      <canvas
        ref={canvasRef}
        className={`upscale-canvas ${active ? 'active' : ''}`}
      />
      <div ref={subsRef} className="upscale-subs" />
    </>
  );
};

export default UpscaleLayer;
