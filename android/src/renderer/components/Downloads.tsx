import './styles/Downloads.css';

import {
  faCheck,
  faChevronLeft,
  faChevronRight,
  faClosedCaptioning,
  faDownload,
  faFolderOpen,
  faTriangleExclamation,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Store from 'electron-store';
import React, { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import {
  cancelDownloads,
  downloadEpisodes,
  DownloadItem,
  DOWNLOADS_EVENT,
  getDownloadItem,
  getDownloadQueue,
  getDownloads,
  isDownloaded,
  isOffline,
  keptOf,
  openDownloadFolder,
  refreshDownloads,
  retryDownload,
  startDownloads,
  stopDownloads,
} from '../../modules/downloads';
import {
  getDownloadFolder,
  getDownloadQuality,
  isDownloadsOn,
  setDownloadFolder,
  setDownloadQuality,
  setDownloadsOn,
} from '../../modules/downloadSettings';
import {
  getDownloadSubtitles,
  setDownloadSubtitles,
  SUBTITLE_LANGUAGES,
  SubtitleChoice,
  subtitleChoiceText,
} from '../../modules/downloadSubtitles';
import { TORRENT_SOURCE_FLAG } from '../../modules/providers/custom';
import { Media } from '../../types/anilistGraphQLTypes';
import { CheckboxElement, Disclosure, Element, Extra, Group, SelectElement } from './SettingsKit';
import { useTopLayer } from './useTopLayer';

/** Downloads (Settings > Experiments): the anime page's buttons and the settings */

const STORE = new Store();
/** sent by the Sub / Dub and source pickers */
export const PLAY_CHOICE_EVENT = 'play-choice';
/** torrents can't be downloaded this way: no buttons while they're the source */
const isOffered = () => isDownloadsOn() && STORE.get('source_flag') !== TORRENT_SOURCE_FLAG;

const useRefresh = (...events: string[]) => {
  const [, setCount] = useState(0);
  useEffect(() => {
    const refresh = () => setCount((n) => n + 1);
    events.forEach((name) => window.addEventListener(name, refresh));
    return () => events.forEach((name) => window.removeEventListener(name, refresh));
  }, []);
};

const sizeText = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

const stateText = (item: DownloadItem) => {
  const kept = Math.floor(keptOf(item) * 100);
  const saved = kept ? ` · ${kept}% saved` : '';
  if (item.state === 'failed') return `${item.error ?? 'Failed'}${saved}`;
  if (item.state === 'waiting') return `${isOffline() ? 'Waiting for the internet' : 'Waiting'}${saved}`;
  if (item.state === 'finding') return 'Finding a stream...';
  const size = item.bytes ? ` · ${sizeText(item.bytes)}` : '';
  return `${Math.floor(item.done * 100)}%${size}`;
};

const Ring: React.FC<{ done: number }> = ({ done }) => (
  <svg className="download-ring" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="10" cy="10" r="8" />
    {done > 0 && (
      <circle
        className="done"
        cx="10"
        cy="10"
        r="8"
        pathLength={100}
        strokeDasharray={`${Math.max(4, done * 100)} 100`}
      />
    )}
  </svg>
);

/** which subtitles are saved with an episode: all, none or some languages */
const SubtitleChoices: React.FC = () => {
  const choice = getDownloadSubtitles();
  const choose = (next: SubtitleChoice) => {
    setDownloadSubtitles(next);
    window.dispatchEvent(new Event(DOWNLOADS_EVENT));
  };
  const option = (label: string, on: boolean, next: SubtitleChoice) => (
    <button key={label} className={on ? 'active' : ''} aria-pressed={on} onClick={() => choose(next)}>
      <span>{label}</span>
      {on && <FontAwesomeIcon className="check" icon={faCheck} />}
    </button>
  );
  return (
    <>
      {option('All', !choice, null)}
      {option('None', choice?.length === 0, [])}
      {SUBTITLE_LANGUAGES.map((name) => {
        const on = !!choice?.includes(name);
        return option(
          name,
          on,
          SUBTITLE_LANGUAGES.filter((n) => (n === name ? !on : choice?.includes(n))),
        );
      })}
    </>
  );
};

const plural = (count: number) => `${count} episode${count === 1 ? '' : 's'}`;

/** next to Watch: this episode or everything that's out, as Sub or Dub (whichever is chosen) */
export const DownloadButton: React.FC<{
  media: Media;
  /** the episode Watch would play */
  episode: number;
  released: number;
  dubs?: number | null;
}> = ({ media, episode, released, dubs }) => {
  useRefresh(DOWNLOADS_EVENT, PLAY_CHOICE_EVENT);
  const [open, setOpen] = useState(false);
  /** the list of episodes or languages, after its row in the menu */
  const [picking, setPicking] = useState<'episodes' | 'subtitles' | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const popupRef = useTopLayer(open, ref, { gap: 8 });
  const listRef = useRef<HTMLDivElement>(null);
  // starts at the episode that's up next
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-episode="${episode}"]`);
    if (picking && list && row) list.scrollTop = row.offsetTop - list.offsetTop - row.offsetHeight;
  }, [picking]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!isOffered() || !media.id) return null;
  const id = media.id as number;
  const dubbed = STORE.get('dubbed') === true;
  const kind = dubbed ? 'Dub' : 'Sub';
  const last = dubbed && dubs !== undefined && dubs !== null ? Math.min(dubs, released || dubs) : released;
  const all = Array.from({ length: last }, (_, i) => i + 1);
  const has = all.filter((e) => isDownloaded(id, e, dubbed));
  const left = all.filter((e) => {
    const item = getDownloadItem(id, e, dubbed);
    return !isDownloaded(id, e, dubbed) && (!item || item.state === 'failed');
  });
  const mine = getDownloadQueue().filter((item) => item.media.id === id && item.state !== 'failed');
  const active = mine.find((item) => item.state === 'downloading') ?? mine[0];
  const anyFiles = getDownloads().some((a) => a.id === id && a.dubbed === dubbed);
  // the check mark says what's there: everything, or the episode Watch plays
  const complete = all.length > 0 && has.length === all.length;
  const ready = complete ? 'Downloaded' : has.includes(episode) ? `Ep. ${episode} downloaded` : null;

  const start = (episodes: number[]) => {
    downloadEpisodes(media, episodes, dubbed);
    toast(`Downloading ${episodes.length === 1 ? `episode ${episodes[0]}` : plural(episodes.length)} (${kind})`, {
      id: 'download-start',
    });
  };

  return (
    <div className="list-status-button download-button" ref={ref}>
      <button
        className={`list-status-trigger ${active || ready ? 'in-list' : ''}`}
        title={
          active
            ? `Downloading episode ${active.episode}: ${stateText(active)}`
            : ready
              ? `${ready} (${kind})`
              : 'Download'
        }
        aria-label="Download"
        onClick={(event) => {
          event.stopPropagation();
          setPicking(null);
          setOpen(!open);
        }}
      >
        {active ? (
          <>
            <Ring done={active.done} />
            <span className="list-status-label">
              {mine.length > 1 ? `${mine.length} left` : `${Math.floor(active.done * 100)}%`}
            </span>
          </>
        ) : ready ? (
          <>
            <FontAwesomeIcon icon={faCheck} />
            <span className="list-status-label">{ready}</span>
          </>
        ) : (
          <FontAwesomeIcon icon={faDownload} />
        )}
      </button>
      {open && (
        <div className="list-status-popup" ref={popupRef}>
          {picking === 'subtitles' ? (
            <div className="list-status-menu" onClick={(event) => event.stopPropagation()}>
              <button className="download-back" onClick={() => setPicking(null)}>
                <FontAwesomeIcon icon={faChevronLeft} />
                <span>Subtitles to save</span>
              </button>
              <div className="download-episodes download-languages">
                <SubtitleChoices />
              </div>
            </div>
          ) : picking === 'episodes' ? (
            <div className="list-status-menu" onClick={(event) => event.stopPropagation()}>
              <button className="download-back" onClick={() => setPicking(null)}>
                <FontAwesomeIcon icon={faChevronLeft} />
                <span>Download episode · {kind}</span>
              </button>
              <div className="download-episodes" ref={listRef}>
                {all.map((number) => {
                  const item = getDownloadItem(id, number, dubbed);
                  const there = !item && isDownloaded(id, number, dubbed);
                  const busy = !!item && item.state !== 'failed';
                  return (
                    <button
                      key={number}
                      data-episode={number}
                      disabled={there}
                      title={busy ? 'Click to cancel' : undefined}
                      onClick={() => (busy ? cancelDownloads((i) => i === item) : start([number]))}
                    >
                      <span>Episode {number}</span>
                      <span className="download-count">
                        {there && 'Downloaded'}
                        {busy && (item.state === 'downloading' ? `${Math.floor(item.done * 100)}%` : 'Waiting')}
                        {item?.state === 'failed' && 'Failed'}
                      </span>
                      {there ? (
                        <FontAwesomeIcon className="download-there" icon={faCheck} />
                      ) : busy ? (
                        <Ring done={item.done} />
                      ) : (
                        <FontAwesomeIcon icon={faDownload} />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="list-status-menu" onClick={(event) => event.stopPropagation()}>
              <p className="list-status-menu-title">Download · {kind}</p>
              {all.length > 0 && (
                <button onClick={() => setPicking('episodes')}>
                  <FontAwesomeIcon icon={faDownload} />
                  <span>Download episode</span>
                  <FontAwesomeIcon className="download-go" icon={faChevronRight} />
                </button>
              )}
              {left.length > 0 && (
                <button
                  onClick={() => {
                    setOpen(false);
                    start(left);
                  }}
                >
                  <FontAwesomeIcon icon={faDownload} />
                  <span>Download season</span>
                  <span className="download-count">
                    {left.length === all.length ? plural(all.length) : `${left.length} left`}
                  </span>
                </button>
              )}
              {!left.length && (
                <p className="download-note">
                  {!all.length
                    ? `No ${dubbed ? 'dubbed ' : ''}episodes yet`
                    : mine.length
                      ? 'The whole season is on its way'
                      : 'The whole season is downloaded'}
                </p>
              )}
              {left.length > 0 && (
                <>
                  <div className="list-status-menu-divider" />
                  <button onClick={() => setPicking('subtitles')}>
                    <FontAwesomeIcon icon={faClosedCaptioning} />
                    <span>Subtitles</span>
                    <span className="download-count">{subtitleChoiceText(getDownloadSubtitles())}</span>
                    <FontAwesomeIcon className="download-go" icon={faChevronRight} />
                  </button>
                </>
              )}
              {(mine.length > 0 || anyFiles) && <div className="list-status-menu-divider" />}
              {anyFiles && (
                <button
                  onClick={() => {
                    setOpen(false);
                    openDownloadFolder(id, dubbed);
                  }}
                >
                  <FontAwesomeIcon icon={faFolderOpen} />
                  <span>Open the folder</span>
                </button>
              )}
              {mine.length > 0 && (
                <button
                  className="danger"
                  onClick={() => {
                    setOpen(false);
                    cancelDownloads((item) => item.media.id === id);
                  }}
                >
                  <FontAwesomeIcon icon={faXmark} />
                  <span>{mine.length === 1 ? 'Cancel the download' : `Cancel ${mine.length} downloads`}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/** on each episode in the list */
export const EpisodeDownload: React.FC<{ media: Media; episode: number }> = ({ media, episode }) => {
  useRefresh(DOWNLOADS_EVENT, PLAY_CHOICE_EVENT);
  if (!isOffered() || !media.id) return null;
  const id = media.id as number;
  const dubbed = STORE.get('dubbed') === true;
  const kind = dubbed ? 'Dub' : 'Sub';
  const item = getDownloadItem(id, episode, dubbed);
  if (!item && isDownloaded(id, episode, dubbed))
    return (
      <span className="episode-download have" title={`Downloaded (${kind})`}>
        <FontAwesomeIcon icon={faCheck} />
      </span>
    );
  const failed = item?.state === 'failed';
  const busy = !!item && !failed;
  return (
    <button
      className={`episode-download ${busy ? 'busy' : ''} ${failed ? 'failed' : ''}`}
      title={
        busy
          ? `${stateText(item)} (click to cancel)`
          : failed
            ? `${stateText(item)} (click to try again)`
            : `Download episode ${episode} (${kind})`
      }
      aria-label={busy ? `Cancel the download of episode ${episode}` : `Download episode ${episode}`}
      onClick={(event) => {
        event.stopPropagation();
        if (busy) cancelDownloads((i) => i === item);
        else downloadEpisodes(media, [episode], dubbed);
      }}
    >
      {busy ? <Ring done={item.done} /> : <FontAwesomeIcon icon={failed ? faTriangleExclamation : faDownload} />}
    </button>
  );
};

/** Settings > Experiments */
export const DownloadsSettings: React.FC<{ onSourcesChange: () => void }> = ({ onSourcesChange }) => {
  useRefresh(DOWNLOADS_EVENT);
  const [on, setOn] = useState<boolean>(isDownloadsOn);
  const [folder, setFolder] = useState<string>('');
  const [quality, setQuality] = useState<number>(getDownloadQuality);

  useEffect(() => {
    getDownloadFolder()
      .then(setFolder)
      .catch(() => {});
    refreshDownloads();
  }, []);

  const queue = getDownloadQueue();
  const downloads = getDownloads();
  const episodes = downloads.flatMap((a) => a.episodes);
  const total = episodes.reduce((sum, e) => sum + e.size, 0);

  const toggle = async () => {
    if (
      on &&
      queue.some((i) => i.state !== 'failed') &&
      !window.confirm(
        'Turn off downloads? What is still downloading is cancelled. Finished episodes stay in the folder.',
      )
    )
      return;
    setDownloadsOn(!on);
    setOn(!on);
    if (on) stopDownloads();
    else startDownloads();
    onSourcesChange();
  };

  const pickFolder = async () => {
    // eslint-disable-next-line global-require
    const picked = await require('electron').ipcRenderer.invoke('downloads-pick-folder', folder);
    if (!picked) return;
    setDownloadFolder(picked);
    setFolder(picked);
    await refreshDownloads();
    onSourcesChange();
  };

  return (
    <Group title="Downloads">
      <CheckboxElement
        label="Download episodes"
        hint='Adds a download button to anime pages. Once something is downloaded you can pick "Local" as the source. Follows your Sub / Dub choice.'
        keywords="local offline save season"
        checked={on}
        onChange={toggle}
      />
      {on && (
        <Element label="Download folder" hint={folder} keywords="path location">
          <div className="custom-source-actions">
            <button onClick={() => openDownloadFolder()}>Open</button>
            <button onClick={pickFolder}>Change</button>
          </div>
        </Element>
      )}
      {on && (
        <SelectElement
          label="Download quality"
          hint="The best a source has, up to this."
          keywords="resolution size"
          value={quality}
          options={[
            { label: 'Best', value: 0 },
            { label: '1080p', value: 1080 },
            { label: '720p', value: 720 },
            { label: '480p', value: 480 },
          ]}
          onChange={(value: number) => {
            setDownloadQuality(value);
            setQuality(value);
          }}
        />
      )}
      {on && (
        <Disclosure
          label="Subtitles to save"
          hint={`${subtitleChoiceText(getDownloadSubtitles())}. If an episode has none of the languages you pick, all of its subtitles are saved.`}
          keywords="download language languages"
          button="Choose"
        >
          <div className="download-language-chips">
            <SubtitleChoices />
          </div>
        </Disclosure>
      )}
      {on && (
        <Element
          label="Downloaded"
          keywords="space size"
          hint={
            episodes.length
              ? `${plural(episodes.length)} of ${new Set(downloads.map((a) => a.id)).size} anime, ${sizeText(total)}. Delete them in the folder to free up space.`
              : 'Nothing yet.'
          }
        />
      )}
      {on && queue.length > 0 && (
        <Extra keywords="download queue">
          <div className="download-queue">
            {queue.map((item) => (
              <div className={`download-row ${item.state === 'failed' ? 'download-failed' : ''}`} key={item.id}>
                <div className="download-text">
                  <p>
                    {item.title} · Episode {item.episode} ({item.dubbed ? 'Dub' : 'Sub'})
                  </p>
                  <span>{stateText(item)}</span>
                  {item.state === 'downloading' && (
                    <div className="download-bar">
                      <div style={{ width: `${item.done * 100}%` }} />
                    </div>
                  )}
                </div>
                {item.state === 'failed' && <button onClick={() => retryDownload(item)}>Try again</button>}
                <button
                  aria-label={`Remove episode ${item.episode} of ${item.title} from the list`}
                  title={item.state === 'failed' ? 'Remove' : 'Cancel'}
                  onClick={() => cancelDownloads((i) => i === item)}
                >
                  <FontAwesomeIcon icon={faXmark} />
                </button>
              </div>
            ))}
          </div>
        </Extra>
      )}
    </Group>
  );
};
