import Store from 'electron-store';

/**
 * Full backup: settings, watch history, the local list, ratings, saved
 * source matches and custom sources, in one JSON file. Sign-in tokens and
 * caches that rebuild themselves are left out.
 */

const STORE = new Store();
const BACKUP_TYPE = 'hoshi-full-backup';

const isExcluded = (key: string) =>
  /token|secret|password|cookie/i.test(key) ||
  key === 'logged' ||
  // what this device is still downloading, and whether it has any
  // (nor where they go: another phone hasn't allowed that folder)
  ['downloads_queue', 'downloads_any', 'downloads_place'].includes(key) ||
  // pairings belong to this device, and hold their keys
  ['sync_devices', 'sync_hosts', 'sync_pc', 'sync_device_id'].includes(key) ||
  (/_cache$/.test(key) && key !== 'provider_match_cache');

export const exportAppData = (): string => {
  const data: Record<string, unknown> = {};
  Object.entries(STORE.store as Record<string, unknown>).forEach(([key, value]) => {
    if (!isExcluded(key)) data[key] = value;
  });
  return JSON.stringify(
    {
      type: BACKUP_TYPE,
      // eslint-disable-next-line global-require
      appVersion: require('../../package.json').version,
      exportedAt: new Date().toISOString(),
      data,
    },
    null,
    1,
  );
};

export const readBackup = (text: string) => {
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That file is not a Hoshi backup (it is not valid JSON).');
  }
  if (parsed?.type !== BACKUP_TYPE || typeof parsed.data !== 'object' || !parsed.data)
    throw new Error(
      'That file is not a full Hoshi backup. (List-only backups are imported under General > Local list.)',
    );
  const data = parsed.data as Record<string, unknown>;
  const history = (data.history as any)?.entries;
  const localList = (data.local_list as any)?.entries;
  return {
    data,
    exportedAt: String(parsed.exportedAt ?? ''),
    summary: [
      `${Object.keys(data).length} settings`,
      history ? `${Object.keys(history).length} shows in watch history` : null,
      localList ? `${Object.keys(localList).length} shows in the local list` : null,
    ]
      .filter(Boolean)
      .join(', '),
  };
};

/** replaces everything the backup contains (other settings stay as they are) */
export const importAppData = (data: Record<string, unknown>) => {
  Object.entries(data).forEach(([key, value]) => {
    if (!isExcluded(key)) STORE.set(key, value);
  });
};
