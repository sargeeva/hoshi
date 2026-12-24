import { ALL_FORMATS, Input, InputAudioTrack, UrlSource } from 'mediabunny';

import { playDecoded, registerDecoders, EXTRA_CODECS } from './extraAudio';

/**
 * The audio tracks inside a plain video file (torrents often carry a dub and
 * the original): picks the one the sub / dub choice asks for and lets the
 * user change it.
 *
 * Where the browser can switch tracks itself (video.audioTracks, turned on in
 * Hoshi for Windows) it does. Otherwise, and for sound it can't play (Dolby,
 * DTS), Hoshi decodes the track (extraAudio.ts) and silences the video's own.
 */

export interface AudioChoice {
  id: number;
  label: string;
  /** ISO 639-2, 'und' when the file doesn't say */
  language: string;
  commentary: boolean;
  isDefault: boolean;
}

export interface AudioHandle {
  select: (id: number) => void;
  destroy: () => void;
}

const isEnglish = (t: AudioChoice) => /^en/i.test(t.language) || (t.language === 'und' && /english|\bdub/i.test(t.label));
const isJapanese = (t: AudioChoice) => /^(ja|jp)/i.test(t.language) || (t.language === 'und' && /japan/i.test(t.label));

/** picked by hand: kept for the next episodes of the same anime */
let remembered: { anime: unknown; label: string; language: string } | null = null;
export const rememberAudio = (anime: unknown, track: AudioChoice) => {
  remembered = { anime, label: track.label, language: track.language };
};
export const forgetAudio = () => {
  remembered = null;
};

export const pickAudio = (tracks: AudioChoice[], wantDub: boolean, anime?: unknown): AudioChoice | undefined => {
  const main = tracks.filter((t) => !t.commentary);
  if (remembered && remembered.anime === anime) {
    const { label, language } = remembered;
    const same = tracks.find((t) => t.label === label && t.language === language) ?? main.find((t) => t.language === language);
    if (same) return same;
  }
  const usual = main.find((t) => t.isDefault) ?? main[0] ?? tracks[0];
  if (wantDub) return main.find(isEnglish) ?? usual;
  // the original: Japanese, or whatever isn't the dub (Chinese shows...)
  return main.find(isJapanese) ?? main.find((t) => t.language !== 'und' && !isEnglish(t)) ?? usual;
};

const languageName = (code: string) => {
  if (!code || code === 'und') return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? '';
  } catch {
    return '';
  }
};

const describe = (name: string, language: string, index: number) => {
  const spoken = languageName(language);
  if (!name) return spoken || `Track ${index + 1}`;
  return !spoken || name.toLowerCase().includes(spoken.toLowerCase()) ? name : `${spoken} - ${name}`;
};

const toChoice = (id: number, name: string, language: string, isDefault: boolean, index: number, commentary = false) => ({
  id,
  label: describe(name, language, index),
  language: language || 'und',
  commentary: commentary || /comment/i.test(name),
  isDefault,
});

/* the video's own sound, silenced without the volume controls noticing */
const nativeMuted = () => Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!;
const silence = (video: HTMLVideoElement) => {
  if (Object.prototype.hasOwnProperty.call(video, 'muted')) return;
  const native = nativeMuted();
  let muted = native.get!.call(video) as boolean;
  Object.defineProperty(video, 'muted', {
    configurable: true,
    get: () => muted,
    set: (value: boolean) => {
      muted = !!value;
      video.dispatchEvent(new Event('volumechange'));
    },
  });
  native.set!.call(video, true);
};
const unsilence = (video: HTMLVideoElement) => {
  if (!Object.prototype.hasOwnProperty.call(video, 'muted')) return;
  const { muted } = video;
  delete (video as any).muted;
  nativeMuted().set!.call(video, muted);
};

/** switches between the tracks the browser itself can play; false if it can't */
const nativeTracks = (video: HTMLVideoElement): any[] | null => {
  const list = (video as any).audioTracks;
  return list ? Array.from({ length: list.length }, (_, i) => list[i]) : null;
};

