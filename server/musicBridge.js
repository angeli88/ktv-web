import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  fetchNcmApi,
  buildQQFetchOptions,
  getNeteaseLoginStatus,
  getQQLoginStatus,
} from './loginBridge.js';
import { getQQCredential } from './credentialStore.js';
import {
  DISCOVERY_TTL_24H,
  DISCOVERY_TTL_5H,
  discoveryCacheKey,
  getDiscoveryCache,
  getOrFetchDiscovery,
  getStaleDiscoveryCache,
  setDiscoveryCache,
} from './discoveryCache.js';
import { fetchQQThroughGate } from './qqRequestGate.js';
import {
  cacheTrackDetails,
  getCachedDetails,
  getPendingDetails,
  isCachePending,
  waitForPendingCache,
} from './mediaCache.js';
import { bilibiliHealth, fetchBilibiliDetails, searchBilibili } from './bilibiliBridge.js';
import { fetchLocalDetails, localLibraryHealth, searchLocal } from './localLibrary.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NCM_BASE = (process.env.NCM_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const QQ_BASE = (process.env.QQ_API_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const QQ_PROJECT = path.resolve(__dirname, '../services/QQMusicApi');
const SEARCH_PAGE_SIZE = 20;
const FETCH_TIMEOUT_MS = 25000;
const QQ_RETRY_TIMES = 3;
const QQ_CHART_CACHE_MS = 5 * 60 * 1000;

/** QQ 榜单接口偶发失败时的内置榜单 */
const QQ_FALLBACK_CHARTS = [
  { id: '26', name: '热歌榜', cover: null, source: 'qq' },
  { id: '62', name: '飙升榜', cover: null, source: 'qq' },
  { id: '27', name: '新歌榜', cover: null, source: 'qq' },
  { id: '4', name: '流行指数榜', cover: null, source: 'qq' },
  { id: '135', name: '巅峰潮流榜', cover: null, source: 'qq' },
  { id: '63', name: 'DJ舞曲榜', cover: null, source: 'qq' },
  { id: '60', name: '腾讯音乐人原创榜', cover: null, source: 'qq' },
  { id: '52', name: '腾讯音乐人飙升榜', cover: null, source: 'qq' },
];

/** @type {{ charts: object[]; at: number } | null} */
let qqChartListCache = null;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}: ${url}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function fetchQQRaw(url, options = {}, retries = QQ_RETRY_TIMES) {
  return fetchQQThroughGate(url, () => fetchJson(url, options), retries);
}

async function fetchQQJson(url, options = {}, retries = QQ_RETRY_TIMES) {
  return fetchQQThroughGate(url, async () => {
    const data = await fetchJson(url, options);
    if (data?.code !== 0) {
      const err = new Error(data?.msg || `QQ API code ${data?.code}`);
      if (String(data?.msg || '').includes('频繁')) err.status = 429;
      throw err;
    }
    return data;
  }, retries);
}

function mapNeteasePlaylist(it) {
  return {
    id: String(it.id),
    name: it.name || '',
    cover: it.coverImgUrl || null,
    trackCount: it.trackCount,
    source: 'netease',
  };
}

function mapQQPlaylist(it) {
  const dirid = it.dirid ?? it.dirId;
  return {
    id: String(it.id || it.tid || it.dissid),
    name: it.title || it.dissname || it.name || '',
    cover: it.picurl || it.bigpicUrl || it.cover || null,
    trackCount: it.songnum || it.songNum,
    source: 'qq',
    ...(dirid != null && dirid !== 0 ? { dirid: Number(dirid) } : {}),
  };
}

function parseQQSonglistSongs(data) {
  return data?.data?.songlist || data?.data?.songInfoList || data?.data?.songs || [];
}

function qqSonglistHasMore(data, songs, limit) {
  if (data?.data?.hasmore != null) return Number(data.data.hasmore) === 1;
  return songs.length >= limit;
}

async function resolveQQChartSongs(data, page = 1) {
  const payload = data?.data;
  const songs = payload?.songInfoList || payload?.songs || [];
  if (songs.length) return songs;
  if (page > 1) return [];

  const preview =
    payload?.info?.songs || payload?.info?.song || payload?.data?.song || payload?.song || [];
  const ids = preview.map((s) => s.songId ?? s.id).filter((id) => id != null);
  if (!ids.length) return [];

  try {
    const params = new URLSearchParams();
    for (const id of ids) params.append('value', String(id));
    const qd = await fetchQQJson(`${QQ_BASE}/song/query_song?${params}`, buildQQFetchOptions(), 2);
    return qd?.data?.tracks || [];
  } catch {
    return [];
  }
}

function qqCover(album) {
  if (!album?.pmid) return null;
  return `https://y.gtimg.cn/music/photo_new/T002R${album.pmid}.jpg`;
}

function neteaseArtists(song) {
  const list = song.ar || song.artists || [];
  return list.map((a) => a.name).join(' / ');
}

