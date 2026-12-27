import { faCopy } from '@fortawesome/free-regular-svg-icons';
import {
  faArrowUpRightFromSquare,
  faChevronLeft,
  faChevronRight,
  faCirclePlay,
  faFlask,
  faGear,
  faLayerGroup,
  faMagnet,
  faMagnifyingGlass,
  faPalette,
  faRotate,
  faWandMagicSparkles,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';

import { copyText } from '../../modules/copyText';
import {
  AwayMode,
  getAwayMode,
  getHideDelay,
  HIDE_DELAYS,
  setAwayMode,
  setHideDelay,
} from '../../modules/playerBehavior';
import { isReopenOn, setReopenOn } from '../../modules/lastPlaying';
import { getTitleLanguage, setTitleLanguage, TitleLanguage } from '../../modules/titles';
import Store from 'electron-store';
import {
  MIRROR_SETTING_KEY,
  MIRROR_STATUS_EVENT,
  MirrorStatus,
  clearMirror,
  getMirrorStatus,
  getOutbox,
  mirrorSetting,
  syncMirror,
} from '../../modules/listMirror';
import {
  ACCENTS,
  BACKGROUNDS,
  getAccentId,
  getBackgroundId,
  setAccent,
  setBackground,
} from '../../modules/theme';
import {
  AudioOutput,
  findAudioOutput,
  getAudioOutput,
  listAudioOutputs,
  setAudioOutput,
} from '../../modules/audioOutput';
import { isInfoPageFull, setInfoPageFull } from '../../modules/infoPage';
import {
  NavLayout,
  getNavLayout,
  isSidebarOnHover,
  setNavLayout,
  setSidebarOnHover,
} from '../../modules/navLayout';
import { isMiniplayerOn, setMiniplayerOn } from '../../modules/playerSession';
import {
  isWebGPUAvailable,
  UPSCALE_EVENT,
  UPSCALE_MODES,
  UPSCALE_STORE_KEY,
  UpscaleMode,
} from '../../modules/upscaler';
import {
  FrameGenMode,
  FrameGenStatus,
  getFrameGenMode,
  setFrameGenMode,
} from '../../modules/framegen';
import { HdrMode, canShowHdr, getHdrMode, setHdrMode } from '../../modules/hdr';
import * as os from 'os';
import { useLocation } from 'react-router-dom';
import React, { useContext, useRef, useEffect, useState } from 'react';
import toast from 'react-hot-toast';

import { getViewerInfo } from '../../modules/anilist/anilistApi';
import { getOptions, makeRequest } from '../../modules/requests';
import { AuthContext } from '../App';
import Heading from '../components/Heading';
import { DownloadsSettings } from '../components/Downloads';
import SourceListsSection from '../components/SourceListsSection';
import UpdatesSection from '../components/UpdatesSection';
import {
  CUSTOM_PREFIX,
  CustomSource,
  deleteCustomSource,
  getCustomSources,
  inferSearchTemplate,
  inferWatchTemplate,
  newCustomSourceId,
  saveCustomSource,
  suggestSourceName,
  testCustomSource,
  TestLogLevel,
  validateCustomSource,
  EMBED_NATIVE_KEY,
  isEmbedNativeEnabled,
  ensureChosenSource,
  resolveSource,
  getSourceCategory,
} from '../../modules/providers/custom';
import { isLocalOn, LOCAL_FLAG } from '../../modules/downloadSettings';
import { isIntroFinderOn, setIntroFinderOn } from '../../modules/introFinder';
import { DEFAULT_REDIRECT_URI, getClientData, setClientData } from '../../modules/anilistClient';
import {
  CheckboxElement,
  Disclosure,
  Element,
  Extra,
  Group,
  Option,
  SelectElement,
  SettingsSearch,
  Switch,
} from '../components/SettingsKit';
import {
  clearLocalList,
  getLocalList,
  hasLocalList,
  importFromAniList,
  importFromMalExport,
  importFromMalUsername,
  importFromHoshiBackup,
  exportLocalListJson,
  exportLocalListMalXml,
  ImportResult,
  LocalList,
} from '../../modules/localList';
import { getListedSources } from '../../modules/providers/sourceLists';
import { logError } from '../../modules/errorLog';
import { AUTO_FALLBACK_KEY, isAutoFallbackEnabled } from '../../modules/providers/fallback';
import {
  getSubtitleBackground,
  getSubtitleSize,
  setSubtitleStyle,
  SUBTITLE_BACKGROUND_KEY,
  SUBTITLE_BACKGROUNDS,
  SUBTITLE_SIZE_KEY,
  SUBTITLE_SIZES,
} from '../../modules/subtitles';
import { exportAppData, importAppData, readBackup } from '../../modules/backup';
import PhoneSyncSection from '../components/PhoneSyncSection';
import {
  addExtensionRepo,
  getExtensions,
  isTorrentEnabled,
  removeExtension,
  SavedExtension,
  setExtensionEnabled,
  stopTorrent,
  testExtension,
  getTorrentStorage,
  getTorrentFolder,
  getTorrentRamMB,
  getTorrentKeep,
  isTorrentAutoPick,
  TORRENT_STORAGE_KEY,
  TORRENT_FOLDER_KEY,
  TORRENT_RAM_KEY,
  TORRENT_KEEP_KEY,
  TORRENT_AUTOPICK_KEY,
  TORRENT_ACCEPTED_KEY,
  TORRENT_ENABLED_KEY,
  TORRENT_FLAG,
  TORRENT_RESOLUTION_KEY,
  updateExtensions,
} from '../../modules/providers/torrent';

/** inline code that copies itself when clicked */
const CopyCode: React.FC<{ text: string }> = ({ text }) => (
  <code
    role="button"
    tabIndex={0}
    className="text-link"
    title="Click to copy"
    onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.click()}
    onClick={() => {
      copyText(text)
        .then(() => toast.success('Copied to clipboard', { id: 'copied', duration: 2000 }))
        .catch(() => toast.error("Couldn't copy"));
    }}
  >
    {text}
    <FontAwesomeIcon icon={faCopy} />
  </code>
);

/** same keys as VideoPlayer.tsx (not imported: it would load the player here) */
const AUTO_SKIP_INTRO_KEY = 'auto_skip_intro';
const AUTO_SKIP_OUTRO_KEY = 'auto_skip_outro';

const STORE = new Store();

/** a source_flag value: a listed source's id in capitals, or CUSTOM:<id> */
export type Provider = string;

/** the sources from the lists, plus the ones added by hand */
export const getSourceOptions = (): Option[] => [
  ...Object.entries(getListedSources()).map(([value, source]) => ({ value, label: source.name })),
  ...getCustomSources().map((s) => ({
    value: CUSTOM_PREFIX + s.id,
    label: `⭐ ${s.name}${s.kind === 'embed' ? ' [E]' : ''}${s.needsHumanCheck ? ' ⚠' : ''}`,
  })),
  ...(isTorrentEnabled() ? [{ value: TORRENT_FLAG, label: 'Torrent' }] : []),
  ...(isLocalOn() ? [{ value: LOCAL_FLAG, label: 'Local' }] : []),
];

const withoutTag = (name: string) => name.replace(/\s*\[[NE]\]\s*$/, '');

/**
 * The same sources for dropdowns, grouped under headers ([N] / [E] tags
 * dropped, the header says it):
 *   Native Player   - Hoshi's player
 *   Hybrid Player   - embeds whose stream is pulled into Hoshi's player
 *                     (falls back to the site's player; see sniffer.ts)
 *   Embedded Player - the site's own player in a frame
 */
export const getGroupedSourceOptions = (): Option[] => {
  const native: Option[] = [];
  const hybrid: Option[] = [];
  const embed: Option[] = [];
  const add = (value: string, label: string) => {
    const category = getSourceCategory(value);
    if (category === 'hybrid') hybrid.push({ value, label });
    else (category === 'embed' ? embed : native).push({ value, label });
  };
  Object.entries(getListedSources()).forEach(([value, source]) => add(value, withoutTag(source.name)));
  getCustomSources().forEach((s) =>
    add(CUSTOM_PREFIX + s.id, `⭐ ${s.name}${s.needsHumanCheck ? ' ⚠' : ''}`),
  );
  return [
    ...(native.length ? [{ value: '__header_native', label: 'Native Player', header: true }] : []),
    ...native,
    ...(hybrid.length ? [{ value: '__header_hybrid', label: 'Hybrid Player', header: true }] : []),
    ...hybrid,
    ...(embed.length ? [{ value: '__header_embed', label: 'Embedded Player', header: true }] : []),
    ...embed,
    ...(isTorrentEnabled()
      ? [
          { value: '__header_torrent', label: 'Torrent', header: true },
          { value: TORRENT_FLAG, label: 'Torrent (extensions)' },
        ]
      : []),
    ...(isLocalOn()
      ? [
          { value: '__header_local', label: 'Downloaded', header: true, below: isTorrentEnabled() },
          { value: LOCAL_FLAG, label: 'Local' },
        ]
      : []),
  ];
};

const EMPTY_CUSTOM_SOURCE: CustomSource = {
  id: '',
  name: '',
  searchUrl: '',
  infoUrl: '',
  watchUrl: '',
  headers: '',
};

const CUSTOM_SOURCE_FIELDS: {
  key: 'name' | 'searchUrl' | 'infoUrl' | 'watchUrl' | 'headers';
  label: string;
  placeholder: string;
}[] = [
  { key: 'name', label: 'Name', placeholder: 'My source' },
  {
    key: 'searchUrl',
    label: 'Search URL (leave empty for AniList mode)',
    placeholder: 'https://my-api.example/anime/provider/{query}',
  },
  {
    key: 'infoUrl',
    label: 'Info URL (optional)',
    placeholder: 'https://my-api.example/anime/provider/info/{id}',
  },
  {
    key: 'watchUrl',
    label: 'Watch URL',
    placeholder: 'https://my-api.example/anime/provider/watch/{episodeId}',
  },
  {
    key: 'headers',
    label: 'Headers JSON (optional)',
    placeholder: '{"x-api-key": "..."}',
  },
];

const DiscordSection: React.FC = () => {
  const [enabled, setEnabled] = useState<boolean>(STORE.get('rich_presence', true) !== false);

  const notifyMain = () => {
    // eslint-disable-next-line global-require
    require('electron').ipcRenderer.send('discord-settings-changed');
  };

  // same toggle row as the other settings (text colour included)
  return (
    <CheckboxElement
      label="Show what you're watching on Discord"
      hint="Friends see the series, episode and cover."
      keywords="rich presence status"
      checked={enabled}
      onChange={() => {
        const value = !enabled;
        STORE.set('rich_presence', value);
        setEnabled(value);
        notifyMain();
      }}
    />
  );
};

