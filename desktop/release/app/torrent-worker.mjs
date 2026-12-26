/**
 * Hoshi torrent engine (Settings > Torrent, off by default).
 *
 * Runs as an Electron utility process (main.ts starts it the first time a
 * torrent is played), so a stuck torrent can't freeze the app. Same idea as
 * Hayase's torrent-client: WebTorrent downloads the torrent and its built-in
 * HTTP server streams the episode file to the player with range requests,
 * fetching the pieces the player asks for first.
 *
 * Embedded MKV subtitles are read as the file downloads and served as WebVTT
 * from a second local server (/subs/<track>.vtt); the player re-reads them
 * while the download catches up.
 *
 * Where pieces go (Settings > Torrent):
 *   temp    a temp folder, emptied when the player closes and at start
 *   folder  a folder the user picked; "keep" finishes the episode file in the
 *           background and leaves it there, otherwise it's deleted. Only
 *           files this engine created are ever deleted.
 *   ram     memory only, nothing is written to a drive. Capped at the user's
 *           size: past it the least recently used pieces are dropped and
 *           downloaded again if they're needed (seeking back).
 *
 * Messages: { id, cmd, args } -> { id, ok, result | error }
 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import WebTorrent from 'webtorrent'
import matroska from 'matroska-subtitles'

const { SubtitleParser, SubtitleStream } = matroska
// --name=value arguments (the Android app starts the engine with these)
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
// Android: commands come over HTTP on this port (see the end of this file)
const CONTROL_PORT = Number(arg('control-port') || 0)
const CONTROL_TOKEN = arg('token') || ''
// Electron utility process; plain Node child process when testing
const port = CONTROL_PORT
  ? null
  : process.parentPort ?? {
    on: (_event, cb) => process.on('message', (data) => cb({ data })),
    postMessage: (msg) => process.send(msg)
  }
const DOWNLOAD_DIR = join(arg('tmp') || tmpdir(), 'hoshi-torrents')

// public trackers for results that only give an info hash
const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://explodie.org:6969/announce',
  'http://nyaa.tracker.wf:7777/announce',
  'wss://tracker.webtorrent.dev'
]

const VIDEO_EXT = /\.(mkv|mp4|m4v|webm|avi|mov|ts)$/i

const clean = () => {
  try { rmSync(DOWNLOAD_DIR, { recursive: true, force: true }) } catch {}
  try { mkdirSync(DOWNLOAD_DIR, { recursive: true }) } catch {}
}
clean()

const client = new WebTorrent({ maxConns: 80 })
client.on('error', (err) => console.error('[torrent]', err?.message ?? err))
process.on('uncaughtException', (err) => console.error('[torrent] uncaught', err))
process.on('unhandledRejection', (err) => console.error('[torrent] unhandled', err))

const streamServer = client.createServer({}, 'node')
streamServer.listen(0, '127.0.0.1')

/* ---------------- subtitles ---------------- */

/** current file's subtitle tracks: number -> { info, cues: Map(time -> cue) } */
let subTracks = new Map()
let subParse = null

const vttTime = (ms) => {
  const t = Math.max(0, Math.round(ms))
  const h = String(Math.floor(t / 3600000)).padStart(2, '0')
  const m = String(Math.floor(t / 60000) % 60).padStart(2, '0')
  const s = String(Math.floor(t / 1000) % 60).padStart(2, '0')
  return `${h}:${m}:${s}.${String(t % 1000).padStart(3, '0')}`
}

const cueText = (text, type) => {
  let out = String(text ?? '')
  if (type === 'ass' || type === 'ssa') {
    if (/\\p[1-9]/.test(out)) return '' // vector drawings
    out = out.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ')
  } else {
    out = out.replace(/<(?!\/?(i|b|u)>)[^>]*>/gi, '')
  }
  return out.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/&lt;(\/?[ibu])&gt;/g, '<$1>').trim()
}

const toVtt = (track) => {
  const cues = [...track.cues.values()].sort((a, b) => a.time - b.time)
  let body = 'WEBVTT\n\n'
  for (const cue of cues) {
    const text = cueText(cue.text, track.info.type)
    if (!text) continue
    body += `${vttTime(cue.time)} --> ${vttTime(cue.time + (cue.duration || 2000))}\n${text}\n\n`
  }
  return body
}