function mapNeteaseSong(it, idx, baseIndex = 0) {
  return {
    uid: `netease-${it.id}`,
    source: 'netease',
    songid: String(it.id),
    title: it.name || '',
    artist: neteaseArtists(it),
    duration: it.dt ? Math.round(it.dt / 1000) : null,
    album: it.al?.name || it.album?.name || '',
    cover: it.al?.picUrl || it.album?.picUrl || null,
    displayIndex: baseIndex + idx + 1,
  };
}

function mapQQSongItem(it, idx, baseIndex = 0) {
  const mid = it.mid || it.songmid || it.songMid;
  if (!mid) return null;
  const singers = it.singer || it.singers;
  let artist = '';
  if (Array.isArray(singers)) artist = singers.map((s) => s.name).join(' / ');
  else artist = it.singer_name || it.singerName || '';
  return {
    uid: `qq-${mid}`,
    source: 'qq',
    songid: mid,
    qqId: mid,
    songMid: mid,
    title: it.name || it.title || '',
    artist,
    duration: Number.isFinite(Number(it.interval)) ? Number(it.interval) : null,
    album: it.album?.name || '',
    cover: qqCover(it.album),
    displayIndex: baseIndex + idx + 1,
  };
}

function qqSingerCover(mid) {
  if (!mid) return null;
  return `https://y.gtimg.cn/music/photo_new/T001R300x300M000${mid}.jpg`;
}

export async function searchNetease(keyword, page = 1) {
  const limit = SEARCH_PAGE_SIZE;
  const offset = (Math.max(1, page) - 1) * limit;
  const data = await fetchNcmApi('/cloudsearch', {
    keywords: keyword,
    type: '1',
    limit: String(limit),
    offset: String(offset),
  });
  const songs = data?.result?.songs;
  if (!Array.isArray(songs)) return { tracks: [], hasMore: false };
  const baseIndex = offset;
  const tracks = songs.map((it, idx) => ({ ...mapNeteaseSong(it, idx, baseIndex), keyword }));
  return { tracks, hasMore: songs.length >= limit };
}

export async function searchQQ(keyword, page = 1) {
  const num = SEARCH_PAGE_SIZE;
  const qqPage = Math.max(1, page);
  const params = new URLSearchParams({
    keyword,
    search_type: '0',
    num: String(num),
    page: String(qqPage),
  });
  const data = await fetchQQRaw(`${QQ_BASE}/search/search_by_type?${params}`);
  if (data?.code !== 0) return { tracks: [], hasMore: false };
  const songs = data?.data?.song;
  if (!Array.isArray(songs)) return { tracks: [], hasMore: false };
  const baseIndex = (qqPage - 1) * num;
  const tracks = songs
    .map((it, idx) => mapQQSongItem(it, idx, baseIndex))
    .filter(Boolean)
    .map((t) => ({ ...t, keyword }));
  return { tracks, hasMore: songs.length >= num };
}

async function fetchNeteaseLrc(songid) {
  try {
    const data = await fetchNcmApi('/lyric', { id: songid });
    return data?.lrc?.lyric || data?.tlyric?.lyric || null;
  } catch {
    return null;
  }
}

function pickNeteaseUrl(data, path) {
  if (path === '/song/url/match') {
    const raw = data?.data;
    if (typeof raw === 'string' && raw.startsWith('http')) return raw;
    if (Array.isArray(raw)) return raw[0]?.url || raw[0] || null;
    return null;
  }
  const item = data?.data?.[0];
  return item?.url || item?.proxyUrl || null;
}

async function fetchNcmSongUrl(path, params) {
  try {
    const data = await fetchNcmApi(path, params);
    return pickNeteaseUrl(data, path);
  } catch {
    return null;
  }
}

/** 网易云音质档位（与 api-enhanced /song/url/v1 一致），从高到低 */
const NETEASE_LEVEL_RANK = {
  jymaster: 100, // 超清母带
  sky: 95, // 沉浸环绕声
  jyeffect: 92, // 高清环绕声
  hires: 88,
  lossless: 85,
  exhigh: 70,
  higher: 65,
  standard: 50,
};
const NETEASE_LEVELS_BEST = [
  'jymaster',
  'sky',
  'jyeffect',
  'hires',
  'lossless',
  'exhigh',
  'higher',
  'standard',
];
const NETEASE_LEVELS_FAST = ['exhigh', 'higher', 'lossless', 'standard'];
const NETEASE_UNBLOCK_LEVELS = ['jymaster', 'lossless', 'exhigh'];

async function tryNeteaseLevel(songid, level, { encodeFlac = false } = {}) {
  const params = { id: songid, level };
  if (encodeFlac) params.encodeType = 'flac';
  return fetchNcmSongUrl('/song/url/v1', params);
}

async function fetchNeteasePlayUrl(songid, { preferBest = false } = {}) {
  const levels = preferBest ? NETEASE_LEVELS_BEST : NETEASE_LEVELS_FAST;
  let best = null;

  for (const level of levels) {
    const url = await tryNeteaseLevel(songid, level, { encodeFlac: preferBest });
    if (!url) continue;
    if (!preferBest) return url;
    const rank = NETEASE_LEVEL_RANK[level] ?? 0;
    if (!best || rank > best.qualityRank) best = { url, qualityRank: rank, level };
  }

  if (preferBest && best) return best.url;

  for (const level of NETEASE_UNBLOCK_LEVELS) {
    const url = await fetchNcmSongUrl('/song/url/v1', {
      id: songid,
      level,
      unblock: 'true',
    });
    if (url) return url;
  }
  return fetchNcmSongUrl('/song/url/match', { id: songid });
}

