import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import './Settings.css';

interface LoginProfile {
  nickname?: string;
  userId?: number;
}

interface PlatformMaintenance {
  active?: boolean;
  expired?: boolean;
  refreshed?: boolean;
  expiresAt?: number | null;
  checkedAt?: number | null;
  warning?: string;
}

interface LoginStatus {
  netease: { loggedIn: boolean; expired?: boolean; profile?: LoginProfile | null };
  qq: { loggedIn: boolean; musicid?: number | null; str_musicid?: string | null };
  maintenance?: {
    lastRunAt: number | null;
    intervalMs: number;
    netease: PlatformMaintenance | null;
    qq: PlatformMaintenance | null;
  };
}

type QQLoginType = 'qq' | 'wx';
type NcmLoginMode = 'qr' | 'phone';

export function Settings() {
  const [status, setStatus] = useState<LoginStatus | null>(null);
  const [ncmMode, setNcmMode] = useState<NcmLoginMode>('qr');
  const [phone, setPhone] = useState('');
  const [countrycode, setCountrycode] = useState('86');
  const [captcha, setCaptcha] = useState('');
  const [ncmMsg, setNcmMsg] = useState('');
  const [ncmQr, setNcmQr] = useState<string | null>(null);
  const [ncmKey, setNcmKey] = useState<string | null>(null);
  const [captchaCooldown, setCaptchaCooldown] = useState(0);
  const [qqQr, setQqQr] = useState<string | null>(null);
  const [qqId, setQqId] = useState<string | null>(null);
  const [qqType, setQqType] = useState<QQLoginType>('qq');
  const [qqMsg, setQqMsg] = useState('');
  const [loading, setLoading] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const ncmTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const qqTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const cooldownTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearNcmPoll = () => {
    if (ncmTimer.current) clearInterval(ncmTimer.current);
    ncmTimer.current = null;
  };

  const clearQqPoll = () => {
    if (qqTimer.current) clearInterval(qqTimer.current);
    qqTimer.current = null;
  };

  const loadStatus = useCallback(async () => {
    const res = await fetch('/api/login/status');
    if (res.ok) setStatus(await res.json());
  }, []);

  useEffect(() => {
    loadStatus();
    return () => {
      clearNcmPoll();
      clearQqPoll();
      if (cooldownTimer.current) clearInterval(cooldownTimer.current);
    };
  }, [loadStatus]);

  const startCaptchaCooldown = (sec = 60) => {
    setCaptchaCooldown(sec);
    if (cooldownTimer.current) clearInterval(cooldownTimer.current);
    cooldownTimer.current = setInterval(() => {
      setCaptchaCooldown((v) => {
        if (v <= 1) {
          if (cooldownTimer.current) clearInterval(cooldownTimer.current);
          return 0;
        }
        return v - 1;
      });
    }, 1000);
  };

  const sendCaptcha = async () => {
    const p = phone.trim();
    if (!p) {
      setNcmMsg('请输入手机号');
      return;
    }
    setLoading('captcha');
    setNcmMsg('');
    try {
      const res = await fetch('/api/login/netease/captcha', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: p, countrycode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '发送失败');
      setNcmMsg(data.message || '验证码已发送');
      startCaptchaCooldown();
    } catch (e) {
      setNcmMsg(`失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setLoading(null);
    }
  };

  const startNcmQrLogin = async () => {
    setLoading('ncm-qr');
    clearNcmPoll();
    setNcmMsg('正在生成二维码…');
    try {
      const res = await fetch('/api/login/netease/qr');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'failed');
      setNcmKey(data.key);
      setNcmQr(data.qrimg);
      setNcmMsg('请使用网易云音乐 App 扫码');

      ncmTimer.current = setInterval(async () => {
        const check = await fetch(
          `/api/login/netease/qr/check?key=${encodeURIComponent(data.key)}`,
        );
        const s = await check.json();
        if (!check.ok) {
          setNcmMsg(`失败：${s.error || '检查状态失败'}`);
          clearNcmPoll();
          return;
        }
        setNcmMsg(s.message || '等待扫码');
        if (s.expired) clearNcmPoll();
        if (s.success) {
          clearNcmPoll();
          setNcmMsg('登录成功');
          await loadStatus();
        }
      }, 2500);
    } catch (e) {
      setNcmMsg(`失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setLoading(null);
    }
  };

  const switchNcmMode = (mode: NcmLoginMode) => {
    setNcmMode(mode);
    setNcmMsg('');
    if (mode === 'phone') {
      clearNcmPoll();
      setNcmQr(null);
      setNcmKey(null);
    }
  };

  const submitPhoneLogin = async (e: FormEvent) => {
    e.preventDefault();
    const p = phone.trim();
    const c = captcha.trim();
    if (!p || !c) {
      setNcmMsg('请输入手机号和验证码');
      return;
    }
    setLoading('login');
    setNcmMsg('');
    try {
      const res = await fetch('/api/login/netease/phone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: p, captcha: c, countrycode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '登录失败');
      setNcmMsg('登录成功');
      setCaptcha('');
      await loadStatus();
    } catch (e) {
      setNcmMsg(`失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setLoading(null);
    }
  };

  const startQQLogin = async (type: QQLoginType) => {
    setQqType(type);
    setLoading('qq');
    clearQqPoll();
    setQqMsg('正在生成二维码…');
    try {
      const res = await fetch(`/api/login/qq/qr?type=${type}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'failed');
      setQqId(data.identifier);
      setQqQr(data.qrimg);
      setQqMsg(type === 'wx' ? '请使用微信扫码' : '请使用 QQ 扫码');

      qqTimer.current = setInterval(async () => {
        const check = await fetch(
          `/api/login/qq/qr/check?type=${type}&identifier=${encodeURIComponent(data.identifier)}`,
        );
        const s = await check.json();
        setQqMsg(s.message || '等待扫码');
        if (s.expired || s.refused) clearQqPoll();
        if (s.success) {
          clearQqPoll();
          await loadStatus();
        }
      }, 2500);
    } catch (e) {
      setQqMsg(`失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setLoading(null);
    }
  };

  const logoutNetease = async () => {
    await fetch('/api/login/netease/logout', { method: 'POST' });
    clearNcmPoll();
    setNcmMsg('');
    setNcmQr(null);
    setNcmKey(null);
    setCaptcha('');
    await loadStatus();
  };

  const logoutQQ = async () => {
    await fetch('/api/login/qq/logout', { method: 'POST' });
    setQqQr(null);
    setQqId(null);
    setQqMsg('');
    await loadStatus();
  };

  const manualRefresh = async () => {
    setRefreshing(true);
    try {
      await fetch('/api/login/refresh', { method: 'POST' });
      await loadStatus();
    } finally {
      setRefreshing(false);
    }
  };

  const formatTime = (ms?: number | null) => {
    if (!ms) return '—';
    return new Date(ms).toLocaleString();
  };

  const maint = status?.maintenance;

  return (
    <div className="settings-page">
      <header className="settings-header">
        <Link to="/mobile" className="settings-back">
          ← 返回
        </Link>
        <h1>账号登录</h1>
        <p>登录后可解锁 VIP 歌曲与 QQ 原生音源</p>
      </header>

      <section className="login-card login-card-maint">
        <div className="login-card-head">
          <h2>凭证维护</h2>
          <button type="button" className="btn-outline btn-sm" disabled={refreshing} onClick={manualRefresh}>
            {refreshing ? '检查中…' : '立即检查'}
          </button>
        </div>
        <p className="login-hint">
          服务端每 {maint ? Math.round(maint.intervalMs / 60000) : 30} 分钟自动检查并刷新凭证。
          上次检查：{formatTime(maint?.lastRunAt)}
        </p>
        <ul className="maint-list">
          <li>
            网易云：
            {maint?.netease?.active ? '有效' : '无效'}
            {maint?.netease?.refreshed ? '（已刷新）' : ''}
            {maint?.netease?.expired ? '（已过期，请重新登录）' : ''}
          </li>
          <li>
            QQ 音乐：
            {maint?.qq?.active ? '有效' : '无效'}
            {maint?.qq?.refreshed ? '（已刷新）' : ''}
            {maint?.qq?.expiresAt ? `，过期时间 ${formatTime(maint.qq.expiresAt)}` : ''}
          </li>
        </ul>
      </section>

      <section className="login-card">
        <div className="login-card-head">
          <h2>网易云音乐</h2>
          <span className={`login-badge ${status?.netease.loggedIn ? 'on' : ''}`}>
            {status?.netease.expired
              ? '已过期'
              : status?.netease.loggedIn
                ? status.netease.profile?.nickname || '已登录'
                : '未登录'}
          </span>
        </div>
        {status?.netease.loggedIn ? (
          <div className="login-actions">
            <p className="login-hint">登录 Cookie 已保存，支持自动刷新</p>
            <button type="button" className="btn-outline" onClick={logoutNetease}>
              退出登录
            </button>
          </div>
        ) : (
          <>
            <div className="login-tabs">
              <button
                type="button"
                className={`login-tab ${ncmMode === 'qr' ? 'active' : ''}`}
                onClick={() => switchNcmMode('qr')}
              >
                扫码登录
              </button>
              <button
                type="button"
                className={`login-tab ${ncmMode === 'phone' ? 'active' : ''}`}
                onClick={() => switchNcmMode('phone')}
              >
                手机登录
              </button>
            </div>
            {ncmMode === 'qr' ? (
              <div className="login-qr-block">
                {ncmQr ? <img src={ncmQr} alt="网易云登录二维码" className="login-qr" /> : null}
                <p className="login-status">{ncmMsg || '点击下方按钮获取二维码'}</p>
                <div className="login-btn-row">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={loading === 'ncm-qr'}
                    onClick={startNcmQrLogin}
                  >
                    {loading === 'ncm-qr' ? '生成中…' : ncmQr ? '刷新二维码' : '获取二维码'}
                  </button>
                </div>
                {ncmKey && <p className="login-foot">会话 key: {ncmKey.slice(0, 12)}…</p>}
              </div>
            ) : (
              <form className="phone-login-form" onSubmit={submitPhoneLogin}>
                <label className="field">
                  <span>国家区号</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={countrycode}
                    onChange={(e) => setCountrycode(e.target.value)}
                    placeholder="86"
                  />
                </label>
                <label className="field">
                  <span>手机号</span>
                  <input
                    type="tel"
                    inputMode="numeric"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="请输入手机号"
                    autoComplete="tel"
                  />
                </label>
                <label className="field">
                  <span>验证码</span>
                  <div className="captcha-row">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={captcha}
                      onChange={(e) => setCaptcha(e.target.value)}
                      placeholder="短信验证码"
                      autoComplete="one-time-code"
                    />
                    <button
                      type="button"
                      className="btn-outline btn-sm"
                      disabled={loading === 'captcha' || captchaCooldown > 0}
                      onClick={sendCaptcha}
                    >
                      {captchaCooldown > 0 ? `${captchaCooldown}s` : '获取验证码'}
                    </button>
                  </div>
                </label>
                {ncmMsg && <p className="login-status">{ncmMsg}</p>}
                <button type="submit" className="btn-primary" disabled={loading === 'login'}>
                  {loading === 'login' ? '登录中…' : '登录'}
                </button>
              </form>
            )}
          </>
        )}
      </section>

      <section className="login-card">
        <div className="login-card-head">
          <h2>QQ 音乐</h2>
          <span className={`login-badge ${status?.qq.loggedIn ? 'on' : ''}`}>
            {status?.qq.loggedIn ? `已登录 (${status.qq.str_musicid || status.qq.musicid})` : '未登录'}
          </span>
        </div>
        {status?.qq.loggedIn ? (
          <div className="login-actions">
            <p className="login-hint">凭证已保存，QQ 歌曲将优先使用 QQ 音源</p>
            <button type="button" className="btn-outline" onClick={logoutQQ}>
              退出登录
            </button>
          </div>
        ) : (
          <div className="login-qr-block">
            {qqQr ? <img src={qqQr} alt="QQ音乐登录二维码" className="login-qr" /> : null}
            <p className="login-status">{qqMsg || '选择登录方式后扫码'}</p>
            <div className="login-btn-row">
              <button
                type="button"
                className={`btn-primary ${qqType === 'qq' ? '' : 'btn-ghost'}`}
                disabled={loading === 'qq'}
                onClick={() => startQQLogin('qq')}
              >
                QQ 扫码
              </button>
              <button
                type="button"
                className={`btn-primary ${qqType === 'wx' ? '' : 'btn-ghost'}`}
                disabled={loading === 'qq'}
                onClick={() => startQQLogin('wx')}
              >
                微信扫码
              </button>
            </div>
            {qqId && <p className="login-foot">会话 ID: {qqId.slice(0, 12)}…</p>}
          </div>
        )}
      </section>

      <p className="settings-note">
        网易云支持 App 扫码或手机号验证码登录，QQ 音乐使用扫码。凭证保存在本机服务端（
        <a href="https://neteasecloudmusicapienhanced.js.org/#/?id=%e7%99%bb%e5%bd%95" target="_blank" rel="noreferrer">
          文档
        </a>
        ）。
      </p>
    </div>
  );
}
