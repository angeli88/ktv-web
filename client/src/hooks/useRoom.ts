import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomState, SearchTrack } from '../types';

const initial: RoomState = {
  queue: [],
  current: null,
  playing: false,
  currentTime: 0,
  duration: 0,
  originalVocal: true,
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
    setRoom({
      queue: data.queue ?? [],
      current: data.current ?? null,
      playing: data.playing ?? false,
      currentTime: data.currentTime ?? 0,
      duration: data.duration ?? 0,
      originalVocal: data.originalVocal ?? true,
    });
  }, []);

  useEffect(() => {
    const wsSyncedRef = { current: false };

    fetch('/api/room')
      .then((r) => r.json())
      .then((data) => {
        if (!wsSyncedRef.current) applyRoom(data);
      })
      .catch(() => {});

    const ws = new WebSocket(wsUrl());
    wsRef.current = ws;
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'sync') {
          wsSyncedRef.current = true;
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
          }));
        }
      } catch {
        /* ignore */
      }
    };
    return () => ws.close();
  }, [applyRoom]);

  const addToQueue = useCallback(async (track: SearchTrack) => {
    const res = await fetch('/api/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track }),
    });
    const data = await res.json();
    applyRoom(data);
  }, [applyRoom]);

  const pinItem = useCallback(async (id: string) => {
    const res = await fetch(`/api/queue/${id}/pin`, { method: 'POST' });
    applyRoom(await res.json());
  }, [applyRoom]);

  const removeItem = useCallback(async (id: string) => {
    const res = await fetch(`/api/queue/${id}`, { method: 'DELETE' });
    applyRoom(await res.json());
  }, [applyRoom]);

  const playNext = useCallback(async () => {
    const res = await fetch('/api/player/next', { method: 'POST' });
    applyRoom(await res.json());
  }, [applyRoom]);

  const replay = useCallback(async () => {
    const res = await fetch('/api/player/replay', { method: 'POST' });
    applyRoom(await res.json());
  }, [applyRoom]);

  const seek = useCallback(async (currentTime: number) => {
    const res = await fetch('/api/player/seek', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentTime }),
    });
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
        }
        fetch('/api/player/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }).catch(() => {});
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
