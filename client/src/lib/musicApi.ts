import type {
  ArtistItem,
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
  sources: MusicSource[] = ['netease', 'qq'],
  page = 1,
): Promise<SearchTracksResult> {
  const kw = keyword.trim();
  if (!kw) return { tracks: [], hasMore: false, page: 1 };

  const valid = sources.filter((s) => s === 'netease' || s === 'qq');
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

export async function fetchTrackDetails(track: SearchTrack): Promise<PlayableTrack> {
  const res = await fetch('/api/music/details', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track }),
  });
  const json = await parseApiJson<{ track?: PlayableTrack }>(res, '加载失败');
  if (!json.track?.audioUrl) {
    throw new Error(`${track.source === 'qq' ? 'QQ 音乐' : '网易云'}未获取到播放链接`);
  }
  return json.track;
}
