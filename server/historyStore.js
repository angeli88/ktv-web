import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'history.sqlite3');

/** 参与持久化的曲目字段，与 SearchTrack 对齐 */
const TRACK_FIELDS = [
  'uid',
  'songid',
  'qqId',
  'songMid',
  'bvid',
  'mediaType',
  'title',
  'artist',
  'album',
  'cover',
  'keyword',
];

let db = null;
let stmts = null;

function getDb() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS song_history (
      source TEXT NOT NULL,
      song_key TEXT NOT NULL,
      track_json TEXT NOT NULL,
      order_count INTEGER NOT NULL DEFAULT 0,
      play_count INTEGER NOT NULL DEFAULT 0,
      last_ordered_at INTEGER NOT NULL DEFAULT 0,
      last_played_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (source, song_key)
    );
    CREATE INDEX IF NOT EXISTS idx_history_played ON song_history (last_played_at DESC);
    CREATE INDEX IF NOT EXISTS idx_history_plays ON song_history (play_count DESC);
  `);
  stmts = {
    upsert: db.prepare(`
      INSERT INTO song_history (source, song_key, track_json, order_count, play_count, last_ordered_at, last_played_at)
      VALUES (@source, @song_key, @track_json, @order_count, @play_count, @last_ordered_at, @last_played_at)
      ON CONFLICT (source, song_key) DO UPDATE SET
        track_json = excluded.track_json,
        order_count = order_count + excluded.order_count,
        play_count = play_count + excluded.play_count,
        last_ordered_at = MAX(last_ordered_at, excluded.last_ordered_at),
        last_played_at = MAX(last_played_at, excluded.last_played_at)
    `),
    byPlayed: db.prepare(
      'SELECT * FROM song_history WHERE last_played_at > 0 ORDER BY last_played_at DESC LIMIT ?',
    ),
    byPlays: db.prepare(
      'SELECT * FROM song_history WHERE order_count > 0 ORDER BY order_count DESC, last_ordered_at DESC LIMIT ?',
    ),
    byOrdered: db.prepare(
      'SELECT * FROM song_history WHERE last_ordered_at > 0 ORDER BY last_ordered_at DESC LIMIT ?',
    ),
    clear: db.prepare('DELETE FROM song_history'),
  };
  return db;
}

/** 同一首歌在不同来源下的唯一标识（记录地址按来源区分） */
function songKey(track) {
  const t = track || {};
  const source = t.source || 'netease';
  let key = '';
  if (source === 'local') key = t.uid || `local:${t.title}|${t.artist}`;
  else if (source === 'bilibili') key = t.bvid || t.uid;
  else if (source === 'qq') key = t.songMid || t.qqId || t.songid || t.uid;
  else key = (t.songid != null && String(t.songid)) || t.uid;
  if (!key) key = `${t.title}|${t.artist}`;
  return { source, key: String(key) };
}

function pickTrackJson(track) {
  const out = { source: track.source || 'netease', title: track.title || '' };
  for (const f of TRACK_FIELDS) {
    if (track[f] !== undefined && track[f] !== null) out[f] = track[f];
  }
  if (!out.uid) out.uid = songKey(track).key;
  return JSON.stringify(out);
}

function bump(track, { ordered = false, played = false }) {
  if (!track?.title) return;
  try {
    getDb();
    const { source, key } = songKey(track);
    const now = Date.now();
    stmts.upsert.run({
      source,
      song_key: key,
      track_json: pickTrackJson(track),
      order_count: ordered ? 1 : 0,
      play_count: played ? 1 : 0,
      last_ordered_at: ordered ? now : 0,
      last_played_at: played ? now : 0,
    });
  } catch (e) {
    console.warn('[history] 写入失败:', e?.message || e);
  }
}

/** 点歌时调用：累加点歌次数、更新最近点播时间 */
export function recordOrdered(track) {
  bump(track, { ordered: true });
}

/** 一首歌开始播放/被切走时调用：累加播放次数、更新最近播放时间 */
export function recordPlayed(track) {
  bump(track, { played: true });
}

function rowToItem(row) {
  let track = {};
  try {
    track = JSON.parse(row.track_json);
  } catch {
    // 忽略损坏行
  }
  return {
    ...track,
    historyKey: `${row.source}:${row.song_key}`,
    orderCount: row.order_count,
    playCount: row.play_count,
    lastOrderedAt: row.last_ordered_at,
    lastPlayedAt: row.last_played_at,
  };
}

/**
 * 读取历史。
 * sort: 'played' 最近播放 | 'frequent' 常点（点歌次数） | 'ordered' 最近点播
 */
export function listHistory({ sort = 'played', limit = 100 } = {}) {
  try {
    getDb();
    const n = Math.min(500, Math.max(1, Number(limit) || 100));
    const rows =
      sort === 'frequent'
        ? stmts.byPlays.all(n)
        : sort === 'ordered'
          ? stmts.byOrdered.all(n)
          : stmts.byPlayed.all(n);
    return rows.map(rowToItem);
  } catch (e) {
    console.warn('[history] 读取失败:', e?.message || e);
    return [];
  }
}

/** 清空全部播放/点歌历史 */
export function clearHistory() {
  try {
    getDb();
    stmts.clear.run();
    return true;
  } catch (e) {
    console.warn('[history] 清空失败:', e?.message || e);
    return false;
  }
}
