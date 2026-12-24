import { Buffer } from 'buffer';

import './mobile.css';
import { installBackButton } from './backButton';
import { startNetworking } from './net';

(window as any).Buffer = Buffer;
installBackButton();

// the proxy must be running before the first request goes out
startNetworking().finally(() => {
  // eslint-disable-next-line import/no-unresolved
  import('../renderer/index').then(() =>
    Promise.all([
      import('./login').then(({ installLoginReturn }) => installLoginReturn()),
      import('./syncClient').then(({ installAutoSync }) => installAutoSync()),
    ]),
  );
});
