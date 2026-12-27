import '../styles/TorrentPicker.css';
import '../styles/SourcePicker.css';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { getSourceCategory } from '../../../modules/providers/custom';
import { checkNativeSources, getSourceHealth } from '../../../modules/providers/fallback';
import { ListAnimeData } from '../../../types/anilistAPITypes';
import { getGroupedSourceOptions } from '../../tabs/Tab4';
import { groupColumns } from '../Select';

/** "Choose a source" popup in the player (B): plays this episode from another one */
const SourcePicker: React.FC<{
  listAnimeData: ListAnimeData;
  episode: number;
  current: string;
  /** the torrent that's on */
  torrentName?: string;
  onPick: (flag: string) => void;
  onClose: () => void;
}> = ({ listAnimeData, episode, current, torrentName, onPick, onClose }) => {
  const [options] = useState(getGroupedSourceOptions);
  // native sources can be checked: true / false, undefined while checking
  const [health, setHealth] = useState<Record<string, boolean | undefined>>({});

  useEffect(() => {
    let active = true;
    const known: Record<string, boolean | undefined> = {};
    options.forEach((o) => {
      if (!o.header) known[o.value] = getSourceHealth(listAnimeData.media.id!, episode, o.value);
    });
    setHealth(known);
    checkNativeSources(listAnimeData, episode, (flag, ok) => {
      if (active) setHealth((previous) => ({ ...previous, [flag]: ok }));
    }).catch(() => {});
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      active = false;
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const mark = (flag: string) => {
    if (getSourceCategory(flag) !== 'native') return null;
    const ok = health[flag];
    const [name, text, title] =
      ok === undefined
        ? ['checking', '…', `Checking episode ${episode}...`]
        : ok
          ? ['ok', '✓', `Has episode ${episode}`]
          : ['bad', '✗', `No stream for episode ${episode}`];
    return (
      <span className={`source-mark ${name}`} title={title}>
        {text}
      </span>
    );
  };

  return createPortal(
    <div className="torrent-picker-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="torrent-picker source-picker" role="dialog" aria-label="Choose a source">
        <div className="torrent-picker-header">
          <h2>Choose a source · Episode {episode}</h2>
          <button className="torrent-picker-x" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {torrentName && (
          <div className="torrent-picker-now">
            <span className="torrent-badge playing">Playing now</span>
            <span className="torrent-picker-title">{torrentName}</span>
          </div>
        )}
        <div className="source-picker-groups">
          {groupColumns(options).map((groups) => (
            <div key={groups[0].header?.value ?? ''}>
              {groups.map((group) => (
                <div className="option-group" key={group.header?.value ?? ''}>
                  {group.header && <h3>{group.header.label}</h3>}
                  {group.items.map((option) => (
                    <button
                      key={option.value}
                      className={option.value === current ? 'active' : ''}
                      onClick={() => onPick(option.value)}
                    >
                      <span>{option.label}</span>
                      {option.value === current ? <small>Playing</small> : mark(option.value)}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default SourcePicker;
