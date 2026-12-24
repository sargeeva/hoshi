import tls from 'tls';

/**
 * The Google Cast connection (CASTV2): TLS to port 8009, length-prefixed
 * protobuf messages with JSON inside. Only what sending a video needs.
 * Uses Google's Default Media Receiver, which every Cast device has.
 */

const APP_ID = 'CC1AD845'; // Default Media Receiver
const NS = 'urn:x-cast:com.google.cast.';
const SENDER = 'sender-hoshi';

/* ---- CastMessage protobuf: 1 version, 2 source, 3 destination, 4 namespace, 5 payload type, 6 text ---- */

const varint = (value: number) => {
  const out: number[] = [];
  let v = value;
  while (v > 127) {
    out.push((v & 127) | 128);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Buffer.from(out);
};

export interface CastMessage {
  source: string;
  destination: string;
  namespace: string;
  text: string;
}

export const encodeMessage = (m: CastMessage): Buffer => {
  const field = (n: number, text: string) => {
    const bytes = Buffer.from(text, 'utf8');
    return Buffer.concat([Buffer.from([(n << 3) | 2]), varint(bytes.length), bytes]);
  };
  const body = Buffer.concat([
    Buffer.from([0x08, 0x00]),
    field(2, m.source),
    field(3, m.destination),
    field(4, m.namespace),
    Buffer.from([0x28, 0x00]),
    field(6, m.text),
  ]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
};

export const decodeMessage = (body: Buffer): CastMessage => {
  const m: CastMessage = { source: '', destination: '', namespace: '', text: '' };
  let at = 0;
  const number = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      if (at >= body.length) throw new Error('cut off message');
      const byte = body[at++];
      value += (byte & 127) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
  };
  while (at < body.length) {
    const tag = number();
    if ((tag & 7) === 0) number();
    else if ((tag & 7) === 2) {
      const length = number();
      const bytes = body.subarray(at, at + length);
      at += length;
      const key = ({ 2: 'source', 3: 'destination', 4: 'namespace', 6: 'text' } as const)[(tag >> 3) as 2 | 3 | 4 | 6];
      if (key) m[key] = bytes.toString('utf8');
    } else throw new Error('unexpected message');
  }
  return m;
};

/** splits the byte stream into messages */
export const messageReader = (onMessage: (m: CastMessage) => void) => {
  let buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32BE(0);
      if (length > 1024 * 1024) throw new Error('message too long');
      if (buffer.length < 4 + length) return;
      const body = buffer.subarray(4, 4 + length);
      buffer = buffer.subarray(4 + length);
      onMessage(decodeMessage(body));
    }
  };
};

/* ---- the session ---- */

export interface MediaState {
  player: 'IDLE' | 'LOADING' | 'BUFFERING' | 'PLAYING' | 'PAUSED';
  idleReason?: string;
  time: number;
  duration: number;
  rate: number;
}

export interface CastEvents {
  onMedia: (state: MediaState) => void;
  onVolume: (level: number, muted: boolean) => void;
  /** the connection is over; reason is empty after our own stop() */
  onClosed: (reason: string) => void;
}

export class CastSession {
  /** this computer's address, as the TV sees it */
  localAddress = '';

  private socket: tls.TLSSocket;
  private events: CastEvents;
  private nextId = 1;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private timers: NodeJS.Timeout[] = [];
  private transportId = '';
  private sessionId = '';
  private mediaSessionId = 0;
  private duration = 0;
  private lastHeard = Date.now();
  private closed = false;

  private constructor(socket: tls.TLSSocket, events: CastEvents) {
    this.socket = socket;
    this.events = events;
    this.localAddress = (socket.localAddress ?? '').replace(/^::ffff:/, '');
    const read = messageReader((m) => this.receive(m));
    socket.on('data', (chunk) => {
      try {
        read(chunk);
      } catch (error) {
        this.close(`The TV sent something unexpected (${String(error)})`);
      }
    });
    socket.on('error', (error) => this.close(error.message));
    socket.on('close', () => this.close('The TV closed the connection'));
  }

