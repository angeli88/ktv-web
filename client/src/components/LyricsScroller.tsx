import { useEffect, useMemo, useRef } from 'react';
import { findActiveLineIndex, parseLrc } from '../lib/lrcParser';
import type { LrcLine } from '../types';
import './LyricsScroller.css';

interface Props {
  lrc: string | null | undefined;
  currentTime: number;
  title: string;
  artist: string;
  /** 大屏模式：未高亮行更大 */
  variant?: 'default' | 'display';
}

export function LyricsScroller({ lrc, currentTime, title, artist, variant = 'default' }: Props) {
  const lines: LrcLine[] = useMemo(() => (lrc ? parseLrc(lrc) : []), [lrc]);
  const activeIdx = findActiveLineIndex(lines, currentTime);
  const containerRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateScale = () => {
      const h = container.clientHeight;
      const w = container.clientWidth;
      const base = Math.min(w, h) / 1080;
      const isDisplay = variant === 'display';
      const lineBase = isDisplay ? 40 : 32;
      const lineMax = isDisplay ? 68 : 56;
      const lineMin = isDisplay ? 20 : 16;
      const lineSize = Math.max(lineMin, Math.min(lineMax, lineBase * base * 2.2));
      const activeSize = Math.max(22, Math.min(96, 52 * base * 2.2));
      const spacer = Math.max(80, h * 0.38);
      container.style.setProperty('--lyrics-line-size', `${lineSize}px`);
      container.style.setProperty('--lyrics-active-size', `${activeSize}px`);
      container.style.setProperty('--lyrics-spacer', `${spacer}px`);
    };

    updateScale();
    const ro = new ResizeObserver(updateScale);
    ro.observe(container);
    return () => ro.disconnect();
  }, [lines.length, variant]);

  useEffect(() => {
    const el = activeRef.current;
    const container = containerRef.current;
    if (!el || !container) return;
    const offset = el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2;
    container.scrollTo({ top: Math.max(0, offset), behavior: 'smooth' });
  }, [activeIdx]);

  if (!lines.length) {
    return (
      <div className="lyrics-fallback">
        <p className="lyrics-fallback-title">{title}</p>
        <p className="lyrics-fallback-artist">{artist}</p>
        <p className="lyrics-fallback-hint">暂无歌词，跟着旋律一起唱吧</p>
      </div>
    );
  }

  return (
    <div className="lyrics-scroller" ref={containerRef}>
      <div className="lyrics-spacer" />
      {lines.map((line, i) => (
        <p
          key={`${line.time}-${i}`}
          ref={i === activeIdx ? activeRef : undefined}
          className={`lyrics-line ${i === activeIdx ? 'active' : ''} ${i < activeIdx ? 'past' : ''}`}
        >
          {line.text}
        </p>
      ))}
      <div className="lyrics-spacer" />
    </div>
  );
}
