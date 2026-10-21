import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getLoginSnapshot,
  getNeteaseCookie,
  getQQCredential,
  qqCredentialToCookie,
  setNeteaseCookie,
  setQQCredential,
} from './credentialStore.js';
import {
  bilibiliQrCheck,
  bilibiliQrStart,
  getBilibiliLoginStatus,
  loginBilibiliByCookie,
  logoutBilibili,
} from './bilibiliBridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NCM_BASE = (process.env.NCM_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const QQ_BASE = (process.env.QQ_API_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const QQ_PROJECT = path.resolve(__dirname, '../services/QQMusicApi');
const TIMEOUT_MS = 25000;
const QQ_QR_TIMEOUT_MS = 60000;

async function parseJsonResponse(res, label = 'API') {
  const text = await res.text();
  const trimmed = text.trim();
  if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) {
    throw new Error(`${label} 返回了 HTML 而非 JSON，请确认音乐 API 服务已启动且 KTV 后端已重启`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} 响应解析失败: ${trimmed.slice(0, 120)}`);
  }
}

async function fetchJson(url, options = {}, timeoutMs = TIMEOUT_MS) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await parseJsonResponse(res, url);
  if (!res.ok) {
    throw new Error(data?.message || data?.msg || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

async function fetchNcm(path, body) {
  const url = `${NCM_BASE}${path}?timestamp=${ts()}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw ncmFetchError(e);
  }
  const data = await parseJsonResponse(res, '网易云 API');
  if (data?.code !== 200 && data?.code !== 803) {
    throw new Error(data?.message || data?.msg || '网易云 API 请求失败');
  }
  return data;
}

function ncmFetchError(e) {
  const msg = String(e?.cause?.code || e?.message || e);
  if (msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
    return new Error(`网易云 API (${NCM_BASE}) 未就绪，请确认 npm run dev:all 中 ncm 服务已启动`);
  }
  return e;
}

async function fetchNcmGet(path, params = {}) {
  const qs = new URLSearchParams({ timestamp: String(ts()), ...params });
  const url = `${NCM_BASE}${path}?${qs}`;
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw ncmFetchError(e);
  }
  const data = await parseJsonResponse(res, '网易云 API');
  if (data?.code !== 200 && data?.code !== 800 && data?.code !== 801 && data?.code !== 802 && data?.code !== 803) {
    throw new Error(data?.message || data?.msg || '网易云 API 请求失败');
  }
  return data;
}

function ts() {
  return Date.now();
}

/** 网易云：生成扫码登录二维码 */
export async function neteaseQrStart() {
  const keyData = await fetchNcmGet('/login/qr/key');
  const unikey = keyData?.data?.unikey || keyData?.unikey;
  if (!unikey) throw new Error('获取二维码 key 失败');

  const qrData = await fetchNcmGet('/login/qr/create', {
    key: unikey,
    platform: 'web',
    qrimg: 'true',
    ua: 'pc',
  });
  const qrimg = qrData?.data?.qrimg;
  if (!qrimg) throw new Error('二维码生成失败');
  return { key: unikey, qrimg };
}

/** 网易云：轮询扫码状态 */
export async function neteaseQrCheck(key) {
  const data = await fetchNcmGet('/login/qr/check', { key, ua: 'pc' });
  const code = data?.code;
  const status = {
    code,
    expired: code === 800,
    scanned: code === 801,
    confirming: code === 802,
    success: code === 803,
    waiting: code === 801 || code === 802,
    message: ncmQrStatusMessage(code),
  };
  if (code === 803) {
    const cookie = data?.cookie || data?.body?.cookie;
    if (!cookie) throw new Error('登录成功但未获取到 Cookie');
    setNeteaseCookie(cookie, { loginMethod: 'qr' });
    status.profile = await neteaseProfile(cookie).catch(() => null);
  }
  return status;
}

function ncmQrStatusMessage(code) {
  switch (code) {
    case 800:
      return '二维码已过期，请重新获取';
    case 801:
      return '已扫码，请在手机上确认';
    case 802:
      return '登录中…';
    case 803:
      return '登录成功';
    default:
      return '请使用网易云音乐 App 扫码';
  }
}

