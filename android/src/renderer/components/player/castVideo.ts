import { ipcRenderer } from 'electron';

/**
 * While casting, the player's <video> element stands in for the TV: its
 * time, play, pause, volume... read and control the TV, and the TV's changes
 * come out as the element's usual events. Everything built on the element
 * (timeline, keys, skip buttons, history, progress, next episode) keeps
 * working unchanged. The TV side is main/cast.
 */

export interface CastTarget {
  id: string;
  name: string;
  model: string;
}

export interface CastSubtitle {
  vtt: string;
  name: string;
  lang: string;
}

export interface CastItem {
  media: { url: string; isM3U8: boolean; xorSegments?: boolean; wantDub?: boolean };
  title: string;
  subtitle: string;
  image?: string;
}

interface Tv {
  player: 'IDLE' | 'LOADING' | 'BUFFERING' | 'PLAYING' | 'PAUSED';
  idleReason?: string;
  time: number;
  duration: number;
  rate: number;
  loadId: number;
}

export const cleanError = (error: unknown) =>
  String((error as any)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export class CastVideo {
  readonly target: CastTarget;
  private video: HTMLVideoElement;
  private onEnd: (reason: string) => void;

  private item: CastItem | null = null;
  private track: CastSubtitle | null = null;
  private loadId = 0;
  private sent = false; // the TV has been told about the current video
  private running = false; // the TV is showing the current video
  private finished = false;
  private paused = false; // what the user asked for, until the TV confirms
  private state: Tv['player'] = 'IDLE';
  private time = 0;
  private timeAt = 0;
  private length = 0;
  private rate = 1;
  private level = 1;
  private muted = false;
  private seekTimer: ReturnType<typeof setTimeout> | null = null;
  private seekTo: number | null = null;
  private volumeTimer: ReturnType<typeof setTimeout> | null = null;
  private clock: ReturnType<typeof setInterval>;
  private over = false;

  private constructor(video: HTMLVideoElement, target: CastTarget, onEnd: (reason: string) => void) {
    this.video = video;
    this.target = target;
    this.onEnd = onEnd;
    ipcRenderer.on('cast', this.onCast);
    this.clock = setInterval(() => {
      if (this.running && this.state === 'PLAYING') this.fire('timeupdate');
    }, 500);
  }

  /** connects; from here on the element is the TV */
  static async connect(video: HTMLVideoElement, target: CastTarget, onEnd: (reason: string) => void) {
    const cast = new CastVideo(video, target, onEnd);
    try {
      await ipcRenderer.invoke('cast-connect', target.id);
    } catch (error) {
      cast.release();
      throw new Error(cleanError(error));
    }
    cast.takeOver();
    return cast;
  }

  private fire(name: string) {
    this.video.dispatchEvent(new Event(name));
  }

  private now() {
    if (this.seekTo !== null) return this.seekTo;
    const moving = this.running && this.state === 'PLAYING' ? ((performance.now() - this.timeAt) / 1000) * this.rate : 0;
    const t = this.time + moving;
    return this.length ? Math.min(t, this.length) : t;
  }

  /** puts the TV behind the element's own properties (only this element's) */
  private takeOver() {
    const define = (name: string, get: () => unknown, set?: (value: any) => void) =>
      Object.defineProperty(this.video, name, { configurable: true, get, set: set ?? (() => {}) });
    define('currentTime', () => this.now(), (t) => this.seek(Number(t)));
    define('duration', () => this.length || NaN);
    define('paused', () => this.paused);
    define('ended', () => this.finished);
    define('seeking', () => this.seekTo !== null);
    define('readyState', () => (this.running ? 4 : 0));
    define('volume', () => this.level, (v) => this.setVolume(Number(v)));
    define('muted', () => this.muted, (m) => this.setMuted(!!m));
    define('playbackRate', () => this.rate, (r) => this.setRate(Number(r)));
    define('play', () => () => this.play());
    define('pause', () => () => this.pause());
  }

  private release() {
    this.over = true;
    clearInterval(this.clock);
    if (this.seekTimer) clearTimeout(this.seekTimer);
    if (this.volumeTimer) clearTimeout(this.volumeTimer);
    ipcRenderer.removeListener('cast', this.onCast);
    [
      'currentTime', 'duration', 'paused', 'ended', 'seeking', 'readyState', 'volume', 'muted', 'playbackRate', 'play', 'pause',
    ].forEach((name) => delete (this.video as any)[name]);
  }

  /** back to this screen; the position is still readable before this */
  async stop() {
    if (this.over) return;
    this.release();
    await ipcRenderer.invoke('cast-stop').catch(() => {});
  }

  get position() {
    return this.now();
  }

  get isPaused() {
    return this.paused;
  }

  /** shows a video on the TV; a currentTime set right after this is where it starts */
  async load(item: CastItem, options: { startAt?: number; paused?: boolean; track?: Promise<CastSubtitle | null> } = {}) {
    const id = ++this.loadId;
    this.item = item;
    this.sent = false;
    this.running = false;
    this.finished = false;
    this.paused = !!options.paused;
    this.state = 'LOADING';
    this.time = options.startAt ?? 0;
    this.length = 0;
    this.seekTo = null;
    this.fire('waiting');
    // (also lets the caller set the start time first)
    const track = await (options.track ?? Promise.resolve(null)).catch(() => null);
    if (id !== this.loadId || this.over) return;
    this.track = track;
    await this.send();
  }

  private async send() {
    if (!this.item) return;
    const id = this.loadId;
    this.sent = true;
    try {
      await ipcRenderer.invoke('cast-load', {
        id,
        ...this.item,
        startAt: Math.max(0, this.time),
        autoplay: !this.paused,
        rate: this.rate,
        track: this.track,
      });
    } catch (error) {
      if (id !== this.loadId || this.over || /cancelled/.test(String(error))) return;
      this.fail(cleanError(error));
    }
  }

  /** the same video again from where it is (new subtitles, or it had finished) */
  private reload(startAt = this.now()) {
    if (!this.item || this.over) return;
    this.loadId += 1;
    this.running = false;
    this.finished = false;
    this.state = 'LOADING';
    this.time = startAt;
    this.seekTo = null;
    this.fire('waiting');
    this.send();
  }

  private fail(reason: string) {
    if (this.over) return;
    this.onEnd(reason);
  }

  setSubtitles(track: CastSubtitle | null) {
    if (this.over || track?.vtt === this.track?.vtt) return;
    this.track = track;
    if (!this.sent) return; // goes along with the video
    if (!track && this.running) ipcRenderer.invoke('cast-command', 'subtitles', false).catch(() => {});
    else this.reload(); // the TV only takes a new track together with the video
  }

  private play() {
    this.paused = false;
    if (this.finished) this.reload(0);
    else if (this.running) this.command('play');
    return Promise.resolve();
  }

  private pause() {
    if (this.paused) return;
    // keep the clock where it is until the TV answers
    this.time = this.now();
    this.timeAt = performance.now();
    this.paused = true;
    if (this.running) {
      this.state = 'PAUSED';
      this.command('pause');
    }
    this.fire('pause');
  }

  private seek(time: number) {
    if (!Number.isFinite(time)) return;
    const to = Math.max(0, this.length ? Math.min(time, this.length - 0.5) : time);
    if (!this.sent) {
      this.time = to; // the start time
      return;
    }
    if (this.finished) {
      this.reload(to);
      return;
    }
    this.seekTo = to;
    this.fire('timeupdate');
    // dragging the bar sets this many times a second
    if (this.seekTimer) clearTimeout(this.seekTimer);
    this.seekTimer = setTimeout(() => this.sendSeek(), 250);
  }

  private async sendSeek() {
    this.seekTimer = null;
    if (!this.running || this.seekTo === null) return; // sent once the video is up
    const to = this.seekTo;
    await this.command('seek', to);
    if (this.seekTo !== to || this.over) return; // moved on meanwhile
    this.time = to;
    this.timeAt = performance.now();
    this.seekTo = null;
    this.fire('seeked');
    this.fire('timeupdate');
  }

  private setVolume(level: number) {
    if (Math.abs(level - this.level) < 0.005) return;
    this.level = Math.max(0, Math.min(1, level));
    this.fire('volumechange');
    if (this.volumeTimer) clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => {
      this.volumeTimer = null;
      this.command('volume', this.level);
    }, 120);
  }

  private setMuted(muted: boolean) {
    if (muted === this.muted) return;
    this.muted = muted;
    this.fire('volumechange');
    this.command('mute', muted);
  }

  private setRate(rate: number) {
    if (!(rate > 0) || rate === this.rate) return;
    this.time = this.now();
    this.timeAt = performance.now();
    this.rate = rate;
    this.fire('ratechange');
    if (this.running) this.command('rate', rate);
  }

  private command(name: string, value?: unknown) {
    return ipcRenderer.invoke('cast-command', name, value).catch((error) => console.log('Cast:', cleanError(error)));
  }

  private onCast = (_event: unknown, name: string, data: any) => {
    if (this.over) return;
    if (name === 'closed') this.fail(data.reason);
    else if (name === 'volume') {
      if (this.volumeTimer) return; // our own change is on its way
      const changed = Math.abs(data.level - this.level) > 0.005 || data.muted !== this.muted;
      this.level = data.level;
      this.muted = data.muted;
      if (changed) this.fire('volumechange');
    } else if (name === 'media' && data.loadId === this.loadId && this.sent) this.onMedia(data as Tv);
  };

  private onMedia(tv: Tv) {
    if (tv.player === 'IDLE') {
      if (!this.running) return; // the end of the previous video, or a failed load (load() reports it)
      this.running = false;
      if (tv.idleReason === 'FINISHED') {
        this.time = this.length;
        this.state = 'IDLE';
        this.finished = true;
        this.paused = true;
        this.fire('timeupdate');
        this.fire('ended');
        this.fire('pause');
      } else if (tv.idleReason === 'ERROR') this.fail('The TV could not play this video');
      return;
    }
    const before = this.state;
    const started = !this.running && (tv.player === 'PLAYING' || tv.player === 'PAUSED');
    if (tv.duration > 0 && tv.duration !== this.length) {
      this.length = tv.duration;
      this.fire('durationchange');
    }
    this.state = tv.player;
    if (tv.player === 'LOADING') return;
    this.time = tv.time;
    this.timeAt = performance.now();
    if (started) {
      this.running = true;
      this.fire('loadedmetadata');
      if (this.seekTo !== null) this.sendSeek(); // asked for while it was loading
      this.fire('seeked');
    }
    if (!this.running) return;
    if (tv.player === 'BUFFERING') {
      if (before !== 'BUFFERING') this.fire('waiting');
      return;
    }
    const paused = tv.player === 'PAUSED';
    if (paused !== this.paused || started) {
      this.paused = paused;
      this.fire(paused ? 'pause' : 'play');
    }
    if (before === 'BUFFERING') this.fire('seeked');
    this.fire('timeupdate');
  }
}
