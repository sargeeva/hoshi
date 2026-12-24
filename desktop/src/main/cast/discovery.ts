import dgram from 'dgram';
import os from 'os';

/** Finds Google Cast devices on the home network (mDNS / DNS-SD). */

export interface CastDevice {
  id: string;
  name: string;
  model: string;
  host: string;
  port: number;
}

const SERVICE = '_googlecast._tcp.local';
const PTR = 12;
const TXT = 16;
const SRV = 33;
const A = 1;

const query = () => {
  const labels = SERVICE.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
  const head = Buffer.alloc(12);
  head.writeUInt16BE(1, 4); // one question
  // the top bit of the class asks for the answer to be sent straight back to us
  return Buffer.concat([head, ...labels, Buffer.from([0, 0, PTR, 0x80, 0x01])]);
};

const readName = (packet: Buffer, start: number): { name: string; next: number } => {
  const parts: string[] = [];
  let at = start;
  let next = -1;
  for (let hops = 0; hops < 64; hops++) {
    const length = packet[at];
    if (length === undefined) throw new Error('cut off');
    if (length === 0) {
      at += 1;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      if (next < 0) next = at + 2;
      at = packet.readUInt16BE(at) & 0x3fff;
    } else {
      parts.push(packet.toString('utf8', at + 1, at + 1 + length));
      at += 1 + length;
    }
  }
  return { name: parts.join('.'), next: next < 0 ? at : next };
};

/** the Cast devices described in one mDNS answer */
export const parseAnswer = (packet: Buffer, from: string): CastDevice[] => {
  let at = 12;
  for (let i = 0; i < packet.readUInt16BE(4); i++) at = readName(packet, at).next + 4;
  const count = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
  const ports = new Map<string, { port: number; target: string }>();
  const texts = new Map<string, Record<string, string>>();
  const addresses = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    const { name, next } = readName(packet, at);
    const type = packet.readUInt16BE(next);
    const length = packet.readUInt16BE(next + 8);
    const data = next + 10;
    if (type === SRV) ports.set(name, { port: packet.readUInt16BE(data + 4), target: readName(packet, data + 6).name });
    else if (type === A && length === 4) addresses.set(name, [...packet.subarray(data, data + 4)].join('.'));
    else if (type === TXT) {
      const values: Record<string, string> = {};
      for (let t = data; t < data + length; t += 1 + packet[t]) {
        const text = packet.toString('utf8', t + 1, t + 1 + packet[t]);
        const eq = text.indexOf('=');
        if (eq > 0) values[text.slice(0, eq)] = text.slice(eq + 1);
      }
      texts.set(name, values);
    }
    at = data + length;
  }
  return [...ports]
    .filter(([name]) => name.endsWith(SERVICE))
    // "ca" bit 0: has a screen (speakers and speaker groups don't)
    .filter(([name]) => (Number(texts.get(name)?.ca ?? 1) & 1) === 1)
    .map(([name, { port, target }]) => {
      const text = texts.get(name) ?? {};
      return {
        id: text.id || name,
        name: text.fn || name.replace(`.${SERVICE}`, ''),
        model: text.md || '',
        host: addresses.get(target) ?? from,
        port,
      };
    });
};

/** asks for a few seconds, on every network this computer is on */
export const findCastDevices = (onDevice: (device: CastDevice) => void, seconds = 5): Promise<void> => {
  const addresses = Object.values(os.networkInterfaces()).flatMap((list) =>
    (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address),
  );
  return Promise.all(
    addresses.map(
      (address) =>
        new Promise<void>((resolve) => {
          const socket = dgram.createSocket('udp4');
          const timers: NodeJS.Timeout[] = [];
          const done = () => {
            timers.forEach(clearTimeout);
            try {
              socket.close();
            } catch {
              // closed already
            }
            resolve();
          };
          socket.on('error', done);
          socket.on('message', (packet, from) => {
            try {
              parseAnswer(packet, from.address).forEach(onDevice);
            } catch {
              // not something we can read
            }
          });
          socket.bind(0, address, () => {
            const ask = () => socket.send(query(), 5353, '224.0.0.251', () => {});
            ask();
            timers.push(setTimeout(ask, 1000), setTimeout(ask, 2500), setTimeout(done, seconds * 1000));
          });
        }),
    ),
  ).then(() => undefined);
};
