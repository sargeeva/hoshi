import { ALL_FORMATS, AudioBufferSink, EncodedPacketSink, HLS_FORMATS, Input, InputAudioTrack, UrlSource } from 'mediabunny';

import { Print, Printer } from './soundMatch';

/** Listens to parts of an episode without playing it (for ./introFinder.ts) */

export interface Stream {
  url: string;
  isM3U8?: boolean;
  xorSegments?: boolean;
}

/** some hosts scramble their segments or put a picture in front of them (hls.js copes by itself) */
const plainSegment = (bytes: Uint8Array, scrambled: boolean) => {
  if (scrambled && bytes.length > 188) {
    const key = bytes[0] ^ 0x47;
    if (key && (bytes[188] ^ key) === 0x47) for (let i = 0; i < bytes.length; i++) bytes[i] ^= key;
  }
  // MP4 pieces start with a box's name; the rest is a transport stream
  const isMp4 = /^(ftyp|styp|moof|moov|sidx|emsg|prft)$/.test(String.fromCharCode(...bytes.subarray(4, 8)));
  if (bytes.length < 565 || bytes[0] === 0x47 || isMp4) return bytes;
  const end = Math.min(bytes.length - 376, 65536);
  for (let i = 1; i < end; i++)
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) return bytes.subarray(i);
  return bytes;
};

/** hosts that said no, and until when they're left alone */
const resting = new Map<string, number>();
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};
const rest = (url: string, seconds: number) => resting.set(hostOf(url), Date.now() + seconds * 1000);
export const isResting = (url: string) => (resting.get(hostOf(url)) ?? 0) > Date.now();

/** the player asks the same host for its video: never more than a few requests a second on top of that */
const GAP = 280;
let nextTurn = 0;
const turn = async () => {
  const at = Math.max(Date.now(), nextTurn);
  nextTurn = at + GAP;
  if (at > Date.now())
    await new Promise<void>((resolve) => {
      setTimeout(resolve, at - Date.now());
    });
};
const isOwn = (url: string) => /^http:\/\/127\.0\.0\.1[:/]/.test(url);

const attribute = (line: string, name: string) => {
  const found = new RegExp(`[:,]${name}=("[^"]*"|[^,]*)`).exec(line);
  return found ? found[1].replace(/^"|"$/g, '') : '';
};

/** a list of versions with only the smallest one left in it (and its separate sound) */
export const smallestOnly = (text: string) => {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const versions = lines.flatMap((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF')) return [];
    const at = lines.findIndex((l, k) => k > i && l && !l.startsWith('#'));
    return at < 0 ? [] : [{ i, at, rate: Number(attribute(line, 'BANDWIDTH')) || Infinity, group: attribute(line, 'AUDIO') }];
  });
  if (!versions.length) return text;
  const { i, at, group } = versions.reduce((a, b) => (b.rate < a.rate ? b : a));
  return lines
    .filter((line, k) => {
      if (k === i || k === at) return true;
      if (line.startsWith('#EXT-X-MEDIA:')) return attribute(line, 'TYPE') === 'AUDIO' && attribute(line, 'GROUP-ID') === group;
      return line.startsWith('#') && !/^#EXT-X-(STREAM-INF|I-FRAME-STREAM-INF)/.test(line);
    })
    .join('\n');
};

interface Sound {
  timestamp: number;
  duration: number;
  rate: number;
  channels: Float32Array[];
}

/** AAC that calls itself something the decoder doesn't take (HE-AAC v2, "Main"): it plays as plain AAC */
async function* decodeAsAac(track: InputAudioTrack, from: number, to: number): AsyncGenerator<Sound> {
  const config = await track.getDecoderConfig();
  if (!config) throw new Error('no sound that can be read');
  const ready: Sound[] = [];
  let problem: Error | null = null;
  const decoder = new AudioDecoder({
    output: (data) => {
      const channels = Array.from({ length: data.numberOfChannels }, (_, planeIndex) => {
        const samples = new Float32Array(data.numberOfFrames);
        data.copyTo(samples, { planeIndex, format: 'f32-planar' });
        return samples;
      });
      ready.push({ timestamp: data.timestamp / 1e6, duration: data.duration / 1e6, rate: data.sampleRate, channels });
      data.close();
    },
    error: (error) => {
      problem = error;
    },
  });
  try {
    decoder.configure({ ...config, codec: 'mp4a.40.2' });
    const sink = new EncodedPacketSink(track);
    const first = (await sink.getPacket(from)) ?? (await sink.getFirstPacket());
    let waiting = 0;
    if (first)
      for await (const packet of sink.packets(first)) {
        if (packet.timestamp >= to) break;
        if (problem) throw problem;
        decoder.decode(packet.toEncodedAudioChunk());
        waiting += 1;
        if (waiting < 200) continue;
        waiting = 0;
        await decoder.flush();
        yield* ready.splice(0);
      }
    await decoder.flush();
    yield* ready.splice(0);
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
}

async function* decode(track: InputAudioTrack, from: number, to: number): AsyncGenerator<Sound> {
  if (!(await track.canDecode())) {
    yield* decodeAsAac(track, from, to);
    return;
  }
  for await (const { buffer, timestamp, duration } of new AudioBufferSink(track).buffers(from, to))
    yield {
      timestamp,
      duration,
      rate: buffer.sampleRate,
      channels: Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)),
    };
}

