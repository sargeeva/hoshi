// Sound output device (PC, Settings > Playback). Nothing chosen: Windows'
// default device, also when that changes. A chosen device that is unplugged
// falls back to the default and is used again once it's back.
import Store from 'electron-store';

const STORE = new Store();

export const AUDIO_OUTPUT_KEY = 'audio_output';

/** the label too: Chromium can hand out new ids for the same device */
export interface AudioOutput {
  id: string;
  label: string;
}

type Sink = { setSinkId: (id: string) => Promise<void> };

export const getAudioOutput = (): AudioOutput | null => {
  const saved = STORE.get(AUDIO_OUTPUT_KEY, null) as AudioOutput | null;
  return saved?.id ? saved : null;
};

/** the devices to choose from, without Windows' "default" aliases */
export const listAudioOutputs = async (): Promise<AudioOutput[]> => {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audiooutput' && d.deviceId && !['default', 'communications'].includes(d.deviceId))
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Audio device ${i + 1}` }));
};

export const findAudioOutput = (devices: AudioOutput[], wanted: AudioOutput | null) =>
  wanted ? (devices.find((d) => d.id === wanted.id) ?? devices.find((d) => d.label === wanted.label)) : undefined;

// everything that makes sound, to switch it while it plays
const outputs = new Set<WeakRef<object>>();
let sinkId = ''; // '': Windows' default

const point = (target: object, id: string) =>
  (target as Sink).setSinkId?.(id)?.catch((error) => console.log('Audio output: could not switch', String(error)));

const refresh = async () => {
  const wanted = getAudioOutput();
  try {
    sinkId = wanted ? (findAudioOutput(await listAudioOutputs(), wanted)?.id ?? '') : '';
  } catch (error) {
    console.log('Audio output: no device list', String(error));
    sinkId = '';
  }
  outputs.forEach((ref) => {
    const target = ref.deref();
    if (!target || (target as AudioContext).state === 'closed') outputs.delete(ref);
    else point(target, sinkId);
  });
};

/** sends a player's or audio graph's sound to the chosen device, now and after changes */
export const routeAudio = (target: HTMLMediaElement | AudioContext) => {
  if ([...outputs].some((ref) => ref.deref() === target)) return;
  outputs.add(new WeakRef(target));
  if (sinkId) point(target, sinkId);
};

export const setAudioOutput = (output: AudioOutput | null) => {
  if (output) STORE.set(AUDIO_OUTPUT_KEY, output);
  else STORE.delete(AUDIO_OUTPUT_KEY);
  return refresh();
};

/** once at startup: covers every <video> / <audio> on the page as soon as it loads something */
export const installAudioOutput = () => {
  refresh();
  navigator.mediaDevices.addEventListener('devicechange', refresh);
  document.addEventListener(
    'loadstart',
    (event) => {
      if (event.target instanceof HTMLMediaElement) routeAudio(event.target);
    },
    true, // media events don't bubble
  );
};
