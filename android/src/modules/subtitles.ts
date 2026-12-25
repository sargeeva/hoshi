import { ISubtitle } from '../types/streamTypes';

/**
 * "Off" entry for the player's Subtitles menu. Choosing it saves
 * subtitle_language = 'Off', so later episodes start without subtitles too.
 */
export const SUBTITLES_OFF: ISubtitle = { url: '', lang: 'Off' };

export const isSubtitlesOff = (track?: ISubtitle | null) =>
  !track || !track.url || track.lang === SUBTITLES_OFF.lang;

/** a track inside a torrent's file */
export interface FileSubtitle extends ISubtitle {
  /** ISO 639-2 */
  language: string;
  languageName: string;
  /** only on-screen text and songs, for watching the dub */
  signs: boolean;
}

export const isFileSubtitle = (track?: ISubtitle | null): track is FileSubtitle =>
  !!track && typeof (track as any).languageName === 'string';

/** picked by hand: the next episode starts with the same one */
let lastFileSubtitle = '';

/** saves the user's choice */
export const rememberSubtitle = (track: ISubtitle) => {
  // releases name their tracks freely ("Full Subtitles [Group]"): keep the language
  lastFileSubtitle = isFileSubtitle(track) ? track.lang : '';
  subtitleStore().set('subtitle_language', isFileSubtitle(track) ? track.languageName : track.lang);
};

const pickFileSubtitle = (tracks: FileSubtitle[], saved: string): ISubtitle => {
  const same = tracks.find((t) => t.lang === lastFileSubtitle);
  if (same) return same;
  const spoken = tracks.filter((t) => saved && t.languageName.toLowerCase().startsWith(saved.toLowerCase()));
  const pool = spoken.length ? spoken : tracks.filter((t) => t.languageName === 'English');
  const list = pool.length ? pool : tracks;
  const dubbed = subtitleStore().get('dubbed') === true;
  return list.find((t) => t.signs === dubbed) ?? list[0];
};

/** picks the track to start with, respecting a saved "Off" choice */
export const pickStartingSubtitle = (
  tracks: ISubtitle[] | undefined,
  lastUsed: string | undefined,
): ISubtitle | undefined => {
  if (!tracks || tracks.length === 0) return undefined;
  if (lastUsed === SUBTITLES_OFF.lang) return SUBTITLES_OFF;
  const saved = lastUsed ?? '';
  if (tracks.every(isFileSubtitle)) return pickFileSubtitle(tracks as FileSubtitle[], saved);
  return (
    (saved && tracks.find((t) => (t.lang ?? '').substring(0, saved.length) === saved)) ||
    tracks[0]
  );
};

/* ---------------- look & timing ---------------- */

export const SUBTITLE_SIZE_KEY = 'subtitle_size';
export const SUBTITLE_BACKGROUND_KEY = 'subtitle_background';
export const SUBTITLE_STYLE_EVENT = 'subtitle-style-changed';

export const SUBTITLE_SIZES = [
  { label: 'Small', value: 'small', scale: 80 },
  { label: 'Medium', value: 'medium', scale: 100 },
  { label: 'Large', value: 'large', scale: 125 },
  { label: 'Huge', value: 'huge', scale: 155 },
];

export const SUBTITLE_BACKGROUNDS = [
  { label: 'None (outline)', value: 'none' },
  { label: 'Light box', value: 'light' },
  { label: 'Dark box', value: 'dark' },
];

// eslint-disable-next-line global-require
const subtitleStore = () => new (require('electron-store'))();

export const getSubtitleSize = (): string =>
  (subtitleStore().get(SUBTITLE_SIZE_KEY, 'medium') as string) || 'medium';
export const getSubtitleBackground = (): string =>
  (subtitleStore().get(SUBTITLE_BACKGROUND_KEY, 'none') as string) || 'none';

/** writes the ::cue rules for the player's subtitles */
export const applySubtitleStyle = () => {
  const scale = SUBTITLE_SIZES.find((s) => s.value === getSubtitleSize())?.scale ?? 100;
  const background = getSubtitleBackground();
  const box =
    background === 'dark'
      ? 'background-color: rgba(0, 0, 0, 0.8);'
      : background === 'light'
        ? 'background-color: rgba(0, 0, 0, 0.45);'
        : 'background-color: transparent;';
  const outline =
    background === 'none'
      ? 'text-shadow: 0 0 3px #000, 0 0 3px #000, 1px 1px 2px #000, -1px -1px 2px #000;'
      : 'text-shadow: none;';
  let style = document.getElementById('hoshi-subtitle-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'hoshi-subtitle-style';
    document.head.appendChild(style);
  }
  style.textContent = `#video::cue { font-size: ${scale}%; ${box} ${outline} }`;
};

