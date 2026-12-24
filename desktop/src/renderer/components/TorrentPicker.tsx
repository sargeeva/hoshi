import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  addExtensionRepo,
  getExtensions,
  getTorrentKeep,
  getTorrentStorage,
  isTorrentFailed,
  parseTorrentLink,
  PASTED_TITLE,
  searchTorrents,
  TORRENT_PICK_EVENT,
  TorrentPickRequest,
  TorrentResult,
} from '../../modules/providers/torrent';
import './styles/TorrentPicker.css';

/**
 * "Choose a torrent" popup, shown when Torrent is the source and an episode
 * is opened (unless Settings > Torrent > pick automatically is on). Lists
 * every enabled extension's results; a magnet link / info hash / .torrent
 * link can be pasted instead, and extension repos can be added right here.
 */

const formatSize = (bytes: number) => {
  if (!bytes) return '';
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
};

const formatDate = (ms: number) => {
  if (!ms) return '';
  const days = Math.floor((Date.now() - ms) / 86400000);
  if (days < 1) return 'today';
  if (days < 31) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
};

const meta = (r: TorrentResult) => (
  <span className="torrent-picker-meta">
    <span className={r.seeders > 0 ? 'seeds' : 'seeds none'}>▲ {r.seeders}</span>
    <span>▼ {r.leechers}</span>
    {r.size > 0 && <span>{formatSize(r.size)}</span>}
    {r.date > 0 && <span>{formatDate(r.date)}</span>}
    <span className={`acc ${r.accuracy}`}>{r.accuracy}</span>
    <span className="ext">{r.extension}</span>
  </span>
);

