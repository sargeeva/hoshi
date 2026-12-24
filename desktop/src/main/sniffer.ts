import fs from 'fs';
import path from 'path';
import { app, BrowserWindow, session } from 'electron';

/**
 * Embed -> native player. Loads an embedded player page in a hidden, muted
 * window and watches its network traffic for the actual video (an HLS
 * playlist or a long MP4). The site's own page does whatever decryption it
 * needs; we only take the final URL plus the headers it was requested with,
 * so Hoshi's own player can play it (progress, skip times, upscaling...).
 */

export interface SniffResult {
  url: string;
  isM3U8: boolean;
  /** headers the page sent with the stream request (Referer, Origin...) */
  headers: Record<string, string>;
  subtitles: { url: string; lang: string }[];
  /** every host the page fetched media from (playlist, segment CDNs) */
  mediaHosts: string[];
}

interface ActiveSniff {
  win: BrowserWindow;
  candidates: { url: string; isM3U8: boolean; headers: Record<string, string> }[];
  subtitles: Map<string, string>;
  mediaHosts: Set<string>;
  headersByUrl: Map<string, Record<string, string>>;
  finish: (result: SniffResult | null) => void;
}

const active = new Map<number, ActiveSniff>();
let current: ActiveSniff | null = null;

const AD_HOSTS =
  /(doubleclick|googlesyndication|googleads|adservice|adsystem|adnxs|popads|popcash|propeller|exoclick|juicyads|adsterra|imasdk|vast|histats|yandex)/i;

const KEEP_HEADERS = ['referer', 'origin', 'user-agent', 'cookie', 'authorization'];

const pickHeaders = (headers: Record<string, string>) => {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers))
    if (KEEP_HEADERS.includes(name.toLowerCase()) && name.toLowerCase() !== 'cookie')
      out[name] = String(value);
  return out;
};

const LANGUAGES: Record<string, string> = {
  en: 'English', eng: 'English', es: 'Spanish', spa: 'Spanish', pt: 'Portuguese', por: 'Portuguese',
  fr: 'French', fre: 'French', fra: 'French', de: 'German', ger: 'German', deu: 'German',
  it: 'Italian', ita: 'Italian', ru: 'Russian', rus: 'Russian', ar: 'Arabic', ara: 'Arabic',
  ja: 'Japanese', jpn: 'Japanese', id: 'Indonesian', ind: 'Indonesian', tr: 'Turkish', tur: 'Turkish',
  vi: 'Vietnamese', vie: 'Vietnamese', th: 'Thai', tha: 'Thai', pl: 'Polish', pol: 'Polish',
  hi: 'Hindi', hin: 'Hindi', ko: 'Korean', kor: 'Korean', zh: 'Chinese', chi: 'Chinese', zho: 'Chinese',
};

const subtitleLang = (url: string) => {
  const file = decodeURIComponent(url.split('?')[0].split('/').pop() ?? '');
  const name = file.replace(/\.(vtt|srt|ass)$/i, '');
  const code = name.toLowerCase().match(/^([a-z]{2,3})(?:[\s_-]*\d+)?$/)?.[1];
  if (code && LANGUAGES[code]) return LANGUAGES[code];
  return name.length > 1 && name.length < 40 && !/^[a-f0-9-]{16,}$/i.test(name)
    ? name.replace(/[_-]+/g, ' ')
    : 'Subtitles';
};

/** "Spanish", "Spanish" -> "Spanish", "Spanish 2" */
const uniqueLabels = (subs: { url: string; lang: string }[]) => {
  const seen = new Map<string, number>();
  return subs.map((s) => {
    const n = (seen.get(s.lang) ?? 0) + 1;
    seen.set(s.lang, n);
    return n > 1 ? { ...s, lang: `${s.lang} ${n}` } : s;
  });
};

/** called from main.ts' onBeforeSendHeaders with the final request headers */
export const sniffRequestHeaders = (
  webContentsId: number | undefined,
  url: string,
  headers: Record<string, string>,
) => {
  if (webContentsId === undefined) return;
  const sniff = active.get(webContentsId);
  if (!sniff) return;
  sniff.headersByUrl.set(url, headers);
  if (sniff.headersByUrl.size > 400) sniff.headersByUrl.clear();
};

/** called from main.ts' onResponseStarted: decides what the response is */
export const sniffResponse = (details: Electron.OnResponseStartedListenerDetails) => {
  const { webContentsId } = details;
  if (webContentsId === undefined) return;
  const sniff = active.get(webContentsId);
  if (!sniff || details.statusCode >= 400) return;

  let host = '';
  try {
    host = new URL(details.url).host;
  } catch {
    return;
  }
  if (AD_HOSTS.test(host)) return;

  const header = (name: string) => {
    const key = Object.keys(details.responseHeaders ?? {}).find((k) => k.toLowerCase() === name);
    return key ? String(details.responseHeaders![key][0] ?? '') : '';
  };
  const type = header('content-type').toLowerCase();
  const path = details.url.split('?')[0].toLowerCase();
  const headers = pickHeaders(sniff.headersByUrl.get(details.url) ?? {});

  const isPlaylist = /\.m3u8$/.test(path) || /mpegurl/.test(type);
  const isSegment = /\.(ts|m4s|aac|jpg|png|webp|html|js|txt)$/.test(path) && /video|octet|mp2t|image|text\/plain/.test(type);
  const isMp4 = /\.mp4$/.test(path) || type.startsWith('video/mp4');
  const isSub = /\.(vtt|srt|ass)$/.test(path) || /text\/vtt/.test(type);

  if (isPlaylist || isSegment || isMp4 || details.resourceType === 'media') sniff.mediaHosts.add(host);

  if (isSub) {
    if (!/thumb|sprite|preview|storyboard/i.test(details.url) && !sniff.subtitles.has(details.url))
      sniff.subtitles.set(details.url, subtitleLang(details.url));
    return;
  }
  if (isPlaylist) {
    sniff.candidates.push({ url: details.url, isM3U8: true, headers });
    return;
  }
  if (isMp4) {
    const length = Number(header('content-range').split('/')[1] || header('content-length') || 0);
    // short MP4s are usually ads / intros; real episodes are tens of MB
    if (length === 0 || length > 30 * 1024 * 1024)
      sniff.candidates.push({ url: details.url, isM3U8: false, headers });
  }
};

