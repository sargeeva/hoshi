import Store from 'electron-store';

import { Media, MediaListStatus } from '../types/anilistGraphQLTypes';
import { deleteAnimeFromList, updateAnimeFromList } from './anilist/anilistApi';
import { removeLocalEntry, setLocalStatus } from './localList';
import { usesLocalList } from './listMirror';

/**
 * One place to change an anime's list status, used by the info page's
 * status menu and the right-click menus on cards. Not logged in to AniList:
 * edits the local (imported) list. Logged in: edits the AniList account.
 */

const STORE = new Store();

export const LIST_STATUSES: { value: MediaListStatus; label: string }[] = [
  { value: 'CURRENT', label: 'Watching' },
  { value: 'PLANNING', label: 'Plan to Watch' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'PAUSED', label: 'On-Hold' },
  { value: 'DROPPED', label: 'Dropped' },
  { value: 'REPEATING', label: 'Rewatching' },
];

export const statusLabel = (status?: MediaListStatus | null) =>
  LIST_STATUSES.find((s) => s.value === status)?.label ?? '';


/**
 * Sets the status (or removes the anime with status = null).
 * Resolves to true when it worked.
 */
export const changeListStatus = async (
  media: Media,
  status: MediaListStatus | null,
): Promise<boolean> => {
  if (!media?.id) return false;
  if (usesLocalList()) {
    if (status) setLocalStatus(media, status);
    else removeLocalEntry(media.id);
    return true;
  }
  try {
    let ok: boolean;
    if (status) {
      const id = await updateAnimeFromList(media.id, status);
      ok = id !== null;
      // cards already on screen know about it too
      if (id !== null)
        media.mediaListEntry = { ...media.mediaListEntry, id, mediaId: media.id, status } as Media['mediaListEntry'];
    } else {
      const entryId = media.mediaListEntry?.id;
      ok = entryId ? !!(await deleteAnimeFromList(entryId)) : false;
      if (ok) media.mediaListEntry = undefined;
    }
    return ok;
  } catch (error) {
    console.log('Changing list status failed:', error);
    return false;
  }
};
