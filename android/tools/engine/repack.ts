import './textDecoder';

import { parentPort, workerData } from 'node:worker_threads';

import { repack } from '../../../desktop/src/main/downloads/repack';

/** a thread of its own (./downloads.ts) */
repack(workerData.from, workerData.to).then(
  (result) => parentPort!.postMessage({ ok: true, result }),
  (error) => parentPort!.postMessage({ ok: false, error: String(error?.message ?? error), code: error?.code }),
);