const TorrentPicker = () => {
  const [request, setRequest] = useState<TorrentPickRequest | null>(null);
  const [results, setResults] = useState<TorrentResult[]>([]);
  const [searching, setSearching] = useState(false);
  /** extension calls still running */
  const [pending, setPending] = useState(0);
  const searchId = useRef(0);
  const [searchError, setSearchError] = useState('');
  const [magnet, setMagnet] = useState('');
  const [magnetError, setMagnetError] = useState('');
  const [repo, setRepo] = useState('');
  const [repoMessage, setRepoMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [addingRepo, setAddingRepo] = useState(false);
  const [showRepo, setShowRepo] = useState(false);
  const [keep, setKeep] = useState(getTorrentKeep());
  const [filter, setFilter] = useState('');

  const canKeep = getTorrentStorage() === 'folder';

  const search = async (req: TorrentPickRequest, fresh = false) => {
    const id = ++searchId.current;
    setSearching(true);
    setSearchError('');
    setResults([]);
    try {
      // results show up as each extension answers
      const list = await searchTorrents(req.anilistId, req.episode, req.dubbed, fresh, (partial, left) => {
        if (id !== searchId.current) return;
        setResults(partial);
        setPending(left);
      });
      if (id !== searchId.current) return;
      setResults(list);
    } catch (error: any) {
      if (id !== searchId.current) return;
      setResults([]);
      setSearchError(error?.message ?? String(error));
    }
    setPending(0);
    setSearching(false);
  };

  useEffect(() => {
    const onPick = (event: Event) => {
      const req = (event as CustomEvent<TorrentPickRequest>).detail;
      setRequest(req);
      setMagnet('');
      setMagnetError('');
      setRepoMessage(null);
      setFilter('');
      setKeep(getTorrentKeep());
      setShowRepo(getExtensions().length === 0);
      search(req);
    };
    window.addEventListener(TORRENT_PICK_EVENT, onPick);
    return () => window.removeEventListener(TORRENT_PICK_EVENT, onPick);
  }, []);

  const close = (choice: Parameters<TorrentPickRequest['resolve']>[0]) => {
    searchId.current++; // ignore a search still running
    request?.resolve(choice);
    setRequest(null);
  };

  useEffect(() => {
    if (!request) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request]);

  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length
      ? results.filter((r) => words.every((w) => r.title.toLowerCase().includes(w)))
      : results;
  }, [results, filter]);

  if (!request) return null;

  const { playing } = request;
  const isPlaying = (r: TorrentResult) => !!playing?.hash && r.hash === playing.hash.toLowerCase();
  const playingResult = results.find(isPlaying);

  const playMagnet = () => {
    const parsed = parseTorrentLink(magnet);
    if (!parsed) {
      setMagnetError('Paste a magnet link, a 40-character info hash or a link to a .torrent file.');
      return;
    }
    close({ ...parsed, title: PASTED_TITLE, keep: canKeep ? keep : false });
  };

  const addRepo = async () => {
    if (!repo.trim()) return;
    setAddingRepo(true);
    setRepoMessage(null);
    try {
      const added = await addExtensionRepo(repo);
      setRepoMessage({ error: false, text: `Added: ${added.join(', ')}` });
      setRepo('');
      await search(request, true);
    } catch (error: any) {
      setRepoMessage({ error: true, text: error?.message ?? String(error) });
    }
    setAddingRepo(false);
  };

  const noExtensions = getExtensions().filter((e) => e.enabled).length === 0;

  return createPortal(
    <div className="torrent-picker-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close(null)}>
      <div className="torrent-picker" role="dialog" aria-label="Choose a torrent">
        <div className="torrent-picker-header">
          <h2>Choose a torrent · Episode {request.episode}</h2>
          <button className="torrent-picker-x" onClick={() => close(null)} aria-label="Close">
            ✕
          </button>
        </div>

        {request.error && <p className="torrent-picker-error">{request.error}. Pick another one.</p>}

        {playing && (
          <div className="torrent-picker-now">
            <span className="torrent-badge playing">Playing now</span>
            <span className="torrent-picker-title">{playing.title}</span>
            {playing.file && playing.file !== playing.title && (
              <span className="torrent-picker-file">{playing.file}</span>
            )}
            {playingResult && meta(playingResult)}
          </div>
        )}

        <div className="torrent-picker-row">
          <input
            type="text"
            placeholder="Paste a magnet link, info hash or .torrent link"
            value={magnet}
            onChange={(e) => {
              setMagnet(e.target.value);
              setMagnetError('');
            }}
            onKeyDown={(e) => e.key === 'Enter' && playMagnet()}
          />
          <button onClick={playMagnet} disabled={!magnet.trim()}>
            Play
          </button>
        </div>
        {magnetError && <p className="torrent-picker-error">{magnetError}</p>}

        <div className="torrent-picker-toolbar">
          <input
            type="text"
            className="torrent-picker-filter"
            placeholder="Filter results (e.g. 1080 subsplease)"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <button onClick={() => search(request, true)} disabled={searching}>
            Search again
          </button>
          {request.onOtherSources && (
            <button
              onClick={() => {
                const { onOtherSources } = request;
                close(null);
                onOtherSources?.();
              }}
            >
              Other sources
            </button>
          )}
          <button onClick={() => setShowRepo(!showRepo)}>{showRepo ? 'Hide' : '+ Add source'}</button>
          {canKeep && (
            <label className="torrent-picker-keep">
              <input type="checkbox" checked={keep} onChange={() => setKeep(!keep)} />
              Keep on my PC
            </label>
          )}
        </div>

        {showRepo && (
          <div className="torrent-picker-repo">
            <div className="torrent-picker-row">
              <input
                type="text"
                placeholder="Extension repo: gh:user/repo or https://…/index.json"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addRepo()}
              />
              <button onClick={addRepo} disabled={addingRepo || !repo.trim()}>
                {addingRepo ? 'Adding…' : 'Add'}
              </button>
            </div>
            {repoMessage && (
              <p className={repoMessage.error ? 'torrent-picker-error' : 'torrent-picker-note'}>
                {repoMessage.text}
              </p>
            )}
          </div>
        )}

        <div className="torrent-picker-list">
          {searching && (
            <p className="torrent-picker-note">
              {results.length
                ? `Still waiting for ${pending} search${pending === 1 ? '' : 'es'}…`
                : `Searching ${getExtensions().filter((e) => e.enabled).length} extension(s)…`}
            </p>
          )}
          {!searching && searchError && <p className="torrent-picker-error">{searchError}</p>}
          {!searching && !searchError && noExtensions && (
            <p className="torrent-picker-note">
              No extensions are on. Add a source above, or paste a magnet link.
            </p>
          )}
          {!searching && !searchError && !noExtensions && shown.length === 0 && (
            <p className="torrent-picker-note">
              {results.length ? 'Nothing matches the filter.' : 'No results for this episode.'}
            </p>
          )}
          {(!searching || results.length > 0) &&
            shown.map((r) => (
              <button
                key={r.hash}
                className={`torrent-picker-item ${isPlaying(r) ? 'playing' : ''}`}
                // the one that's on just keeps playing
                onClick={() =>
                  close(
                    isPlaying(r)
                      ? null
                      : { link: r.link, hash: r.hash, title: r.title, keep: canKeep ? keep : false },
                  )
                }
              >
                <span className="torrent-picker-title">
                  {isPlaying(r) && <span className="torrent-badge playing">Playing</span>}
                  {r.type === 'best' && <span className="torrent-badge best">Best</span>}
                  {r.type === 'batch' && <span className="torrent-badge">Batch</span>}
                  {isTorrentFailed(request.anilistId, request.episode, request.dubbed, r.hash) && (
                    <span className="torrent-badge failed">Didn't start</span>
                  )}
                  {r.title || r.hash}
                </span>
                {meta(r)}
              </button>
            ))}
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default TorrentPicker;
