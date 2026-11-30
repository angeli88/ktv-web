import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_ROOT = path.join(__dirname, 'data/cache');
const META_DIR = path.join(CACHE_ROOT, 'meta');
const AUDIO_DIR = path.join(CACHE_ROOT, 'audio');
const VIDEO_DIR = path.join(CACHE_ROOT, 'video');
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 120000;
const BILI_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;

/** @type {Map<string, Promise<void>>} */
const pendingCaches = new Map();
/** @type {Map<string, object>} */
const pendingDetails = new Map();

for (const dir of [META_DIR, AUDIO_DIR, VIDEO_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(dir)) {
    if (file.endsWith('.part')) fs.rmSync(path.join(dir, file), { force: true });
  }
}

export function trackCacheKey(source, songId) {
  return `${source}-${String(songId)}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function metaFile(key) {
  return path.join(META_DIR, `${key}.json`);
}

function isFresh(cachedAt) {
  return cachedAt && Date.now() - cachedAt < TTL_MS;
}

export function getCachedDetails(source, songId) {
  const key = trackCacheKey(source, songId);
  const mf = metaFile(key);
  if (!fs.existsSync(mf)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
    if (!isFresh(meta.cachedAt)) {
      removeCache(key);
      return null;
    }
    const audioExists = meta.audioFile && fs.existsSync(path.join(AUDIO_DIR, meta.audioFile));
    const videoExists = meta.videoFile && fs.existsSync(path.join(VIDEO_DIR, meta.videoFile));
    if (source === 'bilibili' || meta.mediaType === 'video') {
      if (!videoExists) {
        removeCache(key);
        return null;
      }
      return {
        key,
        lrc: meta.lrc ?? null,
        audioUrl: audioExists ? `/api/music/cache/${key}` : `/api/music/cache/video/${key}`,
        videoUrl: `/api/music/cache/video/${key}`,
        mediaType: 'video',
        fromCache: true,
        qualityRank: meta.qualityRank ?? 0,
      };
    }
    if (!audioExists) {
      removeCache(key);
      return null;
    }
    return {
      key,
      lrc: meta.lrc ?? null,
      audioUrl: `/api/music/cache/${key}`,
      fromCache: true,
      qualityRank: meta.qualityRank ?? 0,
    };
  } catch {
    return null;
  }
}

export function getCachedAudioPath(key) {
  const mf = metaFile(key);
  if (!fs.existsSync(mf)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
    if (!isFresh(meta.cachedAt)) return null;
    const audioPath = path.join(AUDIO_DIR, meta.audioFile);
    return fs.existsSync(audioPath) ? audioPath : null;
  } catch {
    return null;
  }
}

export function getCachedVideoPath(key) {
  const mf = metaFile(key);
  if (!fs.existsSync(mf)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
    if (!isFresh(meta.cachedAt)) return null;
    const videoPath = meta.videoFile ? path.join(VIDEO_DIR, meta.videoFile) : null;
    return videoPath && fs.existsSync(videoPath) ? videoPath : null;
  } catch {
    return null;
  }
}

function extFromContentType(type, url = '') {
  const t = (type || '').toLowerCase();
  const u = (url || '').toLowerCase();
  if (t.includes('flac') || u.includes('.flac')) return 'flac';
  if (t.includes('ogg') || u.includes('.ogg')) return 'ogg';
  if (t.includes('mpeg') || t.includes('mp3') || u.includes('.mp3')) return 'mp3';
  if (t.includes('mp4') || t.includes('m4a') || u.includes('.m4a')) return 'm4a';
  return 'mp3';
}

export function getCacheQualityRank(source, songId) {
  const key = trackCacheKey(source, songId);
  const mf = metaFile(key);
  if (!fs.existsSync(mf)) return 0;
  try {
    const meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
    if (!isFresh(meta.cachedAt)) return 0;
    return meta.qualityRank ?? 0;
  } catch {
    return 0;
  }
}

function streamReferer(url, source = '') {
  const u = (url || '').toLowerCase();
  if (source === 'bilibili' || /bili|hdslb|upgcxcode/.test(u)) return 'https://www.bilibili.com/';
  if (u.includes('qq')) return 'https://y.qq.com/';
  if (u.includes('kuwo')) return 'http://www.kuwo.cn/';
  if (u.includes('kugou')) return 'http://www.kugou.com/';
  return 'https://music.163.com/';
}

async function downloadMedia(url, key, { source, kind = 'audio' } = {}) {
  const timeoutMs = source === 'bilibili' ? BILI_DOWNLOAD_TIMEOUT_MS : DOWNLOAD_TIMEOUT_MS;
  const res = await fetch(url, {
    headers: {
      Referer: streamReferer(url, source),
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`download HTTP ${res.status}`);
  if (!res.body) throw new Error('download body missing');

  const ext = kind === 'video' ? 'mp4' : extFromContentType(res.headers.get('content-type'), url);
  const fileName = kind === 'video' ? `${key}-video.${ext}` : `${key}.${ext}`;
  const finalPath = path.join(kind === 'video' ? VIDEO_DIR : AUDIO_DIR, fileName);
  const tempPath = `${finalPath}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tempPath));
    const size = fs.statSync(tempPath).size;
    if (size < 1024) throw new Error('download too small');
    fs.renameSync(tempPath, finalPath);
  } catch (e) {
    fs.rmSync(tempPath, { force: true });
    throw e;
  }
  return { path: finalPath, fileName };
}

