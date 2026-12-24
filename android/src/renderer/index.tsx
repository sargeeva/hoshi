import { createRoot } from 'react-dom/client';

import { installGlobalErrorHandlers } from '../modules/errorLog';
import { applyTheme } from '../modules/theme';
import App from './App';
import { ErrorBoundary } from './components/ErrorScreen';
import TorrentPicker from './components/TorrentPicker';

// record console output and uncaught errors for the error screen
installGlobalErrorHandlers();
// recolor theme (accent + background) before anything renders
try {
  applyTheme();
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
