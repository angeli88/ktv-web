import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  createKtvJob,
  fetchKtvHealth,
  fetchKtvJob,
  fetchKtvJobs,
} from '../lib/ktvApi';
import type { KtvHealth, KtvJob, KtvStageStatus } from '../types';
import './Studio.css';

const LANGUAGES = [
  ['auto', '自动识别'],
  ['zh', '中文'],
  ['ja', '日语'],
  ['ko', '韩语'],
  ['en', '英语'],
] as const;

function formatDate(timestamp?: number | null) {
  if (!timestamp) return '';
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusText(status: KtvStageStatus) {
  return {
    pending: '等待',
    running: '处理中',
    completed: '完成',
    failed: '失败',
  }[status];
}

function StatusDot({ status }: { status: KtvStageStatus }) {
  return <span className={`studio-dot is-${status}`} aria-hidden />;
}

export function Studio() {
  const [searchParams] = useSearchParams();
  const [url, setUrl] = useState(() => searchParams.get('url') || '');
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [language, setLanguage] = useState('auto');
  const [lyrics, setLyrics] = useState('');
  const [showLyrics, setShowLyrics] = useState(false);
  const [job, setJob] = useState<KtvJob | null>(null);
  const [jobs, setJobs] = useState<KtvJob[]>([]);
  const [health, setHealth] = useState<KtvHealth | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pollTimer = useRef(0);
  const resultRef = useRef<HTMLElement | null>(null);

  const revealResult = () => {
    window.setTimeout(() => {
      resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const loadJobs = async () => {
    try {
      setJobs(await fetchKtvJobs());
    } catch {
      // A missing history should not block the creation form.
    }
  };

  useEffect(() => {
    void fetchKtvHealth().then(setHealth).catch(() => setHealth(null));
    void loadJobs();
  }, []);

  useEffect(() => {
    if (!job || (job.status !== 'queued' && job.status !== 'running')) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const latest = await fetchKtvJob(job.id);
        if (cancelled) return;
        setJob(latest);
        if (latest.status === 'completed' || latest.status === 'failed') {
          void loadJobs();
          return;
        }
      } catch {
        // Keep the last snapshot and retry while the pipeline is alive.
      }
      if (!cancelled) pollTimer.current = window.setTimeout(tick, 1500);
    };
    pollTimer.current = window.setTimeout(tick, 900);
    return () => {
      cancelled = true;
      window.clearTimeout(pollTimer.current);
    };
  }, [job?.id, job?.status]);

  const progress = Math.round(Math.max(0, Math.min(1, job?.progress || 0)) * 100);
  const elapsed = useMemo(() => {
    if (!job?.startedAt) return '';
    const end = job.finishedAt || Date.now();
    const seconds = Math.max(0, Math.round((end - job.startedAt) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }, [job?.startedAt, job?.finishedAt, job?.updatedAt]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!url.trim()) {
      setError('请先粘贴视频链接');
      return;
    }
    setLoading(true);
    try {
      const created = await createKtvJob({
        url,
        title,
        artist,
        lyrics,
        language,
      });
      setJob(created);
      setJobs((previous) => [created, ...previous.filter((item) => item.id !== created.id)]);
      revealResult();
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建任务失败');
    } finally {
      setLoading(false);
    }
  };

  const openJob = (item: KtvJob) => {
    window.clearTimeout(pollTimer.current);
    setJob(item);
    setError('');
    setUrl(item.url);
    setTitle(item.request?.title || '');
    setArtist(item.request?.artist || '');
    setLanguage(item.request?.language || 'auto');
    setLyrics(item.request?.lyrics || '');
    setShowLyrics(Boolean(item.request?.lyrics));
    revealResult();
  };

  return (
    <div className="studio-page">
      <header className="studio-topbar">
        <Link to="/mobile" className="studio-back">
          ← 返回点歌
        </Link>
        <div className="studio-brand">
          <strong>逐字 KTV 制作台</strong>
          <span>下载 · 分离 · 对齐 · 渲染</span>
        </div>
        <Link to="/" className="studio-link">
          大屏
        </Link>
      </header>

      <main className="studio-layout">
        <section className="studio-panel studio-form-panel">
          <div className="studio-panel-head">
            <div>
              <p className="studio-eyebrow">VIDEO TO KARAOKE</p>
              <h1>把 MV 变成可唱的 KTV</h1>
            </div>
            <span className="studio-step-badge">本地处理</span>
          </div>

          <form className="studio-form" onSubmit={submit}>
            <label className="studio-field">
              <span>视频链接</span>
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.bilibili.com/video/BV..."
                autoComplete="off"
              />
              <small>内置 B 站/BV 下载；安装 yt-dlp 后也可处理 YouTube 等链接。</small>
            </label>

            <div className="studio-grid-two">
              <label className="studio-field">
                <span>歌名（可选）</span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="自动从视频读取"
                />
              </label>
              <label className="studio-field">
                <span>歌手（可选）</span>
                <input
                  type="text"
                  value={artist}
                  onChange={(e) => setArtist(e.target.value)}
                  placeholder="用于匹配歌词"
                />
              </label>
            </div>

            <div className="studio-grid-two studio-grid-language">
              <label className="studio-field">
                <span>演唱语言</span>
                <select value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {LANGUAGES.map(([value, label]) => (
                    <option value={value} key={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className={`studio-lyrics-toggle ${showLyrics ? 'is-open' : ''}`}
                onClick={() => setShowLyrics((value) => !value)}
              >
                <span>手工歌词</span>
                <small>{showLyrics ? '收起' : '留空则优先网易云/QQ'}</small>
              </button>
            </div>

            {showLyrics && (
              <label className="studio-field">
                <span>歌词 / LRC</span>
                <textarea
                  value={lyrics}
                  onChange={(e) => setLyrics(e.target.value)}
                  placeholder={'留空时依次从 网易云音乐、QQ音乐、LRCLIB 查找。\n也可以粘贴该视频实际演唱版本的纯文本或 LRC。'}
                  rows={8}
                />
                <small>手工歌词只用于对齐，不会改写原词。</small>
              </label>
            )}

            {error && <p className="studio-error">{error}</p>}
            <button type="submit" className="studio-submit" disabled={loading}>
              {loading ? '正在创建…' : '开始生成 KTV'}
            </button>
          </form>

          {health && (
            <div className={`studio-health ${health.ok ? 'is-ok' : 'is-warn'}`}>
              <div>
                <strong>{health.ok ? '制作环境已就绪' : '制作环境需要检查'}</strong>
                <span>
                  {health.aligner === 'whisper'
                    ? `Whisper ${health.whisperModel}`
                    : 'Qwen3-ForcedAligner 0.6B'}{' '}
                  · 分离 {health.separatorModel}
                </span>
              </div>
              <div className="studio-health-checks">
                <span className={health.checks.ffmpeg ? 'ok' : 'bad'}>ffmpeg</span>
                <span className={health.checks.bilibiliBridge ? 'ok' : 'bad'}>B站解析</span>
                <span className={health.checks.pipelinePython ? 'ok' : 'bad'}>Python</span>
                <span className={health.checks.audioSeparator ? 'ok' : 'bad'}>人声分离</span>
                {health.aligner === 'whisper' ? (
                  <span className={health.checks.fasterWhisper ? 'ok' : 'bad'}>Whisper</span>
                ) : (
                  <span className={health.checks.qwenAligner ? 'ok' : 'bad'}>Qwen 对齐</span>
                )}
              </div>
              {!health.ok && health.hint && <small>{health.hint}</small>}
            </div>
          )}
        </section>

        <section className="studio-panel studio-result-panel" ref={resultRef}>
          {!job && (
            <div className="studio-empty">
              <span className="studio-empty-mark">♪</span>
              <h2>成片会出现在这里</h2>
              <p>提交后会依次完成下载、人声分离、歌词对齐和逐字渲染。</p>
              <div className="studio-flow">
                <span>01 下载</span>
                <span>02 分离</span>
                <span>03 对齐</span>
                <span>04 渲染</span>
              </div>
            </div>
          )}

          {job && (
            <>
              <div className="studio-result-head">
                <div>
                  <p className="studio-eyebrow">JOB {job.id.slice(-8).toUpperCase()}</p>
                  <h2>{job.song?.title || job.request?.title || 'KTV 制作任务'}</h2>
                  <span>
                    {job.song?.artist ||
                      job.request?.artist ||
                      (job.status === 'failed'
                        ? '任务未完成'
                        : job.status === 'completed'
                          ? '未填写歌手'
                          : '正在识别歌曲信息')}
                  </span>
                </div>
                <span className={`studio-status is-${job.status}`}>
                  {job.status === 'completed'
                    ? '已完成'
                    : job.status === 'failed'
                      ? '失败'
                      : job.stageLabel || '处理中'}
                </span>
              </div>

              <div className="studio-progress">
                <div className="studio-progress-copy">
                  <span>{job.message || '准备中…'}</span>
                  <strong>{progress}%</strong>
                </div>
                <div className="studio-progress-track">
                  <i style={{ width: `${progress}%` }} />
                </div>
                <div className="studio-progress-meta">
                  <span>{elapsed ? `已用 ${elapsed}` : '等待开始'}</span>
                  <span>
                    {job.quality?.coverage != null
                      ? `${job.lyrics?.provider ? `${job.lyrics.provider} · ` : ''}歌词匹配 ${Math.round(job.quality.coverage * 100)}%`
                      : job.lyrics?.provider
                        ? `歌词：${job.lyrics.provider}`
                        : ''}
                  </span>
                </div>
              </div>

              {job.quality?.warnings && job.quality.warnings.length > 0 && (
                <div className="studio-quality-warning">
                  <strong>对齐提示</strong>
                  <span>{job.quality.warnings.join('；')}</span>
                </div>
              )}

              <ol className="studio-stages">
                {(job.stages || []).map((stage) => (
                  <li key={stage.key} className={`is-${stage.status}`}>
                    <StatusDot status={stage.status} />
                    <div>
                      <strong>{stage.label}</strong>
                      <span>{stage.message || statusText(stage.status)}</span>
                    </div>
                    <em>{statusText(stage.status)}</em>
                  </li>
                ))}
              </ol>

              {job.status === 'failed' && (
                <div className="studio-error-box">
                  <strong>这一步没有完成</strong>
                  <p>{job.error?.message || job.message}</p>
                  <small>日志：server/data/ktv-jobs/{job.id}/pipeline.log</small>
                </div>
              )}

              {job.status === 'completed' && job.files?.video && (
                <div className="studio-output">
                  <video
                    className="studio-video"
                    controls
                    playsInline
                    preload="metadata"
                    poster={job.files.poster}
                    src={job.files.video}
                  />
                  <div className="studio-actions">
                    <a href={job.files.video} download>
                      下载 MP4
                    </a>
                    {job.files.subtitles && (
                      <a href={job.files.subtitles} download>
                        ASS 字幕
                      </a>
                    )}
                    {job.files.cues && (
                      <a href={job.files.cues} download>
                        时间轴 JSON
                      </a>
                    )}
                    {job.files.lyrics && (
                      <a href={job.files.lyrics} download>
                        歌词 TXT
                      </a>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        <section className="studio-panel studio-history-panel">
          <div className="studio-panel-head">
            <div>
              <p className="studio-eyebrow">RECENT JOBS</p>
              <h2>最近制作</h2>
            </div>
            <button type="button" className="studio-refresh" onClick={() => void loadJobs()}>
              刷新
            </button>
          </div>
          {jobs.length === 0 ? (
            <p className="studio-history-empty">还没有制作记录</p>
          ) : (
            <ul className="studio-history-list">
              {jobs.map((item) => (
                <li key={item.id}>
                  <button type="button" onClick={() => openJob(item)}>
                    <span className={`studio-history-status is-${item.status}`} />
                    <span className="studio-history-copy">
                      <strong>{item.song?.title || item.request?.title || item.url}</strong>
                      <small>
                        {formatDate(item.createdAt)} · {item.stageLabel || item.status}
                      </small>
                    </span>
                    <span className="studio-history-arrow">→</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
