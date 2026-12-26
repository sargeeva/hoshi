/** Reading HLS playlists, as far as saving one needs (see ./save.ts) */

export interface Part {
  url: string;
  range?: { start: number; length: number };
}
export interface Segment extends Part {
  seconds: number;
  key?: { url: string; iv: Buffer };
  /** fMP4: the header this segment needs */
  map?: Part;
  /** the timestamps start over here */
  jump: boolean;
}
export interface Playlist {
  segments: Segment[];
  seconds: number;
}

const attributes = (line: string) => {
  const out: Record<string, string> = {};
  for (const m of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g))
    out[m[1]] = m[2].replace(/^"|"$/g, '');
  return out;
};

const linesOf = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export const isMaster = (text: string) => /#EXT-X-STREAM-INF/.test(text);

/** the picture to save (the best one within `maxHeight`) and its separate sound, if any */
export const pickVariant = (text: string, base: string, maxHeight: number, wantDub: boolean) => {
  const lines = linesOf(text);
  const variants: { url: string; height: number; bandwidth: number; audio?: string }[] = [];
  lines.forEach((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF')) return;
    const uri = lines.slice(i + 1).find((l) => !l.startsWith('#'));
    if (!uri) return;
    const a = attributes(line);
    variants.push({
      url: new URL(uri, base).href,
      height: Number(a.RESOLUTION?.split('x')[1]) || 0,
      bandwidth: Number(a.BANDWIDTH) || 0,
      audio: a.AUDIO,
    });
  });
  if (!variants.length) throw new Error('The playlist lists no video');
  const best = (list: typeof variants) =>
    [...list].sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)[0];
  const fitting = maxHeight ? variants.filter((v) => v.height <= maxHeight) : variants;
  const video = fitting.length
    ? best(fitting)
    : [...variants].sort((a, b) => a.height - b.height || b.bandwidth - a.bandwidth)[0];

  const tracks = lines
    .filter((l) => l.startsWith('#EXT-X-MEDIA:'))
    .map(attributes)
    .filter((a) => a.TYPE === 'AUDIO' && a['GROUP-ID'] === video.audio);
  const wanted = tracks.find((a) =>
    wantDub
      ? /^en/i.test(a.LANGUAGE ?? '') || /english/i.test(a.NAME ?? '')
      : /^(ja|jpn)/i.test(a.LANGUAGE ?? '') || /japanese|native/i.test(a.NAME ?? ''),
  );
  const audio = wanted ?? tracks.find((a) => a.DEFAULT === 'YES') ?? tracks[0];
  // (no URI: that sound is inside the video's own segments)
  return { video: video.url, height: video.height, audio: audio?.URI ? new URL(audio.URI, base).href : undefined };
};

export const readPlaylist = (text: string, base: string): Playlist => {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('The source sent no playlist');
  const segments: Segment[] = [];
  let sequence = 0;
  let seconds = 0;
  let jump = false;
  let key: { url: string; iv?: Buffer } | undefined;
  let map: Part | undefined;
  let range: Part['range'];
  let next = 0; // where a byte range without a start goes on
  const parseRange = (value: string) => {
    const [length, start] = value.split('@').map(Number);
    const from = Number.isFinite(start) ? start : next;
    next = from + length;
    return { start: from, length };
  };
  linesOf(text).forEach((line) => {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sequence = Number(line.split(':')[1]) || 0;
    else if (line.startsWith('#EXTINF:')) seconds = parseFloat(line.slice(8)) || 0;
    else if (line === '#EXT-X-DISCONTINUITY') jump = true;
    else if (line.startsWith('#EXT-X-BYTERANGE:')) range = parseRange(line.slice(17));
    else if (line.startsWith('#EXT-X-KEY:')) {
      const a = attributes(line);
      if (a.METHOD === 'NONE') key = undefined;
      else if (a.METHOD === 'AES-128' && a.URI)
        key = {
          url: new URL(a.URI, base).href,
          iv: a.IV ? Buffer.from(a.IV.replace(/^0x/i, '').padStart(32, '0'), 'hex') : undefined,
        };
      else throw new Error('This stream is copy-protected');
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = attributes(line);
      map = { url: new URL(a.URI, base).href, range: a.BYTERANGE ? parseRange(a.BYTERANGE) : undefined };
    } else if (!line.startsWith('#')) {
      let iv = key?.iv;
      if (key && !iv) {
        iv = Buffer.alloc(16);
        iv.writeUInt32BE(sequence, 12);
      }
      segments.push({
        url: new URL(line, base).href,
        range,
        seconds,
        key: key ? { url: key.url, iv: iv! } : undefined,
        map,
        jump: jump && segments.length > 0,
      });
      sequence += 1;
      seconds = 0;
      jump = false;
      range = undefined;
    }
  });
  if (!segments.length) throw new Error('The playlist is empty');
  return { segments, seconds: segments.reduce((sum, s) => sum + s.seconds, 0) };
};

/** some hosts put a small picture in front of each piece of video */
export const withoutDisguise = (bytes: Buffer) => {
  if (bytes.length < 565 || bytes[0] === 0x47) return bytes;
  const end = Math.min(bytes.length - 376, 65536);
  for (let i = 1; i < end; i++)
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) return bytes.subarray(i);
  return bytes;
};