/** 缓存用：遍历全部档位取最高可用音质，再尝试 unblock / match */
async function fetchNeteaseBestPlayInfo(songid) {
  let best = null;

  for (const level of NETEASE_LEVELS_BEST) {
    const url = await tryNeteaseLevel(songid, level, { encodeFlac: true });
    if (!url) continue;
    const rank = NETEASE_LEVEL_RANK[level] ?? 0;
    if (!best || rank > best.qualityRank) best = { url, qualityRank: rank, level };
    if (rank >= 85) break;
  }

  if (best?.qualityRank >= 85) return best;

  for (const level of NETEASE_UNBLOCK_LEVELS) {
    const url = await fetchNcmSongUrl('/song/url/v1', {
      id: songid,
      level,
      unblock: 'true',
    });
    if (!url) continue;
    const rank = (NETEASE_LEVEL_RANK[level] ?? 50) - 5;
    if (!best || rank > best.qualityRank) best = { url, qualityRank: rank, level: `${level}(unblock)` };
  }

  const matched = await fetchNcmSongUrl('/song/url/match', { id: songid });
  if (matched) {
    return { url: matched, qualityRank: 45, level: 'match' };
  }
  return best;
}

export async function fetchNeteaseDetails(track) {
  const songid = track.songid;
  if (!songid) throw new Error('网易云歌曲 ID 缺失');
  const [audioUrl, lrc] = await Promise.all([
    fetchNeteasePlayUrl(songid),
    fetchNeteaseLrc(songid),
  ]);
  if (!audioUrl) {
    throw new Error(`网易云无法播放「${track.title}」，请确认已登录或尝试 QQ 音乐源`);
  }
  return {
    ...track,
    audioUrl,
    lrc,
    detailsLoaded: true,
  };
}

function decryptQrcLyric(hex) {
  if (!hex || hex.includes('[')) return hex;
  return new Promise((resolve, reject) => {
    const usePython = process.env.QQ_PYTHON === 'python3';
    const pythonPath = process.env.QQ_PYTHONPATH || path.join(__dirname, '../qqmusic_api');
    const qrcScript = path.join(__dirname, 'qrc_decrypt.py');
    const script = `import sys; from qqmusic_api.algorithms import qrc_decrypt; print(qrc_decrypt(sys.argv[1]), end='')`;
    const cmd = usePython ? 'python3' : 'uv';
    const args = usePython
      ? [qrcScript, hex]
      : ['run', 'python', '-c', script, hex];
    const child = spawn(cmd, args, {
      cwd: usePython ? undefined : QQ_PROJECT,
      env: usePython ? { ...process.env, QQ_PYTHONPATH: pythonPath } : process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => {
      out += c;
    });
    child.stderr.on('data', (c) => {
      err += c;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 && out) resolve(out);
      else reject(new Error(err || `qrc decrypt failed (${code})`));
    });
  });
}

async function fetchQQLyric(mid) {
  try {
    const data = await fetchQQRaw(`${QQ_BASE}/song/${encodeURIComponent(mid)}/lyric`, buildQQFetchOptions());
    if (data?.code !== 0) return null;
    const payload = data.data;
    if (!payload) return null;
    let lyric = payload.lyric || '';
    if (payload.crypt === 1 && lyric && !lyric.includes('[')) {
      try {
        lyric = await decryptQrcLyric(lyric);
      } catch {
        return null;
      }
    }
    return lyric || null;
  } catch {
    return null;
  }
}

/** QQ file_type 整型，浏览器可播格式，音质从高到低 */
const QQ_QUALITY_RANK = {
  1: 100, // MASTER 臻品母带
  2: 95, // ATMOS_2 臻品音质
  3: 92, // ATMOS_51
  4: 91, // ATMOS_71
  5: 90, // ATMOS_DB 杜比
  7: 88, // FLAC 无损
  8: 85, // OGG_640
  12: 70, // MP3_320
  9: 65, // OGG_320
  14: 60, // ACC_192
  13: 50, // MP3_128
  10: 45, // OGG_192
  11: 40, // OGG_96
  15: 35, // ACC_96
  16: 30, // ACC_48
};
const QQ_FILE_TYPES_BEST = [1, 2, 3, 4, 5, 7, 8, 12, 9, 14, 13, 10, 11, 15, 16];
const QQ_FILE_TYPES_FAST = [7, 12, 13];
const QQ_CDN_FALLBACKS = [
  'http://ws.stream.qqmusic.qq.com/',
  'http://ws6.stream.qqmusic.qq.com/',
  'http://aqqmusic.tc.qq.com/',
];

function pickQQMidUrlInfo(urlData) {
  if (urlData?.code !== 0) return null;
  const info = urlData?.data?.midurlinfo?.[0];
  if (!info?.purl) return null;
  if (info.result && info.result !== 0) return null;
  return info;
}

