import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_ROOT = process.env.LOCAL_KTV_PATH || '/Users/li/KTV';
const PAGE_SIZE = Math.max(1, Number(process.env.LOCAL_KTV_PAGE_SIZE || 20));

let dbCache = { root: '', db: null, mtimeMs: 0 };

function resolveRoot() {
  return path.resolve(process.env.LOCAL_KTV_PATH || DEFAULT_ROOT);
}

function dbPathFor(root) {
  return path.join(root, 'sqlite3.db');
}

function getDb() {
  const root = resolveRoot();
  const dbFile = dbPathFor(root);
  if (!fs.existsSync(dbFile)) {
    throw new Error(`本地曲库数据库不存在: ${dbFile}`);
  }
  const st = fs.statSync(dbFile);
  if (dbCache.db && dbCache.root === root && dbCache.mtimeMs === st.mtimeMs) {
    return { root, db: dbCache.db };
  }
  if (dbCache.db) {
    try {
      dbCache.db.close();
    } catch {
      // ignore
    }
  }
  const db = new DatabaseSync(dbFile, { readOnly: true });
  dbCache = { root, db, mtimeMs: st.mtimeMs };
  return { root, db };
}

function parseSongName(name = '') {
  const raw = String(name || '').trim();
  if (!raw) return { title: '未知歌曲', artist: '本地曲库' };

  // 「《歌名》歌手」
  let m = raw.match(/^[《【\[](.+?)[》】\]]\s*(.+)$/);
  if (m) {
    return {
      title: m[1].trim() || raw,
      artist: m[2].trim().replace(/^[-_&]+/g, '').trim() || '本地曲库',
    };
  }

  // 「歌手《歌名》」或「歌手【歌名】其余」
  m = raw.match(/^(.+?)[《【\[](.+?)[》】\]](.*)$/);
  if (m) {
    const left = m[1].trim().replace(/[-_&]+$/g, '').trim();
    const title = m[2].trim();
    const right = m[3].trim().replace(/^[-_&]+/g, '').trim();
    return {
      title: title || raw,
      artist: left || right || '本地曲库',
    };
  }

  // 「歌名_歌手」常见于 karaoke 入库；「歌手 - 歌名」常见于空格连字符命名
  m = raw.match(/^(.+?)_([^_]+)$/);
  if (m) {
    return { title: m[1].trim() || raw, artist: m[2].trim() || '本地曲库' };
  }
  m = raw.match(/^(.+?)\s+[-—–]\s+(.+)$/);
  if (m) {
    return { title: m[2].trim() || raw, artist: m[1].trim() || '本地曲库' };
  }

  return { title: raw, artist: '本地曲库' };
}

function mediaPaths(root, name) {
  return {
    video: path.join(root, `${name}.mp4`),
    vocals: path.join(root, `${name}_vocals.mp3`),
    accompaniment: path.join(root, `${name}_accompaniment.mp3`),
  };
}

function mapRow(row, root, index = 0) {
  const name = String(row.name || '');
  const parsed = parseSongName(name);
  const files = mediaPaths(root, name);
  const hasVideo = fs.existsSync(files.video);
  return {
    uid: `local-${row.id}`,
    source: 'local',
    songid: String(row.id),
    localId: Number(row.id),
    localName: name,
    title: parsed.title,
    artist: parsed.artist,
    album: '本地曲库',
    cover: null,
    mediaType: 'video',
    hasVideo,
    displayIndex: index + 1,
  };
}

export function localLibraryHealth() {
  try {
    const { root, db } = getDb();
    const row = db.prepare('SELECT COUNT(*) AS c FROM files').get();
    return {
      ok: true,
      root,
      count: Number(row?.c || 0),
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e), root: resolveRoot() };
  }
}

export function searchLocal(keyword = '', page = 1) {
  const { root, db } = getDb();
  const pg = Math.max(1, Number(page) || 1);
  const offset = (pg - 1) * PAGE_SIZE;
  const kw = String(keyword || '').trim();

  let total = 0;
  let rows = [];
  if (kw) {
    const like = `%${kw}%`;
    total = Number(db.prepare('SELECT COUNT(*) AS c FROM files WHERE name LIKE ?').get(like)?.c || 0);
    rows = db
      .prepare('SELECT id, name FROM files WHERE name LIKE ? ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(like, PAGE_SIZE, offset);
  } else {
    total = Number(db.prepare('SELECT COUNT(*) AS c FROM files').get()?.c || 0);
    rows = db
      .prepare('SELECT id, name FROM files ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(PAGE_SIZE, offset);
  }

  const tracks = rows
    .map((row, idx) => mapRow(row, root, offset + idx))
    .filter((t) => t.hasVideo);

  return {
    tracks,
    hasMore: offset + PAGE_SIZE < total,
    page: pg,
    total,
  };
}

export function getLocalSongById(id) {
  const { root, db } = getDb();
  const row = db.prepare('SELECT id, name FROM files WHERE id = ?').get(Number(id));
  if (!row) throw new Error(`本地歌曲不存在: ${id}`);
  const track = mapRow(row, root);
  if (!track.hasVideo) throw new Error(`本地视频不存在: ${track.localName}.mp4`);
  return { root, track, files: mediaPaths(root, track.localName) };
}

export function fetchLocalDetails(track = {}) {
  const id = track.localId || track.songid || String(track.uid || '').replace(/^local-/, '');
  const { track: base, files } = getLocalSongById(id);
  const videoUrl = `/api/local/media/${base.localId}`;
  return {
    ...track,
    ...base,
    mediaType: 'video',
    audioUrl: null,
    videoUrl,
    lrc: null,
    detailsLoaded: true,
    filePath: files.video,
  };
}

export function resolveLocalMediaPath(id) {
  const { files } = getLocalSongById(id);
  return files.video;
}
