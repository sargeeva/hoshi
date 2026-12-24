import './styles/Calendar.css';

import { mirrorActive } from '../../modules/listMirror';
import {
  faCheck,
  faChevronLeft,
  faChevronRight,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Store from 'electron-store';
import React, { useEffect, useMemo, useState } from 'react';
import { Dots } from 'react-activity';

import { isHiddenMedia } from '../../modules/adultContent';
import {
  CalendarEpisode,
  getAiringRange,
  getAnimeInfo,
} from '../../modules/anilist/anilistApi';
import { getLocalList } from '../../modules/localList';
import { getTitle } from '../../modules/utils';
import { ListAnimeData } from '../../types/anilistAPITypes';
import Heading from '../components/Heading';
import AnimeModal from '../components/modals/AnimeModal';

const STORE = new Store();

/** loaded ranges, kept for 15 minutes so switching views/tabs is instant */
const CACHE_MS = 15 * 60 * 1000;
const rangeCache = new Map<string, { at: number; episodes: CalendarEpisode[] }>();

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

type Mode = 'month' | 'week';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Monday of the week containing d */
const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const timeText = (unix: number) =>
  new Date(unix * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** statuses that count as "on your list" for the filter */
const LIST_STATUSES = ['CURRENT', 'PLANNING', 'PAUSED', 'REPEATING'];

/** a calendar entry; opens the anime page (fetching full details first) */
const CalendarItem: React.FC<{ item: CalendarEpisode; compact?: boolean }> = ({ item, compact }) => {
  const [data, setData] = useState<ListAnimeData | null>(null);
  const [show, setShow] = useState(false);
  const [opening, setOpening] = useState(false);
  const aired = item.airingAt * 1000 <= Date.now();

  const open = async () => {
    setShow(true);
    if (opening) return;
    if (!data) {
      setData({ id: null, mediaId: null, progress: null, media: item.media });
      setOpening(true);
      let media = item.media;
      try {
        const full = await getAnimeInfo(item.media.id);
        if (full) media = { ...full, mediaListEntry: item.media.mediaListEntry ?? full.mediaListEntry };
      } catch (error) {
        console.log('Loading anime details failed:', error);
      }
      setData({ id: null, mediaId: null, progress: null, media });
      setOpening(false);
    }
  };

  return (
    <>
      {data && (
        <AnimeModal listAnimeData={data} show={show} detailsLoading={opening} onClose={() => setShow(false)} />
      )}
      <button
        className={`calendar-item ${compact ? 'compact' : ''} ${aired ? 'aired' : ''} ${opening ? 'opening' : ''}`}
        onClick={open}
        title={`${getTitle(item.media)} · Episode ${item.episode} · ${timeText(item.airingAt)}`}
      >
        {!compact && item.media.coverImage?.large && (
          <img src={item.media.coverImage.large} alt="" loading="lazy" />
        )}
        <span className="calendar-item-text">
          <span className="calendar-item-title">{getTitle(item.media)}</span>
          <span className="calendar-item-meta">
            {aired && <FontAwesomeIcon icon={faCheck} />} Ep {item.episode} · {timeText(item.airingAt)}
          </span>
        </span>
      </button>
    </>
  );
};

const Tab6: React.FC = () => {
  const [mode, setMode] = useState<Mode>(() => (STORE.get('calendar_mode') as Mode) ?? 'month');
  const [onlyList, setOnlyList] = useState<boolean>(() => STORE.get('calendar_only_list') === true);
  const [anchor, setAnchor] = useState<Date>(() => startOfDay(new Date()));
  const [episodes, setEpisodes] = useState<CalendarEpisode[] | null>(null);
  const [error, setError] = useState<string>('');
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [waiting, setWaiting] = useState<number>(0);
  const [reloadKey, setReloadKey] = useState<number>(0);
  // the month view lists one day's episodes underneath: today, until another is clicked
  const [selectedDay, setSelectedDay] = useState<Date | null>(() =>
    mode === 'month' ? startOfDay(new Date()) : null,
  );

  // visible range: whole weeks covering the month, or one Mon-Sun week
  const range = useMemo(() => {
    if (mode === 'week') {
      const from = startOfWeek(anchor);
      return { from, to: addDays(from, 7) };
    }
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const from = startOfWeek(first);
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    const to = addDays(startOfWeek(last), 7);
    return { from, to };
  }, [mode, anchor]);

  useEffect(() => {
    let cancelled = false;
    const key = `${range.from.getTime()}-${range.to.getTime()}`;
    setError('');
    setWaiting(0);

    const cached = rangeCache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) {
      setEpisodes(cached.episodes);
      setLoadingMore(false);
      return undefined;
    }

    setEpisodes(null);
    setLoadingMore(true);
    getAiringRange(
      range.from.getTime() / 1000,
      range.to.getTime() / 1000,
      (progress) => {
        if (cancelled) return;
        setWaiting(progress.waiting);
        // show what has arrived so far
        if (progress.episodes.length) setEpisodes(progress.episodes);
      },
      () => cancelled, // stop paging when the user moves on
    )
      .then((list) => {
        if (cancelled) return;
        rangeCache.set(key, { at: Date.now(), episodes: list });
        setEpisodes(list);
        setLoadingMore(false);
        setWaiting(0);
      })
      .catch((err) => {
        if (cancelled) return;
        console.log('Calendar load failed:', err);
        setLoadingMore(false);
        setWaiting(0);
        setEpisodes((current) => current ?? []);
        setError('Could not load the whole calendar from AniList.');
      });
    return () => {
      cancelled = true;
    };
  }, [range.from.getTime(), range.to.getTime(), reloadKey]);

  // ids on the user's list (AniList account when logged in, else local list)
  const listIds = useMemo(() => {
    if (STORE.get('logged') === true && !mirrorActive()) return null; // use mediaListEntry instead
    const list = getLocalList();
    return new Set(
      Object.values(list?.entries ?? {})
        .filter((e) => LIST_STATUSES.includes(e.status))
        .map((e) => e.media.id),
    );
  }, [onlyList]);

  const visible = useMemo(() => {
    return (episodes ?? []).filter((e) => {
      if (isHiddenMedia(e.media)) return false;
      if (!onlyList) return true;
      if (listIds) return listIds.has(e.media.id);
      return LIST_STATUSES.includes(e.media.mediaListEntry?.status ?? '');
    });
  }, [episodes, onlyList, listIds]);

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEpisode[]>();
    visible.forEach((e) => {
      const key = dayKey(new Date(e.airingAt * 1000));
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(e);
    });
    return map;
  }, [visible]);

  const days = useMemo(() => {
    const list: Date[] = [];
    for (let d = range.from; d < range.to; d = addDays(d, 1)) list.push(d);
    return list;
  }, [range.from.getTime(), range.to.getTime()]);

  const today = startOfDay(new Date());
  const move = (direction: number) => {
    setSelectedDay(null);
    setAnchor((a) =>
      mode === 'week'
        ? addDays(a, 7 * direction)
        : new Date(a.getFullYear(), a.getMonth() + direction, 1),
    );
  };
  const label =
    mode === 'week'
      ? `${range.from.toLocaleDateString([], { month: 'short', day: 'numeric' })} – ${addDays(range.to, -1).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`
      : anchor.toLocaleDateString([], { month: 'long', year: 'numeric' });

  const setModeSaved = (m: Mode) => {
    STORE.set('calendar_mode', m);
    setMode(m);
    setSelectedDay(m === 'month' ? startOfDay(new Date()) : null);
    setAnchor(startOfDay(new Date()));
  };

  const selectedEpisodes = selectedDay ? byDay.get(dayKey(selectedDay)) ?? [] : [];

  return (
    <div className="body-container show-tab">
      <div className="main-container lifted">
        <main className="calendar-page">
          <Heading text="Release Calendar" />

          <div className="calendar-toolbar">
            <div className="calendar-nav">
              <button onClick={() => move(-1)} title="Previous">
                <FontAwesomeIcon icon={faChevronLeft} />
              </button>
              <button
                className="calendar-today"
                onClick={() => {
                  setSelectedDay(mode === 'month' ? startOfDay(new Date()) : null);
                  setAnchor(startOfDay(new Date()));
                }}
              >
                Today
              </button>
              <button onClick={() => move(1)} title="Next">
                <FontAwesomeIcon icon={faChevronRight} />
              </button>
              <h2>{label}</h2>
            </div>
            <div className="calendar-options">
              <div className="calendar-modes">
                <button className={mode === 'month' ? 'active' : ''} onClick={() => setModeSaved('month')}>
                  Month
                </button>
                <button className={mode === 'week' ? 'active' : ''} onClick={() => setModeSaved('week')}>
                  This week
                </button>
              </div>
              <label className="calendar-toggle">
                <input
                  type="checkbox"
                  checked={onlyList}
                  onChange={() => {
                    STORE.set('calendar_only_list', !onlyList);
                    setOnlyList(!onlyList);
                  }}
                />
                <span>Only my list</span>
              </label>
            </div>
          </div>

          {episodes === null && !waiting && (
            <div className="calendar-loading">
              <Dots />
            </div>
          )}
          {(loadingMore || waiting > 0) && (
            <p className="calendar-status">
              {waiting > 0
                ? `AniList is busy (it limits how fast apps can load data). Continuing in ${waiting}s...`
                : `Loading... ${episodes?.length ?? 0} episodes so far`}
            </p>
          )}
          {error && (
            <p className="calendar-empty error">
              {error}{' '}
              <button className="calendar-retry" onClick={() => setReloadKey((k) => k + 1)}>
                Retry
              </button>
            </p>
          )}
          {episodes !== null && !error && !loadingMore && visible.length === 0 && (
            <p className="calendar-empty">
              {onlyList
                ? 'Nothing from your list airs in this period.'
                : 'No episodes air in this period.'}
            </p>
          )}

          {episodes !== null && (
            <>
              <div className={`calendar-grid ${mode}`}>
                {DAY_NAMES.map((name) => (
                  <div key={name} className="calendar-dayname">
                    {name}
                  </div>
                ))}
                {days.map((day) => {
                  const list = byDay.get(dayKey(day)) ?? [];
                  const outside = mode === 'month' && day.getMonth() !== anchor.getMonth();
                  const isToday = sameDay(day, today);
                  const isSelected = selectedDay && sameDay(day, selectedDay);
                  const shown = mode === 'month' ? list.slice(0, 3) : list;
                  return (
                    <div
                      key={dayKey(day)}
                      className={`calendar-day ${outside ? 'outside' : ''} ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}`}
                      onClick={() => mode === 'month' && list.length > 0 && setSelectedDay(day)}
                    >
                      <div className="calendar-date">
                        {mode === 'week' && <span>{DAY_NAMES[(day.getDay() + 6) % 7]} </span>}
                        {day.getDate()}
                        {list.length > 0 && <span className="calendar-count">{list.length}</span>}
                      </div>
                      <div className="calendar-day-items">
                        {shown.map((e) => (
                          <CalendarItem key={e.id} item={e} compact={mode === 'month'} />
                        ))}
                        {mode === 'month' && list.length > 3 && (
                          <span className="calendar-more">+{list.length - 3} more</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {mode === 'month' && selectedDay && (selectedEpisodes.length > 0 || !loadingMore) && (
                <section className="calendar-selected">
                  <h2>
                    {selectedDay.toLocaleDateString([], {
                      weekday: 'long',
                      month: 'long',
                      day: 'numeric',
                    })}{' '}
                    · {selectedEpisodes.length} episode{selectedEpisodes.length === 1 ? '' : 's'}
                  </h2>
                  <div className="calendar-selected-items">
                    {selectedEpisodes.map((e) => (
                      <CalendarItem key={e.id} item={e} />
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
};

export default Tab6;
