import { ipcRenderer } from 'electron';

/** puts text on the clipboard (pages can't use Electron's clipboard any more, the main process can) */
export const copyText = (text: string): Promise<void> => ipcRenderer.invoke('copy-text', text);
