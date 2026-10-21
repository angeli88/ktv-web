import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'credentials.json');

/** @type {{
 *   netease: { cookie: string; updatedAt: number } | null;
 *   qq: Record<string, unknown> | null;
 *   bilibili: Record<string, unknown> | null;
 * }} */
let cache = { netease: null, qq: null, bilibili: null };

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

const COOKIE_ATTRS = new Set(['max-age', 'expires', 'path', 'domain', 'secure', 'httponly', 'samesite']);

/** 去掉 Set-Cookie 属性，只保留 name=value */
export function sanitizeNeteaseCookie(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const jar = new Map();
  for (const part of raw.split(';')) {
    const segment = part.trim();
    if (!segment) continue;
    const eq = segment.indexOf('=');
    if (eq <= 0) continue;
    const name = segment.slice(0, eq).trim();
    const value = segment.slice(eq + 1).trim();
    if (!name || COOKIE_ATTRS.has(name.toLowerCase())) continue;
    jar.set(name, value);
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function load() {
  ensureDir();
  if (!fs.existsSync(STORE_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    cache = {
      netease: raw.netease || null,
      qq: raw.qq || null,
      bilibili: raw.bilibili || null,
    };
    if (cache.netease?.cookie) {
      const clean = sanitizeNeteaseCookie(cache.netease.cookie);
      if (clean !== cache.netease.cookie) {
        cache.netease.cookie = clean;
        save();
      }
    }
  } catch {
    cache = { netease: null, qq: null, bilibili: null };
  }
}

function save() {
  ensureDir();
  fs.writeFileSync(STORE_FILE, JSON.stringify(cache, null, 2), 'utf8');
}

load();

export function getNeteaseCookie() {
  return cache.netease?.cookie || '';
}

export function setNeteaseCookie(cookie, meta = {}) {
  const clean = sanitizeNeteaseCookie(cookie);
  cache.netease = clean ? { cookie: clean, updatedAt: Date.now(), ...meta } : null;
  save();
}

export function getQQCredential() {
  return cache.qq;
}

export function setQQCredential(credential) {
  if (!credential) {
    cache.qq = null;
  } else {
    cache.qq = {
      ...credential,
      str_musicid: String(credential.str_musicid || credential.musicid || ''),
      musickeyCreateTime: credential.musickeyCreateTime ?? credential.musickey_create_time ?? 0,
      keyExpiresIn: credential.keyExpiresIn ?? credential.key_expires_in ?? 259200,
      updatedAt: Date.now(),
    };
  }
  save();
}

export function getBilibiliCredential() {
  return cache.bilibili;
}

const BILI_SIDECAR_FILE = path.join(DATA_DIR, 'bilibili_credential.json');

function syncBilibiliSidecar(credential) {
  try {
    if (!credential) {
      if (fs.existsSync(BILI_SIDECAR_FILE)) fs.unlinkSync(BILI_SIDECAR_FILE);
      return;
    }
    const payload = {
      sessdata: credential.sessdata || '',
      bili_jct: credential.bili_jct || '',
      buvid3: credential.buvid3 || '',
      buvid4: credential.buvid4 || '',
      dedeuserid: credential.dedeuserid || '',
      ac_time_value: credential.ac_time_value || '',
      saved_at: credential.saved_at || Math.floor(Date.now() / 1000),
    };
    ensureDir();
    fs.writeFileSync(BILI_SIDECAR_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Sidecar sync is best-effort; Node store remains source for Express.
  }
}

export function setBilibiliCredential(credential) {
  if (!credential) {
    cache.bilibili = null;
  } else {
    cache.bilibili = {
      ...credential,
      sessdata: credential.sessdata || credential.SESSDATA || '',
      bili_jct: credential.bili_jct || '',
      buvid3: credential.buvid3 || '',
      buvid4: credential.buvid4 || '',
      dedeuserid: credential.dedeuserid || credential.DedeUserID || '',
      ac_time_value: credential.ac_time_value || '',
      updatedAt: Date.now(),
      saved_at: credential.saved_at || Math.floor(Date.now() / 1000),
    };
  }
  save();
  syncBilibiliSidecar(cache.bilibili);
}

export function getLoginSnapshot() {
  return {
    netease: {
      loggedIn: Boolean(cache.netease?.cookie),
      updatedAt: cache.netease?.updatedAt || null,
    },
    qq: {
      loggedIn: Boolean(cache.qq?.musicid && cache.qq?.musickey),
      musicid: cache.qq?.musicid || null,
      updatedAt: cache.qq?.updatedAt || null,
    },
    bilibili: {
      loggedIn: Boolean(cache.bilibili?.sessdata),
      mid: cache.bilibili?.dedeuserid || null,
      updatedAt: cache.bilibili?.updatedAt || null,
    },
  };
}

export function qqCredentialToCookie(credential) {
  if (!credential) return '';
  const fields = [
    ['musicid', credential.musicid],
    ['musickey', credential.musickey],
    ['str_musicid', credential.str_musicid || credential.musicid],
    ['openid', credential.openid],
    ['refresh_token', credential.refresh_token],
    ['access_token', credential.access_token],
    ['expired_at', credential.expired_at],
    ['unionid', credential.unionid],
    ['refresh_key', credential.refresh_key],
  ];
  return fields
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}
