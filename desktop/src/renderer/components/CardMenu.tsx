import './styles/ListStatusMenu.css';

import React, { useEffect, useRef, useState } from 'react';

import { changeListStatus, statusLabel } from '../../modules/listActions';
import { usesLocalList } from '../../modules/listMirror';
import { getLocalEntry } from '../../modules/localList';
import { titleText } from '../../modules/titles';
import { Media, MediaListStatus } from '../../types/anilistGraphQLTypes';
import { ListStatusMenu } from './ListStatusMenu';
import { showMenuAt, showOnTop } from './useTopLayer';

const OPEN_EVENT = 'open-card-menu';

interface OpenMenu {
  x: number;
  y: number;
  media: Media;
}

/** right-click (long press on a phone) on a card: put the anime on a list */
export const openCardMenu = (event: React.MouseEvent, media?: Media) => {
  // the Library has its own menu around its cards
  if (!media?.id || (event.target as HTMLElement).closest('.full-list-item')) return;
  event.preventDefault();
  window.dispatchEvent(
    new CustomEvent<OpenMenu>(OPEN_EVENT, { detail: { x: event.clientX, y: event.clientY, media } }),
  );
};

const currentStatus = (media: Media) =>
  (usesLocalList() ? getLocalEntry(media.id)?.status : media.mediaListEntry?.status) as
    | MediaListStatus
    | undefined;

const shortTitle = (media: Media) => {
  const title = titleText(media.title);
  return title.length > 28 ? `${title.slice(0, 28)}…` : title;
};

/** the menu itself: one for the whole app */
const CardMenu: React.FC = () => {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [notice, setNotice] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onOpen = (event: Event) => setMenu((event as CustomEvent<OpenMenu>).detail);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_EVENT, onOpen);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', close, { passive: true });
    window.addEventListener('touchmove', close, { passive: true });
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', close);
      window.removeEventListener('touchmove', close);
    };
  }, [menu]);

  const say = (text: string) => {
    setNotice(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(''), 2500);
  };

  const select = async (media: Media, next: MediaListStatus | null) => {
    setMenu(null);
    const had = !!currentStatus(media);
    if (!(await changeListStatus(media, next))) {
      say('Could not change the list. Try again.');
      return;
    }
    if (!next) say(`Removed "${shortTitle(media)}" from your list`);
    else say(`${had ? 'Moved' : 'Added'} "${shortTitle(media)}" to ${statusLabel(next)}`);
  };

  const status = menu ? currentStatus(menu.media) : undefined;
  return (
    <>
      {menu && (
        <div
          key={`${menu.media.id}-${menu.x}-${menu.y}`}
          className="list-context-menu"
          ref={showMenuAt(menu.x, menu.y)}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <ListStatusMenu
            current={status}
            title={`${status ? 'Move' : 'Add'} "${shortTitle(menu.media)}" to`}
            onSelect={(next) => select(menu.media, next)}
          />
        </div>
      )}
      {notice && (
        <div className="card-menu-notice" ref={showOnTop} role="status">
          {notice}
        </div>
      )}
    </>
  );
};

export default CardMenu;