const subsServer = createServer((req, res) => {
  const match = /^\/subs\/(\d+)\.vtt/.exec(req.url ?? '')
  const track = match && subTracks.get(Number(match[1]))
  res.setHeader('Access-Control-Allow-Origin', '*')
  if (!track) { res.statusCode = 404; res.end(); return }
  res.setHeader('Content-Type', 'text/vtt; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(toVtt(track))
})
subsServer.listen(0, '127.0.0.1')

let subList = []
/** ready: the file's header has been read; pictures: tracks that are images, not text */
let subInfo = { ready: false, pictures: 0 }

const stopSubs = () => {
  if (subParse) subParse.stopped = true
  subParse = null
  subTracks = new Map()
  subList = []
  subInfo = { ready: false, pictures: 0 }
}

/** waits until a piece is downloaded, without asking for it ahead of others */
const whenVerified = (torrent, index, job) =>
  new Promise((resolve) => {
    if (torrent.bitfield?.get(index)) return resolve(true)
    const onVerified = (i) => {
      if (i !== index && !job.stopped && !torrent.destroyed) return
      torrent.removeListener('verified', onVerified)
      clearInterval(check)
      resolve(i === index)
    }
    // also notice a stop or removal while nothing downloads
    const check = setInterval(() => { if (job.stopped || torrent.destroyed) onVerified(-1) }, 1000)
    torrent.on('verified', onVerified)
  })

const readPiece = (torrent, index, offset, length) =>
  new Promise((resolve) => torrent.store.get(index, { offset, length }, (err, buf) => resolve(err ? null : buf)))

/** where a cluster starts: its id, a length, then its time, a checksum or padding */
const findCluster = (data) => {
  const id = Buffer.from([0x1f, 0x43, 0xb6, 0x75])
  for (let i = data.indexOf(id); i >= 0 && i < data.length - 12; i = data.indexOf(id, i + 1)) {
    const first = data[i + 4]
    if (first && [0xe7, 0xbf, 0xec].includes(data[i + 4 + Math.clz32(first) - 23])) return i
  }
  return -1
}

/**
 * Feeds the MKV's bytes to a subtitle parser as they download, from `start`
 * on. It never requests pieces itself (the player decides what downloads), so
 * it can't slow playback down; it just follows behind. Ends where another
 * follower (started when the user skipped ahead) has taken over.
 */
const followFile = async (torrent, file, parser, job, start = 0) => {
  const pieceLength = torrent.pieceLength
  const end = file.offset + file.length
  const self = { start: file.offset + start, pos: file.offset + start, syncedAt: start ? null : file.offset }
  job.followers.push(self)
  let tail = Buffer.alloc(0)
  while (self.pos < end && !job.stopped && !torrent.destroyed) {
    if (job.followers.some((f) => f !== self && f.start > self.start && f.syncedAt !== null && self.pos >= f.syncedAt)) break
    const index = Math.floor(self.pos / pieceLength)
    if (!(await whenVerified(torrent, index, job))) continue
    const offset = self.pos - index * pieceLength
    const length = Math.min(pieceLength - offset, end - self.pos)
    const buf = await readPiece(torrent, index, offset, length)
    if (!buf) { await new Promise((r) => setTimeout(r, 500)); continue } // dropped from RAM: wait for it again
    self.pos += length
    let data = buf
    if (self.syncedAt === null) {
      // started in the middle: skip to where the next cluster begins
      data = Buffer.concat([tail, buf])
      const at = findCluster(data)
      if (at < 0) { tail = data.subarray(-16); continue }
      data = data.subarray(at)
      self.syncedAt = self.pos - data.length
    }
    if (!parser.write(data)) await new Promise((r) => parser.once('drain', r))
  }
  try { parser.end() } catch {}
}

const addCue = (tracks) => (sub, number) => {
  // several lines can start at the same moment
  tracks.get(number)?.cues.set(`${sub.time}|${sub.text}`, sub)
}

/** the player asked for this part of the file: read subtitles there too */
const followFrom = (offset) => {
  const job = subParse
  if (!job?.header || job.stopped || job.torrent.destroyed) return
  const { torrent, file } = job
  const piece = (at) => Math.floor(at / torrent.pieceLength)
  const wanted = file.offset + offset
  const reached = () => job.followers.some((f) => f.start <= wanted && piece(wanted) <= piece(f.pos))
  if (reached()) return
  clearTimeout(job.jump)
  // the one behind usually gets there by itself in a moment
  job.jump = setTimeout(() => {
    if (job.stopped || torrent.destroyed || reached()) return
    const stream = new SubtitleStream()
    stream.subtitleTracks = job.header.subtitleTracks
    stream.timecodeScale = job.header.timecodeScale
    stream.on('subtitle', addCue(subTracks))
    stream.on('error', () => {})
    stream.resume()
    followFile(torrent, file, stream, job, offset).catch(() => {})
  }, 1000)
}
streamServer.server?.prependListener('request', (req) => {
  const from = /^bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
  // small reads are lookups (the index, audio), not where the video plays
  if (from && (!from[2] || Number(from[2]) - Number(from[1]) > 4 * 1024 * 1024)) followFrom(Number(from[1]))
})

const TRACKS = 0x1654ae6b
const TRACK_ENTRY = 0xae
const TRACK_TYPE = 0x83
const CODEC_ID = 0x86

/** starts reading subtitle tracks; resolves with the track list once the header is in (or after a few seconds) */
const readSubtitles = (torrent, file) =>
  new Promise((resolve) => {
    stopSubs()
    if (!/\.mkv$/i.test(file.name)) {
      subInfo = { ready: true, pictures: 0 }
      return resolve([])
    }
    const parser = new SubtitleParser()
    const tracks = new Map()
    const job = { stopped: false, torrent, file, followers: [], header: null, jump: null }
    subTracks = tracks
    subParse = job
    let done = false
    const finish = () => { if (!done) { done = true; resolve(subList) } }
    let pictures = 0
    parser.decoder.prependListener('data', (chunk) => {
      if (chunk.id !== TRACKS) return
      const value = (entry, id) => entry.Children.find((c) => c.id === id)?.data
      pictures = chunk.Children.filter((c) => c.id === TRACK_ENTRY && value(c, TRACK_TYPE) === 0x11 &&
        !String(value(c, CODEC_ID) ?? '').startsWith('S_TEXT')).length
    })
    parser.once('tracks', (list) => {
      if (job.stopped) return
      for (const info of list) tracks.set(info.number, { info, cues: new Map() })
      subList = list
      subInfo = { ready: true, pictures }
      if (list.length) job.header = parser
      finish()
    })
    parser.on('subtitle', addCue(tracks))
    parser.on('error', () => finish())
    // the header is in the file's first piece, which the player needs first anyway
    // (tracks come before the attached fonts, within the first few MB)
    const first = Math.floor(file.offset / torrent.pieceLength)
    const last = Math.floor(Math.min(file.offset + file.length - 1, file.offset + 4 * 1024 * 1024) / torrent.pieceLength)
    try { torrent.critical(first, last) } catch {}
    followFile(torrent, file, parser, job).catch(() => finish())
    // don't hold the stream back: late tracks are picked up by the player
    setTimeout(finish, 1500)
  })

const languageName = (code) => {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) } catch { return '' }
}
// Matroska's bibliographic codes that Intl doesn't know
const CODES = { fre: 'fr', ger: 'de', chi: 'zh', dut: 'nl', gre: 'el', cze: 'cs', rum: 'ro', slo: 'sk', per: 'fa', may: 'ms', ice: 'is', alb: 'sq', arm: 'hy', baq: 'eu', bur: 'my', geo: 'ka', mac: 'mk', wel: 'cy', tib: 'bo' }

