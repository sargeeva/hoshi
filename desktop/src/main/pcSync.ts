import crypto from 'crypto';
import dgram from 'dgram';
import Store from 'electron-store';
import http from 'http';
import os from 'os';

/**
 * PC to PC sync: the parts the phone doesn't use. One PC shows a 6-digit
 * code (syncServer.ts), the other one types it in and joins:
 *
 *   UDP broadcast "who's there"             -> { id, name, port, pairing }
 *   POST /pc/hello  { pub }                 -> { exchange, pub }
 *   POST /pc/pair   { exchange, proof, .. } -> { proof, box }
 *   POST /pc/sync   box                     -> box
 *
 * Neither the code nor the key ever crosses the network: both sides make a
 * shared secret (X25519) and mix the code in with scrypt, which makes
 * guessing the code from a recording or a fake PC take far longer than the
 * code lasts. Everything after that is encrypted with the resulting key.
 */

const STORE = new Store();
const HOSTS_KEY = 'sync_hosts';
const ID_KEY = 'sync_device_id';
const DISCOVERY_PORT = 47822;
const QUESTION = 'hoshi-sync?';

export interface Box {
  iv: string;
  data: string;
}

/** a PC this one joined */
export interface SyncHost {
  /** the other PC's own id, to find it again when its address changes */
  id: string;
  name: string;
  host: string;
  port: number;
  key: string;
  pairedAt: number;
  lastSync?: number;
  lastResult?: string;
}

export const deviceId = (): string => {
  let id = STORE.get(ID_KEY) as string | undefined;
  if (!id) {
    id = crypto.randomBytes(8).toString('hex');
    STORE.set(ID_KEY, id);
  }
  return id;
};

/* ---------------- encryption ---------------- */

const hmac = (key: string, text: string) => crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(text).digest('hex');

/** what a joined PC calls itself in requests; says nothing about the key */
export const keyId = (key: string) => hmac(key, 'id').slice(0, 24);
export const clientProof = (key: string) => hmac(key, 'joining');
export const hostProof = (key: string) => hmac(key, 'showing');

/** about: ties a box to what it's for, so it can't be sent back or reused elsewhere */
export const seal = (key: string, value: unknown, about: string): Box => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(hmac(key, 'box'), 'hex'), iv);
  cipher.setAAD(Buffer.from(about));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString('base64'), data: data.toString('base64') };
};

export const unseal = (key: string, box: Box, about: string): any => {
  const data = Buffer.from(String(box?.data ?? ''), 'base64');
  if (data.length < 17) throw new Error('Unreadable message');
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(hmac(key, 'box'), 'hex'), Buffer.from(box.iv, 'base64'));
  decipher.setAAD(Buffer.from(about));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return JSON.parse(
    Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8'),
  );
};

export const newExchange = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return { privateKey, pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
};

/** the key both sides end up with when they used the same code */
export const agreeKey = (
  privateKey: crypto.KeyObject,
  theirPub: string,
  code: string,
  joinerPub: string,
  hostPub: string,
) =>
  new Promise<string>((resolve, reject) => {
    const publicKey = crypto.createPublicKey({ key: Buffer.from(theirPub, 'base64'), type: 'spki', format: 'der' });
    const shared = crypto.diffieHellman({ privateKey, publicKey });
    const salt = crypto.createHash('sha256').update(shared).update(joinerPub).update(hostPub).digest();
    crypto.scrypt(code, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key.toString('hex')),
    );
  });

/* ---------------- finding PCs on the network ---------------- */

interface FoundPc {
  id: string;
  name: string;
  host: string;
  port: number;
  pairing: boolean;
}

let responder: dgram.Socket | null = null;

/** answers PCs that are looking for this one */
export const startAnswering = (port: number, isPairing: () => boolean) => {
  if (responder) return;
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', (error) => {
    console.log('Sync: other PCs have to type this address', error);
    if (responder === socket) stopAnswering();
  });
  socket.on('message', (message, from) => {
    if (message.toString('utf8') !== QUESTION) return;
    const answer = { app: 'hoshi', id: deviceId(), name: os.hostname(), port, pairing: isPairing() };
    socket.send(JSON.stringify(answer), from.port, from.address, () => {});
  });
  socket.bind(DISCOVERY_PORT);
  responder = socket;
};

export const stopAnswering = () => {
  const socket = responder;
  responder = null;
  try {
    socket?.close();
  } catch {
    // already closed
  }
};

const broadcastAddresses = () => {
  const result = new Set<string>(['255.255.255.255']);
  Object.values(os.networkInterfaces()).forEach((list) =>
    (list ?? []).forEach((info) => {
      if (info.family !== 'IPv4' || info.internal) return;
      const mask = info.netmask.split('.').map(Number);
      result.add(info.address.split('.').map((part, i) => (Number(part) & mask[i]) | (~mask[i] & 255)).join('.'));
    }),
  );
  return [...result];
};

