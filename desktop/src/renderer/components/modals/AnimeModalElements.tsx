import 'react-activity/dist/Dots.css';

import {
  faBookmark,
  faStar as faStarOutline,
  faCircleCheck,
  faCircleDot,
  faClock,
} from '@fortawesome/free-regular-svg-icons';
import {
  faBookmark as faBookmarkSolid,
  faBan,
  faCheck,
  faChevronDown,
  faChevronUp,
  faClosedCaptioning,
  faFilm,
  faMicrophone,
  faServer,
  faStar as faStarSolid,
  faStarHalfStroke,
  faHourglass,
  faPlay,
  faRotate,
  faStopwatch,
  faXmark,
  faTrash,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import DOMPurify from 'dompurify';
import React, { useContext, useEffect, useRef, useState } from 'react';

import { countryName } from '../../../constants/anilist';
import {
  deleteAnimeFromList,
  StudioRef,
  updateAnimeFromList,
} from '../../../modules/anilist/anilistApi';
import {
  capitalizeFirstLetter,
  getAvailableEpisodes,
  getEpisodes,
  getParsedFormat,
  getParsedSeasonYear,
  getParsedStatus,
  getProgress,
  getTimeUntilAiring,
  parseDescription,
} from '../../../modules/utils';
import { ListAnimeData } from '../../../types/anilistAPITypes';
import {
  MediaListStatus,
  MediaStatus,
} from '../../../types/anilistGraphQLTypes';
import { AuthContext } from '../../App';
import { ButtonCircle, ButtonMain } from '../Buttons';
import { PLAY_CHOICE_EVENT, DownloadButton } from '../Downloads';
import { ListStatusButton } from '../ListStatusMenu';
import { DOWNLOADS_EVENT, isDownloaded } from '../../../modules/downloads';
import { getRating, setRating } from '../../../modules/ratings';
import { getGroupedSourceOptions, getSourceOptions } from '../../tabs/Tab4';
import { groupColumns } from '../Select';
import { useTopLayer } from '../useTopLayer';
import { checkNativeSources, getSourceHealth } from '../../../modules/providers/fallback';
import { getSourceCategory } from '../../../modules/providers/custom';
import { stat } from 'fs';
import Store from 'electron-store';
import { EpisodeCounts, getEpisodeCounts } from '../../../modules/episodeCounts';
import {
  getLocalEntry,
  removeLocalEntry,
  setLocalStatus,
} from '../../../modules/localList';

/** not logged in to AniList: list buttons edit the local (imported) list */
// signed out, or the local copy of the AniList list is on (listMirror.ts)
const { usesLocalList } = require('../../../modules/listMirror');
import { Media } from '../../../types/anilistGraphQLTypes';

const store = new Store();

/** sub / dub counts for an anime (cached, shared with the poster badges) */
const useEpisodeCounts = (media: Media): EpisodeCounts | null => {
  const [counts, setCounts] = useState<EpisodeCounts | null>(null);
  useEffect(() => {
    let cancelled = false;
    getEpisodeCounts(media)
      .then((result) => !cancelled && setCounts(result))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [media.id]);
  return counts;
};

/** released sub / dub episodes, shown in the info line under the title */
export const AnimeModalAudioCounts: React.FC<{ listAnimeData: ListAnimeData }> = ({
  listAnimeData,
}) => {
  const counts = useEpisodeCounts(listAnimeData.media);
  if (!counts || (!counts.sub && !counts.dub)) return null;
  return (
    <>
      {!!counts.sub && (
        <li className="audio-count sub" title="Subbed episodes released">
          <FontAwesomeIcon className="i" icon={faClosedCaptioning} style={{ marginRight: 7 }} />
          {counts.sub} Sub
        </li>
      )}
      {!!counts.dub && (
        <li className="audio-count dub" title="Dubbed episodes released">
          <FontAwesomeIcon className="i" icon={faMicrophone} style={{ marginRight: 7 }} />
          {counts.dub} Dub
        </li>
      )}
    </>
  );
};

/**
 * Your rating (1-10 as five stars with halves). Ratings of 8+ drive the
 * Recommended page. Click your current rating again to clear it.
 */
export const AnimeModalRating: React.FC<{ listAnimeData: ListAnimeData }> = ({
  listAnimeData,
}) => {
  const media = listAnimeData.media;
  const [score, setScore] = useState<number | null>(() => getRating(media.id));
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover ?? score ?? 0;

  const valueAt = (star: number, event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const half = event.clientX - rect.left < rect.width / 2;
    return star * 2 - (half ? 1 : 0); // 1..10
  };

  return (
    <div className="anime-rating" onMouseLeave={() => setHover(null)}>
      <span className="anime-rating-label">Your rating</span>
      <div className="anime-rating-stars">
        {[1, 2, 3, 4, 5].map((star) => {
          const icon =
            shown >= star * 2 ? faStarSolid : shown >= star * 2 - 1 ? faStarHalfStroke : faStarOutline;
          return (
            <button
              key={star}
              onMouseMove={(event) => setHover(valueAt(star, event))}
              onClick={(event) => {
                const value = valueAt(star, event);
                const next = value === score ? null : value;
                setRating(media, next);
                setScore(next);
              }}
              title={`Rate ${star * 2 - 1} or ${star * 2} out of 10`}
            >
              <FontAwesomeIcon icon={icon} />
            </button>
          );
        })}
      </div>
      <span className="anime-rating-value">
        {shown ? `${shown}/10` : 'Not rated'}
        {score !== null && score >= 8 && !hover && ' · shapes your recommendations'}
      </span>
    </div>
  );
};

/** whether Local has this episode, as Sub or Dub (whichever is chosen) */
const LocalMark: React.FC<{ animeId: number; episode: number }> = ({ animeId, episode }) => {
  const ok = isDownloaded(animeId, episode, store.get('dubbed') === true);
  return (
    <span
      className={`source-health ${ok ? 'ok' : 'bad'}`}
      title={ok ? `Episode ${episode} is downloaded` : `Episode ${episode} isn't downloaded`}
    >
      {ok ? '✓' : '✗'}
    </span>
  );
};

/**
 * Source picker next to the Sub / Dub picker. Sets the selected source
 * (the same one as Settings > Sources), which Watch then uses.
 */
export const SourceSelect: React.FC<{
  listAnimeData?: ListAnimeData;
  /** the episode Watch would play (checked when the menu opens) */
  episode?: number;
}> = ({ listAnimeData, episode }) => {
  const [options, setOptions] = useState(getGroupedSourceOptions);
  // "Local" shows up once something is downloaded
  useEffect(() => {
    const refresh = () =>
      setOptions((old) => {
        const now = getGroupedSourceOptions();
        return now.length === old.length ? old : now;
      });
    refresh();
    window.addEventListener(DOWNLOADS_EVENT, refresh);
    return () => window.removeEventListener(DOWNLOADS_EVENT, refresh);
  }, []);
  // native sources: does each have this episode? (true / false / undefined = checking)
  const [health, setHealth] = useState<Record<string, boolean | undefined>>({});
  const sourceCount = getSourceOptions().length;
  const [current, setCurrent] = useState<string>(store.get('source_flag') as string);
  const [open, setOpen] = useState<boolean>(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useTopLayer(open, ref, { gap: 8 });

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  useEffect(() => {
    if (!open || !listAnimeData?.media?.id || !episode) return undefined;
    let active = true;
    const anilistId = listAnimeData.media.id;
    const known: Record<string, boolean | undefined> = {};
    options.forEach((o) => {
      if (!o.header) known[o.value] = getSourceHealth(anilistId, episode, o.value);
    });
    setHealth(known);
    checkNativeSources(listAnimeData, episode, (flag, ok) => {
      if (active) setHealth((previous) => ({ ...previous, [flag]: ok }));
    }).catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  if (sourceCount < 2) return null;
  const currentLabel =
    options.find((o) => !o.header && o.value === current)?.label ?? 'Source';

  return (
    <div className={`audio-select source-select ${open ? 'open' : ''}`} ref={ref}>
      <button
        className="audio-select-button"
        onClick={(event) => {
          event.stopPropagation();
          setOpen(!open);
        }}
        title="Choose the source"
      >
        <FontAwesomeIcon icon={faServer} />
        <span>{currentLabel}</span>
        <FontAwesomeIcon className="chevron" icon={open ? faChevronUp : faChevronDown} />
      </button>
      {open && (
        <div
          className="audio-select-menu source-columns"
          ref={menuRef}
          onClick={(event) => event.stopPropagation()}
        >
          {groupColumns(options).map((groups) => (
            <div className="source-column" key={groups[0].header?.value ?? ''}>
              {groups.map((group) => (
                <div className="option-group" key={group.header?.value ?? ''}>
                  {group.header && <div className="menu-header">{group.header.label}</div>}
                  {group.items.map((option) => (
                    <button
                      key={option.value}
                      className={option.value === current ? 'active' : ''}
                      onClick={() => {
                        store.set('source_flag', option.value);
                        window.dispatchEvent(new Event(PLAY_CHOICE_EVENT));
                        setCurrent(option.value);
                        setOpen(false);
                      }}
                    >
                      <span>{option.label}</span>
                      {getSourceCategory(option.value) === 'native' && episode && (
                        <span
                          className={`source-health ${
                            health[option.value] === undefined
                              ? 'checking'
                              : health[option.value]
                                ? 'ok'
                                : 'bad'
                          }`}
                          title={
                            health[option.value] === undefined
                              ? `Checking episode ${episode}...`
                              : health[option.value]
                                ? `Has episode ${episode}`
                                : `No stream for episode ${episode}`
                          }
                        >
                          {health[option.value] === undefined ? '…' : health[option.value] ? '✓' : '✗'}
                        </span>
                      )}
                      {getSourceCategory(option.value) === 'local' && episode && listAnimeData?.media.id && (
                        <LocalMark animeId={listAnimeData.media.id} episode={episode} />
                      )}
                      {option.value === current && <FontAwesomeIcon className="check" icon={faCheck} />}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/**
 * Sub / Dub picker next to the watch button. Sets the same "Watch dubbed"
 * setting as Settings > Sources, and shows how many episodes each has.
 */
export const AudioSelect: React.FC<{ listAnimeData: ListAnimeData }> = ({
  listAnimeData,
}) => {
  const counts = useEpisodeCounts(listAnimeData.media);
  const [dubbed, setDubbed] = useState<boolean>(store.get('dubbed') as boolean);
  // changed in the player
  useEffect(() => {
    const refresh = () => setDubbed(store.get('dubbed') as boolean);
    window.addEventListener(PLAY_CHOICE_EVENT, refresh);
    return () => window.removeEventListener(PLAY_CHOICE_EVENT, refresh);
  }, []);
  const [open, setOpen] = useState<boolean>(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useTopLayer(open, ref, { gap: 8 });

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (listAnimeData.media.status === 'NOT_YET_RELEASED') return null;

  const choose = (value: boolean) => {
    store.set('dubbed', value);
    setDubbed(value);
    window.dispatchEvent(new Event(PLAY_CHOICE_EVENT));
    setOpen(false);
  };

  const label = (isDub: boolean) => {
    const count = isDub ? counts?.dub : counts?.sub;
    return `${isDub ? 'Dub' : 'Sub'}${count ? ` · ${count}` : ''}`;
  };
  const noDub = counts !== null && !counts.dub;

  return (
    <div className={`audio-select ${open ? 'open' : ''}`} ref={ref}>
      <button
        className={`audio-select-button ${dubbed ? 'dub' : 'sub'}`}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(!open);
        }}
        title="Choose sub or dub"
      >
        <FontAwesomeIcon icon={dubbed ? faMicrophone : faClosedCaptioning} />
        <span>{label(dubbed)}</span>
        <FontAwesomeIcon className="chevron" icon={open ? faChevronUp : faChevronDown} />
      </button>
      {open && (
        <div className="audio-select-menu" ref={menuRef} onClick={(event) => event.stopPropagation()}>
          <button className={!dubbed ? 'active' : ''} onClick={() => choose(false)}>
            <FontAwesomeIcon icon={faClosedCaptioning} />
            <span>{label(false)}</span>
            {!dubbed && <FontAwesomeIcon className="check" icon={faCheck} />}
          </button>
          <button
            className={dubbed ? 'active' : ''}
            onClick={() => choose(true)}
            title={noDub ? 'No dub found for this anime' : undefined}
          >
            <FontAwesomeIcon icon={faMicrophone} />
            <span>{noDub ? 'Dub · none found' : label(true)}</span>
            {dubbed && <FontAwesomeIcon className="check" icon={faCheck} />}
          </button>
        </div>
      )}
    </div>
  );
};

export const AnimeModalStatus: React.FC<{
  status: MediaStatus | undefined;
}> = ({ status }) => {
  const style = getComputedStyle(document.body);
  const parsedStatus = getParsedStatus(status);

  return (
    <>
      {status === 'FINISHED' && (
        <li>
          <FontAwesomeIcon
            className="i"
            icon={faCircleCheck}
            style={{ marginRight: 7 }}
          />
          {parsedStatus}
        </li>
      )}
      {status === 'RELEASING' && (
        <li style={{ color: style.getPropertyValue('--color-success') }}>
          <FontAwesomeIcon
            className="i"
            icon={faCircleDot}
            style={{ marginRight: 7 }}
          />
          {parsedStatus}
        </li>
      )}
      {status === 'NOT_YET_RELEASED' && (
        <li style={{ color: style.getPropertyValue('--color-alert') }}>
          <FontAwesomeIcon
            className="i"
            icon={faClock}
            style={{ marginRight: 7 }}
          />
          {parsedStatus}
        </li>
      )}
      {(status === 'CANCELLED' || status === 'HIATUS') && (
        <li style={{ color: style.getPropertyValue('--color-warning') }}>
          <FontAwesomeIcon
            className="i"
            icon={faBan}
            style={{ marginRight: 7 }}
          />
          {parsedStatus}
        </li>
      )}
    </>
  );
};

export interface StudioFilter {
  id: number;
  name: string;
  /** only what it animated, not what it helped produce */
  main: boolean;
}

export interface SearchFilter {
  genre?: string;
  tag?: string;
  season?: string;
  year?: number;
  studio?: StudioFilter;
  /** country code: JP, CN, KR... */
  country?: string;
}

/** opens the Search tab with this filter selected (App.tsx listens) */
export const openSearchWith = (filter: SearchFilter) =>
  window.dispatchEvent(new CustomEvent('open-search', { detail: filter }));

/**
 * An info line ("Other titles: ...") that folds to a few lines when it's
 * long, with a Show more / Show less toggle.
 */
export const ExpandableInfo: React.FC<{
  label: string;
  lines?: number;
  children: React.ReactNode;
}> = ({ label, lines = 3, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const check = () => {
      if (!expanded) setOverflows(el.scrollHeight > el.clientHeight + 2);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [children, expanded]);

  return (
    <div className="additional-info expandable-info">
      <div
        ref={ref}
        className={`expandable-body ${expanded ? 'expanded' : ''}`}
        style={expanded ? undefined : { WebkitLineClamp: lines }}
      >
        {`${label}: `}
        {children}
      </div>
      {(overflows || expanded) && (
        <button
          className="expandable-toggle"
          onClick={(event) => {
            event.stopPropagation();
            setExpanded(!expanded);
          }}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
};

const joined = (items: React.ReactNode[]) =>
  items.map((item, index) => (
    <React.Fragment key={index}>
      {item}
      {index !== items.length - 1 && ', '}
    </React.Fragment>
  ));

export const AnimeModalGenres: React.FC<{
  genres: string[];
  onSearch?: (filter: SearchFilter) => void;
}> = ({ genres, onSearch }) => {
  if (!genres?.length) return null;
  return (
    <ExpandableInfo label="Genres" lines={2}>
      {joined(
        genres.map((genre) => (
          <span
            key={genre}
            className="info-link"
            title={`Search ${genre} anime`}
            onClick={() => onSearch?.({ genre })}
          >
            {genre}
          </span>
        )),
      )}
    </ExpandableInfo>
  );
};

export const AnimeModalTags: React.FC<{
  tags: { name: string; rank: number; isAdult: boolean }[];
  onSearch?: (filter: SearchFilter) => void;
}> = ({ tags, onSearch }) => {
  const showAdult = store.get('adult_content') !== false;
  const visible = tags.filter((tag) => showAdult || !tag.isAdult);
  if (!visible.length) return null;
  return (
    <ExpandableInfo label="Tags" lines={2}>
      {joined(
        visible.map((tag) => (
          <span
            key={tag.name}
            className="info-link"
            title={`${tag.rank}% relevant · search ${tag.name} anime`}
            onClick={() => onSearch?.({ tag: tag.name })}
          >
            {tag.name}
          </span>
        )),
      )}
    </ExpandableInfo>
  );
};

/** "Studios" (main) and "Producers" */
export const AnimeModalStudios: React.FC<{
  label: string;
  studios: StudioRef[];
  main: boolean;
  onSearch?: (filter: SearchFilter) => void;
}> = ({ label, studios, main, onSearch }) => {
  if (!studios?.length) return null;
  return (
    <ExpandableInfo label={label} lines={2}>
      {joined(
        studios.map(({ id, name }) => (
          <span
            key={id}
            className="info-link"
            title={`Search anime by ${name}`}
            onClick={() => onSearch?.({ studio: { id, name, main } })}
          >
            {name}
          </span>
        )),
      )}
    </ExpandableInfo>
  );
};

/** "Released on: Fall 2026" */
export const AnimeModalRelease: React.FC<{
  media: ListAnimeData['media'];
  onSearch?: (filter: SearchFilter) => void;
}> = ({ media, onSearch }) => {
  const text = `${capitalizeFirstLetter(media.season ?? '?')} ${getParsedSeasonYear(media)}`;
  const known = !!media.season || !!media.seasonYear;
  return (
    <p className="additional-info">
      {'Released on: '}
      <span
        className={known ? 'info-link' : undefined}
        title={known ? `Search anime from ${text.replace('?', '').trim()}` : undefined}
        onClick={
          known
            ? () => onSearch?.({ season: media.season ?? undefined, year: media.seasonYear ?? undefined })
            : undefined
        }
      >
        {text}
      </span>
    </p>
  );
};

/** "Country of origin: Japan" */
export const AnimeModalCountry: React.FC<{
  country?: string;
  onSearch?: (filter: SearchFilter) => void;
}> = ({ country, onSearch }) => {
  if (!country) return null;
  const name = countryName(country);
  return (
    <p className="additional-info">
      {'Country of origin: '}
      <span
        className="info-link"
        title={`Search anime from ${name}`}
        onClick={() => onSearch?.({ country })}
      >
        {name}
      </span>
    </p>
  );
};

export const AnimeModalOtherTitles: React.FC<{
  synonyms: string[];
}> = ({ synonyms }) => {
  if (!synonyms?.length) return null;
  return (
    <ExpandableInfo label="Other titles" lines={3}>
      {joined(synonyms.map((title, index) => <span key={index}>{title}</span>))}
    </ExpandableInfo>
  );
};

export const AnimeModalEpisodes: React.FC<{
  listAnimeData: ListAnimeData;
}> = ({ listAnimeData }) => {
  const format = getParsedFormat(listAnimeData.media.format);
  const duration = listAnimeData.media.duration;
  const status = getParsedStatus(listAnimeData.media.status);
  const availableEpisodes = getAvailableEpisodes(listAnimeData.media);
  const episodes = getEpisodes(listAnimeData.media);

  return (
    <li>
      {format === 'Movie' ? (
        <>
          <FontAwesomeIcon
            className="i"
            icon={faStopwatch}
            style={{ marginRight: 7 }}
          />
          {duration} Minutes
        </>
      ) : (
        <>
          <FontAwesomeIcon
            className="i"
            icon={faFilm}
            style={{ marginRight: 7 }}
          />
          {availableEpisodes || '?'}{' '}
          {status === 'Releasing' && ` / ${episodes || '?'}`} Episodes
        </>
      )}
    </li>
  );
};

export const AnimeModalDescription: React.FC<{
  listAnimeData: ListAnimeData;
}> = ({ listAnimeData }) => {
  const descriptionRef = useRef<HTMLDivElement>(null);

  const [fullText, setFullText] = useState<boolean>(false);
  const [ellipsis, setEllpisis] = useState<boolean>(false);

  const handleToggleFullText = () => {
    setFullText(!fullText);
  };

  const isEllipsisActive = () =>
    descriptionRef.current?.scrollHeight! >
    descriptionRef.current?.clientHeight!;

  useEffect(() => {
    setTimeout(() => {
      isEllipsisActive();
    }, 100);
  });

  return (
    <>
      <div
        ref={descriptionRef}
        className={`description ${fullText ? '' : 'cropped'}`}
        onClick={handleToggleFullText}
        dangerouslySetInnerHTML={{
          __html: DOMPurify.sanitize(
            parseDescription(listAnimeData.media.description ?? ''),
          ),
        }}
      ></div>
      <span></span>
      <span
        // className="show-more show-element"
        className={`show-more ${ellipsis ? 'show-element' : ''}`}
        onClick={handleToggleFullText}
      >
        {fullText ? (
          <>
            <FontAwesomeIcon
              className="i"
              icon={faChevronUp}
              style={{ marginRight: 7 }}
            />
            Show less
          </>
        ) : (
          <>
            <FontAwesomeIcon
              className="i"
              icon={faChevronDown}
              style={{ marginRight: 7 }}
            />
            Show more
          </>
        )}
      </span>
    </>
  );
};

export const AnimeModalWatchButtons: React.FC<{
  listAnimeData: ListAnimeData;
  localProgress?: number;
  onPlay: (episode: number) => void;
  loading: boolean;
}> = ({ listAnimeData, localProgress, onPlay, loading = false }) => {
  const logged = useContext(AuthContext);

  const [progress, setProgress] = useState<number | undefined>(
    getProgress(listAnimeData.media),
  );

  const [listStatus, setListStatus] = useState<MediaListStatus | undefined>(
    usesLocalList()
      ? getLocalEntry(listAnimeData.media.id)?.status
      : listAnimeData.media.mediaListEntry?.status,
  );

  // const progress = getProgress(listAnimeData.media);
  const counts = useEpisodeCounts(listAnimeData.media);
  const episodes = getEpisodes(listAnimeData.media);
  const availableEpisodes = getAvailableEpisodes(listAnimeData.media);
  const timeUntilAiring = getTimeUntilAiring(listAnimeData.media);

  useEffect(() => {
    if (localProgress) setProgress(localProgress);
  }, [localProgress]);

  const handleListStatusChange = (status: MediaListStatus | undefined) => {
    setListStatus(status);
  };

  // changed from a card's right-click menu while this page is closed
  useEffect(() => {
    const onChange = (event: Event) => {
      if (usesLocalList()) {
        setListStatus(getLocalEntry(listAnimeData.media.id)?.status);
        return;
      }
      const { mediaId, entryId, status } = (event as CustomEvent).detail ?? {};
      const entry = listAnimeData.media.mediaListEntry?.id;
      if (mediaId === listAnimeData.media.id || (entryId && entryId === entry))
        setListStatus(status ?? undefined);
    };
    window.addEventListener('list-changed', onChange);
    return () => window.removeEventListener('list-changed', onChange);
  }, [listAnimeData.media.id]);

  return logged ? (
    <div className="watch-buttons">
      {listAnimeData.media.status !== 'NOT_YET_RELEASED' && (
        <>
          {progress === 0 && (
            <ButtonMain
              text="Watch now"
              icon={faPlay}
              tint="light"
              shadow
              onClick={() => onPlay(1)}
            />
          )}

          {progress === availableEpisodes && timeUntilAiring ? (
            <ButtonMain
              text={`${timeUntilAiring.days}d ${timeUntilAiring.hours}h ${timeUntilAiring.minutes}m`}
              icon={faHourglass}
              tint="light"
              shadow
              disabled
            />
          ) : (
            progress === episodes && (
              <ButtonMain
                text="Watch again"
                icon={faRotate}
                tint="light"
                shadow
                onClick={() => onPlay(1)}
              />
            )
          )}

          {progress !== 0 &&
            progress !== episodes &&
            progress !== availableEpisodes && (
              <ButtonMain
                text={`Resume from Ep. ${progress! + 1}`}
                icon={faPlay}
                tint="light"
                shadow
                onClick={() => onPlay(progress! + 1)}
              />
            )}
        </>
      )}

      <AudioSelect listAnimeData={listAnimeData} />
      <SourceSelect
        listAnimeData={listAnimeData}
        episode={
          progress && availableEpisodes && progress < availableEpisodes ? progress + 1 : 1
        }
      />
      <DownloadButton
        media={listAnimeData.media}
        episode={progress && availableEpisodes && progress < availableEpisodes ? progress + 1 : 1}
        released={availableEpisodes ?? 0}
        dubs={counts?.dub}
      />

      <ListStatusButton
        media={listAnimeData.media}
        status={listStatus}
        onStatusChange={handleListStatusChange}
      />
    </div>
  ) : (
    <div className="watch-buttons">
      <ButtonMain
        text="Watch now"
        icon={faPlay}
        tint="light"
        shadow
        onClick={() => onPlay(1)}
      />
      <AudioSelect listAnimeData={listAnimeData} />
      <SourceSelect listAnimeData={listAnimeData} episode={1} />
      <DownloadButton
        media={listAnimeData.media}
        episode={1}
        released={availableEpisodes ?? 0}
        dubs={counts?.dub}
      />
      <ListStatusButton
        media={listAnimeData.media}
        status={listStatus}
        onStatusChange={handleListStatusChange}
      />
    </div>
  );
};

export const IsInListButton: React.FC<{
  listAnimeData: ListAnimeData;
  listStatus?: MediaListStatus | undefined;
  onListStatusChange: (status: MediaListStatus | undefined) => void;
}> = ({ listAnimeData, listStatus, onListStatusChange }) => {
  const [inList, setInList] = useState<boolean>(false);
  const [listId, setListId] = useState<number | undefined>(
    listAnimeData.media.mediaListEntry?.id,
  );

  const removeFromList = () => {
    if (usesLocalList()) {
      removeLocalEntry(listAnimeData.media.id);
      setInList(false);
      onListStatusChange(undefined);
      return;
    }
    deleteAnimeFromList(listId).then((deleted) => {
      if (deleted) {
        setInList(false);
        onListStatusChange(undefined);
      }
    });
  };

  const addToList = () => {
    if (usesLocalList()) {
      setLocalStatus(listAnimeData.media, 'PLANNING');
      setInList(true);
      onListStatusChange('PLANNING');
      return;
    }
    updateAnimeFromList(listAnimeData.media.id, 'PLANNING').then((data) => {
      if (data) {
        setListId(data);
        setInList(true);
        onListStatusChange('PLANNING');
      }
    });
  };

  useEffect(() => {
    setInList(listStatus === 'PLANNING');
  }, []);

  return (
    <ButtonCircle
      icon={inList ? faBookmarkSolid : faBookmark}
      tint="empty"
      shadow
      tooltipText={inList ? 'Remove from list' : 'Add to list'}
      onClick={inList ? removeFromList : addToList}
    />
  );
};

export const RemoveButton: React.FC<{
  listAnimeData: ListAnimeData;
  listStatus?: MediaListStatus | undefined;
  onListStatusChange: (status: MediaListStatus | undefined) => void;
}> = ({ listAnimeData, listStatus, onListStatusChange }) => {
  const markAsCompleted = () => {
    if (usesLocalList()) {
      setLocalStatus(listAnimeData.media, 'COMPLETED');
      onListStatusChange('COMPLETED');
      return;
    }
    updateAnimeFromList(listAnimeData.media.id, 'COMPLETED').then((data) => {
      if (data) {
        onListStatusChange('COMPLETED');
      }
    });
  };

  const removeFromList = () => {
    if (usesLocalList()) {
      removeLocalEntry(listAnimeData.media.id);
      onListStatusChange(undefined);
      return;
    }
    deleteAnimeFromList(listAnimeData.media.mediaListEntry?.id).then((deleted) => {
      if (deleted) onListStatusChange(undefined);
    });
  };

  const markAsDropped = () => {
    if (usesLocalList()) {
      setLocalStatus(listAnimeData.media, 'DROPPED');
      onListStatusChange('DROPPED');
      return;
    }
    updateAnimeFromList(listAnimeData.media.id, 'DROPPED').then((data) => {
      if (data) {
        onListStatusChange('DROPPED');
      }
    });
  };

  return (
    <ButtonCircle
      icon={faXmark}
      tint="empty"
      hoverButtons={[
        { icon: faCheck, text: 'Completed', action: markAsCompleted },
        { icon: faBan, text: 'Dropped', action: markAsDropped },
        { icon: faTrash, text: 'Remove from list', action: removeFromList },
      ]}
      shadow
    />
  );
};
