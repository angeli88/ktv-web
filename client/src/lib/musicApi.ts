import type { MusicSource, PlayableTrack, SearchTrack } from '../types';

const SEARCH_LIMIT = 15;

export async function searchTracks(keyword: string, sources: MusicSource[] = ['netease', 'migu', 'qq']): Promise<SearchTrack[]> {
  const kw = keyword.trim();
  if (!kw) return [];

  const tasks: Promise<SearchTrack[]>[] = [];
  if (sources.includes('netease')) tasks.push(searchNetease(kw));
  if (sources.includes('migu')) tasks.push(searchMigu(kw));
  if (sources.includes('qq')) tasks.push(searchQQ(kw));
  if (sources.includes('kuwo')) tasks.push(searchKuwo(kw));

  const results = await Promise.all(tasks);
  return interleave(results);
}

function interleave(groups: SearchTrack[][]): SearchTrack[] {
  const out: SearchTrack[] = [];
  const seen = new Set<string>();
  let i = 0;
  let added = true;
  while (added) {
    added = false;
    for (const g of groups) {
      if (i < g.length) {
        const t = g[i];
        if (!seen.has(t.uid)) {
          seen.add(t.uid);
          out.push(t);
        }
        added = true;
      }
    }
    i++;
  }
  return out;
}

async function searchNetease(kw: string): Promise<SearchTrack[]> {
  const url = `https://api.vkeys.cn/v2/music/netease?word=${encodeURIComponent(kw)}&page=1&num=${SEARCH_LIMIT}`;
  try {
    const res = await fetch(url);
    const json = await res.json();
    if (json.code !== 200 || !Array.isArray(json.data)) return [];
    return json.data.map((it: { id: string; song: string; singer: string; album?: string; cover?: string }, idx: number) => ({
      uid: `netease-${it.id}`,
      source: 'netease' as const,
      songid: String(it.id),
      title: it.song || '',
      artist: it.singer || '',
      album: it.album || '',
      cover: it.cover || null,
      keyword: kw,
      displayIndex: idx + 1,
    }));
  } catch {
    return [];
  }
}

async function searchMigu(kw: string): Promise<SearchTrack[]> {
  const url = `https://api.xcvts.cn/api/music/migu?gm=${encodeURIComponent(kw)}&n=&num=${SEARCH_LIMIT}&type=json`;
  try {
    const res = await fetch(url);
    const json = await res.json();
    if (json.code !== 200 || !Array.isArray(json.data)) return [];
    return json.data.map((it: { n: number; title: string; singer: string }) => ({
      uid: `migu-${kw}-${it.n}-${it.title}`,
      source: 'migu' as const,
      title: it.title || '',
      artist: it.singer || '',
      keyword: kw,
      displayIndex: it.n || 0,
    }));
  } catch {
    return [];
  }
}

async function searchQQ(kw: string): Promise<SearchTrack[]> {
  const url = `https://tang.api.s01s.cn/music_open_api.php?msg=${encodeURIComponent(kw)}&type=json`;
  try {
    const res = await fetch(url);
    const json = await res.json();
    const data = Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : [];
    return data.slice(0, SEARCH_LIMIT).map(
      (it: { song_mid: string; song_title: string; singer_name: string }, idx: number) => ({
        uid: `qq-${it.song_mid}`,
        source: 'qq' as const,
        songid: it.song_mid,
        qqId: it.song_mid,
        songMid: it.song_mid,
        title: it.song_title || '',
        artist: it.singer_name || '',
        keyword: kw,
        qqSearchKey: kw,
        displayIndex: idx + 1,
      }),
    );
  } catch {
    return [];
  }
}

async function searchKuwo(kw: string): Promise<SearchTrack[]> {
  const url = `https://kw-api.cenguigui.cn/?name=${encodeURIComponent(kw)}&page=1&limit=${SEARCH_LIMIT}`;
  try {
    const res = await fetch(url);
    const json = await res.json();
    if (json.code !== 200 || !Array.isArray(json.data)) return [];
    return json.data.map((it: { rid: string; name: string; artist: string; album?: string; pic?: string }, idx: number) => ({
      uid: `kuwo-${it.rid}`,
      source: 'kuwo' as const,
      songid: String(it.rid),
      title: it.name || '',
      artist: it.artist || '',
      album: it.album || '',
      cover: it.pic || null,
      keyword: kw,
      displayIndex: idx + 1,
    }));
  } catch {
    return [];
  }
}

