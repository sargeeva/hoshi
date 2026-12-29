import Store from 'electron-store';

/**
 * Downloads (Settings > Experiments, off by default). Kept apart from
 * ./downloads.ts so the source list can use it. On a phone they go to a folder
 * of the app's own (Hoshi-Android/tools/engine/downloads.ts).
 */

const STORE = new Store();
const ON_KEY = 'experiment_downloads';
const FOLDER_KEY = 'downloads_folder';
const QUALITY_KEY = 'downloads_quality';
const WIFI_KEY = 'downloads_wifi_only';
const PLACE_KEY = 'downloads_place';
/** whether anything was in the folder at the last look */
const ANY_KEY = 'downloads_any';

/** the source_flag value for what's been downloaded */
export const LOCAL_FLAG = 'LOCAL';
/** sent by the Sub / Dub and source pickers */
export const PLAY_CHOICE_EVENT = 'play-choice';

export const isPhone = (process as any).platform === 'android';
export const isDownloadsOn = () => STORE.get(ON_KEY, false) === true;
export const setDownloadsOn = (on: boolean) => STORE.set(ON_KEY, on);

export const isLocalOn = () => isDownloadsOn() && STORE.get(ANY_KEY, false) === true;
export const setAnyDownloads = (any: boolean) => {
  if ((STORE.get(ANY_KEY, false) === true) !== any) STORE.set(ANY_KEY, any);
};

export const getDownloadFolder = async (): Promise<string> => {
  if (isPhone) return 'phone';
  const chosen = STORE.get(FOLDER_KEY, '') as string;
  if (chosen) return chosen;
  // eslint-disable-next-line global-require
  return require('electron').ipcRenderer.invoke('downloads-default-folder');
};
export const setDownloadFolder = (folder: string) => STORE.set(FOLDER_KEY, folder);

/** the most lines to download; 0 = the best there is */
export const getDownloadQuality = (): number => Number(STORE.get(QUALITY_KEY, 0)) || 0;
export const setDownloadQuality = (height: number) => STORE.set(QUALITY_KEY, height);

/** phone: nothing is downloaded over mobile data */
export const isWifiOnly = () => STORE.get(WIFI_KEY, true) !== false;
export const setWifiOnly = (on: boolean) => STORE.set(WIFI_KEY, on);

/** phone: new downloads go to Downloads/Hoshi instead of the app's own storage */
export const isInDownloads = () => STORE.get(PLACE_KEY, '') === 'downloads';
export const setInDownloads = (on: boolean) => STORE.set(PLACE_KEY, on ? 'downloads' : 'app');