function buildQQStreamUrl(purl, cdns) {
  if (!purl) return null;
  if (purl.startsWith('http://') || purl.startsWith('https://')) return purl;
  const pool = cdns.length ? cdns : QQ_CDN_FALLBACKS;
  const cdn = pool[Math.floor(Math.random() * pool.length)];
  return `${cdn}${purl}`;
}

async function fetchQQCdnList(qqOpts) {
  try {
    const cdnData = await fetchQQRaw(`${QQ_BASE}/song/get_cdn_dispatch`, qqOpts);
    const sips = cdnData?.data?.sip;
    if (Array.isArray(sips) && sips.length) return sips;
  } catch {
    /* use fallback cdns */
  }
  return QQ_CDN_FALLBACKS;
}

async function fetchQQPlayUrl(mid, { preferBest = false } = {}) {
  const qqOpts = buildQQFetchOptions();
  const cdns = await fetchQQCdnList(qqOpts);
  const types = preferBest ? QQ_FILE_TYPES_BEST : QQ_FILE_TYPES_FAST;
  let best = null;

  for (const fileType of types) {
    try {
      const urlData = await fetchQQRaw(
        `${QQ_BASE}/song/${encodeURIComponent(mid)}/url?file_type=${fileType}`,
        qqOpts,
      );
      const info = pickQQMidUrlInfo(urlData);
      if (!info) continue;
      const streamUrl = buildQQStreamUrl(info.purl, cdns);
      if (!streamUrl) continue;
      if (!preferBest) return streamUrl;
      const rank = QQ_QUALITY_RANK[fileType] ?? 0;
      if (!best || rank > best.rank) best = { url: streamUrl, rank, fileType };
    } catch {
      /* try next quality */
    }
  }
  return preferBest ? best?.url ?? null : null;
}

async function fetchQQBestPlayInfo(mid) {
  const qqOpts = buildQQFetchOptions();
  const cdns = await fetchQQCdnList(qqOpts);
  let best = null;
  for (const fileType of QQ_FILE_TYPES_BEST) {
    try {
      const urlData = await fetchQQRaw(
        `${QQ_BASE}/song/${encodeURIComponent(mid)}/url?file_type=${fileType}`,
        qqOpts,
      );
      const info = pickQQMidUrlInfo(urlData);
      if (!info) continue;
      const streamUrl = buildQQStreamUrl(info.purl, cdns);
      if (!streamUrl) continue;
      const rank = QQ_QUALITY_RANK[fileType] ?? 0;
      if (!best || rank > best.qualityRank) {
        best = { url: streamUrl, qualityRank: rank, level: `file_type:${fileType}`, fileType };
      }
      if (rank >= 88) break;
    } catch {
      /* try next */
    }
  }
  return best;
}

export async function fetchQQDetails(track) {
  const mid = track.qqId || track.songMid || track.songid;
  if (!mid) throw new Error('QQ 音乐歌曲 ID 缺失');

  const [audioUrl, lrc] = await Promise.all([
    fetchQQPlayUrl(mid).catch(() => null),
    fetchQQLyric(mid).catch(() => null),
  ]);

  if (!audioUrl) {
    throw new Error(`QQ 音乐无法播放「${track.title}」，可能是 VIP/版权限制，请换网易云来源或切歌`);
  }

  return {
    ...track,
    audioUrl,
    lrc,
    detailsLoaded: true,
  };
}

function trackSongId(track) {
  return track.songid || track.qqId || track.songMid || track.bvid;
}

/** @type {Map<string, Promise<object>>} */
const detailsInflight = new Map();

function detailsKey(source, songId) {
  return `${source}:${songId}`;
}

function supportsDetailsCache(track) {
  return track?.source === 'netease' || track?.source === 'qq' || track?.source === 'bilibili';
}

async function resolveBestAudioUrl(track, songId) {
  if (track.source === 'qq') {
    const mid = track.qqId || track.songMid || songId;
    const best = await fetchQQBestPlayInfo(mid);
    return best || { url: null, qualityRank: 0 };
  }
  if (track.source === 'netease') {
    const best = await fetchNeteaseBestPlayInfo(songId);
    return best || { url: null, qualityRank: 0 };
  }
  if (track.source === 'bilibili') {
    return { url: null, qualityRank: 0 };
  }
  return { url: null, qualityRank: 0 };
}

