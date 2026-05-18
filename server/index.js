import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import QRCode from 'qrcode';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3456;
const isProd = process.env.NODE_ENV === 'production';

/** @type {{ queue: object[]; current: object | null; playing: boolean; currentTime: number; duration: number; originalVocal: boolean }} */
const room = {
  queue: [],
  current: null,
  playing: false,
  currentTime: 0,
  duration: 0,
  originalVocal: true,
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
      ...extra,
    },
  });
}

const app = express();
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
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
    title: track.title,
    artist: track.artist || '',
    album: track.album || '',
    cover: track.cover || null,
    keyword: track.keyword,
    displayIndex: track.displayIndex,
    addedAt: Date.now(),
  };
  room.queue.push(item);
  if (!room.current) {
    room.current = room.queue.shift() || null;
    room.playing = !!room.current;
    room.currentTime = 0;
    room.duration = 0;
  }
  syncAll();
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
  room.playing = !!room.current;
  room.currentTime = 0;
  room.duration = 0;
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
    room.currentTime = currentTime;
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
        const { playing, currentTime, duration, originalVocal } = msg.payload;
        if (typeof playing === 'boolean') room.playing = playing;
        if (typeof currentTime === 'number') room.currentTime = currentTime;
        if (typeof duration === 'number') room.duration = duration;
        if (typeof originalVocal === 'boolean') room.originalVocal = originalVocal;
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

httpServer.listen(PORT, '0.0.0.0', () => {
  const lan = getLanIp();
  console.log(`\n  KTV Web 服务已启动`);
  console.log(`  大屏: http://localhost:${PORT}/`);
  console.log(`  手机: http://localhost:${PORT}/mobile`);
  if (lan) console.log(`  局域网: http://${lan}:${PORT}/`);
  console.log('');
});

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
