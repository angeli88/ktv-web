export type MusicSource = 'netease' | 'qq' | 'bilibili' | 'local';

export interface SearchTrack {
  uid: string;
  source: MusicSource;
  songid?: string;
  title: string;
  artist: string;
  artistCustomized?: boolean;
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
  trackCount?: number;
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

export type KtvJobStatus = 'queued' | 'running' | 'completed' | 'failed';
export type KtvStageStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface KtvStage {
  key: string;
  label: string;
  status: KtvStageStatus;
  startedAt?: number | null;
  finishedAt?: number | null;
  message?: string;
}

export interface KtvJob {
  id: string;
  url: string;
  mode?: 'ktv' | 'import';
  sourceKind?: 'url' | 'local';
  sourceLocalId?: number | null;
  sourceName?: string | null;
  autoPublish?: boolean;
  status: KtvJobStatus;
  stage: string;
  stageLabel?: string;
  progress: number;
  message?: string;
  createdAt: number;
  updatedAt: number;
  startedAt?: number | null;
  finishedAt?: number | null;
  request: {
    title?: string;
    artist?: string;
    language?: string;
    lyrics?: string | null;
  };
  song?: {
    title?: string;
    artist?: string;
    duration?: number;
    cover?: string | null;
    provider?: string;
    providerId?: string;
  };
  lyrics?: {
    provider?: string;
    synced?: boolean;
    lines?: string[];
  };
  language?: string;
  quality?: {
    coverage?: number;
    fallbackLines?: number;
    fallbackRuns?: number;
    aligner?: {
      engine?: string;
      model?: string;
      device?: string;
      segmented?: boolean;
      timestampCorrections?: number;
    };
    warnings?: string[];
  };
  stages?: KtvStage[];
  artifacts?: Record<string, string | null>;
  files?: Record<string, string>;
  local?: {
    id?: number;
    name?: string;
    path?: string;
    replaced?: boolean;
    publishedAt?: number;
  };
  publishError?: {
    message: string;
    at?: number;
  } | null;
  error?: { code: string; message: string } | null;
}

export interface KtvHealth {
  ok: boolean;
  checks: {
    ffmpeg: boolean;
    ffprobe: boolean;
    bilibiliBridge: boolean;
    pipelinePython: boolean;
    localLibrary?: boolean;
    assFilter?: boolean;
    qwenAligner?: boolean;
    fasterWhisper?: boolean;
    audioSeparator?: boolean;
    ytdlp?: boolean;
  };
  python: string;
  pipelineDir: string;
  aligner?: string;
  qwenModel?: string;
  whisperModel: string;
  separatorModel: string;
  concurrency: number;
  venv?: boolean;
  detail?: string | null;
  hint?: string | null;
}

export interface KtvLyricCandidate {
  key: string;
  source: 'netease' | 'qq' | 'lrclib';
  provider: string;
  providerId: string;
  title: string;
  artist: string;
  duration?: number | null;
  synced?: boolean | null;
  score?: number | null;
}

export interface KtvLyricsSearchResult {
  keyword: string;
  candidates: KtvLyricCandidate[];
  errors: string[];
}

export interface KtvSelectedLyric {
  provider: string;
  providerId?: string | null;
  trackName?: string;
  artistName?: string;
  duration?: number | null;
  synced?: boolean;
  lines: string[];
  raw?: string;
}
