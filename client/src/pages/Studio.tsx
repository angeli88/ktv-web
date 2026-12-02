import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  createKtvJob,
  deleteKtvJob,
  fetchKtvLyric,
  fetchKtvHealth,
  fetchKtvJob,
  fetchKtvJobs,
  publishKtvJob,
  searchKtvLyrics,
} from '../lib/ktvApi';
import { fetchLocalTracks } from '../lib/musicApi';
import type {
  KtvHealth,
  KtvJob,
  KtvLyricCandidate,
  KtvSelectedLyric,
  KtvStageStatus,
  SearchTrack,
} from '../types';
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

function formatDuration(seconds?: number | null) {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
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
  const [sourceKind, setSourceKind] = useState<'url' | 'local'>('url');
  const [url, setUrl] = useState(() => searchParams.get('url') || '');
  const [localQuery, setLocalQuery] = useState('');
  const [localTracks, setLocalTracks] = useState<SearchTrack[]>([]);
  const [localTotal, setLocalTotal] = useState<number | null>(null);
  const [localLoading, setLocalLoading] = useState(false);
  const [localError, setLocalError] = useState('');
  const [selectedLocal, setSelectedLocal] = useState<SearchTrack | null>(null);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [language, setLanguage] = useState('auto');
  const [autoPublish, setAutoPublish] = useState(false);
  const [lyrics, setLyrics] = useState('');
  const [showLyrics, setShowLyrics] = useState(false);
  const [lyricKeyword, setLyricKeyword] = useState('');
  const [lyricCandidates, setLyricCandidates] = useState<KtvLyricCandidate[]>([]);
  const [lyricErrors, setLyricErrors] = useState<string[]>([]);
  const [lyricSearching, setLyricSearching] = useState(false);
  const [lyricLoadingKey, setLyricLoadingKey] = useState('');
  const [selectedLyric, setSelectedLyric] = useState<{
    candidate: KtvLyricCandidate;
    lyric: KtvSelectedLyric;
  } | null>(null);
  const [lyricNotice, setLyricNotice] = useState('');
  const [job, setJob] = useState<KtvJob | null>(null);
  const [jobs, setJobs] = useState<KtvJob[]>([]);
  const [health, setHealth] = useState<KtvHealth | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [action, setAction] = useState<{ id: string; kind: 'publish' | 'delete' } | null>(null);
  const [historyNote, setHistoryNote] = useState('');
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
    if (sourceKind !== 'local') return;
    let cancelled = false;
    setLocalLoading(true);
    setLocalError('');
    const timer = window.setTimeout(async () => {
      try {
        const result = await fetchLocalTracks(1, localQuery);
        if (cancelled) return;
        setLocalTracks(result.tracks);
        setLocalTotal(result.total ?? null);
        if (result.error) setLocalError(result.error);
      } catch (e) {
        if (!cancelled) {
          setLocalError(e instanceof Error ? e.message : '加载本地曲库失败');
        }
      } finally {
        if (!cancelled) setLocalLoading(false);
      }
    }, localQuery.trim() ? 220 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sourceKind, localQuery]);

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
  const selectedLyricOriginal = selectedLyric
    ? selectedLyric.lyric.raw?.trim() || selectedLyric.lyric.lines.join('\n').trim()
    : '';
  const selectedLyricEdited = Boolean(
    selectedLyric && lyrics.trim() !== selectedLyricOriginal,
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (sourceKind === 'url' && !url.trim()) {
      setError('请先粘贴视频链接');
      return;
    }
    if (sourceKind === 'local' && !selectedLocal?.localId) {
      setError('请先从本地曲库选择一个视频');
      return;
    }
    setLoading(true);
    try {
      const created = await createKtvJob(
        sourceKind === 'local'
          ? {
              source: 'local',
              localId: selectedLocal?.localId,
              title,
              artist,
              lyrics,
              language,
              autoPublish,
            }
          : {
              source: 'url',
              url,
              title,
              artist,
              lyrics,
              language,
              autoPublish,
            },
      );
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
    const isLocal = item.sourceKind === 'local' || item.sourceLocalId != null;
    setSourceKind(isLocal ? 'local' : 'url');
    if (isLocal) {
      setSelectedLocal({
        uid: `local-${item.sourceLocalId}`,
        source: 'local',
        localId: item.sourceLocalId || undefined,
        localName: item.sourceName || undefined,
        title: item.request?.title || item.song?.title || '',
        artist: item.request?.artist || item.song?.artist || '',
      });
      setLocalQuery(item.sourceName || '');
    } else {
      setSelectedLocal(null);
      setUrl(item.url);
    }
    setTitle(item.request?.title || '');
    setArtist(item.request?.artist || '');
    setLanguage(item.request?.language || 'auto');
    setLyrics(item.request?.lyrics || '');
    setShowLyrics(Boolean(item.request?.lyrics));
    setLyricKeyword(
      [item.request?.title, item.request?.artist].filter(Boolean).join(' '),
    );
    setLyricCandidates([]);
    setLyricErrors([]);
    setLyricNotice('');
    setSelectedLyric(null);
    revealResult();
  };

  const toggleLyricsPanel = () => {
    const next = !showLyrics;
    setShowLyrics(next);
    if (next && !lyricKeyword.trim()) {
      setLyricKeyword([title, artist].filter(Boolean).join(' '));
    }
  };

  const searchLyrics = async () => {
    const query = lyricKeyword.trim() || [title, artist].filter(Boolean).join(' ');
    if (!query) {
      setLyricErrors(['请先填写歌名、歌手或搜索关键词']);
      return;
    }
    setLyricSearching(true);
    setLyricErrors([]);
    setLyricNotice('');
    try {
      const result = await searchKtvLyrics({
        keyword: query,
        title,
        artist,
      });
      setLyricKeyword(result.keyword || query);
      setLyricCandidates(result.candidates);
      setLyricErrors(result.errors);
      if (!result.candidates.length && !result.errors.length) {
        setLyricNotice('没有找到歌词候选，请换个关键词再试。');
      }
    } catch (e) {
      setLyricErrors([e instanceof Error ? e.message : '搜索歌词失败']);
    } finally {
      setLyricSearching(false);
    }
  };

  const chooseLyric = async (candidate: KtvLyricCandidate) => {
    setLyricLoadingKey(candidate.key);
    setLyricErrors([]);
    setLyricNotice('');
    try {
      const lyric = await fetchKtvLyric(candidate);
      setSelectedLyric({ candidate, lyric });
      setLyrics(lyric.raw?.trim() || lyric.lines.join('\n'));
      if (!title.trim() && lyric.trackName) setTitle(lyric.trackName);
      if (!artist.trim() && lyric.artistName) setArtist(lyric.artistName);
      setLyricNotice(`已选择 ${lyric.provider} 版本，可以在下方继续修改。`);
    } catch (e) {
      setLyricErrors([e instanceof Error ? e.message : '加载歌词失败']);
    } finally {
      setLyricLoadingKey('');
    }
  };

  const clearSelectedLyrics = () => {
    setLyrics('');
    setSelectedLyric(null);
    setLyricNotice('已清空歌词，提交时将重新自动匹配。');
  };

  const publishJobToLibrary = async (item: KtvJob) => {
    setAction({ id: item.id, kind: 'publish' });
    setHistoryNote('');
    try {
      const updated = await publishKtvJob(item.id);
      setJobs((previous) => previous.map((row) => (row.id === updated.id ? updated : row)));
      setJob((previous) => (previous?.id === updated.id ? updated : previous));
      const name = updated.local?.name || updated.song?.title || updated.request?.title || '';
      setHistoryNote(
        `${updated.local?.replaced ? '已覆盖曲库同名曲目：' : '已入库：'}${name}`,
      );
    } catch (e) {
      setHistoryNote(e instanceof Error ? e.message : '提交到本地曲库失败');
    } finally {
      setAction(null);
    }
  };

  const removeJob = async (item: KtvJob) => {
    const label = item.song?.title || item.request?.title || item.id;
    if (
      !window.confirm(
        `删除「${label}」及其下载、分离、成片等全部资源？\n已入库到 LOCAL 曲库的副本不会被删除。`,
      )
    ) {
      return;
    }
    setAction({ id: item.id, kind: 'delete' });
    setHistoryNote('');
    try {
      await deleteKtvJob(item.id);
      setJobs((previous) => previous.filter((row) => row.id !== item.id));
      if (job?.id === item.id) setJob(null);
      setHistoryNote(`已删除：${label}`);
    } catch (e) {
      setHistoryNote(e instanceof Error ? e.message : '删除任务失败');
    } finally {
      setAction(null);
    }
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
        <div className="studio-top-links">
          <Link to="/library" className="studio-link">
            曲库管理
          </Link>
          <Link to="/" className="studio-link">
            大屏
          </Link>
        </div>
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
            <div className="studio-source-switch" role="group" aria-label="视频来源">
              <button
                type="button"
                className={sourceKind === 'url' ? 'is-active' : ''}
                onClick={() => {
                  setSourceKind('url');
                  setError('');
                }}
              >
                <strong>B站 / 在线视频</strong>
                <small>粘贴链接下载</small>
              </button>
              <button
                type="button"
                className={sourceKind === 'local' ? 'is-active' : ''}
                onClick={() => {
                  setSourceKind('local');
                  setError('');
                }}
              >
                <strong>本地曲库</strong>
                <small>直接使用已入库视频</small>
              </button>
            </div>

            {sourceKind === 'url' ? (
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
            ) : (
              <div className="studio-local-source">
                <label className="studio-field">
                  <span>搜索本地曲库</span>
                  <input
                    type="search"
                    value={localQuery}
                    onChange={(e) => setLocalQuery(e.target.value)}
                    placeholder="歌名、歌手或文件名"
                    autoComplete="off"
                  />
                  <small>
                    曲库共 {localTotal ?? localTracks.length} 个视频，列表显示最近 20 个；
                    可搜索定位，选择后会自动填入歌名与歌手。
                  </small>
                </label>

                {selectedLocal && (
                  <div className="studio-local-selected">
                    <div>
                      <strong>{selectedLocal.localName || selectedLocal.title}</strong>
                      <span>
                        {selectedLocal.artist || '未识别歌手'}
                        {selectedLocal.title ? ` · ${selectedLocal.title}` : ''}
                      </span>
                    </div>
                    <button type="button" onClick={() => setSelectedLocal(null)}>
                      取消选择
                    </button>
                  </div>
                )}

                {localError && <p className="studio-local-error">{localError}</p>}
                {localLoading ? (
                  <p className="studio-local-empty">正在读取本地曲库…</p>
                ) : localTracks.length === 0 ? (
                  <p className="studio-local-empty">
                    {localQuery.trim()
                      ? '没有找到匹配的曲库视频，换个关键词试试。'
                      : '本地曲库还没有视频，请先到曲库管理导入。'}
                  </p>
                ) : (
                  <ul className="studio-local-list">
                    {localTracks.map((track) => (
                      <li key={track.uid}>
                        <button
                          type="button"
                          className={
                            selectedLocal?.localId === track.localId ? 'is-selected' : ''
                          }
                          onClick={() => {
                            setSelectedLocal(track);
                            setTitle(track.title || '');
                            setArtist(track.artist || '');
                          }}
                        >
                          <span className="studio-local-index">
                            {String(track.displayIndex || '').padStart(2, '0')}
                          </span>
                          <span className="studio-local-copy">
                            <strong>{track.localName || track.title}</strong>
                            <small>
                              {track.artist || '未识别歌手'}
                              {track.title && track.title !== track.localName
                                ? ` · ${track.title}`
                                : ''}
                            </small>
                          </span>
                          <span className="studio-local-use">
                            {selectedLocal?.localId === track.localId ? '已选择' : '使用'}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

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
                onClick={toggleLyricsPanel}
              >
                <span>搜索 / 编辑歌词</span>
                <small>{showLyrics ? '收起' : '可选版本，也可直接修改'}</small>
              </button>
            </div>

            {showLyrics && (
              <div className="studio-lyrics-panel">
                <div className="studio-lyric-search-row">
                  <label className="studio-field">
                    <span>搜索歌词版本</span>
                    <input
                      type="search"
                      value={lyricKeyword}
                      onChange={(e) => setLyricKeyword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void searchLyrics();
                        }
                      }}
                      placeholder="歌名 歌手，例如：月亮代表我的心 邓丽君"
                    />
                  </label>
                  <button
                    type="button"
                    className="studio-lyric-search-button"
                    disabled={lyricSearching}
                    onClick={() => void searchLyrics()}
                  >
                    {lyricSearching ? '搜索中…' : '搜索歌词'}
                  </button>
                </div>
                <p className="studio-lyric-hint">
                  先选择要使用的版本，再检查并修改歌词；不选择且留空时仍会自动匹配。
                </p>

                {lyricErrors.length > 0 && (
                  <div className="studio-lyric-errors">
                    {lyricErrors.map((message) => (
                      <span key={message}>{message}</span>
                    ))}
                  </div>
                )}
                {lyricNotice && <p className="studio-lyric-notice">{lyricNotice}</p>}

                {lyricCandidates.length > 0 && (
                  <ul className="studio-lyric-candidates">
                    {lyricCandidates.map((candidate) => {
                      const isSelected = selectedLyric?.candidate.key === candidate.key;
                      const isLoading = lyricLoadingKey === candidate.key;
                      return (
                        <li key={candidate.key}>
                          <button
                            type="button"
                            className={`studio-lyric-candidate ${isSelected ? 'is-selected' : ''}`}
                            disabled={Boolean(lyricLoadingKey)}
                            onClick={() => void chooseLyric(candidate)}
                          >
                            <span className="studio-lyric-provider">{candidate.provider}</span>
                            <span className="studio-lyric-candidate-copy">
                              <strong>{candidate.title || '未命名歌词'}</strong>
                              <small>
                                {candidate.artist || '未知歌手'}
                                {candidate.duration
                                  ? ` · ${formatDuration(candidate.duration)}`
                                  : ''}
                                {candidate.synced ? ' · LRC' : ''}
                              </small>
                            </span>
                            <span className="studio-lyric-candidate-use">
                              {isLoading ? '加载中…' : isSelected ? '已选择' : '使用'}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {selectedLyric && (
                  <div className="studio-lyric-selected">
                    <div>
                      <strong>
                        {selectedLyric.lyric.provider} ·{' '}
                        {selectedLyric.lyric.trackName ||
                          selectedLyric.candidate.title}
                      </strong>
                      <span>
                        {selectedLyric.lyric.artistName ||
                          selectedLyric.candidate.artist ||
                          '未知歌手'}
                        {selectedLyric.lyric.synced ? ' · 含时间轴' : ' · 纯文本'}
                        {selectedLyricEdited ? ' · 已编辑' : ''}
                      </span>
                    </div>
                    <button type="button" onClick={clearSelectedLyrics}>
                      清空重选
                    </button>
                  </div>
                )}

                <label className="studio-field studio-lyrics-editor">
                  <span>歌词 / LRC（可编辑）</span>
                  <textarea
                    value={lyrics}
                    onChange={(e) => setLyrics(e.target.value)}
                    placeholder={
                      '选择上方候选后会自动填入，也可以直接粘贴或输入该视频实际演唱版本的歌词。\n支持纯文本或 LRC。'
                    }
                    rows={10}
                  />
                  <small>
                    提交时会以这里的内容做 Qwen 逐字对齐，不会改写原视频和原歌词文件。
                  </small>
                </label>
              </div>
            )}

            {error && <p className="studio-error">{error}</p>}
            <label className="studio-checkbox">
              <input
                type="checkbox"
                checked={autoPublish}
                onChange={(e) => setAutoPublish(e.target.checked)}
              />
              <span>生成完成后自动入库 LOCAL 曲库</span>
            </label>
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
                <span className={health.checks.localLibrary ? 'ok' : 'bad'}>本地曲库</span>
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
              <p>提交后会依次完成视频准备、人声分离、歌词对齐和逐字渲染。</p>
              <div className="studio-flow">
                <span>01 准备视频</span>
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
                    {job.sourceKind === 'local' && job.sourceName
                      ? ` · 本地曲库 ${job.sourceName}`
                      : ''}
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

              <div className="studio-manage">
                {job.status === 'completed' && job.files?.video && (
                  <button
                    type="button"
                    className="studio-manage-primary"
                    disabled={Boolean(action)}
                    onClick={() => void publishJobToLibrary(job)}
                  >
                    {action?.id === job.id && action.kind === 'publish'
                      ? '正在入库…'
                      : job.local
                        ? '重新入库'
                        : '提交到 LOCAL 曲库'}
                  </button>
                )}
                <button
                  type="button"
                  className="studio-manage-danger"
                  disabled={Boolean(action) || job.status === 'running'}
                  onClick={() => void removeJob(job)}
                >
                  {action?.id === job.id && action.kind === 'delete' ? '正在删除…' : '删除任务'}
                </button>
                {job.local && (
                  <span className="studio-manage-note" title={job.local.path}>
                    已入库：{job.local.name}
                    {job.local.replaced ? '（覆盖同名）' : ''}
                  </span>
                )}
                {job.publishError && (
                  <span className="studio-publish-error">
                    自动入库失败：{job.publishError.message}
                  </span>
                )}
              </div>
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
          {historyNote && <p className="studio-history-note">{historyNote}</p>}
          {jobs.length === 0 ? (
            <p className="studio-history-empty">还没有制作记录</p>
          ) : (
            <ul className="studio-history-list">
              {jobs.map((item) => (
                <li key={item.id} className="studio-history-item">
                  <button
                    type="button"
                    className="studio-history-open"
                    onClick={() => openJob(item)}
                  >
                    <span className={`studio-history-status is-${item.status}`} />
                    <span className="studio-history-copy">
                      <strong>
                        {item.song?.title ||
                          item.request?.title ||
                          item.sourceName ||
                          item.url}
                      </strong>
                      <small>
                        {formatDate(item.createdAt)} · {item.stageLabel || item.status}
                        {item.sourceKind === 'local' ? ' · 本地曲库' : ''}
                        {item.local ? ' · LOCAL' : ''}
                      </small>
                    </span>
                    <span className="studio-history-arrow">→</span>
                  </button>
                  <div className="studio-history-actions">
                    {item.status === 'completed' && item.files?.video && (
                      <button
                        type="button"
                        className="studio-history-action"
                        disabled={Boolean(action)}
                        onClick={() => void publishJobToLibrary(item)}
                      >
                        {action?.id === item.id && action.kind === 'publish'
                          ? '入库中…'
                          : item.local
                            ? '重新入库'
                            : '入库'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="studio-history-action is-danger"
                      disabled={Boolean(action) || item.status === 'running'}
                      onClick={() => void removeJob(item)}
                    >
                      {action?.id === item.id && action.kind === 'delete' ? '删除中…' : '删除'}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
