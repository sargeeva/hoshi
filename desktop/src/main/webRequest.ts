import { net } from 'electron';
import { Readable } from 'stream';

export interface WebResponse {
  status: number;
  headers: Headers;
  stream: Readable;
  /** the address after redirects */
  finalUrl: string;
  cancel: () => void;
}

/**
 * GET through Chromium's network stack (same cookies and browser identity as
 * the player) with headers sent exactly as given. net.fetch won't do: it
 * refuses Origin, and refuses or trims Referer.
 */
export const openUrl = (url: string, headers: Record<string, string> = {}): Promise<WebResponse> =>
  new Promise((resolve, reject) => {
    const request = net.request({ url, useSessionCookies: true, referrerPolicy: 'unsafe-url' });
    Object.entries(headers).forEach(([name, value]) => request.setHeader(name, value));
    let finalUrl = url;
    const timer = setTimeout(() => {
      request.abort();
      reject(new Error('The source did not answer'));
    }, 30000);
    request.on('redirect', (_status, _method, to) => {
      finalUrl = to;
    });
    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.on('response', (response) => {
      clearTimeout(timer);
      const out = new Headers();
      Object.entries(response.headers).forEach(([name, value]) => out.set(name, String(value)));
      const stream = response as unknown as Readable;
      stream.on('error', () => {}); // a cancelled download, or handled by whoever reads it
      resolve({ status: response.statusCode, headers: out, stream, finalUrl, cancel: () => request.abort() });
    });
    request.end();
  });

/** the whole body */
export const readAll = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};
