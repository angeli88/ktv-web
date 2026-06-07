import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(__dirname, 'data/cache/discovery');

/** 榜单、歌手、推荐歌单等 */
export const DISCOVERY_TTL_24H = 24 * 60 * 60 * 1000;
/** 我的歌单及其中歌曲 */
export const DISCOVERY_TTL_5H = 5 * 60 * 60 * 1000;

const DEFAULT_TTL_MS = DISCOVERY_TTL_24H;

if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

function cacheFile(key) {
  const safe = key.replace(/[^a-zA-Z0-9:_-]/g, '_');
  return path.join(CACHE_DIR, `${safe}.json`);
}

function isFresh(cachedAt, ttlMs) {
  return cachedAt && Date.now() - cachedAt < ttlMs;
}

function readCacheEntry(key) {
  const file = cacheFile(key);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    return null;
  }
}

function entryTtl(entry, fallbackTtlMs) {
  return entry?.ttlMs ?? fallbackTtlMs ?? DEFAULT_TTL_MS;
}

export function getDiscoveryCache(key, ttlMs = DEFAULT_TTL_MS) {
  const entry = readCacheEntry(key);
  if (!entry) return null;
  const effectiveTtl = entryTtl(entry, ttlMs);
  if (!isFresh(entry.cachedAt, effectiveTtl)) {
    try {
      fs.unlinkSync(cacheFile(key));
    } catch {
      /* ignore */
    }
    return null;
  }
  return entry.data;
}

/** 含已过期条目，用于 429 等失败时兜底（最长保留 7 天） */
export function getStaleDiscoveryCache(key, maxAgeMs = 7 * 24 * 60 * 60 * 1000) {
  const entry = readCacheEntry(key);
  if (!entry?.data) return null;
  if (Date.now() - entry.cachedAt > maxAgeMs) {
    try {
      fs.unlinkSync(cacheFile(key));
    } catch {
      /* ignore */
    }
    return null;
  }
  return entry.data;
}

export function setDiscoveryCache(key, data, ttlMs = DEFAULT_TTL_MS) {
  const file = cacheFile(key);
  fs.writeFileSync(
    file,
    JSON.stringify({ cachedAt: Date.now(), ttlMs, data }, null, 2),
  );
}

/**
 * 命中磁盘缓存则直接返回；过期或缺失时拉取并落盘。
 * 拉取失败时若有未过期的缓存则兜底返回。
 */
export async function getOrFetchDiscovery(key, fetcher, { isValid, force, ttlMs = DEFAULT_TTL_MS } = {}) {
  const valid = (data) => (typeof isValid === 'function' ? isValid(data) : data != null);
  const cached = !force ? getDiscoveryCache(key, ttlMs) : null;
  if (cached && valid(cached)) return cached;

  try {
    const fresh = await fetcher();
    if (valid(fresh)) {
      setDiscoveryCache(key, fresh, ttlMs);
      return fresh;
    }
    if (cached) return cached;
    return fresh;
  } catch (e) {
    if (cached) {
      console.warn(`[discovery-cache] ${key} 拉取失败，使用缓存:`, e.message);
      return cached;
    }
    throw e;
  }
}

export function discoveryCacheKey(...parts) {
  return parts.filter((p) => p != null && p !== '').join(':');
}
