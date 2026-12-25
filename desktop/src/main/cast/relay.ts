import crypto from 'crypto';
import http from 'http';
import { Readable } from 'stream';

import { readAll, WebResponse } from '../webRequest';

/**
 * Hands the video to the TV. A TV can't send the Referer and other headers
 * many streams need, can't reach the torrent engine on 127.0.0.1 and can't
 * unscramble some sources, so it asks this server, which asks the source.
 *
 * It listens only on the address the TV is reached through, only while
 * casting, and only answers addresses that start with this session's key.
 */

export type Open = (url: string, headers: Record<string, string>) => Promise<WebResponse>;

export interface RelayMedia {
  url: string;
  isM3U8: boolean;
  /** segments XOR-ed with one byte (modules/xorLoader.ts) */
  xorSegments?: boolean;
  wantDub?: boolean;
}

const encode = (url: string) => Buffer.from(url).toString('base64url');
const decode = (text: string) => Buffer.from(text, 'base64url').toString('utf8');

const isLocal = (url: string) => /^http:\/\/127\.0\.0\.1:/.test(url);

/** the audio track to start with, by language, like the player on the PC picks it */
const preferAudio = (lines: string[], wantDub: boolean) => {
  const audio = lines.filter((l) => /^#EXT-X-MEDIA:.*TYPE=AUDIO/.test(l));
  const wanted = audio.filter((l) =>
    wantDub ? /LANGUAGE="en|NAME="[^"]*english/i.test(l) : /LANGUAGE="(ja|jpn)|NAME="[^"]*(japanese|native)/i.test(l),
  );
  if (audio.length < 2 || !wanted.length || wanted.length === audio.length) return lines;
  return lines.map((line) => {
    if (!audio.includes(line)) return line;
    const value = wanted.includes(line) ? 'YES' : 'NO';
    const plain = line.replace(/,(DEFAULT|AUTOSELECT)=(YES|NO)/g, '');
    return `${plain},DEFAULT=${value},AUTOSELECT=${value}`;
  });
};

/** points every address in an HLS playlist at the relay */
export const rewritePlaylist = (
  text: string,
  base: string,
  link: (url: string, kind: 'playlist' | 'segment') => string,
  wantDub = false,
) => {
  const absolute = (uri: string, kind: 'playlist' | 'segment') => {
    if (/^data:/i.test(uri)) return uri;
    return link(new URL(uri, base).href, kind);
  };
  let variant = false;
  return preferAudio(text.split(/\r?\n/), wantDub)
    .filter((line) => !line.startsWith('#EXT-X-I-FRAME-STREAM-INF')) // scrubbing thumbnails
    .map((line) => {
      if (!line.trim()) return line;
      if (line.startsWith('#')) {
        if (line.startsWith('#EXT-X-STREAM-INF')) variant = true;
        const kind = line.startsWith('#EXT-X-MEDIA:') ? 'playlist' : 'segment';
        return line.replace(/URI="([^"]+)"/g, (_all, uri) => `URI="${absolute(uri, kind)}"`);
      }
      const kind = variant ? 'playlist' : 'segment';
      variant = false;
      return absolute(line.trim(), kind);
    })
    .join('\n');
};

/** undoes the scrambling; TS packets start with 0x47 every 188 bytes */
export const unscramble = (bytes: Buffer) => {
  if (bytes.length <= 188) return bytes;
  const key = bytes[0] ^ 0x47;
  if (key !== 0 && (bytes[188] ^ key) === 0x47) for (let i = 0; i < bytes.length; i++) bytes[i] ^= key;
  return bytes;
};

const typeOf = (url: string, given: string | null) => {
  const type = (given ?? '').split(';')[0].trim().toLowerCase();
  if (type.startsWith('video/') || type.startsWith('audio/')) return type;
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.mkv')) return 'video/x-matroska';
  if (path.endsWith('.webm')) return 'video/webm';
  return 'video/mp4';
};

export class CastRelay {
  private openWeb: Open;
  private server: http.Server | null = null;
  private base = '';
  private key = crypto.randomBytes(16).toString('hex');
  private media: RelayMedia | null = null;
  private subtitles = new Map<string, string>();

  constructor(open: Open) {
    this.openWeb = open;
  }

