import { titleText } from '../../modules/titles';
import Store from 'electron-store';
import { mirrorActive } from '../../modules/listMirror';
import { useContext, useEffect, useMemo, useState } from 'react';

import { getViewerList, getViewerListCounts } from '../../modules/anilist/anilistApi';
import { logError } from '../../modules/errorLog';
import { getLocalList, getLocalListAnime } from '../../modules/localList';
import { hideAdult } from '../../modules/adultContent';
import { ListAnimeData } from '../../types/anilistAPITypes';
import { MediaListStatus } from '../../types/anilistGraphQLTypes';
import { ViewerIdContext } from '../App';
import AnimeEntry from '../components/AnimeEntry';
import AnimeSection from '../components/AnimeSection';
import { DownloadedSection } from '../components/DownloadedList';
import Heading from '../components/Heading';
import Select from '../components/Select';
import { ListStatusMenu } from '../components/ListStatusMenu';
import { showMenuAt } from '../components/useTopLayer';
import { changeListStatus } from '../../modules/listActions';

const STORE = new Store();

interface Tab2Props {
  currentListAnime?: ListAnimeData[];
  planningListAnime?: ListAnimeData[];
  clicked: () => void;
}

const STATUSES: { value: MediaListStatus; label: string }[] = [
  { value: 'CURRENT', label: 'Watching' },
  { value: 'PLANNING', label: 'Plan to Watch' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'PAUSED', label: 'On-Hold' },
  { value: 'DROPPED', label: 'Dropped' },
  { value: 'REPEATING', label: 'Rewatching' },
];

type SortKey = 'updated' | 'title' | 'score' | 'progress';
const SORTS: { value: SortKey; label: string }[] = [
  { value: 'updated', label: 'Last updated' },
  { value: 'title', label: 'Title A-Z' },
  { value: 'score', label: 'Score' },
  { value: 'progress', label: 'Progress' },
];

const titleOf = (item: ListAnimeData) => titleText(item.media.title);

/**
 * The whole list, one status at a time. Uses the AniList account when
 * logged in, otherwise the list imported in Settings > Account & Sync.
 */