const subtitleUrls = () => {
  const subsPort = subsServer.address().port
  const used = new Map()
  return subList.map((t) => {
    // Matroska leaves the language out when it's English
    const language = String(t.language || 'eng').replace(/\0/g, '')
    const spoken = language === 'und' ? '' : languageName(CODES[language] ?? language) || ''
    const name = String(t.name || '').replace(/\0/g, '').trim()
    let label = !name ? spoken || `Track ${t.number}` : !spoken || name.toLowerCase().includes(spoken.toLowerCase()) ? name : `${spoken} - ${name}`
    used.set(label, (used.get(label) ?? 0) + 1)
    if (used.get(label) > 1) label += ` (${used.get(label)})`
    return {
      url: `http://127.0.0.1:${subsPort}/subs/${t.number}.vtt`,
      lang: label,
      language,
      languageName: spoken || 'Unknown',
      signs: /\bsigns?\b|\bsongs?\b|\bforced\b|\bS&S\b/i.test(name) && !/\bfull\b|dialog/i.test(name)
    }
  })
}

/* ---------------- RAM storage ---------------- */

/**
 * Chunk store kept in memory with a size cap. A dropped piece is marked as
 * missing on the torrent, so reading it again downloads it again.
 */
class RamStore {
  constructor (chunkLength, opts = {}) {
    this.chunkLength = Number(chunkLength)
    this.torrent = opts.torrent
    this.limit = Math.max(opts.ramLimit || 0, this.chunkLength * 4)
    this.chunks = new Map()
    this.bytes = 0
    this.closed = false
  }

