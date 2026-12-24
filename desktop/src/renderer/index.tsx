// must stay first: settings reads are cached from here on
import { installStoreCache } from '../modules/storeCache';

installStoreCache();
import { createRoot } from 'react-dom/client';

import { installGlobalErrorHandlers } from '../modules/errorLog';
import { installAudioOutput } from '../modules/audioOutput';
import { applyNavLayout } from '../modules/navLayout';
import { applyTheme } from '../modules/theme';
import App from './App';
import { installPcSync } from './pcSync';
import { installSyncListener } from './syncListener';
import { ErrorBoundary } from './components/ErrorScreen';
import TorrentPicker from './components/TorrentPicker';

// record console output and uncaught errors for the error screen
installGlobalErrorHandlers();
// device sync: merge what phones and other PCs send (see main/syncServer.ts)
installSyncListener();
// ...and sync with the PCs this one joined
installPcSync();
// sound goes to the device chosen in Settings
installAudioOutput();
// recolor theme (accent + background) before anything renders
try {
  applyTheme();
  applyNavLayout();
} catch (error) {
  console.log('Applying theme failed:', error);
}

const container = document.getElementById('root') as HTMLElement;
const root = createRoot(container);
root.render(
  <ErrorBoundary title="The app crashed" backLabel="Reload app">
    <App />
    <TorrentPicker />
  </ErrorBoundary>,
);
