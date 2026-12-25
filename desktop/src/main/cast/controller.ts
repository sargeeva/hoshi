import { CastDevice, findCastDevices } from './discovery';
import { CastSession, MediaState } from './protocol';
import { CastRelay, Open, RelayMedia } from './relay';

/**
 * One cast session with a Chromecast / Google TV. Used by the PC (index.ts)
 * and by the phone's engine (Hoshi-Android/tools/engine/cast.ts), so nothing
 * from Electron may be used here.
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

export interface CastHost {
  emit: (event: string, data: object) => void;
  /** fetches from the web, with the headers the player's own requests get */
  open: Open;
  /** this machine must not doze off while it feeds the TV */
  keepAwake?: (on: boolean) => void;
  /** tests: only this pretend device exists, the network is never searched */
  testDevice?: string;
}

export const createCast = ({ emit, open, keepAwake, testDevice }: CastHost) => {
  const devices = new Map<string, CastDevice>();
  let session: CastSession | null = null;
  let relay: CastRelay | null = null;
  let loadId = 0;
  let attempt = 0;

  const cleanUp = () => {
    session = null;
    relay?.stop();
    relay = null;
    keepAwake?.(false);
  };

  const stop = async () => {
    attempt += 1;
    const old = session;
    cleanUp();
    await old?.stop();
  };

  const find = async () => {
    const found = (device: CastDevice) => {
      devices.set(device.id, device);
      emit('device', { id: device.id, name: device.name, model: device.model });
    };
    if (testDevice) {
      const [host, port] = testDevice.split(':');
      devices.clear();
      found({ id: 'test', name: 'Test TV', model: 'Stand-in', host, port: Number(port) });
      return;
    }
    await findCastDevices(found);
  };

  const connect = async (id: string) => {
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
    relay = new CastRelay(open);
    try {
      await relay.start(opened.localAddress);
    } catch (error) {
      await stop();
      throw error;
    }
    keepAwake?.(true);
  };

  const load = async (item: CastLoad) => {
    if (!session || !relay) throw new Error('Not connected to the TV');
    const current = session;
    loadId = item.id;
    const shared = await relay.share(item.media);
    if (current !== session || loadId !== item.id) throw new Error('cancelled');
    const tracks = item.track
      ? [
          {
            trackId: 1,
            type: 'TEXT',
            subtype: 'SUBTITLES',
            trackContentId: relay.shareSubtitles(item.track.vtt),
            trackContentType: 'text/vtt',
            name: item.track.name,
            language: item.track.lang,
          },
        ]
      : [];
    await current.load(
      {
        contentId: shared.url,
        contentUrl: shared.url,
        contentType: shared.contentType,
        streamType: 'BUFFERED',
        ...(item.media.isM3U8
          ? { hlsSegmentFormat: shared.fmp4 ? 'fmp4' : 'ts', hlsVideoSegmentFormat: shared.fmp4 ? 'fmp4' : 'mpeg2_ts' }
          : {}),
        metadata: {
          metadataType: 0,
          title: item.title,
          subtitle: item.subtitle,
          images: item.image ? [{ url: item.image }] : [],
        },
        tracks,
        textTrackStyle: { backgroundColor: '#00000000', edgeType: 'OUTLINE', edgeColor: '#000000FF', fontScale: 1 },
      },
      { currentTime: item.startAt, autoplay: item.autoplay, activeTrackIds: tracks.map((t) => t.trackId) },
    );
    if (item.rate !== 1) current.media({ type: 'SET_PLAYBACK_RATE', playbackRate: item.rate }).catch(() => {});
  };

  const command = async (name: string, value?: any) => {
    if (!session) return;
    if (name === 'play') await session.media({ type: 'PLAY' });
    else if (name === 'pause') await session.media({ type: 'PAUSE' });
    else if (name === 'seek') await session.media({ type: 'SEEK', currentTime: Number(value) });
    else if (name === 'rate') await session.media({ type: 'SET_PLAYBACK_RATE', playbackRate: Number(value) });
    else if (name === 'subtitles') await session.media({ type: 'EDIT_TRACKS_INFO', activeTrackIds: value ? [1] : [] });
    else if (name === 'volume') await session.setVolume({ level: Math.max(0, Math.min(1, Number(value))) });
    else if (name === 'mute') await session.setVolume({ muted: !!value });
  };

  return { find, connect, load, command, stop, isCasting: () => session !== null };
};
