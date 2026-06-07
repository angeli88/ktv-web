import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useRef, useState } from 'react';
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
  roomPlayingRef.current = room.playing;
  roomCurrentRef.current = room.current;
  playableRef.current = playable;

  const mobileUrl = typeof window !== 'undefined' ? `${window.location.origin}/mobile` : '';
  const duration = room.duration || 0;
  const displayTime = localSeeking ? localSeek : currentTime;
  const progressPct = duration > 0 ? (displayTime / duration) * 100 : 0;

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
      if (!details.audioUrl) throw new Error('未获取到播放链接');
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
      setPlayable({ ...item, audioUrl: null, lrc: null });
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
    if (!room.current) {
      setLoading(false);
      setBuffering(false);
      wasPlayingRef.current = false;
    }
    loadTrack(room.current);
  }, [room.current, loadTrack]);

  const attemptPlay = useCallback(() => {
    const audio = audioRef.current;
    const track = playableRef.current;
    if (!audio || !roomPlayingRef.current || !audioReadyRef.current || !track?.audioUrl) return;

    audio.play().catch((e) => {
      console.warn('[display] play failed:', e);
      if (playAttemptRef.current < MAX_RETRIES) {
        playAttemptRef.current += 1;
        const delay = Math.min(800 * playAttemptRef.current, 5000);
        window.setTimeout(() => attemptPlay(), delay);
        return;
      }
      playAttemptRef.current = 0;
      audioReadyRef.current = false;
      setBuffering(true);
      audio.load();
    });
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !playable?.audioUrl) return;

    audioReadyRef.current = false;
    setBuffering(true);
    playAttemptRef.current = 0;

    const markReady = () => {
      if (audioReadyRef.current) return;
      audioReadyRef.current = true;
      setBuffering(false);
      loadAttemptRef.current = 0;
      if (roomPlayingRef.current) attemptPlay();
    };

    const onStreamError = () => {
      audioReadyRef.current = false;
      if (loadAttemptRef.current < MAX_RETRIES) {
        loadAttemptRef.current += 1;
        const delay = Math.min(1000 * loadAttemptRef.current, 6000);
        window.setTimeout(() => audio.load(), delay);
        return;
      }
      loadAttemptRef.current = 0;
      const current = roomCurrentRef.current;
      if (current && loadingTrackIdRef.current !== current.id) {
        setLoadError('音频加载失败，请切歌或重试');
        loadTrack(current);
      }
    };

    audio.addEventListener('canplay', markReady, { once: true });
    audio.addEventListener('canplaythrough', markReady, { once: true });
    audio.addEventListener('error', onStreamError);
    const fallbackTimer = window.setTimeout(() => {
      if (!audioReadyRef.current && audio.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA) {
        markReady();
      }
    }, 20000);

    audio.src = playable.audioUrl;
    audio.load();

    return () => {
      audio.removeEventListener('canplay', markReady);
      audio.removeEventListener('canplaythrough', markReady);
      audio.removeEventListener('error', onStreamError);
      window.clearTimeout(fallbackTimer);
    };
  }, [playable?.audioUrl, attemptPlay, loadTrack]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !playable?.audioUrl) return;
    if (room.playing) {
      wasPlayingRef.current = true;
      if (audioReadyRef.current) attemptPlay();
    } else {
      audio.pause();
      playAttemptRef.current = 0;
      if (wasPlayingRef.current) {
        wasPlayingRef.current = false;
        if (audioReadyRef.current) {
          const t = audio.currentTime;
          if (Number.isFinite(t) && t >= 0) {
            setCurrentTime(t);
            updatePlayerState({
              playing: false,
              currentTime: t,
              duration: audio.duration || duration || 0,
            });
          }
        }
      }
    }
  }, [room.playing, playable?.audioUrl, attemptPlay, updatePlayerState, duration]);

  useEffect(() => {
    if (!seekFlagRef.current) return;
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = room.currentTime;
    setCurrentTime(room.currentTime);
    seekFlagRef.current = false;
  }, [room.currentTime, seekFlagRef]);

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio || seekFlagRef.current || localSeeking) return;
    const t = audio.currentTime;
    setCurrentTime(t);
    const now = Date.now();
    const drift = Math.abs(t - room.currentTime);
    if (drift > 0.8 || now - lastSyncRef.current > 1000) {
      lastSyncRef.current = now;
      updatePlayerState({
        currentTime: t,
        duration: audio.duration || room.duration,
      });
    }
  };

  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    updatePlayerState({ duration: audio.duration, currentTime: audio.currentTime });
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
    const audio = audioRef.current;
    if (audio) audio.currentTime = localSeek;
    setCurrentTime(localSeek);
    await seek(localSeek);
  };

  const nextSong = room.queue[0];

  return (
    <div className={`display-page ${drawerOpen ? 'drawer-open' : ''}`}>
      <div className="display-bg" />
      <div className="display-grid" />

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
            <span className="header-idle">{loading ? '正在加载歌曲…' : '正在缓冲音频…'}</span>
          ) : (
            <div className="header-tracks">
              <div className="header-track header-track-now">
                <span className="header-track-label">正在播放</span>
                <span className="header-song">{playable?.title || room.current.title}</span>
                <span className="header-artist">{playable?.artist || room.current.artist}</span>
              </div>
              <div className="header-track header-track-next">
                <span className="header-track-label">下一首</span>
                {nextSong ? (
                  <>
                    <span className="header-song header-song-next">{nextSong.title}</span>
                    <span className="header-artist">{nextSong.artist}</span>
                  </>
                ) : (
                  <span className="header-next-empty">暂无下一首</span>
                )}
              </div>
            </div>
          )}
        </div>
      </header>

      <div className="qr-float">
        <p className="qr-label">手机扫码点歌</p>
        {mobileUrl && <QRCodeSVG value={mobileUrl} size={100} bgColor="#ffffff" fgColor="#1a1a2e" level="M" />}
      </div>

      <audio
        ref={audioRef}
        className="audio-hidden"
        preload="auto"
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
        onEnded={handleEnded}
      />

      {loadError && <div className="display-play-error">{loadError}</div>}

      <main className="display-main">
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
                const t = audioRef.current?.currentTime ?? currentTime;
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
