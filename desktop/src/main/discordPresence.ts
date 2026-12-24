import net from 'net';
import crypto from 'crypto';

/**
 * Minimal Discord Rich Presence client that talks to EVERY running Discord
 * (discord-ipc-0 ... discord-ipc-9), not just the first one. With several
 * Discord clients/accounts open, the one you look at may not be pipe 0.
 *
 * Each pipe keeps its own connection, reconnects on its own, and gets the
 * current activity re-sent after (re)connecting.
 */

type Log = (message: string) => void;

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;
const MAX_PIPES = 10;
const RECONNECT_MS = 15000;

const pipePath = (index: number) =>
  process.platform === 'win32'
    ? `\\\\?\\pipe\\discord-ipc-${index}`
    : `${process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || '/tmp'}/discord-ipc-${index}`;

const encode = (op: number, data: any) => {
  const json = Buffer.from(JSON.stringify(data));
  const header = Buffer.alloc(8);
  header.writeInt32LE(op, 0);
  header.writeInt32LE(json.length, 4);
  return Buffer.concat([header, json]);
};

class PipeConnection {
  socket: net.Socket | null = null;

  ready = false;

  user = '';

  private buffer = Buffer.alloc(0);

  constructor(
    readonly index: number,
    private readonly clientId: string,
    private readonly onReady: (conn: PipeConnection) => void,
    private readonly onClosed: (conn: PipeConnection) => void,
    private readonly log: Log,
  ) {}

  connect() {
    const socket = net.createConnection(pipePath(this.index));
    this.socket = socket;
    socket.on('connect', () =>
      socket.write(encode(OP_HANDSHAKE, { v: 1, client_id: this.clientId })),
    );
    socket.on('data', (chunk) => this.receive(chunk));
    socket.on('error', () => {
      // missing pipe (that Discord isn't running) or broken connection
    });
    socket.on('close', () => {
      const wasReady = this.ready;
      this.ready = false;
      this.socket = null;
      if (wasReady) this.log(`pipe ${this.index} (${this.user}) disconnected`);
      this.onClosed(this);
    });
  }

  private receive(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 8) {
      const op = this.buffer.readInt32LE(0);
      const length = this.buffer.readInt32LE(4);
      if (this.buffer.length < 8 + length) return;
      const raw = this.buffer.subarray(8, 8 + length).toString();
      this.buffer = this.buffer.subarray(8 + length);
      let body: any = null;
      try {
        body = JSON.parse(raw);
      } catch {
        continue;
      }
      if (op === OP_PING) {
        this.socket?.write(encode(OP_PONG, body));
      } else if (op === OP_CLOSE) {
        this.log(`pipe ${this.index} closed by Discord: ${raw.slice(0, 200)}`);
        this.socket?.destroy();
      } else if (body?.evt === 'READY') {
        this.ready = true;
        this.user = body.data?.user?.username ?? 'unknown';
        this.log(`pipe ${this.index} connected as ${this.user}`);
        this.onReady(this);
      } else if (body?.evt === 'ERROR') {
        this.log(`pipe ${this.index} (${this.user}) error: ${JSON.stringify(body.data).slice(0, 200)}`);
      }
    }
  }

  setActivity(activity: Record<string, any> | null) {
    if (!this.ready || !this.socket) return;
    this.socket.write(
      encode(OP_FRAME, {
        cmd: 'SET_ACTIVITY',
        nonce: crypto.randomUUID(),
        args: activity ? { pid: process.pid, activity } : { pid: process.pid },
      }),
    );
  }

  destroy() {
    this.ready = false;
    try {
      this.socket?.destroy();
    } catch {
      // already closed
    }
    this.socket = null;
  }
}

export class MultiDiscordPresence {
  private connections = new Map<number, PipeConnection>();

  private timers = new Map<number, ReturnType<typeof setTimeout>>();

  private activity: Record<string, any> | null = null;

  private clientId = '';

  private stopped = true;

  constructor(private readonly log: Log) {}

  /** (re)connect to every Discord with this application id */
  start(clientId: string) {
    this.stop();
    this.stopped = false;
    this.clientId = clientId;
    this.log(`connecting to all Discord clients (app id ${clientId})`);
    for (let i = 0; i < MAX_PIPES; i++) this.open(i);
  }

  stop() {
    this.stopped = true;
    this.timers.forEach((t) => clearTimeout(t));
    this.timers.clear();
    this.connections.forEach((c) => {
      c.setActivity(null);
      c.destroy();
    });
    this.connections.clear();
  }

  get readyCount() {
    return [...this.connections.values()].filter((c) => c.ready).length;
  }

  get currentClientId() {
    return this.clientId;
  }

  /** set (or clear with null) the activity on every connected Discord */
  setActivity(activity: Record<string, any> | null) {
    this.activity = activity;
    let sent = 0;
    this.connections.forEach((c) => {
      if (c.ready) {
        c.setActivity(activity);
        sent++;
      }
    });
    if (activity)
      this.log(`activity sent to ${sent} Discord client(s): ${activity.details ?? ''} | ${activity.state ?? ''}`);
  }

  private open(index: number) {
    if (this.stopped) return;
    const conn = new PipeConnection(
      index,
      this.clientId,
      (c) => c.setActivity(this.activity),
      (c) => {
        if (this.connections.get(index) === c) this.connections.delete(index);
        this.scheduleRetry(index);
      },
      this.log,
    );
    this.connections.set(index, conn);
    conn.connect();
  }

  private scheduleRetry(index: number) {
    if (this.stopped || this.timers.has(index)) return;
    this.timers.set(
      index,
      setTimeout(() => {
        this.timers.delete(index);
        this.open(index);
      }, RECONNECT_MS),
    );
  }
}
