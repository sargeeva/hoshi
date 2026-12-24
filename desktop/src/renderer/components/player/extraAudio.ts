import { routeAudio } from '../../../modules/audioOutput';
import { AudioBufferSink, InputAudioTrack } from 'mediabunny';
import { registerAc3Decoder } from '@mediabunny/ac3';
import { registerDtsDecoder } from '@mediabunny/dts';
import { getAudioDelay, onAudioDelay } from './audioDelay';

/**
 * Audio the browser can't decode or switch to (see audioTracks.ts)
 * (Dolby Digital / DDP / DTS, common in
 * torrent releases): the <video> plays the picture (its own audio is
 * silent), and this decodes the file's audio track with Mediabunny's FFmpeg
 * WASM decoders and plays it through Web Audio, kept in step with the
 * video's clock. Same idea as Hayase's "extra codecs".
 *
 * Restarts on seek, pause, stall and speed change; checks drift every
 * half second and re-aligns if it's off by more than 80 ms. Mirrors the
 * video's volume and mute.
 */

export const EXTRA_CODECS = ['ac3', 'eac3', 'dts'];

let registered = false;
export const registerDecoders = () => {
  if (registered) return;
  registered = true;
  registerAc3Decoder();
  registerDtsDecoder();
};

const AHEAD = 2; // seconds of audio scheduled in advance
const MAX_DRIFT = 0.08;

/** plays one of the file's audio tracks alongside the (silenced) video */
export const playDecoded = (video: HTMLVideoElement, track: InputAudioTrack) => {
  const sink = new AudioBufferSink(track);
  const ctx = new AudioContext({ latencyHint: 'playback' });
  routeAudio(ctx);
  const gain = ctx.createGain();
  gain.connect(ctx.destination);

  let destroyed = false;
  let run = 0; // bumps on every restart; old loops stop
  let nodes: AudioBufferSourceNode[] = [];
  let anchorMedia = 0;
  let anchorCtx = 0;
  let rate = 1;

  const applyVolume = () => {
    gain.gain.value = video.muted ? 0 : video.volume;
  };

  const stopNodes = () => {
    for (const node of nodes) {
      try {
        node.stop();
      } catch {
        // not started
      }
      node.disconnect();
    }
    nodes = [];
  };

  /** the media time on screen (frame generation shows it a little late) */
  const shownTime = () => video.currentTime - getAudioDelay();

  /** where the audio clock says the video should be */
  const audioMediaTime = () => anchorMedia + (ctx.currentTime - anchorCtx) * rate;

  const stop = () => {
    run += 1;
    stopNodes();
  };

  const start = async () => {
    stop();
    if (destroyed || video.paused || video.seeking || video.readyState < 3) return;
    const id = run;
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    rate = video.playbackRate;
    const shown = shownTime();
    anchorMedia = Math.max(0, shown);
    // a moment to decode the first buffer (and the start of the delay, near 0:00)
    anchorCtx = ctx.currentTime + 0.05 + Math.max(0, -shown) / rate;
    const iterator = sink.buffers(anchorMedia);
    try {
      for await (const { buffer, timestamp } of iterator) {
        if (id !== run || destroyed) break;
        const when = anchorCtx + (timestamp - anchorMedia) / rate;
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.playbackRate.value = rate;
        node.connect(gain);
        if (when >= ctx.currentTime) node.start(when);
        else {
          const offset = (ctx.currentTime - when) * rate;
          if (offset >= buffer.duration) {
            node.disconnect();
            continue;
          }
          node.start(ctx.currentTime, offset);
        }
        nodes.push(node);
        node.onended = () => {
          nodes = nodes.filter((n) => n !== node);
          node.disconnect();
        };
        // don't decode further ahead than needed
        while (id === run && !destroyed && timestamp - audioMediaTime() > AHEAD) {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    } catch (error) {
      console.log('Extra audio: decoding stopped', error);
    } finally {
      await iterator.return?.(undefined as any).catch?.(() => {});
    }
  };

  const restart = () => {
    start().catch((error) => console.log('Extra audio failed', error));
  };

  const drift = window.setInterval(() => {
    if (destroyed || video.paused || video.seeking || !nodes.length) return;
    if (Math.abs(audioMediaTime() - shownTime()) > MAX_DRIFT) restart();
  }, 500);

  const events: [string, () => void][] = [
    ['playing', restart],
    ['pause', stop],
    ['waiting', stop],
    ['seeking', stop],
    ['ratechange', restart],
    ['volumechange', applyVolume],
    ['emptied', stop],
  ];
  events.forEach(([name, handler]) => video.addEventListener(name, handler));
  const offDelay = onAudioDelay(() => {
    if (!video.paused) restart();
  });
  applyVolume();
  if (!video.paused) restart();

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      stop();
      window.clearInterval(drift);
      offDelay();
      events.forEach(([name, handler]) => video.removeEventListener(name, handler));
      ctx.close().catch(() => {});
    },
  };
};
