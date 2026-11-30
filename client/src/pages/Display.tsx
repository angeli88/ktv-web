import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LyricsScroller } from '../components/LyricsScroller';
import { formatTime, useRoom } from '../hooks/useRoom';
import { fetchTrackDetails } from '../lib/musicApi';
import type { PlayableTrack, QueueItem } from '../types';
import './Display.css';

const MAX_RETRIES = 6;
const PREWARM_LEAD_SEC = 30;
const PREWARM_PLAY_MS = 8000;
const PREWARM_DETAILS_TTL_MS = 2 * 60 * 1000;
const DEFAULT_VOLUME = 0.06;

const VOLUME_STORAGE_KEY = 'ktv-display-volume-v3';
const MUTED_STORAGE_KEY = 'ktv-display-muted-v3';
const VOLUME_DEFAULT_VERSION_KEY = `${VOLUME_STORAGE_KEY}:default-6`;

function clampVolume(v: number) {
  if (!Number.isFinite(v)) return DEFAULT_VOLUME;
  return Math.min(1, Math.max(0, v));
}

function readStoredVolume() {
  try {
    const stored = localStorage.getItem(VOLUME_STORAGE_KEY);
    const hasDefaultMigration = localStorage.getItem(VOLUME_DEFAULT_VERSION_KEY) === '1';
    const raw = stored !== null ? Number(stored) : NaN;
    const valid = Number.isFinite(raw) && raw >= 0 && raw <= 1;
    if (!hasDefaultMigration) {
      const legacyDefault = !valid || raw === 1 || Math.abs(raw - 0.3) < 0.001;
      localStorage.setItem(VOLUME_DEFAULT_VERSION_KEY, '1');
      if (legacyDefault) {
        localStorage.setItem(VOLUME_STORAGE_KEY, String(DEFAULT_VOLUME));
        return DEFAULT_VOLUME;
      }
    }
    if (valid) return raw;
  } catch {
    // ignore
  }
  // 浏览器 1=系统满音量；默认从 6% 起，用户可再调
  return DEFAULT_VOLUME;
}

function readStoredMuted() {
  try {
    return localStorage.getItem(MUTED_STORAGE_KEY) === '1';
  } catch {
    // ignore
  }
  return false;
}

function writeStoredVolume(volume: number, muted: boolean) {
  try {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(clampVolume(volume)));
    localStorage.setItem(MUTED_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // ignore
  }
}