  put (index, buf, cb = () => {}) {
    if (this.closed) return queueMicrotask(() => cb(new Error('Storage is closed')))
    const old = this.chunks.get(index)
    if (old) { this.bytes -= old.length; this.chunks.delete(index) }
    this.chunks.set(index, buf)
    this.bytes += buf.length
    while (this.bytes > this.limit && this.chunks.size > 1) {
      const [oldest, data] = this.chunks.entries().next().value
      this.chunks.delete(oldest)
      this.bytes -= data.length
      try { if (!this.torrent?.destroyed) this.torrent._markUnverified(oldest) } catch {}
    }
    queueMicrotask(() => cb(null))
  }

  get (index, opts, cb = () => {}) {
    if (typeof opts === 'function') return this.get(index, null, opts)
    if (this.closed) return queueMicrotask(() => cb(new Error('Storage is closed')))
    let buf = this.chunks.get(index)
    if (!buf) {
      const err = new Error('Chunk not found')
      err.notFound = true
      return queueMicrotask(() => cb(err))
    }
    // recently read pieces are kept longest
    this.chunks.delete(index)
    this.chunks.set(index, buf)
    const offset = opts?.offset || 0
    const len = opts?.length || (buf.length - offset)
    if (offset !== 0 || len !== buf.length) buf = buf.slice(offset, offset + len)
    queueMicrotask(() => cb(null, buf))
  }

  close (cb = () => {}) {
    this.closed = true
    this.chunks.clear()
    this.bytes = 0
    queueMicrotask(() => cb(null))
  }

  destroy (cb) { this.close(cb) }
}

/* ---------------- picking the episode file ---------------- */