export async function fetchTrackDetails(track: SearchTrack): Promise<PlayableTrack> {
  const playable: PlayableTrack = { ...track, detailsLoaded: false, audioUrl: null, lrc: null };
  switch (track.source) {
    case 'netease':
      await fetchNeteaseDetails(playable);
      break;
    case 'migu':
      await fetchMiguDetails(playable);
      break;
    case 'qq':
      await fetchQQDetails(playable);
      break;
    case 'kuwo':
      await fetchKuwoDetails(playable);
      break;
  }
  return playable;
}

async function fetchNeteaseDetails(track: PlayableTrack) {
  const metingApi = `https://api.qijieya.cn/meting/?type=song&id=${encodeURIComponent(track.songid || '')}`;
  const res = await fetch(metingApi);
  const j = await res.json();
  if (!Array.isArray(j) || !j.length) throw new Error('netease detail empty');
  const d = j[0];
  track.title = d.name || track.title;
  track.artist = d.artist || track.artist;
  track.audioUrl = d.url || null;
  track.cover = d.pic || track.cover;
  const lyricApi = `https://api.vkeys.cn/v2/music/netease/lyric?id=${encodeURIComponent(track.songid || '')}`;
  try {
    const lr = await fetch(lyricApi);
    const lj = await lr.json();
    if (lj?.code === 200 && lj.data?.lrc) track.lrc = lj.data.lrc;
  } catch {
    /* ignore */
  }
  track.detailsLoaded = true;
}

async function fetchMiguDetails(track: PlayableTrack) {
  const num = 20;
  const url = `https://api.xcvts.cn/api/music/migu?gm=${encodeURIComponent(track.keyword || track.title)}&n=${encodeURIComponent(track.displayIndex || 1)}&num=${num}&type=json`;
  const res = await fetch(url);
  const j = await res.json();
  if (j.code !== 200) throw new Error('migu detail');
  track.title = j.title || track.title;
  track.artist = j.singer || track.artist;
  track.cover = j.cover || track.cover;
  track.audioUrl = j.music_url || null;
  if (j.lrc_url) {
    try {
      const r = await fetch(j.lrc_url);
      track.lrc = await r.text();
    } catch {
      /* ignore */
    }
  }
  track.detailsLoaded = true;
}

async function fetchQQDetails(track: PlayableTrack) {
  const msg = (track.qqSearchKey || track.keyword || `${track.title} ${track.artist}`).trim();
  const mid = track.qqId || track.songMid || track.songid || '';
  const url = `https://tang.api.s01s.cn/music_open_api.php?msg=${encodeURIComponent(msg)}&type=json&mid=${encodeURIComponent(mid)}`;
  const res = await fetch(url);
  const d = await res.json();
  if (!d?.song_mid) throw new Error('qq detail');
  track.title = d.song_title || track.title;
  track.artist = d.singer_name || track.artist;
  track.cover = d.album_pic || track.cover;
  track.audioUrl =
    d.song_play_url_sq ||
    d.song_play_url_hq ||
    d.song_play_url_standard ||
    d.song_play_url ||
    null;
  track.lrc = d.song_lyric || d.lyric || null;
  track.detailsLoaded = true;
}

async function fetchKuwoDetails(track: PlayableTrack) {
  const api = `https://kw-api.cenguigui.cn/?id=${encodeURIComponent(track.songid || '')}&type=song&level=zp&format=json`;
  const res = await fetch(api);
  const j = await res.json();
  if (!j?.data) throw new Error('kuwo detail');
  const d = j.data;
  track.title = d.name || track.title;
  track.artist = d.artist || track.artist;
  track.cover = d.pic || track.cover;
  track.audioUrl = d.url || null;
  track.lrc = d.lyric || null;
  track.detailsLoaded = true;
}
