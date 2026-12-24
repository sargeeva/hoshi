import 'react-activity/dist/Dots.css';

import {
  faCircleDot,
  faMagnifyingGlass,
  faMicrophone,
  faSliders,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Store from 'electron-store';
import React, { useContext, useEffect, useRef, useState } from 'react';
import Dots from 'react-activity/dist/Dots';
import { useLocation } from 'react-router-dom';

import {
  COUNTRIES,
  countryName,
  FORMATS,
  GENRES,
  RELEASE_STATUSES,
  SEASONS,
  SORTS,
} from '../../constants/anilist';
import { getStudioAnimeIds, searchFilteredAnime } from '../../modules/anilist/anilistApi';
import { getEpisodeCounts } from '../../modules/episodeCounts';
import { animeDataToListAnimeData } from '../../modules/utils';
import { ListAnimeData } from '../../types/anilistAPITypes';
import { PageInfo } from '../../types/anilistGraphQLTypes';
import { ViewerIdContext } from '../App';
import AnimeEntry from '../components/AnimeEntry';
import type { SearchFilter, StudioFilter } from '../components/modals/AnimeModalElements';
import Select from '../components/Select';
import StudioPicker from '../components/StudioPicker';
import TagPicker from '../components/TagPicker';

const store = new Store();

const STATUS_LABELS: Record<string, string> = {
  RELEASING: 'Airing',
  FINISHED: 'Finished',
  NOT_YET_RELEASED: 'Upcoming',
  HIATUS: 'On hiatus',
  CANCELLED: 'Cancelled',
};
const FORMAT_LABELS: Record<string, string> = { TV: 'TV' };
/** countries with a chip of their own; go together with a format (donghua movies) */
const COUNTRY_CHIPS = [
  { value: 'CN', label: 'Donghua', title: 'Chinese anime' },
  { value: 'KR', label: 'Hanguk aeni', title: '한국 애니: Korean anime' },
];
const SORT_OPTIONS = [
  { value: '', label: 'Best match' },
  ...SORTS.filter((s) => s.value !== ''),
];
const DEBOUNCE_MS = 450;

const labelOf = (list: { value: string; label: string }[], value: string) =>
  list.find((item) => item.value === value)?.label ?? value;

/**
 * Search: one big search-as-you-type bar, one-click format / status chips,
 * a collapsible panel for genres (several at once), season, year and tag,
 * and removable pills for everything that's on. With nothing set it shows
 * what's popular right now.
 */
const Tab3: React.FC = () => {
  const viewerId = useContext(ViewerIdContext);
  const showAdult = store.get('adult_content') !== false;
  const hideHentai = store.get('hide_hentai') !== false;

  const [title, setTitle] = useState('');
  const [genres, setGenres] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [season, setSeason] = useState('');
  const [year, setYear] = useState('');
  // studios and producers: anime by any of them
  const [studios, setStudios] = useState<StudioFilter[]>([]);
  const [format, setFormat] = useState('');
  const [country, setCountry] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('');
  // AniList has no dub info: with "Dub" on, each result's dub count (the
  // same one as the purple badge) is looked up and only dubbed ones shown
  const [dubOnly, setDubOnly] = useState(false);
  const [dubCounts, setDubCounts] = useState<Record<number, number>>({});
  const [panelOpen, setPanelOpen] = useState(false);

  const [results, setResults] = useState<ListAnimeData[] | undefined>(undefined);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [hasNextPage, setHasNextPage] = useState(false);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  // bumps on every new search so late results are ignored
  const searchId = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const panelCount =
    genres.length + tags.length + studios.length + (season ? 1 : 0) + (year ? 1 : 0) + (country ? 1 : 0);
  const anyFilter = panelCount > 0 || !!format || !!country || !!status || dubOnly;
  const isBrowsing = !title.trim() && !anyFilter;

  const getArgs = async () => {
    const lists = await Promise.all(
      studios.map(async ({ id, main }) => {
        const ids = await getStudioAnimeIds(id, main);
        // called a studio, but never the main one on anything
        return ids.length || !main ? ids : getStudioAnimeIds(id, false);
      }),
    );
    const studioIds = studios.length ? [...new Set(lists.flat())] : null;
    const hentaiOnly = format === 'HENTAI' && showAdult && !hideHentai;
    const genreList = hentaiOnly ? [...genres, 'Hentai'] : genres;
    // with no text and no sort picked, show the most popular first
    const effectiveSort = sort || (title.trim() ? '' : 'POPULARITY_DESC');
    return [
      // JSON.stringify quotes and escapes (titles can contain " or )
      title.trim() ? `search: ${JSON.stringify(title.trim())}` : '',
      genreList.length ? `genre_in: ${JSON.stringify(genreList)}` : '',
      tags.length ? `tag_in: ${JSON.stringify(tags)}` : '',
      studioIds ? `id_in: ${JSON.stringify(studioIds)}` : '',
      season ? `season: ${season}` : '',
      /^\d{4}$/.test(year) ? `seasonYear: ${year}` : '',
      format && !hentaiOnly ? `format: ${format}` : '',
      country ? `countryOfOrigin: ${country}` : '',
      status ? `status: ${status}` : '',
      effectiveSort ? `sort: ${effectiveSort}` : '',
      hentaiOnly ? 'isAdult: true' : showAdult ? '' : 'isAdult: false',
      hideHentai && showAdult ? 'genre_not_in: ["Hentai"]' : '',
      'type: ANIME',
    ]
      .filter((item) => item !== '')
      .join(', ');
  };

  const runSearch = async () => {
    const id = ++searchId.current;
    setResults(undefined);
    setError('');
    setHasNextPage(false);
    setPage(1);
    try {
      const args = await getArgs();
      if (id !== searchId.current) return;
      const data = await searchFilteredAnime(args, viewerId, 1);
      if (id !== searchId.current) return;
      const info = data.pageInfo as PageInfo;
      setResults(animeDataToListAnimeData(data));
      setTotal((info as any)?.total ?? null);
      setHasNextPage(!!info?.hasNextPage);
      setPage(2);
    } catch (err) {
      console.log('Search failed: ' + err);
      if (id !== searchId.current) return;
      setResults([]);
      setTotal(null);
      setError('Search failed. AniList may be busy, try again in a moment.');
    }
  };

  // opened from a genre / tag / season / studio link on an info page: start fresh with it
  const location = useLocation();
  useEffect(() => {
    const filter = location.state as SearchFilter | null;
    if (!filter || !(filter.genre || filter.tag || filter.season || filter.year || filter.studio || filter.country)) return;
    setTitle('');
    setSeason(filter.season ?? '');
    setYear(filter.year ? String(filter.year) : '');
    setStudios(filter.studio ? [filter.studio] : []);
    setDubOnly(false);
    setFormat('');
    setCountry(filter.country ?? '');
    setStatus('');
    setSort('');
    setGenres(filter.genre ? [filter.genre] : []);
    setTags(filter.tag ? [filter.tag] : []);
    setPanelOpen(true);
  }, [location.key]);

  // search as you type / click: wait for a short pause, then search
  useEffect(() => {
    const timer = setTimeout(runSearch, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [title, genres, tags, season, year, studios, format, country, status, sort]);

  // Ctrl+K (or /) jumps to the search bar
  useEffect(() => {
    // on the phone this would pop the keyboard up on every visit
    if ((process as any).platform !== 'android') inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      const typing = (event.target as HTMLElement)?.tagName === 'INPUT';
      if ((event.ctrlKey && event.key.toLowerCase() === 'k') || (event.key === '/' && !typing)) {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const loadMore = async () => {
    if (!hasNextPage || loadingMore || !results) return;
    const id = searchId.current;
    setLoadingMore(true);
    try {
      const data = await searchFilteredAnime(await getArgs(), viewerId, page);
      if (id === searchId.current) {
        const info = data.pageInfo as PageInfo;
        setResults((current) => (current ?? []).concat(animeDataToListAnimeData(data)));
        setHasNextPage(!!info?.hasNextPage);
        setPage(page + 1);
      }
    } catch (err) {
      console.log('Loading more results failed: ' + err);
    }
    setLoadingMore(false);
  };

  // look up dub counts for results not checked yet
  useEffect(() => {
    if (!dubOnly || !results) return;
    results.forEach(({ media }) => {
      const id = media.id as number;
      if (!id || id in dubCounts) return;
      setDubCounts((map) => ({ ...map, [id]: -1 })); // -1 = checking
      getEpisodeCounts(media)
        .then((counts) => setDubCounts((map) => ({ ...map, [id]: counts?.dub ?? 0 })))
        .catch(() => setDubCounts((map) => ({ ...map, [id]: 0 })));
    });
  }, [dubOnly, results]);

  const shownResults =
    dubOnly && results
      ? results.filter((item) => (dubCounts[item.media.id as number] ?? 0) > 0)
      : results;
  const checkingDubs =
    dubOnly && !!results && results.some((item) => (dubCounts[item.media.id as number] ?? -1) < 0);

  // few dubbed titles on the pages so far: fetch the next page
  useEffect(() => {
    if (dubOnly && results && !checkingDubs && hasNextPage && !loadingMore && page <= 8 && (shownResults?.length ?? 0) < 24)
      loadMore();
  }, [dubOnly, results, checkingDubs, hasNextPage, loadingMore]);

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const target = event.currentTarget;
    if (target.scrollHeight - target.scrollTop - target.offsetHeight < 400) loadMore();
  };

  const clearAll = () => {
    setGenres([]);
    setTags([]);
    setSeason('');
    setYear('');
    setStudios([]);
    setFormat('');
    setCountry('');
    setStatus('');
    setSort('');
    setDubOnly(false);
  };

  const toggleGenre = (genre: string) =>
    setGenres((list) =>
      list.includes(genre) ? list.filter((g) => g !== genre) : [...list, genre],
    );

  const formats = FORMATS.filter(
    (f) => f.value !== '' && (f.value !== 'HENTAI' || (showAdult && !hideHentai)),
  );
  const statuses = RELEASE_STATUSES.filter((s) => s.value !== '');

  const pills: { key: string; label: string; remove: () => void }[] = [
    ...(format
      ? [{ key: 'format', label: labelOf(FORMATS, format), remove: () => setFormat('') }]
      : []),
    ...(country
      ? [{ key: 'country', label: COUNTRY_CHIPS.find((c) => c.value === country)?.label ?? countryName(country), remove: () => setCountry('') }]
      : []),
    ...(status
      ? [{ key: 'status', label: STATUS_LABELS[status] ?? status, remove: () => setStatus('') }]
      : []),
    ...genres.map((g) => ({ key: `genre-${g}`, label: g, remove: () => toggleGenre(g) })),
    ...tags.map((t) => ({
      key: `tag-${t}`,
      label: `#${t}`,
      remove: () => setTags((list) => list.filter((x) => x !== t)),
    })),
    ...(season
      ? [{ key: 'season', label: labelOf(SEASONS, season), remove: () => setSeason('') }]
      : []),
    ...(year ? [{ key: 'year', label: year, remove: () => setYear('') }] : []),
    ...studios.map(({ id, name }) => ({
      key: `studio-${id}`,
      label: name,
      remove: () => setStudios((list) => list.filter((x) => x.id !== id)),
    })),
    ...(dubOnly ? [{ key: 'dub', label: 'Dub', remove: () => setDubOnly(false) }] : []),
  ];

  // AniList says 5000 for any list longer than a page or so: only count what's loaded then
  const loaded = results?.length ?? 0;
  const count = hasNextPage ? (total ?? 0) : loaded;
  const countText = !results || error
    ? ''
    : hasNextPage && (count >= 5000 || count <= loaded)
      ? `${loaded.toLocaleString()}+ results`
      : `${count.toLocaleString()} result${count === 1 ? '' : 's'}`;

  return (
    <div className="body-container show-tab" onScroll={handleScroll}>
      <div className="main-container">
        <main className="search-v2">
          <div className="search-top">
            <label className={`search-bar${title ? ' has-text' : ''}`}>
              <FontAwesomeIcon className="i" icon={faMagnifyingGlass} />
              <input
                ref={inputRef}
                type="text"
                placeholder="Search anime, like Frieren or Mushishi"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setTitle('');
                }}
              />
              {title ? (
                <button className="clear-text" onClick={() => setTitle('')} title="Clear text">
                  <FontAwesomeIcon icon={faXmark} />
                </button>
              ) : (
                <span className="kbd">Ctrl K</span>
              )}
            </label>
            <button
              className={`filters-toggle${panelOpen ? ' open' : ''}`}
              onClick={() => setPanelOpen(!panelOpen)}
            >
              <FontAwesomeIcon icon={faSliders} />
              Filters
              {panelCount > 0 && <span className="count">{panelCount}</span>}
            </button>
          </div>

          <div className="quick-chips">
            <button
              className={`chip${!format && !country ? ' on' : ''}`}
              onClick={() => {
                setFormat('');
                setCountry('');
              }}
            >
              All
            </button>
            {formats.map((f) => (
              <button
                key={f.value}
                className={`chip${format === f.value ? ' on' : ''}`}
                onClick={() => setFormat(format === f.value ? '' : f.value)}
              >
                {FORMAT_LABELS[f.value] ?? f.label}
              </button>
            ))}
            {COUNTRY_CHIPS.map((c) => (
              <button
                key={c.value}
                className={`chip${country === c.value ? ' on' : ''}`}
                onClick={() => setCountry(country === c.value ? '' : c.value)}
                title={c.title}
              >
                {c.label}
              </button>
            ))}
            <span className="chip-divider" />
            {statuses.map((s) => (
              <button
                key={s.value}
                className={`chip${status === s.value ? ' on' : ''}`}
                onClick={() => setStatus(status === s.value ? '' : s.value)}
              >
                {s.value === 'RELEASING' && (
                  <FontAwesomeIcon className="airing-dot" icon={faCircleDot} />
                )}
                {STATUS_LABELS[s.value] ?? s.label}
              </button>
            ))}
            <span className="chip-divider" />
            <button
              className={`chip${dubOnly ? ' on' : ''}`}
              onClick={() => setDubOnly(!dubOnly)}
              title="Only anime with an English dub"
            >
              <FontAwesomeIcon icon={faMicrophone} /> Dub
            </button>
          </div>

          {panelOpen && (
            <div className="filter-panel">
              <div className="filter-group genres">
                <h4>Genres</h4>
                <div className="chips">
                  {GENRES.filter((g) => g.value !== '').map((g) => (
                    <button
                      key={g.value}
                      className={`chip${genres.includes(g.value) ? ' on' : ''}`}
                      onClick={() => toggleGenre(g.value)}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="filter-row">
                <div className="filter-group">
                  <h4>Season</h4>
                  <div className="chips">
                    {SEASONS.filter((s) => s.value !== '').map((s) => (
                      <button
                        key={s.value}
                        className={`chip${season === s.value ? ' on' : ''}`}
                        onClick={() => setSeason(season === s.value ? '' : s.value)}
                      >
                        {s.label}
                      </button>
                    ))}
                    <input
                      className="year-input"
                      type="number"
                      placeholder="Year"
                      min={1940}
                      max={2100}
                      value={year}
                      onChange={(event) => setYear(event.target.value.slice(0, 4))}
                    />
                  </div>
                </div>
                <div className="filter-group">
                  <h4>Country of origin</h4>
                  <div className="chips">
                    {COUNTRIES.map((c) => (
                      <button
                        key={c.value}
                        className={`chip${country === c.value ? ' on' : ''}`}
                        onClick={() => setCountry(country === c.value ? '' : c.value)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="filter-group tag">
                  <h4>Tags</h4>
                  <TagPicker values={tags} showAdult={showAdult} onChange={setTags} />
                </div>
                <div className="filter-group tag">
                  <h4>Studios and producers</h4>
                  <StudioPicker values={studios} onChange={setStudios} />
                </div>
              </div>
            </div>
          )}

          <div className="results-bar">
            <div className="pills">
              {isBrowsing && <span className="browsing">Popular right now</span>}
              {pills.map((pill) => (
                <button key={pill.key} className="pill" onClick={pill.remove} title="Remove">
                  {pill.label}
                  <FontAwesomeIcon icon={faXmark} />
                </button>
              ))}
              {pills.length > 0 && (
                <button className="clear-all" onClick={clearAll}>
                  Clear all
                </button>
              )}
            </div>
            <div className="right">
              {!isBrowsing && !dubOnly && countText && <span className="count">{countText}</span>}
              {dubOnly && (
                <span className="count">
                  {checkingDubs || loadingMore
                    ? 'Checking for dubs...'
                    : `${shownResults?.length ?? 0} with a dub`}
                </span>
              )}
              <Select
                className="sort-select"
                options={SORT_OPTIONS}
                selectedValue={sort}
                onChange={(value: string) => setSort(value)}
                width={170}
                zIndex={5}
              />
            </div>
          </div>

          {error && <p className="search-message error">{error}</p>}
          {shownResults && shownResults.length === 0 && !error && !checkingDubs && !loadingMore && (
            <p className="search-message">
              Nothing matches that. Try a different spelling or remove a filter.
            </p>
          )}

          <div className="entries-container">
            {!results || (dubOnly && shownResults?.length === 0 && (checkingDubs || loadingMore)) ? (
              <div className="activity-indicator">
                <Dots />
              </div>
            ) : (
              (shownResults ?? []).map((value, index) => (
                <AnimeEntry key={`${value.media.id}-${index}`} listAnimeData={value} />
              ))
            )}
          </div>
          {loadingMore && (
            <div className="load-more">
              <Dots />
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

export default Tab3;
