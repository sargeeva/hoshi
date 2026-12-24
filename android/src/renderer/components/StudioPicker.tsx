import { faCheck, faXmark } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import React, { useEffect, useRef, useState } from 'react';

import { FoundStudio, searchStudios } from '../../modules/anilist/anilistApi';
import type { StudioFilter } from './modals/AnimeModalElements';
import { useTopLayer } from './useTopLayer';

/**
 * Studio / producer picker for the Search page: looks names up on AniList
 * as you type (popular ones before that), click to add or remove.
 * Shares its looks with TagPicker.
 */
const StudioPicker: React.FC<{
  values: StudioFilter[];
  onChange: (studios: StudioFilter[]) => void;
}> = ({ values, onChange }) => {
  const [found, setFound] = useState<FoundStudio[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useTopLayer(open, ref, { gap: 6, minWidth: 300 });

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setFound(null);
    setFailed(false);
    const timer = setTimeout(
      () => {
        searchStudios(query.trim())
          .then((list) => !cancelled && setFound(list))
          .catch(() => !cancelled && setFailed(true));
      },
      query.trim() ? 350 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  const isOn = (id: number) => values.some((studio) => studio.id === id);

  const choose = ({ id, name, isAnimationStudio }: FoundStudio) => {
    onChange(
      isOn(id)
        ? values.filter((studio) => studio.id !== id)
        : [...values, { id, name, main: isAnimationStudio }],
    );
    setQuery('');
  };

  const groups: [string, FoundStudio[]][] = [
    ['Animation studios', (found ?? []).filter((studio) => studio.isAnimationStudio)],
    ['Producers', (found ?? []).filter((studio) => !studio.isAnimationStudio)],
  ];
  // the group with the best match comes first
  if (query.trim() && found?.length && !found[0].isAnimationStudio) groups.reverse();

  return (
    <div className={`tag-picker ${open ? 'open' : ''}`} ref={ref}>
      <input
        type="text"
        placeholder={
          values.length ? `${values.length} selected, add more` : 'Search studios, like MAPPA or Aniplex'
        }
        className={values.length ? 'active' : ''}
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setOpen(false);
            (event.target as HTMLInputElement).blur();
          }
          if (event.key === 'Enter' && open && found?.length) {
            event.stopPropagation();
            choose(query.trim() ? found[0] : groups.flatMap(([, list]) => list)[0]);
          }
        }}
      />
      {values.length > 0 && (
        <button
          className="tag-picker-clear"
          title="Clear all studios"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChange([])}
        >
          <FontAwesomeIcon icon={faXmark} />
        </button>
      )}
      {open && (
        <div className="tag-picker-panel" ref={panelRef}>
          {failed && <p className="tag-picker-empty">Couldn't search studios on AniList.</p>}
          {!failed && found === null && <p className="tag-picker-empty">Searching...</p>}
          {found?.length === 0 && <p className="tag-picker-empty">No studio matches "{query}".</p>}
          {groups
            .filter(([, list]) => list.length)
            .map(([group, list]) => (
              <div key={group} className="tag-picker-group">
                <h4>{group}</h4>
                {list.map((studio) => (
                  <button
                    key={studio.id}
                    className={isOn(studio.id) ? 'active' : ''}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(studio)}
                  >
                    {studio.name}
                    {isOn(studio.id) && <FontAwesomeIcon className="tag-check" icon={faCheck} />}
                  </button>
                ))}
              </div>
            ))}
        </div>
      )}
    </div>
  );
};

export default StudioPicker;