const CHUNK = 60;
/** what listening to a minute may cost: more than this and the source has no small version */
const MOST = 7e6;
export interface Heard {
  print: Print;
  /** where it starts in the episode, in seconds */
  at: number;
}

export class Listener {
  private input: Input;

  private track: Promise<InputAudioTrack> | null = null;

  /** its pieces can't be looked into before they're decrypted */
  private encrypted = false;

  /** downloaded so far */
  bytes = 0;

  /** a plain file's size */
  private size = 0;

  constructor(
    private stream: Stream,
    private wantDub: boolean,
  ) {
    this.input = new Input({
      source: new UrlSource(stream.url, {
        maxCacheSize: 24 * 1024 * 1024,
        // a source that says no (too many requests...) is left alone: the player needs it more
        getRetryDelay: () => null,
        parallelism: 1,
        handleUnhandledError: () => {},
        fetchFn: this.get as typeof fetch,
      }),
      formats: [...HLS_FORMATS, ...ALL_FORMATS],
    });
  }

  private closed = false;

  close = () => {
    this.closed = true;
    this.input.dispose();
  };

  duration = () => this.input.computeDuration();

  private get = async (target: string | URL | Request, init?: RequestInit) => {
    const { isM3U8, xorSegments } = this.stream;
    const url = target instanceof Request ? target.url : String(target);
    if (!isOwn(url)) {
      if (isResting(url)) throw new Error('This host asked to be left alone');
      await turn();
    }
    if (!isM3U8) {
      const response = this.check(url, await fetch(target, init));
      this.size = Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1]) || this.size;
      return response;
    }
    // whole segments: a scrambled or disguised one can't be read in parts
    const headers = new Headers(init?.headers);
    const range = headers.get('range');
    if (range && /^bytes=0-$/.test(range)) headers.delete('range');
    const response = this.check(url, await fetch(target, { ...init, headers }));
    if (response.status !== 200) return response;
    const bytes = new Uint8Array(await response.arrayBuffer());
    this.bytes += bytes.length;
    const isList = bytes[0] === 0x23 && new TextDecoder().decode(bytes.subarray(0, 7)) === '#EXTM3U';
    let body = bytes;
    if (isList) {
      const text = new TextDecoder().decode(bytes);
      if (/#EXT-X-KEY:.*METHOD=(?!NONE)/.test(text)) this.encrypted = true;
      body = new TextEncoder().encode(smallestOnly(text));
    } else if (!this.encrypted) body = plainSegment(bytes, !!xorSegments);
    const answer = new Response(body, { status: 200, headers: { 'content-length': String(body.length) } });
    // relative addresses in a list count from where it really came from
    Object.defineProperty(answer, 'url', { value: response.url });
    return answer;
  };

  private check = (url: string, response: Response) => {
    if (response.status === 429 || response.status === 403 || response.status === 503) {
      const wait = Number(response.headers.get('retry-after')) || 1800;
      rest(url, Math.max(wait, 600));
    }
    return response;
  };

  /** the sound to compare, from the smallest version that has it */
  private find = async () => {
    const all = await this.input.getAudioTracks();
    const known = await Promise.all(
      all.map(async (track) => ({
        track,
        language: await track.getLanguageCode().catch(() => 'und'),
        rate: (await track.getAverageBitrate().catch(() => null)) ?? (await track.getBitrate().catch(() => null)) ?? Infinity,
      })),
    );
    const wanted = known.filter((t) => (this.wantDub ? /^en/i : /^ja/i).test(t.language));
    const pool = (wanted.length ? wanted : known).sort((x, y) => x.rate - y.rate);
    for (const { track } of pool) {
      // eslint-disable-next-line no-await-in-loop
      if ((await track.canDecode()) || (await track.getCodec()) === 'aac') return track;
    }
    throw new Error('no sound that can be read');
  };

  /**
   * The print of the sound between two moments. `enough` is asked every
   * `CHUNK` seconds of sound: true ends it there.
   */
  listen = async (from: number, to: number, enough: (heard: Heard) => Promise<boolean> | boolean): Promise<Heard> => {
    this.track ??= this.find();
    const track = await this.track;
    // a plain file is read with its picture
    if (this.size && !isOwn(this.stream.url) && (this.size * 60) / ((await track.getDurationFromMetadata()) || 1440) > MOST) {
      rest(this.stream.url, 24 * 3600);
      throw new Error('this file is too big to listen to');
    }
    const printer = new Printer();
    let at = -1;
    let next = 0;
    let ask = 0;
    let heard = 0;
    const before = this.bytes;
    for await (const { timestamp, duration, rate, channels } of decode(track, from, to)) {
      if (this.closed) throw new Error('stopped');
      if (at < 0) {
        at = timestamp;
        ask = at + CHUNK;
      } else if (timestamp - next > 0.05)
        // a hole in the sound: keep the time right
        printer.add([new Float32Array(Math.round(Math.min(timestamp - next, 600) * rate))], rate);
      next = Math.max(next, timestamp + duration);
      printer.add(channels, rate);
      if (timestamp >= ask) {
        ask += CHUNK;
        heard += 1;
        if (this.bytes - before > heard * MOST + 10e6) {
          rest(this.stream.url, 24 * 3600);
          throw new Error('this source has no small version to listen to');
        }
        // eslint-disable-next-line no-await-in-loop
        if (await enough({ print: printer.done(), at })) break;
      }
    }
    if (at < 0) throw new Error('no sound there');
    return { print: printer.done(), at };
  };
}
