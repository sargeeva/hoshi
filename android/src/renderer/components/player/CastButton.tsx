import './styles/Cast.css';

import { ipcRenderer } from 'electron';
import { useEffect, useRef, useState } from 'react';

import { CastTarget, cleanError } from './castVideo';

/** the cast symbol; filled while casting */
export const CastIcon: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg className="i cast-icon" viewBox="1 3 22 18" fill="currentColor" aria-hidden>
    <path d="M1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2a9 9 0 0 1 9 9h2c0-6.08-4.93-11-11-11zM21 3H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z" />
    {active && <path d="M5 7v1.63c3.96 1.28 7.09 4.41 8.37 8.37H19V7H5z" />}
  </svg>
);

/** the cast button in the player's top bar, with the list of TVs */
const CastButton: React.FC<{
  target: CastTarget | null;
  connecting: CastTarget | null;
  show: boolean;
  onShow: (show: boolean) => void;
  onPick: (target: CastTarget) => void;
  onStop: () => void;
}> = ({ target, connecting, show, onShow, onPick, onStop }) => {
  const [devices, setDevices] = useState<CastTarget[]>([]);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);

  const search = () => {
    setSearching(true);
    setProblem('');
    ipcRenderer
      .invoke('cast-find')
      .catch((error) => {
        console.log('Looking for TVs failed', error);
        setProblem(cleanError(error));
      })
      .finally(() => setSearching(false));
  };

  useEffect(() => {
    if (!show) return undefined;
    const onCast = (_event: unknown, name: string, device: CastTarget) => {
      if (name === 'device')
        setDevices((list) => [...list.filter((d) => d.id !== device.id), device].sort((a, b) => a.name.localeCompare(b.name)));
    };
    ipcRenderer.on('cast', onCast);
    setDevices([]);
    search();
    const onOutside = (event: MouseEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) onShow(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => {
      ipcRenderer.removeListener('cast', onCast);
      document.removeEventListener('mousedown', onOutside);
    };
  }, [show]);

  return (
    <div className="cast-content" ref={boxRef}>
      <button className={`b-player cast-button ${target ? 'casting' : ''}`} onClick={() => onShow(!show)}>
        <div className="tooltip">
          <CastIcon active={!!target} />
          <span className="tooltip-text">{target ? `Casting to ${target.name}` : 'Cast to TV'}</span>
        </div>
      </button>
      {show && (
        <div className="cast-menu">
          <p className="cast-title">{target ? `Casting to ${target.name}` : 'Cast to'}</p>
          {target && (
            <button
              className="cast-row"
              onClick={() => {
                onShow(false);
                onStop();
              }}
            >
              Stop casting
            </button>
          )}
          {devices
            .filter((d) => d.id !== target?.id)
            .map((d) => (
              <button
                key={d.id}
                className="cast-row"
                disabled={!!connecting}
                onClick={() => {
                  onShow(false);
                  onPick(d);
                }}
              >
                <span>{d.name}</span>
                {d.model && <small>{d.model}</small>}
              </button>
            ))}
          {searching && <p className="cast-note">Looking for TVs...</p>}
          {!searching && !devices.length && !target && (
            <>
              <p className="cast-note">
                {problem ||
                  `No Chromecast or Google TV found. It has to be on and on the same network as this ${
                    (process as any).platform === 'android' ? 'phone' : 'PC'
                  }.`}
              </p>
              <button className="cast-row" onClick={search}>
                Search again
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default CastButton;