async function fetchTrackDetailsInner(track) {
  const songId = trackSongId(track);
  const useDetailsCache = Boolean(songId && supportsDetailsCache(track));
  if (useDetailsCache) {
    const cached = getCachedDetails(track.source, songId);
    if (cached) {
      console.log(`[cache] 命中 ${track.source}/${songId}`);
      return { ...track, ...cached, detailsLoaded: true };
    }
    if (isCachePending(track.source, songId)) {
      if (track.source === 'bilibili') {
        const pending = getPendingDetails(track.source, songId);
        if (pending) {
          console.log(`[cache] 下载中，先播在线流 ${track.source}/${songId}`);
          return { ...track, ...pending, detailsLoaded: true };
        }
      }
      const waited = await waitForPendingCache(track.source, songId);
      if (waited) {
        console.log(`[cache] 等待后命中 ${track.source}/${songId}`);
        return { ...track, ...waited, detailsLoaded: true };
      }
    }
  }

  let details;
  switch (track.source) {
    case 'netease':
      details = await fetchNeteaseDetails(track);
      break;
    case 'qq':
      details = await fetchQQDetails(track);
      break;
    case 'bilibili':
      details = await fetchBilibiliDetails(track);
      break;
    case 'local':
      details = await fetchLocalDetails(track);
      break;
    default:
      throw new Error(`unsupported source: ${track.source}`);
  }

  if (
    useDetailsCache &&
    (details?.audioUrl || details?.videoUrl) &&
    !String(details.audioUrl || details.videoUrl).startsWith('/api/music/cache/')
  ) {
    cacheTrackDetails(track.source, songId, details, () => resolveBestAudioUrl(track, songId));
  }
  return { ...track, ...details, detailsLoaded: true };
}

export async function fetchTrackDetails(track) {
  const songId = trackSongId(track);
  if (!songId) return fetchTrackDetailsInner(track);

  const key = detailsKey(track.source, songId);
  const inflight = detailsInflight.get(key);
  if (inflight) return inflight;

  const job = fetchTrackDetailsInner(track).finally(() => {
    detailsInflight.delete(key);
  });
  detailsInflight.set(key, job);
  return job;
}

/** 点歌后后台预取链接并写入缓存，不阻塞接口响应 */
export function prefetchTrackCache(track) {
  const songId = trackSongId(track);
  if (!songId || !supportsDetailsCache(track)) return;
  if (getCachedDetails(track.source, songId)) return;
  if (isCachePending(track.source, songId)) return;

  console.log(`[cache] 预取 ${track.source}/${songId} «${track.title}»`);
  fetchTrackDetails(track).catch((e) => {
    console.warn(`[cache] 预取 ${track.source}/${songId} 失败:`, e.message);
  });
}

function artistListCacheKey(source, options = {}) {
  const pg = Math.max(1, options.page || 1);
  return discoveryCacheKey(
    'artists',
    source,
    `p${pg}`,
    `a${options.area ?? 'd'}`,
    `t${options.type ?? 'd'}`,
    `s${options.sex ?? 'd'}`,
    `g${options.genre ?? 'd'}`,
    options.index != null ? `i${options.index}` : null,
    options.initial ? `init${options.initial}` : null,
  );
}

async function fetchChartListLive(source) {
  if (source === 'netease') {
    const data = await fetchNcmApi('/toplist');
    const list = data?.list;
    if (!Array.isArray(list)) return { charts: [] };
    return {
      charts: list.map((it) => ({
        id: String(it.id),
        name: it.name || '',
        cover: it.coverImgUrl || null,
        source: 'netease',
      })),
    };
  }
  if (source === 'qq') {
    if (qqChartListCache && Date.now() - qqChartListCache.at < QQ_CHART_CACHE_MS) {
      return { charts: qqChartListCache.charts, fallback: qqChartListCache.fallback };
    }
    try {
      const data = await fetchQQJson(`${QQ_BASE}/top/get_category`, buildQQFetchOptions());
      const charts = [];
      for (const group of data?.data?.group || []) {
        for (const it of group?.toplist || []) {
          const id = it.topId ?? it.id;
          if (!id) continue;
          charts.push({
            id: String(id),
            name: it.title || it.name || '',
            cover: it.frontPicUrl || it.headPicUrl || null,
            source: 'qq',
          });
        }
      }
      if (charts.length) {
        qqChartListCache = { charts, at: Date.now(), fallback: false };
        return { charts, fallback: false };
      }
    } catch (e) {
      console.warn('[music] QQ 榜单列表失败，使用内置榜单:', e.message);
    }
    qqChartListCache = { charts: QQ_FALLBACK_CHARTS, at: Date.now(), fallback: true };
    return { charts: QQ_FALLBACK_CHARTS, fallback: true };
  }
  throw new Error(`unsupported source: ${source}`);
}

export async function fetchChartList(source) {
  return getOrFetchDiscovery(`charts:${source}`, () => fetchChartListLive(source), {
    ttlMs: DISCOVERY_TTL_24H,
    isValid: (r) => Array.isArray(r?.charts) && r.charts.length > 0,
  });
}

