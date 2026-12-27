/**
 * Starts a packaged Hoshi with an empty profile and checks what depends on
 * the system: the window, H.264 video, the torrent engine and downloads.
 *
 *   node tools/smoke-test.mjs <path to the app> [folder for screenshots]
 *
 * Needs ffmpeg. On Linux without a screen: xvfb-run -a node tools/...
 */
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';

const WebSocket = createRequire(import.meta.url)('ws');
const [app, shots = '.', ...extra] = process.argv.slice(2);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-smoke-'));
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const PORT = 9399;

const video = path.join(work, 'video');
fs.mkdirSync(video);
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=30', '-f', 'lavfi', '-i', 'sine=440:d=30', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'aac', '-shortest', '-hls_time', '4', '-hls_list_size', '0', '-hls_segment_filename', 's%d.ts', 'v.m3u8'], { cwd: video });
const server = http.createServer((req, res) => {
  const file = path.join(video, path.basename(req.url));
  if (fs.existsSync(file)) res.end(fs.readFileSync(file));
  else res.writeHead(404).end();
});
await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
const base = `http://localhost:${server.address().port}`;

const profile = path.join(work, 'profile');
fs.mkdirSync(profile);
fs.writeFileSync(path.join(profile, 'config.json'), JSON.stringify({ check_updates: false }));
const child = spawn(app, [`--remote-debugging-port=${PORT}`, ...extra], { env: { ...process.env, HOSHI_PROFILE: profile }, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', (d) => { output += d; });
child.stderr.on('data', (d) => { output += d; });

const failed = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}${detail ? `  ${detail}` : ''}`);
  if (!ok) failed.push(name);
};

try {
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    await wait(300);
    const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => []);
    page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
  }
  check('the window opens', !!page);
  if (!page) throw new Error('no window');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { socket.on('open', r); });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  socket.on('message', (raw) => {
    const message = JSON.parse(raw);
    if (message.id) waiting.get(message.id)?.(message.result ?? message.error);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description?.split('\n')[0]);
  });
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); socket.send(JSON.stringify({ id, method, params })); });
  const run = async (code) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(async()=>{const {ipcRenderer}=require('electron');const wait=(ms)=>new Promise((r)=>setTimeout(r,ms));${code}})()`,
      awaitPromise: true,
      returnByValue: true,
    });
    return exceptionDetails ? { error: exceptionDetails.exception?.description?.split('\n')[0] } : result?.value;
  };
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    if (data) fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  };
  await send('Runtime.enable');
  await wait(5000);
  await shot('discover');

  const settings = await run(`document.querySelector('a[href="/tab4"]').click();await wait(900);return [...document.querySelectorAll('.settings-nav button .name')].map((b)=>b.firstChild.textContent)`);
  check('settings open', Array.isArray(settings) && settings.includes('Experiments'), String(settings?.error ?? settings));
  await shot('settings');

  const folder = path.join(work, 'downloads');
  const saved = await run(`return ipcRenderer.invoke('download-save',{id:'x',source: 'smoke', root:${JSON.stringify(folder)},anime:{id:1,title:'Test: Show?'},episode:1,dubbed:false,maxHeight:0,stream:{url:'${base}/v.m3u8',isM3U8:true},subtitles:[]})`);
  check('a download is saved', saved?.ok === true, JSON.stringify(saved));
  const played = await run(`const f=await ipcRenderer.invoke('download-play',${JSON.stringify(folder)},1,1,false);const v=document.createElement('video');v.muted=true;v.src=f.url;document.body.append(v);await v.play();await wait(1200);const t=v.currentTime;v.currentTime=20;await wait(1200);const r={t,seek:v.currentTime,d:v.duration,h:v.videoHeight};v.remove();return r`);
  check('it plays (H.264, AAC) and seeks', played?.t > 0.5 && played?.seek > 20 && played?.h === 360, JSON.stringify(played));

  // an unknown command: the answer comes from the engine itself
  const engine = await run(`return ipcRenderer.invoke('torrent','smoke').then(()=>'answered',(e)=>e.message)`);
  check('the torrent engine starts', typeof engine === 'string' && !/engine stopped/.test(engine), String(engine?.error ?? engine));

  const gpu = await run(`const c=document.createElement('canvas').getContext('webgl2');const i=c?.getExtension('WEBGL_debug_renderer_info');return {webgl:c?c.getParameter(i?i.UNMASKED_RENDERER_WEBGL:c.RENDERER):null,webgpu:!!(await navigator.gpu?.requestAdapter().catch(()=>null))}`);
  console.log('info   graphics', JSON.stringify(gpu));
  check('no errors on the page', !errors.length, errors.join(' | '));
} catch (error) {
  check('finished', false, String(error?.message ?? error));
} finally {
  child.kill();
  server.close();
  await wait(1500);
  if (failed.length) console.log('--- output of the app ---\n' + output.slice(-6000));
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  process.exit(failed.length ? 1 : 0);
}
