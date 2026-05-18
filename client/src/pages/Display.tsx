import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LyricsScroller } from '../components/LyricsScroller';
import { useRoom } from '../hooks/useRoom';
import { fetchTrackDetails } from '../lib/musicApi';
import type { PlayableTrack, QueueItem } from '../types';
import './Display.css';

const DESIGN_W = 1920;
const DESIGN_H = 1080;

export function Display() {
  const { room, playNext, seekFlagRef, updatePlayerState } = useRoom();
  const audioRef = useRef<HTMLAudioElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [playable, setPlayable] = useState<PlayableTrack | null>(null);
  const [loading, setLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [scale, setScale] = useState(1);
  const lastTrackId = useRef<string | null>(null);

  const mobileUrl = typeof window !== 'undefined' ? `${window.location.origin}/mobile` : '';

  const loadTrack = useCallback(async (item: QueueItem | null) => {
    if (!item) {
      setPlayable(null);
      return;
    }
    setLoading(true);
    try {
      const details = await fetchTrackDetails(item);
      setPlayable(details);
    } catch (e) {
      console.error(e);
      setPlayable({ ...item, audioUrl: null, lrc: null });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = room.current?.id ?? null;
    if (id === lastTrackId.current) return;
    lastTrackId.current = id;
    setCurrentTime(0);
    loadTrack(room.current);
  }, [room.current, loadTrack]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !playable?.audioUrl) return;
    audio.src = playable.audioUrl;
    audio.load();
    if (room.playing) audio.play().catch(() => {});
  }, [playable?.audioUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (room.playing) audio.play().catch(() => {});
    else audio.pause();
  }, [room.playing]);

  useEffect(() => {
    if (!seekFlagRef.current) return;
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = room.currentTime;
    setCurrentTime(room.currentTime);
    seekFlagRef.current = false;
  }, [room.currentTime, seekFlagRef]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const sw = window.innerWidth / DESIGN_W;
      const sh = window.innerHeight / DESIGN_H;
      setScale(Math.min(sw, sh));
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const lastSyncRef = useRef(0);

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio || seekFlagRef.current) return;
    const t = audio.currentTime;
    setCurrentTime(t);
    const now = Date.now();
    const drift = Math.abs(t - room.currentTime);
    if (drift > 0.8 || now - lastSyncRef.current > 1000) {
      lastSyncRef.current = now;
      updatePlayerState({
        currentTime: t,
        duration: audio.duration || room.duration,
        playing: !audio.paused,
      });
    }
  };

  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    updatePlayerState({ duration: audio.duration, currentTime: audio.currentTime, playing: room.playing });
  };

  const handleEnded = async () => {
    await playNext();
  };

  const nextSong = room.queue[0];

  return (
    <div className="display-viewport" ref={viewportRef}>
      <div
        className="display-stage"
        style={{
          width: DESIGN_W,
          height: DESIGN_H,
          transform: `scale(${scale})`,
        }}
      >
        <div className="display-page">
          <div className="display-bg" />
          <div className="display-grid" />

          <header className="display-header">
            <div className="brand">
              <span className="brand-icon">🎤</span>
              <div>
                <h1>KTV 点歌台</h1>
                <p>1920 × 1080 · 扫码点歌</p>
              </div>
            </div>
            <div className="header-now">
              {room.current ? (
                <>
                  <span className="header-song">{playable?.title || room.current.title}</span>
                  <span className="header-artist">{playable?.artist || room.current.artist}</span>
                </>
              ) : (
                <span className="header-idle">等待点歌中…</span>
              )}
            </div>
            <div className="qr-panel">
              <p className="qr-label">手机扫码点歌</p>
              {mobileUrl && (
                <QRCodeSVG value={mobileUrl} size={100} bgColor="#ffffff" fgColor="#1a1a2e" level="M" />
              )}
              <p className="qr-url">{mobileUrl.replace(/^https?:\/\//, '')}</p>
            </div>
          </header>

          <main className="display-main">
            <section className="player-section">
              <div className="cover-wrap">
                {playable?.cover ? (
                  <img src={playable.cover} alt="" className="cover-img" referrerPolicy="no-referrer" />
                ) : (
                  <div className="cover-placeholder">
                    <span>{room.current?.title?.[0] || '♪'}</span>
                  </div>
                )}
                <div className={`vinyl-ring ${room.playing ? 'spinning' : ''}`} />
              </div>

              <audio
                ref={audioRef}
                crossOrigin="anonymous"
                onTimeUpdate={handleTimeUpdate}
                onLoadedMetadata={handleLoadedMetadata}
                onEnded={handleEnded}
              />

              <div className="now-playing-meta">
                {loading ? (
                  <p className="loading-text">正在加载歌曲…</p>
                ) : room.current ? (
                  <>
                    <h2>{playable?.title || room.current.title}</h2>
                    <p>{playable?.artist || room.current.artist}</p>
                    {nextSong && <p className="next-hint">下一首：{nextSong.title}</p>}
                  </>
                ) : (
                  <>
                    <h2>等待点歌</h2>
                    <p>用手机扫描二维码，搜索并点歌</p>
                  </>
                )}
              </div>
            </section>

            <section className="lyrics-section">
              <LyricsScroller
                lrc={playable?.lrc}
                currentTime={currentTime}
                title={playable?.title || room.current?.title || ''}
                artist={playable?.artist || room.current?.artist || ''}
              />
            </section>
          </main>

          <aside className="queue-panel">
            <h3>
              待唱 <span>{room.queue.length}</span>
            </h3>
            <ul>
              {room.queue.length === 0 && <li className="queue-empty">队列为空</li>}
              {room.queue.map((item, i) => (
                <li key={item.id}>
                  <span className="queue-num">{i + 1}</span>
                  <span className="queue-title">{item.title}</span>
                  <span className="queue-artist">{item.artist}</span>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      </div>
    </div>
  );
}