const FullList: React.FC = () => {
  const viewerId = useContext(ViewerIdContext);
  const logged = STORE.get('logged') as boolean;
  // straight from AniList only without the local copy (listMirror.ts)
  const [mirrorOn, setMirrorOn] = useState(mirrorActive);
  useEffect(() => {
    const onReady = () => setMirrorOn(mirrorActive());
    window.addEventListener('mirror-ready', onReady);
    return () => window.removeEventListener('mirror-ready', onReady);
  }, []);
  const useAccount = logged && !!viewerId && !mirrorOn;

  const [status, setStatus] = useState<MediaListStatus>('CURRENT');
  const [sort, setSort] = useState<SortKey>('updated');
  const [filter, setFilter] = useState<string>('');
  const [cache, setCache] = useState<Partial<Record<MediaListStatus, ListAnimeData[]>>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  // right-click "Move to" menu
  const [menu, setMenu] = useState<{ x: number; y: number; item: ListAnimeData } | null>(null);
  const [localVersion, setLocalVersion] = useState(0);
  // account: every tab's number at once, before its list is loaded
  const [accountCounts, setAccountCounts] = useState<Partial<Record<MediaListStatus, number>>>({});
  const [countsVersion, setCountsVersion] = useState(0);
  useEffect(() => {
    if (!useAccount) return undefined;
    let cancelled = false;
    getViewerListCounts(viewerId as number)
      .then((c) => !cancelled && setAccountCounts(c))
      .catch((err) => logError('Loading list counts failed', err));
    return () => {
      cancelled = true;
    };
  }, [useAccount, countsVersion]);

  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', close, { passive: true });
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', close);
    };
  }, [menu]);

  const moveItem = async (item: ListAnimeData, next: MediaListStatus | null) => {
    setMenu(null);
    const from = (item.media.mediaListEntry?.status ?? status) as MediaListStatus;
    const ok = await changeListStatus(item.media, next);
    if (!ok) {
      setError('Could not change the list. Try again.');
      return;
    }
    if (!useAccount) {
      // local list: re-read every tab that changed
      setCache((c) => {
        const updated = { ...c, [from]: getLocalListAnime(from) };
        if (next) updated[next] = getLocalListAnime(next);
        return updated;
      });
      setLocalVersion((v) => v + 1);
      return;
    }
    // account: move the card between the loaded tabs
    setCache((c) => {
      const updated = { ...c };
      updated[from] = (c[from] ?? []).filter((i) => i.media.id !== item.media.id);
      if (next && c[next])
        updated[next] = [
          {
            ...item,
            media: {
              ...item.media,
              mediaListEntry: {
                ...(item.media.mediaListEntry ?? { id: 0, mediaId: item.media.id as number }),
                status: next,
              },
            },
          },
          ...c[next]!,
        ];
      return updated;
    });
  };

  // the list changed somewhere else (info page bookmark, Watch buttons,
  // auto-complete after an episode): refresh without leaving the page
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = ((event as CustomEvent).detail ?? {}) as {
        mediaId?: number;
        entryId?: number;
        status?: MediaListStatus | null;
      };
      if (!useAccount) {
        setCache((c) => {
          const updated: typeof c = {};
          (Object.keys(c) as MediaListStatus[]).forEach((s) => {
            updated[s] = getLocalListAnime(s);
          });
          return updated;
        });
        setLocalVersion((v) => v + 1);
        return;
      }
      setCountsVersion((v) => v + 1);
      setCache((c) => {
        const updated: typeof c = {};
        (Object.keys(c) as MediaListStatus[]).forEach((s) => {
          // the target tab reloads next time it's opened (fresh from AniList)
          if (detail.status && s === detail.status && s !== status) return;
          updated[s] = (c[s] ?? []).filter(
            (i) =>
              !(detail.mediaId && i.media.id === detail.mediaId) &&
              !(detail.entryId && i.media.mediaListEntry?.id === detail.entryId),
          );
        });
        return updated;
      });
    };
    window.addEventListener('list-changed', onChange);
    return () => window.removeEventListener('list-changed', onChange);
  }, [useAccount, status]);

  // counts per status (local list: instant; account: as tabs are loaded)
  const counts = useMemo(() => {
    const result: Partial<Record<MediaListStatus, number>> = {};
    if (!useAccount) {
      const list = getLocalList();
      Object.values(list?.entries ?? {}).forEach((e) => {
        result[e.status] = (result[e.status] ?? 0) + 1;
      });
    } else {
      Object.assign(result, accountCounts);
      // a loaded list is exact (and up to date after moves)
      (Object.keys(cache) as MediaListStatus[]).forEach((s) => {
        if (cache[s]) result[s] = cache[s]!.length;
      });
    }
    return result;
  }, [cache, useAccount, localVersion, accountCounts]);

  useEffect(() => {
    let cancelled = false;
    setError('');
    if (!useAccount) {
      setCache((c) => ({ ...c, [status]: getLocalListAnime(status) }));
      setLoading(false);
      return undefined;
    }
    // already loaded (a tab still loading in the background must not leave "Loading..." up)
    if (cache[status]) {
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    getViewerList(viewerId as number, status)
      .then((items) => {
        if (!cancelled) setCache((c) => ({ ...c, [status]: items ?? [] }));
      })
      .catch((err) => {
        logError('Loading list failed', err);
        if (!cancelled) setError('Could not load this list from AniList.');
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      setLoading(false);
    };
  }, [status, useAccount]);

  const items = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const list = (hideAdult(cache[status]) ?? []).filter(
      (item) =>
        !query ||
        titleOf(item).toLowerCase().includes(query) ||
        [item.media.title?.english, item.media.title?.romaji, item.media.title?.native].some((name) =>
          name?.toLowerCase().includes(query),
        ) ||
        (item.media.synonyms ?? []).some((s) => s.toLowerCase().includes(query)),
    );
    const progress = (i: ListAnimeData) =>
      i.media.mediaListEntry?.progress ?? i.progress ?? 0;
    switch (sort) {
      case 'title':
        return [...list].sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
      case 'score':
        return [...list].sort(
          (a, b) =>
            (b.media.mediaListEntry?.score ?? 0) - (a.media.mediaListEntry?.score ?? 0),
        );
      case 'progress':
        return [...list].sort((a, b) => progress(b) - progress(a));
      default:
        return list; // already most recently updated first
    }
  }, [cache, status, sort, filter]);

  if (!useAccount && !getLocalList()) {
    return (
      <section className="full-list">
        <h1>My List</h1>
        <p className="full-list-empty">
          No list yet. Log in to AniList, or import your AniList / MyAnimeList
          list in Settings &gt; Account &amp; Sync.
        </p>
      </section>
    );
  }

  return (
    <section className="full-list">
      <div className="full-list-header">
        <h1>My List</h1>
        <div className="full-list-controls">
          <input
            type="text"
            className="full-list-filter"
            placeholder="Filter by title..."
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <Select
            options={SORTS}
            selectedValue={sort}
            onChange={(value) => setSort(value)}
            width={150}
            zIndex={5}
          />
        </div>
      </div>

      <div className="full-list-tabs">
        {STATUSES.map((s) => (
          <button
            key={s.value}
            className={status === s.value ? 'active' : ''}
            onClick={() => setStatus(s.value)}
          >
            {s.label}
            {counts[s.value] !== undefined && (
              <span className="count">{counts[s.value]}</span>
            )}
          </button>
        ))}
      </div>

      {loading && <p className="full-list-empty">Loading...</p>}
      {error && <p className="full-list-empty error">{error}</p>}
      {!loading && !error && items.length === 0 && (
        <p className="full-list-empty">
          {filter ? 'No titles match the filter.' : 'Nothing here.'}
        </p>
      )}

      {!loading && items.length > 0 && (
        <div className="entries-container">
          {items.map((item) => {
            const entry = item.media.mediaListEntry;
            const progress = entry?.progress ?? item.progress ?? 0;
            const total = item.media.episodes;
            return (
              <div
                key={item.media.id ?? titleOf(item)}
                className="full-list-item"
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ x: event.clientX, y: event.clientY, item });
                }}
              >
                <AnimeEntry listAnimeData={item} />
                <div className="full-list-meta">
                  <span>
                    Ep {progress}
                    {total ? ` / ${total}` : ''}
                  </span>
                  {!!entry?.score && <span>★ {entry.score}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {menu && (
        <div
          className="list-context-menu"
          key={`${menu.item.media.id}-${menu.x}-${menu.y}`}
          ref={showMenuAt(menu.x, menu.y)}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <ListStatusMenu
            current={(menu.item.media.mediaListEntry?.status ?? status) as MediaListStatus}
            title={`Move "${titleOf(menu.item).slice(0, 28)}${titleOf(menu.item).length > 28 ? '…' : ''}" to`}
            onSelect={(next) => moveItem(menu.item, next)}
          />
        </div>
      )}
    </section>
  );
};

const Tab2: React.FC<Tab2Props> = ({ currentListAnime, planningListAnime, clicked }) => {
  useEffect(() => {
    clicked();
  });

  return (
    <div className="body-container show-tab">
      <div className="main-container lifted">
        <main>
          <Heading text="Library" />
          <DownloadedSection />
          <div className="section-container">
            {/* the full list first: switching its tabs (Watching, Plan to
                Watch...) no longer shifts the page under the rows above */}
            <FullList />
            <AnimeSection title="Continue Watching" animeData={currentListAnime} />
            <AnimeSection title="Your List" animeData={planningListAnime} />
          </div>
        </main>
      </div>
    </div>
  );
};

export default Tab2;
