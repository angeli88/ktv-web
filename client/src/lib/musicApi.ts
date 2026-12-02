import type {
  ArtistItem,
  BiliFavoriteItem,
  ChartItem,
  MusicSource,
  PlayableTrack,
  PlaylistListResult,
  SearchTrack,
} from '../types';

export interface SearchTracksResult {
  tracks: SearchTrack[];
  hasMore: boolean;
  page: number;
}

export interface TracksPageResult {
  tracks: SearchTrack[];
  hasMore: boolean;
  page: number;
  error?: string;
}

async function parseApiJson<T>(res: Response, fallbackError: string): Promise<T> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((json as { error?: string }).error || fallbackError);
  }
  return json as T;
}

export async function searchTracks(
  keyword: string,
  sources: MusicSource[] = ['local', 'bilibili'],
  page = 1,
): Promise<SearchTracksResult> {
  const kw = keyword.trim();
  if (!kw) return { tracks: [], hasMore: false, page: 1 };

  const valid = sources.filter((s) => s === 'netease' || s === 'qq' || s === 'bilibili' || s === 'local');
  if (!valid.length) return { tracks: [], hasMore: false, page: 1 };

  const params = new URLSearchParams({
    keyword: kw,
    sources: valid.join(','),
    page: String(Math.max(1, page)),
  });
  const res = await fetch(`/api/music/search?${params}`);
  const json = await parseApiJson<SearchTracksResult>(res, '搜索失败');
  return {
    tracks: Array.isArray(json.tracks) ? json.tracks : [],
    hasMore: Boolean(json.hasMore),
    page: typeof json.page === 'number' ? json.page : page,
  };
}

export async function fetchLocalTracks(
  page = 1,
  keyword = '',
  artist = '',
): Promise<TracksPageResult & { total?: number }> {
  const params = new URLSearchParams({
    q: keyword.trim(),
    page: String(Math.max(1, page)),
  });
  if (artist.trim()) params.set('artist', artist.trim());
  const res = await fetch(`/api/local/search?${params}`);
  const json = await parseApiJson<TracksPageResult & { total?: number }>(res, '加载本地曲库失败');
  return {
    tracks: Array.isArray(json.tracks) ? json.tracks : [],
    hasMore: Boolean(json.hasMore),
    page: typeof json.page === 'number' ? json.page : page,
    total: typeof json.total === 'number' ? json.total : undefined,
    error: typeof json.error === 'string' ? json.error : undefined,
  };
}

export async function fetchLocalArtists(): Promise<{
  artists: ArtistItem[];
  total: number;
}> {
  const res = await fetch('/api/local/artists');
  const json = await parseApiJson<{ artists?: ArtistItem[]; total?: number }>(
    res,
    '加载本地歌手失败',
  );
  return {
    artists: Array.isArray(json.artists) ? json.artists : [],
    total: typeof json.total === 'number' ? json.total : 0,
  };
}

