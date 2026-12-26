import { LOCAL_FLAG } from './downloadSettings';
import Store from 'electron-store';

import { AnimeHistoryEntry, History } from '../types/historyTypes';
import { reloadHistory } from './history';
import { LocalList, notifyListChanged } from './localList';
import { resolveSource } from './providers/custom';
import { forgetSourceLists, SOURCE_LISTS_KEY } from './providers/sourceLists';
import { Rating } from './ratings';
import { ACCOUNT_SETTINGS, SyncedSettings } from './syncAccount';

export { ACCOUNT_SETTINGS, accountKeyText, joinAccount, splitAccount } from './syncAccount';
export type { SyncedSettings } from './syncAccount';

/**
 * Phone <-> PC and PC <-> PC sync (same file in the desktop and Android apps).
 *
 * Each side sends everything it has; both end up with the merge:
 *   - list entries:   the most recently changed copy wins; a removal wins
 *                     over an older copy (removals are remembered)
 *   - watch history:  per episode, the most recent watch wins
 *   - ratings:        the most recent wins; cleared ratings are remembered
 *   - source matches and custom sources: combined
 *   - settings, source lists, torrent extensions and the AniList sign-in: per setting,
 *     the most recent change wins (SYNCED_SETTINGS / ACCOUNT_SETTINGS);
 *     the sign-in travels encrypted with the pairing token (sealed)
 * PCs also share PC_SETTINGS with each other. Volume, upscaling, download
 * folders and the like stay per device.
 */

const STORE = new Store();

export const LIST_DELETED_KEY = 'local_list_deleted';
export const RATINGS_DELETED_KEY = 'ratings_deleted';
const TOMBSTONE_DAYS = 120;

export interface SyncPayload {
  version: 1;
  device: string;
  sentAt: number;
  localList: LocalList | null;
  listDeleted: Record<string, number>;
  history: History;
  ratings: Record<string, Rating>;
  ratingsDeleted: Record<string, number>;
  providerMatches: Record<string, any>;
  customSources: any[];
  /** missing from apps older than settings sync */
  settings?: SyncedSettings;
  /** the account part of settings, encrypted for the trip (see splitAccount) */
  sealed?: { iv: string; data: string };
}

/** settings that follow you between devices (source_flag last: it needs torrent_enabled and the source lists) */
export const SYNCED_SETTINGS = [
  'adult_content',
  'hide_hentai',
  'dubbed',
  'subtitle_language',
  'subtitle_size',
  'subtitle_background',
  'auto_skip_intro',
  'auto_skip_outro',
  'intro_skip_time',
  'autoplay_next',
  'auto_source_fallback',
  'embed_native_player',
  'remember_source',
  'update_progress',
  'show_duration',
  'episodes_per_page',
  'calendar_mode',
  'calendar_only_list',
  'trailer_volume_on',
  'player_deband',
  'light_mode',
  'theme_accent',
  'theme_background',
  'torrent_enabled',
  'torrent_disclaimer_accepted',
  'torrent_extensions',
  'torrent_resolution',
  'torrent_autopick',
  SOURCE_LISTS_KEY,
  'source_flag',
];

/** only between PCs: these work differently on a phone, or not at all */
const PC_SETTINGS = [
  'title_language',
  'nav_layout',
  'nav_sidebar_hover',
  'info_page_full',
  'key_press_skip',
  'pause_when_away',
  'controls_hide_delay',
  'miniplayer',
  'reopen_last',
  'rich_presence',
  'check_updates',
];

const ALL_SETTINGS = [
  ...ACCOUNT_SETTINGS,
  ...((window as any).Capacitor ? [] : PC_SETTINGS),
  ...SYNCED_SETTINGS,
];
const STAMPS_KEY = 'sync_setting_stamps';
const SEEN_KEY = 'sync_setting_seen';


