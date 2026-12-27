import { SkipEvent } from '../types/aniskipTypes';

/** Intro and outro from the chapters of an MKV file, reading only the few KB they're in */

export interface Chapter {
  /** seconds */
  start: number;
  end: number | null;
  title: string;
}

const SEGMENT = 0x18538067;
const SEEK_HEAD = 0x114d9b74;
const SEEK = 0x4dbb;
const SEEK_ID = 0x53ab;
const SEEK_POSITION = 0x53ac;
const CHAPTERS = 0x1043a770;
const EDITION = 0x45b9;
const CHAPTER = 0xb6;
const TIME_START = 0x91;
const TIME_END = 0x92;
const HIDDEN = 0x98;
const DISPLAY = 0x80;
const TITLE = 0x85;
const CLUSTER = 0x1f43b675;

interface Piece {
  id: number;
  /** where its contents start and end */
  from: number;
  to: number;
}

const pieceAt = (bytes: Uint8Array, at: number): Piece | null => {
  if (at >= bytes.length || !bytes[at]) return null;
  const idLength = Math.clz32(bytes[at]) - 23;
  const lengthAt = at + idLength;
  if (idLength > 4 || lengthAt >= bytes.length || !bytes[lengthAt]) return null;
  const lengthLength = Math.clz32(bytes[lengthAt]) - 23;
  const from = lengthAt + lengthLength;
  if (from > bytes.length) return null;
  let id = 0;
  for (let i = at; i < lengthAt; i++) id = id * 256 + bytes[i];
  let length = bytes[lengthAt] & (0xff >> lengthLength);
  let unknown = length === 0xff >> lengthLength;
  for (let i = lengthAt + 1; i < from; i++) {
    length = length * 256 + bytes[i];
    unknown = unknown && bytes[i] === 0xff;
  }
  return { id, from, to: unknown ? Infinity : from + length };
};

const inside = (bytes: Uint8Array, from: number, to: number) => {
  const pieces: Piece[] = [];
  for (let at = from; at < Math.min(to, bytes.length); ) {
    const piece = pieceAt(bytes, at);
    if (!piece) break;
    pieces.push(piece);
    at = piece.to;
  }
  return pieces;
};

const number = (bytes: Uint8Array, piece?: Piece) => {
  if (!piece) return null;
  let value = 0;
  for (let i = piece.from; i < piece.to; i++) value = value * 256 + bytes[i];
  return value;
};

const parseChapters = (bytes: Uint8Array, all: Piece): Chapter[] => {
  // (more editions are other ways to play the same file)
  const edition = inside(bytes, all.from, all.to).find((p) => p.id === EDITION);
  if (!edition) return [];
  return inside(bytes, edition.from, edition.to)
    .filter((p) => p.id === CHAPTER)
    .flatMap((atom) => {
      const parts = inside(bytes, atom.from, atom.to);
      const part = (id: number) => parts.find((p) => p.id === id);
      const start = number(bytes, part(TIME_START));
      const end = number(bytes, part(TIME_END));
      if (start === null || number(bytes, part(HIDDEN)) === 1) return [];
      const display = part(DISPLAY);
      const title = display && inside(bytes, display.from, display.to).find((p) => p.id === TITLE);
      return [
        {
          start: start / 1e9,
          end: end === null ? null : end / 1e9,
          title: title ? new TextDecoder().decode(bytes.subarray(title.from, title.to)).replace(/\0/g, '').trim() : '',
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
};

const FIRST = 64 * 1024;
const MOST = 1024 * 1024;

export const readChapters = async (url: string): Promise<Chapter[]> => {
  const read = async (from: number, length: number) => {
    const response = await fetch(url, {
      headers: { Range: `bytes=${from}-${from + length - 1}` },
      signal: AbortSignal.timeout(60000),
    });
    if (response.status !== 206) {
      response.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  };
  const start = await read(0, FIRST);
  const segment = inside(start, 0, start.length).find((p) => p.id === SEGMENT);
  if (!segment) return []; // not an MKV
  let place: number | null = null;
  for (const piece of inside(start, segment.from, start.length)) {
    if (piece.id === CLUSTER) break;
    if (piece.id === CHAPTERS) {
      if (piece.to <= start.length) return parseChapters(start, piece);
      place = piece.from - 12;
      break;
    }
    if (piece.id === SEEK_HEAD)
      for (const seek of inside(start, piece.from, piece.to).filter((p) => p.id === SEEK)) {
        const parts = inside(start, seek.from, seek.to);
        if (number(start, parts.find((p) => p.id === SEEK_ID)) !== CHAPTERS) continue;
        const position = number(start, parts.find((p) => p.id === SEEK_POSITION));
        if (position !== null) place = segment.from + position;
      }
  }
  if (place === null) return [];
  let bytes = place + 16 < start.length ? start.subarray(place) : await read(place, FIRST);
  let piece = pieceAt(bytes, 0);
  if (!piece || piece.id !== CHAPTERS || piece.to > MOST) return [];
  if (piece.to > bytes.length) {
    bytes = await read(place, piece.to);
    piece = pieceAt(bytes, 0)!;
  }
  return parseChapters(bytes, piece);
};

const OPENING = /^(op|opening|opening (song|theme|credits)|nc ?op|オープニング|主題歌)\b|^opening|^オープニング/i;
const ENDING = /^(ed|ending|ending (song|theme|credits)|nc ?ed|end credits|credits)\b|^ending|^エンディング/i;
const INTRO = /^intro(duction)?\b/i;
const OUTRO = /^outro\b/i;

/** the opening and ending among a file's chapters */
export const chapterSkips = (chapters: Chapter[], duration: number): SkipEvent[] => {
  const list = chapters.map((chapter, i) => {
    const start = chapter.start;
    const end = chapters[i + 1]?.start ?? chapter.end ?? duration;
    return { start, end, length: end - start, title: chapter.title.replace(/^[\d\s.:_-]+(?=\D)/, '').trim() };
  });
  const theme = (c: { length: number }) => c.length >= 20 && c.length <= 200;
  /** no useful names: a song is a minute and a half */
  const song = (c: { length: number }) => Math.abs(c.length - 90) < 2.5;
  const unnamed = list.every((c) => !c.title || /^(chapter|kapitel|chapitre|cap[ií]tulo|scene)?\s*\d*$/i.test(c.title));
  const early = (c: { start: number }) => c.start < duration * 0.4;
  const late = (c: { start: number }) => c.start > duration * 0.6;
  const opening =
    list.find((c) => OPENING.test(c.title) && theme(c) && !late(c)) ??
    // "Intro" is often the scene before the opening: only when it's as long as a song
    list.find((c) => INTRO.test(c.title) && song(c)) ??
    (unnamed ? list.find((c) => song(c) && early(c)) : undefined);
  const ending =
    list.find((c) => ENDING.test(c.title) && theme(c) && !early(c)) ??
    list.find((c) => OUTRO.test(c.title) && theme(c) && late(c)) ??
    (unnamed ? list.find((c) => song(c) && late(c)) : undefined);
  const event = (c: typeof opening, skipType: 'op' | 'ed') =>
    c ? [{ episodeLength: duration, interval: { startTime: c.start, endTime: c.end }, skipId: 'CHAPTER', skipType } as SkipEvent] : [];
  return [...event(opening, 'op'), ...event(ending, 'ed')];
};
