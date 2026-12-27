/**
 * Finds the part two recordings have in common (an opening or ending song).
 *
 * Each moment of sound becomes 32 bits that say how its loudness moves across
 * the pitch range (Haitsma & Kalker's audio fingerprint). The same song gives
 * nearly the same bits whatever the encoder; speech or other music doesn't.
 */

const RATE = 5512.5;
const SIZE = 2048;
const HOP = 512;
const BANDS = 33;
/** moments per second */
export const FPS = RATE / HOP;
/** quieter than this is silence, which matches nothing */
const SILENT = 0.002;

export interface Print {
  bits: Uint32Array;
  /** 1 = silence */
  quiet: Uint8Array;
}

const window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1)));
const cos = Float32Array.from({ length: SIZE / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / SIZE));
const sin = Float32Array.from({ length: SIZE / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / SIZE));
const reversed = Uint16Array.from({ length: SIZE }, (_, i) => {
  let out = 0;
  for (let bit = 1, left = i; bit < SIZE; bit <<= 1, left >>= 1) out = (out << 1) | (left & 1);
  return out;
});
/** band edges, evenly spread by pitch from 300 to 2000 Hz */
const edges = Array.from({ length: BANDS + 1 }, (_, i) => Math.round((300 * (2000 / 300) ** (i / BANDS) * SIZE) / RATE));

const fft = (re: Float32Array, im: Float32Array) => {
  for (let size = 2; size <= SIZE; size <<= 1) {
    const half = size >> 1;
    const step = SIZE / size;
    for (let start = 0; start < SIZE; start += size)
      for (let k = 0; k < half; k++) {
        const c = cos[k * step];
        const s = sin[k * step];
        const a = start + k;
        const b = a + half;
        const x = re[b] * c + im[b] * s;
        const y = im[b] * c - re[b] * s;
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
  }
};

/** takes sound as it's decoded and turns it into a print */
export class Printer {
  private samples = new Float32Array(SIZE);

  private filled = 0;

  private sum = 0;

  private count = 0;

  private seen = 0;

  private made = 0;

  private last: Float64Array | null = null;

  private bits: number[] = [];

  private quiet: number[] = [];

  add = (channels: Float32Array[], rate: number) => {
    const { length } = channels[0];
    for (let i = 0; i < length; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i];
      this.sum += value / channels.length;
      this.count += 1;
      this.seen += 1;
      if (this.seen * RATE >= (this.made + 1) * rate) {
        this.push(this.sum / this.count);
        this.made += 1;
        this.sum = 0;
        this.count = 0;
      }
    }
  };

  private push = (value: number) => {
    this.samples[this.filled] = value;
    this.filled += 1;
    if (this.filled < SIZE) return;
    this.frame();
    this.samples.copyWithin(0, HOP);
    this.filled = SIZE - HOP;
  };

  private frame = () => {
    const re = new Float32Array(SIZE);
    const im = new Float32Array(SIZE);
    let power = 0;
    for (let i = 0; i < SIZE; i++) {
      power += this.samples[i] * this.samples[i];
      re[reversed[i]] = this.samples[i] * window[i];
    }
    fft(re, im);
    const energy = new Float64Array(BANDS);
    for (let band = 0; band < BANDS; band++)
      for (let k = edges[band]; k < Math.max(edges[band + 1], edges[band] + 1); k++)
        energy[band] += re[k] * re[k] + im[k] * im[k];
    let bits = 0;
    const { last } = this;
    if (last)
      for (let band = 0; band < BANDS - 1; band++)
        if (energy[band] - energy[band + 1] - (last[band] - last[band + 1]) > 0) bits |= 1 << band;
    this.last = energy;
    this.bits.push(bits >>> 0);
    this.quiet.push(last && Math.sqrt(power / SIZE) > SILENT ? 0 : 1);
  };

  done = (): Print => ({ bits: Uint32Array.from(this.bits), quiet: Uint8Array.from(this.quiet) });
}

export interface Match {
  /** where it starts in the first and second one, and how long it is, in moments */
  a: number;
  b: number;
  length: number;
  /** share of bits that differ: 0 = the same, 0.5 = nothing to do with each other */
  difference: number;
}

const popcount = (value: number) => {
  let v = value - ((value >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

/** bits of 32 that may differ in a moment before it counts against a match */
const ALLOWED = 10.5;
/** what a match may lose in the middle (a line spoken over it) before it ends there */
const DROP = 5 * FPS * (16 - ALLOWED);

const pause = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

/** the best stretch both have, between `min` and `max` seconds long */
export const findShared = async (a: Print, b: Print, min: number, max: number): Promise<Match | null> => {
  let best: Match | null = null;
  let bestScore = 0;
  let clock = performance.now();
  for (let lag = -(b.bits.length - 1); lag < a.bits.length; lag++) {
    if (performance.now() - clock > 12) {
      // eslint-disable-next-line no-await-in-loop
      await pause();
      clock = performance.now();
    }
    const from = Math.max(0, lag);
    const to = Math.min(a.bits.length, b.bits.length + lag);
    if (to - from < min * FPS) continue;
    let score = 0;
    let start = from;
    let top = 0;
    let topAt = from;
    const close = () => {
      const length = topAt - start;
      if (top > bestScore && length >= min * FPS && length <= max * FPS) {
        let differ = 0;
        for (let i = start; i < topAt; i++) differ += popcount(a.bits[i] ^ b.bits[i - lag]);
        best = { a: start, b: start - lag, length, difference: differ / (length * 32) };
        bestScore = top;
      }
    };
    for (let i = from; i < to; i++) {
      score += a.quiet[i] || b.quiet[i - lag] ? ALLOWED - 16 : ALLOWED - popcount(a.bits[i] ^ b.bits[i - lag]);
      if (score > top) {
        top = score;
        topAt = i + 1;
      } else if (score <= 0 || top - score > DROP) {
        if (top > bestScore) close();
        score = 0;
        top = 0;
        start = i + 1;
        topAt = i + 1;
      }
    }
    if (top > bestScore) close();
  }
  return best;
};

export const slicePrint = (print: Print, from: number, length: number): Print => ({
  bits: print.bits.slice(from, from + length),
  quiet: print.quiet.slice(from, from + length),
});
