import './styles/Downloads.css';

import {
  faCheck,
  faChevronLeft,
  faChevronRight,
  faClosedCaptioning,
  faDownload,
  faFolderOpen,
  faTrash,
  faTriangleExclamation,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Store from 'electron-store';
import React, { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import {
  cancelDownloads,
  checkNetwork,
  deleteDownloads,
  downloadEpisodes,
  DownloadItem,
  DOWNLOADS_EVENT,
  getDownloadItem,
  getDownloadQueue,
  getDownloads,
  isDownloaded,
  isOffline,
  isWaitingForWifi,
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
  isInDownloads,
  isPhone,
  isWifiOnly,
  PLAY_CHOICE_EVENT,
  setDownloadFolder,
  setDownloadQuality,
  setDownloadsOn,
  setInDownloads,
  setWifiOnly,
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
import { DownloadedList, plural, sizeText } from './DownloadedList';
import { CheckboxElement, Disclosure, Element, Extra, Group, SelectElement } from './SettingsKit';
import { useTopLayer } from './useTopLayer';

/** Downloads (Settings > Experiments): the anime page's buttons and the settings */

const STORE = new Store();
export { PLAY_CHOICE_EVENT };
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

const stateText = (item: DownloadItem) => {
  const kept = Math.floor(keptOf(item) * 100);
  const saved = kept ? ` · ${kept}% saved` : '';
  if (item.state === 'failed') return `${item.error ?? 'Failed'}${saved}`;
  if (item.state === 'waiting') {
    const reason = isOffline() ? 'Waiting for the internet' : isWaitingForWifi() ? 'Waiting for Wi-Fi' : 'Waiting';
    return `${reason}${saved}`;
  }
  if (item.state === 'finding') return 'Finding a stream...';
  const size = item.bytes ? ` · ${sizeText(item.bytes)}` : '';
  return `${Math.floor(item.done * 100)}%${size}`;
};

/** how far it is; keeps moving while there's nothing to count yet */
const Bar: React.FC<{ item: DownloadItem }> = ({ item }) => {
  // waiting with nothing saved yet: the text says enough
  if (item.state === 'waiting' && !keptOf(item)) return null;
  const running = item.state === 'downloading';
  const done = running ? item.done : keptOf(item);
  const unknown = item.state === 'finding' || (running && !item.done);
  return (
    <div
      className={`download-bar ${unknown ? 'unknown' : ''} ${running ? 'running' : ''}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={unknown ? undefined : Math.floor(done * 100)}
    >
      <div style={unknown ? undefined : { width: `${done * 100}%` }} />
    </div>
  );
};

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
            <FontAwesomeIcon icon={faDownload} />
            <span className="list-status-label download-status">
              <span>
                Ep. {active.episode} · {active.state === 'downloading' ? `${Math.floor(active.done * 100)}%` : 'Waiting'}
              </span>
              {mine.length > 1 && <small>{mine.length - 1} more</small>}
              <Bar item={active} />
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
                      className={busy ? 'busy' : ''}
                      data-episode={number}
                      disabled={there}
                      title={busy ? 'Click to cancel' : undefined}
                      onClick={() => (busy ? cancelDownloads((i) => i === item) : start([number]))}
                    >
                      <span>Episode {number}</span>
                      <span className="download-count">
                        {there && 'Downloaded'}
                        {busy && stateText(item)}
                        {item?.state === 'failed' && 'Failed'}
                      </span>
                      {there ? (
                        <FontAwesomeIcon className="download-there" icon={faCheck} />
                      ) : busy ? (
                        <>
                          <FontAwesomeIcon icon={faXmark} />
                          <Bar item={item} />
                        </>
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
              {active && (
                <div className="download-now">
                  <p>
                    <b>Episode {active.episode}</b>
                    <span>{stateText(active)}</span>
                  </p>
                  <Bar item={active} />
                  {mine.length > 1 && <small>{plural(mine.length - 1)} after this one</small>}
                </div>
              )}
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
              {anyFiles && !isPhone && (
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
              {anyFiles && isPhone && (
                <button
                  className="danger"
                  onClick={() => {
                    setOpen(false);
                    if (window.confirm(`Delete the downloaded episodes (${kind}) from this phone?`)) deleteDownloads(id, dubbed);
                  }}
                >
                  <FontAwesomeIcon icon={faTrash} />
                  <span>Delete downloaded</span>
                  <span className="download-count">{plural(has.length)}</span>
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
      {busy ? <FontAwesomeIcon icon={faXmark} /> : <FontAwesomeIcon icon={failed ? faTriangleExclamation : faDownload} />}
    </button>
  );
};

/** under an episode's description, while it's in the list */
export const EpisodeDownloadProgress: React.FC<{ media: Media; episode: number }> = ({ media, episode }) => {
  useRefresh(DOWNLOADS_EVENT, PLAY_CHOICE_EVENT);
  const item =
    isOffered() && media.id ? getDownloadItem(media.id as number, episode, STORE.get('dubbed') === true) : undefined;
  if (!item) return null;
  return (
    <div className={`episode-progress ${item.state === 'failed' ? 'failed' : ''}`}>
      <span title={stateText(item)}>{stateText(item)}</span>
      <Bar item={item} />
    </div>
  );
};

/** Settings > Experiments */
export const DownloadsSettings: React.FC<{ onSourcesChange: () => void }> = ({ onSourcesChange }) => {
  useRefresh(DOWNLOADS_EVENT);
  const [on, setOn] = useState<boolean>(isDownloadsOn);
  const [folder, setFolder] = useState<string>('');
  const [quality, setQuality] = useState<number>(getDownloadQuality);
  const [wifiOnly, setWifi] = useState<boolean>(isWifiOnly);
  const [inDownloads, setPlace] = useState<boolean>(isInDownloads);
  const [free, setFree] = useState<number | null>(null);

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

  useEffect(() => {
    if (!on || !isPhone) return;
    // eslint-disable-next-line global-require
    require('electron')
      .ipcRenderer.invoke('downloads-free')
      .then(setFree)
      .catch(() => {});
  }, [on, total]);

  const freeText = free === null ? '' : ` ${sizeText(free)} free on this phone.`;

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

  /** phone: Hoshi's own storage, or the Downloads folder (needs Android's permission) */
  const pickPlace = async (shared: boolean) => {
    if (shared === inDownloads) return;
    if (shared) {
      // eslint-disable-next-line global-require
      const { ipcRenderer } = require('electron');
      let allowed = await ipcRenderer.invoke('downloads-folder-access', false).catch(() => false);
      if (
        !allowed &&
        window.confirm('To use a folder in Downloads, Android has to allow Hoshi to manage files. Allow it on the next screen, then come back.')
      )
        allowed = await ipcRenderer.invoke('downloads-folder-access', true).catch(() => false);
      if (!allowed) {
        toast("Without that permission, downloads stay in Hoshi's storage.");
        return;
      }
    }
    setInDownloads(shared);
    setPlace(shared);
    await refreshDownloads();
    onSourcesChange();
  };

  return (
    <Group title="Downloads">
      <CheckboxElement
        label="Download episodes"
        hint={`Adds a download button to anime pages. ${
          isPhone
            ? 'Watch them without the internet from your Library. Downloads go on when you leave Hoshi; if you swipe it away, they continue the next time you open it.'
            : 'Once something is downloaded you can pick "Local" as the source.'
        } Follows your Sub / Dub choice.`}
        keywords="local offline save season"
        checked={on}
        onChange={toggle}
      />
      {on && isPhone && (
        <CheckboxElement
          label="Download on Wi-Fi only"
          hint="Waits while you're on mobile data."
          keywords="cellular network"
          checked={wifiOnly}
          onChange={() => {
            setWifiOnly(!wifiOnly);
            setWifi(!wifiOnly);
            checkNetwork();
          }}
        />
      )}
      {on && isPhone && (
        <SelectElement
          label="Save to"
          hint={
            inDownloads
              ? 'Other apps can open the episodes, and they stay when Hoshi is uninstalled. What you downloaded before stays where it is.'
              : 'Only Hoshi can open the episodes. Uninstalling Hoshi deletes them.'
          }
          keywords="folder path location storage"
          value={inDownloads ? 1 : 0}
          options={[
            { label: "Hoshi's storage", value: 0 },
            { label: 'Downloads/Hoshi', value: 1 },
          ]}
          onChange={(value: number) => pickPlace(value === 1)}
        />
      )}
      {on && !isPhone && (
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
              ? `${plural(episodes.length)} of ${new Set(downloads.map((a) => a.id)).size} anime, ${sizeText(total)}.${
                  isPhone ? freeText : ' Delete them in the folder to free up space.'
                }`
              : `Nothing yet.${freeText}`
          }
        />
      )}
      {on && isPhone && episodes.length > 0 && (
        <Extra keywords="downloaded delete">
          <DownloadedList />
        </Extra>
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
                  <Bar item={item} />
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
