import { faCheck, faXmark } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { AniListTag, getAniListTags } from '../../modules/anilistTags';
import { useTopLayer } from './useTopLayer';

/**
 * Searchable AniList tag picker for the Search page: type to filter,
 * tags grouped by category, click to add or remove (several at once),
 * x to clear them all.
 */
const TagPicker: React.FC<{
  values: string[];
  showAdult: boolean;
  onChange: (tags: string[]) => void;
}> = ({ values, showAdult, onChange }) => {
  const [tags, setTags] = useState<AniListTag[] | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useTopLayer(open, ref, { gap: 6, minWidth: 300 });

  useEffect(() => {
    let cancelled = false;
    getAniListTags().then((list) => !cancelled && setTags(list));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  // the field shows the chosen tag until you start typing
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const groups = useMemo(() => {
    const text = query.trim().toLowerCase();
    const result = new Map<string, AniListTag[]>();
    (tags ?? [])
      .filter((t) => showAdult || !t.isAdult)
      .filter((t) => !text || t.name.toLowerCase().includes(text))
      .forEach((t) => {
        if (!result.has(t.group)) result.set(t.group, []);
        result.get(t.group)!.push(t);
      });
    return [...result.entries()];
  }, [tags, query, showAdult]);

  // toggles a tag; the panel stays open so more can be picked
  const choose = (tag: string) => {
    onChange(values.includes(tag) ? values.filter((t) => t !== tag) : [...values, tag]);
    setQuery('');
  };

  return (
    <div className={`tag-picker ${open ? 'open' : ''}`} ref={ref}>
      <input
        type="text"
        id="search-page-filter-tag"
        placeholder={
          tags === null
            ? 'Loading tags...'
            : values.length
              ? `${values.length} selected, add more`
              : 'Search tags, like Elf or Time skip'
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
          if (event.key === 'Enter' && open) {
            // Enter picks the first match instead of searching right away
            const first = groups[0]?.[1][0];
            if (first) {
              event.stopPropagation();
              choose(first.name);
            }
          }
        }}
      />
      {values.length > 0 && (
        <button
          className="tag-picker-clear"
          title="Clear all tags"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChange([])}
        >
          <FontAwesomeIcon icon={faXmark} />
        </button>
      )}
      {open && (
        <div className="tag-picker-panel" ref={panelRef}>
          {tags !== null && tags.length === 0 && (
            <p className="tag-picker-empty">Couldn't load tags from AniList.</p>
          )}
          {tags !== null && tags.length > 0 && groups.length === 0 && (
            <p className="tag-picker-empty">No tag matches "{query}".</p>
          )}
          {groups.map(([group, list]) => (
            <div key={group} className="tag-picker-group">
              <h4>{group}</h4>
              {list.map((tag) => (
                <button
                  key={tag.name}
                  className={values.includes(tag.name) ? 'active' : ''}
                  title={tag.description}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(tag.name)}
                >
                  {tag.name}
                  {values.includes(tag.name) && (
                    <FontAwesomeIcon className="tag-check" icon={faCheck} />
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default TagPicker;
