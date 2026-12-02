import {
  deleteLocalTrack,
  listLocalArtists,
  localLibraryHealth,
  renameLocalTrack,
  resolveLocalMediaPath,
  searchLocal,
  updateLocalTrackArtist,
} from './localLibrary.js';
import express from 'express';
import { createServer } from 'http';
import { Readable } from 'stream';
import fs from 'fs';
import { WebSocketServer } from 'ws';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import QRCode from 'qrcode';
import {
  fetchArtistList,
  fetchArtistTracks,
  fetchChartList,
  fetchChartTracks,
  fetchPlaylistList,
  fetchPlaylistTracks,
  fetchTrackDetails,
  musicServicesHealth,
  prefetchTrackCache,
  searchTracks,
} from './musicBridge.js';
import {
  bilibiliCookieLogin,
  bilibiliLogout,
  bilibiliQrLoginCheck,
  bilibiliQrLoginStart,
  getFullLoginStatus,
  logoutNetease,
  logoutQQ,
  neteasePhoneLogin,
  neteaseQrCheck,
  neteaseQrStart,
  neteaseSendCaptcha,
  qqQrCheck,
  qqQrStart,
} from './loginBridge.js';
import {
  getMaintenanceStatus,
  runCredentialMaintenance,
  startCredentialMaintenance,
} from './credentialRefresh.js';
import { getCachedAudioPath, getCachedVideoPath } from './mediaCache.js';
import { startDiscoveryCacheWarmup } from './discoveryPrefetch.js';
import { clearHistory, listHistory, recordOrdered, recordPlayed } from './historyStore.js';
import {
  fetchBilibiliFavorites,
  fetchBilibiliFavoriteTracks,
} from './bilibiliBridge.js';
import {
  createKtvJob,
  deleteKtvJob,
  fetchKtvLyric,
  getKtvHealth,
  getKtvJob,
  listKtvJobs,
  publishKtvJob,
  recoverKtvJobs,
  resolveKtvArtifact,
  resolveKtvVideo,
  searchKtvLyrics,
} from './ktvPipeline.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 5173;
const isProd = process.env.NODE_ENV === 'production';

/** @type {{ queue: object[]; current: object | null; playing: boolean; currentTime: number; duration: number; originalVocal: boolean; volume: number; history: object[] }} */
const room = {
  queue: [],
  current: null,
  playing: false,
  currentTime: 0,
  duration: 0,
  originalVocal: true,
  volume: 0.06,
  history: [],
};

let itemCounter = 0;

function genId() {
  return `q-${Date.now()}-${++itemCounter}`;
}

function snapshot() {
  return {
    queue: room.queue,
    current: room.current,
    playing: room.playing,
    currentTime: room.currentTime,
    duration: room.duration,
    originalVocal: room.originalVocal,
    volume: room.volume,
    history: room.history,
  };
}

/** @type {Set<import('ws').WebSocket>} */
const clients = new Set();

