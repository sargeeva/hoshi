import { repack } from './repack';

/** its own process, so a big file doesn't hold up the app (./index.ts) */
const { parentPort } = process as any;
parentPort.once('message', async ({ data }: any) => {
  try {
    parentPort.postMessage({ ok: true, result: await repack(data.from, data.to) });
  } catch (error: any) {
    parentPort.postMessage({ ok: false, error: String(error?.message ?? error) });
  }
});