export async function renameLocalTrack(
  id: number,
  name: string,
): Promise<{ id: number; name: string; oldName?: string; title?: string; artist?: string }> {
  const res = await fetch(`/api/local/tracks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  return parseApiJson(res, '修改文件名失败');
}

export async function updateLocalTrackArtist(
  id: number,
  input: { artist?: string; reset?: boolean },
): Promise<{
  id: number;
  name: string;
  title: string;
  artist: string;
  artistCustomized: boolean;
}> {
  const res = await fetch(`/api/local/tracks/${encodeURIComponent(id)}/artist`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseApiJson(res, '设置歌手失败');
}

export async function deleteLocalTrack(
  id: number,
): Promise<{ id: number; name: string; deletedFiles?: string[] }> {
  const res = await fetch(`/api/local/tracks/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return parseApiJson(res, '删除视频失败');
}

export async function fetchChartList(source: MusicSource): Promise<ChartItem[]> {
  const res = await fetch(`/api/music/charts?source=${source}`);
  const json = await parseApiJson<{ charts?: ChartItem[] }>(res, '加载榜单失败');
  return Array.isArray(json.charts) ? json.charts : [];
}

export async function fetchChartTracks(
  source: MusicSource,
  chartId: string,
  page = 1,
): Promise<TracksPageResult> {
  const params = new URLSearchParams({
    source,
    page: String(Math.max(1, page)),
  });
  const res = await fetch(`/api/music/charts/${encodeURIComponent(chartId)}/tracks?${params}`);
  const json = await parseApiJson<TracksPageResult>(res, '加载榜单歌曲失败');
  return {
    tracks: Array.isArray(json.tracks) ? json.tracks : [],
    hasMore: Boolean(json.hasMore),
    page: typeof json.page === 'number' ? json.page : page,
    error: typeof json.error === 'string' ? json.error : undefined,
  };
}

export async function fetchArtistList(
  source: MusicSource,
  page = 1,
  options: { area?: number; type?: number } = {},
): Promise<{ artists: ArtistItem[]; hasMore: boolean; page: number }> {
  const params = new URLSearchParams({
    source,
    page: String(Math.max(1, page)),
  });
  if (options.area != null) params.set('area', String(options.area));
  if (options.type != null) params.set('type', String(options.type));
  const res = await fetch(`/api/music/artists?${params}`);
  const json = await parseApiJson<{
    artists?: ArtistItem[];
    hasMore?: boolean;
    page?: number;
  }>(res, '加载歌手失败');
  return {
    artists: Array.isArray(json.artists) ? json.artists : [],
    hasMore: Boolean(json.hasMore),
    page: typeof json.page === 'number' ? json.page : page,
  };
}

export async function fetchArtistTracks(
  source: MusicSource,
  artistId: string,
  page = 1,
): Promise<TracksPageResult> {
  const params = new URLSearchParams({
    source,
    page: String(Math.max(1, page)),
  });
  const res = await fetch(`/api/music/artists/${encodeURIComponent(artistId)}/tracks?${params}`);
  const json = await parseApiJson<TracksPageResult>(res, '加载歌手歌曲失败');
  return {
    tracks: Array.isArray(json.tracks) ? json.tracks : [],
    hasMore: Boolean(json.hasMore),
    page: typeof json.page === 'number' ? json.page : page,
  };
}

export async function fetchPlaylistList(source: MusicSource): Promise<PlaylistListResult> {
  const res = await fetch(`/api/music/playlists?source=${source}`);
  const json = await parseApiJson<{
    mine?: PlaylistListResult['mine'];
    recommended?: PlaylistListResult['recommended'];
    needLogin?: boolean;
    playlists?: PlaylistListResult['mine'];
  }>(res, '加载歌单失败');
  if (Array.isArray(json.mine) || Array.isArray(json.recommended)) {
    return {
      mine: Array.isArray(json.mine) ? json.mine : [],
      recommended: Array.isArray(json.recommended) ? json.recommended : [],
      needLogin: Boolean(json.needLogin),
    };
  }
  const legacy = Array.isArray(json.playlists) ? json.playlists : [];
  return { mine: [], recommended: legacy, needLogin: Boolean(json.needLogin) };
}

export async function fetchPlaylistTracks(
  source: MusicSource,
  playlistId: string,
  page = 1,
  options: { dirid?: number; scope?: 'mine' | 'recommended' } = {},
): Promise<TracksPageResult> {
  const params = new URLSearchParams({
    source,
    page: String(Math.max(1, page)),
  });
  if (options.dirid != null) params.set('dirid', String(options.dirid));
  if (options.scope === 'mine') params.set('scope', 'mine');
  const res = await fetch(`/api/music/playlists/${encodeURIComponent(playlistId)}/tracks?${params}`);
  const json = await parseApiJson<TracksPageResult>(res, '加载歌单歌曲失败');
  return {
    tracks: Array.isArray(json.tracks) ? json.tracks : [],
    hasMore: Boolean(json.hasMore),
    page: typeof json.page === 'number' ? json.page : page,
    error: typeof json.error === 'string' ? json.error : undefined,
  };
}

export async function fetchBiliFavorites(): Promise<{
  favorites: BiliFavoriteItem[];
  needLogin: boolean;
}> {
  const res = await fetch('/api/music/bilibili/favorites');
  const json = await parseApiJson<{ favorites?: BiliFavoriteItem[]; needLogin?: boolean }>(
    res,
    '加载收藏夹失败',
  );
  return {
    favorites: Array.isArray(json.favorites) ? json.favorites : [],
    needLogin: Boolean(json.needLogin),
  };
}

export async function fetchBiliFavoriteTracks(
  mediaId: number,
  page = 1,
): Promise<TracksPageResult> {
  const params = new URLSearchParams({ page: String(Math.max(1, page)) });
  const res = await fetch(
    `/api/music/bilibili/favorites/${encodeURIComponent(mediaId)}/tracks?${params}`,
  );
  const json = await parseApiJson<TracksPageResult>(res, '加载收藏夹歌曲失败');
  return {
    tracks: Array.isArray(json.tracks) ? json.tracks : [],
    hasMore: Boolean(json.hasMore),
    page: typeof json.page === 'number' ? json.page : page,
    error: typeof json.error === 'string' ? json.error : undefined,
  };
}

export async function fetchTrackDetails(track: SearchTrack): Promise<PlayableTrack> {
  const res = await fetch('/api/music/details', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track }),
  });
  const json = await parseApiJson<{ track?: PlayableTrack }>(res, '加载失败');
  if (!json.track?.audioUrl && !json.track?.videoUrl) {
    const label = track.source === 'qq' ? 'QQ 音乐' : track.source === 'bilibili' ? 'Bilibili' : track.source === 'local' ? '本地曲库' : '网易云';
    throw new Error(`${label}未获取到播放链接`);
  }
  return json.track;
}