function broadcast(data) {
  const msg = JSON.stringify(data);
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

function syncAll() {
  broadcast({ type: 'sync', payload: snapshot() });
}

function broadcastPlayer(extra = {}) {
  broadcast({
    type: 'player',
    payload: {
      playing: room.playing,
      currentTime: room.currentTime,
      duration: room.duration,
      originalVocal: room.originalVocal,
      volume: room.volume,
      ...extra,
    },
  });
}

const app = express();
app.use(express.json());

app.get('/api/health', async (_req, res) => {
  const music = await musicServicesHealth();
  res.json({
    ok: true,
    music,
    server: { port: PORT, pid: process.pid },
  });
});

function parseMusicSource(raw, fallback = 'netease') {
  const source = String(raw || fallback).trim();
  return source === 'qq' ? 'qq' : 'netease';
}

function musicApiError(res, e) {
  const msg = String(e?.message || e);
  const hint =
    msg.includes('ECONNREFUSED') || msg.includes('fetch failed') || msg.includes('未就绪')
      ? '音乐 API 未启动，请确认 npm run dev:all 中相关服务已就绪'
      : msg;
  res.status(502).json({ error: hint });
}

app.get('/api/music/charts', async (req, res) => {
  try {
    const result = await fetchChartList(parseMusicSource(req.query.source));
    res.json(result);
  } catch (e) {
    musicApiError(res, e);
  }
});

app.get('/api/music/charts/:id/tracks', async (req, res) => {
  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  try {
    const result = await fetchChartTracks(parseMusicSource(req.query.source), req.params.id, page);
    res.json(result);
  } catch (e) {
    musicApiError(res, e);
  }
});

app.get('/api/music/artists', async (req, res) => {
  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  try {
    const result = await fetchArtistList(parseMusicSource(req.query.source), {
      page,
      area: req.query.area != null ? Number(req.query.area) : undefined,
      type: req.query.type != null ? Number(req.query.type) : undefined,
      sex: req.query.sex != null ? Number(req.query.sex) : undefined,
      genre: req.query.genre != null ? Number(req.query.genre) : undefined,
      initial: req.query.initial ? String(req.query.initial) : undefined,
      index: req.query.index ? String(req.query.index) : undefined,
    });
    res.json(result);
  } catch (e) {
    musicApiError(res, e);
  }
});

app.get('/api/music/artists/:id/tracks', async (req, res) => {
  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  try {
    const result = await fetchArtistTracks(parseMusicSource(req.query.source), req.params.id, page);
    res.json(result);
  } catch (e) {
    musicApiError(res, e);
  }
});

app.get('/api/music/playlists', async (req, res) => {
  try {
    const result = await fetchPlaylistList(parseMusicSource(req.query.source));
    res.json(result);
  } catch (e) {
    musicApiError(res, e);
  }
});

app.get('/api/music/playlists/:id/tracks', async (req, res) => {
  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  const diridRaw = req.query.dirid;
  const dirid = diridRaw != null && diridRaw !== '' ? Number(diridRaw) : undefined;
  try {
    const scope = req.query.scope === 'mine' ? 'mine' : 'recommended';
    const result = await fetchPlaylistTracks(parseMusicSource(req.query.source), req.params.id, page, {
      dirid: Number.isFinite(dirid) ? dirid : undefined,
      scope,
    });
    res.json(result);
  } catch (e) {
    musicApiError(res, e);
  }
});

app.get('/api/music/search', async (req, res) => {
  const keyword = String(req.query.keyword || '').trim();
  if (!keyword) {
    return res.status(400).json({ error: 'keyword required' });
  }
  const rawSources = String(req.query.sources || 'netease,qq');
  const allowed = new Set(['netease', 'qq', 'bilibili', 'local']);
  const sources = rawSources.split(',').map((s) => s.trim()).filter((s) => allowed.has(s));
  if (!sources.length) sources.push('local', 'bilibili', 'netease', 'qq');
  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  try {
    const result = await searchTracks(keyword, sources, page);
    res.json(result);
  } catch (e) {
    const msg = String(e?.message || e);
    const hint = msg.includes('ECONNREFUSED') || msg.includes('fetch failed') || msg.includes('未就绪')
      ? '网易云 API (3000) 未启动，请等待 npm run dev:all 中 ncm 服务就绪'
      : msg;
    res.status(502).json({ error: hint });
  }
});

app.get('/api/music/bilibili/favorites', async (_req, res) => {
  try {
    res.json(await fetchBilibiliFavorites());
  } catch (e) {
    if (e?.code === 'not_logged_in') {
      return res.json({ favorites: [], needLogin: true });
    }
    res.status(502).json({ error: String(e?.message || e) });
  }
});

app.get('/api/music/bilibili/favorites/:id/tracks', async (req, res) => {
  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  try {
    res.json(await fetchBilibiliFavoriteTracks(req.params.id, page));
  } catch (e) {
    if (e?.code === 'not_logged_in') {
      return res.json({ tracks: [], hasMore: false, page, needLogin: true });
    }
    res.status(502).json({ error: String(e?.message || e) });
  }
});

app.get('/api/ktv/health', async (_req, res) => {
  res.json(await getKtvHealth());
});

app.get('/api/ktv/jobs', (req, res) => {
  res.json({ jobs: listKtvJobs(Number(req.query.limit || 20)) });
});

app.post('/api/ktv/jobs', (req, res) => {
  try {
    const job = createKtvJob(req.body || {});
    res.status(202).json({ job });
  } catch (e) {
    res.status(e?.status || 400).json({ error: String(e?.message || e) });
  }
});

app.get('/api/ktv/jobs/:id', (req, res) => {
  const job = getKtvJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  res.json({ job });
});

app.get('/api/ktv/lyrics/search', async (req, res) => {
  try {
    res.json(
      await searchKtvLyrics({
        keyword: req.query.keyword,
        title: req.query.title,
        artist: req.query.artist,
        duration: req.query.duration,
      }),
    );
  } catch (e) {
    res.status(e?.status || 502).json({ error: String(e?.message || e) });
  }
});

app.post('/api/ktv/lyrics/fetch', async (req, res) => {
  try {
    res.json({ lyric: await fetchKtvLyric(req.body || {}) });
  } catch (e) {
    res.status(e?.status || 502).json({ error: String(e?.message || e) });
  }
});

app.delete('/api/ktv/jobs/:id', (req, res) => {
  try {
    const removed = deleteKtvJob(req.params.id);
    if (!removed) return res.status(404).json({ error: '任务不存在' });
    res.json({ ok: true });
  } catch (e) {
    res.status(e?.status || 500).json({ error: String(e?.message || e) });
  }
});

app.post('/api/ktv/jobs/:id/publish', (req, res) => {
  try {
    res.json({ job: publishKtvJob(req.params.id) });
  } catch (e) {
    res.status(e?.status || 500).json({ error: String(e?.message || e) });
  }
});

app.get('/api/ktv/jobs/:id/video', (req, res) => {
  const file = resolveKtvVideo(req.params.id);
  if (!file) return res.status(404).json({ error: 'video not ready' });
  res.set('Accept-Ranges', 'bytes');
  res.set('Cache-Control', 'private, max-age=60');
  res.type('video/mp4');
  res.sendFile(file);
});

app.get('/api/ktv/jobs/:id/file/:name', (req, res) => {
  const artifact = resolveKtvArtifact(req.params.id, req.params.name);
  if (!artifact) return res.status(404).json({ error: 'file not found' });
  const ext = path.extname(artifact.path).toLowerCase();
  if (ext === '.ass' || ext === '.json' || ext === '.txt') {
    res.type('text/plain; charset=utf-8');
  } else if (ext === '.jpg' || ext === '.jpeg') {
    res.type('image/jpeg');
  }
  res.set('Cache-Control', 'private, max-age=300');
  res.sendFile(artifact.path);
});

app.get('/api/login/status', async (_req, res) => {
  try {
    const login = await getFullLoginStatus();
    res.json({ ...login, maintenance: getMaintenanceStatus() });
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.post('/api/login/refresh', async (_req, res) => {
  try {
    res.json(await runCredentialMaintenance());
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.post('/api/login/netease/captcha', async (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  const countrycode = String(req.body?.countrycode || '86');
  if (!phone) return res.status(400).json({ error: 'phone required' });
  try {
    res.json(await neteaseSendCaptcha(phone, countrycode));
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.post('/api/login/netease/phone', async (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  const captcha = String(req.body?.captcha || '').trim();
  const countrycode = String(req.body?.countrycode || '86');
  if (!phone || !captcha) {
    return res.status(400).json({ error: 'phone and captcha required' });
  }
  try {
    res.json(await neteasePhoneLogin(phone, captcha, countrycode));
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.get('/api/login/netease/qr', async (_req, res) => {
  try {
    res.json(await neteaseQrStart());
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.get('/api/login/netease/qr/check', async (req, res) => {
  const key = String(req.query.key || '');
  if (!key) return res.status(400).json({ error: 'key required' });
  try {
    res.json(await neteaseQrCheck(key));
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.post('/api/login/netease/logout', (_req, res) => {
  res.json(logoutNetease());
});

app.get('/api/login/qq/qr', async (req, res) => {
  const loginType = String(req.query.type || 'qq');
  if (loginType !== 'qq' && loginType !== 'wx') {
    return res.status(400).json({ error: 'type must be qq or wx' });
  }
  try {
    res.json(await qqQrStart(loginType));
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.get('/api/login/qq/qr/check', async (req, res) => {
  const loginType = String(req.query.type || 'qq');
  const identifier = String(req.query.identifier || '');
  if (!identifier) return res.status(400).json({ error: 'identifier required' });
  try {
    res.json(await qqQrCheck(loginType, identifier));
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.post('/api/login/qq/logout', (_req, res) => {
  res.json(logoutQQ());
});

app.get('/api/login/bilibili/qr', async (_req, res) => {
  try {
    res.json(await bilibiliQrLoginStart());
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.get('/api/login/bilibili/qr/check', async (req, res) => {
  const key = String(req.query.key || req.query.auth_code || '');
  if (!key) return res.status(400).json({ error: 'key required' });
  try {
    res.json(await bilibiliQrLoginCheck(key));
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.post('/api/login/bilibili/cookie', async (req, res) => {
  const cookie = String(req.body?.cookie || '').trim();
  if (!cookie) return res.status(400).json({ error: 'cookie required' });
  try {
    res.json(await bilibiliCookieLogin(cookie));
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.post('/api/login/bilibili/logout', async (_req, res) => {
  try {
    res.json(await bilibiliLogout());
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

const STREAM_HOST_SUFFIXES = [
  '126.net',
  'kuwo.cn',
  'kugou.com',
  'qqmusic.qq.com',
  'y.qq.com',
  'tc.qq.com',
  'bilivideo.com',
  'bilivideo.cn',
  'akamaized.net',
  'bilibili.com',
];

function isAllowedStreamUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (STREAM_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return true;
    // Bilibili DASH edges may use rotating CDN hostnames; path still carries upgcxcode.
    if (/upgcxcode|bilivideo|hdslb/i.test(u.pathname + u.search) && /bili|hdslb|akamai|mountaintoys|szbdyd/i.test(host)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function toProxyPlayUrl(url) {
  if (!url) return null;
  return `/api/music/proxy?url=${encodeURIComponent(url)}`;
}

app.get('/api/music/cache/:key', (req, res) => {
  const file = getCachedAudioPath(req.params.key);
  if (!file) return res.status(404).json({ error: 'cache miss' });
  res.set('Accept-Ranges', 'bytes');
  res.sendFile(file);
});

app.get('/api/music/cache/video/:key', (req, res) => {
  const file = getCachedVideoPath(req.params.key);
  if (!file) return res.status(404).json({ error: 'cache miss' });
  res.set('Accept-Ranges', 'bytes');
  res.set('Cache-Control', 'private, max-age=600');
  res.sendFile(file);
});

app.get('/api/music/proxy', async (req, res) => {
  const url = String(req.query.url || '');
  if (!isAllowedStreamUrl(url)) {
    return res.status(400).json({ error: 'invalid stream url' });
  }
  const referer = /bili/i.test(url)
    ? 'https://www.bilibili.com/'
    : /qq/i.test(url)
      ? 'https://y.qq.com/'
      : 'https://music.163.com/';
  const headers = {
    Referer: referer,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  };
  if (req.headers.range) headers.Range = String(req.headers.range);
  try {
    const upstream = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(120000),
    });
    res.status(upstream.status);
    const type = upstream.headers.get('content-type');
    if (type) res.set('Content-Type', type);
    const len = upstream.headers.get('content-length');
    if (len) res.set('Content-Length', len);
    const range = upstream.headers.get('content-range');
    if (range) res.set('Content-Range', range);
    res.set('Accept-Ranges', 'bytes');
    if (/bili/i.test(url)) res.set('Cache-Control', 'private, max-age=600');
    if (!upstream.body) return res.end();
    const stream = Readable.fromWeb(upstream.body);
    const cleanup = () => {
      stream.destroy();
    };
    req.on('close', cleanup);
    stream.on('error', () => {
      cleanup();
      if (!res.headersSent) res.status(502).end();
      else res.destroy();
    });
    res.on('error', cleanup);
    stream.pipe(res);
  } catch (e) {
    if (!res.headersSent) res.status(502).json({ error: String(e) });
    else res.end();
  }
});

app.post('/api/music/details', async (req, res) => {
  const track = req.body?.track;
  if (!track?.source || !track?.title) {
    return res.status(400).json({ error: 'invalid track' });
  }
  try {
    const playable = await fetchTrackDetails(track);
    if (
      playable.audioUrl &&
      !playable.audioUrl.startsWith('/api/music/cache/') &&
      !playable.audioUrl.startsWith('/api/music/proxy') &&
      !playable.audioUrl.startsWith('/api/local/')
    ) {
      playable.rawAudioUrl = playable.audioUrl;
      playable.audioUrl = toProxyPlayUrl(playable.audioUrl);
    }
    if (
      playable.videoUrl &&
      !String(playable.videoUrl).startsWith('/api/music/') &&
      !String(playable.videoUrl).startsWith('/api/local/')
    ) {
      playable.rawVideoUrl = playable.videoUrl;
      playable.videoUrl = toProxyPlayUrl(playable.videoUrl);
    }
    res.json({ track: playable });
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});


app.get('/api/local/media/:id', (req, res) => {
  try {
    const filePath = resolveLocalMediaPath(req.params.id);
    if (!filePath) return res.status(404).json({ error: 'local media missing' });
    // 视频拖进度/续播依赖 Range；只声明不支持会让浏览器静默停播
    const stat = fs.statSync(filePath);
    const size = stat.size;
    res.set('Accept-Ranges', 'bytes');
    res.set('Cache-Control', 'public, max-age=3600');
    res.type(path.extname(filePath));

    const range = req.headers.range;
    const m = range && /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m && (m[1] || m[2])) {
      let start = m[1] ? parseInt(m[1], 10) : Math.max(0, size - parseInt(m[2], 10));
      let end = m[1] ? (m[2] ? parseInt(m[2], 10) : size - 1) : size - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= size) {
        res.set('Content-Range', `bytes */${size}`);
        return res.status(416).end();
      }
      end = Math.min(end, size - 1);
      res.status(206);
      res.set('Content-Range', `bytes ${start}-${end}/${size}`);
      res.set('Content-Length', end - start + 1);
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
    res.set('Content-Length', size);
    fs.createReadStream(filePath).pipe(res);
  } catch (e) {
    res.status(404).json({ error: String(e?.message || e) });
  }
});

app.get('/api/local/health', (_req, res) => {
  res.json(localLibraryHealth());
});

app.get('/api/local/artists', (_req, res) => {
  try {
    res.json(listLocalArtists());
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

app.get('/api/local/search', (req, res) => {
  try {
    const q = String(req.query.q || req.query.keyword || '');
    const artist = String(req.query.artist || '');
    const page = Number(req.query.page || 1);
    res.json(searchLocal(q, page, artist));
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e) });
  }
});

app.patch('/api/local/tracks/:id', (req, res) => {
  try {
    res.json(renameLocalTrack(req.params.id, req.body?.name));
  } catch (e) {
    res.status(e?.status || 400).json({ error: String(e?.message || e) });
  }
});

app.patch('/api/local/tracks/:id/artist', (req, res) => {
  try {
    res.json(
      updateLocalTrackArtist(req.params.id, {
        artist: req.body?.artist,
        reset: Boolean(req.body?.reset),
      }),
    );
  } catch (e) {
    res.status(e?.status || 400).json({ error: String(e?.message || e) });
  }
});

app.delete('/api/local/tracks/:id', (req, res) => {
  try {
    res.json(deleteLocalTrack(req.params.id));
  } catch (e) {
    res.status(e?.status || 500).json({ error: String(e?.message || e) });
  }
});

app.get('/api/room', (_req, res) => {
  res.json(snapshot());
});

app.post('/api/queue', (req, res) => {
  const { track } = req.body || {};
  if (!track?.title) {
    return res.status(400).json({ error: 'invalid track' });
  }
  const item = {
    id: genId(),
    uid: track.uid || genId(),
    source: track.source || 'netease',
    songid: track.songid,
    qqId: track.qqId,
    songMid: track.songMid,
    bvid: track.bvid,
    mediaType: track.mediaType,
    title: track.title,
    artist: track.artist || '',
    album: track.album || '',
    cover: track.cover || null,
    keyword: track.keyword,
    displayIndex: track.displayIndex,
    addedAt: Date.now(),
  };
  const wasIdle = !room.current;
  room.queue.push(item);
  recordOrdered(item);
  prefetchTrackCache(item);
  if (!room.current) {
    room.current = room.queue.shift() || null;
    if (room.current) {
      recordPlayed(room.current);
      room.playing = true;
      room.currentTime = 0;
      room.duration = 0;
    } else {
      room.playing = false;
    }
  }
  syncAll();
  if (wasIdle && room.current) {
    broadcastPlayer({ seek: true });
  }
  res.json({ ok: true, item, ...snapshot() });
});

app.post('/api/queue/:id/pin', (req, res) => {
  const idx = room.queue.findIndex((i) => i.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'not found' });
  const [item] = room.queue.splice(idx, 1);
  room.queue.unshift(item);
  syncAll();
  res.json(snapshot());
});

app.delete('/api/queue/:id', (req, res) => {
  const id = req.params.id;
  if (room.current?.id === id) {
    room.current = room.queue.shift() || null;
    recordPlayed(room.current);
    room.playing = !!room.current;
    room.currentTime = 0;
    room.duration = 0;
  } else {
    room.queue = room.queue.filter((i) => i.id !== id);
  }
  syncAll();
  res.json(snapshot());
});

app.post('/api/player/next', (_req, res) => {
  room.current = room.queue.shift() || null;
  recordPlayed(room.current);
  room.playing = !!room.current;
  room.currentTime = 0;
  room.duration = 0;
  if (room.current) prefetchTrackCache(room.current);
  if (room.queue[0]) prefetchTrackCache(room.queue[0]);
  syncAll();
  res.json(snapshot());
});

app.post('/api/player/replay', (_req, res) => {
  room.currentTime = 0;
  room.playing = !!room.current;
  broadcastPlayer({ seek: true });
  res.json(snapshot());
});

app.post('/api/player/seek', (req, res) => {
  const t = Number(req.body?.currentTime);
  if (!Number.isFinite(t) || t < 0) {
    return res.status(400).json({ error: 'invalid time' });
  }
  room.currentTime = room.duration > 0 ? Math.min(t, room.duration) : t;
  broadcastPlayer({ seek: true });
  res.json(snapshot());
});

app.post('/api/player/state', (req, res) => {
  const { playing, currentTime, duration, originalVocal } = req.body || {};
  if (typeof playing === 'boolean') room.playing = playing;
  if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
    const pausingToZero = playing === false && currentTime === 0 && room.currentTime > 0.5;
    if (!pausingToZero) room.currentTime = currentTime;
  }
  if (typeof duration === 'number' && duration >= 0) room.duration = duration;
  if (typeof originalVocal === 'boolean') room.originalVocal = originalVocal;
  broadcastPlayer();
  res.json({ ok: true, ...snapshot() });
});

app.post('/api/player/toggle-vocal', (_req, res) => {
  room.originalVocal = !room.originalVocal;
  broadcastPlayer();
  res.json(snapshot());
});

app.post('/api/player/volume', (req, res) => {
  const v = Number(req.body?.volume);
  if (!Number.isFinite(v)) {
    return res.status(400).json({ error: 'invalid volume' });
  }
  room.volume = Math.min(1, Math.max(0, v));
  broadcastPlayer();
  res.json(snapshot());
});

app.get('/api/history', (req, res) => {
  const sort = String(req.query.sort || 'played');
  const limit = Number(req.query.limit || 100);
  res.json({ history: listHistory({ sort, limit }) });
});

app.delete('/api/history', (_req, res) => {
  res.json({ ok: clearHistory() });
});

app.get('/api/lan-info', (_req, res) => {
  res.json({ ip: getLanIp() });
});

app.get('/api/qrcode', async (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const mobileUrl = `${proto}://${host}/mobile`;
  try {
    const png = await QRCode.toBuffer(mobileUrl, {
      width: 280,
      margin: 2,
      color: { dark: '#1a1a2e', light: '#ffffffff' },
    });
    res.type('png').send(png);
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({ type: 'sync', payload: snapshot() }));
  ws.on('close', () => clients.delete(ws));
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'player' && msg.payload) {
        const { playing, currentTime, duration, originalVocal, volume } = msg.payload;
        if (typeof playing === 'boolean') room.playing = playing;
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          const pausingToZero = playing === false && currentTime === 0 && room.currentTime > 0.5;
          if (!pausingToZero) room.currentTime = currentTime;
        }
        if (typeof duration === 'number') room.duration = duration;
        if (typeof originalVocal === 'boolean') room.originalVocal = originalVocal;
        if (typeof volume === 'number' && Number.isFinite(volume)) {
          room.volume = Math.min(1, Math.max(0, volume));
        }
        broadcastPlayer(msg.payload.seek ? { seek: true } : {});
      }
    } catch {
      /* ignore */
    }
  });
});

if (isProd) {
  const dist = path.join(__dirname, '../client/dist');
  app.use(express.static(dist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(dist, 'index.html'));
  });
}

function startServer() {
  recoverKtvJobs();
  httpServer.listen(PORT, '0.0.0.0', () => {
    const lan = getLanIp();
    startCredentialMaintenance();
    startDiscoveryCacheWarmup();
    console.log(`\n  KTV Web 服务已启动`);
    console.log(`  大屏: http://localhost:${PORT}/`);
    console.log(`  手机: http://localhost:${PORT}/mobile`);
    if (lan) console.log(`  局域网: http://${lan}:${PORT}/`);
    console.log('');
  });
}

httpServer.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 占用，2 秒后重试...`);
    setTimeout(() => {
      httpServer.close(() => startServer());
    }, 2000);
    return;
  }
  throw err;
});

function shutdown() {
  for (const ws of clients) {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }
  wss.close();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

startServer();

function getLanIp() {
  try {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family === 'IPv4' && !net.internal) return net.address;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}
