export type MusicSource = 'netease' | 'qq' | 'bilibili' | 'local';

export interface SearchTrack {
  uid: string;
  source: MusicSource;
  songid?: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string | null;
  keyword?: string;
  displayIndex?: number;
  qqSearchKey?: string;
  qqId?: string;
  songMid?: string;
  bvid?: string;
  localId?: number;
  localName?: string;
  mediaType?: 'audio' | 'video';
}

export interface PlayableTrack extends SearchTrack {
  audioUrl?: string | null;
  videoUrl?: string | null;
  lrc?: string | null;
  detailsLoaded?: boolean;
}

export interface QueueItem extends SearchTrack {
  id: string;
  addedAt: number;
}

export interface HistoryItem extends SearchTrack {
  historyKey: string;
  orderCount: number;
  playCount: number;
  lastOrderedAt: number;
  lastPlayedAt: number;
}

export interface RoomState {
  queue: QueueItem[];
  current: QueueItem | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  originalVocal: boolean;
  volume: number;
}

export interface LrcLine {
  time: number;
  text: string;
}

export type MobileTab = 'order' | 'remote' | 'queue' | 'history';

export interface ChartItem {
  id: string;
  name: string;
  cover?: string | null;
  source: MusicSource;
}

export interface ArtistItem {
  id: string;
  name: string;
  cover?: string | null;
  source: MusicSource;
  mid?: string;
}

export interface PlaylistItem {
  id: string;
  name: string;
  cover?: string | null;
  trackCount?: number;
  source: MusicSource;
  /** QQ 自建歌单目录 ID，拉取歌曲时需要 */
  dirid?: number;
}

export interface PlaylistListResult {
  mine: PlaylistItem[];
  recommended: PlaylistItem[];
  needLogin: boolean;
}

export interface BiliFavoriteItem {
  id: number;
  title: string;
  cover?: string | null;
  mediaCount?: number;
}
