import { ipcRenderer } from 'electron';
import QRCode from 'qrcode';
import React, { useEffect, useState } from 'react';

import { stampSettings } from '../../modules/sync';
import { getJoinedPcs, JoinedPc, joinPc, leavePc, PC_SYNC_EVENT, plainError, syncWithPc } from '../pcSync';

const FirewallHint = () =>
  (process as any).platform === 'win32' ? (
    <>
      If Windows asks whether Hoshi may use the network, allow it on <b>private</b> networks.
    </>
  ) : (
    <>If the phone can&apos;t reach this PC, check that your firewall lets Hoshi through.</>
  );

/**
 * Settings > Account & Sync: pair the Android app or another PC with this
 * one. "Pair a device" shows a code: the phone scans it, another PC types it
 * in ("Enter a code"). After that they sync your list, watch history,
 * ratings, settings and AniList sign-in while on the same network.
 * "Get the Android app" shows a QR code that downloads the app from this PC.
 */

interface Device {
  id: string;
  name: string;
  kind?: 'pc';
  pairedAt: number;
  lastSync?: number;
}

interface Pairing {
  code: string;
  port: number;
  addresses: string[];
  until: number;
}

const PhoneSyncSection: React.FC = () => {
  const [devices, setDevices] = useState<Device[]>([]);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [qr, setQr] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [offer, setOffer] = useState<{ urls: string[]; until: number } | null>(null);
  const [offerIndex, setOfferIndex] = useState<number>(0);
  const [offerQr, setOfferQr] = useState<string>('');
  // PCs this one joined, and the form to join one
  const [joined, setJoined] = useState<JoinedPc[]>([]);
  const [entering, setEntering] = useState<boolean>(false);
  const [code, setCode] = useState<string>('');
  const [address, setAddress] = useState<string>('');
  const [busy, setBusy] = useState<string>('');
  const [message, setMessage] = useState<string>('');
  const offerUrl = offer?.urls[offerIndex] ?? '';

  const refresh = () =>
    ipcRenderer.invoke('sync-devices').then((list: Device[]) => setDevices(list ?? []));

  const refreshJoined = () => getJoinedPcs().then(setJoined).catch(() => {});

  useEffect(() => {
    refresh();
    refreshJoined();
    const onChange = (_event: unknown, paired?: boolean) => {
      refresh();
      if (paired) setPairing(null);
    };
    window.addEventListener(PC_SYNC_EVENT, refreshJoined);
    ipcRenderer.on('sync-devices-changed', onChange);
    return () => {
      ipcRenderer.removeListener('sync-devices-changed', onChange);
      window.removeEventListener(PC_SYNC_EVENT, refreshJoined);
      ipcRenderer.invoke('sync-stop-pairing').catch(() => {});
      ipcRenderer.invoke('app-download-stop').catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!offerUrl) return undefined;
    let current = true;
    QRCode.toDataURL(offerUrl, { margin: 1, width: 220 })
      .then((image) => current && setOfferQr(image))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [offerUrl]);

  const stopOffer = () => {
    ipcRenderer.invoke('app-download-stop').catch(() => {});
    setOffer(null);
    setOfferQr('');
  };

  // the link closes by itself after a while
  useEffect(() => {
    if (!offer) return undefined;
    const timer = setTimeout(stopOffer, Math.max(0, offer.until - Date.now()));
    return () => clearTimeout(timer);
  }, [offer]);

  const startOffer = async () => {
    setError('');
    try {
      const result = await ipcRenderer.invoke('app-download-start');
      if (!result.urls.length) {
        ipcRenderer.invoke('app-download-stop').catch(() => {});
        setError('This PC is not on a network right now.');
        return;
      }
      if (pairing) stopPairing();
      setEntering(false);
      setOfferIndex(0);
      setOffer(result);
    } catch (e: any) {
      setError(String(e?.message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
    }
  };

  const startPairing = async () => {
    setError('');
    setMessage('');
    setEntering(false);
    if (offer) stopOffer();
    // settings changed up to now count as older than the pairing
    stampSettings();
    try {
      const result: Pairing = await ipcRenderer.invoke('sync-start-pairing');
      if (!result.addresses.length) {
        setError('This PC is not on a network right now.');
        return;
      }
      setPairing(result);
      const payload = JSON.stringify({
        app: 'hoshi-sync',
        hosts: result.addresses,
        port: result.port,
        code: result.code,
      });
      setQr(await QRCode.toDataURL(payload, { margin: 1, width: 220 }));
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  };

  const stopPairing = () => {
    ipcRenderer.invoke('sync-stop-pairing');
    setPairing(null);
  };

  const join = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    setMessage('');
    setBusy('join');
    try {
      const { name, summary } = await joinPc(code, address);
      setMessage(`Paired with ${name}. Synced: ${summary}.`);
      setEntering(false);
      setCode('');
      setAddress('');
    } catch (e: any) {
      setError(plainError(e));
    }
    refreshJoined();
    setBusy('');
  };

  const syncNow = async (pc: JoinedPc) => {
    setError('');
    setMessage('');
    setBusy(pc.id);
    await syncWithPc(pc.id).catch(() => {}); // its row says why
    setBusy('');
  };

  const leave = async (pc: JoinedPc) => {
    if (!window.confirm(`Stop syncing with ${pc.name}? Your list and sign-in stay on both PCs.`)) return;
    setBusy(pc.id);
    await leavePc(pc.id).catch((e) => setError(plainError(e)));
    setBusy('');
  };

  const remove = async (device: Device) => {
    if (!window.confirm(`Unpair ${device.name}? It will stop syncing with this PC.`)) return;
    await ipcRenderer.invoke('sync-remove-device', device.id);
    refresh();
  };

  return (
    <div className="custom-source-form">
      <p className="custom-sources-help" style={{ margin: 0 }}>
        <strong>Sync your phone and other PCs.</strong> Pair them once, and your
        list, watch history, ratings, settings, sources, torrent extensions and
        AniList sign-in stay the same on all of them while they&apos;re on the same
        network. Volume, sound output, upscaling, frame generation, HDR and
        download folders stay per device.
      </p>

      {devices.map((device) => (
        <div className="custom-source-actions" key={device.id} style={{ alignItems: 'center' }}>
          <span className="custom-sources-help" style={{ flex: 1 }}>
            {device.kind === 'pc' ? '💻' : '📱'} {device.name}, paired {new Date(device.pairedAt).toLocaleDateString()}
            {device.lastSync
              ? `, last synced ${new Date(device.lastSync).toLocaleString()}`
              : ', not synced yet'}
          </span>
          <button className="danger" onClick={() => remove(device)}>
            Unpair
          </button>
        </div>
      ))}

      {joined.map((pc) => (
        <div className="custom-source-actions" key={pc.id} style={{ alignItems: 'center' }}>
          <span className="custom-sources-help" style={{ flex: 1 }}>
            💻 {pc.name}, paired {new Date(pc.pairedAt).toLocaleDateString()}
            {pc.lastSync ? `, last synced ${new Date(pc.lastSync).toLocaleString()}` : ', not synced yet'}
            {pc.lastResult ? ` (${pc.lastResult})` : ''}
          </span>
          <button disabled={!!busy} onClick={() => syncNow(pc)}>
            {busy === pc.id ? 'Syncing…' : 'Sync now'}
          </button>
          <button className="danger" disabled={!!busy} onClick={() => leave(pc)}>
            Unpair
          </button>
        </div>
      ))}

      {offer && (
        <div className="app-download" style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
          {offerQr && (
            <img
              src={offerQr}
              alt="QR code to download the Android app"
              style={{ width: 180, height: 180, borderRadius: 10, background: '#fff' }}
            />
          )}
          <div className="custom-sources-help" style={{ lineHeight: 1.7, flex: '1 1 300px' }}>
            Scan this with your phone&apos;s <b>camera</b>, on the same Wi-Fi as this PC, then tap <b>Download</b>.
            <br />
            Or type this into the phone&apos;s browser: <b style={{ userSelect: 'text' }}>{offerUrl}</b>
            <br />
            Keep this open until the download starts. <FirewallHint />
            <div className="custom-source-actions" style={{ marginTop: 8 }}>
              <button onClick={startPairing}>Installed it? Pair the phone</button>
              {offer.urls.length > 1 && (
                <button onClick={() => setOfferIndex((offerIndex + 1) % offer.urls.length)}>
                  Page won&apos;t open? Try another address
                </button>
              )}
              <button onClick={stopOffer}>Close</button>
            </div>
          </div>
        </div>
      )}

      {offer ? null : !pairing ? (
        <div className="custom-source-actions">
          <button onClick={startPairing}>Pair a device</button>
          <button
            disabled={!!busy}
            onClick={() => {
              setError('');
              setMessage('');
              setEntering(!entering);
            }}
          >
            Enter a code
          </button>
          <button onClick={startOffer}>Get the Android app</button>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
          {qr && (
            <img
              src={qr}
              alt="Pairing QR code"
              style={{ width: 180, height: 180, borderRadius: 10, background: '#fff' }}
            />
          )}
          <div className="custom-sources-help" style={{ lineHeight: 1.7, flex: '1 1 300px' }}>
            Code: <b style={{ letterSpacing: 3, fontSize: '1.5em', userSelect: 'text' }}>{pairing.code}</b>
            <br />
            <b>Another PC:</b> in Hoshi there, Settings &gt; Account &amp; Sync &gt; <b>Enter a code</b>. It
            takes over the settings and AniList sign-in of this PC; lists and history are combined.
            <br />
            <b>Phone:</b> in the Android app, Settings &gt; Account &amp; Sync &gt; <b>Scan QR code</b>, or <b>Type code</b>.
            <br />
            If it asks for an address: <b style={{ userSelect: 'text' }}>{pairing.addresses[0]}:{pairing.port}</b>
            <br />
            The code works for 10 minutes. <FirewallHint />
            <div className="custom-source-actions" style={{ marginTop: 8 }}>
              <button onClick={stopPairing}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {entering && !offer && !pairing && (
        <form onSubmit={join}>
          <p className="custom-sources-help" style={{ margin: '0 0 8px' }}>
            On the other PC: Settings &gt; Account &amp; Sync &gt; <b>Pair a device</b>. This PC takes over
            its settings and AniList sign-in; lists and history are combined.
          </p>
          <div className="custom-source-actions">
            <input
              type="text"
              inputMode="numeric"
              placeholder="6-digit code"
              maxLength={7}
              value={code}
              autoFocus
              onChange={(event) => setCode(event.target.value)}
              style={{ flex: '0 1 140px' }}
            />
            <input
              type="text"
              placeholder="Address (only if it isn't found)"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              style={{ flex: '1 1 220px' }}
            />
            <button type="submit" className="primary" disabled={!!busy || code.replace(/\D/g, '').length !== 6}>
              {busy === 'join' ? 'Pairing…' : 'Pair'}
            </button>
          </div>
        </form>
      )}

      {message && (
        <p className="custom-sources-help" style={{ margin: 0 }}>
          {message}
        </p>
      )}

      {error && (
        <p className="custom-source-error" style={{ margin: 0 }}>
          {error}
        </p>
      )}
    </div>
  );
};

export default PhoneSyncSection;
