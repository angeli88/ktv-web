import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatTime, useRoom } from '../hooks/useRoom';
import { createKtvJob } from '../lib/ktvApi';
import {
  fetchArtistList,
  fetchArtistTracks,
  fetchBiliFavorites,
  fetchBiliFavoriteTracks,
  fetchChartList,
  fetchChartTracks,
  fetchLocalTracks,
  fetchLocalArtists,
  fetchPlaylistList,
  fetchPlaylistTracks,
  searchTracks,
} from '../lib/musicApi';
import type {
  ArtistItem,
  BiliFavoriteItem,
  ChartItem,
  HistoryItem,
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

type TrackPanel =
  | { kind: 'artist'; artist: ArtistItem }
  | { kind: 'playlist'; playlist: PlaylistItem; scope: 'mine' | 'recommended' }
  | { kind: 'favorite'; favorite: BiliFavoriteItem };

const FAVORITE_VISIBILITY_KEY = ['ktv', 'mobile', 'bilibili', 'favorites', 'visible'].join(':');

function readFavoriteVisibility(): number[] | null {
  try {
    const raw = window.localStorage.getItem(FAVORITE_VISIBILITY_KEY);
    if (raw == null) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return [
      ...new Set(
        parsed
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0),
      ),
    ];
  } catch {
    return null;
  }
}

const FEATURED_CHART_RE = /热歌|飙升|新歌|流行|抖音|巅峰/;

const ICONS = {
  mic: 'M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 1 0-7 0v5A3.5 3.5 0 0 0 12 15Zm6.5-3.5a6.5 6.5 0 0 1-13 0M12 18v3.5M8.5 21.5h7',
  remote: 'M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm5 11.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM9.5 6.5h5',
  queue: 'M9 6h11M9 12h11M9 18h11M4.5 6v.01M4.5 12v.01M4.5 18v.01',
  history: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-14v5l3.5 2',
  chart: 'M12 2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 7.7l5.4-.8L12 2z',
  artist: 'M12 14a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 7c0-3.3 3.1-5 7-5s7 1.7 7 5',
  playlist: 'M4 6h16M4 12h10M4 18h7M17 14v7m0 0-2.5-2.5M17 21l2.5-2.5',
  favorite: 'M12 21s-7.5-4.6-9.5-9A5.5 5.5 0 0 1 12 6.5 5.5 5.5 0 0 1 21.5 12c-2 4.4-9.5 9-9.5 9z',
  tune: 'M6 8V4m0 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 4v8m6-16v4m0 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 4v4m6-14v2m0 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 4v8',
  lyrics: 'M8 4h8a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm2 5h4m-4 4h4m-4 4h2',
  play: 'M8 5.5v13l11-6.5-11-6.5z',
  pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
  search: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zm10.5 3.5L16 16.5',
} as const;

type IconName = keyof typeof ICONS;

const SWIPE_REVEAL = 84;

function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

function SwipeRow({
  children,
  onDelete,
}: {
  children: React.ReactNode;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragX, setDragX] = useState(0);
  const dragRef = useRef<{ x: number; y: number; base: number; active: boolean } | null>(null);
  const offsetRef = useRef(0);
  const suppressClickRef = useRef(false);

  const setOffset = (value: number) => {
    offsetRef.current = value;
    setDragX(value);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    suppressClickRef.current = false;
    dragRef.current = {
      x: e.clientX,
      y: e.clientY,
      base: open ? -SWIPE_REVEAL : 0,
      active: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dx) < 10 || Math.abs(dx) <= Math.abs(dy)) return;
      drag.active = true;
      suppressClickRef.current = true;
      setDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    setOffset(Math.min(0, Math.max(-SWIPE_REVEAL, drag.base + dx)));
  };

  const handlePointerEnd = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag?.active) return;
    setDragging(false);
    const nextOpen = offsetRef.current < -SWIPE_REVEAL / 2;
    setOpen(nextOpen);
    setOffset(nextOpen ? -SWIPE_REVEAL : 0);
  };

  const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setOffset(0);
    }
  };

  const translate = dragging ? dragX : open ? -SWIPE_REVEAL : 0;

  return (
    <div className={`swipe-row ${open ? 'is-open' : ''}`}>
      <button
        type="button"
        className="swipe-delete"
        tabIndex={open ? 0 : -1}
        aria-hidden={!open}
        onClick={() => {
          setOpen(false);
          setOffset(0);
          onDelete();
        }}
      >
        删除
      </button>
      <div
        className={`swipe-content ${dragging ? 'is-dragging' : ''}`}
        style={{ transform: `translateX(${translate}px)` }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onClickCapture={handleClickCapture}
      >
        {children}
      </div>
    </div>
  );
}