async function fetchChartTracksLive(source, chartId, page = 1) {
  const pg = Math.max(1, page);
  const limit = SEARCH_PAGE_SIZE;
  if (source === 'netease') {
    const offset = (pg - 1) * limit;
    const data = await fetchNcmApi('/playlist/track/all', {
      id: String(chartId),
      limit: String(limit),
      offset: String(offset),
    });
    const songs = data?.songs;
    if (!Array.isArray(songs)) return { tracks: [], hasMore: false, page: pg };
    return {
      tracks: songs.map((it, idx) => mapNeteaseSong(it, idx, offset)),
      hasMore: songs.length >= limit,
      page: pg,
    };
  }
  if (source === 'qq') {
    const params = new URLSearchParams({
      num: String(limit),
      page: String(pg),
      tag: 'false',
    });
    try {
      const data = await fetchQQJson(
        `${QQ_BASE}/top/${chartId}/detail?${params}`,
        buildQQFetchOptions(),
      );
      const songs = await resolveQQChartSongs(data, pg);
      const baseIndex = (pg - 1) * limit;
      const tracks = songs.map((it, idx) => mapQQSongItem(it, idx, baseIndex)).filter(Boolean);
      return { tracks, hasMore: songs.length >= limit, page: pg };
    } catch (e) {
      const is5xx = e?.status >= 500 || String(e.message).includes('500');
      console.warn(`[music] QQ 榜单 ${chartId} p${pg} 加载失败:`, e.message);
      return {
        tracks: [],
        hasMore: false,
        page: pg,
        error: is5xx
          ? 'QQ 榜单服务异常，请稍后重试或切换网易曲库'
          : 'QQ 榜单暂时不可用，请切换网易曲库或稍后重试',
      };
    }
  }
  throw new Error(`unsupported source: ${source}`);
}

export async function fetchChartTracks(source, chartId, page = 1) {
  const pg = Math.max(1, page);
  const key = discoveryCacheKey('chart-tracks', source, chartId, `p${pg}`);
  const cached = getDiscoveryCache(key, DISCOVERY_TTL_24H);
  if (cached) return cached;

  const result = await fetchChartTracksLive(source, chartId, pg);
  if (!result.error && Array.isArray(result.tracks)) {
    setDiscoveryCache(key, result, DISCOVERY_TTL_24H);
    return result;
  }

  const stale = getStaleDiscoveryCache(key);
  if (stale) {
    console.warn(`[discovery-cache] ${key} 拉取失败，使用历史缓存`);
    return stale;
  }
  return result;
}

async function fetchArtistListLive(source, options = {}) {
  const pg = Math.max(1, options.page || 1);
  const limit = SEARCH_PAGE_SIZE;
  if (source === 'netease') {
    const offset = (pg - 1) * limit;
    const data = await fetchNcmApi('/artist/list', {
      type: String(options.type ?? 1),
      area: String(options.area ?? 7),
      initial: options.initial,
      limit: String(limit),
      offset: String(offset),
    });
    const artists = data?.artists;
    if (!Array.isArray(artists)) return { artists: [], hasMore: false, page: pg };
    return {
      artists: artists.map((it) => ({
        id: String(it.id),
        name: it.name || '',
        cover: it.img1v1Url || it.picUrl || null,
        source: 'netease',
      })),
      hasMore: artists.length >= limit,
      page: pg,
    };
  }
  if (source === 'qq') {
    const params = new URLSearchParams({
      area: String(options.area ?? -100),
      sex: String(options.sex ?? -100),
      genre: String(options.genre ?? -100),
      index: String(options.index ?? -100),
      page: String(pg),
      num: String(limit),
    });
    const data = await fetchQQRaw(
      `${QQ_BASE}/singer/get_singer_list_index?${params}`,
      buildQQFetchOptions(),
    );
    if (data?.code !== 0) return { artists: [], hasMore: false, page: pg };
    const list = data?.data?.singerlist || [];
    return {
      artists: list.map((it) => {
        const mid = it.singer_mid || it.singerMid || it.mid;
        return {
          id: mid,
          mid,
          name: it.singer_name || it.singerName || it.name || '',
          cover: it.singer_pic || qqSingerCover(mid),
          source: 'qq',
        };
      }),
      hasMore: list.length >= limit,
      page: pg,
    };
  }
  throw new Error(`unsupported source: ${source}`);
}

export async function fetchArtistList(source, options = {}) {
  const key = artistListCacheKey(source, options);
  return getOrFetchDiscovery(key, () => fetchArtistListLive(source, options), {
    ttlMs: DISCOVERY_TTL_24H,
    isValid: (r) => Array.isArray(r?.artists),
  });
}

export async function fetchArtistTracks(source, artistId, page = 1) {
  const pg = Math.max(1, page);
  const limit = SEARCH_PAGE_SIZE;
  if (source === 'netease') {
    const offset = (pg - 1) * limit;
    const data = await fetchNcmApi('/artist/songs', {
      id: String(artistId),
      limit: String(limit),
      offset: String(offset),
      order: 'hot',
    });
    const songs = data?.songs;
    if (!Array.isArray(songs)) return { tracks: [], hasMore: false, page: pg };
    return {
      tracks: songs.map((it, idx) => mapNeteaseSong(it, idx, offset)),
      hasMore: songs.length >= limit,
      page: pg,
    };
  }
  if (source === 'qq') {
    const params = new URLSearchParams({ num: String(limit), page: String(pg) });
    const data = await fetchQQRaw(
      `${QQ_BASE}/singer/${artistId}/songs?${params}`,
      buildQQFetchOptions(),
    );
    if (data?.code !== 0) return { tracks: [], hasMore: false, page: pg };
    const songs = data?.data?.song_list || data?.data?.songList || [];
    const baseIndex = (pg - 1) * limit;
    const tracks = songs.map((it, idx) => mapQQSongItem(it, idx, baseIndex)).filter(Boolean);
    return { tracks, hasMore: songs.length >= limit, page: pg };
  }
  throw new Error(`unsupported source: ${source}`);
}

