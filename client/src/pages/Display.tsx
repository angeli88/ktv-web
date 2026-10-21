import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LyricsScroller } from '../components/LyricsScroller';
import { formatTime, useRoom } from '../hooks/useRoom';
import { fetchTrackDetails } from '../lib/musicApi';
import type { PlayableTrack, QueueItem } from '../types';
import './Display.css';

const MAX_RETRIES = 6;

export function Display() {
  const { room, playNext, replay, togglePlay, seek, seekFlagRef, updatePlayerState } = useRoom();
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playable, setPlayable] = useState<PlayableTrack | null>(null);
  const [loading, setLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [localSeeking, setLocalSeeking] = useState(false);
  const [localSeek, setLocalSeek] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [loadError, setLoadError] = useState('');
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
  roomPlayingRef.current = room.playing;
  roomCurrentRef.current = room.current;
  playableRef.current = playable;

  const mobileUrl = typeof window !== 'undefined' ? `${window.location.origin}/mobile` : '';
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


  const loadTrack = useCallback(async (item: QueueItem | null, attempt = 0) => {
    if (!item) {
      setPlayable(null);
      loadingTrackIdRef.current = null;
      setLoading(false);
      setBuffering(false);
      return;
    }
    if (attempt === 0 && loadingTrackIdRef.current === item.id) return;
    if (attempt === 0) loadingTrackIdRef.current = item.id;

    setLoading(true);
    if (attempt === 0) setLoadError('');
    try {
      const details = await fetchTrackDetails(item);
      if (!details.audioUrl && !details.videoUrl) throw new Error('未获取到播放链接');
      setPlayable(details);
      setLoadError('');
      loadAttemptRef.current = 0;
      playAttemptRef.current = 0;
      setLoading(false);
      loadingTrackIdRef.current = null;
    } catch (e) {
      console.warn('[display] load track failed:', e);
      if (attempt < MAX_RETRIES) {
        const delay = Math.min(1000 * (attempt + 1), 6000);
        window.setTimeout(() => loadTrack(item, attempt + 1), delay);
        return;
      }
      const msg = e instanceof Error ? e.message : '歌曲加载失败';
      setLoadError(msg);
      setPlayable({ ...item, audioUrl: null, videoUrl: null, lrc: null });
      setLoading(false);
      loadingTrackIdRef.current = null;
    }
  }, []);

  useEffect(() => {
    const id = room.current?.id ?? null;
    if (id === lastTrackId.current) return;
    lastTrackId.current = id;
    setCurrentTime(0);
    setPlayable(null);
    setLoadError('');
    ignoreMediaPauseRef.current = true;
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
  }, [room.current, loadTrack]);

  const attemptPlay = useCallback(async () => {
    const media = getMedia();
    const track = playableRef.current;
    const url = track?.videoUrl || track?.audioUrl;
    if (!media || !roomPlayingRef.current || !audioReadyRef.current || !url) return;
    if (userPausedRef.current) return;

    const companion = useDashAV ? audioRef.current : null;

    const playAll = async () => {
      const tasks = [media.play()];
      if (companion && track?.audioUrl) tasks.push(companion.play());
      await Promise.all(tasks);
    };

    try {
      await playAll();
      playAttemptRef.current = 0;
      setLoadError((prev) => (prev.startsWith('浏览器拦截') ? '' : prev));
      return;
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      const msg = e instanceof Error ? e.message : String(e);
      const autoplayBlocked =
        name === 'NotAllowedError' || /user didn.?t interact|autoplay|not allowed/i.test(msg);

      // 浏览器自动播放策略：先静音开播，再立刻恢复声音（KTV 大屏常见兜底）
      if (autoplayBlocked) {
        try {
          const prevMuted = media.muted;
          const prevVol = media.volume;
          const companionPrevMuted = companion?.muted;
          const companionPrevVol = companion?.volume;
          media.muted = true;
          if (companion) companion.muted = true;
          await playAll();
          media.muted = prevMuted;
          media.volume = prevVol;
          if (companion) {
            companion.muted = companionPrevMuted ?? false;
            companion.volume = companionPrevVol ?? 1;
          }
          // 若仍被静音锁定，保留 muted 以继续画面，并提示一次点击解锁
          if (media.muted) {
            setLoadError('浏览器拦截了自动出声，点击页面任意处恢复声音');
          } else {
            setLoadError((prev) => (prev.startsWith('浏览器拦截') ? '' : prev));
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
          void attemptPlay();
        }, delay);
        return;
      }
      playAttemptRef.current = 0;
      audioReadyRef.current = false;
      setBuffering(true);
      media.load();
      companion?.load();
    }
  }, [getMedia, useDashAV]);

  useEffect(() => {
    const media = getMedia();
    if (!media || !activePlayUrl) return;
    const companion = useDashAV ? audioRef.current : null;

    audioReadyRef.current = false;
    setBuffering(true);
    playAttemptRef.current = 0;
    ignoreMediaPauseRef.current = true;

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
    if (companion && playable?.audioUrl) {
      companion.src = playable.audioUrl;
      companion.load();
    } else if (audioRef.current && !useVideo) {
      // pure audio already handled via media=audioRef
    } else if (audioRef.current && useVideo && !useDashAV) {
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }

    return () => {
      media.removeEventListener('canplay', markPrimaryReady);
      media.removeEventListener('canplaythrough', markPrimaryReady);
      media.removeEventListener('error', onStreamError);
      companion?.removeEventListener('canplay', markCompanionReady);
      companion?.removeEventListener('canplaythrough', markCompanionReady);
      companion?.removeEventListener('error', onStreamError);
      window.clearTimeout(fallbackTimer);
    };
  }, [activePlayUrl, attemptPlay, loadTrack, getMedia, useDashAV, useVideo, playable?.audioUrl]);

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
      if (useDashAV) audioRef.current?.pause();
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
      audio.volume = video.volume;
      audio.muted = video.muted;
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
      const audio = useDashAV ? audioRef.current : null;
      if (!audio) return;
      audio.volume = video.volume;
      audio.muted = video.muted;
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
  }, [useVideo, useDashAV, togglePlay, updatePlayerState, duration, buffering, loading]);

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
            <span className="brand-icon">🎤</span>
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
        autoPlay
        playsInline
        onTimeUpdate={useVideo ? undefined : handleTimeUpdate}
        onLoadedMetadata={useVideo ? undefined : handleLoadedMetadata}
        onEnded={useVideo ? undefined : handleEnded}
      />

      <video
        ref={videoRef}
        className={useVideo ? 'display-video' : 'audio-hidden'}
        preload="auto"
        autoPlay
        playsInline
        controls={useVideo}
        controlsList="nodownload"
        onTimeUpdate={useVideo ? handleTimeUpdate : undefined}
        onLoadedMetadata={useVideo ? handleLoadedMetadata : undefined}
        onEnded={useVideo ? handleEnded : undefined}
      />

      {loadError && <div className="display-play-error">{loadError}</div>}

      <main className="display-main">
        {!useVideo && (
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
              onMouseUp={handleSeekCommit}
              onTouchEnd={handleSeekCommit}
              style={{ '--progress': `${progressPct}%` } as React.CSSProperties}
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
      </aside>
    </div>
  );
}