export function Display() {
  const { room, playNext, replay, togglePlay, seek, seekFlagRef, updatePlayerState, setVolume } = useRoom();
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const prewarmVideoRef = useRef<HTMLVideoElement>(null);
  const prewarmAudioRef = useRef<HTMLAudioElement>(null);
  const [playable, setPlayable] = useState<PlayableTrack | null>(null);
  const [loading, setLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [localSeeking, setLocalSeeking] = useState(false);
  const [localSeek, setLocalSeek] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [uiVolume, setUiVolume] = useState(() => readStoredVolume());
  const [uiMuted, setUiMuted] = useState(() => readStoredMuted());
  const lastTrackId = useRef<string | null>(null);
  const lastSyncRef = useRef(0);
  const audioReadyRef = useRef(false);
  const playAttemptRef = useRef(0);
  const loadAttemptRef = useRef(0);
  const loadingTrackIdRef = useRef<string | null>(null);
  const roomPlayingRef = useRef(room.playing);
  const roomCurrentRef = useRef(room.current);
  const playableRef = useRef(playable);
  const wasPlayingRef = useRef(false);
  const ignoreMediaPauseRef = useRef(false);
  const userPausedRef = useRef(false);
  const ignoreVolumeUntilRef = useRef(0);
  const mediaVolumeRef = useRef(readStoredVolume());
  const mediaMutedRef = useRef(readStoredMuted());
  const loadGenRef = useRef(0);
  const prewarmDetailsRef = useRef<{ id: string; details: PlayableTrack; at: number } | null>(null);
  const prewarmTargetIdRef = useRef<string | null>(null);
  const prewarmGenRef = useRef(0);
  const prewarmPlayTimerRef = useRef(0);
  roomPlayingRef.current = room.playing;
  roomCurrentRef.current = room.current;
  playableRef.current = playable;

  const [mobileUrl, setMobileUrl] = useState(() =>
    typeof window !== 'undefined' ? `${window.location.origin}/mobile` : '',
  );

  useEffect(() => {
    // 大屏用 localhost 打开时，二维码要指向局域网 IP 手机才能访问
    const host = window.location.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') return;
    fetch('/api/lan-info')
      .then((r) => r.json())
      .then((data) => {
        if (data?.ip) {
          setMobileUrl(`${window.location.protocol}//${data.ip}:${window.location.port}/mobile`);
        }
      })
      .catch(() => {});
  }, []);

  const duration = room.duration || 0;
  const displayTime = localSeeking ? localSeek : currentTime;
  const progressPct = duration > 0 ? (displayTime / duration) * 100 : 0;
  // B站 DASH：视频轨常无声，需要 video 画面 + audio 音轨双播同步。
  const hasVideo = Boolean(playable?.videoUrl);
  const hasAudio = Boolean(playable?.audioUrl);
  const useVideo = hasVideo && (playable?.mediaType === 'video' || !hasAudio || playable?.source === 'bilibili');
  const useDashAV = Boolean(useVideo && hasVideo && hasAudio && playable?.videoUrl !== playable?.audioUrl);
  const activePlayUrl = useVideo ? playable?.videoUrl : playable?.audioUrl;

  const getMedia = useCallback(() => {
    // 主时钟：DASH 双轨时以视频为准；纯音频时用 audio。
    return (useVideo ? videoRef.current : audioRef.current) as HTMLMediaElement | null;
  }, [useVideo]);

  // 浏览器 volume 只能是相对系统音量的 0~1 倍率，读不到真正的系统音量。
  // 我们记住用户上次调节的倍率，切歌/切音视频源时复用，避免每次回到满音量。
  const shouldIgnoreVolumeSync = useCallback(() => Date.now() < ignoreVolumeUntilRef.current, []);

  const withIgnoredVolumeSync = useCallback((fn: () => void, ms = 500) => {
    ignoreVolumeUntilRef.current = Math.max(ignoreVolumeUntilRef.current, Date.now() + ms);
    try {
      fn();
    } finally {
      ignoreVolumeUntilRef.current = Math.max(ignoreVolumeUntilRef.current, Date.now() + ms);
    }
  }, []);

  const persistPreferredVolume = useCallback((volume: number, muted: boolean) => {
    const vol = clampVolume(volume);
    mediaVolumeRef.current = vol;
    mediaMutedRef.current = muted;
    setUiVolume(vol);
    setUiMuted(muted);
    writeStoredVolume(vol, muted);
  }, []);

  const applyPreferredVolume = useCallback((el: HTMLMediaElement | null | undefined, { muted }: { muted?: boolean } = {}) => {
    if (!el) return;
    const vol = clampVolume(mediaVolumeRef.current);
    const nextMuted = muted ?? mediaMutedRef.current;
    withIgnoredVolumeSync(() => {
      try {
        el.volume = vol;
      } catch {
        // ignore
      }
      try {
        el.muted = nextMuted;
      } catch {
        // ignore
      }
    });
  }, [withIgnoredVolumeSync]);

  const setPlaybackVolume = useCallback((volume: number, muted = false) => {
    persistPreferredVolume(volume, muted);
    applyPreferredVolume(videoRef.current, { muted });
    applyPreferredVolume(audioRef.current, { muted });
  }, [persistPreferredVolume, applyPreferredVolume]);

  // 手机端调音面板改的音量经房间状态同步到大屏
  const lastRoomVolumeRef = useRef(room.volume);
  useEffect(() => {
    const v = room.volume;
    if (!Number.isFinite(v)) return;
    if (Math.abs(v - lastRoomVolumeRef.current) < 0.001) return;
    lastRoomVolumeRef.current = v;
    if (Math.abs(v - mediaVolumeRef.current) < 0.005) return;
    setPlaybackVolume(v, v <= 0);
  }, [room.volume, setPlaybackVolume]);

  // 上报大屏实际音量，让手机端调音面板显示真实值
  useEffect(() => {
    void setVolume(mediaVolumeRef.current).catch(() => {});
  }, [setVolume]);

  const stopMediaElement = useCallback((el: HTMLMediaElement | null | undefined, { clearSrc = false } = {}) => {
    if (!el) return;
    try {
      el.pause();
    } catch {
      // ignore
    }
    try {
      // 临时静音打断残留声；不改 volume，也不写入偏好
      withIgnoredVolumeSync(() => {
        el.muted = true;
      });
    } catch {
      // ignore
    }
    try {
      el.currentTime = 0;
    } catch {
      // ignore
    }
    if (clearSrc) {
      withIgnoredVolumeSync(() => {
        try {
          // 用无效空 data URL 打断 currentSrc，避免旧资源继续解码出声
          el.removeAttribute('src');
          el.src = 'about:blank';
          el.removeAttribute('src');
        } catch {
          el.removeAttribute('src');
        }
        try {
          el.srcObject = null;
        } catch {
          // ignore
        }
        el.removeAttribute('srcObject');
        while (el.firstChild) el.removeChild(el.firstChild);
        try {
          el.load();
        } catch {
          // ignore
        }
      });
    }
  }, [withIgnoredVolumeSync]);

  const stopAllMedia = useCallback(
    (opts?: { clearVideo?: boolean; clearAudio?: boolean }) => {
      const clearVideo = opts?.clearVideo ?? false;
      const clearAudio = opts?.clearAudio ?? false;
      ignoreMediaPauseRef.current = true;
      stopMediaElement(videoRef.current, { clearSrc: clearVideo });
      stopMediaElement(audioRef.current, { clearSrc: clearAudio });
      window.setTimeout(() => {
        ignoreMediaPauseRef.current = false;
      }, 300);
    },
    [stopMediaElement],
  );

  const stopPrewarmMedia = useCallback(() => {
    window.clearTimeout(prewarmPlayTimerRef.current);
    for (const el of [prewarmVideoRef.current, prewarmAudioRef.current]) {
      if (!el) continue;
      try {
        el.pause();
      } catch {
        // ignore
      }
      try {
        el.removeAttribute('src');
        el.load();
      } catch {
        // ignore
      }
    }
  }, []);

  const clearPrewarm = useCallback(() => {
    prewarmGenRef.current += 1;
    prewarmTargetIdRef.current = null;
    prewarmDetailsRef.current = null;
    stopPrewarmMedia();
  }, [stopPrewarmMedia]);

  const loadTrack = useCallback(async (item: QueueItem | null, attempt = 0) => {
    const gen = loadGenRef.current;
    const isStale = () => loadGenRef.current !== gen;
    if (!item) {
      setPlayable(null);
      loadingTrackIdRef.current = null;
      setLoading(false);
      setBuffering(false);
      stopAllMedia({ clearVideo: true, clearAudio: true });
      return;
    }
    if (attempt === 0 && loadingTrackIdRef.current === item.id) return;
    if (attempt === 0) loadingTrackIdRef.current = item.id;

    setLoading(true);
    if (attempt === 0) setLoadError('');
    try {
      const prewarmed = prewarmDetailsRef.current;
      const canUsePrewarmed = Boolean(
        prewarmed &&
        prewarmed.id === item.id &&
        Date.now() - prewarmed.at <= PREWARM_DETAILS_TTL_MS,
      );
      if (prewarmed && prewarmed.id === item.id && !canUsePrewarmed) clearPrewarm();
      const details = canUsePrewarmed ? prewarmed!.details : await fetchTrackDetails(item);
      if (canUsePrewarmed) clearPrewarm();
      if (isStale()) return;
      if (!details.audioUrl && !details.videoUrl) throw new Error('未获取到播放链接');
      setPlayable(details);
      setLoadError('');
      loadAttemptRef.current = 0;
      playAttemptRef.current = 0;
      setLoading(false);
      loadingTrackIdRef.current = null;
    } catch (e) {
      if (isStale()) return;
      console.warn('[display] load track failed:', e);
      if (attempt < MAX_RETRIES) {
        const delay = Math.min(1000 * (attempt + 1), 6000);
        window.setTimeout(() => {
          if (!isStale()) void loadTrack(item, attempt + 1);
        }, delay);
        return;
      }
      const msg = e instanceof Error ? e.message : '歌曲加载失败';
      setLoadError(msg);
      setPlayable({ ...item, audioUrl: null, videoUrl: null, lrc: null });
      setLoading(false);
      loadingTrackIdRef.current = null;
    }
  }, [clearPrewarm, stopAllMedia]);

  const currentId = room.current?.id ?? null;
  const nextQueuedId = room.queue[0]?.id ?? null;

  useEffect(() => {
    if (!currentId || !room.playing || !room.queue[0] || room.queue[0].source !== 'bilibili') return;
    if (!duration || room.currentTime <= 0) return;
    const remaining = duration - room.currentTime;
    if (remaining <= 0 || remaining > PREWARM_LEAD_SEC) return;

    const next = room.queue[0];
    if (prewarmTargetIdRef.current === next.id) return;

    if (prewarmTargetIdRef.current) {
      prewarmDetailsRef.current = null;
      stopPrewarmMedia();
    }
    const gen = ++prewarmGenRef.current;
    prewarmTargetIdRef.current = next.id;

    void fetchTrackDetails(next)
      .then((details) => {
        if (gen !== prewarmGenRef.current) return;
        if (roomCurrentRef.current?.id === next.id) return;
        prewarmDetailsRef.current = { id: next.id, details, at: Date.now() };

        const preVideo = prewarmVideoRef.current;
        const preAudio = prewarmAudioRef.current;
        if (preVideo && details.videoUrl) {
          preVideo.muted = true;
          preVideo.src = details.videoUrl;
          preVideo.load();
          void preVideo.play().catch(() => {});
        }
        if (preAudio && details.audioUrl && details.audioUrl !== details.videoUrl) {
          preAudio.muted = true;
          preAudio.src = details.audioUrl;
          preAudio.load();
          void preAudio.play().catch(() => {});
        }
        window.clearTimeout(prewarmPlayTimerRef.current);
        prewarmPlayTimerRef.current = window.setTimeout(() => {
          try {
            preVideo?.pause();
            preAudio?.pause();
          } catch {
            // ignore
          }
        }, PREWARM_PLAY_MS);
      })
      .catch((e) => {
        if (gen !== prewarmGenRef.current) return;
        console.warn('[display] prewarm next track failed:', e);
      });
  }, [currentId, duration, nextQueuedId, room.currentTime, room.playing, room.queue, stopPrewarmMedia]);

  useEffect(() => {
    const target = prewarmTargetIdRef.current;
    if (!target || target === nextQueuedId || target === currentId) return;
    clearPrewarm();
  }, [clearPrewarm, currentId, nextQueuedId]);

  useEffect(() => () => stopPrewarmMedia(), [stopPrewarmMedia]);

  useEffect(() => {
    const id = currentId;
    if (id === lastTrackId.current) return;
    lastTrackId.current = id;
    loadGenRef.current += 1;
    // 新歌先把加载锁清掉，避免上一首竞态残留的 id 让 loadTrack 误判为重复加载
    loadingTrackIdRef.current = null;
    setCurrentTime(0);
    setPlayable(null);
    setLoadError('');
    // 切歌先停掉上一首的 video/audio，避免视频切音频后旧声还在
    stopAllMedia({ clearVideo: true, clearAudio: true });
    audioReadyRef.current = false;
    if (!room.current) {
      setLoading(false);
      setBuffering(false);
      wasPlayingRef.current = false;
      ignoreMediaPauseRef.current = false;
    } else {
      // 换歌后默认按播放态处理（服务端点歌/切歌已设 playing=true）
      roomPlayingRef.current = true;
      userPausedRef.current = false;
    }
    loadTrack(room.current);
    return () => {
      // 仅在真正切到另一首/卸载时才让加载失效；
      // room.current 引用被刷新（同 id）导致的重建不应打断进行中的加载
      if (lastTrackId.current !== id) {
        loadGenRef.current += 1;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, loadTrack, stopAllMedia]);

  const attemptPlay = useCallback(async () => {
    const gen = loadGenRef.current;
    const media = getMedia();
    const track = playableRef.current;
    const url = track?.videoUrl || track?.audioUrl;
    if (!media || !roomPlayingRef.current || !audioReadyRef.current || !url) return;
    if (userPausedRef.current) return;

    const companion = useDashAV ? audioRef.current : null;

    const playAll = async (opts?: { muted?: boolean }) => {
      const muted = opts?.muted ?? false;
      applyPreferredVolume(media, { muted });
      if (companion) applyPreferredVolume(companion, { muted });
      const tasks = [media.play()];
      if (companion && track?.audioUrl) tasks.push(companion.play());
      await Promise.all(tasks);
    };

    try {
      await playAll();
      playAttemptRef.current = 0;
      setLoadError((prev) => (/拦截|点击页面/.test(prev) ? '' : prev));
      return;
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      const msg = e instanceof Error ? e.message : String(e);
      const autoplayBlocked =
        name === 'NotAllowedError' || /user didn.?t interact|autoplay|not allowed/i.test(msg);

      // 浏览器自动播放策略：先静音开播，再立刻恢复声音（KTV 大屏常见兜底）
      if (autoplayBlocked) {
        try {
          await playAll({ muted: true });
          // 尝试解除静音；失败则保留静音画面并提示点击解锁
          applyPreferredVolume(media, { muted: false });
          if (companion) applyPreferredVolume(companion, { muted: false });
          // 若仍被静音锁定，保留 muted 以继续画面，并提示一次点击解锁
          if (media.muted) {
            setLoadError('浏览器拦截了自动出声，点击页面任意处恢复声音');
          } else {
            setLoadError((prev) => (/拦截|点击页面/.test(prev) ? '' : prev));
          }
          playAttemptRef.current = 0;
          return;
        } catch (mutedErr) {
          console.warn('[display] muted autoplay failed:', mutedErr);
          setLoadError('点击页面开始播放');
        }
      } else {
        console.warn('[display] play failed:', e);
      }

      if (playAttemptRef.current < MAX_RETRIES) {
        playAttemptRef.current += 1;
        const delay = Math.min(800 * playAttemptRef.current, 5000);
        window.setTimeout(() => {
          if (loadGenRef.current === gen) void attemptPlay();
        }, delay);
        return;
      }
      playAttemptRef.current = 0;
      audioReadyRef.current = false;
      setBuffering(true);
      media.load();
      companion?.load();
    }
  }, [getMedia, useDashAV, applyPreferredVolume]);

  useEffect(() => {
    const media = getMedia();
    if (!media || !activePlayUrl) return;
    const companion = useDashAV ? audioRef.current : null;

    audioReadyRef.current = false;
    setBuffering(true);
    playAttemptRef.current = 0;
    ignoreMediaPauseRef.current = true;

    let cancelled = false;
    let primaryReady = false;
    let companionReady = !companion;

    const maybeReady = () => {
      if (!primaryReady || !companionReady || audioReadyRef.current) return;
      audioReadyRef.current = true;
      setBuffering(false);
      loadAttemptRef.current = 0;
      // 加载换源触发的 pause 不应把房间状态打成暂停
      window.setTimeout(() => {
        ignoreMediaPauseRef.current = false;
      }, 500);
      if (roomPlayingRef.current) void attemptPlay();
    };

    const markPrimaryReady = () => {
      primaryReady = true;
      maybeReady();
    };
    const markCompanionReady = () => {
      companionReady = true;
      maybeReady();
    };

    const onStreamError = () => {
      audioReadyRef.current = false;
      if (loadAttemptRef.current < MAX_RETRIES) {
        loadAttemptRef.current += 1;
        const delay = Math.min(1000 * loadAttemptRef.current, 6000);
        window.setTimeout(() => {
          if (cancelled) return;
          media.load();
          companion?.load();
        }, delay);
        return;
      }
      loadAttemptRef.current = 0;
      const current = roomCurrentRef.current;
      if (current && loadingTrackIdRef.current !== current.id) {
        setLoadError('媒体加载失败，请切歌或重试');
        loadTrack(current);
      }
    };

    media.addEventListener('canplay', markPrimaryReady, { once: true });
    media.addEventListener('canplaythrough', markPrimaryReady, { once: true });
    media.addEventListener('error', onStreamError);
    companion?.addEventListener('canplay', markCompanionReady, { once: true });
    companion?.addEventListener('canplaythrough', markCompanionReady, { once: true });
    companion?.addEventListener('error', onStreamError);

    const fallbackTimer = window.setTimeout(() => {
      if (!audioReadyRef.current && media.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA) {
        primaryReady = true;
        if (companion && companion.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) companionReady = true;
        maybeReady();
      }
    }, 20000);

    media.src = activePlayUrl;
    media.load();
    // 新媒体 ready 前先写回偏好音量，避免沿用 stop 时的临时 muted / 浏览器默认值
    applyPreferredVolume(media, { muted: mediaMutedRef.current });
    if (companion) applyPreferredVolume(companion, { muted: mediaMutedRef.current });
    // 主轨开始加载后再清非活动轨，避免其 load() 竞争打断主轨
    if (companion && playable?.audioUrl) {
      companion.src = playable.audioUrl;
      companion.load();
    } else if (audioRef.current && useVideo && !useDashAV) {
      stopMediaElement(audioRef.current, { clearSrc: true });
    }
    if (!useVideo) {
      stopMediaElement(videoRef.current, { clearSrc: true });
    }

    return () => {
      cancelled = true;
      media.removeEventListener('canplay', markPrimaryReady);
      media.removeEventListener('canplaythrough', markPrimaryReady);
      media.removeEventListener('error', onStreamError);
      companion?.removeEventListener('canplay', markCompanionReady);
      companion?.removeEventListener('canplaythrough', markCompanionReady);
      companion?.removeEventListener('error', onStreamError);
      window.clearTimeout(fallbackTimer);
      // effect 重建/切歌时先停当前绑定，防止旧轨继续播放
      try {
        media.pause();
      } catch {
        // ignore
      }
      try {
        companion?.pause();
      } catch {
        // ignore
      }
    };
  }, [activePlayUrl, attemptPlay, loadTrack, getMedia, useDashAV, useVideo, playable?.audioUrl, stopMediaElement, applyPreferredVolume]);

  // 部分本地曲库是 HEVC/H.265，Chrome(Linux/旧版本) 能读出时长但解不出画面。
  // 这种情况下视频会黑屏但音频继续，给用户明确提示而不是静默黑屏。
  useEffect(() => {
    if (!useVideo || !room.current) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const video = videoRef.current;
      if (cancelled || !video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      if (video.videoWidth > 0) return;
      setLoadError(
        '当前浏览器不支持这个视频编码（HEVC/H.265），请改用 Chrome / Safari，或将视频转码为 H.264',
      );
    }, 2500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [useVideo, currentId, activePlayUrl]);

  useEffect(() => {
    const media = getMedia();
    if (!media || !activePlayUrl) return;
    if (room.playing) {
      // 抽屉/遥控点播放：清掉手动暂停标记后再开播
      userPausedRef.current = false;
      wasPlayingRef.current = true;
      if (audioReadyRef.current) void attemptPlay();
    } else {
      userPausedRef.current = true;
      // 程序化 pause 时忽略 video.onPause，避免状态来回打架
      ignoreMediaPauseRef.current = true;
      media.pause();
      videoRef.current?.pause();
      audioRef.current?.pause();
      playAttemptRef.current = 0;
      window.setTimeout(() => {
        ignoreMediaPauseRef.current = false;
      }, 300);
      if (wasPlayingRef.current) {
        wasPlayingRef.current = false;
        if (audioReadyRef.current) {
          const t = media.currentTime;
          if (Number.isFinite(t) && t >= 0) {
            setCurrentTime(t);
            updatePlayerState({
              playing: false,
              currentTime: t,
              duration: media.duration || duration || 0,
            });
          }
        }
      }
    }
  }, [room.playing, activePlayUrl, attemptPlay, updatePlayerState, duration, getMedia, useDashAV]);

  // 仅在自动播放被拦截时，用一次用户手势解锁；不要干扰手动暂停
  useEffect(() => {
    const unlock = () => {
      if (!roomPlayingRef.current || userPausedRef.current) return;
      if (!audioReadyRef.current) return;
      const media = getMedia();
      if (!media) return;
      const needsUnlock = media.muted || Boolean(loadError && /拦截|点击页面/.test(loadError));
      if (!needsUnlock) return;
      void attemptPlay();
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [attemptPlay, getMedia, loadError]);

  useEffect(() => {
    if (!seekFlagRef.current) return;
    const media = getMedia();
    if (!media) return;
    media.currentTime = room.currentTime;
    if (useDashAV && audioRef.current) audioRef.current.currentTime = room.currentTime;
    setCurrentTime(room.currentTime);
    seekFlagRef.current = false;
  }, [room.currentTime, seekFlagRef, getMedia, useDashAV]);

  // 视频原生控制条：同步房间状态 + DASH 音轨
  useEffect(() => {
    if (!useVideo) return;
    const video = videoRef.current;
    if (!video) return;

    const syncCompanion = () => {
      const audio = useDashAV ? audioRef.current : null;
      if (!audio) return;
      if (Math.abs(audio.currentTime - video.currentTime) > 0.3) {
        audio.currentTime = video.currentTime;
      }
      // DASH 视频轨本身无声，控制条音量/静音映射到音轨即可
      withIgnoredVolumeSync(() => {
        audio.volume = video.volume;
        audio.muted = video.muted;
      });
      if (!video.paused && audio.paused) audio.play().catch(() => {});
      if (video.paused && !audio.paused) audio.pause();
    };

    const onPlay = () => {
      syncCompanion();
      userPausedRef.current = false;
      if (!roomPlayingRef.current) {
        togglePlay(video.currentTime);
      }
    };
    const onPause = () => {
      const audio = useDashAV ? audioRef.current : null;
      audio?.pause();
      // 播放到自然结束的 pause 不算用户暂停，交给 onEnded 切歌
      if (video.ended) return;
      if (ignoreMediaPauseRef.current || buffering || loading) return;
      userPausedRef.current = true;
      if (roomPlayingRef.current) {
        togglePlay(video.currentTime);
      }
    };
    const onSeeking = () => {
      const audio = useDashAV ? audioRef.current : null;
      if (audio) audio.currentTime = video.currentTime;
    };
    const onSeeked = () => {
      syncCompanion();
      setCurrentTime(video.currentTime);
      updatePlayerState({
        currentTime: video.currentTime,
        duration: video.duration || duration || 0,
        playing: !video.paused,
      });
    };
    const onVolume = () => {
      // 忽略停播/切歌时的程序化 mute、load 重置，只记录用户手动调节
      if (shouldIgnoreVolumeSync()) return;
      persistPreferredVolume(video.volume, video.muted);
      const audio = useDashAV ? audioRef.current : null;
      if (!audio) return;
      withIgnoredVolumeSync(() => {
        audio.volume = video.volume;
        audio.muted = video.muted;
      });
    };

    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('seeking', onSeeking);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('volumechange', onVolume);
    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('seeking', onSeeking);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('volumechange', onVolume);
    };
  }, [useVideo, useDashAV, togglePlay, updatePlayerState, duration, buffering, loading, persistPreferredVolume, shouldIgnoreVolumeSync, withIgnoredVolumeSync]);

  const handleTimeUpdate = () => {
    const media = getMedia();
    if (!media || seekFlagRef.current || localSeeking) return;
    const t = media.currentTime;
    if (useDashAV && audioRef.current) {
      const avDrift = Math.abs(audioRef.current.currentTime - t);
      if (avDrift > 0.35) audioRef.current.currentTime = t;
    }
    setCurrentTime(t);
    const now = Date.now();
    const drift = Math.abs(t - room.currentTime);
    if (drift > 0.8 || now - lastSyncRef.current > 1000) {
      lastSyncRef.current = now;
      updatePlayerState({
        currentTime: t,
        duration: media.duration || room.duration,
      });
    }
  };

  const handleLoadedMetadata = () => {
    const media = getMedia();
    if (!media) return;
    updatePlayerState({ duration: media.duration, currentTime: media.currentTime });
  };

  const handleEnded = async () => {
    await playNext();
  };

  const handleSeekInput = (v: number) => {
    setLocalSeeking(true);
    setLocalSeek(v);
  };

  const handleSeekCommit = async () => {
    setLocalSeeking(false);
    const media = getMedia();
    if (media) media.currentTime = localSeek;
    if (useDashAV && audioRef.current) audioRef.current.currentTime = localSeek;
    setCurrentTime(localSeek);
    await seek(localSeek);
  };

  const nextSong = room.queue[0];

  const nowTitle = [playable?.title || room.current?.title, playable?.artist || room.current?.artist]
    .filter(Boolean)
    .join(' · ');
  const nextTitle = nextSong
    ? [nextSong.title, nextSong.artist].filter(Boolean).join(' · ')
    : '';
  // 对齐 karaoke playing.html：视频模式用单行居中 tips
  const videoTipsText = !room.current
    ? '暂未开始播放，暂无下一首歌曲'
    : loading || buffering
      ? loading
        ? '正在加载歌曲…'
        : '正在缓冲媒体…'
      : `当前播放：${nowTitle}，${nextTitle ? `下一首：${nextTitle}` : '暂无下一首歌曲'}`;

  useLayoutEffect(() => {
    if (useVideo) {
      const tip = document.querySelector<HTMLElement>('.video-top-tips-text');
      if (!tip) return;
      const overflow = tip.scrollWidth > tip.parentElement!.clientWidth + 4;
      tip.classList.toggle('is-overflow', overflow);
      return;
    }
    const nodes = document.querySelectorAll<HTMLElement>('.header-marquee');
    nodes.forEach((wrap) => {
      const text = wrap.querySelector<HTMLElement>('.header-marquee-text');
      if (!text) return;
      const overflow = text.scrollWidth > wrap.clientWidth + 4;
      text.classList.toggle('is-overflow', overflow);
    });
  }, [useVideo, videoTipsText, playable?.title, playable?.artist, room.current?.title, room.current?.artist, nextSong?.title, nextSong?.artist, loading, buffering]);

  const needsUnlock = Boolean(loadError && /拦截|点击页面/.test(loadError));

  const handleUnlock = useCallback(() => {
    const media = getMedia();
    if (media) applyPreferredVolume(media, { muted: false });
    if (useDashAV && audioRef.current) {
      applyPreferredVolume(audioRef.current, { muted: false });
    }
    void attemptPlay();
  }, [attemptPlay, applyPreferredVolume, getMedia, useDashAV]);

  return (
    <div className={`display-page ${drawerOpen ? 'drawer-open' : ''} ${useVideo ? 'has-video' : ''}`}>
      <div className="display-bg" />
      <div className="display-grid" />

      {useVideo ? (
        <div className="video-top-tips" aria-live="polite">
          <div className="video-top-tips-inner">
            <span className="video-top-tips-text">{videoTipsText}</span>
          </div>
        </div>
      ) : (
        <header className="display-header">
          <div className="brand">
            <span className="brand-icon" aria-hidden>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 1 0-7 0v5A3.5 3.5 0 0 0 12 15Zm6.5-3.5a6.5 6.5 0 0 1-13 0M12 18v3.5M8.5 21.5h7" />
              </svg>
            </span>
            <div>
              <h1>KTV 点歌台</h1>
              <p>扫码点歌 · 大屏同唱</p>
            </div>
          </div>
          <Link to="/settings" className="display-login-link" title="账号登录">
            登录
          </Link>
          <div className="header-now">
            {!room.current ? (
              <span className="header-idle">等待点歌中 · 扫描右侧二维码点歌</span>
            ) : loading || buffering ? (
              <span className="header-idle">{loading ? '正在加载歌曲…' : '正在缓冲媒体…'}</span>
            ) : (
              <div className="header-tracks">
                <div className="header-track header-track-now">
                  <span className="header-track-label">正在播放</span>
                  <div className="header-marquee">
                    <span className="header-marquee-text">{nowTitle}</span>
                  </div>
                </div>
                <div className="header-track header-track-next">
                  <span className="header-track-label">下一首</span>
                  {nextSong ? (
                    <div className="header-marquee">
                      <span className="header-marquee-text header-song-next">{nextTitle}</span>
                    </div>
                  ) : (
                    <span className="header-next-empty">暂无下一首</span>
                  )}
                </div>
              </div>
            )}
          </div>
        </header>
      )}

      <div className="qr-float">
        <p className="qr-label">手机扫码点歌</p>
        {mobileUrl && <QRCodeSVG value={mobileUrl} size={100} bgColor="#ffffff" fgColor="#1a1a2e" level="M" />}
      </div>

      <audio
        ref={audioRef}
        className="audio-hidden"
        preload="auto"
        playsInline
        onTimeUpdate={useVideo ? undefined : handleTimeUpdate}
        onLoadedMetadata={useVideo ? undefined : handleLoadedMetadata}
        onEnded={useVideo ? undefined : handleEnded}
      />

      <video
        ref={videoRef}
        className={useVideo ? 'display-video' : 'audio-hidden'}
        preload="auto"
        playsInline
        controls={useVideo}
        controlsList="nodownload"
        onTimeUpdate={useVideo ? handleTimeUpdate : undefined}
        onLoadedMetadata={useVideo ? handleLoadedMetadata : undefined}
        onEnded={useVideo ? handleEnded : undefined}
      />

      <video
        ref={prewarmVideoRef}
        className="audio-hidden"
        preload="auto"
        playsInline
        muted
        aria-hidden
      />
      <audio
        ref={prewarmAudioRef}
        className="audio-hidden"
        preload="auto"
        muted
        aria-hidden
      />

      {room.current && (loading || buffering) && !needsUnlock && (
        <div className="display-buffering" aria-live="polite">
          <span className="display-buffering-spinner" aria-hidden />
          <span>{loading ? '正在加载歌曲…' : '正在缓冲媒体…'}</span>
        </div>
      )}

      {needsUnlock && (
        <div
          className="display-unlock"
          role="button"
          tabIndex={0}
          onClick={handleUnlock}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleUnlock();
            }
          }}
          aria-label="轻触屏幕开始播放"
        >
          <div className="display-unlock-card">
            <span className="display-unlock-ring" aria-hidden />
            <span className="display-unlock-icon" aria-hidden>
              <svg viewBox="0 0 24 24" fill="currentColor">
                <path d="M8 5.5v13l11-6.5-11-6.5z" />
              </svg>
            </span>
            <p className="display-unlock-title">轻触屏幕，开始播放</p>
            <p className="display-unlock-sub">浏览器拦截了自动播放，点一下即可解锁声音</p>
          </div>
        </div>
      )}

      {loadError && !needsUnlock && <div className="display-play-error">{loadError}</div>}

      <main className="display-main">
        {!room.current && (
          <div className="display-idle">
            <div className="display-idle-mic">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 1 0-7 0v5A3.5 3.5 0 0 0 12 15Zm6.5-3.5a6.5 6.5 0 0 1-13 0M12 18v3.5M8.5 21.5h7" />
              </svg>
            </div>
            <h2 className="display-idle-title">等待点歌</h2>
            <p className="display-idle-sub">手机扫描右上角二维码，马上开唱</p>
            <div className="display-idle-bars" aria-hidden>
              <i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i /><i />
            </div>
          </div>
        )}
        {!useVideo && room.current && (
          <div className="lyrics-wrap">
            <section className="lyrics-section">
              <LyricsScroller
                variant="display"
                lrc={playable?.lrc}
                currentTime={currentTime}
                title={playable?.title || room.current?.title || ''}
                artist={playable?.artist || room.current?.artist || ''}
              />
            </section>
          </div>
        )}
      </main>

      <button
        type="button"
        className="drawer-trigger"
        onClick={() => setDrawerOpen(true)}
        aria-expanded={drawerOpen}
        aria-label="打开播放控制"
        title="播放控制"
      >
        <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
          <path d="M8 5v14l11-7z" />
        </svg>
      </button>

      <div
        className={`drawer-backdrop ${drawerOpen ? 'open' : ''}`}
        onClick={() => setDrawerOpen(false)}
        aria-hidden={!drawerOpen}
      />

      <aside className={`control-drawer ${drawerOpen ? 'open' : ''}`} aria-hidden={!drawerOpen}>
        <div className="drawer-header">
          <h3>播放控制</h3>
          <button type="button" className="drawer-close" onClick={() => setDrawerOpen(false)} aria-label="关闭">
            ✕
          </button>
        </div>

        <div className="player-controls">
          <div className="progress-row">
            <div className="progress-times-inline">
              <span className="time-label">{formatTime(displayTime)}</span>
              <span className="time-label">{formatTime(duration)}</span>
            </div>
            <input
              type="range"
              className="progress-slider"
              min={0}
              max={duration || 100}
              step={0.5}
              value={displayTime}
              disabled={!room.current || !duration}
              onChange={(e) => handleSeekInput(Number(e.target.value))}
              onPointerUp={handleSeekCommit}
              onKeyUp={handleSeekCommit}
              style={{ '--progress': `${progressPct}%` } as React.CSSProperties}
            />
          </div>

          <div className="volume-row">
            <div className="progress-times-inline">
              <span className="time-label">音量</span>
              <span className="time-label">{uiMuted ? '静音' : `${Math.round(uiVolume * 100)}%`}</span>
            </div>
            <input
              type="range"
              className="progress-slider volume-slider"
              min={0}
              max={1}
              step={0.01}
              value={uiMuted ? 0 : uiVolume}
              onChange={(e) => {
                const next = Number(e.target.value);
                setPlaybackVolume(next, next <= 0);
              }}
              onPointerUp={() => void setVolume(mediaVolumeRef.current).catch(() => {})}
              onKeyUp={() => void setVolume(mediaVolumeRef.current).catch(() => {})}
              style={{ '--progress': `${(uiMuted ? 0 : uiVolume) * 100}%` } as React.CSSProperties}
              aria-label="播放音量"
            />
          </div>

          <div className="control-buttons">
            <button
              type="button"
              className="ctrl-btn ctrl-replay"
              disabled={!room.current}
              onClick={() => replay()}
              title="重唱"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
              </svg>
              <span>重唱</span>
            </button>
            <button
              type="button"
              className="ctrl-btn ctrl-play"
              disabled={!room.current}
              onClick={() => {
                const t = (useVideo ? videoRef.current : audioRef.current)?.currentTime ?? currentTime;
                // 抽屉按钮是明确的用户意图：正在播 -> 暂停；已暂停 -> 播放
                userPausedRef.current = room.playing;
                togglePlay(t);
              }}
              title={room.playing ? '暂停' : '播放'}
            >
              {room.playing ? (
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <rect x="6" y="4" width="4" height="16" />
                  <rect x="14" y="4" width="4" height="16" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              )}
              <span>{room.playing ? '暂停' : '播放'}</span>
            </button>
            <button type="button" className="ctrl-btn ctrl-skip" onClick={() => playNext()} title="切歌">
              <svg viewBox="0 0 24 24" fill="currentColor">
                <path d="M5 5v14l11-7z" />
                <path d="M18 5v14h2V5h-2z" />
              </svg>
              <span>切歌</span>
            </button>
          </div>
        </div>

        <div className="drawer-queue">
          <h4 className="drawer-queue-title">播放队列{room.queue.length > 0 ? `（${room.queue.length}）` : ''}</h4>
          {room.queue.length === 0 ? (
            <p className="drawer-queue-empty">暂无待播歌曲，手机扫码点歌</p>
          ) : (
            <ul className="drawer-queue-list">
              {room.queue.map((item, idx) => (
                <li key={item.id} className="drawer-queue-item">
                  <span className="drawer-queue-index">{idx + 1}</span>
                  <div className="drawer-queue-info">
                    <span className="drawer-queue-song">{item.title}</span>
                    {item.artist ? <span className="drawer-queue-artist">{item.artist}</span> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
