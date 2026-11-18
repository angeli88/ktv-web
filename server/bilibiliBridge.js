import path from 'path';
import { fileURLToPath } from 'url';
import {
  getBilibiliCredential,
  setBilibiliCredential,
} from './credentialStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BILI_BASE = (process.env.BILI_API_URL || 'http://127.0.0.1:8091').replace(/\/$/, '');
const TIMEOUT_MS = 30000;

async function parseEnvelope(res, label = 'Bilibili API') {
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${label} 响应不是 JSON: ${text.slice(0, 120)}`);
  }
  if (!json?.ok) {
    const msg = json?.error?.message || json?.error?.code || `${label} 失败`;
    const err = new Error(msg);
    err.code = json?.error?.code;
    throw err;
  }
  return json.data;
}

async function biliFetch(pathname, options = {}) {
  const url = `${BILI_BASE}${pathname}`;
  let res;
  try {
    res = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(options.timeoutMs || TIMEOUT_MS),
    });
  } catch (e) {
    const msg = String(e?.cause?.code || e?.message || e);
    if (msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
      throw new Error(`Bilibili API (${BILI_BASE}) 未就绪，请先启动 npm run services:bili`);
    }
    throw e;
  }
  return parseEnvelope(res, url);
}

export async function bilibiliHealth() {
  try {
    await biliFetch('/health');
    return { ok: true, base: BILI_BASE };
  } catch (e) {
    return { ok: false, base: BILI_BASE, error: String(e?.message || e) };
  }
}

export async function bilibiliQrStart() {
  const data = await biliFetch('/login/qr/start', { method: 'POST' });
  return {
    key: data.auth_code,
    authCode: data.auth_code,
    url: data.url,
    qrcode: data.qrcode,
    expiresIn: data.expires_in || 180,
  };
}

export async function bilibiliQrCheck(authCode) {
  const qs = new URLSearchParams({ auth_code: String(authCode || '') });
  const data = await biliFetch(`/login/qr/poll?${qs}`);
  if (data.status === 'confirmed' && data.credential) {
    setBilibiliCredential(data.credential);
  }
  return {
    status: data.status,
    code: data.code,
    message: data.message,
    profile: data.profile || null,
    loggedIn: data.status === 'confirmed',
  };
}

export async function getBilibiliLoginStatus() {
  const snap = getBilibiliCredential();
  try {
    const data = await biliFetch('/login/status');
    return {
      loggedIn: Boolean(data.loggedIn),
      expired: Boolean(data.expired),
      profile: data.profile || null,
      updatedAt: snap?.saved_at ? snap.saved_at * 1000 : snap?.updatedAt || null,
    };
  } catch (e) {
    return {
      loggedIn: Boolean(snap?.sessdata),
      expired: false,
      profile: null,
      warning: String(e?.message || e),
      updatedAt: snap?.saved_at ? snap.saved_at * 1000 : null,
    };
  }
}

export async function logoutBilibili() {
  try {
    await biliFetch('/login/logout', { method: 'POST' });
  } catch {
    // local clear still wins
  }
  setBilibiliCredential(null);
  return { ok: true };
}

export async function loginBilibiliByCookie(cookie) {
  const data = await biliFetch('/login/cookie', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cookie }),
  });
  if (data?.credential) setBilibiliCredential(data.credential);
  return data;
}

export async function searchBilibili(keyword, page = 1) {
  const qs = new URLSearchParams({
    q: keyword,
    page: String(Math.max(1, page)),
  });
  const data = await biliFetch(`/search/video?${qs}`);
  return {
    tracks: Array.isArray(data?.tracks) ? data.tracks : [],
    hasMore: Boolean(data?.hasMore),
    page: data?.page || page,
  };
}

export async function fetchBilibiliHot(limit = 20) {
  const qs = new URLSearchParams({ limit: String(limit) });
  return biliFetch(`/search/hot?${qs}`);
}

export async function fetchBilibiliFavorites() {
  const data = await biliFetch('/favorites');
  return { favorites: Array.isArray(data?.favorites) ? data.favorites : [] };
}

export async function fetchBilibiliFavoriteTracks(mediaId, page = 1) {
  const qs = new URLSearchParams({ page: String(Math.max(1, page)) });
  const data = await biliFetch(`/favorites/${encodeURIComponent(mediaId)}/tracks?${qs}`);
  return {
    tracks: Array.isArray(data?.tracks) ? data.tracks : [],
    hasMore: Boolean(data?.hasMore),
    page: data?.page || page,
  };
}

export async function fetchBilibiliDetails(track) {
  const data = await biliFetch('/video/details', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track }),
  });
  return data;
}

export async function downloadBilibili(bvid, options = {}) {
  const body = {
    bvid,
    mode: options.mode || 'audio',
    qn: options.qn || 80,
    out_dir: options.outDir || path.join(__dirname, 'data/bilibili'),
  };
  return biliFetch('/video/download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    timeoutMs: 180000,
  });
}

export function mapBilibiliQueueFields(track = {}) {
  return {
    bvid: track.bvid || (String(track.uid || '').startsWith('bilibili-') ? String(track.uid).slice(10) : undefined),
    mediaType: track.mediaType || 'video',
  };
}
