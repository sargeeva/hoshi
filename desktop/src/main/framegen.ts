// Frame generation runtime (Settings > Playback > Frame generation, PC only):
// Microsoft's ONNX Runtime for Node with DirectML, downloaded on request from
// the npm registry into userData (only the Windows x64 files are kept). The
// RIFE model itself ships with Hoshi (assets/framegen). Restart to load it.
import { app, BrowserWindow, ipcMain, screen, WebContents } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import https from 'https';
import path from 'path';

const ORT_VERSION = '1.23.2';
const PACKAGES = [
  { name: 'onnxruntime-node', size: 97134627 },
  { name: 'onnxruntime-common', size: 65554 },
];

const baseDir = () => path.join(app.getPath('userData'), 'framegen');
const modulesDir = () => path.join(baseDir(), 'node_modules');
const markerFile = () => path.join(baseDir(), 'installed.json');

export const frameGenStatus = (assetsPath: string) => {
  let installed: { version?: string } | null = null;
  try {
    installed = JSON.parse(fs.readFileSync(markerFile(), 'utf8'));
  } catch {
    installed = null;
  }
  const runtime = path.join(modulesDir(), 'onnxruntime-node');
  const binary = path.join(runtime, 'bin', 'napi-v6', 'win32', 'x64', 'onnxruntime_binding.node');
  return {
    supported: process.platform === 'win32' && process.arch === 'x64',
    installed: !!installed && fs.existsSync(binary),
    version: installed?.version ?? null,
    runtime,
    model: path.join(assetsPath, 'framegen', 'rife_flow.onnx'),
    downloadSize: PACKAGES.reduce((sum, p) => sum + p.size, 0),
  };
};

const download = (url: string, file: string, onBytes: (n: number) => void, redirects = 5): Promise<void> =>
  new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'Hoshi' } }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
          res.resume();
          download(new URL(res.headers.location, url).href, file, onBytes, redirects - 1).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`download failed: HTTP ${res.statusCode}`));
          return;
        }
        const out = fs.createWriteStream(file);
        res.on('data', (chunk: Buffer) => onBytes(chunk.length));
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve()));
        out.on('error', reject);
        res.on('error', reject);
      })
      .on('error', reject);
  });

/** Windows' own tar.exe; only the listed paths come out of the package */
const extract = (archive: string, into: string, paths: string[]) =>
  new Promise<void>((resolve, reject) => {
    fs.mkdirSync(into, { recursive: true });
    execFile(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
      ['-xzf', archive, '-C', into, '--strip-components=1', ...paths],
      { windowsHide: true },
      (error, _stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve()),
    );
  });

let installing = false;

const install = async (sender: WebContents) => {
  if (installing) throw new Error('already downloading');
  installing = true;
  const tmp = path.join(baseDir(), 'download');
  const total = PACKAGES.reduce((sum, p) => sum + p.size, 0);
  let done = 0;
  let lastSent = 0;
  const progress = (n: number) => {
    done += n;
    const now = Date.now();
    if (now - lastSent > 250 && !sender.isDestroyed()) {
      lastSent = now;
      sender.send('framegen-progress', { done, total });
    }
  };
  try {
    fs.rmSync(modulesDir(), { recursive: true, force: true });
    fs.rmSync(markerFile(), { force: true });
    fs.mkdirSync(tmp, { recursive: true });
    for (const pkg of PACKAGES) {
      const file = path.join(tmp, `${pkg.name}.tgz`);
      // eslint-disable-next-line no-await-in-loop
      await download(`https://registry.npmjs.org/${pkg.name}/-/${pkg.name}-${ORT_VERSION}.tgz`, file, progress);
      const into = path.join(modulesDir(), pkg.name);
      // eslint-disable-next-line no-await-in-loop
      await extract(
        file,
        into,
        pkg.name === 'onnxruntime-node'
          ? ['package/package.json', 'package/dist', 'package/bin/napi-v6/win32/x64']
          : ['package/package.json', 'package/dist'],
      );
    }
    fs.writeFileSync(markerFile(), JSON.stringify({ version: ORT_VERSION, at: new Date().toISOString() }));
    if (!sender.isDestroyed()) sender.send('framegen-progress', { done: total, total });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    installing = false;
  }
};

export const registerFrameGen = (assetsPath: string) => {
  ipcMain.handle('framegen-gpus', async () => {
    const info: any = await app.getGPUInfo('basic');
    // Microsoft's software renderer (0x1414) isn't a graphics card
    return (info?.gpuDevice ?? [])
      .filter((gpu: any) => gpu.vendorId && gpu.vendorId !== 0x1414)
      .map((gpu: any) => `${gpu.vendorId}:${gpu.deviceId}`)
      .sort();
  });
  ipcMain.handle('screen-hz', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
    return display.displayFrequency || 60;
  });
  ipcMain.handle('framegen-status', () => frameGenStatus(assetsPath));
  ipcMain.handle('framegen-install', async (event) => {
    await install(event.sender);
    return frameGenStatus(assetsPath);
  });
  ipcMain.handle('framegen-remove', () => {
    fs.rmSync(baseDir(), { recursive: true, force: true });
    return frameGenStatus(assetsPath);
  });
  ipcMain.handle('framegen-restart', () => {
    app.relaunch();
    app.exit(0);
  });
};