/** every Hoshi that answers; done says when there's no need to wait for more */
const findPcs = (done: (pc: FoundPc) => boolean = () => false, wait = 2000) =>
  new Promise<FoundPc[]>((resolve) => {
    const found = new Map<string, FoundPc>();
    const socket = dgram.createSocket('udp4');
    const timers: NodeJS.Timeout[] = [];
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      timers.forEach(clearTimeout);
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve([...found.values()]);
    };
    socket.on('error', finish);
    socket.on('message', (message, from) => {
      try {
        const data = JSON.parse(message.toString('utf8'));
        if (data?.app !== 'hoshi' || typeof data.id !== 'string' || data.id === deviceId()) return;
        const port = Number(data.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535 || found.has(data.id)) return;
        const pc = {
          id: data.id,
          name: String(data.name ?? 'PC').slice(0, 60),
          host: from.address,
          port,
          pairing: data.pairing === true,
        };
        found.set(pc.id, pc);
        if (done(pc)) finish();
      } catch {
        // not ours
      }
    });
    socket.bind(0, () => {
      socket.setBroadcast(true);
      const ask = () =>
        broadcastAddresses().forEach((address) => socket.send(QUESTION, DISCOVERY_PORT, address, () => {}));
      ask();
      timers.push(setTimeout(ask, 500), setTimeout(finish, wait));
    });
  });

/* ---------------- the PC that joins ---------------- */

class AnswerError extends Error {}

const post = (host: string, port: number, path: string, body: unknown, headers = {}, timeout = 60000) =>
  new Promise<any>((resolve, reject) => {
    const text = JSON.stringify(body);
    const req = http.request(
      {
        host,
        port,
        path,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          let data: any = {};
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            // no message, the status says enough
          }
          if (res.statusCode === 200) resolve(data);
          else if (res.statusCode === 404)
            reject(new AnswerError('Update Hoshi on the other PC first: its version cannot pair with PCs yet.'));
          else reject(new AnswerError(String(data?.error ?? `The other PC answered ${res.statusCode}.`)));
        });
      },
    );
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(text);
  });

export const syncHosts = (): SyncHost[] => (STORE.get(HOSTS_KEY, []) as SyncHost[]) ?? [];
const saveHosts = (list: SyncHost[]) => STORE.set(HOSTS_KEY, list);
export const updateHost = (id: string, change: Partial<SyncHost>) =>
  saveHosts(syncHosts().map((pc) => (pc.id === id ? { ...pc, ...change } : pc)));

const joinOne = async (host: string, port: number, code: string) => {
  const mine = newExchange();
  const { exchange, pub } = await post(host, port, '/pc/hello', { pub: mine.pub }, {}, 8000);
  const key = await agreeKey(mine.privateKey, pub, code, mine.pub, pub);
  const answer = await post(host, port, '/pc/pair', { exchange, proof: clientProof(key), id: deviceId(), device: os.hostname() }, {}, 15000);
  // it has to know the code too, not just accept ours
  if (answer.proof !== hostProof(key)) throw new AnswerError('That PC could not prove it knows the code.');
  const info = unseal(key, answer.box, 'paired');
  if (info.id === deviceId()) throw new AnswerError('That is the code of this PC. Type it on the other one.');
  const pc: SyncHost = { id: info.id, name: info.name, host, port, key, pairedAt: Date.now() };
  saveHosts([...syncHosts().filter((other) => other.id !== pc.id), pc]);
  return { id: pc.id, name: pc.name, signedIn: info.signedIn === true, now: Number(info.now) || 0 };
};

export const joinPc = async (code: string, address: string, defaultPort: number) => {
  const digits = code.replace(/\D/g, '');
  if (digits.length !== 6) throw new Error('The code is 6 digits.');
  let targets: { host: string; port: number }[];
  if (address.trim()) {
    const match = /^([^:\s/]+)(?::(\d{1,5}))?$/.exec(address.trim());
    if (!match) throw new Error('Type the address the other PC shows, like 192.168.0.10:47821.');
    targets = [{ host: match[1], port: Number(match[2] ?? defaultPort) }];
  } else {
    targets = (await findPcs()).filter((pc) => pc.pairing);
    if (!targets.length)
      throw new Error(
        "Couldn't find a PC that's showing a code. Check that both are on the same network, or type the address it shows.",
      );
  }
  let failure: any;
  for (const { host, port } of targets) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await joinOne(host, port, digits);
    } catch (error) {
      failure = error;
    }
  }
  if (failure instanceof AnswerError) throw failure;
  throw new Error("Couldn't reach the other PC. Allow Hoshi on private networks in its Windows firewall.");
};

const request = async (pc: SyncHost, path: string, value: unknown) => {
  const box = seal(pc.key, value, path);
  const answer = await post(pc.host, pc.port, path, box, { 'X-Hoshi-Device': keyId(pc.key) });
  // only the answer to this very request fits
  return unseal(pc.key, answer, `${path} ${box.iv}`);
};

export const syncWithPc = async (id: string, payload: unknown) => {
  const pc = syncHosts().find((other) => other.id === id);
  if (!pc) throw new Error('Not paired with that PC.');
  try {
    return await request(pc, '/pc/sync', payload);
  } catch (error) {
    if (error instanceof AnswerError) throw error;
    // its address may have changed since
    const found = (await findPcs((other) => other.id === id)).find((other) => other.id === id);
    if (!found) throw new Error(`Couldn't reach ${pc.name}. Is Hoshi open on it, on the same network?`);
    const moved = { ...pc, host: found.host, port: found.port };
    const answer = await request(moved, '/pc/sync', payload);
    updateHost(id, { host: found.host, port: found.port });
    return answer;
  }
};

export const leavePc = async (id: string) => {
  const pc = syncHosts().find((other) => other.id === id);
  if (!pc) return;
  saveHosts(syncHosts().filter((other) => other.id !== id));
  await request(pc, '/pc/leave', {}).catch(() => {}); // it's off: its list keeps the old entry
};
