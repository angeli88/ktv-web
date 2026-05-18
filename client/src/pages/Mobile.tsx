import { FormEvent, useEffect, useState } from 'react';
import { formatTime, useRoom } from '../hooks/useRoom';
import { searchTracks } from '../lib/musicApi';
import type { MobileTab, MusicSource, SearchTrack } from '../types';
import './Mobile.css';

const SOURCE_LABEL: Record<MusicSource, string> = {
  netease: '网易',
  migu: '咪咕',
  qq: 'QQ',
  kuwo: '酷我',
};

export function Mobile() {
  const { room, addToQueue, pinItem, removeItem, playNext, replay, seek, togglePlay, toggleVocal } =
    useRoom();
  const [tab, setTab] = useState<MobileTab>('remote');
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<SearchTrack[]>([]);
  const [searching, setSearching] = useState(false);
  const [toast, setToast] = useState('');
  const [showTuning, setShowTuning] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const [localSeek, setLocalSeek] = useState(0);

  useEffect(() => {
    if (!seeking) setLocalSeek(room.currentTime);
  }, [room.currentTime, seeking]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2200);
  };

  const handleSearch = async (e?: FormEvent) => {
    e?.preventDefault();
    const kw = keyword.trim();
    if (!kw) return;
    setSearching(true);
    try {
      const tracks = await searchTracks(kw);
      setResults(tracks);
      if (!tracks.length) showToast('未找到相关歌曲');
    } catch {
      showToast('搜索失败，请稍后重试');
    } finally {
      setSearching(false);
    }
  };

  const handleAdd = async (track: SearchTrack) => {
    await addToQueue(track);
    showToast(`已点歌：${track.title}`);
    setTab('queue');
  };

  const nextSong = room.queue[0];
  const displayTime = seeking ? localSeek : room.currentTime;
  const displayProgress = room.duration > 0 ? (displayTime / room.duration) * 100 : 0;

  const handleSeekChange = (v: number) => {
    setSeeking(true);
    setLocalSeek(v);
  };

  const handleSeekEnd = async () => {
    setSeeking(false);
    await seek(localSeek);
  };

  const allQueue = [
    ...(room.current ? [{ ...room.current, _playing: true as const }] : []),
    ...room.queue.map((q) => ({ ...q, _playing: false as const })),
  ];

  return (
    <div className="mobile-app">
      <main className="mobile-content">
        {tab === 'remote' && (
          <div className="tab-remote">
            <div className="status-card">
              <p className="status-title">
                {room.current ? room.current.title : '暂未开始播放'}
              </p>
              <p className="status-sub">
                {nextSong ? `下一首：${nextSong.title}` : '暂无下一首歌曲'}
              </p>
            </div>

            <div className="progress-block">
              <div className="progress-times">
                <span>{formatTime(displayTime)}</span>
                <span>{formatTime(room.duration)}</span>
              </div>
              <input
                type="range"
                className="progress-slider"
                min={0}
                max={room.duration || 100}
                step={0.5}
                value={displayTime}
                disabled={!room.current || !room.duration}
                onChange={(e) => handleSeekChange(Number(e.target.value))}
                onMouseUp={handleSeekEnd}
                onTouchEnd={handleSeekEnd}
                style={{ '--progress': `${displayProgress}%` } as React.CSSProperties}
              />
            </div>

            <div className="control-row-main">
              <button type="button" className="btn-circle btn-replay" onClick={() => replay()} disabled={!room.current}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
                <span>重唱</span>
              </button>

              <div className="logo-circle">
                <span className="logo-emoji">🦜</span>
                <span className="logo-mic">🎤</span>
              </div>

              <button type="button" className="btn-circle btn-skip" onClick={() => playNext()}>
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M5 5v14l11-7z" />
                  <path d="M18 5v14h2V5h-2z" />
                </svg>
                <span>切歌</span>
              </button>
            </div>

            <div className="control-row-sub">
              <button
                type="button"
                className={`action-card ${room.originalVocal ? 'active' : ''}`}
                onClick={() => toggleVocal()}
              >
                <span className="action-icon icon-vocal">♪</span>
                <span>{room.originalVocal ? '原唱' : '伴唱'}</span>
              </button>
              <button type="button" className="action-card action-play" onClick={() => togglePlay()} disabled={!room.current}>
                <span className="action-icon icon-play">{room.playing ? '⏸' : '▶'}</span>
                <span>{room.playing ? '暂停' : '开始'}</span>
              </button>
              <button type="button" className="action-card" onClick={() => setShowTuning((v) => !v)}>
                <span className="action-icon icon-tune">🎚</span>
                <span>调音</span>
              </button>
            </div>

            {showTuning && (
              <div className="tuning-panel">
                <label>
                  播放进度微调
                  <input
                    type="range"
                    min={0}
                    max={room.duration || 100}
                    value={displayTime}
                    onChange={(e) => handleSeekChange(Number(e.target.value))}
                    onMouseUp={handleSeekEnd}
                    onTouchEnd={handleSeekEnd}
                  />
                </label>
                <p className="tuning-hint">拖动上方进度条可跳转播放位置</p>
              </div>
            )}
          </div>
        )}

        {tab === 'order' && (
          <div className="tab-order">
            <form className="search-form" onSubmit={handleSearch}>
              <input
                type="search"
                placeholder="歌名 / 歌手"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                autoComplete="off"
              />
              <button type="submit" disabled={searching}>
                {searching ? '…' : '搜索'}
              </button>
            </form>
            <ul className="track-list">
              {results.length === 0 && !searching && (
                <li className="list-hint">输入关键词搜索歌曲</li>
              )}
              {results.map((t) => (
                <li key={t.uid} className="track-item">
                  <div className="track-info">
                    <span className="track-title">{t.title}</span>
                    <span className="track-artist">{t.artist}</span>
                  </div>
                  <span className={`source-tag source-${t.source}`}>{SOURCE_LABEL[t.source]}</span>
                  <button type="button" className="btn-add" onClick={() => handleAdd(t)}>
                    点歌
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {tab === 'queue' && (
          <div className="tab-queue">
            <ul className="queue-list">
              {allQueue.length === 0 && <li className="list-hint">还没有已点歌曲</li>}
              {allQueue.map((item) => (
                <li key={item.id} className={`queue-item ${item._playing ? 'playing' : ''}`}>
                  <div className="queue-item-info">
                    <span className="queue-item-title">
                      {item._playing && <em className="now-badge">演唱中</em>}
                      {item.title}
                    </span>
                    <span className="queue-item-artist">{item.artist}</span>
                  </div>
                  {!item._playing && (
                    <div className="queue-actions">
                      <button type="button" className="btn-pin" onClick={() => pinItem(item.id)}>
                        置顶
                      </button>
                      <button type="button" className="btn-del" onClick={() => removeItem(item.id)}>
                        删除
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </main>

      <nav className="mobile-nav">
        <button type="button" className={tab === 'order' ? 'active' : ''} onClick={() => setTab('order')}>
          <span className="nav-icon">🎤</span>
          <span>点歌</span>
        </button>
        <button type="button" className={tab === 'remote' ? 'active' : ''} onClick={() => setTab('remote')}>
          <span className="nav-icon nav-icon-remote">ⓘ</span>
          <span>遥控</span>
        </button>
        <button type="button" className={tab === 'queue' ? 'active' : ''} onClick={() => setTab('queue')}>
          <span className="nav-icon">📋</span>
          <span>已点</span>
          {allQueue.length > 0 && <em className="nav-badge">{allQueue.length}</em>}
        </button>
      </nav>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