export const setSubtitleStyle = (key: string, value: string) => {
  subtitleStore().set(key, value);
  applySubtitleStyle();
  window.dispatchEvent(new CustomEvent(SUBTITLE_STYLE_EVENT));
};

/**
 * Moves every cue of a track so the total shift equals `offset` seconds
 * (positive = later). Safe to call again with a new offset.
 */
export const shiftTrackCues = (element: HTMLTrackElement, offset: number) => {
  const cues = element.track?.cues;
  if (!cues) return;
  const applied = Number(element.dataset.offset ?? 0);
  const delta = offset - applied;
  if (!delta) return;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    cue.startTime = Math.max(0, cue.startTime + delta);
    cue.endTime = Math.max(0, cue.endTime + delta);
  }
  element.dataset.offset = String(offset);
};

/** ASS time "h:mm:ss.cc" -> VTT "hh:mm:ss.mmm" */
const assTime = (value: string): string | null => {
  const m = value.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/);
  if (!m) return null;
  const ms = m[4].padEnd(3, '0');
  return `${m[1].padStart(2, '0')}:${m[2].padStart(2, '0')}:${m[3].padStart(2, '0')}.${ms}`;
};

/**
 * ASS / SSA (fansub files made in Aegisub, common for hentai) to WebVTT:
 * dialogue text only; styling tags ({\an8}, {\i1}...) and drawings dropped.
 */
const assToVtt = (text: string): string => {
  const lines = text.split(/\r?\n/);
  let format: string[] | null = null;
  let inEvents = false;
  const cues: { start: string; end: string; text: string; sort: string }[] = [];
  lines.forEach((raw) => {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) {
      inEvents = /^\[events\]$/i.test(line);
      return;
    }
    if (!inEvents) return;
    if (/^format\s*:/i.test(line)) {
      format = line.replace(/^format\s*:/i, '').split(',').map((f) => f.trim().toLowerCase());
      return;
    }
    if (!/^dialogue\s*:/i.test(line)) return;
    const fields = format ?? ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    const parts = line.replace(/^dialogue\s*:/i, '').split(',');
    // the text is the last field and may contain commas
    const values = parts.slice(0, fields.length - 1).concat(parts.slice(fields.length - 1).join(','));
    const get = (name: string) => values[fields.indexOf(name)] ?? '';
    const start = assTime(get('start'));
    const end = assTime(get('end'));
    const rawText = get('text');
    // drawings (\p1) are vector shapes, not words
    if (!start || !end || /\{[^}]*\\p[1-9]/.test(rawText)) return;
    const body = rawText
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N/gi, '\n')
      .replace(/\\h/g, ' ')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n');
    if (body) cues.push({ start, end, text: body, sort: start });
  });
  cues.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
  return `WEBVTT\n\n${cues.map((c) => `${c.start} --> ${c.end}\n${c.text}`).join('\n\n')}\n`;
};

/** any subtitle file the sources hand out (WebVTT, SRT, ASS/SSA) as WebVTT */
export const toWebVtt = (text: string): string => {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  // ASS sometimes arrives with a WEBVTT header stuck on top
  const body = trimmed.replace(/^WEBVTT[^\n]*\n+(?=\[Script Info\])/i, '');
  const looksAss =
    /^\[Script Info\]/i.test(body) ||
    (/^\[Events\]/im.test(body.slice(0, 5000)) && /^Dialogue\s*:/im.test(body));
  if (looksAss)
    return assToVtt(body);
  if (trimmed.startsWith('WEBVTT')) return trimmed;
  // SRT: add the header and use VTT's "." before milliseconds
  return `WEBVTT\n\n${trimmed.replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2')}`;
};

/** WebVTT text with every line moved by some seconds (the TV has no offset of its own) */
export const shiftVtt = (vtt: string, offset: number): string => {
  if (!offset) return vtt;
  const move = (time: string) => {
    const [seconds, ...rest] = time.split(':').reverse();
    const total = Math.max(0, Number(seconds) + Number(rest[0] ?? 0) * 60 + Number(rest[1] ?? 0) * 3600 + offset);
    const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
    const ms = Math.round(total * 1000);
    return `${pad(ms / 3600000)}:${pad((ms / 60000) % 60)}:${pad((ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
  };
  return vtt.replace(
    /^((?:\d+:)?\d\d:\d\d\.\d{3})([ \t]+-->[ \t]+)((?:\d+:)?\d\d:\d\d\.\d{3})/gm,
    (_line, start, arrow, end) => `${move(start)}${arrow}${move(end)}`,
  );
};

/** when the last line of a WebVTT text ends, in seconds */
export const vttEnd = (vtt: string): number => {
  let end = 0;
  for (const m of vtt.matchAll(/-->[ \t]+(?:(\d+):)?(\d\d):(\d\d\.\d{3})/g))
    end = Math.max(end, Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]));
  return end;
};