export function removeCache(key) {
  const mf = metaFile(key);
  if (fs.existsSync(mf)) {
    try {
      const meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
      if (meta.audioFile) fs.rmSync(path.join(AUDIO_DIR, meta.audioFile), { force: true });
      if (meta.videoFile) fs.rmSync(path.join(VIDEO_DIR, meta.videoFile), { force: true });
    } catch {
      /* ignore */
    }
    fs.unlinkSync(mf);
  }
}

async function writeBilibiliCache(source, songId, details) {
  if (!details?.videoUrl || details.videoUrl.startsWith('/api/music/cache/')) return;
  const key = trackCacheKey(source, songId);
  if (getCachedDetails(source, songId)) return;

  const separateAudio = Boolean(details.audioUrl && details.audioUrl !== details.videoUrl);
  const jobs = [
    { kind: 'video', promise: downloadMedia(details.videoUrl, key, { source, kind: 'video' }) },
  ];
  if (separateAudio) {
    jobs.push({
      kind: 'audio',
      promise: downloadMedia(details.audioUrl, key, { source, kind: 'audio' }),
    });
  }

  const results = await Promise.allSettled(jobs.map((job) => job.promise));
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) {
    for (const result of results) {
      if (result.status === 'fulfilled') fs.rmSync(result.value.path, { force: true });
    }
    throw failed.reason;
  }

  const videoFile = results[0].value.fileName;
  const audioFile = separateAudio ? results[1].value.fileName : null;
  const meta = {
    cachedAt: Date.now(),
    lrc: details.lrc ?? null,
    audioFile,
    videoFile,
    mediaType: 'video',
    qualityRank: 0,
    qualityLevel: 'bilibili',
    source,
    songId: String(songId),
    title: details.title || '',
    artist: details.artist || '',
  };
  fs.writeFileSync(metaFile(key), JSON.stringify(meta, null, 2));
  console.log(`[cache] 已缓存 ${source}/${songId} 视频${separateAudio ? ' + 音轨' : ''}`);
}

async function writeCache(source, songId, details, resolveBestUrl) {
  if (source === 'bilibili') return writeBilibiliCache(source, songId, details);
  if (!details?.audioUrl || details.audioUrl.startsWith('/api/music/cache/')) return;
  const key = trackCacheKey(source, songId);

  if (getCachedDetails(source, songId)) return;

  let audioUrl = details.audioUrl;
  let qualityRank = 0;
  let qualityLevel = null;
  if (typeof resolveBestUrl === 'function') {
    try {
      const best = await resolveBestUrl();
      if (best?.url) {
        audioUrl = best.url;
        qualityRank = best.qualityRank ?? 0;
        qualityLevel = best.level ?? best.fileType ?? null;
      }
    } catch {
      /* fallback to stream url */
    }
  }

  const { fileName } = await downloadMedia(audioUrl, key, { source, kind: 'audio' });
  const meta = {
    cachedAt: Date.now(),
    lrc: details.lrc ?? null,
    audioFile: fileName,
    qualityRank,
    qualityLevel,
    source,
    songId: String(songId),
    title: details.title || '',
    artist: details.artist || '',
  };
  fs.writeFileSync(metaFile(key), JSON.stringify(meta, null, 2));
  console.log(`[cache] 已缓存 ${source}/${songId} (${qualityLevel || 'unknown'}, rank ${qualityRank})`);
}

/** 后台缓存歌词与音频（优先最高音质），7 天内复用；同曲并发只执行一次 */
export function cacheTrackDetails(source, songId, details, resolveBestUrl) {
  const key = trackCacheKey(source, songId);
  if (getCachedDetails(source, songId)) return Promise.resolve();
  const pending = pendingCaches.get(key);
  if (pending) return pending;

  pendingDetails.set(key, details);
  const job = writeCache(source, songId, details, resolveBestUrl)
    .catch((e) => {
      console.warn(`[cache] ${source}/${songId} 缓存失败:`, e.message);
    })
    .finally(() => {
      pendingCaches.delete(key);
      pendingDetails.delete(key);
    });

  pendingCaches.set(key, job);
  return job;
}

export function getPendingDetails(source, songId) {
  return pendingDetails.get(trackCacheKey(source, songId)) || null;
}

/** 等待进行中的缓存任务（用于去重请求） */
export async function waitForPendingCache(source, songId, timeoutMs = 90000) {
  const key = trackCacheKey(source, songId);
  const pending = pendingCaches.get(key);
  if (!pending) return getCachedDetails(source, songId);
  await Promise.race([
    pending.catch(() => {}),
    new Promise((r) => setTimeout(r, timeoutMs)),
  ]);
  return getCachedDetails(source, songId);
}

export function isCachePending(source, songId) {
  return pendingCaches.has(trackCacheKey(source, songId));
}
