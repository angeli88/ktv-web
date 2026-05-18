export type MusicSource = 'netease' | 'migu' | 'qq' | 'kuwo';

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
}

export interface PlayableTrack extends SearchTrack {
  audioUrl?: string | null;
  lrc?: string | null;
  detailsLoaded?: boolean;
}

export interface QueueItem extends SearchTrack {
  id: string;
  addedAt: number;
}

export interface RoomState {
  queue: QueueItem[];
  current: QueueItem | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  originalVocal: boolean;
}

export interface LrcLine {
  time: number;
  text: string;
}

export type MobileTab = 'order' | 'remote' | 'queue';