  static async open(host: string, port: number, events: CastEvents): Promise<CastSession> {
    const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      // Cast devices use certificates they made themselves
      const s = tls.connect({ host, port, rejectUnauthorized: false });
      const fail = (error: Error) => {
        s.destroy();
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error('The TV did not answer')), 8000);
      s.once('error', (error) => {
        clearTimeout(timer);
        fail(error);
      });
      s.once('secureConnect', () => {
        clearTimeout(timer);
        s.removeAllListeners('error');
        resolve(s);
      });
    });
    const session = new CastSession(socket, events);
    try {
      await session.launch();
    } catch (error) {
      session.close('');
      throw error;
    }
    return session;
  }

  private send(destination: string, namespace: string, payload: object) {
    if (this.closed) return;
    this.socket.write(encodeMessage({ source: SENDER, destination, namespace: NS + namespace, text: JSON.stringify(payload) }));
  }

  private request(destination: string, namespace: string, payload: object, timeout = 10000): Promise<any> {
    const requestId = this.nextId++;
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error('Not connected to the TV'));
        return;
      }
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        reject(new Error('The TV did not answer'));
      }, timeout);
      this.waiting.set(requestId, { resolve, reject, timer });
      this.send(destination, namespace, { ...payload, requestId });
    });
  }

  private async launch() {
    this.send('receiver-0', 'tp.connection', { type: 'CONNECT' });
    this.timers.push(
      setInterval(() => {
        if (Date.now() - this.lastHeard > 16000) this.close('Lost the connection to the TV');
        else this.send('receiver-0', 'tp.heartbeat', { type: 'PING' });
      }, 5000),
    );
    const reply = await this.request('receiver-0', 'receiver', { type: 'LAUNCH', appId: APP_ID }, 20000);
    if (!this.transportId) throw new Error(reply?.type === 'LAUNCH_ERROR' ? `The TV refused (${reply.reason})` : 'The TV did not start its player');
    // positions drift, and not every change is announced
    this.timers.push(
      setInterval(() => {
        if (this.mediaSessionId) this.request(this.transportId, 'media', { type: 'GET_STATUS' }).catch(() => {});
      }, 5000),
    );
  }

  private receive(m: CastMessage) {
    this.lastHeard = Date.now();
    let data: any;
    try {
      data = JSON.parse(m.text);
    } catch {
      return;
    }
    if (m.namespace === `${NS}tp.heartbeat`) {
      if (data.type === 'PING') this.send(m.source, 'tp.heartbeat', { type: 'PONG' });
      return;
    }
    if (m.namespace === `${NS}tp.connection`) {
      if (data.type === 'CLOSE' && m.source === this.transportId) this.close('Casting was stopped on the TV');
      return;
    }
    if (data.type === 'RECEIVER_STATUS') this.receiverStatus(data.status ?? {});
    if (data.type === 'MEDIA_STATUS') this.mediaStatus(data.status ?? []);
    const waiter = this.waiting.get(data.requestId);
    if (waiter) {
      this.waiting.delete(data.requestId);
      clearTimeout(waiter.timer);
      waiter.resolve(data);
    }
  }

  private receiverStatus(status: any) {
    if (typeof status.volume?.level === 'number') this.events.onVolume(status.volume.level, !!status.volume.muted);
    const app = (status.applications ?? []).find((a: any) => a.appId === APP_ID);
    if (app?.transportId && !this.transportId) {
      this.transportId = app.transportId;
      this.sessionId = app.sessionId;
      this.send(this.transportId, 'tp.connection', { type: 'CONNECT' });
    } else if (this.transportId && status.applications !== undefined && app?.sessionId !== this.sessionId)
      this.close('Something else is playing on the TV now');
  }

  private mediaStatus(list: any[]) {
    const status = list[0];
    if (!status) return;
    // a leftover of the previous video, after a new one was loaded
    if (this.mediaSessionId && status.mediaSessionId < this.mediaSessionId) return;
    if (status.mediaSessionId !== this.mediaSessionId) this.duration = 0;
    this.mediaSessionId = status.mediaSessionId;
    if (status.media?.duration > 0) this.duration = status.media.duration;
    this.events.onMedia({
      player: status.extendedStatus?.playerState === 'LOADING' ? 'LOADING' : status.playerState,
      idleReason: status.idleReason,
      time: Number(status.currentTime) || 0,
      duration: this.duration,
      rate: status.playbackRate || 1,
    });
    if (status.playerState === 'IDLE' && !status.extendedStatus) this.mediaSessionId = 0;
  }

  /** resolves once the TV accepted the video */
  async load(media: object, options: { currentTime: number; autoplay: boolean; activeTrackIds: number[] }) {
    const reply = await this.request(
      this.transportId,
      'media',
      { type: 'LOAD', sessionId: this.sessionId, media, ...options },
      45000,
    );
    if (reply.type !== 'MEDIA_STATUS')
      throw new Error(reply.type === 'LOAD_CANCELLED' ? 'cancelled' : `The TV can't play this video (${reply.detailedErrorCode ?? reply.type})`);
  }

  async media(command: object) {
    if (!this.mediaSessionId) return;
    await this.request(this.transportId, 'media', { ...command, mediaSessionId: this.mediaSessionId });
  }

  async setVolume(volume: { level?: number; muted?: boolean }) {
    await this.request('receiver-0', 'receiver', { type: 'SET_VOLUME', volume });
  }

  /** ends playback and closes the player on the TV */
  async stop() {
    if (this.closed) return;
    this.events.onClosed = () => {};
    try {
      await this.request('receiver-0', 'receiver', { type: 'STOP', sessionId: this.sessionId }, 2000);
    } catch {
      // gone already
    }
    this.close('');
  }

  private close(reason: string) {
    if (this.closed) return;
    this.closed = true;
    this.timers.forEach(clearInterval);
    this.waiting.forEach((w) => {
      clearTimeout(w.timer);
      w.reject(new Error(reason || 'Casting stopped'));
    });
    this.waiting.clear();
    this.socket.destroy();
    this.events.onClosed(reason);
  }
}
