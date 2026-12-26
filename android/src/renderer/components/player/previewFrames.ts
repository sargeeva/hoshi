import Hls from 'hls.js';

import { torrentRanges } from '../../../modules/providers/torrent';
import { XorFragmentLoader } from '../../../modules/xorLoader';
import { IVideo } from '../../../types/streamTypes';

/**
 * Pictures for the seek bar. A source's own thumbnails are used when it sends
 * them; otherwise a small hidden copy of the video is moved to the asked spot
 * and drawn. It is only there while the bar is used, takes the lowest quality,
 * and never touches the video that's playing.
 */

const WIDTH = 320; // px of a kept picture
const KEEP = 240; // pictures kept per video
const IDLE = 15000; // ms until the hidden copy is let go
const SLOW = 12000; // ms until one picture is given up on
/** torrents: this much of the file around the spot must be there already */
const MARGIN = 0.02;

interface Thumbnail {
  start: number;
  end: number;
  url: string;
  area: number[] | null;
}

const seconds = (text: string) => text.trim().split(':').reduce((sum, part) => sum * 60 + (parseFloat(part) || 0), 0);

export const parseThumbnails = (text: string, base: string): Thumbnail[] =>
  text.split(/\r?\n\s*\r?\n/).flatMap((block) => {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((line) => line.includes('-->'));
    const target = lines[at + 1]?.trim();
    if (at < 0 || !target) return [];
    const [start, end] = lines[at].split('-->').map((time) => seconds(time.trim().split(/\s/)[0]));
    const [url, hash] = target.split('#');
    const area = /xywh=(?:pixel:)?(\d+),(\d+),(\d+),(\d+)/.exec(hash ?? '');
    return [{ start, end, url: new URL(url, base).href, area: area ? area.slice(1).map(Number) : null }];
  });

export class PreviewFrames {
  private frames = new Map<number, HTMLCanvasElement>();

  private video: HTMLVideoElement | null = null;

  private hls: Hls | null = null;

  private ready: Promise<void> | null = null;

  private thumbnails: Promise<Thumbnail[]> | null = null;

  private images = new Map<string, Promise<HTMLImageElement>>();

  private wanted: number | null = null;

  private busy = false;

  private failures = 0;

  private idle = 0;

  private gone = false;

  constructor(
    private source: IVideo,
    private torrent: boolean,
    private duration: number,
    private onFrame: () => void,
  ) {}

  /** one picture stands for this many seconds */
  private get step() {
    return Math.max(2, Math.min(10, this.duration / 300));
  }

  private slot = (time: number) => Math.floor(Math.max(0, Math.min(time, this.duration - 1)) / this.step);

  /** the picture for this moment, if it's here already */
  get = (time: number) => this.frames.get(this.slot(time)) ?? null;

  /** asks for the picture of this moment; the newest question goes first */
  want = (time: number) => {
    if (this.gone || this.failures >= 3) return;
    const slot = this.slot(time);
    if (this.frames.has(slot)) {
      this.wanted = null;
      return;
    }
    this.wanted = slot;
    this.work();
  };

  /** the bar was left: nothing more to look for */
  rest = () => {
    this.wanted = null;
  };

  destroy = () => {
    this.gone = true;
    this.wanted = null;
    this.release();
    this.frames.clear();
    this.images.clear();
  };

  private release = () => {
    window.clearTimeout(this.idle);
    this.hls?.destroy();
    this.hls = null;
    this.ready = null;
    if (this.video) {
      this.video.removeAttribute('src');
      this.video.load();
    }
    this.video = null;
  };