async function fetchNeteaseRecommendedPlaylists() {
  const data = await fetchNcmApi('/top/playlist', {
    cat: '流行',
    order: 'hot',
    limit: '30',
    offset: '0',
  });
  const list = data?.playlists;
  return Array.isArray(list) ? list.map(mapNeteasePlaylist) : [];
}

async function fetchQQRecommendedPlaylists() {
  try {
    const data = await fetchQQJson(
      `${QQ_BASE}/recommend/get_recommend_songlist`,
      buildQQFetchOptions(),
      2,
    );
    const list = data?.data?.songlists || data?.data?.songlist || [];
    return list.map(mapQQPlaylist);
  } catch {
    return [];
  }
}

async function fetchMinePlaylists(source) {
  if (source === 'netease') {
    const login = await getNeteaseLoginStatus();
    if (!login.loggedIn || !login.profile?.userId) return [];
    const uid = String(login.profile.userId);
    try {
      const [created, collected] = await Promise.all([
        fetchNcmApi('/user/playlist/create', { uid, limit: '100', offset: '0' }),
        fetchNcmApi('/user/playlist/collect', { uid, limit: '100', offset: '0' }),
      ]);
      const seen = new Map();
      const createdList = created?.playlist || created?.data?.playlist || [];
      const collectedList = collected?.playlist || collected?.data?.playlist || [];
      for (const it of [...createdList, ...collectedList]) {
        seen.set(String(it.id), mapNeteasePlaylist(it));
      }
      return [...seen.values()];
    } catch {
      try {
        const data = await fetchNcmApi('/user/playlist', { uid, limit: '50', offset: '0' });
        return Array.isArray(data?.playlist) ? data.playlist.map(mapNeteasePlaylist) : [];
      } catch {
        return [];
      }
    }
  }
  if (source === 'qq') {
    const login = await getQQLoginStatus();
    if (!login.loggedIn || !login.musicid) return [];
    const data = await fetchQQJson(
      `${QQ_BASE}/user/${login.musicid}/created_songlists`,
      buildQQFetchOptions(),
      2,
    );
    const list = data?.data?.playlists || [];
    return list.map(mapQQPlaylist);
  }
  throw new Error(`unsupported source: ${source}`);
}

export async function fetchPlaylistList(source) {
  const needLogin =
    source === 'netease'
      ? !(await getNeteaseLoginStatus()).loggedIn
      : !(await getQQLoginStatus()).loggedIn;

  let mine = [];
  if (!needLogin) {
    try {
      mine = await getOrFetchDiscovery(
        discoveryCacheKey('playlists', 'mine', source),
        () => fetchMinePlaylists(source),
        { ttlMs: DISCOVERY_TTL_5H, isValid: (r) => Array.isArray(r) },
      );
    } catch (e) {
      console.warn(`[music] ${source} 我的歌单加载失败:`, e.message);
      const stale = getStaleDiscoveryCache(discoveryCacheKey('playlists', 'mine', source));
      if (stale) mine = stale;
    }
  }

  const recommended = await getOrFetchDiscovery(
    discoveryCacheKey('playlists', 'recommended', source),
    () => (source === 'netease' ? fetchNeteaseRecommendedPlaylists() : fetchQQRecommendedPlaylists()),
    { ttlMs: DISCOVERY_TTL_24H, isValid: (r) => Array.isArray(r) },
  );

  return { mine, recommended, needLogin };
}

function playlistTracksCacheKey(source, playlistId, page, options = {}) {
  const dirid = options.dirid != null ? Number(options.dirid) : 0;
  const scope = options.scope === 'mine' ? 'mine' : 'rec';
  return discoveryCacheKey(
    'playlist-tracks',
    source,
    scope,
    playlistId,
    dirid > 0 ? `d${dirid}` : null,
    `p${page}`,
  );
}

function playlistTracksTtl(options = {}) {
  return options.scope === 'mine' ? DISCOVERY_TTL_5H : DISCOVERY_TTL_24H;
}