/** 网易云：发送手机验证码 */
export async function neteaseSendCaptcha(phone, countrycode = '86') {
  const data = await fetchNcm('/captcha/sent', {
    phone: String(phone),
    ctcode: String(countrycode),
  });
  return { ok: true, message: data.message || '验证码已发送，请查收短信' };
}

/** 网易云：手机号 + 验证码登录 */
export async function neteasePhoneLogin(phone, captcha, countrycode = '86') {
  const data = await fetchNcm('/login/cellphone', {
    phone: String(phone),
    captcha: String(captcha),
    countrycode: String(countrycode),
  });
  const cookie = data?.cookie || data?.body?.cookie;
  if (!cookie) throw new Error('登录失败，未获取到 Cookie');
  setNeteaseCookie(cookie, { phone: String(phone), countrycode: String(countrycode) });
  const profile = await neteaseProfile(cookie).catch(() => null);
  return { ok: true, profile };
}

async function neteaseProfile(cookie) {
  const res = await fetch(`${NCM_BASE}/login/status?timestamp=${ts()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cookie }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json();
  const account = data?.data?.account || data?.account;
  return account
    ? { nickname: account.nickname || account.userName, userId: account.id }
    : null;
}

export async function getNeteaseLoginStatus() {
  const cookie = getNeteaseCookie();
  if (!cookie) return { loggedIn: false };
  const profile = await neteaseProfile(cookie).catch(() => null);
  if (!profile) return { loggedIn: false, expired: true };
  return { loggedIn: true, profile };
}

export async function logoutNetease() {
  setNeteaseCookie('');
  return { ok: true };
}

/** QQ 音乐：获取二维码（qq / wx） */
export async function qqQrStart(loginType = 'qq') {
  let data;
  try {
    data = await fetchJson(`${QQ_BASE}/login/qrcode/${loginType}`, {}, QQ_QR_TIMEOUT_MS);
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes('proxy') || msg.includes('7897') || msg.includes('Proxy')) {
      throw new Error('QQ 音乐 API 代理连接失败，请关闭失效的系统代理或重启 npm run dev:all');
    }
    if (msg.includes('timeout') || msg.includes('Timeout')) {
      throw new Error('QQ 音乐 API 响应超时，请确认 8080 端口服务正常且网络可访问腾讯服务器');
    }
    if (msg.includes('Internal Server Error')) {
      throw new Error('QQ 音乐 API 内部错误，多为代理配置问题，请重启 dev:all 并确保未使用失效代理');
    }
    throw e;
  }
  if (data?.code !== 0 || !data?.data) throw new Error(data?.msg || 'QQ 二维码生成失败');
  return {
    loginType,
    identifier: data.data.identifier,
    qrimg: data.data.img,
    mimetype: data.data.mimetype,
  };
}

/** QQ 音乐：轮询扫码状态 */
export async function qqQrCheck(loginType, identifier) {
  const data = await fetchJson(
    `${QQ_BASE}/login/qrcode/${loginType}/status?identifier=${encodeURIComponent(identifier)}`,
  );
  if (data?.code !== 0 || !data?.data) {
    throw new Error(data?.msg || 'qq qr check failed');
  }
  const payload = data.data;
  const status = {
    event: payload.event,
    done: payload.done,
    waiting: payload.event === 1,
    scanned: payload.event === 2,
    success: payload.event === 0,
    expired: payload.event === 3,
    refused: payload.event === 4,
    message: qqStatusMessage(payload.event),
  };
  if (payload.event === 0 && payload.credential) {
    const cred = { ...payload.credential, updatedAt: Date.now() };
    setQQCredential(cred);
    await persistQQCredential(cred).catch(() => {});
    status.credential = { musicid: cred.musicid, str_musicid: cred.str_musicid };
  }
  return status;
}

function qqStatusMessage(event) {
  switch (event) {
    case 0:
      return '登录成功';
    case 1:
      return '请使用 QQ / 微信扫码';
    case 2:
      return '已扫码，请在手机上确认';
    case 3:
      return '二维码已超时';
    case 4:
      return '登录被拒绝';
    default:
      return '等待扫码';
  }
}

export function normalizeQQCredential(credential) {
  if (!credential) return null;
  return {
    openid: credential.openid || '',
    refresh_token: credential.refresh_token || credential.refreshToken || '',
    access_token: credential.access_token || credential.accessToken || '',
    expired_at: credential.expired_at ?? credential.expiredAt ?? 0,
    musicid: credential.musicid,
    musickey: credential.musickey,
    unionid: credential.unionid || '',
    str_musicid: String(credential.str_musicid || credential.musicid || ''),
    refresh_key: credential.refresh_key || credential.refreshKey || '',
    musickeyCreateTime: credential.musickeyCreateTime ?? credential.musickey_create_time ?? 0,
    keyExpiresIn: credential.keyExpiresIn ?? credential.key_expires_in ?? 259200,
    loginType: credential.loginType ?? credential.login_type ?? 0,
    encryptUin: credential.encryptUin || credential.encrypt_uin || '',
    first_login: credential.first_login ?? credential.firstLogin ?? 0,
    bindAccountType: credential.bindAccountType ?? credential.bind_account_type ?? 0,
    needRefreshKeyIn: credential.needRefreshKeyIn ?? credential.need_refresh_key_in ?? 0,
    updatedAt: credential.updatedAt || Date.now(),
  };
}

/** Docker 内通过 Cookie 传凭证，无需写入 qq-api 的 SQLite */
function shouldSkipQQSqliteSync() {
  return (
    process.env.SKIP_QQ_SQLITE_SYNC === '1'
    || process.env.QQ_PYTHON === 'python3'
    || !QQ_PROJECT.includes('services/QQMusicApi')
  );
}

export function persistQQCredential(credential) {
  if (shouldSkipQQSqliteSync()) return Promise.resolve();
  const normalized = normalizeQQCredential(credential);
  const json = JSON.stringify(normalized);
  const script = `import json,sys; from web.src.core.credential_store import CredentialStore; from qqmusic_api import Credential; c=Credential.model_validate(json.loads(sys.argv[1])); s=CredentialStore('web/data/credentials.sqlite3'); s.initialize(); s.update(c)`;
  return new Promise((resolve, reject) => {
    const child = spawn('uv', ['run', 'python', '-c', script, json], {
      cwd: QQ_PROJECT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    child.stderr.on('data', (c) => {
      err += c;
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err || `persist failed (${code})`))));
  });
}

export async function getQQLoginStatus() {
  const cred = getQQCredential();
  if (!cred?.musicid) return { loggedIn: false };
  return { loggedIn: true, musicid: cred.musicid, str_musicid: cred.str_musicid };
}

export async function logoutQQ() {
  setQQCredential(null);
  return { ok: true };
}

export async function getFullLoginStatus() {
  const snap = getLoginSnapshot();
  const [netease, qq, bilibili] = await Promise.all([
    getNeteaseLoginStatus(),
    getQQLoginStatus(),
    getBilibiliLoginStatus(),
  ]);
  return {
    ...snap,
    netease: { ...snap.netease, ...netease },
    qq: { ...snap.qq, ...qq },
    bilibili: { ...snap.bilibili, ...bilibili },
  };
}

export async function bilibiliQrLoginStart() {
  return bilibiliQrStart();
}

export async function bilibiliQrLoginCheck(authCode) {
  return bilibiliQrCheck(authCode);
}

export async function bilibiliLogout() {
  return logoutBilibili();
}

export async function bilibiliCookieLogin(cookie) {
  return loginBilibiliByCookie(cookie);
}

export function buildNcmUrl(path, extraParams = {}) {
  const cookie = getNeteaseCookie();
  const params = new URLSearchParams({ timestamp: String(ts()), ...extraParams });
  if (cookie) params.set('cookie', cookie);
  return `${NCM_BASE}${path}?${params}`;
}

/** POST 调用网易云 API（Cookie 放 body，避免 URL 过长） */
export async function fetchNcmApi(path, params = {}, timeoutMs = TIMEOUT_MS) {
  const url = `${NCM_BASE}${path}?timestamp=${ts()}`;
  const cookie = getNeteaseCookie();
  const body = { ...params };
  if (cookie) body.cookie = cookie;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw ncmFetchError(e);
  }
  const data = await parseJsonResponse(res, '网易云 API');
  return data;
}

export function buildQQFetchOptions(extraHeaders = {}) {
  const cookie = qqCredentialToCookie(getQQCredential());
  if (!cookie) return { headers: extraHeaders };
  return { headers: { ...extraHeaders, Cookie: cookie } };
}
