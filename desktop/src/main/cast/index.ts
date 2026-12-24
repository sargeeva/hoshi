import { app, BrowserWindow, ipcMain, powerSaveBlocker } from 'electron';

import { openUrl } from '../webRequest';
import { CastDevice, findCastDevices } from './discovery';
import { CastSession, MediaState } from './protocol';
import { CastRelay, RelayMedia } from './relay';

/**
 * Casting to a Chromecast / Google TV: the player's cast button
 * (renderer/components/player/castVideo.ts) drives this over IPC.
 */

export interface CastLoad {
  /** counts up per video; events about older ones are ignored */
  id: number;
  media: RelayMedia;
  title: string;
  subtitle: string;
  image?: string;
  startAt: number;
  autoplay: boolean;
  rate: number;
  track?: { vtt: string; name: string; lang: string } | null;
}

// Tests: only this pretend device exists, the network is never searched
const TEST_DEVICE = process.env.HOSHI_CAST_TEST;

const devices = new Map<string, CastDevice>();
let session: CastSession | null = null;
let relay: CastRelay | null = null;
let loadId = 0;
let attempt = 0;
let awake: number | null = null;

export const initCast = (
  getWindow: () => BrowserWindow | null,
  headersFor: (url: string) => Record<string, string> | undefined,
) => {
  const emit = (event: string, data: object) => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send('cast', event, data);
  };

  const cleanUp = () => {
    session = null;
    relay?.stop();
    relay = null;
    if (awake !== null) powerSaveBlocker.stop(awake);
    awake = null;
  };

  const stop = async () => {
    attempt += 1;
    const old = session;
    cleanUp();
    await old?.stop();
  };

  ipcMain.handle('cast-find', async () => {
    const found = (device: CastDevice) => {
      devices.set(device.id, device);
      emit('device', { id: device.id, name: device.name, model: device.model });
    };
    if (TEST_DEVICE) {
      const [host, port] = TEST_DEVICE.split(':');
      devices.clear();
      found({ id: 'test', name: 'Test TV', model: 'Stand-in', host, port: Number(port) });
      return;
    }
    await findCastDevices(found);
  });

  ipcMain.handle('cast-connect', async (_event, id: string) => {
    const device = devices.get(id);
    if (!device) throw new Error('This TV is no longer in the list');
    await stop();
    const mine = attempt;
    const opened = await CastSession.open(device.host, device.port, {
      onMedia: (state: MediaState) => mine === attempt && emit('media', { ...state, loadId }),
      onVolume: (level, muted) => mine === attempt && emit('volume', { level, muted }),
      onClosed: (reason) => {
        if (mine !== attempt) return;
        cleanUp();
        emit('closed', { reason });
      },
    });
    if (mine !== attempt) {
      await opened.stop();
      throw new Error('cancelled');
    }
    session = opened;
    // the same per-site headers the player's own requests get (main.ts)
    relay = new CastRelay((url, headers) => openUrl(url, { ...(headersFor(url) ?? {}), ...headers }));
    try {
      await relay.start(opened.localAddress);
    } catch (error) {
      await stop();
      throw error;
    }
    // the computer must not doze off while it feeds the TV
    awake = powerSaveBlocker.start('prevent-app-suspension');
  });

  ipcMain.handle('cast-load', async (_event, load: CastLoad) => {
    if (!session || !relay) throw new Error('Not connected to the TV');
    const current = session;
    loadId = load.id;
    const shared = await relay.share(load.media);
    if (current !== session || loadId !== load.id) throw new Error('cancelled');
    const tracks = load.track
      ? [
          {
            trackId: 1,
            type: 'TEXT',
            subtype: 'SUBTITLES',
            trackContentId: relay.shareSubtitles(load.track.vtt),
            trackContentType: 'text/vtt',
            name: load.track.name,
            language: load.track.lang,
          },
        ]
      : [];
    await current.load(
      {
        contentId: shared.url,
        contentUrl: shared.url,
        contentType: shared.contentType,
        streamType: 'BUFFERED',
        ...(load.media.isM3U8
          ? { hlsSegmentFormat: shared.fmp4 ? 'fmp4' : 'ts', hlsVideoSegmentFormat: shared.fmp4 ? 'fmp4' : 'mpeg2_ts' }
          : {}),
        metadata: {
          metadataType: 0,
          title: load.title,
          subtitle: load.subtitle,
          images: load.image ? [{ url: load.image }] : [],
        },
        tracks,
        textTrackStyle: { backgroundColor: '#00000000', edgeType: 'OUTLINE', edgeColor: '#000000FF', fontScale: 1 },
      },
      { currentTime: load.startAt, autoplay: load.autoplay, activeTrackIds: tracks.map((t) => t.trackId) },
    );
    if (load.rate !== 1) current.media({ type: 'SET_PLAYBACK_RATE', playbackRate: load.rate }).catch(() => {});
  });

  ipcMain.handle('cast-command', async (_event, command: string, value?: any) => {
    if (!session) return;
    if (command === 'play') await session.media({ type: 'PLAY' });
    else if (command === 'pause') await session.media({ type: 'PAUSE' });
    else if (command === 'seek') await session.media({ type: 'SEEK', currentTime: Number(value) });
    else if (command === 'rate') await session.media({ type: 'SET_PLAYBACK_RATE', playbackRate: Number(value) });
    else if (command === 'subtitles') await session.media({ type: 'EDIT_TRACKS_INFO', activeTrackIds: value ? [1] : [] });
    else if (command === 'volume') await session.setVolume({ level: Math.max(0, Math.min(1, Number(value))) });
    else if (command === 'mute') await session.setVolume({ muted: !!value });
  });

  ipcMain.handle('cast-stop', stop);

  // don't leave the TV waiting for a computer that's gone
  let leaving = false;
  app.on('before-quit', (event) => {
    if (!session || leaving) return;
    leaving = true;
    event.preventDefault();
    stop().finally(() => app.quit());
  });
};