export const attachAudio = (
  video: HTMLVideoElement,
  url: string,
  options: {
    wantDub: () => boolean;
    anime?: unknown;
    onChange: (tracks: AudioChoice[], current: number | null) => void;
    onDecoding: (codec: string) => void;
    onError: (error: unknown) => void;
  },
): AudioHandle => {
  registerDecoders();
  const input = new Input({ source: new UrlSource(url, { maxCacheSize: 32 * 1024 * 1024 }), formats: ALL_FORMATS });
  let destroyed = false;
  let found: { track: InputAudioTrack; choice: AudioChoice; codec: string }[] = [];
  let decoded: { destroy: () => void } | null = null;
  let current: number | null = null;

  const stopDecoded = () => {
    decoded?.destroy();
    decoded = null;
  };

  // before the file has been read here: the browser already knows its tracks
  const early = () => {
    if (destroyed || current !== null || video.src !== url) return;
    const own = nativeTracks(video);
    if (!own || own.length < 2) return;
    const choices = own.map((t, i) => toChoice(i, t.label, t.language, t.enabled, i));
    const pick = pickAudio(choices, options.wantDub(), options.anime);
    if (pick) own.forEach((t, i) => (t.enabled = i === pick.id));
  };
  video.addEventListener('loadedmetadata', early);

  // no way to switch: stay quiet until the right track is known, so the
  // wrong language doesn't play first (never for long)
  let waiting: ReturnType<typeof setTimeout> | null = null;
  if (!('audioTracks' in video)) {
    silence(video);
    waiting = setTimeout(() => unsilence(video), 8000);
  }
  const stopWaiting = () => {
    if (waiting) clearTimeout(waiting);
    waiting = null;
  };

  const metadata = () =>
    video.readyState >= 1
      ? Promise.resolve()
      : new Promise<void>((resolve) => video.addEventListener('loadedmetadata', () => resolve(), { once: true }));

  const apply = async (id: number) => {
    const entry = found.find((f) => f.choice.id === id);
    if (!entry || destroyed) return;
    current = id;
    options.onChange(found.map((f) => f.choice), id);
    await metadata();
    if (destroyed || current !== id || video.src !== url) return;
    stopWaiting();
    const extra = EXTRA_CODECS.includes(entry.codec);
    const own = nativeTracks(video);
    if (own) {
      const same = (t: any) => (t.label || '') === (entry.track.name || '') && (t.language || 'und') === (entry.track.languageCode || 'und');
      // tracks that look alike: the same one in order
      const nth = found.filter((f) => f.track.name === entry.track.name && f.track.languageCode === entry.track.languageCode).indexOf(entry);
      const match = extra ? undefined : (own.filter(same)[nth] ?? (own.length === found.length ? own[found.indexOf(entry)] : undefined));
      own.forEach((t) => (t.enabled = t === match));
      if (match) {
        stopDecoded();
        unsilence(video);
        return;
      }
    } else if (!extra && found.find((f) => !EXTRA_CODECS.includes(f.codec)) === entry) {
      // the first track it can play is the one the browser plays
      stopDecoded();
      unsilence(video);
      return;
    }
    if (!(await entry.track.canDecode())) {
      if (destroyed || current !== id) return;
      stopDecoded();
      unsilence(video);
      options.onError(new Error(`Can't decode ${entry.codec} audio`));
      return;
    }
    if (destroyed || current !== id) return;
    stopDecoded();
    silence(video);
    decoded = playDecoded(video, entry.track);
    if (extra) options.onDecoding(entry.codec);
  };

  (async () => {
    const tracks = await input.getAudioTracks();
    if (destroyed || video.src !== url) return;
    found = tracks.map((track, i) => ({
      track,
      codec: String(track.codec),
      choice: toChoice(track.id, track.name ?? '', track.languageCode, !!track.disposition?.default, i, !!track.disposition?.commentary),
    }));
    const pick = pickAudio(found.map((f) => f.choice), options.wantDub(), options.anime);
    if (pick) await apply(pick.id);
    else {
      stopWaiting();
      unsilence(video);
    }
  })().catch((error) => {
    if (destroyed) return;
    stopWaiting();
    unsilence(video);
    options.onError(error);
  });

  return {
    select: (id) => {
      apply(id).catch(options.onError);
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      stopWaiting();
      video.removeEventListener('loadedmetadata', early);
      stopDecoded();
      unsilence(video);
      input.dispose();
    },
  };
};
