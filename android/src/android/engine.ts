import { registerPlugin } from '@capacitor/core';

/**
 * The torrent engine on Android: the desktop app's torrent-worker.mjs
 * running on Node.js inside the app (NodeEnginePlugin.java). Answers the
 * same ipcRenderer.invoke('torrent', cmd, args) calls the desktop main
 * process does (main/torrent.ts), over HTTP on 127.0.0.1 with a token.
 */

interface NodeEnginePlugin {
  start(): Promise<{ port: number; token: string }>;
}

const NodeEngine = registerPlugin<NodeEnginePlugin>('NodeEngine');

let connection: Promise<{ port: number; token: string }> | null = null;
const connect = () => {
  connection ??= NodeEngine.start().catch((error) => {
    connection = null;
    throw error;
  });
  return connection;
};

// these mean nothing while the engine isn't running yet
const IDLE: Record<string, unknown> = { stop: null, stats: null, background: null, subtitles: null, subtitleInfo: null };

export const torrentCommand = async (cmd: string, args?: unknown) => {
  if (!connection && cmd in IDLE) return IDLE[cmd];
  const { port, token } = await connect();
  const response = await fetch(`http://127.0.0.1:${port}/cmd`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hoshi-Token': token },
    body: JSON.stringify({ cmd, args: args ?? {} }),
  });
  const data = await response.json();
  if (!data.ok) throw new Error(data.error ?? 'The torrent engine failed');
  return data.result;
};