async function fetchPlaylistTracksLive(source, playlistId, page = 1, options = {}) {
  const pg = Math.max(1, page);
  const limit = SEARCH_PAGE_SIZE;
  if (source === 'netease') {
    const offset = (pg - 1) * limit;
    const data = await fetchNcmApi('/playlist/track/all', {
      id: String(playlistId),
      limit: String(limit),
      offset: String(offset),
    });
    const songs = data?.songs;
    if (!Array.isArray(songs)) return { tracks: [], hasMore: false, page: pg };
    return {
      tracks: songs.map((it, idx) => mapNeteaseSong(it, idx, offset)),
      hasMore: songs.length >= limit,
      page: pg,
    };
  }
  if (source === 'qq') {
    const dirid = options.dirid != null ? Number(options.dirid) : 0;
    const baseIndex = (pg - 1) * limit;

    // 「我喜欢」需走收藏歌曲接口，不能用公开歌单详情
    if (dirid === 201) {
      const cred = getQQCredential();
      const euin = cred?.encryptUin;
      if (!euin) {
        return { tracks: [], hasMore: false, page: pg, error: 'QQ 登录凭证不完整，请重新登录' };
      }
      try {
        const params = new URLSearchParams({ page: String(pg), num: String(limit) });
        const data = await fetchQQJson(
          `${QQ_BASE}/user/${encodeURIComponent(euin)}/fav/songs?${params}`,
          buildQQFetchOptions(),
        );
        const songs = parseQQSonglistSongs(data);
        const tracks = songs.map((it, idx) => mapQQSongItem(it, idx, baseIndex)).filter(Boolean);
        return { tracks, hasMore: qqSonglistHasMore(data, songs, limit), page: pg };
      } catch (e) {
        console.warn('[music] QQ 我喜欢加载失败:', e.message);
        return { tracks: [], hasMore: false, page: pg, error: '加载「我喜欢」失败，请重新登录 QQ 音乐' };
      }
    }

    try {
      const params = new URLSearchParams({
        num: String(limit),
        page: String(pg),
        onlysong: 'true',
        tag: 'false',
        userinfo: 'false',
      });
      if (dirid > 0) params.set('dirid', String(dirid));
      const data = await fetchQQJson(
        `${QQ_BASE}/songlist/${playlistId}/detail?${params}`,
        buildQQFetchOptions(),
      );
      const songs = parseQQSonglistSongs(data);
      const tracks = songs.map((it, idx) => mapQQSongItem(it, idx, baseIndex)).filter(Boolean);
      return { tracks, hasMore: qqSonglistHasMore(data, songs, limit), page: pg };
    } catch (e) {
      console.warn(`[music] QQ 歌单 ${playlistId} 加载失败:`, e.message);
      const is429 = e?.status === 429 || String(e.message).includes('429');
      return {
        tracks: [],
        hasMore: false,
        page: pg,
        error: is429 ? 'QQ 音乐请求过于频繁，请稍后再试' : '歌单歌曲加载失败，请稍后重试',
      };
    }
  }
  throw new Error(`unsupported source: ${source}`);
}

export async function fetchPlaylistTracks(source, playlistId, page = 1, options = {}) {
  const pg = Math.max(1, page);
  const key = playlistTracksCacheKey(source, playlistId, pg, options);
  const ttlMs = playlistTracksTtl(options);
  const cached = getDiscoveryCache(key, ttlMs);
  if (cached) return cached;

  const result = await fetchPlaylistTracksLive(source, playlistId, pg, options);
  if (!result.error && Array.isArray(result.tracks)) {
    setDiscoveryCache(key, result, ttlMs);
    return result;
  }

  const stale = getStaleDiscoveryCache(key);
  if (stale) {
    console.warn(`[discovery-cache] ${key} 拉取失败，使用历史缓存`);
    return stale;
  }
  return result;
}

export async function searchTracks(keyword, sources = ['netease', 'qq'], page = 1) {
  const kw = keyword.trim();
  if (!kw) return { tracks: [], hasMore: false, page: 1 };
  const pg = Math.max(1, page);
  const tasks = [];
  if (sources.includes('netease')) tasks.push(searchNetease(kw, pg));
  if (sources.includes('qq')) tasks.push(searchQQ(kw, pg));
  if (sources.includes('bilibili')) tasks.push(searchBilibili(kw, pg));
  if (sources.includes('local')) tasks.push(searchLocal(kw, pg));
  const groups = await Promise.all(tasks);
  return {
    tracks: interleave(groups.map((g) => g.tracks)),
    hasMore: groups.some((g) => g.hasMore),
    page: pg,
  };
}

function interleave(groups) {
  const out = [];
  const seen = new Set();
  let i = 0;
  let added = true;
  while (added) {
    added = false;
    for (const g of groups) {
      if (i < g.length) {
        const t = g[i];
        if (!seen.has(t.uid)) {
          seen.add(t.uid);
          out.push(t);
        }
        added = true;
      }
    }
    i++;
  }
  return out;
}

export async function musicServicesHealth() {
  const checks = await Promise.allSettled([
    fetchJson(`${NCM_BASE}/search/default`),
    fetchQQRaw(`${QQ_BASE}/search/get_hotkey`),
    bilibiliHealth(),
    Promise.resolve(localLibraryHealth()),
  ]);
  return {
    ncm: checks[0].status === 'fulfilled',
    qq: checks[1].status === 'fulfilled',
    bilibili: checks[2].status === 'fulfilled' && checks[2].value?.ok,
    local: checks[3].status === 'fulfilled' && checks[3].value?.ok,
    ncmUrl: NCM_BASE,
    qqUrl: QQ_BASE,
    bilibiliUrl: checks[2].status === 'fulfilled' ? checks[2].value?.base : undefined,
    localRoot: checks[3].status === 'fulfilled' ? checks[3].value?.root : undefined,
    localCount: checks[3].status === 'fulfilled' ? checks[3].value?.count : undefined,
  };
}
