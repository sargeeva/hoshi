import Store from 'electron-store';

/**
 * Downloads (Settings > Experiments, off by default, PC only). Kept apart
 * from ./downloads.ts so the source list can use it.
 */

const STORE = new Store();
const ON_KEY = 'experiment_downloads';
const FOLDER_KEY = 'downloads_folder';
const QUALITY_KEY = 'downloads_quality';
/** whether anything was in the folder at the last look */
const ANY_KEY = 'downloads_any';

/** the source_flag value for what's been downloaded */
export const LOCAL_FLAG = 'LOCAL';

export const canDownload = () => (process as any).platform !== 'android';
export const isDownloadsOn = () => canDownload() && STORE.get(ON_KEY, false) === true;
export const setDownloadsOn = (on: boolean) => STORE.set(ON_KEY, on);

export const isLocalOn = () => isDownloadsOn() && STORE.get(ANY_KEY, false) === true;
export const setAnyDownloads = (any: boolean) => {
  if ((STORE.get(ANY_KEY, false) === true) !== any) STORE.set(ANY_KEY, any);
};

export const getDownloadFolder = async (): Promise<string> => {
  const chosen = STORE.get(FOLDER_KEY, '') as string;
  if (chosen) return chosen;
  // eslint-disable-next-line global-require
  return require('electron').ipcRenderer.invoke('downloads-default-folder');
};
export const setDownloadFolder = (folder: string) => STORE.set(FOLDER_KEY, folder);

/** the most lines to download; 0 = the best there is */
export const getDownloadQuality = (): number => Number(STORE.get(QUALITY_KEY, 0)) || 0;
export const setDownloadQuality = (height: number) => STORE.set(QUALITY_KEY, height);
