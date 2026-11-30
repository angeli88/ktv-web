import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomState, SearchTrack } from '../types';

const initial: RoomState = {
  queue: [],
  current: null,
  playing: false,
  currentTime: 0,
  duration: 0,
  originalVocal: true,
  volume: 0.06,
};

function wsUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (import.meta.env.DEV) {
    return `${proto}//${window.location.hostname}:3456`;
  }
  return `${proto}//${window.location.host}`;
}

export function useRoom() {
  const [room, setRoom] = useState<RoomState>(initial);
  const wsRef = useRef<WebSocket | null>(null);
  const seekFlagRef = useRef(false);

  const applyRoom = useCallback((data: Partial<RoomState> & RoomState) => {
    setRoom((prev) => ({
      queue: data.queue ?? [],
      current: data.current ?? null,
      playing: data.playing ?? false,
      currentTime: data.currentTime ?? 0,
      duration: data.duration ?? 0,
      originalVocal: data.originalVocal ?? true,
      volume:
        typeof data.volume === 'number' && Number.isFinite(data.volume)
          ? Math.min(1, Math.max(0, data.volume))
          : prev.volume,
    }));
  }, []);

  useEffect(() => {
    let wsSynced = false;
    let ws: WebSocket | null = null;
    let retry = 0;
    let retryTimer = 0;
    let disposed = false;

    const fetchSnapshot = () =>
      fetch('/api/room')
        .then((r) => r.json())
        .then((data) => {
          if (!wsSynced) applyRoom(data);
        })
        .catch(() => {});

    const connect = () => {
      if (disposed) return;
      wsSynced = false;
      fetchSnapshot();
      ws = new WebSocket(wsUrl());
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
      };
      ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'sync') {
          wsSynced = true;
          applyRoom(msg.payload);
        }
        if (msg.type === 'player') {
          const p = msg.payload;
          seekFlagRef.current = !!p.seek;
          setRoom((prev) => ({
            ...prev,
            playing: p.playing ?? prev.playing,
            currentTime: p.currentTime ?? prev.currentTime,
            duration: p.duration ?? prev.duration,
            originalVocal: p.originalVocal ?? prev.originalVocal,
            volume:
              typeof p.volume === 'number' && Number.isFinite(p.volume)
                ? Math.min(1, Math.max(0, p.volume))
                : prev.volume,
          }));
        }
      } catch {
        /* ignore */
      }
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (disposed) return;
        retry += 1;
        const delay = Math.min(1000 * 2 ** (retry - 1), 15000);
        retryTimer = window.setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      if (wsRef.current === ws) wsRef.current = null;
      ws?.close();
    };
  }, [applyRoom]);

  const addToQueue = useCallback(async (track: SearchTrack) => {
    const res = await fetch('/api/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track }),
    });
    if (!res.ok) throw new Error('点歌失败，请稍后重试');
    const data = await res.json();
    applyRoom(data);
    return data as RoomState;
  }, [applyRoom]);

  const pinItem = useCallback(async (id: string) => {
    const res = await fetch(`/api/queue/${id}/pin`, { method: 'POST' });
    if (!res.ok) throw new Error('置顶失败');
    applyRoom(await res.json());
  }, [applyRoom]);

  const removeItem = useCallback(async (id: string) => {
    const res = await fetch(`/api/queue/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('删除失败');
    applyRoom(await res.json());
  }, [applyRoom]);

  const playNext = useCallback(async () => {
    const res = await fetch('/api/player/next', { method: 'POST' });
    if (!res.ok) throw new Error('切歌失败');
    applyRoom(await res.json());
  }, [applyRoom]);

  const replay = useCallback(async () => {
    const res = await fetch('/api/player/replay', { method: 'POST' });
    if (!res.ok) throw new Error('重唱失败');
    applyRoom(await res.json());
  }, [applyRoom]);

  const seek = useCallback(async (currentTime: number) => {
    const res = await fetch('/api/player/seek', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentTime }),
    });
    if (!res.ok) throw new Error('进度调整失败');
    applyRoom(await res.json());
  }, [applyRoom]);

  const setVolume = useCallback(async (volume: number) => {
    const v = Math.min(1, Math.max(0, volume));
    setRoom((prev) => ({ ...prev, volume: v }));
    const res = await fetch('/api/player/volume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ volume: v }),
    });
    if (!res.ok) throw new Error('音量调整失败');
    applyRoom(await res.json());
  }, [applyRoom]);

  const togglePlay = useCallback(
    async (currentTimeOverride?: number) => {
      const playing = !room.playing;
      const body: Record<string, unknown> = { playing, duration: room.duration };
      if (typeof currentTimeOverride === 'number' && Number.isFinite(currentTimeOverride)) {
        body.currentTime = currentTimeOverride;
      } else if (playing && room.currentTime > 0) {
        body.currentTime = room.currentTime;
      }
      const res = await fetch('/api/player/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error('播放状态同步失败');
      const data = await res.json().catch(() => ({}));
      setRoom((prev) => ({
        ...prev,
        playing: typeof data.playing === 'boolean' ? data.playing : playing,
        currentTime:
          typeof data.currentTime === 'number' && Number.isFinite(data.currentTime)
            ? data.currentTime
            : prev.currentTime,
        duration:
          typeof data.duration === 'number' && Number.isFinite(data.duration)
            ? data.duration
            : prev.duration,
      }));
    },
    [room.playing, room.currentTime, room.duration],
  );

  const toggleVocal = useCallback(async () => {
    const res = await fetch('/api/player/toggle-vocal', { method: 'POST' });
    applyRoom(await res.json());
  }, [applyRoom]);

  const updatePlayerState = useCallback(
    (patch: { playing?: boolean; currentTime?: number; duration?: number }) => {
      setRoom((prev) => {
        const next = {
          ...prev,
          playing: patch.playing ?? prev.playing,
          currentTime: patch.currentTime ?? prev.currentTime,
          duration: patch.duration ?? prev.duration,
        };
        const payload: Record<string, unknown> = { playing: next.playing };
        if (patch.currentTime !== undefined) payload.currentTime = patch.currentTime;
        if (patch.duration !== undefined) payload.duration = patch.duration;
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'player', payload }));
        } else {
          fetch('/api/player/state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }).catch(() => {});
        }
        return next;
      });
    },
    [],
  );

  return {
    room,
    seekFlagRef,
    addToQueue,
    pinItem,
    removeItem,
    playNext,
    replay,
    seek,
    setVolume,
    togglePlay,
    toggleVocal,
    updatePlayerState,
  };
}

export function formatTime(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