const episodeIn = (name) => {
  const base = name.replace(/\.[^.]+$/, '')
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(/\b(1080|720|480|2160|540)p\b/gi, ' ')
    .replace(/\b[xh]\.?26[45]\b/gi, ' ')
    .replace(/\[[0-9a-f]{8}\]/gi, ' ')
  const patterns = [
    /\bS\d{1,2}E(\d{1,4})\b/i,
    /\b(?:E|EP|Episode)\s?(\d{1,4})\b/i,
    /\s-\s(\d{1,4})(?:v\d)?(?:\s|$|\[|\()/,
    /[\s_\[](\d{1,4})(?:v\d)?[\s_\]\.]/
  ]
  for (const re of patterns) {
    const m = re.exec(` ${base} `)
    if (m) return Number(m[1])
  }
  return null
}

const pickFile = (files, episode) => {
  const videos = files.filter((f) => VIDEO_EXT.test(f.name) && !/\b(NCOP|NCED|OP|ED|PV|Preview|Trailer|CM)\d*\b/i.test(f.name))
  const pool = videos.length ? videos : files.filter((f) => VIDEO_EXT.test(f.name))
  if (!pool.length) return null
  if (pool.length === 1) return pool[0]
  const exact = pool.filter((f) => episodeIn(f.name) === episode)
  if (exact.length) return exact.sort((a, b) => b.length - a.length)[0]
  // name order is usually episode order
  const sorted = [...pool].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
  return sorted[episode - 1] ?? null
}

/* ---------------- commands ---------------- */

const toMagnet = (link, hash) => {
  if (/^(magnet:|https?:)/i.test(link)) return link
  const infoHash = /^[0-9a-f]{40}$/i.test(link) ? link : hash
  return `magnet:?xt=urn:btih:${infoHash}${TRACKERS.map((t) => '&tr=' + encodeURIComponent(t)).join('')}`
}

/**
 * Each torrent remembers where its files went and which of them already
 * existed (another episode the user kept), so only new files are deleted.
 */
const dispose = (torrent) =>
  new Promise((resolve) => {
    const info = torrent._hoshi
    client.remove(torrent, { destroyStore: false }, () => {
      if (info?.dir) {
        for (const p of info.created) if (!info.keepPaths.has(p)) { try { rmSync(p, { force: true }) } catch {} }
        if (info.rootCreated) { try { rmdirSync(info.root) } catch {} } // only if empty
      }
      resolve()
    })
  })

/** stops everything except torrents finishing a kept episode */
const removeForNewPlay = async (keepHash) => {
  stopSubs()
  await Promise.all(
    client.torrents
      .filter((t) => t.infoHash !== keepHash && !t._hoshi?.background)
      .map(dispose)
  )
}

const hashOf = (link, hash) => {
  if (/^[0-9a-f]{40}$/i.test(hash || '')) return hash.toLowerCase()
  if (/^[0-9a-f]{40}$/i.test(link)) return link.toLowerCase()
  return /xt=urn:btih:([0-9a-f]{40})/i.exec(link)?.[1]?.toLowerCase() ?? ''
}

let current = null
/** goes up with every play and stop, so an older play still getting ready gives up */
let turn = 0

const commands = {
  async play ({ link, hash, episode, storage = 'temp', folder, ramMB = 4096, keep = false, readyTimeout = 45000 }) {
    const mine = ++turn
    const id = hashOf(link, hash)
    let torrent = id ? await client.get(id) : null
    await removeForNewPlay(id)
    if (mine !== turn) throw new Error('stopped')
    if (torrent?.destroyed) torrent = null
    if (!torrent) {
      const opts = { deselect: true, announce: TRACKERS }
      let dir = null
      if (storage === 'ram') {
        opts.store = RamStore
        opts.storeCacheSlots = 0
        opts.storeOpts = { ramLimit: Math.max(32, Number(ramMB) || 4096) * 1024 * 1024 }
        opts.path = DOWNLOAD_DIR
      } else {
        dir = storage === 'folder' && folder ? folder : DOWNLOAD_DIR
        if (!existsSync(dir)) throw new Error(`The download folder doesn't exist: ${dir}`)
        opts.path = dir
      }
      torrent = client.add(toMagnet(link, id), opts)
      torrent._hoshi = { dir, created: [], root: null, rootCreated: false, keepPaths: new Set(), background: false }
    }
    if (!torrent.ready) {
      const t = torrent
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`no peers sent the file list within ${Math.round(readyTimeout / 1000)}s`)), readyTimeout)
          t.once('ready', () => { clearTimeout(timer); resolve() })
          t.once('error', (e) => { clearTimeout(timer); reject(e) })
          t.once('close', () => { clearTimeout(timer); reject(new Error('stopped')) })
        })
      } catch (error) {
        if (!t.destroyed) await dispose(t)
        throw error
      }
    }
    if (mine !== turn) throw new Error('stopped')
    const info = torrent._hoshi
    if (info.dir && !info.created.length && !info.root) {
      // note what already exists before anything is written
      info.root = join(info.dir, torrent.name)
      info.rootCreated = torrent.files.length > 1 && !existsSync(info.root)
      info.created = torrent.files.map((f) => join(info.dir, f.path)).filter((p) => !existsSync(p))
    }
    const file = pickFile(torrent.files, episode)
    if (!file) throw new Error(`episode ${episode} isn't in this torrent`)
    const keepIt = !!keep && !!info.dir && storage === 'folder'
    info.background = false
    const path = info.dir && join(info.dir, file.path)
    const newlyKept = keepIt && !info.keepPaths.has(path) && info.created.includes(path)
    if (keepIt) info.keepPaths.add(path)
    // other episodes being kept from the same batch keep downloading
    for (const f of torrent.files) if (f !== file && !(info.dir && info.keepPaths.has(join(info.dir, f.path)))) f.deselect()
    current = { torrent, file, keep: keepIt, newlyKept }
    await readSubtitles(torrent, file)
    return {
      url: `http://127.0.0.1:${streamServer.address().port}${file.streamURL}`,
      name: file.name,
      size: file.length,
      torrentName: torrent.name,
      savePath: keepIt ? join(info.dir, file.path) : null,
      subtitles: subtitleUrls()
    }
  },

  /** subtitle tracks found after play() returned */
  subtitles () {
    return subtitleUrls()
  },

  /** whether the header has been read, and how many tracks can't be shown */
  subtitleInfo () {
    return subInfo
  },

  /** starts the engine early (DHT, trackers) so the first torrent connects faster */
  warm () {
    return true
  },

  stats () {
    const t = current?.torrent
    if (!t || t.destroyed) return null
    return {
      peers: t.numPeers,
      down: t.downloadSpeed,
      up: t.uploadSpeed,
      progress: current.file.progress,
      downloaded: current.file.downloaded,
      size: current.file.length,
      ram: t.store?.store?.bytes ?? null
    }
  },

  /** the downloaded parts of the file that's on, as [from, to] from 0 to 1 */
  ranges () {
    const { torrent, file } = current ?? {}
    if (!torrent || torrent.destroyed || !torrent.bitfield) return []
    const size = torrent.pieceLength
    const first = Math.floor(file.offset / size)
    const last = Math.floor((file.offset + file.length - 1) / size)
    const at = (piece) => Math.max(0, Math.min(1, (piece * size - file.offset) / file.length))
    const ranges = []
    for (let i = first; i <= last; i++) {
      if (!torrent.bitfield.get(i)) continue
      const from = i
      while (i < last && torrent.bitfield.get(i + 1)) i++
      ranges.push([at(from), at(i + 1)])
    }
    return ranges
  },

  /** the player closed: a kept episode keeps downloading, everything else goes.
   *  abandon: switched away before it played, so it isn't kept either */
  async stop ({ quitting = false, abandon = false } = {}) {
    turn++
    stopSubs()
    const playing = current
    current = null
    const torrent = playing?.torrent
    const info = torrent?._hoshi
    if (abandon && playing?.newlyKept) info.keepPaths.delete(join(info.dir, playing.file.path))
    const kept = info?.dir ? torrent.files.filter((f) => info.keepPaths.has(join(info.dir, f.path))) : []
    if (!quitting && kept.length && !torrent.destroyed && kept.some((f) => f.progress < 1)) {
      info.background = true
      for (const f of kept) f.select()
      const timer = setInterval(() => {
        if (torrent.destroyed) return clearInterval(timer)
        if (info.background && kept.every((f) => f.progress >= 1)) {
          clearInterval(timer)
          dispose(torrent)
        }
      }, 5000)
    }
    await Promise.all(
      client.torrents.filter((t) => quitting || !t._hoshi?.background).map(dispose)
    )
    if (quitting) clean()
    return true
  },

  /** kept episodes still downloading */
  background () {
    return client.torrents
      .filter((t) => t._hoshi?.background)
      .map((t) => ({ name: t.name, downloadSpeed: t.downloadSpeed, files: [...t._hoshi.keepPaths] }))
  }
}

