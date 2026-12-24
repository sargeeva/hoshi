import { registerPlugin } from '@capacitor/core';

/**
 * Networking on Android.
 *
 * The desktop app's main process adds Referer / Origin headers and lifts
 * CORS for every request. Here a small proxy inside the app does that job
 * (HoshiProxy.java): every outside request from the page is sent to
 * http://127.0.0.1:<port>/<scheme>/<host>/<path>, and the proxy forwards it
 * with the headers registered for that host. Playlists are rewritten so
 * their segments go through the proxy too.
 */

interface HoshiProxyPlugin {
  start(): Promise<{ port: number }>;
  setHostHeaders(options: { host: string; headers: Record<string, string> }): Promise<void>;
  setImmersive(options: { on: boolean }): Promise<void>;
  waitForLogin(options: { port: number; path: string }): Promise<{ code: string }>;
  findPcs(): Promise<{ answers: { host: string; text: string }[] }>;
  copyImage(options: { data: string }): Promise<void>;
  checkPermissions(): Promise<{ localNetwork: string }>;
  requestPermissions(options: { permissions: string[] }): Promise<{ localNetwork: string }>;
}

export const HoshiProxy = registerPlugin<HoshiProxyPlugin>('HoshiProxy');

let port = 0;
const PROXY_HOST = '127.0.0.1';

export const isProxyReady = () => port > 0;

const isOutside = (url: string) =>
  /^https?:\/\//i.test(url) &&
  !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(url) &&
  !url.startsWith(`http://${PROXY_HOST}:${port}/`) &&
  !url.startsWith(window.location.origin);

/** the proxy address for an outside URL (unchanged if the proxy isn't running) */
export const proxyUrl = (url: string): string => {
  if (!port || typeof url !== 'string' || !isOutside(url)) return url;
  const match = url.match(/^(https?):\/\/(.*)$/i);
  if (!match) return url;
  return `http://${PROXY_HOST}:${port}/${match[1].toLowerCase()}/${match[2]}`;
};

/** the original URL behind a proxy address */
export const unproxyUrl = (url: string): string => {
  const prefix = `http://${PROXY_HOST}:${port}/`;
  if (!port || !url.startsWith(prefix)) return url;
  const rest = url.slice(prefix.length);
  const slash = rest.indexOf('/');
  return `${rest.slice(0, slash)}://${rest.slice(slash + 1)}`;
};

/** headers the proxy adds for a host (".example.com" = every subdomain too) */
export const setHostHeaders = async (host: string, headers: Record<string, string>) => {
  try {
    await HoshiProxy.setHostHeaders({ host, headers });
  } catch (error) {
    console.log('setHostHeaders failed', error);
  }
};

/** sends every outside XHR / fetch from the page through the proxy */
const patchRequests = () => {
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function patchedOpen(this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
    return (open as any).call(this, method, proxyUrl(String(url)), ...rest);
  } as any;

  // the browser refuses these; the proxy adds them per host instead
  const setRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function patchedHeader(this: XMLHttpRequest, name: string, value: string) {
    if (/^(referer|origin|user-agent|cookie|host)$/i.test(name)) return;
    setRequestHeader.call(this, name, value);
  };

  const originalFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' || input instanceof URL) return originalFetch(proxyUrl(String(input)), init);
    if (input instanceof Request && isOutside(input.url))
      return originalFetch(new Request(proxyUrl(input.url), input), init);
    return originalFetch(input, init);
  };
};

export const startNetworking = async () => {
  try {
    const result = await HoshiProxy.start();
    port = result.port;
    // for code that can't use the patched fetch (torrent extension workers)
    (window as any).__hoshiProxyBase = `http://${PROXY_HOST}:${port}/`;
    patchRequests();
    console.log(`Hoshi proxy on port ${port}`);
  } catch (error) {
    // in a desktop browser (vite dev) there is no proxy: requests go direct
    console.log('Proxy not available, requests go direct', error);
  }
};

/**
 * Android 17+ asks before an app may reach other devices on the Wi-Fi
 * (here: Hoshi on the PC). ask = show the system prompt if needed.
 */
export const hasLocalNetworkAccess = async (ask: boolean) => {
  try {
    let state = (await HoshiProxy.checkPermissions()).localNetwork;
    if (state !== 'granted' && ask) state = (await HoshiProxy.requestPermissions({ permissions: ['localNetwork'] })).localNetwork;
    return state === 'granted';
  } catch {
    return true; // older Android: no such permission
  }
};

/** PCs on the network that are showing a pairing code right now */
export const findPairingPcs = async () => {
  const { answers } = await HoshiProxy.findPcs();
  const pcs = new Map<string, { host: string; port: number; name: string }>();
  answers.forEach(({ host, text }) => {
    try {
      const data = JSON.parse(text);
      const port = Number(data?.port);
      if (data?.app !== 'hoshi' || data.pairing !== true || !Number.isInteger(port) || port < 1 || port > 65535) return;
      // a PC on both cable and Wi-Fi answers twice
      if (!pcs.has(String(data.id))) pcs.set(String(data.id), { host, port, name: String(data.name ?? 'PC').slice(0, 60) });
    } catch {
      // not ours
    }
  });
  return [...pcs.values()];
};

/** hides the status / navigation bars (player open) or brings them back */
export const setImmersive = (on: boolean) => HoshiProxy.setImmersive({ on }).catch(() => {});