/** short fingerprint of a value ('' = not set) */
const fingerprint = (value: unknown) => {
  if (value === undefined || value === null) return '';
  const text = JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length}:${hash.toString(36)}`;
};

/**
 * Stamps every setting that changed since the last look with the current
 * time. A setting this device never had claims nothing (stamp 0), so a
 * fresh install never overwrites the other side.
 */
export const stampSettings = () => {
  const stamps = { ...((STORE.get(STAMPS_KEY, {}) as Record<string, number>) ?? {}) };
  const seen = { ...((STORE.get(SEEN_KEY, {}) as Record<string, string>) ?? {}) };
  let changed = false;
  ALL_SETTINGS.forEach((key) => {
    const now = fingerprint(STORE.get(key));
    if (seen[key] === now) return;
    if (!(key in seen) && now === '') seen[key] = '';
    else stamps[key] = Date.now();
    seen[key] = now;
    changed = true;
  });
  if (changed) {
    STORE.set(STAMPS_KEY, stamps);
    STORE.set(SEEN_KEY, seen);
  }
  return stamps;
};

/**
 * Just joined another PC: its settings win over the ones here, however new
 * these are. What it never set is taken from here, and so is the AniList
 * sign-in when only this PC has one.
 */
export const yieldSettings = (theirs: { signedIn: boolean; now: number }) => {
  const stamps = stampSettings();
  const keepAccount = !theirs.signedIn && STORE.get('logged') === true;
  // the clocks can differ a little
  const newest = Math.max(Date.now(), theirs.now) + 1;
  ALL_SETTINGS.forEach((key) => {
    stamps[key] = keepAccount && ACCOUNT_SETTINGS.includes(key) ? newest : 1;
  });
  STORE.set(STAMPS_KEY, stamps);
};

const collectSettings = (): SyncedSettings => {
  const stamps = stampSettings();
  const values: Record<string, unknown> = {};
  ALL_SETTINGS.forEach((key) => {
    const value = STORE.get(key);
    if (value !== undefined) values[key] = value;
  });
  // downloads are only on this PC, and so is the choice to play them
  if (values.source_flag === LOCAL_FLAG) {
    delete values.source_flag;
    delete stamps.source_flag;
  }
  return { values, stamps };
};

const mergeSettings = (local?: SyncedSettings, remote?: SyncedSettings): SyncedSettings | undefined => {
  if (!local || !remote) return local ?? remote;
  const values: Record<string, unknown> = {};
  const stamps: Record<string, number> = {};
  ALL_SETTINGS.forEach((key) => {
    // a tie keeps this device's value
    const side = (remote.stamps?.[key] ?? 0) > (local.stamps?.[key] ?? 0) ? remote : local;
    if (side.values?.[key] !== undefined) values[key] = side.values[key];
    if (side.stamps?.[key] !== undefined) stamps[key] = side.stamps[key];
  });
  return { values, stamps };
};

/** changes a setting here without it counting as a change to sync */
export const setWithoutSyncing = (key: string, value: unknown) => {
  if (value === undefined) STORE.delete(key);
  else STORE.set(key, value);
  const seen = { ...((STORE.get(SEEN_KEY, {}) as Record<string, string>) ?? {}) };
  seen[key] = fingerprint(value);
  STORE.set(SEEN_KEY, seen);
};

const applySettings = (merged?: SyncedSettings) => {
  const result = { settings: 0, accountChanged: false };
  if (!merged) return result;
  const stamps = { ...((STORE.get(STAMPS_KEY, {}) as Record<string, number>) ?? {}) };
  const seen = { ...((STORE.get(SEEN_KEY, {}) as Record<string, string>) ?? {}) };
  ALL_SETTINGS.forEach((key) => {
    if (!(key in (merged.stamps ?? {}))) return;
    const value = merged.values?.[key];
    if (key === 'source_flag' && STORE.get(key) === LOCAL_FLAG) return;
    // a source this device doesn't have (yet): keep its own choice
    if (key === 'source_flag' && value !== undefined && !resolveSource(value as string)) return;
    if (fingerprint(value) !== fingerprint(STORE.get(key))) {
      if (value === undefined) STORE.delete(key);
      else STORE.set(key, value);
      if (key === SOURCE_LISTS_KEY) forgetSourceLists();
      if (ACCOUNT_SETTINGS.includes(key)) result.accountChanged = true;
      else result.settings += 1;
    }
    stamps[key] = merged.stamps[key];
    seen[key] = fingerprint(value);
  });
  STORE.set(STAMPS_KEY, stamps);
  STORE.set(SEEN_KEY, seen);
  return result;
};


/** remembers that an anime was taken off the list (so sync doesn't bring it back) */
export const rememberListRemoval = (anilistId: number | string) => {
  const deleted = (STORE.get(LIST_DELETED_KEY, {}) as Record<string, number>) ?? {};
  deleted[String(anilistId)] = Date.now();
  STORE.set(LIST_DELETED_KEY, deleted);
};

export const rememberRatingRemoval = (anilistId: number | string) => {
  const deleted = (STORE.get(RATINGS_DELETED_KEY, {}) as Record<string, number>) ?? {};
  deleted[String(anilistId)] = Date.now();
  STORE.set(RATINGS_DELETED_KEY, deleted);
};

export const collectSyncData = (device: string): SyncPayload => ({
  version: 1,
  device,
  sentAt: Date.now(),
  localList: (STORE.get('local_list', null) as LocalList | null) ?? null,
  listDeleted: (STORE.get(LIST_DELETED_KEY, {}) as Record<string, number>) ?? {},
  history: (STORE.get('history', { entries: {} }) as History) ?? { entries: {} },
  ratings: (STORE.get('ratings', {}) as Record<string, Rating>) ?? {},
  ratingsDeleted: (STORE.get(RATINGS_DELETED_KEY, {}) as Record<string, number>) ?? {},
  providerMatches: (STORE.get('provider_match_cache', {}) as Record<string, any>) ?? {},
  customSources: (STORE.get('custom_sources', []) as any[]) ?? [],
  settings: collectSettings(),
});

const mergeTombstones = (a: Record<string, number>, b: Record<string, number>) => {
  const cutoff = Date.now() - TOMBSTONE_DAYS * 24 * 3600 * 1000;
  const result: Record<string, number> = {};
  [a ?? {}, b ?? {}].forEach((side) =>
    Object.entries(side).forEach(([id, at]) => {
      if (at > cutoff && at > (result[id] ?? 0)) result[id] = at;
    }),
  );
  return result;
};

const newestEpisode = (entry?: AnimeHistoryEntry) =>
  Math.max(0, ...Object.values(entry?.history ?? {}).map((e) => e?.timestamp ?? 0));

const mergeHistory = (a: History, b: History): History => {
  const entries: History['entries'] = {};
  const ids = new Set([...Object.keys(a?.entries ?? {}), ...Object.keys(b?.entries ?? {})]);
  ids.forEach((id) => {
    const left = (a?.entries as any)?.[id] as AnimeHistoryEntry | undefined;
    const right = (b?.entries as any)?.[id] as AnimeHistoryEntry | undefined;
    if (!left || !right) {
      (entries as any)[id] = left ?? right;
      return;
    }
    const episodes: AnimeHistoryEntry['history'] = { ...left.history };
    Object.entries(right.history ?? {}).forEach(([episode, value]) => {
      const mine = (episodes as any)[episode];
      if (!mine || (value?.timestamp ?? 0) > (mine?.timestamp ?? 0)) (episodes as any)[episode] = value;
    });
    (entries as any)[id] = {
      history: episodes,
      data: newestEpisode(right) > newestEpisode(left) ? right.data : left.data,
    };
  });
  return { entries };
};

export const mergeSyncData = (local: SyncPayload, remote: SyncPayload): SyncPayload => {
  const listDeleted = mergeTombstones(local.listDeleted, remote.listDeleted);
  const ratingsDeleted = mergeTombstones(local.ratingsDeleted, remote.ratingsDeleted);

  // list
  let localList: LocalList | null = null;
  if (local.localList || remote.localList) {
    const base = local.localList ?? remote.localList!;
    const entries: LocalList['entries'] = {};
    [remote.localList?.entries ?? {}, local.localList?.entries ?? {}].forEach((side) =>
      Object.entries(side).forEach(([id, entry]) => {
        if (!entries[id] || (entry?.updatedAt ?? 0) > (entries[id]?.updatedAt ?? 0)) entries[id] = entry;
      }),
    );
    Object.entries(listDeleted).forEach(([id, at]) => {
      if (entries[id] && at >= (entries[id].updatedAt ?? 0)) delete entries[id];
    });
    localList = { ...base, entries };
  }

  // ratings
  const ratings: Record<string, Rating> = {};
  [remote.ratings ?? {}, local.ratings ?? {}].forEach((side) =>
    Object.entries(side).forEach(([id, rating]) => {
      if (!ratings[id] || (rating?.at ?? 0) > (ratings[id]?.at ?? 0)) ratings[id] = rating;
    }),
  );
  Object.entries(ratingsDeleted).forEach(([id, at]) => {
    if (ratings[id] && at >= (ratings[id].at ?? 0)) delete ratings[id];
  });

  // custom sources: by id, this device's copy wins
  const sources = new Map<string, any>();
  [...(remote.customSources ?? []), ...(local.customSources ?? [])].forEach((s) => s?.id && sources.set(s.id, s));

  return {
    version: 1,
    device: local.device,
    sentAt: Date.now(),
    localList,
    listDeleted,
    history: mergeHistory(local.history, remote.history),
    ratings,
    ratingsDeleted,
    providerMatches: { ...(remote.providerMatches ?? {}), ...(local.providerMatches ?? {}) },
    customSources: [...sources.values()],
    settings: mergeSettings(local.settings, remote.settings),
  };
};

/** the same whatever order the keys are in */
const inOrder = (_key: string, value: any) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;

/** nothing to save: a merge changed nothing on this device */
export const isSameSyncData = (a: SyncPayload, b: SyncPayload) => {
  const text = ({ device, sentAt, sealed, ...rest }: SyncPayload) => JSON.stringify(rest, inOrder);
  return text(a) === text(b);
};

/** saves a merge and refreshes what the open pages show */
export const applySyncData = (merged: SyncPayload) => {
  const settings = applySettings(merged.settings);
  if (merged.localList) STORE.set('local_list', merged.localList);
  STORE.set(LIST_DELETED_KEY, merged.listDeleted);
  STORE.set('history', merged.history);
  STORE.set('ratings', merged.ratings);
  STORE.set(RATINGS_DELETED_KEY, merged.ratingsDeleted);
  STORE.set('provider_match_cache', merged.providerMatches);
  STORE.set('custom_sources', merged.customSources);
  reloadHistory();
  notifyListChanged({});
  try {
    // eslint-disable-next-line global-require
    require('electron').ipcRenderer.send('update-section', 'history');
  } catch {
    // not available
  }
  return settings;
};

/** what changed, for the status line ("3 list changes, 5 episodes") */
export const describeSync = (before: SyncPayload, after: SyncPayload) => {
  const listChanges = Object.entries(after.localList?.entries ?? {}).filter(
    ([id, entry]) => before.localList?.entries?.[id]?.updatedAt !== entry.updatedAt,
  ).length + Object.keys(before.localList?.entries ?? {}).filter((id) => !after.localList?.entries?.[id]).length;
  let episodes = 0;
  Object.entries(after.history.entries ?? {}).forEach(([id, entry]) =>
    Object.entries(entry.history ?? {}).forEach(([episode, value]: [string, any]) => {
      if ((before.history.entries as any)?.[id]?.history?.[episode]?.timestamp !== value?.timestamp) episodes++;
    }),
  );
  return { listChanges, episodes };
};
