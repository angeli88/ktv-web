import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatTime, useRoom } from '../hooks/useRoom';
import {
  fetchArtistList,
  fetchArtistTracks,
  fetchChartList,
  fetchChartTracks,
  fetchLocalTracks,
  fetchPlaylistList,
  fetchPlaylistTracks,
  searchTracks,
} from '../lib/musicApi';
import type {
  ArtistItem,
  ChartItem,
  MobileTab,
  MusicSource,
  PlaylistItem,
  SearchTrack,
} from '../types';
import './Mobile.css';

const SOURCE_LABEL: Record<MusicSource, string> = {
  local: '本地',
  bilibili: 'B站',
  netease: '网易',
  qq: 'QQ',
};

type OrderPanel =
  | { kind: 'charts' }
  | { kind: 'artists' }
  | { kind: 'playlists'; needLogin: boolean }
  | { kind: 'artist'; artist: ArtistItem }
  | { kind: 'playlist'; playlist: PlaylistItem; scope: 'mine' | 'recommended' };

const FEATURED_CHART_RE = /热歌|飙升|新歌|流行|抖音|巅峰/;

export function Mobile() {
  const { room, addToQueue, pinItem, removeItem, playNext, replay, seek, togglePlay, toggleVocal } =
    useRoom();
  const [tab, setTab] = useState<MobileTab>('remote');
  const [keyword, setKeyword] = useState('');
  const [searchSources, setSearchSources] = useState<MusicSource[]>(['local']);
  const [results, setResults] = useState<SearchTrack[]>([]);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [searchPage, setSearchPage] = useState(1);
  const [orderMode, setOrderMode] = useState<'browse' | 'search'>('browse');
  const [browseSource, setBrowseSource] = useState<MusicSource>('local');
  const [orderPanel, setOrderPanel] = useState<OrderPanel | null>(null);
  const [charts, setCharts] = useState<ChartItem[]>([]);
  const [activeChartId, setActiveChartId] = useState<string | null>(null);
  const [browseTracks, setBrowseTracks] = useState<SearchTrack[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseLoadingMore, setBrowseLoadingMore] = useState(false);
  const [browsePage, setBrowsePage] = useState(1);
  const [browseHasMore, setBrowseHasMore] = useState(false);
  const [artists, setArtists] = useState<ArtistItem[]>([]);
  const [artistPage, setArtistPage] = useState(1);
  const [artistHasMore, setArtistHasMore] = useState(false);
  const [artistLoading, setArtistLoading] = useState(false);
  const [minePlaylists, setMinePlaylists] = useState<PlaylistItem[]>([]);
  const [recommendedPlaylists, setRecommendedPlaylists] = useState<PlaylistItem[]>([]);
  const [playlistNeedLogin, setPlaylistNeedLogin] = useState(false);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [panelTracks, setPanelTracks] = useState<SearchTrack[]>([]);
  const [panelLoading, setPanelLoading] = useState(false);
  const [panelLoadingMore, setPanelLoadingMore] = useState(false);
  const [panelPage, setPanelPage] = useState(1);
  const [panelHasMore, setPanelHasMore] = useState(false);
  const contentRef = useRef<HTMLElement>(null);
  const loadMoreRef = useRef<HTMLLIElement>(null);
  const [toast, setToast] = useState('');
  const [showTuning, setShowTuning] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const [localSeek, setLocalSeek] = useState(0);

  useEffect(() => {
    if (!seeking) setLocalSeek(room.currentTime);
  }, [room.currentTime, seeking]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2200);
  };

  const toggleSearchSource = (source: MusicSource) => {
    setSearchSources((prev) => {
      if (prev.includes(source)) {
        const next = prev.filter((s) => s !== source);
        return next.length ? next : prev;
      }
      return [...prev, source];
    });
  };

  const handleSearch = async (e?: FormEvent) => {
    e?.preventDefault();
    const kw = keyword.trim();
    if (!kw) {
      setOrderMode('browse');
      setResults([]);
      return;
    }
    if (!searchSources.length) {
      showToast('请至少选择一个搜索源');
      return;
    }
    setOrderMode('search');
    setOrderPanel(null);
    setSearching(true);
    try {
      const { tracks, hasMore: more } = await searchTracks(kw, searchSources, 1);
      setResults(tracks);
      setSearchPage(1);
      setHasMore(more);
      if (!tracks.length) showToast('未找到相关歌曲');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '搜索失败，请稍后重试');
    } finally {
      setSearching(false);
    }
  };

  const loadMore = useCallback(async () => {
    const kw = keyword.trim();
    if (!kw || !hasMore || searching || loadingMore || !searchSources.length) return;
    setLoadingMore(true);
    try {
      const nextPage = searchPage + 1;
      const { tracks, hasMore: more } = await searchTracks(kw, searchSources, nextPage);
      setResults((prev) => {
        const seen = new Set(prev.map((t) => t.uid));
        return [...prev, ...tracks.filter((t) => !seen.has(t.uid))];
      });
      setSearchPage(nextPage);
      setHasMore(more);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '加载更多失败');
    } finally {
      setLoadingMore(false);
    }
  }, [keyword, hasMore, searching, loadingMore, searchSources, searchPage]);

  const loadBrowseTracks = useCallback(
    async (chartId: string | null, page: number, append: boolean) => {
      if (page === 1) setBrowseLoading(true);
      else setBrowseLoadingMore(true);
      try {
        const result =
          browseSource === 'local'
            ? await fetchLocalTracks(page)
            : await fetchChartTracks(browseSource, chartId || '', page);
        const { tracks, hasMore: more, error } = result;
        if (error && page === 1) showToast(error);
        setBrowseTracks((prev) => {
          if (!append) return tracks;
          const seen = new Set(prev.map((t) => t.uid));
          return [...prev, ...tracks.filter((t) => !seen.has(t.uid))];
        });
        setBrowsePage(page);
        setBrowseHasMore(more);
      } catch (e) {
        showToast(e instanceof Error ? e.message : browseSource === 'local' ? '加载本地曲库失败' : '加载榜单失败');
      } finally {
        setBrowseLoading(false);
        setBrowseLoadingMore(false);
      }
    },
    [browseSource],
  );

  const loadBrowseMore = useCallback(async () => {
    if (!browseHasMore || browseLoading || browseLoadingMore) return;
    if (browseSource === 'local') {
      await loadBrowseTracks(null, browsePage + 1, true);
      return;
    }
    if (!activeChartId) return;
    await loadBrowseTracks(activeChartId, browsePage + 1, true);
  }, [browseSource, activeChartId, browseHasMore, browseLoading, browseLoadingMore, browsePage, loadBrowseTracks]);

  const loadPanelTracks = useCallback(
    async (panel: OrderPanel, page: number, append: boolean) => {
      if (panel.kind !== 'artist' && panel.kind !== 'playlist') return;
      if (page === 1) setPanelLoading(true);
      else setPanelLoadingMore(true);
      try {
        const result =
          panel.kind === 'artist'
            ? await fetchArtistTracks(panel.artist.source, panel.artist.id, page)
            : await fetchPlaylistTracks(panel.playlist.source, panel.playlist.id, page, {
                dirid: panel.playlist.dirid,
                scope: panel.scope,
              });
        if (result.error && page === 1) showToast(result.error);
        setPanelTracks((prev) => {
          if (!append) return result.tracks;
          const seen = new Set(prev.map((t) => t.uid));
          return [...prev, ...result.tracks.filter((t) => !seen.has(t.uid))];
        });
        setPanelPage(page);
        setPanelHasMore(result.hasMore);
      } catch (e) {
        showToast(e instanceof Error ? e.message : '加载失败');
      } finally {
        setPanelLoading(false);
        setPanelLoadingMore(false);
      }
    },
    [],
  );

  const loadPanelMore = useCallback(async () => {
    if (!orderPanel || panelLoading || panelLoadingMore || !panelHasMore) return;
    if (orderPanel.kind !== 'artist' && orderPanel.kind !== 'playlist') return;
    await loadPanelTracks(orderPanel, panelPage + 1, true);
  }, [orderPanel, panelLoading, panelLoadingMore, panelHasMore, panelPage, loadPanelTracks]);

  const openArtists = async () => {
    setOrderPanel({ kind: 'artists' });
    setArtistLoading(true);
    try {
      const { artists: list, hasMore } = await fetchArtistList(browseSource, 1);
      setArtists(list);
      setArtistPage(1);
      setArtistHasMore(hasMore);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '加载歌手失败');
    } finally {
      setArtistLoading(false);
    }
  };

  const openPlaylists = async () => {
    setPlaylistsLoading(true);
    try {
      const { mine, recommended, needLogin } = await fetchPlaylistList(browseSource);
      setMinePlaylists(mine);
      setRecommendedPlaylists(recommended);
      setPlaylistNeedLogin(needLogin);
      setOrderPanel({ kind: 'playlists', needLogin });
    } catch (e) {
      showToast(e instanceof Error ? e.message : '加载歌单失败');
    } finally {
      setPlaylistsLoading(false);
    }
  };

  const switchBrowseSource = useCallback((source: MusicSource) => {
    setBrowseSource((prev) => {
      if (prev === source) return prev;
      setOrderPanel(null);
      return source;
    });
  }, []);

  useEffect(() => {
    setActiveChartId(null);
    setBrowseTracks([]);
    setBrowsePage(1);
    setBrowseHasMore(false);
  }, [browseSource]);

  const selectChart = (chart: ChartItem) => {
    if (chart.source !== browseSource) return;
    setActiveChartId(chart.id);
    setOrderPanel(null);
    setOrderMode('browse');
    contentRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const selectArtist = (artist: ArtistItem) => {
    setOrderPanel({ kind: 'artist', artist });
    setPanelTracks([]);
    setPanelPage(1);
    setPanelHasMore(false);
  };

  const selectPlaylist = (playlist: PlaylistItem, scope: 'mine' | 'recommended') => {
    setOrderPanel({ kind: 'playlist', playlist, scope });
    setPanelTracks([]);
    setPanelPage(1);
    setPanelHasMore(false);
  };

  const panelBack = () => {
    if (!orderPanel) return;
    if (orderPanel.kind === 'artist') {
      setOrderPanel({ kind: 'artists' });
      return;
    }
    if (orderPanel.kind === 'playlist') {
      setOrderPanel({ kind: 'playlists', needLogin: playlistNeedLogin });
      return;
    }
    setOrderPanel(null);
  };

  useEffect(() => {
    if (tab !== 'order') return;
    let cancelled = false;
    setCharts([]);
    if (browseSource === 'local') {
      setActiveChartId(null);
      return;
    }
    (async () => {
      try {
        const list = await fetchChartList(browseSource);
        if (cancelled) return;
        setCharts(list);
        const featured = list.filter((c) => FEATURED_CHART_RE.test(c.name)).slice(0, 6);
        const pick = featured[0] || list[0];
        if (pick) setActiveChartId(pick.id);
        else setActiveChartId(null);
      } catch {
        if (!cancelled) {
          setCharts([]);
          setActiveChartId(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, browseSource]);

  useEffect(() => {
    if (tab !== 'order' || orderMode !== 'browse' || orderPanel) return;
    if (browseSource === 'local') {
      loadBrowseTracks(null, 1, false);
      return;
    }
    if (!activeChartId) return;
    if (!charts.some((c) => c.id === activeChartId && c.source === browseSource)) return;
    loadBrowseTracks(activeChartId, 1, false);
  }, [tab, orderMode, activeChartId, orderPanel, browseSource, charts, loadBrowseTracks]);

  useEffect(() => {
    if (!orderPanel) return;
    if (orderPanel.kind === 'artist' || orderPanel.kind === 'playlist') {
      loadPanelTracks(orderPanel, 1, false);
    }
  }, [orderPanel, loadPanelTracks]);

  const listHasMore =
    orderPanel?.kind === 'artist' || orderPanel?.kind === 'playlist'
      ? panelHasMore
      : orderMode === 'search'
        ? hasMore
        : browseHasMore;
  const listLength =
    orderPanel?.kind === 'artist' || orderPanel?.kind === 'playlist'
      ? panelTracks.length
      : orderMode === 'search'
        ? results.length
        : browseTracks.length;
  const listLoadMore =
    orderPanel?.kind === 'artist' || orderPanel?.kind === 'playlist'
      ? loadPanelMore
      : orderMode === 'search'
        ? loadMore
        : loadBrowseMore;
  const listLoadingMore =
    orderPanel?.kind === 'artist' || orderPanel?.kind === 'playlist'
      ? panelLoadingMore
      : orderMode === 'search'
        ? loadingMore
        : browseLoadingMore;

  useEffect(() => {
    if (tab !== 'order' || !listHasMore || listLength === 0) return;
    const root = contentRef.current;
    const target = loadMoreRef.current;
    if (!root || !target) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) listLoadMore();
      },
      { root, rootMargin: '120px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [tab, listHasMore, listLength, listLoadMore]);

  const featuredCharts = charts.filter((c) => FEATURED_CHART_RE.test(c.name)).slice(0, 8);
  const chartTabs = featuredCharts.length ? featuredCharts : charts.slice(0, 6);

  const renderTrackRows = (tracks: SearchTrack[], showRank = false) =>
    tracks.map((t, idx) => (
      <li key={t.uid} className="track-item">
        {showRank && <span className="track-rank">{idx + 1}</span>}
        <div className="track-info">
          <span className="track-title">{t.title}</span>
          <span className="track-artist">{t.artist}</span>
        </div>
        <span className={`source-tag source-${t.source}`}>{SOURCE_LABEL[t.source]}</span>
        <button type="button" className="btn-add" onClick={() => handleAdd(t)}>
          点歌
        </button>
      </li>
    ));

  const handleAdd = async (track: SearchTrack) => {
    await addToQueue(track);
    showToast(`已点歌：${track.title}`);
  };

  const nextSong = room.queue[0];
  const displayTime = seeking ? localSeek : room.currentTime;
  const displayProgress = room.duration > 0 ? (displayTime / room.duration) * 100 : 0;

  const handleSeekChange = (v: number) => {
    setSeeking(true);
    setLocalSeek(v);
  };

  const handleSeekEnd = async () => {
    setSeeking(false);
    await seek(localSeek);
  };

  const allQueue = [
    ...(room.current ? [{ ...room.current, _playing: true as const }] : []),
    ...room.queue.map((q) => ({ ...q, _playing: false as const })),
  ];

  return (
    <div className="mobile-app">
      <header className="mobile-topbar">
        <span className="mobile-topbar-title">KTV 点歌</span>
        <Link to="/settings" className="mobile-settings-link" title="账号登录">
          登录
        </Link>
      </header>
      <main className="mobile-content" ref={contentRef}>
        {tab === 'remote' && (
          <div className="tab-remote">
            <div className="status-card">
              <p className="status-title">
                {room.current ? room.current.title : '暂未开始播放'}
              </p>
              <p className="status-sub">
                {nextSong ? `下一首：${nextSong.title}` : '暂无下一首歌曲'}
              </p>
            </div>

            <div className="progress-block">
              <div className="progress-times">
                <span>{formatTime(displayTime)}</span>
                <span>{formatTime(room.duration)}</span>
              </div>
              <input
                type="range"
                className="progress-slider"
                min={0}
                max={room.duration || 100}
                step={0.5}
                value={displayTime}
                disabled={!room.current || !room.duration}
                onChange={(e) => handleSeekChange(Number(e.target.value))}
                onMouseUp={handleSeekEnd}
                onTouchEnd={handleSeekEnd}
                style={{ '--progress': `${displayProgress}%` } as React.CSSProperties}
              />
            </div>

            <div className="control-row-main">
              <button type="button" className="btn-circle btn-replay" onClick={() => replay()} disabled={!room.current}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
                <span>重唱</span>
              </button>

              <div className="logo-circle">
                <span className="logo-emoji">🦜</span>
                <span className="logo-mic">🎤</span>
              </div>

              <button type="button" className="btn-circle btn-skip" onClick={() => playNext()}>
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M5 5v14l11-7z" />
                  <path d="M18 5v14h2V5h-2z" />
                </svg>
                <span>切歌</span>
              </button>
            </div>

            <div className="control-row-sub">
              <button
                type="button"
                className={`action-card ${room.originalVocal ? 'active' : ''}`}
                onClick={() => toggleVocal()}
              >
                <span className="action-icon icon-vocal">♪</span>
                <span>{room.originalVocal ? '原唱' : '伴唱'}</span>
              </button>
              <button
                type="button"
                className="action-card action-play"
                onClick={() => togglePlay(displayTime)}
                disabled={!room.current}
              >
                <span className="action-icon icon-play">{room.playing ? '⏸' : '▶'}</span>
                <span>{room.playing ? '暂停' : '开始'}</span>
              </button>
              <button type="button" className="action-card" onClick={() => setShowTuning((v) => !v)}>
                <span className="action-icon icon-tune">🎚</span>
                <span>调音</span>
              </button>
              {room.current ? (
                <Link to="/mobile/lyrics" className="action-card action-lyrics">
                  <span className="action-icon icon-lyrics">📝</span>
                  <span>歌词</span>
                </Link>
              ) : (
                <span className="action-card action-lyrics disabled" aria-disabled>
                  <span className="action-icon icon-lyrics">📝</span>
                  <span>歌词</span>
                </span>
              )}
            </div>

            {showTuning && (
              <div className="tuning-panel">
                <label>
                  播放进度微调
                  <input
                    type="range"
                    min={0}
                    max={room.duration || 100}
                    value={displayTime}
                    onChange={(e) => handleSeekChange(Number(e.target.value))}
                    onMouseUp={handleSeekEnd}
                    onTouchEnd={handleSeekEnd}
                  />
                </label>
                <p className="tuning-hint">拖动上方进度条可跳转播放位置</p>
              </div>
            )}
          </div>
        )}

        {tab === 'order' && (
          <div className="tab-order">
            <form className="order-search-form" onSubmit={handleSearch}>
              <span className="order-search-icon" aria-hidden>
                🔍
              </span>
              <input
                type="search"
                placeholder="搜索歌曲、歌手、歌单"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                autoComplete="off"
              />
              {keyword && (
                <button
                  type="button"
                  className="order-search-clear"
                  onClick={() => {
                    setKeyword('');
                    setOrderMode('browse');
                    setResults([]);
                  }}
                  aria-label="清除搜索"
                >
                  ×
                </button>
              )}
            </form>

            <div className="source-filter">
              <span className="source-filter-label">搜索源</span>
              <div className="source-filter-chips">
                {(['local', 'bilibili', 'netease', 'qq'] as const).map((source) => (
                  <button
                    key={source}
                    type="button"
                    className={`source-chip source-chip-${source} ${searchSources.includes(source) ? 'active' : ''}`}
                    onClick={() => toggleSearchSource(source)}
                  >
                    {SOURCE_LABEL[source]}
                  </button>
                ))}
              </div>
            </div>

            {orderMode === 'browse' && !orderPanel && (
              <>
                <div className="browse-source-row">
                  <span className="browse-source-label">曲库</span>
                  <div className="source-filter-chips">
                    {(['local', 'netease', 'qq'] as const).map((source) => (
                      <button
                        key={source}
                        type="button"
                        className={`source-chip source-chip-${source} ${browseSource === source ? 'active' : ''}`}
                        onClick={() => switchBrowseSource(source)}
                      >
                        {SOURCE_LABEL[source]}
                      </button>
                    ))}
                  </div>
                </div>

                {browseSource === 'local' ? (
                  <p className="local-browse-hint">本地曲库 · 直接点歌播放视频</p>
                ) : (
                  <>
                    <div className="order-categories">
                      <button type="button" className="order-category" onClick={() => setOrderPanel({ kind: 'charts' })}>
                        <span className="order-category-icon icon-chart">👑</span>
                        <span>排行榜</span>
                      </button>
                      <button type="button" className="order-category" onClick={openArtists}>
                        <span className="order-category-icon icon-artist">🎤</span>
                        <span>歌手</span>
                      </button>
                      <button type="button" className="order-category" onClick={openPlaylists} disabled={playlistsLoading}>
                        <span className="order-category-icon icon-playlist">📋</span>
                        <span>歌单</span>
                      </button>
                    </div>

                    {chartTabs.length > 0 && (
                      <div className="chart-tabs" role="tablist">
                        {chartTabs.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            role="tab"
                            className={`chart-tab ${activeChartId === c.id ? 'active' : ''}`}
                            onClick={() => setActiveChartId(c.id)}
                          >
                            {c.name.replace(/榜$/, '')}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {orderPanel && (
              <div className="order-panel-head">
                <button type="button" className="order-panel-back" onClick={panelBack}>
                  ← 返回
                </button>
                <span className="order-panel-title">
                  {orderPanel.kind === 'charts' && '全部榜单'}
                  {orderPanel.kind === 'artists' && '歌手列表'}
                  {orderPanel.kind === 'playlists' && '歌单'}
                  {orderPanel.kind === 'artist' && orderPanel.artist.name}
                  {orderPanel.kind === 'playlist' && orderPanel.playlist.name}
                </span>
              </div>
            )}

            {orderPanel?.kind === 'charts' && (
              <ul className="chart-grid">
                {charts.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="chart-card" onClick={() => selectChart(c)}>
                      {c.cover ? (
                        <img src={c.cover} alt="" className="chart-card-cover" loading="lazy" />
                      ) : (
                        <span className="chart-card-cover chart-card-placeholder">♪</span>
                      )}
                      <span className="chart-card-name">{c.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {orderPanel?.kind === 'artists' && (
              <ul className="artist-grid">
                {artistLoading && <li className="list-hint">加载中…</li>}
                {!artistLoading && artists.length === 0 && <li className="list-hint">暂无歌手</li>}
                {artists.map((a) => (
                  <li key={a.id}>
                    <button type="button" className="artist-card" onClick={() => selectArtist(a)}>
                      {a.cover ? (
                        <img src={a.cover} alt="" className="artist-avatar" loading="lazy" />
                      ) : (
                        <span className="artist-avatar artist-avatar-placeholder">🎵</span>
                      )}
                      <span className="artist-name">{a.name}</span>
                    </button>
                  </li>
                ))}
                {artistHasMore && !artistLoading && (
                  <li className="list-hint list-load-more">
                    <button
                      type="button"
                      className="btn-load-more"
                      onClick={async () => {
                        const next = artistPage + 1;
                        try {
                          const { artists: more, hasMore } = await fetchArtistList(browseSource, next);
                          setArtists((prev) => {
                            const seen = new Set(prev.map((x) => x.id));
                            return [...prev, ...more.filter((x) => !seen.has(x.id))];
                          });
                          setArtistPage(next);
                          setArtistHasMore(hasMore);
                        } catch (e) {
                          showToast(e instanceof Error ? e.message : '加载失败');
                        }
                      }}
                    >
                      加载更多歌手
                    </button>
                  </li>
                )}
              </ul>
            )}

            {orderPanel?.kind === 'playlists' && (
              <>
                {orderPanel.needLogin && (
                  <p className="playlist-login-hint">
                    登录{browseSource === 'qq' ? ' QQ 音乐' : '网易云'}后可查看「我的歌单」。
                    <Link to="/settings">去登录</Link>
                  </p>
                )}
                {playlistsLoading && <p className="list-hint">加载中…</p>}
                {!playlistsLoading && (
                  <>
                    <h3 className="playlist-section-title">我的歌单</h3>
                    {minePlaylists.length === 0 ? (
                      <p className="playlist-section-empty">
                        {orderPanel.needLogin ? '登录后显示' : '暂无歌单'}
                      </p>
                    ) : (
                      <ul className="playlist-grid">
                        {minePlaylists.map((p) => (
                          <li key={`mine-${p.id}`}>
                            <button type="button" className="playlist-card" onClick={() => selectPlaylist(p, 'mine')}>
                              {p.cover ? (
                                <img src={p.cover} alt="" className="playlist-cover" loading="lazy" />
                              ) : (
                                <span className="playlist-cover playlist-cover-placeholder">📀</span>
                              )}
                              <span className="playlist-name">{p.name}</span>
                              {p.trackCount != null && (
                                <span className="playlist-count">{p.trackCount} 首</span>
                              )}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <h3 className="playlist-section-title">推荐歌单</h3>
                    {recommendedPlaylists.length === 0 ? (
                      <p className="playlist-section-empty">暂无推荐歌单</p>
                    ) : (
                      <ul className="playlist-grid">
                        {recommendedPlaylists.map((p) => (
                          <li key={`rec-${p.id}`}>
                            <button
                              type="button"
                              className="playlist-card"
                              onClick={() => selectPlaylist(p, 'recommended')}
                            >
                              {p.cover ? (
                                <img src={p.cover} alt="" className="playlist-cover" loading="lazy" />
                              ) : (
                                <span className="playlist-cover playlist-cover-placeholder">📀</span>
                              )}
                              <span className="playlist-name">{p.name}</span>
                              {p.trackCount != null && (
                                <span className="playlist-count">{p.trackCount} 首</span>
                              )}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </>
            )}

            {(!orderPanel ||
              orderPanel.kind === 'artist' ||
              orderPanel.kind === 'playlist' ||
              orderMode === 'search') && (
              <ul className="track-list">
                {orderPanel?.kind === 'artist' || orderPanel?.kind === 'playlist' ? (
                  <>
                    {panelLoading && <li className="list-hint">加载中…</li>}
                    {!panelLoading && panelTracks.length === 0 && <li className="list-hint">暂无歌曲</li>}
                    {renderTrackRows(panelTracks, true)}
                  </>
                ) : orderMode === 'search' ? (
                  <>
                    {results.length === 0 && !searching && (
                      <li className="list-hint">输入关键词搜索歌曲</li>
                    )}
                    {searching && <li className="list-hint">搜索中…</li>}
                    {renderTrackRows(results)}
                  </>
                ) : (
                  <>
                    {browseLoading && <li className="list-hint">加载中…</li>}
                    {!browseLoading && browseTracks.length === 0 && (
                      <li className="list-hint">
                        {browseSource === 'local' ? '暂无本地歌曲' : '暂无榜单歌曲'}
                      </li>
                    )}
                    {renderTrackRows(browseTracks, true)}
                  </>
                )}
                {listLength > 0 && listHasMore && (
                  <li ref={loadMoreRef} className="list-hint list-load-more">
                    {listLoadingMore ? '加载中…' : '继续下滑加载更多'}
                  </li>
                )}
                {listLength > 0 && !listHasMore && (
                  <li className="list-hint">已加载全部</li>
                )}
              </ul>
            )}
          </div>
        )}

        {tab === 'queue' && (
          <div className="tab-queue">
            <ul className="queue-list">
              {allQueue.length === 0 && <li className="list-hint">还没有已点歌曲</li>}
              {allQueue.map((item) => (
                <li key={item.id} className={`queue-item ${item._playing ? 'playing' : ''}`}>
                  <div className="queue-item-info">
                    <span className="queue-item-title">
                      {item._playing && <em className="now-badge">演唱中</em>}
                      {item.title}
                    </span>
                    <span className="queue-item-artist">{item.artist}</span>
                  </div>
                  {!item._playing && (
                    <div className="queue-actions">
                      <button type="button" className="btn-pin" onClick={() => pinItem(item.id)}>
                        置顶
                      </button>
                      <button type="button" className="btn-del" onClick={() => removeItem(item.id)}>
                        删除
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </main>

      <nav className="mobile-nav">
        <button type="button" className={tab === 'order' ? 'active' : ''} onClick={() => setTab('order')}>
          <span className="nav-icon">🎤</span>
          <span>点歌</span>
        </button>
        <button type="button" className={tab === 'remote' ? 'active' : ''} onClick={() => setTab('remote')}>
          <span className="nav-icon nav-icon-remote">ⓘ</span>
          <span>遥控</span>
        </button>
        <button type="button" className={tab === 'queue' ? 'active' : ''} onClick={() => setTab('queue')}>
          <span className="nav-icon">📋</span>
          <span>已点</span>
          {allQueue.length > 0 && <em className="nav-badge">{allQueue.length}</em>}
        </button>
      </nav>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
