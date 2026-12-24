import { ipcRenderer } from 'electron';
import QRCode from 'qrcode';
import React, { useEffect, useState } from 'react';

/**
 * Settings > Account & Sync: pair the Android app with this PC. The phone
 * scans the QR code (or types the address and code); after that it syncs
 * your list, watch history and ratings whenever both are on the same Wi-Fi.
 * "Get the Android app" shows a QR code that downloads the app from this PC.
 */

interface Device {
  id: string;
  name: string;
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
  const offerUrl = offer?.urls[offerIndex] ?? '';

  const refresh = () =>
    ipcRenderer.invoke('sync-devices').then((list: Device[]) => setDevices(list ?? []));

  useEffect(() => {
    refresh();
    const onChange = () => {
      refresh();
      setPairing(null); // a phone just paired
    };
    ipcRenderer.on('sync-devices-changed', onChange);
    return () => {
      ipcRenderer.removeListener('sync-devices-changed', onChange);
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
      setOfferIndex(0);
      setOffer(result);
    } catch (e: any) {
      setError(String(e?.message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
    }
  };

  const startPairing = async () => {
    setError('');
    if (offer) stopOffer();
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

  const remove = async (device: Device) => {
    if (!window.confirm(`Unpair ${device.name}? It will stop syncing with this PC.`)) return;
    await ipcRenderer.invoke('sync-remove-device', device.id);
    refresh();
  };

  return (
    <div className="custom-source-form">
      <p className="custom-sources-help" style={{ margin: 0 }}>
        <strong>Sync with your phone.</strong> Pair the Hoshi Android app to
        sync your list, watch history and ratings whenever the phone and this
        PC are on the same Wi-Fi. Settings, torrent extensions and your AniList sign-in sync too (volume, upscaling and download folders stay per device).
      </p>

      {devices.map((device) => (
        <div className="custom-source-actions" key={device.id} style={{ alignItems: 'center' }}>
          <span className="custom-sources-help" style={{ flex: 1 }}>
            📱 {device.name}, paired {new Date(device.pairedAt).toLocaleDateString()}
            {device.lastSync
              ? `, last synced ${new Date(device.lastSync).toLocaleString()}`
              : ', not synced yet'}
          </span>
          <button className="danger" onClick={() => remove(device)}>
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
            Keep this open until the download starts. If Windows asks whether Hoshi may use
            the network, allow it on <b>private</b> networks.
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
          <button onClick={startPairing}>Pair a phone</button>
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
          <div className="custom-sources-help" style={{ lineHeight: 1.7 }}>
            In the Android app: Settings &gt; Account &amp; Sync &gt; <b>Scan QR code</b>.
            <br />
            Or type it in: address <b>{pairing.addresses[0]}:{pairing.port}</b>, code{' '}
            <b style={{ letterSpacing: 2, fontSize: '1.2em' }}>{pairing.code}</b>
            <br />
            The code works for 10 minutes. If Windows asks whether Hoshi may use
            the network, allow it on <b>private</b> networks.
            <div className="custom-source-actions" style={{ marginTop: 8 }}>
              <button onClick={stopPairing}>Cancel</button>
            </div>
          </div>
        </div>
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
