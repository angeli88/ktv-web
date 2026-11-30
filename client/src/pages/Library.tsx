import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { createKtvJob, fetchKtvJob } from '../lib/ktvApi';
import {
  deleteLocalTrack,
  fetchLocalTracks,
  renameLocalTrack,
} from '../lib/musicApi';
import type { KtvJob, SearchTrack } from '../types';
import './Library.css';

interface LocalLibraryHealth {
  ok: boolean;
  root?: string;
  count?: number;
  error?: string;
}

function jobMessage(job: KtvJob) {
  if (job.status === 'queued') return '等待下载…';
  if (job.status === 'running') return job.message || '正在下载原视频…';
  if (job.status === 'failed') return job.error?.message || job.message || '下载失败';
  if (job.local) return `已入库：${job.local.name}`;
  if (job.publishError) return `下载完成，但入库失败：${job.publishError.message}`;
  return '下载完成，等待入库';
}

export function Library() {
  const [query, setQuery] = useState('');
  const [tracks, setTracks] = useState<SearchTrack[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [health, setHealth] = useState<LocalLibraryHealth | null>(null);
  const [url, setUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [activeImport, setActiveImport] = useState<KtvJob | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [actionId, setActionId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/local/health');
      const data = (await res.json()) as LocalLibraryHealth;
      setHealth(data);
    } catch {
      setHealth(null);
    }
  }, []);

  const loadTracks = useCallback(async (keyword: string, nextPage: number, append: boolean) => {
    if (nextPage === 1) setLoading(true);
    else setLoadingMore(true);
    setError('');
    try {
      const result = await fetchLocalTracks(nextPage, keyword);
      setTracks((previous) => {
        if (!append) return result.tracks;
        const seen = new Set(previous.map((track) => track.uid));
        return [...previous, ...result.tracks.filter((track) => !seen.has(track.uid))];
      });
      setPage(nextPage);
      setHasMore(result.hasMore);
      setTotal(typeof result.total === 'number' ? result.total : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载本地曲库失败');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
    void loadTracks('', 1, false);
  }, [loadHealth, loadTracks]);

  useEffect(() => {
    const job = activeImport;
    if (!job || (job.status !== 'queued' && job.status !== 'running')) return;
    let cancelled = false;
    let timer = 0;
    const tick = async () => {
      try {
        const latest = await fetchKtvJob(job.id);
        if (cancelled) return;
        setActiveImport(latest);
        if (latest.status === 'completed') {
          setNotice(jobMessage(latest));
          void loadHealth();
          void loadTracks(query, 1, false);
          return;
        }
        if (latest.status === 'failed') {
          setError(jobMessage(latest));
          return;
        }
      } catch {
        // Keep polling while the import service is still reachable.
      }
      if (!cancelled) timer = window.setTimeout(tick, 1500);
    };
    timer = window.setTimeout(tick, 900);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeImport?.id, activeImport?.status, loadHealth, loadTracks, query]);

  const search = (event: FormEvent) => {
    event.preventDefault();
    setNotice('');
    void loadTracks(query.trim(), 1, false);
  };

  const importFromUrl = async (event: FormEvent) => {
    event.preventDefault();
    const value = url.trim();
    if (!value) {
      setError('请先粘贴视频链接');
      return;
    }
    setImporting(true);
    setError('');
    setNotice('');
    try {
      const job = await createKtvJob({
        url: value,
        mode: 'import',
        autoPublish: true,
      });
      setActiveImport(job);
      setUrl('');
      setNotice('已提交下载，完成后会自动加入本地曲库。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交入库任务失败');
    } finally {
      setImporting(false);
    }
  };

  const beginRename = (track: SearchTrack) => {
    if (track.localId == null) return;
    setEditingId(track.localId);
    setEditName(track.localName || track.title);
    setError('');
    setNotice('');
  };

  const saveRename = async (id: number) => {
    const name = editName.trim();
    if (!name) {
      setError('文件名不能为空');
      return;
    }
    setActionId(id);
    setError('');
    setNotice('');
    try {
      const updated = await renameLocalTrack(id, name);
      setTracks((previous) =>
        previous.map((track) =>
          track.localId === id
            ? {
                ...track,
                localName: updated.name,
                title: updated.title || track.title,
                artist: updated.artist || track.artist,
              }
            : track,
        ),
      );
      setEditingId(null);
      setNotice(`已改名为：${updated.name}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '修改文件名失败');
    } finally {
      setActionId(null);
    }
  };

  const removeTrack = async (track: SearchTrack) => {
    if (track.localId == null) return;
    const label = track.localName || track.title;
    if (!window.confirm(`删除「${label}」的视频文件？此操作不可恢复。`)) return;
    setActionId(track.localId);
    setError('');
    setNotice('');
    try {
      const deleted = await deleteLocalTrack(track.localId);
      setTracks((previous) => previous.filter((item) => item.localId !== track.localId));
      setTotal((previous) => (previous == null ? previous : Math.max(0, previous - 1)));
      setNotice(`已删除：${deleted.name || label}`);
      void loadHealth();
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除视频失败');
    } finally {
      setActionId(null);
    }
  };

  const importProgress = Math.round(
    Math.max(0, Math.min(1, activeImport?.progress || 0)) * 100,
  );

  return (
    <div className="library-page">
      <header className="library-topbar">
        <Link to="/mobile" className="library-nav-link">
          ← 点歌
        </Link>
        <div className="library-brand">
          <strong>本地曲库</strong>
          <span>导入 · 管理</span>
        </div>
        <div className="library-top-links">
          <Link to="/studio" className="library-nav-link">
            制作台
          </Link>
          <Link to="/" className="library-nav-link">
            大屏
          </Link>
        </div>
      </header>

      <main className="library-layout">
        <section className="library-hero">
          <div>
            <p className="library-eyebrow">LOCAL VIDEO LIBRARY</p>
            <h1>B站视频入库与文件管理</h1>
            <p>
              链接导入会下载带声音的原视频并直接登记到本地曲库，不制作逐字字幕。
              收藏夹可在点歌页逐条入库。
            </p>
          </div>
          <div className={`library-health ${health?.ok ? 'is-ok' : 'is-bad'}`}>
            <span>{health?.ok ? '曲库可用' : '曲库不可用'}</span>
            <strong>{health?.count ?? total ?? '—'} 个视频</strong>
            <small title={health?.root}>
              {health?.ok ? health.root : health?.error || '正在检查曲库目录…'}
            </small>
          </div>
        </section>

        <section className="library-import-card">
          <div className="library-section-head">
            <div>
              <p className="library-eyebrow">IMPORT</p>
              <h2>粘贴链接直接入库</h2>
            </div>
            <Link to="/settings" className="library-soft-link">
              B站登录
            </Link>
          </div>
          <form className="library-import-form" onSubmit={importFromUrl}>
            <input
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://www.bilibili.com/video/BV..."
              autoComplete="off"
              aria-label="B站视频链接"
            />
            <button type="submit" disabled={importing}>
              {importing ? '提交中…' : '下载入库'}
            </button>
          </form>
          <p className="library-hint">
            逐条入库：点歌页 → B站 → 收藏夹，在视频右侧点「入库」。下载完成后自动进入曲库。
          </p>

          {activeImport && (
            <div className={`library-import-status is-${activeImport.status}`}>
              <div>
                <strong>{jobMessage(activeImport)}</strong>
                <span>
                  {activeImport.song?.title || activeImport.url}
                  {activeImport.status === 'running' ? ` · ${importProgress}%` : ''}
                </span>
              </div>
              {activeImport.status === 'running' || activeImport.status === 'queued' ? (
                <div className="library-import-track">
                  <i style={{ width: `${importProgress}%` }} />
                </div>
              ) : null}
            </div>
          )}
          {notice && <p className="library-notice">{notice}</p>}
          {error && <p className="library-error">{error}</p>}
        </section>

        <section className="library-list-card">
          <div className="library-section-head">
            <div>
              <p className="library-eyebrow">FILES</p>
              <h2>曲库文件</h2>
            </div>
            <form className="library-search" onSubmit={search}>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索歌名、歌手或文件名"
                aria-label="搜索本地曲库"
              />
              <button type="submit">搜索</button>
            </form>
          </div>

          {loading ? (
            <p className="library-empty">加载中…</p>
          ) : tracks.length === 0 ? (
            <p className="library-empty">没有找到匹配的曲库视频</p>
          ) : (
            <ul className="library-list">
              {tracks.map((track) => {
                const id = track.localId;
                const editing = id != null && editingId === id;
                const busy = id != null && actionId === id;
                return (
                  <li className="library-row" key={track.uid}>
                    <div className="library-row-copy">
                      {editing ? (
                        <input
                          className="library-rename-input"
                          value={editName}
                          onChange={(event) => setEditName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              if (id != null) void saveRename(id);
                            }
                            if (event.key === 'Escape') setEditingId(null);
                          }}
                          autoFocus
                          aria-label="文件名"
                        />
                      ) : (
                        <strong>{track.localName || track.title}</strong>
                      )}
                      <span>
                        {track.artist || '未识别歌手'}
                        {track.title && track.title !== track.localName ? ` · ${track.title}` : ''}
                      </span>
                      <small>LOCAL #{id ?? '—'}</small>
                    </div>
                    <div className="library-row-actions">
                      {editing ? (
                        <>
                          <button
                            type="button"
                            className="library-primary-action"
                            disabled={busy}
                            onClick={() => {
                              if (id != null) void saveRename(id);
                            }}
                          >
                            {busy ? '保存中…' : '保存'}
                          </button>
                          <button
                            type="button"
                            className="library-secondary-action"
                            disabled={busy}
                            onClick={() => setEditingId(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          {id != null && (
                            <a
                              className="library-secondary-action"
                              href={`/api/local/media/${id}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              播放
                            </a>
                          )}
                          <button
                            type="button"
                            className="library-secondary-action"
                            disabled={busy}
                            onClick={() => beginRename(track)}
                          >
                            改名
                          </button>
                          <button
                            type="button"
                            className="library-danger-action"
                            disabled={busy}
                            onClick={() => void removeTrack(track)}
                          >
                            {busy ? '处理中…' : '删除'}
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {hasMore && (
            <button
              type="button"
              className="library-load-more"
              disabled={loadingMore}
              onClick={() => void loadTracks(query.trim(), page + 1, true)}
            >
              {loadingMore ? '加载中…' : '加载更多'}
            </button>
          )}
        </section>
      </main>
    </div>
  );
}