const LocalListSection: React.FC = () => {
  const [list, setList] = useState<LocalList | null>(getLocalList());
  const [anilistUser, setAnilistUser] = useState<string>(
    list?.source === 'anilist' ? (list.username ?? '') : '',
  );
  const [malUser, setMalUser] = useState<string>(
    list?.source === 'mal-username' ? (list.username ?? '') : '',
  );
  const [busy, setBusy] = useState<boolean>(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [imported, setImported] = useState<boolean>(false);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const logged = STORE.get('logged') as boolean;

  const run = async (label: string, task: () => Promise<ImportResult>) => {
    if (busy) return;
    if (hasLocalList() && !window.confirm('This replaces your current local list. Continue?'))
      return;
    setBusy(true);
    setImported(false);
    setStatus({ text: `${label}...`, error: false });
    try {
      const result = await task();
      setList(getLocalList());
      setImported(true);
      setStatus({
        text: `Imported ${result.imported} anime.${result.notes.length ? ` ${result.notes.join(' ')}` : ''}`,
        error: false,
      });
    } catch (error: any) {
      logError('List import failed', error);
      setStatus({ text: error?.message ?? String(error), error: true });
    }
    setBusy(false);
  };

  const onProgress = (text: string) => setStatus({ text, error: false });

  const exportList = async (kind: 'json' | 'mal') => {
    try {
      const date = new Date().toISOString().slice(0, 10);
      let content: string;
      let note = '';
      if (kind === 'json') {
        content = exportLocalListJson();
      } else {
        const result = exportLocalListMalXml();
        content = result.xml;
        note = result.skipped.length
          ? ` ${result.skipped.length} title(s) without a MyAnimeList entry were left out.`
          : '';
      }
      // eslint-disable-next-line global-require
      const saved: string | null = await require('electron').ipcRenderer.invoke('save-text-file', {
        defaultName: kind === 'json' ? `hoshi-list-${date}.json` : `hoshi-list-${date}-mal.xml`,
        content,
        filters:
          kind === 'json'
            ? [{ name: 'Hoshi backup', extensions: ['json'] }]
            : [{ name: 'MyAnimeList XML', extensions: ['xml'] }],
      });
      if (saved)
        setStatus({
          text: `Saved to ${saved}.${note}${kind === 'mal' ? ' Import it at myanimelist.net/import.php or AniList > Settings > Import.' : ''}`,
          error: false,
        });
    } catch (error: any) {
      logError('List export failed', error);
      setStatus({ text: error?.message ?? String(error), error: true });
    }
  };

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await run('Reading the file', async () => {
      let buffer = Buffer.from(await file.arrayBuffer());
      if (buffer[0] === 0x1f && buffer[1] === 0x8b)
        // eslint-disable-next-line global-require
        buffer = require('zlib').gunzipSync(buffer);
      const text = buffer.toString('utf8');
      // Hoshi backup (.json) or MyAnimeList export (.xml)
      if (text.trimStart().startsWith('{')) return importFromHoshiBackup(text);
      return importFromMalExport(text, onProgress);
    });
  };

  const sourceName = (l: LocalList) =>
    l.source === 'anilist'
      ? `AniList (${l.username})`
      : l.source === 'mal-username'
        ? `MyAnimeList (${l.username})`
        : 'a MyAnimeList export file';

  return (
    <Disclosure
      label="Import a list without logging in"
      hint={
        list
          ? `${Object.keys(list.entries).length} anime from ${sourceName(list)}, imported ${new Date(list.importedAt).toLocaleDateString()}.${logged ? ' Not used while you are logged in to AniList.' : ''}`
          : 'Copies a public AniList or MyAnimeList list into Hoshi.'
      }
      keywords="mal myanimelist xml export username"
      button={list ? 'Manage' : 'Import'}
    >
      <div className="custom-source-form">
        <p className="custom-sources-help" style={{ margin: 0 }}>
          Your list has to be public. It fills Continue Watching and Library, and progress is saved
          on this device as you watch.
        </p>
        {logged && (
          <p className="custom-source-error" style={{ margin: 0 }}>
            You are logged in to AniList, so your account list is used instead. Log out to use the
            local list.
          </p>
        )}

        <div className="custom-source-test-inputs">
          <label>
            <span>AniList username</span>
            <input
              type="text"
              placeholder="your AniList name"
              value={anilistUser}
              disabled={busy}
              onChange={(event) => setAnilistUser(event.target.value)}
            />
          </label>
          <div className="custom-source-actions" style={{ alignSelf: 'flex-end' }}>
            <button
              disabled={busy || !anilistUser.trim()}
              onClick={() =>
                run('Importing from AniList', () => importFromAniList(anilistUser, onProgress))
              }
            >
              Import
            </button>
          </div>
        </div>

        <div className="custom-source-test-inputs">
          <label>
            <span>MyAnimeList username</span>
            <input
              type="text"
              placeholder="your MAL name"
              value={malUser}
              disabled={busy}
              onChange={(event) => setMalUser(event.target.value)}
            />
          </label>
          <div className="custom-source-actions" style={{ alignSelf: 'flex-end' }}>
            <button
              disabled={busy || !malUser.trim()}
              onClick={() =>
                run('Importing from MyAnimeList', () => importFromMalUsername(malUser, onProgress))
              }
            >
              Import
            </button>
          </div>
        </div>

        <div className="custom-source-actions">
          <button disabled={busy} onClick={() => fileRef.current?.click()}>
            Import file (MAL .xml / .xml.gz or Hoshi backup .json)
          </button>
          {list && (
            <button
              className="danger"
              disabled={busy}
              onClick={() => {
                if (!window.confirm('Delete the local list? Your watch history is kept.')) return;
                clearLocalList();
                setList(null);
                setImported(true);
                setStatus({ text: 'Local list deleted.', error: false });
              }}
            >
              Delete local list
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".xml,.gz,.json,application/xml,text/xml,application/gzip,application/json"
            style={{ display: 'none' }}
            onChange={handleFile}
          />
        </div>
        <p className="custom-sources-help" style={{ margin: 0 }}>
          MAL export file: myanimelist.net/panel.php?go=export, choose Anime List, then pick the
          downloaded file here.
        </p>

        {list && (
          <div className="custom-source-actions">
            <button disabled={busy} onClick={() => exportList('json')}>
              Export backup (.json)
            </button>
            <button disabled={busy} onClick={() => exportList('mal')}>
              Export for MyAnimeList / AniList (.xml)
            </button>
          </div>
        )}

        {status && (
          <p
            className={status.error ? 'custom-source-error' : 'custom-sources-help'}
            style={{ margin: 0 }}
          >
            {status.text}
          </p>
        )}
        {imported && !busy && (
          <div className="custom-source-actions">
            <button onClick={() => window.location.reload()}>Reload app to show it</button>
          </div>
        )}
      </div>
    </Disclosure>
  );
};

const AniListClientSection: React.FC = () => {
  const initial = getClientData();
  const [clientId, setClientId] = useState<string>(
    initial.clientId ? initial.clientId.toString() : '',
  );
  const [clientSecret, setClientSecret] = useState<string>(initial.clientSecret);
  const [redirectUri, setRedirectUri] = useState<string>(
    (STORE.get('anilist_redirect_uri', '') as string) ?? '',
  );
  const [message, setMessage] = useState<{ text: string; error: boolean }>({
    text: '',
    error: false,
  });

  const handleSave = () => {
    if (clientId.trim() && !/^\d+$/.test(clientId.trim())) {
      setMessage({ text: 'Client ID must be a number.', error: true });
      return;
    }
    setClientData({ clientId, clientSecret, redirectUri });
    window.dispatchEvent(new Event('anilist-client-changed')); // show/hide Log-In
    setMessage({ text: 'Saved. You can now log in to AniList.', error: false });
  };

  return (
    <Disclosure
      label="AniList API client"
      hint={initial.clientId ? 'Set up. Needed for logging in.' : 'Needed for logging in.'}
      keywords="client id secret redirect login sign in"
      button={initial.clientId ? 'Change' : 'Set up'}
      startOpen={!initial.clientId}
    >
      <div className="custom-source-form">
        <p className="custom-sources-help" style={{ margin: 0 }}>
          Create a client at{' '}
          <a
            className="text-link"
            href="https://anilist.co/settings/developer"
            target="_blank"
            rel="noopener noreferrer"
            title="Open in your browser"
          >
            anilist.co/settings/developer
            <FontAwesomeIcon icon={faArrowUpRightFromSquare} />
          </a>{' '}
          and set its redirect URL to the same value as below (default{' '}
          <CopyCode text={DEFAULT_REDIRECT_URI} />
          ). Hoshi listens on that address while you sign in in the browser (PC and phone).{' '}
          <CopyCode text="hoshi://index" /> also works, if your browser opens app links.
        </p>
        <label>
          <span>Client ID</span>
          <input
            type="text"
            placeholder="12345"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
          />
        </label>
        <label>
          <span>Client secret</span>
          <input
            type="password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
          />
        </label>
        <label>
          <span>Redirect URI (optional)</span>
          <input
            type="text"
            placeholder={DEFAULT_REDIRECT_URI}
            value={redirectUri}
            onChange={(event) => setRedirectUri(event.target.value)}
          />
        </label>
        {message.text && (
          <p
            className={message.error ? 'custom-source-error' : 'custom-sources-help'}
            style={{ margin: 0 }}
          >
            {message.text}
          </p>
        )}
        <div className="custom-source-actions">
          <button onClick={handleSave}>Save</button>
        </div>
      </div>
    </Disclosure>
  );
};

const QuickSetup: React.FC<{
  editing: CustomSource;
  onApply: (changes: Partial<CustomSource>) => void;
}> = ({ editing, onApply }) => {
  const [searchExample, setSearchExample] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [watchExample, setWatchExample] = useState<string>('');
  const [notes, setNotes] = useState<{ text: string; error: boolean }[]>([]);

  const handleApply = () => {
    const changes: Partial<CustomSource> = {};
    const newNotes: { text: string; error: boolean }[] = [];

    if (searchExample.trim()) {
      const result = inferSearchTemplate(searchExample, searchTerm);
      if (result.template) changes.searchUrl = result.template;
      result.notes.forEach((text) =>
        newNotes.push({ text: `Search: ${text}`, error: !result.template }),
      );
    }

    if (watchExample.trim()) {
      const result = inferWatchTemplate(watchExample);
      if (result.template) {
        let template = result.template;
        // no search link + a numeric id: most likely an AniList-keyed API
        if (
          !searchExample.trim() &&
          template.includes('{id}') &&
          !template.includes('{anilistId}') &&
          /\d/.test(watchExample)
        ) {
          template = template.replace('{id}', '{anilistId}');
          newNotes.push({
            text: "Watch: no search link given, so the ID was treated as an AniList id ({anilistId}, AniList mode). If it is the site's own ID, paste a search link too.",
            error: false,
          });
        }
        changes.watchUrl = template;
        changes.infoUrl = '';
        if (template.includes('{anilistId}')) changes.searchUrl = '';
      }
      result.notes.forEach((text) =>
        newNotes.push({ text: `Watch: ${text}`, error: !result.template }),
      );
    }

    if (!searchExample.trim() && !watchExample.trim()) {
      newNotes.push({
        text: 'Paste at least one example link first.',
        error: true,
      });
    } else {
      if (!editing.name.trim()) {
        const name = suggestSourceName(searchExample || watchExample);
        if (name) changes.name = name;
      }
      newNotes.push({
        text: 'Fields below were filled in. Links copied from the address bar are usually web pages, not data, so press "Test source" to check it actually plays.',
        error: false,
      });
    }

    onApply(changes);
    setNotes(newNotes);
  };

  return (
    <div className="custom-source-quick">
      <p className="custom-sources-help" style={{ margin: 0 }}>
        <strong>Quick setup:</strong> paste a search link and an episode link from the site, and the
        fields below are filled in for you.
      </p>
      <label>
        <span>Example search link</span>
        <input
          type="text"
          placeholder="https://site.to/filter?keyword=one+piece"
          value={searchExample}
          onChange={(event) => setSearchExample(event.target.value)}
        />
      </label>
      <label>
        <span>Searched for (optional, helps when the link has many parts)</span>
        <input
          type="text"
          placeholder="one piece"
          value={searchTerm}
          onChange={(event) => setSearchTerm(event.target.value)}
        />
      </label>
      <label>
        <span>Example episode link</span>
        <input
          type="text"
          placeholder="https://site.to/watch/lupin-iii-part-ii-bd466/ep-1"
          value={watchExample}
          onChange={(event) => setWatchExample(event.target.value)}
        />
      </label>
      <div className="custom-source-actions">
        <button onClick={handleApply}>Fill in from links</button>
      </div>
      {notes.length > 0 && (
        <ul className="custom-source-notes">
          {notes.map((note, i) => (
            <li key={i} className={note.error ? 'error' : ''}>
              {note.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const TestPanel: React.FC<{ source: CustomSource }> = ({ source }) => {
  const [query, setQuery] = useState<string>('One Piece');
  const [episode, setEpisode] = useState<string>('1');
  const [running, setRunning] = useState<boolean>(false);
  const [result, setResult] = useState<boolean | null>(null);
  const [logs, setLogs] = useState<{ level: TestLogLevel; text: string }[]>([]);
  const [copied, setCopied] = useState<boolean>(false);

  const runTest = async () => {
    const lines: { level: TestLogLevel; text: string }[] = [];
    setLogs([]);
    setResult(null);
    setCopied(false);
    setRunning(true);
    const log = (level: TestLogLevel, text: string) => {
      const time = new Date().toLocaleTimeString();
      lines.push({ level, text: level === 'data' ? text : `[${time}] ${text}` });
      setLogs([...lines]);
    };
    const trimmed: CustomSource = {
      ...source,
      name: source.name.trim() || 'Test',
      searchUrl: source.searchUrl.trim(),
      infoUrl: source.infoUrl.trim(),
      watchUrl: source.watchUrl.trim(),
      headers: source.headers.trim(),
    };
    try {
      const ok = await testCustomSource(
        trimmed,
        query.trim() || 'One Piece',
        Math.max(1, parseInt(episode) || 1),
        STORE.get('dubbed') as boolean,
        log,
      );
      setResult(ok);
    } catch (error: any) {
      log('error', `Unexpected error: ${error?.message ?? error}`);
      setResult(false);
    }
    setRunning(false);
  };

  const copyLogs = () => {
    const text = logs
      .map((l) => (l.level === 'data' ? l.text : `${l.level.toUpperCase()} ${l.text}`))
      .join('\n');
    copyText(text)
      .then(() => setCopied(true))
      .catch(() => {});
  };

  return (
    <div className="custom-source-test">
      <div className="custom-source-test-inputs">
        <label>
          <span>Test search</span>
          <input type="text" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label className="narrow">
          <span>Episode</span>
          <input type="text" value={episode} onChange={(event) => setEpisode(event.target.value)} />
        </label>
      </div>
      <div className="custom-source-actions">
        <button onClick={runTest} disabled={running}>
          {running ? 'Testing...' : 'Test source'}
        </button>
        {logs.length > 0 && !running && (
          <button onClick={copyLogs}>{copied ? 'Copied' : 'Copy log'}</button>
        )}
        {result !== null && !running && (
          <span className={`custom-source-result ${result ? 'ok' : 'error'}`}>
            {result ? 'Works' : 'Failed, see log'}
          </span>
        )}
      </div>
      {logs.length > 0 && (
        <div className="custom-source-log">
          {logs.map((line, i) => (
            <div key={i} className={`line ${line.level}`}>
              {line.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const CustomSourcesSection: React.FC<{
  onSourcesChange: () => void;
}> = ({ onSourcesChange }) => {
  const [sources, setSources] = useState<CustomSource[]>(getCustomSources());
  const [editing, setEditing] = useState<CustomSource | null>(null);
  const [error, setError] = useState<string>('');

  const refresh = () => {
    setSources(getCustomSources());
    onSourcesChange();
  };

  const handleSave = () => {
    if (!editing) return;
    const trimmed: CustomSource = {
      ...editing,
      name: editing.name.trim(),
      searchUrl: editing.searchUrl.trim(),
      infoUrl: editing.infoUrl.trim(),
      watchUrl: editing.watchUrl.trim(),
      headers: editing.headers.trim(),
      id: editing.id || newCustomSourceId(),
    };
    const validationError = validateCustomSource(trimmed);
    if (validationError) {
      setError(validationError);
      return;
    }
    saveCustomSource(trimmed);
    setEditing(null);
    setError('');
    refresh();
  };

  const handleDelete = (source: CustomSource) => {
    if (!window.confirm(`Delete source "${source.name}"?`)) return;
    deleteCustomSource(source.id);
    refresh();
  };

  return (
    <Group
      title="Your own sources"
      hint="Point Hoshi at any JSON API, for example a server you run yourself. They show up with a ⭐ in the source picker."
      keywords="custom add api"
    >
      {sources.length === 0 && !editing && <Element label="No custom sources yet." />}

      {sources.map((source) => (
        <Element
          key={source.id}
          label={`⭐ ${source.name}${source.kind === 'embed' ? ' [E]' : ''}${source.needsHumanCheck ? ' · ⚠ needs human check' : ''}`}
        >
          <div className="custom-source-actions">
            <button
              onClick={() => {
                setEditing({ ...source });
                setError('');
              }}
            >
              Edit
            </button>
            <button className="danger" onClick={() => handleDelete(source)}>
              Delete
            </button>
          </div>
        </Element>
      ))}

      {editing ? (
        <Extra>
          <div className="custom-source-form">
            <QuickSetup
              editing={editing}
              onApply={(changes) => setEditing({ ...editing, ...changes })}
            />
            <p className="custom-sources-help" style={{ margin: 0 }}>
              Links can use these placeholders: <code>{'{query}'}</code> (one%20piece),{' '}
              <code>{'{query+}'}</code> (one+piece), <code>{'{query-}'}</code> (one-piece),{' '}
              <code>{'{id}'}</code>, <code>{'{episodeId}'}</code>, <code>{'{episode}'}</code>,{' '}
              <code>{'{dub}'}</code> (dub/sub), <code>{'{dub01}'}</code> (1/0),{' '}
              <code>{'{anilistId}'}</code>. For sites whose API uses AniList ids, leave the Search
              URL empty and put <code>{'{anilistId}'}</code> in the Watch URL.
            </p>
            {CUSTOM_SOURCE_FIELDS.map((field) => (
              <label key={field.key}>
                <span>{field.label}</span>
                <input
                  type="text"
                  className="text-input-field"
                  placeholder={field.placeholder}
                  value={editing[field.key]}
                  onChange={(event) => setEditing({ ...editing, [field.key]: event.target.value })}
                />
              </label>
            ))}
            <label className="custom-source-checkbox">
              <input
                type="checkbox"
                checked={editing.kind === 'embed'}
                onChange={(event) =>
                  setEditing({ ...editing, kind: event.target.checked ? 'embed' : 'api' })
                }
              />
              <span>
                The Watch URL is a player page (show it as an embedded player instead of reading
                video links from it)
              </span>
            </label>
            {editing.needsHumanCheck && (
              <p className="custom-sources-help" style={{ margin: 0 }}>
                ⚠ This site asks for a human check (e.g. Cloudflare). When it does, a small window
                opens for you to complete it, then playback continues.
              </p>
            )}
            {error && <p className="custom-source-error">{error}</p>}
            <div className="custom-source-actions">
              <button onClick={handleSave}>Save</button>
              <button
                onClick={() => {
                  setEditing(null);
                  setError('');
                }}
              >
                Cancel
              </button>
            </div>
            <TestPanel source={editing} />
          </div>
        </Extra>
      ) : (
        <Element
          label="+ Add source"
          onClick={() => {
            setEditing({ ...EMPTY_CUSTOM_SOURCE });
            setError('');
          }}
        />
      )}
    </Group>
  );
};

const TORRENT_STORAGE_OPTIONS: Option[] = [
  { value: 'temp', label: 'Temporary folder' },
  { value: 'folder', label: 'A folder I choose' },
  { value: 'ram', label: 'RAM only' },
];

const TORRENT_KEEP_OPTIONS: Option[] = [
  { value: 'delete', label: 'Delete it' },
  { value: 'keep', label: 'Keep it on my PC' },
];

/** RAM limits up to the PC's memory minus 2 GB for everything else */
const ramOptions = (): Option[] => {
  const totalGB = Math.floor(os.totalmem() / 1024 ** 3);
  return [0.5, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64]
    .filter((gb) => gb <= Math.max(1, totalGB - 2))
    .map((gb) => ({ value: String(gb * 1024), label: gb < 1 ? '512 MB' : `${gb} GB` }));
};

const TORRENT_RESOLUTIONS: Option[] = [
  { value: '2160', label: '2160p' },
  { value: '1080', label: '1080p' },
  { value: '720', label: '720p' },
  { value: '480', label: '480p' },
];

interface ExtensionTest {
  /** busy: the site asked us to slow down, which says nothing about the extension */
  state: 'waiting' | 'testing' | 'ok' | 'busy' | 'bad';
  text?: string;
}

/** kept while the app runs, so the results are still there after a look around */
let lastTests: Record<string, ExtensionTest> = {};
const TESTS_EVENT = 'extension-tests-changed';

/** "owner/repo" for GitHub links, else the site and folder */
const repoName = (source: string) => {
  try {
    const url = new URL(source);
    const parts = url.pathname.split('/').filter(Boolean);
    if (/(^|\.)github(usercontent)?\.com$/.test(url.hostname)) return parts.slice(0, 2).join('/');
    return [url.hostname, ...parts.slice(0, -1)].join('/');
  } catch {
    return source;
  }
};

const MEDIA_NAMES: Record<string, string> = { sub: 'Sub', dub: 'Dub', both: 'Sub + Dub' };

const ExtensionRow: React.FC<{
  config: SavedExtension['config'];
  on: boolean;
  result?: ExtensionTest;
  children: React.ReactNode;
}> = ({ config, on, result, children }) => {
  const { query, all } = useContext(SettingsSearch);
  if (query && !all && !config.name.toLowerCase().includes(query.toLowerCase())) return null;
  return (
    <div className={`item extension ${on ? '' : 'off'}`}>
      <div className="item-text">
        <div className="extension-name">
          <p>{config.name}</p>
          <small>v{config.version}</small>
          <span className="extension-tag" title="How well its results match the episode">
            {config.accuracy} accuracy
          </span>
          {config.media && (
            <span className="extension-tag">{MEDIA_NAMES[config.media] ?? config.media}</span>
          )}
        </div>
        {result && (
          <div className={`item-hint extension-result ${result.state}`}>
            {result.state === 'waiting' && 'Waiting…'}
            {result.state === 'testing' && 'Testing…'}
            {result.state === 'ok' && '✓ Works'}
            {result.state === 'busy' &&
              'The site is busy (too many requests). Try again in a minute.'}
            {result.state === 'bad' && `✗ ${result.text}`}
          </div>
        )}
      </div>
      <div className="custom-source-actions">{children}</div>
    </div>
  );
};

/** Settings > Torrent: off by default, turned on only after the disclaimer */
const TorrentSection: React.FC<{ onSourcesChange: () => void }> = ({ onSourcesChange }) => {
  const [enabled, setEnabled] = useState<boolean>(isTorrentEnabled());
  const [showDisclaimer, setShowDisclaimer] = useState<boolean>(false);
  const [extensions, setExtensions] = useState<SavedExtension[]>(getExtensions());
  const [link, setLink] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [tests, setTests] = useState<Record<string, ExtensionTest>>(lastTests);
  const [resolution, setResolution] = useState<string>(
    String(STORE.get(TORRENT_RESOLUTION_KEY, '1080')),
  );
  const [storage, setStorage] = useState<string>(getTorrentStorage());
  const [folder, setFolder] = useState<string>(getTorrentFolder());
  const [ramMB, setRamMB] = useState<string>(String(getTorrentRamMB()));
  const [keep, setKeep] = useState<boolean>(getTorrentKeep());
  const [autoPick, setAutoPick] = useState<boolean>(isTorrentAutoPick());

  const chooseFolder = async (): Promise<string | null> => {
    // eslint-disable-next-line global-require
    const picked: string | null =
      await require('electron').ipcRenderer.invoke('torrent-pick-folder');
    if (!picked) return null;
    STORE.set(TORRENT_FOLDER_KEY, picked);
    setFolder(picked);
    return picked;
  };

  const handleStorage = async (value: string) => {
    if (value === 'folder' && !folder && !(await chooseFolder())) return;
    STORE.set(TORRENT_STORAGE_KEY, value);
    setStorage(value);
  };

  const setOn = (value: boolean) => {
    STORE.set(TORRENT_ENABLED_KEY, value);
    setEnabled(value);
    if (!value) stopTorrent();
    ensureChosenSource();
    onSourcesChange();
  };

  const handleToggle = () => {
    if (enabled) setOn(false);
    else setShowDisclaimer(true);
  };

  const refresh = () => setExtensions(getExtensions());

  const handleAdd = async () => {
    if (!link.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      const added = await addExtensionRepo(link);
      setMessage({ error: false, text: `Added: ${added.join(', ')}` });
      setLink('');
    } catch (error: any) {
      setMessage({ error: true, text: error?.message ?? String(error) });
    }
    setBusy(false);
    refresh();
  };

  const handleUpdate = async () => {
    setBusy(true);
    setMessage(null);
    const failed = await updateExtensions();
    setMessage(
      failed.length
        ? { error: true, text: `Could not update: ${failed.join(', ')}` }
        : { error: false, text: 'Extensions are up to date.' },
    );
    setBusy(false);
    refresh();
  };

  useEffect(() => {
    const onChange = () => setTests(lastTests);
    window.addEventListener(TESTS_EVENT, onChange);
    return () => window.removeEventListener(TESTS_EVENT, onChange);
  }, []);

  const setTest = (id: string, result: ExtensionTest) => {
    lastTests = { ...lastTests, [id]: result };
    window.dispatchEvent(new Event(TESTS_EVENT));
  };

  const handleTest = async (id: string) => {
    setTest(id, { state: 'testing' });
    let timer = 0;
    try {
      const ok = await Promise.race([
        testExtension(id),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error('No answer after 20 seconds')), 20000);
        }),
      ]);
      setTest(id, ok ? { state: 'ok' } : { state: 'bad', text: 'It says its site is not working' });
    } catch (error: any) {
      const text = String(error?.message ?? error);
      setTest(id, {
        state: /\b429\b|rate.?limit|too many requests/i.test(text) ? 'busy' : 'bad',
        text,
      });
    }
    window.clearTimeout(timer);
  };

  /** many of them ask Nyaa, which blocks a crowd: those go one after another */
  const handleTestAll = async () => {
    extensions.forEach((e) => setTest(e.config.id, { state: 'waiting' }));
    const ids = (nyaa: boolean) =>
      extensions
        .filter((e) => /nyaa/i.test(`${e.config.name} ${e.code}`) === nyaa)
        .map((e) => e.config.id);
    const crowd = ids(true);
    const others = ids(false);
    const lane = async (queue: string[], pause = 0): Promise<void> => {
      const id = queue.shift();
      if (!id) return;
      await handleTest(id);
      if (pause && queue.length) await new Promise((resolve) => setTimeout(resolve, pause));
      await lane(queue, pause);
    };
    await Promise.all([lane(crowd, 700), ...Array.from({ length: 6 }, () => lane(others))]);
  };

  const done = (id: string) => ['ok', 'busy', 'bad'].includes(tests[id]?.state ?? '');
  const testingOne = extensions.filter((e) => tests[e.config.id]?.state === 'testing').length;
  const tested = extensions.filter((e) => done(e.config.id));
  const testing = extensions.some((e) => tests[e.config.id]?.state === 'waiting') || testingOne > 1;
  const failed = extensions.filter((e) => tests[e.config.id]?.state === 'bad');
  const busySites = tested.filter((e) => tests[e.config.id]?.state === 'busy').length;
  const failedOn = failed.filter((e) => e.enabled);

  const turnOffFailed = () => {
    failedOn.forEach((e) => setExtensionEnabled(e.config.id, false));
    refresh();
  };

  const repos = [
    ...extensions.reduce(
      (map, e) => map.set(e.source, [...(map.get(e.source) ?? []), e]),
      new Map<string, SavedExtension[]>(),
    ),
  ];

  return (
    <>
      <Group title="Torrent streaming">
        <CheckboxElement
          label="Stream from torrents"
          hint={
            enabled
              ? 'Pick Torrent as the source to use it. The best result plays while it downloads; it is never used as an automatic fallback.'
              : 'Off. You get to read how it works before it turns on.'
          }
          checked={enabled}
          onChange={handleToggle}
        />

        {showDisclaimer && (
          <Extra>
            <div className="torrent-disclaimer">
              <h3>Before you turn on torrent streaming</h3>
              <ul>
                <li>
                  Hoshi doesn't include or recommend any torrent sites. You add extension repos
                  yourself (the same links Hayase uses), and what they find is up to them and you.
                </li>
                <li>
                  While you watch, the parts you've downloaded are shared with other people. That's
                  how BitTorrent works. Your IP address is visible to everyone in the torrent, and
                  copyright holders watch torrents.
                </li>
                <li>
                  Downloading or sharing copyrighted anime without permission may be illegal where
                  you live. You are responsible for what you stream. Use a VPN if that matters to
                  you.
                </li>
                <li>
                  Extension code is written by whoever runs the repo. Hoshi runs it in a sandbox
                  that can only search the web, but only add repos you trust.
                </li>
                <li>
                  By default files go to a temporary folder and are deleted when you close the
                  player. You can change that below (your own folder, keep episodes, or RAM only).
                  Dolby (AC3, DDP) and DTS audio are decoded by Hoshi; TrueHD audio and some video
                  formats can't be played.
                </li>
              </ul>
              <div className="custom-source-actions">
                <button
                  onClick={() => {
                    STORE.set(TORRENT_ACCEPTED_KEY, true);
                    setShowDisclaimer(false);
                    setOn(true);
                  }}
                >
                  I understand, turn it on
                </button>
                <button onClick={() => setShowDisclaimer(false)}>Cancel</button>
              </div>
            </div>
          </Extra>
        )}
      </Group>

      {enabled && (
        <>
          <Group title="Choosing a torrent">
            <SelectElement
              label="Preferred resolution"
              value={resolution}
              options={TORRENT_RESOLUTIONS}
              zIndex={5}
              onChange={(value: any) => {
                STORE.set(TORRENT_RESOLUTION_KEY, String(value));
                setResolution(String(value));
              }}
            />

            <CheckboxElement
              label="Choose the torrent myself"
              hint="Off: the best result plays automatically."
              keywords="autopick pick automatic"
              checked={!autoPick}
              onChange={() => {
                STORE.set(TORRENT_AUTOPICK_KEY, !autoPick);
                setAutoPick(!autoPick);
              }}
            />
          </Group>

          <Group title="Downloads">
            <SelectElement
              label="Where downloads go"
              value={storage}
              options={TORRENT_STORAGE_OPTIONS}
              zIndex={4}
              width={180}
              onChange={(value: any) => handleStorage(String(value))}
            />

            {storage === 'temp' && (
              <Extra keywords="download storage">
                <p className="custom-sources-help">
                  The system's temp folder. Deleted when you close the player.
                </p>
              </Extra>
            )}

            {storage === 'folder' && (
              <>
                <Element label="Folder" hint={folder}>
                  <div className="custom-source-actions">
                    <button onClick={chooseFolder}>Change…</button>
                  </div>
                </Element>
                <SelectElement
                  label="When you close the player"
                  value={keep ? 'keep' : 'delete'}
                  options={TORRENT_KEEP_OPTIONS}
                  zIndex={3}
                  width={180}
                  onChange={(value: any) => {
                    const next = String(value) === 'keep';
                    STORE.set(TORRENT_KEEP_KEY, next);
                    setKeep(next);
                  }}
                />
                <Extra keywords="download storage">
                  <p className="custom-sources-help">
                    {keep
                      ? 'The episode finishes downloading in the background and stays in this folder. You can change this per episode in the choose-torrent popup.'
                      : 'Only the files Hoshi downloaded are deleted; anything already in the folder is left alone. You can keep a single episode from the choose-torrent popup.'}{' '}
                    Got a RAM disk? Pick its drive here.
                  </p>
                </Extra>
              </>
            )}

            {storage === 'ram' && (
              <>
                <SelectElement
                  label={`RAM to use (this PC has ${Math.round(os.totalmem() / 1024 ** 3)} GB)`}
                  value={ramMB}
                  options={ramOptions()}
                  zIndex={3}
                  width={180}
                  onChange={(value: any) => {
                    STORE.set(TORRENT_RAM_KEY, Number(value));
                    setRamMB(String(value));
                  }}
                />
                <Extra keywords="download storage">
                  <p className="custom-sources-help">
                    Nothing is written to your drives. When the limit is reached, the parts you
                    watched longest ago are dropped and downloaded again if you seek back. Freed
                    when you close the player. Episodes can't be kept in this mode.
                  </p>
                </Extra>
              </>
            )}
          </Group>

          <Group
            title="Extensions"
            hint="They do the searching. Add the same repo links Hayase uses."
            keywords="extension repo test update nyaa"
          >
            {extensions.length > 0 && (
              <Extra keywords="test all update all">
                <div className="extension-toolbar">
                  <span role="status">
                    {testing
                      ? `Tested ${tested.length} of ${extensions.length}…`
                      : tested.length > 1
                        ? `${tested.length - failed.length - busySites} work${failed.length ? `, ${failed.length} failed` : ''}${busySites ? `, ${busySites} to try again later` : ''}`
                        : `${extensions.length} extensions, ${extensions.filter((e) => e.enabled).length} on`}
                  </span>
                  <div className="custom-source-actions">
                    {!testing && failedOn.length > 0 && failed.length < tested.length && (
                      <button onClick={turnOffFailed}>
                        Turn off the {failedOn.length} that failed
                      </button>
                    )}
                    <button disabled={testing} onClick={handleTestAll}>
                      {testing ? 'Testing…' : 'Test all'}
                    </button>
                    <button disabled={busy} onClick={handleUpdate}>
                      Update all
                    </button>
                  </div>
                </div>
              </Extra>
            )}
            <Extra>
              <div className="custom-source-form">
                <label>
                  <span>
                    Extension repo (manifest link, e.g. gh:user/repo or https://…/index.json)
                  </span>
                  <input
                    type="text"
                    className="text-input-field"
                    placeholder="gh:user/repo"
                    value={link}
                    onChange={(event) => setLink(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') handleAdd();
                    }}
                  />
                </label>
                {message && (
                  <p
                    className={message.error ? 'custom-source-error' : 'custom-sources-help'}
                    style={{ margin: 0 }}
                  >
                    {message.text}
                  </p>
                )}
                <div className="custom-source-actions">
                  <button disabled={busy || !link.trim()} onClick={handleAdd}>
                    {busy ? 'Working…' : 'Add repo'}
                  </button>
                </div>
              </div>
            </Extra>
          </Group>

          {repos.map(([source, list]) => (
            <Group key={source} title={repoName(source)} keywords="extensions repo">
              {list.map(({ config, enabled: on }) => {
                const result = tests[config.id];
                return (
                  <ExtensionRow key={config.id} config={config} on={on} result={result}>
                    <button
                      disabled={result?.state === 'testing'}
                      onClick={() => handleTest(config.id)}
                    >
                      Test
                    </button>
                    <button
                      className="danger"
                      onClick={() => {
                        if (!window.confirm(`Remove ${config.name}?`)) return;
                        removeExtension(config.id);
                        refresh();
                      }}
                    >
                      Remove
                    </button>
                    <Switch
                      label={`Use ${config.name}`}
                      checked={on}
                      onChange={() => {
                        setExtensionEnabled(config.id, !on);
                        refresh();
                      }}
                    />
                  </ExtensionRow>
                );
              })}
            </Group>
          ))}
        </>
      )}
    </>
  );
};

/** Sync & Storage: everything in one file, and back */
const BackupSection: React.FC = () => {
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [imported, setImported] = useState<boolean>(false);

  const exportAll = async () => {
    try {
      const date = new Date().toISOString().slice(0, 10);
      // eslint-disable-next-line global-require
      const saved: string | null = await require('electron').ipcRenderer.invoke('save-text-file', {
        defaultName: `hoshi-backup-${date}.json`,
        content: exportAppData(),
        filters: [{ name: 'Hoshi backup', extensions: ['json'] }],
      });
      if (saved) setStatus({ text: `Saved to ${saved}.`, error: false });
    } catch (error: any) {
      logError('Backup export failed', error);
      setStatus({ text: error?.message ?? String(error), error: true });
    }
  };

  const importAll = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const backup = readBackup(await file.text());
      const when = backup.exportedAt
        ? new Date(backup.exportedAt).toLocaleString()
        : 'an unknown date';
      if (
        !window.confirm(
          `Restore the backup from ${when}?\n\nIt contains ${backup.summary}.\nYour current settings, history and local list are replaced by the backup's.`,
        )
      )
        return;
      importAppData(backup.data);
      setImported(true);
      setStatus({ text: `Restored ${backup.summary}.`, error: false });
    } catch (error: any) {
      logError('Backup import failed', error);
      setStatus({ text: error?.message ?? String(error), error: true });
    }
  };

  return (
    <div className="custom-source-form">
      <p className="custom-sources-help" style={{ margin: 0 }}>
        <strong>Back up everything.</strong> Settings, watch history, your local list, ratings,
        saved source matches and custom sources, in one file. Your AniList sign-in is not included.
      </p>
      <div className="custom-source-actions">
        <button onClick={exportAll}>Export backup</button>
        <button onClick={() => fileRef.current?.click()}>Restore from backup</button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={importAll}
        />
      </div>
      {status && (
        <p
          className={status.error ? 'custom-source-error' : 'custom-sources-help'}
          style={{ margin: 0 }}
        >
          {status.text}
        </p>
      )}
      {imported && (
        <div className="custom-source-actions">
          <button onClick={() => window.location.reload()}>Reload app to apply</button>
        </div>
      )}
    </div>
  );
};

/** Sound output device (modules/audioOutput.ts) */
const AudioOutputSetting: React.FC = () => {
  const [devices, setDevices] = useState<AudioOutput[]>([]);
  const [chosen, setChosen] = useState<AudioOutput | null>(getAudioOutput);
  useEffect(() => {
    const load = () => {
      listAudioOutputs()
        .then(setDevices)
        .catch(() => setDevices([]));
    };
    load();
    navigator.mediaDevices.addEventListener('devicechange', load);
    return () => navigator.mediaDevices.removeEventListener('devicechange', load);
  }, []);
  const found = findAudioOutput(devices, chosen);
  return (
    <SelectElement
      label="Audio output device"
      keywords="sound speakers headphones"
      value={found?.id ?? chosen?.id ?? ''}
      options={[
        { value: '', label: 'Windows default' },
        ...devices.map((d) => ({ value: d.id, label: d.label })),
        // unplugged: Windows' default plays until it's back
        ...(chosen && !found
          ? [{ value: chosen.id, label: `${chosen.label} (not connected)` }]
          : []),
      ]}
      zIndex={7}
      width={340}
      onChange={(value: any) => {
        const next = devices.find((d) => d.id === value) ?? null;
        if (value && !next) return; // the unplugged one: already chosen
        setAudioOutput(next);
        setChosen(next);
      }}
    />
  );
};

/** the bar at the bottom, or a collapsible sidebar (modules/navLayout.ts) */
const NavLayoutSetting: React.FC = () => {
  const [layout, setLayout] = useState<NavLayout>(getNavLayout);
  const [onHover, setOnHover] = useState<boolean>(isSidebarOnHover);
  return (
    <>
      <SelectElement
        label="Navigation"
        hint="Where the menu sits."
        keywords="sidebar bottom bar"
        value={layout}
        options={[
          { value: 'bottom', label: 'Bottom bar' },
          { value: 'sidebar', label: 'Sidebar' },
        ]}
        zIndex={2}
        width={130}
        onChange={(value: any) => {
          setNavLayout(value);
          setLayout(value);
        }}
      />
      {layout === 'sidebar' && (
        <CheckboxElement
          label="Open the sidebar on hover"
          hint="It stays collapsed until the mouse is over it."
          checked={onHover}
          onChange={() => {
            setSidebarOnHover(!onHover);
            setOnHover(!onHover);
          }}
        />
      )}
    </>
  );
};

/** an anime on its own page, or in a pop-up (modules/infoPage.ts) */
const InfoPageSetting: React.FC = () => {
  const [full, setFull] = useState<boolean>(isInfoPageFull);
  return (
    <CheckboxElement
      label="Open anime in a pop-up"
      hint="Shows them over the page you're on, instead of on a page of their own."
      keywords="info card full own page popup window"
      checked={!full}
      onChange={() => {
        setInfoPageFull(!full);
        setFull(!full);
      }}
    />
  );
};

/** Back in the player (modules/playerSession.ts) */
const MiniplayerSetting: React.FC = () => {
  const [on, setOn] = useState<boolean>(isMiniplayerOn);
  return (
    <CheckboxElement
      label="Miniplayer"
      hint="Going back keeps the episode open in a corner while you browse."
      checked={on}
      onChange={() => {
        setMiniplayerOn(!on);
        setOn(!on);
      }}
    />
  );
};

/** which of an anime's names is shown (modules/titles.ts) */
const TitleLanguageSetting: React.FC = () => {
  const [language, setLanguage] = useState<TitleLanguage>(getTitleLanguage);
  return (
    <SelectElement
      label="Anime names"
      hint="The language titles are shown in."
      keywords="title english japanese romaji"
      value={language}
      options={[
        { value: 'english', label: 'English' },
        { value: 'romaji', label: 'Japanese (Shingeki no Kyojin)' },
        { value: 'native', label: 'Japanese (進撃の巨人)' },
      ]}
      zIndex={4}
      width={270}
      onChange={(value: any) => {
        setTitleLanguage(value);
        setLanguage(value);
      }}
    />
  );
};

/** pausing while Hoshi isn't the active window (modules/playerBehavior.ts) */
const AwaySetting: React.FC = () => {
  const [mode, setMode] = useState<AwayMode>(getAwayMode);
  return (
    <SelectElement
      label="Auto-pause"
      hint="When you switch to another window."
      keywords="focus inactive background"
      value={mode}
      options={[
        { value: 'off', label: 'Off' },
        { value: 'pause', label: 'Pause' },
        { value: 'resume', label: 'Pause, resume when back' },
      ]}
      zIndex={9}
      width={230}
      onChange={(value: any) => {
        setAwayMode(value);
        setMode(value);
      }}
    />
  );
};

/** how long the player's controls stay after the mouse stops */
const HideDelaySetting: React.FC = () => {
  const [delay, setDelay] = useState<number>(getHideDelay);
  return (
    <SelectElement
      label="Hide the controls after"
      hint="How long they stay once the mouse stops moving."
      keywords="overlay ui timer mouse seconds"
      value={delay}
      options={HIDE_DELAYS.map((ms) => ({
        value: ms,
        label: ms === 1000 ? '1 second' : `${ms / 1000} seconds`,
      }))}
      zIndex={8}
      width={140}
      onChange={(value: any) => {
        setHideDelay(value);
        setDelay(value);
      }}
    />
  );
};

/** opens what was playing again at the next start (modules/lastPlaying.ts) */
const ReopenSetting: React.FC = () => {
  const [on, setOn] = useState<boolean>(isReopenOn);
  return (
    <CheckboxElement
      label="Keep the last anime open"
      hint="If Hoshi is closed while an episode is open, it opens again, paused, next time."
      keywords="resume startup"
      checked={on}
      onChange={() => {
        setReopenOn(!on);
        setOn(!on);
      }}
    />
  );
};

/** recolor themes: accent swatches + background palettes */
const ThemeSetting: React.FC = () => {
  const [accent, setAccentState] = useState<string>(getAccentId());
  const [background, setBackgroundState] = useState<string>(getBackgroundId());
  return (
    <div className="theme-setting">
      <div className="theme-row">
        <span className="theme-label">Accent color</span>
        <div className="theme-swatches">
          {ACCENTS.map((a) => (
            <button
              key={a.id}
              className={`theme-swatch ${accent === a.id ? 'active' : ''}`}
              style={{ backgroundColor: a.color }}
              title={a.name}
              onClick={() => {
                setAccent(a.id);
                setAccentState(a.id);
              }}
            />
          ))}
        </div>
      </div>
      <div className="theme-row">
        <span className="theme-label">Background</span>
        <div className="theme-backgrounds">
          {BACKGROUNDS.map((b) => (
            <button
              key={b.id}
              className={`theme-background ${background === b.id ? 'active' : ''}`}
              onClick={() => {
                setBackground(b.id);
                setBackgroundState(b.id);
              }}
            >
              <span className="preview">
                {b.colors.slice(0, 4).map((c) => (
                  <span key={c} style={{ backgroundColor: c }} />
                ))}
              </span>
              {b.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

/** Anime4K upscaling for the built-in player (WebGPU, runs on your GPU) */
const UpscaleSetting: React.FC = () => {
  const [mode, setMode] = useState<UpscaleMode>(
    () => (STORE.get(UPSCALE_STORE_KEY, 'off') as UpscaleMode) || 'off',
  );
  const supported = isWebGPUAvailable();
  const hint = UPSCALE_MODES.find((m) => m.value === mode)?.hint;
  return (
    <>
      <SelectElement
        label="Anime4K upscaling"
        keywords="upscale sharpen gpu"
        hint={
          !supported
            ? 'Your GPU or driver does not support WebGPU, so upscaling is unavailable.'
            : mode === 'off'
              ? 'Mode A suits most anime. The "+" modes look better but need a fast GPU; if playback stutters, pick a lighter mode.'
              : `${hint}. You can also change this from the gear menu while watching.`
        }
        value={mode}
        options={UPSCALE_MODES.map((m) => ({ value: m.value, label: m.label }))}
        zIndex={2}
        width={150}
        onChange={(value: any) => {
          const next = (value?.target?.value ?? value) as UpscaleMode;
          STORE.set(UPSCALE_STORE_KEY, next);
          setMode(next);
          window.dispatchEvent(new CustomEvent(UPSCALE_EVENT, { detail: next }));
        }}
      />
    </>
  );
};

/** Local copy of the AniList list (modules/listMirror.ts) */
/** the sign-in syncs, so logging out does too */
const hasPairedDevices = () =>
  !!STORE.get('sync_pc') ||
  ['sync_devices', 'sync_hosts'].some((key) => ((STORE.get(key) as unknown[] | undefined) ?? []).length > 0);

const ListMirrorSetting: React.FC = () => {
  const [on, setOn] = useState(mirrorSetting);
  const [status, setStatus] = useState<MirrorStatus>(getMirrorStatus);
  const [, tick] = useState(0);
  useEffect(() => {
    const onStatus = (event: Event) => setStatus((event as CustomEvent).detail as MirrorStatus);
    window.addEventListener(MIRROR_STATUS_EVENT, onStatus);
    const timer = window.setInterval(() => tick((t) => t + 1), 30000); // "x min ago"
    return () => {
      window.removeEventListener(MIRROR_STATUS_EVENT, onStatus);
      window.clearInterval(timer);
    };
  }, []);

  const ago = (time: number | null) => {
    if (!time) return 'not yet';
    const minutes = Math.round((Date.now() - time) / 60000);
    return minutes < 1 ? 'just now' : minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
  };

  let line = '';
  if (!on) line = 'Off: every list page asks AniList directly.';
  else if (status.syncing && !status.active) line = 'Downloading your AniList list…';
  else if (status.syncing) line = 'Checking AniList for changes…';
  else if (status.active)
    line = `${status.entries} anime. Checked AniList ${ago(status.lastCheck)}.${
      status.pending
        ? ` ${status.pending} change${status.pending === 1 ? '' : 's'} waiting to be sent.`
        : ' Everything is sent.'
    }`;
  else line = 'Not downloaded yet.';

  return (
    <>
      <CheckboxElement
        label="Keep a local copy of my list"
        hint="Lists open instantly, and changes are sent to AniList in the background."
        checked={on}
        onChange={() => {
          const next = !on;
          STORE.set(MIRROR_SETTING_KEY, next);
          setOn(next);
          if (next) syncMirror({ full: true });
          else if (
            !getOutbox().length ||
            window.confirm(
              'Some changes have not been sent to AniList yet. Turn off and discard them?',
            )
          ) {
            clearMirror();
            window.location.reload(); // back to reading straight from AniList
          } else {
            STORE.set(MIRROR_SETTING_KEY, true);
            setOn(true);
          }
        }}
      />
      {on && (
        <Element
          label="Last sync"
          keywords="anilist refresh"
          hint={`${line} Changes made on the AniList site show up within a few minutes, or when you switch back to Hoshi.${status.error ? ` ${status.error}` : ''}`}
        >
          <div className="custom-source-actions">
            <button
              disabled={status.syncing}
              onClick={() => syncMirror({ full: true, removals: true })}
            >
              {status.syncing ? 'Syncing…' : 'Sync now'}
            </button>
          </div>
        </Element>
      )}
    </>
  );
};

/** Hoshi's own HDR filter (PC, needs an HDR screen with Windows HDR on) */
const HdrSetting: React.FC = () => {
  const [mode, setMode] = useState<HdrMode>(getHdrMode);
  const [screen, setScreen] = useState(canShowHdr);
  useEffect(() => {
    const query = window.matchMedia('(dynamic-range: high)');
    const onChange = () => setScreen(canShowHdr());
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  if ((process as any).platform !== 'win32') return null;
  const locked = !screen;
  return (
    <>
      <SelectElement
        label="HDR filter"
        keywords="highlights brighter"
        hint={
          !screen
            ? 'Needs an HDR screen with HDR turned on in Windows (Settings > System > Display > Use HDR).'
            : 'Lifts highlights above normal white; shadows and midtones stay as they are. Works with Upscaling and Frame gen; Deband pauses while it is on. Also in the gear menu while watching.'
        }
        value={locked ? 'off' : mode}
        options={[
          { value: 'off', label: 'Off' },
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
        ]}
        zIndex={1}
        width={150}
        disabled={locked}
        onChange={(value: any) => {
          const next = (value?.target?.value ?? value) as HdrMode;
          setHdrMode(next);
          setMode(next);
        }}
      />
    </>
  );
};

/** Frame generation (PC): RIFE needs a runtime download, then a restart */
const FrameGenSetting: React.FC = () => {
  // eslint-disable-next-line global-require
  const { ipcRenderer } = require('electron');
  const [mode, setMode] = useState<FrameGenMode>(getFrameGenMode);
  const [status, setStatus] = useState<FrameGenStatus | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState<string>('');

  useEffect(() => {
    ipcRenderer
      .invoke('framegen-status')
      .then(setStatus)
      .catch(() => setStatus(null));
    const onProgress = (_event: unknown, p: { done: number; total: number }) =>
      setProgress(Math.min(100, Math.round((p.done / p.total) * 100)));
    ipcRenderer.on('framegen-progress', onProgress);
    return () => {
      ipcRenderer.removeListener('framegen-progress', onProgress);
    };
  }, []);

  if (!status?.supported) return null;
  const mb = Math.round(status.downloadSize / 1e6);
  const busy = progress !== null;

  const install = async () => {
    setMessage('');
    setProgress(0);
    try {
      const next = await ipcRenderer.invoke('framegen-install');
      setStatus(next);
      setMessage('Installed. Restarting Hoshi…');
      window.setTimeout(() => ipcRenderer.invoke('framegen-restart'), 1500);
    } catch (error) {
      setProgress(null);
      setMessage(
        `Download failed: ${error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': /, '') : String(error)}`,
      );
    }
  };

  return (
    <>
      <SelectElement
        label="Smoother motion (RIFE)"
        keywords="framegen frame generation fps interpolation"
        hint="Adds in-between frames on your GPU. 120 fps needs a 120 Hz or faster screen. Built-in player only."
        value={mode}
        options={[
          { value: 'off', label: 'Off' },
          { value: '60', label: '60 fps' },
          { value: '120', label: '120 fps' },
        ]}
        zIndex={1}
        width={150}
        onChange={(value: any) => {
          const next = (value?.target?.value ?? value) as FrameGenMode;
          setFrameGenMode(next);
          setMode(next);
        }}
      />
      <Element
        label="Runtime"
        keywords="framegen frame generation download onnx directml"
        hint={
          message ||
          (status.installed
            ? `Installed (ONNX Runtime ${status.version}, DirectML).`
            : `Needed for frame generation: Microsoft's ONNX Runtime, a ${mb} MB download. Hoshi restarts afterwards.`)
        }
      >
        <div className="custom-source-actions">
          {!status.installed && (
            <button disabled={busy} onClick={install}>
              {busy ? `Downloading… ${progress}%` : 'Download'}
            </button>
          )}
          {status.installed && (
            <button
              className="danger"
              disabled={busy}
              onClick={async () => {
                if (
                  !window.confirm(
                    'Remove the frame generation runtime? You can download it again later.',
                  )
                )
                  return;
                setFrameGenMode('off');
                setMode('off');
                setStatus(await ipcRenderer.invoke('framegen-remove'));
                setMessage('Removed. Restart Hoshi to free it completely.');
              }}
            >
              Remove
            </button>
          )}
        </div>
      </Element>
    </>
  );
};

const Tab4: React.FC<{ viewerId: number | null }> = ({ viewerId }) => {
  const logged = useContext(AuthContext);

  useEffect(() => {
    if (viewerId && !userFetched)
      (async () => {
        const viewerInfo = await getViewerInfo(viewerId);
        const displayAdultContent = viewerInfo.options.displayAdultContent as boolean;
        STORE.set('adult_content', displayAdultContent);
        setUserFetched(true);
        setAdultContent(displayAdultContent);
      })();
  });

  const [activeSection, setActiveSection] = useState<string>('General');
  /** phones show the list of pages first */
  const [picked, setPicked] = useState<boolean>(false);
  const [query, setQuery] = useState<string>('');
  const pageRef = useRef<HTMLDivElement>(null);

  const openSection = (name: string) => {
    setQuery('');
    setActiveSection(name);
    setPicked(true);
    pageRef.current?.scrollTo(0, 0);
  };

  const { state: target } = useLocation();
  useEffect(() => {
    if (target?.page) openSection(target.page);
  }, [target]);

  const [updateProgress, setUpdateProgress] = useState<boolean>(
    STORE.get('update_progress') as boolean,
  );
  const [autoplayNext, setAutoplayNext] = useState<boolean>(STORE.get('autoplay_next') as boolean);
  const [embedNative, setEmbedNative] = useState<boolean>(isEmbedNativeEnabled());
  const [autoFallback, setAutoFallback] = useState<boolean>(isAutoFallbackEnabled());
  const [introFinder, setIntroFinder] = useState<boolean>(isIntroFinderOn);
  const [autoSkipIntro, setAutoSkipIntro] = useState<boolean>(
    STORE.get(AUTO_SKIP_INTRO_KEY) === true,
  );
  const [autoSkipOutro, setAutoSkipOutro] = useState<boolean>(
    STORE.get(AUTO_SKIP_OUTRO_KEY) === true,
  );
  const [subtitleSize, setSubtitleSize] = useState<string>(getSubtitleSize());
  const [subtitleBackground, setSubtitleBackground] = useState<string>(getSubtitleBackground());
  const [rememberSource, setRememberSource] = useState<boolean>(
    STORE.get('remember_source') !== false,
  );
  const [watchDubbed, setWatchDubbed] = useState<boolean>(STORE.get('dubbed') as boolean);
  const [selectedLanguage, setSelectedLanguage] = useState<string>(
    STORE.get('source_flag') as string,
  );
  const [introSkipTime, setIntroSkipTime] = useState<number>(
    STORE.get('intro_skip_time') as number,
  );
  const [showDuration, setShowDuration] = useState<boolean>(STORE.get('show_duration') as boolean);
  const [episodesPerPage, setEpisodesPerPage] = useState<number>(
    STORE.get('episodes_per_page') as number,
  );
  const [skipTime, setSkipTime] = useState<number>(STORE.get('key_press_skip') as number);
  const [adultChanged, setAdultChanged] = useState<boolean>(false);
  const [hideHentaiOn, setHideHentaiOn] = useState<boolean>(STORE.get('hide_hentai') !== false);
  const [adultContent, setAdultContent] = useState<boolean>(STORE.get('adult_content') as boolean);
  const [lightMode, setLightMode] = useState<boolean>(STORE.get('light_mode') as boolean);

  const [sourceOptions, setSourceOptions] = useState<Option[]>(getGroupedSourceOptions());
  const [historyCleared, setHistoryCleared] = useState<boolean>(false);
  const [userFetched, setUserFetched] = useState<boolean>(false);

  const handleEpisodesPerPage = (value: any) => {
    STORE.set('episodes_per_page', parseInt(value));
    setEpisodesPerPage(parseInt(value));
  };

  const handleLogOut = () => {
    if (!window.confirm('Log out of AniList?')) return;
    require('electron').ipcRenderer.send('logout');
  };

  const handleClearHistory = () => {
    if (
      !window.confirm(
        'Clear your watch history on this device? Continue Watching and where you stopped in each episode are forgotten. This cannot be undone.',
      )
    )
      return;
    STORE.set('history', { entries: {} });
    setHistoryCleared(true);
  };

  const handleLightMode = () => {
    const val = !lightMode;

    STORE.set('light_mode', val);
    setLightMode(val);
  };

  const handleAdultContent = async () => {
    STORE.set('adult_content', !adultContent);
    setAdultChanged(true);
    if (STORE.get('access_token')) {
      const mutation = `mutation($adultContent:Boolean){
        UpdateUser(displayAdultContent:$adultContent) {
          id
          name
        }
      }`;

      var headers: { [key: string]: string } = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: 'Bearer ' + STORE.get('access_token'),
      };

      var variables = {
        adultContent: !adultContent,
      };

      const options = getOptions(mutation, variables);
      await makeRequest('POST', 'https://graphql.anilist.co', headers, options);
    }

    setAdultContent(!adultContent);
  };

  const handleUpdateProgressChange = () => {
    STORE.set('update_progress', !updateProgress);
    setUpdateProgress(!updateProgress);
  };

  const handleWatchDubbedChange = () => {
    STORE.set('dubbed', !watchDubbed);
    setWatchDubbed(!watchDubbed);
  };

  const handleLanguageChange = (value: any) => {
    STORE.set('source_flag', value);
    setSelectedLanguage(value);
  };

  const handleIntroSkipTimeChange = (value: any) => {
    STORE.set('intro_skip_time', parseInt(value));
    setIntroSkipTime(parseInt(value));
  };

  const handleSkipTimeChange = (value: any) => {
    STORE.set('key_press_skip', parseInt(value));
    setSkipTime(parseInt(value));
  };

  const handleShowDurationChange = () => {
    STORE.set('show_duration', !showDuration);
    setShowDuration(!showDuration);
  };

  const handleAutoplayNextChange = () => {
    STORE.set('autoplay_next', !autoplayNext);
    setAutoplayNext(!autoplayNext);
  };

  const getDetailedOSInfo = () => {
    const platform = os.platform();
    const arch = os.arch();
    const release = os.release();
    const osType = os.type();

    return `${osType} ${arch} (${release})`;
  };

  const pages: {
    name: string;
    about: string;
    icon: IconDefinition;
    content: () => React.ReactNode;
  }[] = [
    {
      name: 'General',
      about: 'Updates, 18+ titles, startup, Discord',
      icon: faGear,
      content: () => (
        <>
          <UpdatesSection />
          <Group title="What you see">
            <CheckboxElement
              label="Show 18+ content"
              keywords="adult nsfw"
              checked={adultContent}
              onChange={handleAdultContent}
            />
            <CheckboxElement
              label="Hide Hentai"
              hint="Other 18+ titles stay visible."
              keywords="adult nsfw"
              checked={hideHentaiOn}
              onChange={() => {
                STORE.set('hide_hentai', !hideHentaiOn);
                setHideHentaiOn(!hideHentaiOn);
                setAdultChanged(true);
              }}
            />
            {adultChanged && (
              <Extra keywords="18+">
                <div className="custom-source-actions">
                  <span className="custom-sources-help" style={{ alignSelf: 'center' }}>
                    Already-loaded pages still show the old setting.
                  </span>
                  <button onClick={() => window.location.reload()}>Reload app to apply</button>
                </div>
              </Extra>
            )}
          </Group>
          <Group title="When Hoshi starts">
            <ReopenSetting />
          </Group>
          <Group title="Discord">
            <DiscordSection />
          </Group>
        </>
      ),
    },
    {
      name: 'Appearance',
      about: 'Colors, anime names, layout',
      icon: faPalette,
      content: () => (
        <>
          <Group title="Theme">
            <Extra keywords="accent color background dark theme">
              <ThemeSetting />
            </Extra>
          </Group>
          <Group title="Anime">
            <TitleLanguageSetting />
            <InfoPageSetting />
            <SelectElement
              label="Episodes per page"
              value={episodesPerPage}
              options={[
                { value: 5, label: '5' },
                { value: 10, label: '10' },
                { value: 20, label: '20' },
                { value: 30, label: '30' },
                { value: 40, label: '40' },
                { value: 50, label: '50' },
              ]}
              zIndex={1}
              onChange={handleEpisodesPerPage}
            />
          </Group>
          <Group title="Layout">
            <NavLayoutSetting />
          </Group>
        </>
      ),
    },
    {
      name: 'Playback',
      about: 'Autoplay, skipping, subtitles',
      icon: faCirclePlay,
      content: () => (
        <>
          <Group title="Episodes">
            <CheckboxElement
              label="Autoplay next episode"
              checked={autoplayNext}
              onChange={handleAutoplayNextChange}
            />
            <CheckboxElement
              label="Skip intros automatically"
              hint="When the intro's time is known."
              keywords="opening"
              checked={autoSkipIntro}
              onChange={() => {
                STORE.set(AUTO_SKIP_INTRO_KEY, !autoSkipIntro);
                setAutoSkipIntro(!autoSkipIntro);
              }}
            />
            <CheckboxElement
              label="Skip outros automatically"
              hint="Goes to the next episode when autoplay is on."
              keywords="ending"
              checked={autoSkipOutro}
              onChange={() => {
                STORE.set(AUTO_SKIP_OUTRO_KEY, !autoSkipOutro);
                setAutoSkipOutro(!autoSkipOutro);
              }}
            />
            <SelectElement
              label="Intro skip button"
              hint="How far it jumps when the intro's time isn't known, in seconds."
              keywords="duration opening"
              value={introSkipTime}
              options={[
                { value: 60, label: '60' },
                { value: 65, label: '65' },
                { value: 70, label: '70' },
                { value: 75, label: '75' },
                { value: 80, label: '80' },
                { value: 85, label: '85' },
                { value: 90, label: '90' },
                { value: 95, label: '95' },
              ]}
              zIndex={4}
              onChange={handleIntroSkipTimeChange}
            />
            <SelectElement
              label="Arrow key skip"
              hint="Seconds per press."
              keywords="amount seek keyboard"
              value={skipTime}
              options={[
                { label: '1', value: 1 },
                { label: '2', value: 2 },
                { label: '3', value: 3 },
                { label: '4', value: 4 },
                { label: '5', value: 5 },
              ]}
              zIndex={3}
              onChange={handleSkipTimeChange}
            />
          </Group>
          <Group title="Player">
            <MiniplayerSetting />
            <AwaySetting />
            <HideDelaySetting />
            {(process as any).platform === 'win32' && <AudioOutputSetting />}
            <CheckboxElement
              label="Show the full length"
              hint="Off: the time that is left."
              keywords="duration remaining time"
              checked={showDuration}
              onChange={handleShowDurationChange}
            />
          </Group>
          <Group title="Subtitles">
            <SelectElement
              label="Size"
              keywords="subtitle text"
              value={subtitleSize}
              options={SUBTITLE_SIZES.map((size) => ({ label: size.label, value: size.value }))}
              zIndex={6}
              onChange={(value: any) => {
                setSubtitleStyle(SUBTITLE_SIZE_KEY, value);
                setSubtitleSize(value);
              }}
            />
            <SelectElement
              label="Style"
              keywords="subtitle background outline"
              value={subtitleBackground}
              options={SUBTITLE_BACKGROUNDS}
              zIndex={5}
              onChange={(value: any) => {
                setSubtitleStyle(SUBTITLE_BACKGROUND_KEY, value);
                setSubtitleBackground(value);
              }}
            />
          </Group>
        </>
      ),
    },
    {
      name: 'Video quality',
      about: 'Upscaling, frame generation, HDR',
      icon: faWandMagicSparkles,
      content: () => (
        <>
          <Group title="Upscaling">
            <UpscaleSetting />
          </Group>
          <Group title="Frame generation">
            <FrameGenSetting />
          </Group>
          <Group title="HDR">
            <HdrSetting />
          </Group>
        </>
      ),
    },
    {
      name: 'Sources',
      about: 'Where episodes come from',
      icon: faLayerGroup,
      content: () => (
        <>
          <Group title="Playing episodes">
            {resolveSource(selectedLanguage) ? (
            <SelectElement
              label="Source"
              hint="Where episodes play from."
              keywords="language provider default"
              value={selectedLanguage}
              options={sourceOptions}
              zIndex={10}
              onChange={handleLanguageChange}
              width={180}
            />
            ) : (
              <Element
                label={sourceOptions.length ? 'No source chosen' : 'No sources yet'}
                hint="Add a source list below and Hoshi uses it from then on."
                keywords="source"
              />
            )}
            <CheckboxElement
              label="Watch dubbed"
              keywords="dub sub language"
              checked={watchDubbed}
              onChange={handleWatchDubbedChange}
            />
            <CheckboxElement
              label="Remember the source"
              hint="Pressing Watch doesn't ask for one each time."
              keywords="picker"
              checked={rememberSource}
              onChange={() => {
                const value = !rememberSource;
                STORE.set('remember_source', value);
                setRememberSource(value);
              }}
            />
            <CheckboxElement
              label="Try the next source by itself"
              hint="When the chosen one can't play an episode (Native first, then Hybrid)."
              keywords="fallback automatic"
              checked={autoFallback}
              onChange={() => {
                const value = !autoFallback;
                STORE.set(AUTO_FALLBACK_KEY, value);
                setAutoFallback(value);
              }}
            />
            <CheckboxElement
              label="Hybrid player"
              hint="Plays embedded sources in Hoshi's own player when possible, so progress is tracked. Otherwise the site's player is used."
              keywords="embedded native"
              checked={embedNative}
              onChange={() => {
                const value = !embedNative;
                STORE.set(EMBED_NATIVE_KEY, value);
                setSourceOptions(getGroupedSourceOptions());
                setEmbedNative(value);
              }}
            />
          </Group>
          <SourceListsSection
            hybrid={embedNative}
            onSourcesChange={() => {
              setSourceOptions(getGroupedSourceOptions());
              setSelectedLanguage(STORE.get('source_flag') as string);
            }}
          />
          <CustomSourcesSection
            onSourcesChange={() => {
              setSourceOptions(getGroupedSourceOptions());
              setSelectedLanguage(STORE.get('source_flag') as string);
            }}
          />
        </>
      ),
    },
    {
      name: 'Torrent',
      about: 'Streaming, downloads, extensions',
      icon: faMagnet,
      content: () => (
        <>
          <TorrentSection
            onSourcesChange={() => {
              setSourceOptions(getGroupedSourceOptions());
              setSelectedLanguage(STORE.get('source_flag') as string);
            }}
          />
        </>
      ),
    },
    {
      name: 'Experiments',
      about: 'New things that may still change',
      icon: faFlask,
      content: () => (
        <>
          <DownloadsSettings
            onSourcesChange={() => {
              setSourceOptions(getGroupedSourceOptions());
              setSelectedLanguage(STORE.get('source_flag') as string);
            }}
          />
          <Group title="Intros and outros">
            <CheckboxElement
              label="Find missing intros and outros"
              hint="When nobody has timed them, Hoshi listens for the song this episode shares with the next one. You get the Skip button; these are never skipped automatically. This downloads some extra: usually 20 to 90 MB per episode, and twice that for a show's first one. Doesn't work with torrents or embedded players."
              keywords="skip opening ending detect sound audio"
              checked={introFinder}
              onChange={() => {
                setIntroFinderOn(!introFinder);
                setIntroFinder(!introFinder);
              }}
            />
          </Group>
        </>
      ),
    },
    {
      name: 'Account & Sync',
      about: 'AniList, your devices, backup',
      icon: faRotate,
      content: () => (
        <>
          <Group title="AniList" keywords="account">
            {logged && (
              <CheckboxElement
                label="Update AniList as I watch"
                hint="Progress and lists change by themselves."
                keywords="automatic"
                checked={updateProgress}
                onChange={handleUpdateProgressChange}
              />
            )}
            {logged && <ListMirrorSetting />}
            <AniListClientSection />
            {logged && (
              <Element
                label="Log out"
                keywords="sign out logout account"
                hint={`Of AniList, on this device${hasPairedDevices() ? ' and the ones paired with it' : ''}. Your list stays on AniList.`}
              >
                <div className="custom-source-actions">
                  <button className="danger" onClick={handleLogOut}>
                    Log out
                  </button>
                </div>
              </Element>
            )}
          </Group>
          <Group title="Local list">
            <LocalListSection />
          </Group>
          <Group title="Your devices">
            <Extra keywords="sync pair qr code android app phone pc computer laptop wifi">
              <PhoneSyncSection />
            </Extra>
          </Group>
          <Group title="Backup and history">
            <Extra keywords="backup export restore import settings">
              <BackupSection />
            </Extra>
            <Element
              label="Clear watch history"
              keywords="delete local"
              hint={
                historyCleared
                  ? 'Cleared.'
                  : 'On this device only. Your AniList list stays as it is.'
              }
            >
              <div className="custom-source-actions">
                <button className="danger" disabled={historyCleared} onClick={handleClearHistory}>
                  Clear
                </button>
              </div>
            </Element>
          </Group>
        </>
      ),
    },
  ];

  const searching = query.trim();
  const shown = searching ? pages : pages.filter((page) => page.name === activeSection);

  return (
    <div className="body-container show-tab" ref={pageRef}>
      <div className="main-container">
        <Heading text="Settings" />

        <div className={`settings-page ${picked ? 'picked' : ''} ${searching ? 'searching' : ''}`}>
          <div className="left">
            <div className="settings-search">
              <FontAwesomeIcon icon={faMagnifyingGlass} />
              <input
                type="text"
                aria-label="Search settings"
                placeholder="Search settings"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => event.key === 'Escape' && setQuery('')}
              />
              {query && (
                <button aria-label="Clear the search" onClick={() => setQuery('')}>
                  <FontAwesomeIcon icon={faXmark} />
                </button>
              )}
            </div>
            <nav className="settings-nav" aria-label="Settings pages">
              {pages.map((page) => {
                const active = !searching && page.name === activeSection;
                return (
                  <button
                    key={page.name}
                    className={active ? 'active' : ''}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => openSection(page.name)}
                  >
                    <FontAwesomeIcon className="icon" icon={page.icon} />
                    <span className="name">
                      {page.name}
                      <span className="about">{page.about}</span>
                    </span>
                    <FontAwesomeIcon className="go" icon={faChevronRight} />
                  </button>
                );
              })}
            </nav>
            <div className="version">
              <p>{`Hoshi v${require('../../../package.json').version}`}</p>
              <p>{getDetailedOSInfo()}</p>
            </div>
          </div>

          <div className="right">
            {shown.map((page) => (
              <div className="settings-section" key={page.name}>
                <header>
                  <button
                    className="settings-back"
                    aria-label="All settings"
                    onClick={() => setPicked(false)}
                  >
                    <FontAwesomeIcon icon={faChevronLeft} />
                  </button>
                  <div>
                    <h2>{page.name}</h2>
                    <p>{page.about}</p>
                  </div>
                </header>
                <SettingsSearch.Provider value={{ query: searching, all: false, where: page.name }}>
                  {page.content()}
                </SettingsSearch.Provider>
              </div>
            ))}
            {searching && <p className="settings-none">No setting matches “{searching}”.</p>}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Tab4;
