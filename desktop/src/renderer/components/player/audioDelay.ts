// Frame generation shows the picture a little behind the video element
// (it needs the next frame first); the sound is delayed by the same amount.
import { routeAudio } from '../../../modules/audioOutput';

const listeners = new Set<(delay: number) => void>();
let delay = 0;

export const getAudioDelay = () => delay;

export const onAudioDelay = (listener: (delay: number) => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** the element's own sound, routed through a DelayNode once it's needed */
const graphs = new WeakMap<HTMLVideoElement, { ctx: AudioContext; node: DelayNode }>();

export const setAudioDelay = (video: HTMLVideoElement | null, seconds: number) => {
  const next = Math.max(0, Math.min(1, seconds));
  if (Math.abs(next - delay) > 0.002) {
    delay = next;
    listeners.forEach((listener) => listener(delay));
  }
  if (!video) return;
  let graph = graphs.get(video);
  if (!graph) {
    if (next === 0) return; // never routed: nothing to undo
    const ctx = new AudioContext({ latencyHint: 'playback' });
    routeAudio(ctx);
    const source = ctx.createMediaElementSource(video);
    const node = ctx.createDelay(1);
    source.connect(node).connect(ctx.destination);
    graph = { ctx, node };
    graphs.set(video, graph);
  }
  graph.node.delayTime.setTargetAtTime(next, graph.ctx.currentTime, 0.03);
  if (graph.ctx.state === 'suspended') graph.ctx.resume().catch(() => {});
};