  start(address: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.answer(req, res).catch((error) => {
          console.log('Cast relay:', error?.message ?? error);
          if (!res.headersSent) res.writeHead(502, { 'Access-Control-Allow-Origin': '*' });
          res.end();
        });
      });
      server.once('error', reject);
      server.listen(0, address, () => {
        this.server = server;
        this.base = `http://${address}:${(server.address() as any).port}/${this.key}`;
        resolve();
      });
    });
  }

  stop() {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
    this.subtitles.clear();
  }

  private link = (url: string, kind: 'playlist' | 'segment') =>
    `${this.base}/${kind === 'playlist' ? 'p' : 's'}/${encode(url)}${kind === 'playlist' ? '.m3u8' : ''}`;

  /** the address and type to give the TV */
  async share(media: RelayMedia): Promise<{ url: string; contentType: string; fmp4: boolean }> {
    this.media = media;
    if (!media.isM3U8) {
      const response = await this.open(media.url, { Range: 'bytes=0-1' });
      response.cancel();
      if (response.status >= 400) throw new Error(`The source refused the video (HTTP ${response.status})`);
      return { url: `${this.base}/v/${encode(media.url)}`, contentType: typeOf(media.url, response.headers.get('content-type')), fmp4: false };
    }
    // TVs want to be told whether segments are MP4 or TS
    let fmp4 = false;
    let url = media.url;
    for (let depth = 0; depth < 2; depth++) {
      // eslint-disable-next-line no-await-in-loop
      const { text, finalUrl } = await this.playlist(url);
      if (/#EXT-X-MAP:/.test(text)) fmp4 = true;
      const first = text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'));
      if (!/#EXT-X-STREAM-INF/.test(text) || !first) break;
      url = new URL(first.trim(), finalUrl).href;
    }
    return { url: this.link(media.url, 'playlist'), contentType: 'application/x-mpegURL', fmp4 };
  }

  shareSubtitles(vtt: string) {
    const id = crypto.randomBytes(6).toString('hex');
    this.subtitles.clear(); // one track at a time
    this.subtitles.set(id, vtt);
    return `${this.base}/t/${id}.vtt`;
  }

  private async open(url: string, headers: Record<string, string>): Promise<WebResponse> {
    if (!/^https?:\/\//i.test(url)) throw new Error('not a web address');
    // the torrent engine: Chromium's cache would only get in the way
    if (isLocal(url)) {
      const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
        http.get(url, { headers }, resolve).once('error', reject);
      });
      res.on('error', () => {}); // a cancelled download, or handled by whoever reads it
      const out = new Headers();
      Object.entries(res.headers).forEach(([k, v]) => v !== undefined && out.set(k, String(v)));
      return { status: res.statusCode ?? 502, headers: out, stream: res as Readable, finalUrl: url, cancel: () => void res.destroy() };
    }
    return this.openWeb(url, headers);
  }

  private async playlist(url: string) {
    const response = await this.open(url, {});
    const body = await readAll(response.stream);
    if (response.status >= 400) throw new Error(`The source refused the video (HTTP ${response.status})`);
    return { text: body.toString('utf8'), finalUrl: response.finalUrl };
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Range, Content-Type, Accept-Encoding',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    };
    const [, key, kind, name] = (req.url ?? '').split('?')[0].split('/');
    if (key !== this.key || !name || !this.media) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors).end();
      return;
    }
    const sendText = (text: string, type: string) => {
      const body = Buffer.from(text);
      res.writeHead(200, { ...cors, 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
    };

    if (kind === 't') {
      const vtt = this.subtitles.get(name.replace(/\.vtt$/, ''));
      if (vtt === undefined) res.writeHead(404, cors).end();
      else sendText(vtt, 'text/vtt; charset=utf-8');
      return;
    }
    if (kind === 'p') {
      const { text, finalUrl } = await this.playlist(decode(name.replace(/\.m3u8$/, '')));
      sendText(rewritePlaylist(text, finalUrl, this.link, this.media.wantDub), 'application/x-mpegURL');
      return;
    }

    const url = decode(name);
    const headers: Record<string, string> = {};
    if (req.headers.range) headers.Range = String(req.headers.range);
    const response = await this.open(url, headers);
    res.on('close', () => response.cancel());
    const out: Record<string, string> = { ...cors, 'Cache-Control': 'no-store' };
    const copy = (header: string) => {
      const value = response.headers.get(header);
      if (value) out[header] = value;
    };

    if (kind === 's') {
      if (this.media.xorSegments && !req.headers.range) {
        const body = unscramble(await readAll(response.stream));
        res.writeHead(response.status, { ...out, 'Content-Type': 'video/mp2t', 'Content-Length': body.length }).end(body);
        return;
      }
      copy('content-type');
      // segments passed off as pictures or text to get past filters
      if (!/^(video|audio)\//i.test(out['content-type'] ?? '')) out['content-type'] = 'application/octet-stream';
    } else {
      out['content-type'] = typeOf(url, response.headers.get('content-type'));
      out['accept-ranges'] = 'bytes';
    }
    // the length is only right if the body wasn't packed on the way here
    if (!response.headers.get('content-encoding')) copy('content-length');
    copy('content-range');
    res.writeHead(response.status, out);
    if (req.method === 'HEAD') {
      response.cancel();
      res.end();
      return;
    }
    response.stream.on('error', () => res.destroy());
    response.stream.pipe(res);
  }
}
