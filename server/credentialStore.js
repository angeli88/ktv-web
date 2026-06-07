import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'credentials.json');

/** @type {{ netease: { cookie: string; updatedAt: number } | null; qq: Record<string, unknown> | null }} */
let cache = { netease: null, qq: null };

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
    };
    if (cache.netease?.cookie) {
      const clean = sanitizeNeteaseCookie(cache.netease.cookie);
      if (clean !== cache.netease.cookie) {
        cache.netease.cookie = clean;
        save();
      }
    }
  } catch {
    cache = { netease: null, qq: null };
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