function relativeTime(ts: number) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function Mobile() {
  const { room, addToQueue, pinItem, removeItem, playNext, replay, seek, setVolume, togglePlay } =
    useRoom();
  const [tab, setTab] = useState<MobileTab>('remote');
  const [keyword, setKeyword] = useState('');
  const [searchSources, setSearchSources] = useState<MusicSource[]>(['local']);
  const searchSourcesRef = useRef<MusicSource[]>(['local']);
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
  const [artistQuery, setArtistQuery] = useState('');
  const [minePlaylists, setMinePlaylists] = useState<PlaylistItem[]>([]);
  const [recommendedPlaylists, setRecommendedPlaylists] = useState<PlaylistItem[]>([]);
  const [playlistNeedLogin, setPlaylistNeedLogin] = useState(false);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [biliFavorites, setBiliFavorites] = useState<BiliFavoriteItem[]>([]);
  const [favoriteNeedLogin, setFavoriteNeedLogin] = useState(false);
  const [favoritesLoading, setFavoritesLoading] = useState(false);
  const [activeFavoriteId, setActiveFavoriteId] = useState<number | null>(null);
  const [favoriteVisibility, setFavoriteVisibility] = useState<number[] | null>(
    readFavoriteVisibility,
  );
  const [favoriteConfigOpen, setFavoriteConfigOpen] = useState(false);
  const [favoriteDraft, setFavoriteDraft] = useState<number[]>([]);
  const [panelTracks, setPanelTracks] = useState<SearchTrack[]>([]);
  const [panelLoading, setPanelLoading] = useState(false);
  const [panelLoadingMore, setPanelLoadingMore] = useState(false);
  const [panelPage, setPanelPage] = useState(1);
  const [panelHasMore, setPanelHasMore] = useState(false);
  const contentRef = useRef<HTMLElement>(null);
  const loadMoreRef = useRef<HTMLLIElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const panelRequestRef = useRef(0);
  const [toast, setToast] = useState('');
  const [showTuning, setShowTuning] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const [localSeek, setLocalSeek] = useState(0);
  const [volDragging, setVolDragging] = useState(false);
  const [localVol, setLocalVol] = useState(() =>
    Number.isFinite(room.volume) ? room.volume : 0.06,
  );
  const [addingUid, setAddingUid] = useState<string | null>(null);
  const [importingUid, setImportingUid] = useState<string | null>(null);
  const toastTimerRef = useRef(0);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historySort, setHistorySort] = useState<'played' | 'frequent'>('played');
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyLoadedRef = useRef(false);

  useEffect(() => {
    if (!seeking) setLocalSeek(room.currentTime);
  }, [room.currentTime, seeking]);

  useEffect(() => {
    if (!volDragging && Number.isFinite(room.volume)) setLocalVol(room.volume);
  }, [room.volume, volDragging]);

  const showToast = useCallback((msg: string) => {
    window.clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 2200);
  }, []);

  const loadHistory = useCallback(async (sort: 'played' | 'frequent') => {
    setHistoryLoading(true);
    try {
      const res = await fetch(`/api/history?sort=${sort}&limit=100`);
      const data = await res.json().catch(() => ({}));
      setHistory(Array.isArray(data.history) ? data.history : []);
    } catch {
      showToast('加载历史失败');
    } finally {
      setHistoryLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (tab !== 'history') return;
    void loadHistory(historySort);
    historyLoadedRef.current = true;
  }, [tab, historySort, loadHistory]);

  const toggleSearchSource = (source: MusicSource) => {
    const next = (() => {
      const prev = searchSourcesRef.current;
      if (prev.includes(source)) {
        const next = prev.filter((s) => s !== source);
        return next.length ? next : prev;
      }
      return [...prev, source];
    })();
    searchSourcesRef.current = next;
    setSearchSources(next);
    if (keyword.trim()) void runSearch(next);
  };

  const runSearch = async (sources = searchSourcesRef.current) => {
    const kw = keyword.trim();
    if (!kw) {
      setOrderMode('browse');
      setResults([]);
      return;
    }
    if (!sources.length) {
      showToast('请至少选择一个搜索源');
      return;
    }
    setOrderMode('search');
    setOrderPanel(null);
    setSearching(true);
    try {
      const { tracks, hasMore: more } = await searchTracks(kw, sources, 1);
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

  const handleSearch = (e?: FormEvent) => {
    e?.preventDefault();
    void runSearch();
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
        if (browseSource === 'bilibili') {
          setBrowseTracks([]);
          setBrowsePage(1);
          setBrowseHasMore(false);
          return;
        }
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
    async (panel: TrackPanel, page: number, append: boolean) => {
      const requestId = ++panelRequestRef.current;
      if (page === 1) setPanelLoading(true);
      else setPanelLoadingMore(true);
      try {
        const result =
          panel.kind === 'artist'
            ? panel.artist.source === 'local'
              ? await fetchLocalTracks(page, '', panel.artist.id)
              : await fetchArtistTracks(panel.artist.source, panel.artist.id, page)
            : panel.kind === 'favorite'
              ? await fetchBiliFavoriteTracks(panel.favorite.id, page)
              : await fetchPlaylistTracks(panel.playlist.source, panel.playlist.id, page, {
                  dirid: panel.playlist.dirid,
                  scope: panel.scope,
                });
        if (requestId !== panelRequestRef.current) return;
        if (result.error && page === 1) showToast(result.error);
        setPanelTracks((prev) => {
          if (!append) return result.tracks;
          const seen = new Set(prev.map((t) => t.uid));
          return [...prev, ...result.tracks.filter((t) => !seen.has(t.uid))];
        });
        setPanelPage(page);
        setPanelHasMore(result.hasMore);
      } catch (e) {
        if (requestId !== panelRequestRef.current) return;
        showToast(e instanceof Error ? e.message : '加载失败');
      } finally {
        if (requestId === panelRequestRef.current) {
          setPanelLoading(false);
          setPanelLoadingMore(false);
        }
      }
    },
    [],
  );

  const openArtists = async () => {
    setOrderPanel({ kind: 'artists' });
    setArtistQuery('');
    setArtistLoading(true);
    try {
      const { artists: list, hasMore } =
        browseSource === 'local'
          ? { artists: (await fetchLocalArtists()).artists, hasMore: false }
          : await fetchArtistList(browseSource, 1);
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

  const loadFavorites = useCallback(async () => {
    setFavoritesLoading(true);
    try {
      const { favorites, needLogin } = await fetchBiliFavorites();
      setBiliFavorites(favorites);
      setFavoriteNeedLogin(needLogin);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '加载收藏夹失败');
    } finally {
      setFavoritesLoading(false);
    }
  }, [showToast]);

  const selectFavorite = (favorite: BiliFavoriteItem) => {
    setActiveFavoriteId(favorite.id);
    setPanelTracks([]);
    setPanelPage(1);
    setPanelHasMore(false);
  };

  const openFavoriteConfig = () => {
    setFavoriteDraft(favoriteVisibility ?? biliFavorites.map((favorite) => favorite.id));
    setFavoriteConfigOpen(true);
  };

  const toggleFavoriteDraft = (id: number) => {
    setFavoriteDraft((prev) =>
      prev.includes(id) ? prev.filter((favoriteId) => favoriteId !== id) : [...prev, id],
    );
  };

  const saveFavoriteConfig = () => {
    if (favoriteDraft.length === 0) {
      showToast('请至少选择一个收藏夹');
      return;
    }
    const selected = new Set(favoriteDraft);
    const visibleIds = biliFavorites
      .filter((favorite) => selected.has(favorite.id))
      .map((favorite) => favorite.id);
    setFavoriteVisibility(visibleIds);
    try {
      window.localStorage.setItem(FAVORITE_VISIBILITY_KEY, JSON.stringify(visibleIds));
    } catch {
      // localStorage may be unavailable in private browsing mode
    }
    setFavoriteConfigOpen(false);
    showToast('收藏夹显示配置已保存');
  };

  const switchBrowseSource = useCallback((source: MusicSource) => {
    setBrowseSource((prev) => {
      if (prev === source) return prev;
      setOrderPanel(null);
      setFavoriteConfigOpen(false);
      return source;
    });
    searchSourcesRef.current = [source];
    setSearchSources([source]);
  }, []);

  const handleSourceChip = (source: MusicSource) => {
    if (orderMode === 'search') {
      toggleSearchSource(source);
      return;
    }
    switchBrowseSource(source);
  };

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
    contentRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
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
    if (browseSource === 'local' || browseSource === 'bilibili') {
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

  const visibleFavorites = useMemo(() => {
    if (!favoriteVisibility) return biliFavorites;
    return biliFavorites.filter((favorite) => favoriteVisibility.includes(favorite.id));
  }, [biliFavorites, favoriteVisibility]);

  const activeFavorite =
    visibleFavorites.find((favorite) => favorite.id === activeFavoriteId) ?? null;

  useEffect(() => {
    if (tab !== 'order' || browseSource !== 'bilibili' || orderMode !== 'browse') return;
    void loadFavorites();
  }, [tab, browseSource, orderMode, loadFavorites]);

  useEffect(() => {
    setActiveFavoriteId((prev) => {
      if (prev != null && visibleFavorites.some((favorite) => favorite.id === prev)) return prev;
      return visibleFavorites[0]?.id ?? null;
    });
  }, [visibleFavorites]);

  useEffect(() => {
    if (tab !== 'order' || browseSource !== 'bilibili') setFavoriteConfigOpen(false);
  }, [tab, browseSource]);

  const trackPanel = useMemo<TrackPanel | null>(() => {
    if (orderPanel?.kind === 'artist' || orderPanel?.kind === 'playlist') return orderPanel;
    if (browseSource === 'bilibili' && orderMode === 'browse' && !orderPanel && activeFavorite) {
      return { kind: 'favorite', favorite: activeFavorite };
    }
    return null;
  }, [orderPanel, browseSource, orderMode, activeFavorite]);

  const loadPanelMore = useCallback(async () => {
    if (!trackPanel || panelLoading || panelLoadingMore || !panelHasMore) return;
    await loadPanelTracks(trackPanel, panelPage + 1, true);
  }, [trackPanel, panelLoading, panelLoadingMore, panelHasMore, panelPage, loadPanelTracks]);

  useEffect(() => {
    if (!trackPanel) {
      panelRequestRef.current += 1;
      setPanelTracks([]);
      setPanelLoading(false);
      setPanelLoadingMore(false);
      setPanelPage(1);
      setPanelHasMore(false);
      return;
    }
    setPanelTracks([]);
    setPanelPage(1);
    setPanelHasMore(false);
    loadPanelTracks(trackPanel, 1, false);
  }, [trackPanel, loadPanelTracks]);

  const isTrackPanel = trackPanel != null;
  const showTrackList =
    isTrackPanel || orderMode === 'search' || (!orderPanel && browseSource !== 'bilibili');
  const listHasMore =
    isTrackPanel
      ? panelHasMore
      : orderMode === 'search'
        ? hasMore
        : browseHasMore;
  const listLength =
    isTrackPanel
      ? panelTracks.length
      : orderMode === 'search'
        ? results.length
        : browseTracks.length;
  const listLoadMore =
    isTrackPanel
      ? loadPanelMore
      : orderMode === 'search'
        ? loadMore
        : loadBrowseMore;
  const listLoadingMore =
    isTrackPanel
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
  const artistNeedle = artistQuery.trim().toLowerCase();
  const visibleArtists = artistNeedle
    ? artists.filter((artist) => artist.name.toLowerCase().includes(artistNeedle))
    : artists;

  const renderTrackRows = (tracks: SearchTrack[], showRank = false) =>
    tracks.map((t, idx) => (
      <li key={t.uid} className="track-item">
        {showRank && <span className="track-rank">{idx + 1}</span>}
        <div className="track-info">
          <span className="track-title">{t.title}</span>
          {t.artist ? <span className="track-artist">{t.artist}</span> : null}
        </div>
        <span className={`source-tag source-${t.source}`}>{SOURCE_LABEL[t.source]}</span>
        <div className="track-actions">
          {t.source === 'bilibili' && (
            <button
              type="button"
              className="btn-import"
              disabled={importingUid !== null || addingUid !== null}
              onClick={() => void handleImport(t)}
            >
              {importingUid === t.uid ? '提交中…' : '入库'}
            </button>
          )}
          <button
            type="button"
            className="btn-add"
            disabled={addingUid !== null || importingUid !== null}
            onClick={() => void handleAdd(t)}
          >
            {addingUid === t.uid ? '点歌中…' : '点歌'}
          </button>
        </div>
      </li>
    ));

  const handleAdd = async (track: SearchTrack) => {
    if (addingUid) return;
    setAddingUid(track.uid);
    try {
      const data = await addToQueue(track);
      // 提示排第几位（含正在唱的）；刚点上立即开唱时不显示位次
      const pos = data.queue.length + (data.current ? 1 : 0);
      const posText = pos > 1 ? `（第 ${pos} 位）` : '';
      showToast(`已点歌${posText}：${track.title}`);
      // 点歌计数已更新，下次进历史页刷新
      historyLoadedRef.current = false;
    } catch (e) {
      showToast(e instanceof Error ? e.message : '点歌失败，请稍后重试');
    } finally {
      setAddingUid(null);
    }
  };

  const handleImport = async (track: SearchTrack) => {
    if (importingUid) return;
    const rawId = track.bvid || track.songid || '';
    const bvid = rawId.match(/BV[0-9A-Za-z]{10}/)?.[0];
    if (!bvid) {
      showToast('这条 B 站视频缺少 BV 号，无法入库');
      return;
    }
    setImportingUid(track.uid);
    try {
      await createKtvJob({
        url: `https://www.bilibili.com/video/${bvid}`,
        mode: 'import',
        autoPublish: true,
      });
      showToast(`已提交入库：${track.title}，完成后自动加入曲库`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '提交入库失败');
    } finally {
      setImportingUid(null);
    }
  };

  const handleAction = useCallback(
    (action: () => Promise<unknown>, fallback: string) => {
      void action().catch((e) => {
        showToast(e instanceof Error ? e.message : fallback);
      });
    },
    [showToast],
  );

  const nextSong = room.queue[0];
  const displayTime = seeking ? localSeek : room.currentTime;
  const displayProgress = room.duration > 0 ? (displayTime / room.duration) * 100 : 0;

  const handleSeekChange = (v: number) => {
    setSeeking(true);
    setLocalSeek(v);
  };

  const handleSeekEnd = async () => {
    setSeeking(false);
    try {
      await seek(localSeek);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '进度调整失败');
    }
  };

  const handleVolumeEnd = async () => {
    setVolDragging(false);
    try {
      await setVolume(localVol);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '音量调整失败');
    }
  };

  const clearHistory = async () => {
    if (!window.confirm('确定清空播放历史吗？清空后无法恢复。')) return;
    try {
      const res = await fetch('/api/history', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error('清空失败');
      setHistory([]);
      showToast('播放历史已清空');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '清空历史失败');
    }
  };

  const allQueue = [
    ...(room.current ? [{ ...room.current, _playing: true as const }] : []),
    ...room.queue.map((q) => ({ ...q, _playing: false as const })),
  ];

  return (
    <div className="mobile-app">
      <header className="mobile-topbar">
        <span className="mobile-topbar-title">KTV 点歌</span>
        <div className="mobile-topbar-actions">
          <Link to="/library" className="mobile-library-link" title="本地曲库管理">
            曲库
          </Link>
          <Link to="/studio" className="mobile-studio-link" title="制作逐字 KTV">
            制作
          </Link>
          <Link to="/settings" className="mobile-settings-link" title="账号登录">
            登录
          </Link>
        </div>
      </header>
      <main className="mobile-content" ref={contentRef}>
        {tab === 'remote' && (
          <div className="tab-remote">
            <div className="status-card">
              <p className="status-kicker">
                <i className={`status-dot ${room.playing ? 'live' : ''}`} aria-hidden />
                {room.current ? (room.playing ? '正在演唱' : '已暂停') : '等待点歌'}
              </p>
              <p className="status-title">{room.current ? room.current.title : '暂未开始播放'}</p>
              <p className="status-sub">{room.current?.artist || '手机扫码点歌，马上开唱'}</p>
              <p className="status-next">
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
                onPointerUp={handleSeekEnd}
                onKeyUp={handleSeekEnd}
                style={{ '--progress': `${displayProgress}%` } as React.CSSProperties}
              />
            </div>

            <div className="control-row-main">
              <button
                type="button"
                className="btn-circle btn-replay"
                onClick={() => handleAction(replay, '重唱失败')}
                disabled={!room.current}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
                <span>重唱</span>
              </button>

              <button
                type="button"
                className={`logo-circle logo-play-toggle ${room.playing ? 'is-playing' : ''}`}
                onClick={() => handleAction(() => togglePlay(displayTime), '操作失败')}
                disabled={!room.current}
                aria-label={room.playing ? '暂停' : '播放'}
              >
                {room.playing ? (
                  <span className="logo-bars" aria-hidden>
                    <i /><i /><i /><i /><i />
                  </span>
                ) : (
                  <Icon name="play" size={46} />
                )}
              </button>

              <button
                type="button"
                className="btn-circle btn-skip"
                onClick={() => handleAction(playNext, '切歌失败')}
              >
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M5 5v14l11-7z" />
                  <path d="M18 5v14h2V5h-2z" />
                </svg>
                <span>切歌</span>
              </button>
            </div>

            <div className="control-row-sub">
              <button type="button" className="action-card" onClick={() => setShowTuning((v) => !v)}>
                <span className="action-icon icon-tune">
                  <Icon name="tune" size={24} />
                </span>
                <span>调音</span>
              </button>
              {room.current ? (
                <Link to="/mobile/lyrics" className="action-card action-lyrics">
                  <span className="action-icon icon-lyrics">
                    <Icon name="lyrics" size={24} />
                  </span>
                  <span>歌词</span>
                </Link>
              ) : (
                <span className="action-card action-lyrics disabled" aria-disabled>
                  <span className="action-icon icon-lyrics">
                    <Icon name="lyrics" size={24} />
                  </span>
                  <span>歌词</span>
                </span>
              )}
            </div>

            {showTuning && (
              <div className="tuning-panel">
                <label>
                  <span className="tuning-label-row">
                    音量
                    <span className="tuning-value">{Math.round(localVol * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    className="progress-slider"
                    min={0}
                    max={1}
                    step={0.01}
                    value={localVol}
                    onChange={(e) => {
                      setVolDragging(true);
                      setLocalVol(Number(e.target.value));
                    }}
                    onPointerUp={handleVolumeEnd}
                    onKeyUp={handleVolumeEnd}
                    style={{ '--progress': `${localVol * 100}%` } as React.CSSProperties}
                  />
                </label>
                <label>
                  播放进度微调
                  <input
                    type="range"
                    className="progress-slider"
                    min={0}
                    max={room.duration || 100}
                    step={0.5}
                    value={displayTime}
                    disabled={!room.current || !room.duration}
                    onChange={(e) => handleSeekChange(Number(e.target.value))}
                    onPointerUp={handleSeekEnd}
                    onKeyUp={handleSeekEnd}
                    style={{ '--progress': `${displayProgress}%` } as React.CSSProperties}
                  />
                </label>
                <p className="tuning-hint">音量实时同步到大屏；拖动进度条可跳转播放位置</p>
              </div>
            )}
          </div>
        )}

        {tab === 'order' && (
          <div className="tab-order">
            <form className="order-search-form" onSubmit={handleSearch}>
              <span className="order-search-icon" aria-hidden>
                <Icon name="search" size={17} />
              </span>
              <input
                ref={searchInputRef}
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
                    searchInputRef.current?.focus();
                  }}
                  aria-label="清除搜索"
                >
                  ×
                </button>
              )}
            </form>

            <div className="source-row">
              <span className="source-row-label">{orderMode === 'search' ? '搜索源' : '浏览'}</span>
              <div className="source-filter-chips">
                {(['local', 'bilibili', 'netease', 'qq'] as const).map((source) => {
                  const active =
                    orderMode === 'search' ? searchSources.includes(source) : browseSource === source;
                  return (
                    <button
                      key={source}
                      type="button"
                      className={`source-chip source-chip-${source} ${active ? 'active' : ''}`}
                      onClick={() => handleSourceChip(source)}
                      aria-pressed={active}
                    >
                      {SOURCE_LABEL[source]}
                    </button>
                  );
                })}
              </div>
            </div>

            {orderMode === 'browse' && !orderPanel && (
              <>
                {browseSource === 'local' ? (
                  <>
                    <div className="local-artist-index-wrap">
                      <button
                        type="button"
                        className="local-artist-index"
                        onClick={openArtists}
                        disabled={artistLoading}
                      >
                        <span className="order-category-icon icon-artist">
                          <Icon name="artist" size={22} />
                        </span>
                        <span className="local-artist-index-copy">
                          <strong>按歌手浏览</strong>
                          <small>先选择歌手，只看该歌手的本地歌曲</small>
                        </span>
                        <span className="local-artist-index-arrow" aria-hidden>
                          ›
                        </span>
                      </button>
                    </div>
                    <p className="local-browse-hint">本地曲库 · 也可直接浏览全部歌曲</p>
                  </>
                ) : browseSource === 'bilibili' ? (
                  <>
                    {favoritesLoading && <p className="list-hint">加载收藏夹…</p>}
                    {!favoritesLoading && favoriteNeedLogin && (
                      <p className="playlist-login-hint">
                        登录 B 站后可查看自己的收藏夹。
                        <Link to="/settings">去登录</Link>
                      </p>
                    )}
                    {!favoritesLoading && !favoriteNeedLogin && biliFavorites.length === 0 && (
                      <p className="list-hint">暂无收藏夹</p>
                    )}
                    {!favoritesLoading && biliFavorites.length > 0 && (
                      <div className="favorite-tabs-bar">
                        <div className="favorite-tabs" role="tablist" aria-label="B站收藏夹">
                          {visibleFavorites.map((favorite) => (
                            <button
                              key={favorite.id}
                              type="button"
                              role="tab"
                              aria-selected={activeFavoriteId === favorite.id}
                              className={`favorite-tab ${activeFavoriteId === favorite.id ? 'active' : ''}`}
                              onClick={() => selectFavorite(favorite)}
                            >
                              <span className="favorite-tab-title">{favorite.title}</span>
                              {favorite.mediaCount != null && (
                                <span className="favorite-tab-count">{favorite.mediaCount}</span>
                              )}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          className="favorite-tabs-config"
                          onClick={openFavoriteConfig}
                          title="配置要展示的收藏夹"
                          aria-label="配置要展示的收藏夹"
                        >
                          <Icon name="tune" size={16} />
                          <span>配置</span>
                        </button>
                      </div>
                    )}
                    {!favoritesLoading &&
                      !favoriteNeedLogin &&
                      biliFavorites.length > 0 &&
                      visibleFavorites.length === 0 && (
                        <p className="favorite-empty-hint">
                          当前没有勾选要展示的收藏夹。
                          <button type="button" onClick={openFavoriteConfig}>
                            去配置
                          </button>
                        </p>
                      )}
                  </>
                ) : (
                  <>
                    <div className="order-categories">
                      <button type="button" className="order-category" onClick={() => setOrderPanel({ kind: 'charts' })}>
                        <span className="order-category-icon icon-chart"><Icon name="chart" size={22} /></span>
                        <span>排行榜</span>
                      </button>
                      <button type="button" className="order-category" onClick={openArtists}>
                        <span className="order-category-icon icon-artist"><Icon name="artist" size={22} /></span>
                        <span>歌手</span>
                      </button>
                      <button type="button" className="order-category" onClick={openPlaylists} disabled={playlistsLoading}>
                        <span className="order-category-icon icon-playlist"><Icon name="playlist" size={22} /></span>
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
                  {orderPanel.kind === 'artists' &&
                    (browseSource === 'local' ? '本地歌手' : '歌手列表')}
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
                        <span className="chart-card-cover chart-card-placeholder"><Icon name="chart" size={30} /></span>
                      )}
                      <span className="chart-card-name">{c.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {orderPanel?.kind === 'artists' && (
              <>
                {browseSource === 'local' && !artistLoading && (
                  <div className="local-artist-filter">
                    <input
                      type="search"
                      value={artistQuery}
                      onChange={(event) => setArtistQuery(event.target.value)}
                      placeholder="搜索歌手"
                      aria-label="搜索本地歌手"
                    />
                    <span>
                      {artistQuery.trim()
                        ? `${visibleArtists.length} / ${artists.length} 位`
                        : `${artists.length} 位歌手`}
                    </span>
                  </div>
                )}
                <ul className="artist-grid">
                  {artistLoading && <li className="list-hint">加载中…</li>}
                  {!artistLoading && visibleArtists.length === 0 && (
                    <li className="list-hint">
                      {artistQuery.trim() ? '没有找到匹配的歌手' : '暂无歌手'}
                    </li>
                  )}
                  {visibleArtists.map((a) => (
                    <li key={a.id}>
                      <button type="button" className="artist-card" onClick={() => selectArtist(a)}>
                        {a.cover ? (
                          <img src={a.cover} alt="" className="artist-avatar" loading="lazy" />
                        ) : (
                          <span className="artist-avatar artist-avatar-placeholder"><Icon name="artist" size={26} /></span>
                        )}
                        <span className="artist-name">{a.name}</span>
                        {a.trackCount != null && (
                          <span className="artist-track-count">{a.trackCount} 首</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
                {artistHasMore && !artistLoading && (
                  <div className="list-hint list-load-more">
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
                  </div>
                )}
              </>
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
                                <span className="playlist-cover playlist-cover-placeholder"><Icon name="playlist" size={30} /></span>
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
                                <span className="playlist-cover playlist-cover-placeholder"><Icon name="playlist" size={30} /></span>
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

            {showTrackList && (
              <ul className="track-list">
                {isTrackPanel ? (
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
            <button
              type="button"
              className="queue-skip-btn"
              disabled={!room.current && room.queue.length === 0}
              onClick={() => handleAction(playNext, '切歌失败')}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16">
                <path d="M5 5v14l11-7z" />
                <path d="M18 5v14h2V5h-2z" />
              </svg>
              <span>切歌{nextSong ? `：${nextSong.title}` : ''}</span>
            </button>
            <div className="queue-head">
              <span>已点 {allQueue.length} 首</span>
              {allQueue.length > 1 && <span className="queue-swipe-hint">左滑歌曲可快速删除</span>}
            </div>
            <ul className="queue-list">
              {allQueue.length === 0 && <li className="list-hint">还没有已点歌曲</li>}
              {allQueue.map((item, idx) => (
                <li key={item.id}>
                  {(() => {
                    const row = (
                      <div className={`queue-item ${item._playing ? 'playing' : ''}`}>
                        <div className="queue-item-info">
                          <span className="queue-item-title">
                            {item._playing && <em className="now-badge">演唱中</em>}
                            {!item._playing && idx === 1 && <em className="next-badge">下一首</em>}
                            {item.title}
                          </span>
                          <span className="queue-item-artist">{item.artist}</span>
                        </div>
                        {!item._playing && (
                          <div className="queue-actions">
                            <button
                              type="button"
                              className="btn-pin"
                              disabled={idx === 1}
                              title="顶为下一首"
                              onClick={() => handleAction(() => pinItem(item.id), '置顶失败')}
                            >
                              插播
                            </button>
                            <button
                              type="button"
                              className="btn-del"
                              onClick={() => handleAction(() => removeItem(item.id), '删除失败')}
                            >
                              删除
                            </button>
                          </div>
                        )}
                      </div>
                    );
                    return item._playing ? (
                      row
                    ) : (
                      <SwipeRow
                        onDelete={() => handleAction(() => removeItem(item.id), '删除失败')}
                      >
                        {row}
                      </SwipeRow>
                    );
                  })()}
                </li>
              ))}
            </ul>
          </div>
        )}

        {tab === 'history' && (
          <div className="tab-history">
            <div className="history-toolbar">
              <div className="history-sort-row">
                <button
                  type="button"
                  className={`history-sort-chip ${historySort === 'played' ? 'active' : ''}`}
                  onClick={() => setHistorySort('played')}
                >
                  最近播放
                </button>
                <button
                  type="button"
                  className={`history-sort-chip ${historySort === 'frequent' ? 'active' : ''}`}
                  onClick={() => setHistorySort('frequent')}
                >
                  常点歌曲
                </button>
              </div>
              {history.length > 0 && (
                <button type="button" className="history-clear" onClick={clearHistory}>
                  清空
                </button>
              )}
            </div>
            <p className="history-note">
              {historySort === 'frequent'
                ? '按点歌次数排序，越常点越靠前'
                : '按最近播放时间排序'}
            </p>
            <ul className="history-list">
              {historyLoading && <li className="list-hint">加载中…</li>}
              {!historyLoading && history.length === 0 && (
                <li className="history-empty">
                  <span className="history-empty-icon">
                    <Icon name="history" size={34} />
                  </span>
                  <span>{historySort === 'frequent' ? '还没有常点的歌曲' : '还没有播放历史'}</span>
                  <small>点过的歌会留在这里，方便下次再点</small>
                </li>
              )}
              {!historyLoading &&
                history.map((item) => (
                <li key={item.historyKey} className="track-item">
                  <div className="track-info">
                    <span className="track-title">{item.title}</span>
                    <span className="track-artist">{item.artist}</span>
                    <span className="track-meta">
                      {historySort === 'frequent'
                        ? [
                            item.orderCount > 0 ? `点过 ${item.orderCount} 次` : '',
                            item.playCount > 0 ? `唱过 ${item.playCount} 次` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : relativeTime(item.lastPlayedAt)}
                    </span>
                  </div>
                  <span className={`source-tag source-${item.source}`}>
                    {SOURCE_LABEL[item.source] ?? item.source}
                  </span>
                  <button
                    type="button"
                    className="btn-add"
                    disabled={addingUid !== null}
                    onClick={() => handleAdd(item)}
                  >
                    {addingUid === item.uid ? '点歌中…' : '点歌'}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </main>

      <nav className="mobile-nav">
        <button type="button" className={tab === 'order' ? 'active' : ''} onClick={() => setTab('order')}>
          <span className="nav-icon"><Icon name="mic" size={22} /></span>
          <span>点歌</span>
        </button>
        <button type="button" className={tab === 'remote' ? 'active' : ''} onClick={() => setTab('remote')}>
          <span className="nav-icon"><Icon name="remote" size={22} /></span>
          <span>遥控</span>
        </button>
        <button type="button" className={tab === 'queue' ? 'active' : ''} onClick={() => setTab('queue')}>
          <span className="nav-icon"><Icon name="queue" size={22} /></span>
          <span>已点</span>
          {allQueue.length > 0 && <em className="nav-badge">{allQueue.length}</em>}
        </button>
        <button type="button" className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>
          <span className="nav-icon"><Icon name="history" size={22} /></span>
          <span>历史</span>
        </button>
      </nav>

      {favoriteConfigOpen && (
        <div
          className="favorite-config-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setFavoriteConfigOpen(false);
          }}
        >
          <section
            className="favorite-config-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="favorite-config-title"
          >
            <div className="favorite-config-head">
              <div>
                <h2 id="favorite-config-title">显示收藏夹</h2>
                <p>勾选要在点歌页展示的 B 站收藏夹</p>
              </div>
              <button
                type="button"
                className="favorite-config-close"
                onClick={() => setFavoriteConfigOpen(false)}
                aria-label="关闭收藏夹配置"
              >
                ×
              </button>
            </div>

            <ul className="favorite-config-list">
              {biliFavorites.map((favorite) => {
                const checked = favoriteDraft.includes(favorite.id);
                return (
                  <li key={favorite.id}>
                    <label className={`favorite-config-item ${checked ? 'is-checked' : ''}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleFavoriteDraft(favorite.id)}
                      />
                      {favorite.cover ? (
                        <img src={favorite.cover} alt="" className="favorite-config-cover" loading="lazy" />
                      ) : (
                        <span className="favorite-config-cover favorite-config-cover-placeholder">
                          <Icon name="favorite" size={20} />
                        </span>
                      )}
                      <span className="favorite-config-info">
                        <strong>{favorite.title}</strong>
                        {favorite.mediaCount != null && (
                          <small>{favorite.mediaCount} 个视频</small>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>

            <div className="favorite-config-actions">
              <button
                type="button"
                className="favorite-config-secondary"
                onClick={() => setFavoriteDraft(biliFavorites.map((favorite) => favorite.id))}
              >
                全选
              </button>
              <button type="button" className="favorite-config-primary" onClick={saveFavoriteConfig}>
                保存配置
              </button>
            </div>
          </section>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
