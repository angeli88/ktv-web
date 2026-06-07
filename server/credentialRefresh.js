import {
  getNeteaseCookie,
  getQQCredential,
  setNeteaseCookie,
  setQQCredential,
} from './credentialStore.js';
import {
  buildNcmUrl,
  buildQQFetchOptions,
  persistQQCredential,
} from './loginBridge.js';

const NCM_BASE = (process.env.NCM_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const QQ_BASE = (process.env.QQ_API_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const CHECK_INTERVAL_MS = Number(process.env.CREDENTIAL_CHECK_INTERVAL_MS) || 30 * 60 * 1000;
const TIMEOUT_MS = 25000;

/** @type {{ running: boolean; lastRunAt: number | null; netease: object | null; qq: object | null }} */
const state = {
  running: false,
  lastRunAt: null,
  netease: null,
  qq: null,
};

let timer = null;

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function ts() {
  return Date.now();
}

async function neteaseAccount(cookie) {
  const res = await fetch(`${NCM_BASE}/login/status?timestamp=${ts()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cookie }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json();
  const code = data?.data?.code ?? data?.code;
  const account = data?.data?.account ?? data?.account;
  if (code === 200 && account) {
    return { valid: true, profile: { nickname: account.nickname || account.userName, userId: account.id } };
  }
  return { valid: false };
}

async function tryNeteaseRefresh(cookie) {
  try {
    const data = await fetchJson(buildNcmUrl('/login/refresh'));
    const newCookie = data?.cookie || data?.body?.cookie;
    if (newCookie) {
      setNeteaseCookie(newCookie);
      return { ok: true, cookie: newCookie };
    }
  } catch {
    /* QR 登录 cookie 通常不支持 refresh */
  }
  return { ok: false };
}

/** 检查网易云会话，必要时尝试 refresh */
export async function checkAndRefreshNetease() {
  const cookie = getNeteaseCookie();
  if (!cookie) {
    state.netease = { active: false, reason: 'not_logged_in' };
    return state.netease;
  }

  try {
    let account = await neteaseAccount(cookie);
    if (account.valid) {
      state.netease = {
        active: true,
        profile: account.profile,
        checkedAt: ts(),
      };
      return state.netease;
    }

    const refreshed = await tryNeteaseRefresh(cookie);
    if (refreshed.ok) {
      account = await neteaseAccount(refreshed.cookie);
      if (account.valid) {
        state.netease = {
          active: true,
          profile: account.profile,
          refreshed: true,
          checkedAt: ts(),
        };
        return state.netease;
      }
    }

    setNeteaseCookie('');
    state.netease = { active: false, expired: true, checkedAt: ts() };
    return state.netease;
  } catch (e) {
    state.netease = { active: true, warning: String(e), checkedAt: ts() };
    return state.netease;
  }
}

function qqExpiresAtSec(cred) {
  const created = cred.musickey_create_time || cred.musickeyCreateTime || 0;
  const ttl = cred.key_expires_in || cred.keyExpiresIn || 0;
  if (!created || !ttl) return null;
  return created + ttl;
}

function qqNeedsRefresh(cred) {
  const expiresAt = qqExpiresAtSec(cred);
  if (!expiresAt) return false;
  const remainingSec = expiresAt - Math.floor(Date.now() / 1000);
  return remainingSec <= 3600;
}

/** 检查 QQ 凭证，过期或即将过期时刷新 */
export async function checkAndRefreshQQ() {
  const cred = getQQCredential();
  if (!cred?.musicid || !cred?.musickey) {
    state.qq = { active: false, reason: 'not_logged_in' };
    return state.qq;
  }

  const opts = buildQQFetchOptions();
  const expiresAt = qqExpiresAtSec(cred);

  try {
    let expired = qqNeedsRefresh(cred);
    if (!expired) {
      const check = await fetchJson(`${QQ_BASE}/login/check_expired`, opts);
      expired = check?.data === true;
    }

    if (!expired) {
      state.qq = {
        active: true,
        musicid: cred.musicid,
        expiresAt: expiresAt ? expiresAt * 1000 : null,
        checkedAt: ts(),
      };
      return state.qq;
    }

    const refreshed = await fetchJson(`${QQ_BASE}/login/refresh_credential`, opts);
    if (refreshed?.code !== 0 || !refreshed?.data?.musickey) {
      state.qq = { active: false, expired: true, checkedAt: ts() };
      return state.qq;
    }

    const next = {
      ...refreshed.data,
      updatedAt: Date.now(),
      refreshedAt: Date.now(),
    };
    setQQCredential(next);
    await persistQQCredential(next).catch(() => {});

    state.qq = {
      active: true,
      musicid: next.musicid,
      refreshed: true,
      expiresAt: qqExpiresAtSec(next) ? qqExpiresAtSec(next) * 1000 : null,
      checkedAt: ts(),
    };
    return state.qq;
  } catch (e) {
    state.qq = {
      active: true,
      musicid: cred.musicid,
      warning: String(e),
      expiresAt: expiresAt ? expiresAt * 1000 : null,
      checkedAt: ts(),
    };
    return state.qq;
  }
}

export async function runCredentialMaintenance() {
  if (state.running) return getMaintenanceStatus();
  state.running = true;
  try {
    const [netease, qq] = await Promise.all([checkAndRefreshNetease(), checkAndRefreshQQ()]);
    state.lastRunAt = ts();
    return { netease, qq, lastRunAt: state.lastRunAt };
  } finally {
    state.running = false;
  }
}

export function getMaintenanceStatus() {
  return {
    lastRunAt: state.lastRunAt,
    intervalMs: CHECK_INTERVAL_MS,
    netease: state.netease,
    qq: state.qq,
  };
}

export async function syncQQCredentialOnStartup() {
  const cred = getQQCredential();
  if (!cred?.musicid || !cred?.musickey) return;
  try {
    await persistQQCredential(cred);
    console.log(`[credential] QQ 凭证已同步到 SQLite (musicid: ${cred.musicid})`);
  } catch (e) {
    console.warn('[credential] QQ SQLite 同步失败:', e.message);
  }
}

export function startCredentialMaintenance() {
  if (timer) return;
  syncQQCredentialOnStartup()
    .then(() => runCredentialMaintenance())
    .catch((e) => console.warn('[credential] initial check failed:', e.message));
  timer = setInterval(() => {
    runCredentialMaintenance().catch((e) => console.warn('[credential] scheduled check failed:', e.message));
  }, CHECK_INTERVAL_MS);
  console.log(`[credential] 定时检查已启动，间隔 ${Math.round(CHECK_INTERVAL_MS / 60000)} 分钟`);
}

export function stopCredentialMaintenance() {
  if (timer) clearInterval(timer);
  timer = null;
}
