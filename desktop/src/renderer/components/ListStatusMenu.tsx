import './styles/ListStatusMenu.css';

import { faBookmark } from '@fortawesome/free-regular-svg-icons';
import {
  faBookmark as faBookmarkSolid,
  faCheck,
  faTrash,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import React, { useEffect, useRef, useState } from 'react';

import { changeListStatus, LIST_STATUSES, statusLabel } from '../../modules/listActions';
import { Media, MediaListStatus } from '../../types/anilistGraphQLTypes';
import { useTopLayer } from './useTopLayer';

/** the list of statuses (check on the current one) plus Remove */
export const ListStatusMenu: React.FC<{
  current?: MediaListStatus | null;
  title?: string;
  onSelect: (status: MediaListStatus | null) => void;
}> = ({ current, title, onSelect }) => (
  <div className="list-status-menu" onClick={(e) => e.stopPropagation()}>
    {title && <p className="list-status-menu-title">{title}</p>}
    {LIST_STATUSES.map((s) => (
      <button
        key={s.value}
        className={current === s.value ? 'active' : ''}
        onClick={() => current !== s.value && onSelect(s.value)}
      >
        <span>{s.label}</span>
        {current === s.value && <FontAwesomeIcon className="check" icon={faCheck} />}
      </button>
    ))}
    {current && (
      <>
        <div className="list-status-menu-divider" />
        <button className="danger" onClick={() => onSelect(null)}>
          <FontAwesomeIcon icon={faTrash} />
          <span>Remove from list</span>
        </button>
      </>
    )}
  </div>
);

/**
 * Round bookmark button for the info page: click to pick which list the
 * anime goes on (or move / remove it).
 */
export const ListStatusButton: React.FC<{
  media: Media;
  status?: MediaListStatus;
  onStatusChange: (status: MediaListStatus | undefined) => void;
}> = ({ media, status, onStatusChange }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const popupRef = useTopLayer(open, ref, { gap: 8 });

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const select = async (next: MediaListStatus | null) => {
    setOpen(false);
    setBusy(true);
    const ok = await changeListStatus(media, next);
    setBusy(false);
    if (ok) onStatusChange(next ?? undefined);
  };

  return (
    <div className="list-status-button" ref={ref}>
      <button
        className={`list-status-trigger ${status ? 'in-list' : ''}`}
        title={status ? `On your list: ${statusLabel(status)} (click to change)` : 'Add to list'}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(!open);
        }}
      >
        <FontAwesomeIcon icon={status ? faBookmarkSolid : faBookmark} />
        {status && <span className="list-status-label">{statusLabel(status)}</span>}
      </button>
      {open && (
        <div className="list-status-popup" ref={popupRef}>
          <ListStatusMenu
            current={status}
            title={status ? 'Move to' : 'Add to'}
            onSelect={select}
          />
        </div>
      )}
    </div>
  );
};