  private work = async () => {
    if (this.busy) return;
    this.busy = true;
    window.clearTimeout(this.idle);
    while (this.wanted !== null && !this.gone && this.failures < 3) {
      const slot = this.wanted;
      this.wanted = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        const frame = await this.make((slot + 0.5) * this.step);
        if (this.gone) break;
        if (frame) {
          this.failures = 0;
          this.frames.set(slot, frame);
          if (this.frames.size > KEEP) this.frames.delete(this.frames.keys().next().value!);
          this.onFrame();
        }
      } catch (error) {
        if (this.gone) break;
        this.failures += 1;
        console.log('Preview frame failed', String((error as Error)?.message ?? error));
        this.release();
      }
    }
    this.busy = false;
    if (!this.gone) this.idle = window.setTimeout(this.release, IDLE);
  };

  private draw = (from: CanvasImageSource, [x, y, w, h]: number[]) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(WIDTH, w);
    canvas.height = Math.max(1, Math.round((canvas.width * h) / w));
    canvas.getContext('2d')!.drawImage(from, x, y, w, h, 0, 0, canvas.width, canvas.height);
    return canvas;
  };

  private make = async (time: number) => {
    const thumbnail = await this.fromSource(time).catch(() => null);
    if (thumbnail || this.gone) return thumbnail;
    if (this.torrent && !(await this.isDownloaded(time))) return null;
    if (this.gone) return null;
    this.ready ??= this.open();
    await this.ready;
    const { video } = this;
    if (!video) return null;
    await this.until(video, 'seeked', () => {
      video.currentTime = Math.min(time, (video.duration || this.duration) - 0.5);
    });
    if (video.readyState < 2) await this.until(video, 'loadeddata');
    return video.videoWidth ? this.draw(video, [0, 0, video.videoWidth, video.videoHeight]) : null;
  };

  private fromSource = async (time: number) => {
    const { thumbnails } = this.source;
    if (!thumbnails) return null;
    this.thumbnails ??= fetch(thumbnails)
      .then((response) => (response.ok ? response.text() : ''))
      .then((text) => parseThumbnails(text, thumbnails))
      .catch(() => []);
    const found = (await this.thumbnails).find(({ start, end }) => time >= start && time < end);
    if (!found) return null;
    let image = this.images.get(found.url);
    if (!image) {
      const element = new Image();
      element.src = found.url;
      image = element.decode().then(() => element);
      this.images.set(found.url, image);
    }
    const picture = await image;
    return this.draw(picture, found.area ?? [0, 0, picture.naturalWidth, picture.naturalHeight]);
  };

  /** asking a torrent for a missing part would take it from what's playing */
  private isDownloaded = async (time: number) => {
    const at = time / this.duration;
    const ranges = await torrentRanges();
    return ranges.some(([from, to]) => from <= Math.max(0, at - MARGIN) && to >= Math.min(1, at + MARGIN));
  };

  private until = (video: HTMLVideoElement, event: string, start?: () => void) =>
    new Promise<void>((resolve, reject) => {
      const done = (error?: Error) => {
        window.clearTimeout(timer);
        video.removeEventListener(event, ok);
        video.removeEventListener('error', failed);
        video.removeEventListener('emptied', failed);
        if (error) reject(error);
        else resolve();
      };
      const ok = () => done();
      const failed = () => done(new Error(video.error?.message || 'stopped'));
      const timer = window.setTimeout(() => done(new Error('too slow')), SLOW);
      video.addEventListener(event, ok);
      video.addEventListener('error', failed);
      video.addEventListener('emptied', failed);
      start?.();
    });

  private open = async () => {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.crossOrigin = 'anonymous';
    this.video = video;
    if (!this.source.isM3U8 || !Hls.isSupported()) {
      await this.until(video, 'loadedmetadata', () => {
        video.src = this.source.url;
      });
      return;
    }
    const hls = new Hls({
      ...(this.source.xorSegments ? { fLoader: XorFragmentLoader as any } : {}),
      autoStartLoad: false,
      // just the piece that's looked at
      maxBufferLength: 1,
      maxMaxBufferLength: 1,
      backBufferLength: 0,
    });
    this.hls = hls;
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      const sizes = hls.levels.map((level) => level.height || level.bitrate || 0);
      hls.loadLevel = Math.max(0, sizes.indexOf(Math.min(...sizes)));
      hls.startLoad(0);
    });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) video.dispatchEvent(new Event('error'));
    });
    await this.until(video, 'loadedmetadata', () => {
      hls.loadSource(this.source.url);
      hls.attachMedia(video);
    });
  };
}
