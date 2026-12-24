import { app } from 'electron';
import crypto from 'crypto';
import dgram from 'dgram';
import fs from 'fs';
import http from 'http';
import path from 'path';

/**
 * "Get the Android app": the installer carries the APK, and the sync server
 * hands it to a phone that scanned the QR code in Settings. The address holds
 * a random key and only works while that QR code is open.
 */

const LASTS = 30 * 60 * 1000;
let offer: { key: string; until: number } | null = null;

const apkPath = () =>
  process.env.HOSHI_APK ||
  (app.isPackaged
    ? path.join(process.resourcesPath, 'android', 'Hoshi.apk')
    : path.join(__dirname, '../../../android/android/app/build/outputs/apk/debug/app-debug.apk'));

export const hasAndroidApp = () => fs.existsSync(apkPath());
export const isOffering = () => !!offer && Date.now() < offer.until;

export const startOffer = () => {
  offer = { key: crypto.randomBytes(8).toString('hex'), until: Date.now() + LASTS };
  return offer;
};
export const stopOffer = () => {
  offer = null;
};

/** the address this PC uses to reach the internet, so virtual adapters don't come first (sends nothing) */
export const mainAddress = () =>
  new Promise<string>((resolve) => {
    const socket = dgram.createSocket('udp4');
    const done = (address: string) => {
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(address);
    };
    socket.once('error', () => done(''));
    try {
      socket.connect(53, '1.1.1.1', () => {
        try {
          done(socket.address().address);
        } catch {
          done('');
        }
      });
    } catch {
      done('');
    }
  });

const page = (body: string) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hoshi for Android</title><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#1a1d25;color:#e8eaf0;font:16px/1.6 system-ui,sans-serif}
main{max-width:380px;padding:28px}h1{margin:0 0 4px;font-size:1.7rem}p{margin:0 0 18px;color:#aab0bf}
a{display:block;padding:16px;border-radius:14px;background:#14a89a;color:#fff;font-weight:600;font-size:1.1rem;text-align:center;text-decoration:none}
ol{margin:24px 0 0;padding-left:20px;color:#aab0bf}li{margin-bottom:10px}b{color:#e8eaf0}</style></head><body><main>${body}</main></body></html>`;

const sendPage = (res: http.ServerResponse, code: number, body: string) => {
  const text = page(body);
  res.writeHead(code, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
};

const sendApk = (req: http.IncomingMessage, res: http.ServerResponse) => {
  const { size } = fs.statSync(apkPath());
  const headers: http.OutgoingHttpHeaders = {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Disposition': 'attachment; filename="Hoshi.apk"',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  // phones continue a broken download from where it stopped
  const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` });
    res.end();
    return;
  }
  headers['Content-Length'] = end - start + 1;
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const file = fs.createReadStream(apkPath(), { start, end });
  file.on('error', () => res.destroy());
  res.on('close', () => file.destroy());
  file.pipe(res);
};

/** answers /app/... requests; false when the request is for something else */
export const handleAppDownload = (req: http.IncomingMessage, res: http.ServerResponse) => {
  const url = (req.url ?? '').split('?')[0];
  if (!url.startsWith('/app/') || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  const [, , key, file] = url.split('/');
  if (!isOffering() || key !== offer?.key || !hasAndroidApp()) {
    sendPage(res, 410, '<h1>This link has closed</h1><p>On your PC, open Hoshi &gt; Settings &gt; Account &amp; Sync &gt; Get the Android app, and scan the new code.</p>');
    return true;
  }
  if (file === 'Hoshi.apk') {
    sendApk(req, res);
    return true;
  }
  const size = Math.round(fs.statSync(apkPath()).size / 1e6);
  sendPage(
    res,
    200,
    `<h1>Hoshi for Android</h1><p>Straight from your PC, ${size} MB. Android phones only.</p>
<a href="/app/${key}/Hoshi.apk">Download</a>
<ol><li>If your browser warns about the file, choose <b>Download anyway</b> or <b>Keep</b>.</li>
<li>Open the finished download. The first time, Android asks you to <b>allow installs from your browser</b>.</li>
<li>Tap <b>Install</b>. Already have Hoshi? It updates and keeps your data.</li>
<li>To link it to your PC, choose <b>Pair a phone</b> on the PC.</li></ol>`,
  );
  return true;
};