const run = async (cmd, args) => {
  try {
    // the phone adds casting here (Hoshi-Android/tools/engine/cast.ts)
    const command = commands[cmd] ?? globalThis.hoshiCommands?.[cmd]
    if (!command) throw new Error(`unknown command ${cmd}`)
    return { ok: true, result: await command(args ?? {}) }
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) }
  }
}

if (port) {
  port.on('message', async (event) => {
    const { id, cmd, args } = event.data ?? {}
    port.postMessage({ id, ...(await run(cmd, args)) })
  })
} else {
  // Android: POST /cmd {cmd, args} with the token the app started us with
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type, x-hoshi-token',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'
  }
  createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }
    const reply = (status, body) => {
      res.writeHead(status, { ...cors, 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.url === '/ping') {
      reply(200, { ok: true })
      return
    }
    if (req.method !== 'POST' || req.url !== '/cmd' || req.headers['x-hoshi-token'] !== CONTROL_TOKEN) {
      reply(403, { ok: false, error: 'forbidden' })
      return
    }
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      } catch {
        reply(400, { ok: false, error: 'bad json' })
        return
      }
      reply(200, await run(body.cmd, body.args))
    })
  }).listen(CONTROL_PORT, '127.0.0.1', () => console.log(`hoshi engine control on ${CONTROL_PORT}`))
}
