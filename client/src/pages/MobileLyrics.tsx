import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LyricsScroller } from '../components/LyricsScroller';
import { formatTime, useRoom } from '../hooks/useRoom';
import { fetchTrackDetails } from '../lib/musicApi';
import './MobileLyrics.css';

export function MobileLyrics() {
  const { room } = useRoom();
  const [lrc, setLrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const current = room.current;
  const trackId = current?.id;
  const currentRef = useRef(current);
  currentRef.current = current;

  useEffect(() => {
    const track = currentRef.current;
    if (!trackId || !track || track.id !== trackId) {
      setLrc(null);
      setLoading(false);
      setLoadFailed(false);
      return;
    }

    let active = true;
    setLoading(true);
    setLoadFailed(false);

    fetchTrackDetails(track)
      .then((details) => {
        if (active) setLrc(details.lrc ?? null);
      })
      .catch(() => {
        if (active) {
          setLrc(null);
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [trackId, retryTick]);

  return (
    <div className="mobile-lyrics-page">
      <header className="mobile-lyrics-header">
        <Link to="/mobile" className="mobile-lyrics-back">
          ← 遥控
        </Link>
        <div className="mobile-lyrics-meta">
          <h1 className="mobile-lyrics-title">{current?.title || '暂无歌曲'}</h1>
          <p className="mobile-lyrics-artist">{current?.artist || '请先在遥控页点歌'}</p>
        </div>
        {current && (
          <p className="mobile-lyrics-time">
            {formatTime(room.currentTime)}
            <span> / {formatTime(room.duration)}</span>
          </p>
        )}
      </header>

      <main className="mobile-lyrics-stage">
        {loading && !lrc && <p className="mobile-lyrics-hint">正在加载歌词…</p>}
        {loadFailed && !loading && (
          <p className="mobile-lyrics-hint">
            歌词加载失败
            <button
              type="button"
              className="mobile-lyrics-retry"
              onClick={() => setRetryTick((t) => t + 1)}
            >
              重试
            </button>
          </p>
        )}
        <div className="mobile-lyrics-scroller-wrap">
          <LyricsScroller
            lrc={lrc}
            currentTime={room.currentTime}
            title={current?.title || ''}
            artist={current?.artist || ''}
          />
        </div>
      </main>
    </div>
  );
}