/** clicks / starts the page's player in every frame (most only fetch the
 *  stream after play is pressed) */
const PLAY_SCRIPT = `(() => {
  try {
    for (const v of document.querySelectorAll('video')) {
      v.muted = true;
      if (v.paused) v.play().catch(() => {});
    }
    const sel = [
      '.jw-icon-display', '.jw-display-icon-container', '.vjs-big-play-button',
      '.plyr__control--overlaid', '.art-control-play', '.art-state-play',
      '[aria-label="Play"]', '[aria-label="play"]', '.play-button', '.playbtn',
      '#play', '.btn-play', '.fp-play', '.dplayer-mobile-play', '.vds-play-button'
    ];
    for (const s of sel) {
      const el = document.querySelector(s);
      if (el && el.offsetParent !== null) { el.click(); break; }
    }
  } catch (e) {}
  return true;
})()`;

const SNIFF_TIMEOUT_MS = 20000;
/** after the first playlist, wait briefly for a better one (master / sub-dub) */
const SETTLE_MS = 1200;

export const sniffEmbed = (
  embedUrl: string,
  referer?: string,
  framed = false,
): Promise<SniffResult | null> => {
  current?.finish(null);
  if (!/^https?:\/\//.test(embedUrl)) return Promise.resolve(null);

  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 720,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        session: session.defaultSession,
      },
    });
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    let done = false;
    let settleTimer: NodeJS.Timeout | null = null;
    const id = win.webContents.id;

    const sniff: ActiveSniff = {
      win,
      candidates: [],
      subtitles: new Map(),
      mediaHosts: new Set(),
      headersByUrl: new Map(),
      finish: (result) => {
        if (done) return;
        done = true;
        clearInterval(playTimer);
        clearInterval(checkTimer);
        clearTimeout(limit);
        if (settleTimer) clearTimeout(settleTimer);
        active.delete(id);
        if (current === sniff) current = null;
        if (!win.isDestroyed()) win.destroy();
        resolve(result);
      },
    };
    active.set(id, sniff);
    current = sniff;

    const pick = (): SniffResult | null => {
      if (!sniff.candidates.length) return null;
      // a master playlist (has several qualities) beats a single-quality one
      const master = sniff.candidates.find((c) => c.isM3U8 && /master|playlist|index\.m3u8|\/hls\//i.test(c.url));
      const best = master ?? sniff.candidates.find((c) => c.isM3U8) ?? sniff.candidates[0];
      return {
        url: best.url,
        isM3U8: best.isM3U8,
        headers: best.headers,
        subtitles: uniqueLabels([...sniff.subtitles].map(([url, lang]) => ({ url, lang }))),
        mediaHosts: [...sniff.mediaHosts],
      };
    };

    const playTimer = setInterval(() => {
      if (win.isDestroyed()) return;
      for (const frame of win.webContents.mainFrame.framesInSubtree)
        frame.executeJavaScript(PLAY_SCRIPT).catch(() => {});
    }, 1000);

    const checkTimer = setInterval(() => {
      if (sniff.candidates.length && !settleTimer)
        settleTimer = setTimeout(() => sniff.finish(pick()), SETTLE_MS);
    }, 200);

    const limit = setTimeout(() => sniff.finish(pick()), SNIFF_TIMEOUT_MS);
    win.on('closed', () => sniff.finish(null));

    // opened as a top-level page, "coming from" the source's site (some
    // embeds check document.referrer when they aren't framed), or, for
    // players that only start inside a frame, inside a local
    // page like Hoshi's own player page
    const load = framed
      ? (() => {
          const attr = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
          const file = path.join(app.getPath('temp'), 'hoshi-sniff-frame.html');
          fs.writeFileSync(
            file,
            `<!doctype html><html><body style="margin:0;background:#000"><iframe src="${attr(embedUrl)}" style="border:0;width:100vw;height:100vh" allow="autoplay; fullscreen; encrypted-media"></iframe></body></html>`,
          );
          return win.loadFile(file);
        })()
      : win.loadURL(embedUrl, {
          userAgent: session.defaultSession.getUserAgent(),
          httpReferrer: referer,
        });
    load.catch(() => {
        /* sub-frame aborts etc.; the timeout decides */
      });
  });
};

export const cancelSniff = () => current?.finish(null);
