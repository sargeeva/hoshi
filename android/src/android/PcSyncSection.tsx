import {
  CapacitorBarcodeScanner,
  CapacitorBarcodeScannerTypeHint,
} from '@capacitor/barcode-scanner';
import React, { useEffect, useState } from 'react';

import {
  getPairedPc,
  pairWithPc,
  parsePairingCode,
  PairedPc,
  SYNC_EVENT,
  syncNow,
  unpairPc,
} from './syncClient';

/**
 * Settings > Account & Sync on the phone: pair with Hoshi on the PC
 * (scan its QR code or type the address and code), then sync.
 */
const PcSyncSection: React.FC = () => {
  const [pc, setPc] = useState<PairedPc | null>(getPairedPc());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [manual, setManual] = useState(false);
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');

  useEffect(() => {
    const onChange = () => setPc(getPairedPc());
    window.addEventListener(SYNC_EVENT, onChange);
    return () => window.removeEventListener(SYNC_EVENT, onChange);
  }, []);

  const run = async (task: () => Promise<string>) => {
    setBusy(true);
    setMessage('');
    try {
      setMessage(await task());
      setManual(false);
    } catch (error: any) {
      setMessage(error?.message ?? String(error));
    } finally {
      setBusy(false);
    }
  };

  const scan = () =>
    run(async () => {
      const result = await CapacitorBarcodeScanner.scanBarcode({
        hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
        scanInstructions: 'Point at the QR code in Hoshi on your PC',
      });
      if (!result?.ScanResult) return 'Scan cancelled.';
      const { hosts, port, code: scanned } = parsePairingCode(result.ScanResult);
      return pairWithPc(hosts, port, scanned);
    });

  const pairManually = () =>
    run(async () => {
      const match = address.trim().match(/^([^:\s]+)(?::(\d+))?$/);
      if (!match) throw new Error('Type the address shown on the PC, like 192.168.0.10:47821.');
      if (!/^\d{6}$/.test(code.trim())) throw new Error('The code is 6 digits.');
      return pairWithPc([match[1]], Number(match[2] ?? 47821), code);
    });

  const unpair = () => {
    if (!window.confirm(`Stop syncing with ${pc?.name}? Your list stays on this phone.`)) return;
    unpairPc();
    setMessage('');
  };

  return (
    <div className="custom-source-form">
      <p className="custom-sources-help" style={{ margin: 0 }}>
        <strong>Sync with your PC.</strong> Keeps your list, watch history and
        ratings the same on this phone and Hoshi on your PC, whenever both are
        on the same Wi-Fi. Settings, torrent extensions and your AniList sign-in sync too (volume and upscaling stay per device).
      </p>

      {pc ? (
        <>
          <p className="custom-sources-help" style={{ margin: 0 }}>
            💻 Paired with <b>{pc.name}</b> ({pc.host})
            <br />
            {pc.lastSync ? `Last synced ${new Date(pc.lastSync).toLocaleString()}` : 'Not synced yet'}
            {pc.lastResult ? ` · ${pc.lastResult}` : ''}
          </p>
          <div className="custom-source-actions">
            <button disabled={busy} onClick={() => run(() => syncNow())}>
              {busy ? 'Syncing…' : 'Sync now'}
            </button>
            <button className="danger" disabled={busy} onClick={unpair}>
              Unpair
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="custom-sources-help" style={{ margin: 0 }}>
            On your PC open Hoshi: Settings &gt; Account &amp; Sync &gt; <b>Pair a phone</b>.
          </p>
          <div className="custom-source-actions">
            <button disabled={busy} onClick={scan}>
              {busy ? 'Pairing…' : 'Scan QR code'}
            </button>
            <button disabled={busy} onClick={() => setManual(!manual)}>
              Type code
            </button>
          </div>
          {manual && (
            <div className="custom-source-actions" style={{ flexWrap: 'wrap' }}>
              <input
                type="text"
                inputMode="decimal"
                placeholder="PC address (192.168.0.10:47821)"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                style={{ flex: '1 1 200px' }}
              />
              <input
                type="text"
                inputMode="numeric"
                placeholder="6-digit code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                style={{ flex: '0 1 120px' }}
              />
              <button disabled={busy} onClick={pairManually}>
                Pair
              </button>
            </div>
          )}
        </>
      )}

      {message && (
        <p className="custom-sources-help" style={{ margin: 0 }}>
          {message}
        </p>
      )}
    </div>
  );
};

export default PcSyncSection;
