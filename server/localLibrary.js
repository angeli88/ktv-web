import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_ROOT = process.env.LOCAL_KTV_PATH || '/Users/li/KTV';
const PAGE_SIZE = Math.max(1, Number(process.env.LOCAL_KTV_PAGE_SIZE || 20));

let dbCache = { root: '', db: null, mtimeMs: 0 };
let catalogCache = { root: '', mtimeMs: 0, singerMtimeMs: 0, tracks: [] };
let singerCache = { path: '', mtimeMs: 0, names: [] };

const DEFAULT_SINGER_CSV =
  process.env.LOCAL_SINGER_CSV || '/Users/li/Code/github/karaoke/static/file/singer_.csv';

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

function normalizeArtist(artist = '') {
  let value = String(artist || '').trim().toLowerCase().replace(/\s+/g, '').replace(/\./g, '');
  value = value.replace(/gem/g, '邓紫棋');
  value = value.replace(/(邓紫棋)+/g, '邓紫棋');
  return value;
}

function normalizeTitle(title = '') {
  return String(title || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[（(].*?[）)]/g, '')
    .replace(/[·・.…~～'"“”‘’]/g, '')
    .replace(/(live|dj版)$/i, '');
}

function artistsCompatible(leftArtist, rightArtist) {
  const left = normalizeArtist(leftArtist);
  const right = normalizeArtist(rightArtist);
  if (!left || !right || left === '本地曲库' || right === '本地曲库') return true;
  return left === right || left.includes(right) || right.includes(left);
}

function compactName(value) {
  return String(value || '').toLowerCase().replace(/[\s.．·]/g, '');
}

function loadSingers() {
  const file = process.env.LOCAL_SINGER_CSV || DEFAULT_SINGER_CSV;
  if (!fs.existsSync(file)) return [];
  const st = fs.statSync(file);
  if (singerCache.path === file && singerCache.mtimeMs === st.mtimeMs) return singerCache.names;

  const names = [];
  const seen = new Set();
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const comma = line.indexOf(',');
    const name = (comma >= 0 ? line.slice(comma + 1) : '').trim();
    if ([...name].length < 2) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  names.sort((a, b) => compactName(b).length - compactName(a).length);
  singerCache = { path: file, mtimeMs: st.mtimeMs, names };
  return names;
}

function matchSingers(filename) {
  const names = loadSingers();
  let rest = compactName(filename);
  const found = [];
  for (const name of names) {
    const needle = compactName(name);
    if (needle.length < 2 || !rest.includes(needle)) continue;
    found.push(name);
    rest = rest.replace(needle, '');
  }
  return found;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function titleFromName(filename, artists) {
  let title = String(filename || '');
  for (const artist of artists) {
    const chars = [...artist].filter((ch) => !/[\s.．·]/.test(ch)).map(escapeRegExp);
    if (!chars.length) continue;
    title = title.replace(new RegExp(chars.join('[\\s.．·]*'), 'ig'), ' ');
  }
  title = title
    .replace(/[《》【】\[\]]/g, ' ')
    .replace(/[_\u2014\u2013\uff0d-]+/g, ' ')
    .replace(/\s*(?:国语|粤语|英语|日语|韩语|live|dj版)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return title || String(filename || '').trim();
}

function mediaPaths(root, name) {
  return {
    video: path.join(root, `${name}.mp4`),
    vocals: path.join(root, `${name}_vocals.mp3`),
    accompaniment: path.join(root, `${name}_accompaniment.mp3`),
  };
}

function invalidateCaches() {
  if (dbCache.db) {
    try {
      dbCache.db.close();
    } catch {
      // ignore
    }
  }
  dbCache = { root: '', db: null, mtimeMs: 0 };
  catalogCache = { root: '', mtimeMs: 0, singerMtimeMs: 0, tracks: [] };
}

function mapRow(row, root, index = 0) {
  const name = String(row.name || '');
  const artists = matchSingers(name);
  const parsed = {
    title: artists.length ? titleFromName(name, artists) : name,
    artist: artists.join('、'),
  };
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

function trackScore(track) {
  let score = 0;
  if (track.artist && track.artist !== '本地曲库') score += 5;
  if (track.hasVideo) score += 1;
  if (!/[_\.]/.test(track.title)) score += 1;
  return score;
}

function dedupeTracks(tracks) {
  const kept = [];
  for (const track of tracks) {
    const index = kept.findIndex(
      (item) => normalizeTitle(item.title) === normalizeTitle(track.title) && artistsCompatible(item.artist, track.artist),
    );
    if (index < 0) {
      kept.push(track);
      continue;
    }
    if (trackScore(track) > trackScore(kept[index])) kept[index] = track;
  }
  return kept;
}

function loadCatalog() {
  const { root, db } = getDb();
  loadSingers();
  const mtimeMs = fs.statSync(dbPathFor(root)).mtimeMs;
  const singerMtimeMs = singerCache.mtimeMs;
  if (catalogCache.root === root && catalogCache.mtimeMs === mtimeMs && catalogCache.singerMtimeMs === singerMtimeMs) {
    return catalogCache.tracks;
  }

  const rows = db.prepare('SELECT id, name FROM files ORDER BY id DESC').all();
  const tracks = rows
    .map((row, index) => mapRow(row, root, index))
    .filter((track) => track.hasVideo);
  const deduped = dedupeTracks(tracks).map((track, index) => ({ ...track, displayIndex: index + 1 }));
  catalogCache = { root, mtimeMs, singerMtimeMs, tracks: deduped };
  return deduped;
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
  const all = loadCatalog();
  const pg = Math.max(1, Number(page) || 1);
  const offset = (pg - 1) * PAGE_SIZE;
  const kw = String(keyword || '').trim().toLowerCase();
  const matched = kw
    ? all.filter((track) => `${track.title} ${track.artist} ${track.localName}`.toLowerCase().includes(kw))
    : all;
  const tracks = matched.slice(offset, offset + PAGE_SIZE).map((track, index) => ({
    ...track,
    displayIndex: offset + index + 1,
  }));
  return {
    tracks,
    hasMore: offset + PAGE_SIZE < matched.length,
    page: pg,
    total: matched.length,
  };
}

export function getLocalSongById(id) {
  const root = resolveRoot();
  const track = loadCatalog().find((item) => item.localId === Number(id));
  if (!track) throw new Error(`本地歌曲不存在: ${id}`);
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

function sanitizeLibraryPart(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLibraryName(value) {
  const withoutExtension = String(value || '').trim().replace(/\.mp4$/i, '');
  const name = sanitizeLibraryPart(withoutExtension);
  if (!name) throw new Error('文件名不能为空');
  const characters = [...name];
  if (characters.length > 60) {
    throw new Error('文件名不能超过 60 个字符');
  }
  return name;
}

function libraryTrackName(title, artist) {
  const cleanTitle = sanitizeLibraryPart(title);
  const cleanArtist = sanitizeLibraryPart(artist);
  let name =
    cleanArtist && cleanTitle
      ? `${cleanArtist}《${cleanTitle}》`
      : cleanTitle || cleanArtist || `KTV-${Date.now()}`;
  const characters = [...name];
  if (characters.length > 60) name = characters.slice(0, 60).join('');
  return name;
}

export function publishLocalTrack({ title, artist, videoPath } = {}) {
  const source = path.resolve(String(videoPath || ''));
  if (!videoPath || !fs.existsSync(source) || !fs.statSync(source).isFile()) {
    throw new Error('成片文件不存在');
  }
  const root = resolveRoot();
  if (!fs.existsSync(root)) throw new Error(`本地曲库目录不存在: ${root}`);
  const dbFile = dbPathFor(root);
  if (!fs.existsSync(dbFile)) throw new Error(`本地曲库数据库不存在: ${dbFile}`);

  const name = libraryTrackName(title, artist);
  const target = path.join(root, `${name}.mp4`);
  const temporary = `${target}.part-${process.pid}-${Date.now()}`;
  try {
    fs.copyFileSync(source, temporary);
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }

  let id = null;
  let replaced = false;
  const db = new DatabaseSync(dbFile, { timeout: 5000 });
  try {
    const row = db.prepare('SELECT id FROM files WHERE name = ?').get(name);
    if (row) {
      id = Number(row.id);
      replaced = true;
      db.prepare(
        'UPDATE files SET is_sing = 1, update_time = CURRENT_TIMESTAMP WHERE id = ?',
      ).run(id);
    } else {
      const info = db.prepare('INSERT INTO files (name, is_sing) VALUES (?, 1)').run(name);
      id = Number(info.lastInsertRowid);
    }
  } finally {
    db.close();
  }

  invalidateCaches();
  return { id, name, path: target, replaced };
}

export function renameLocalTrack(id, nextValue) {
  const localId = Number(id);
  if (!Number.isInteger(localId) || localId <= 0) throw new Error('无效的曲库歌曲 ID');
  const nextName = normalizeLibraryName(nextValue);
  const root = resolveRoot();
  const dbFile = dbPathFor(root);
  if (!fs.existsSync(dbFile)) throw new Error(`本地曲库数据库不存在: ${dbFile}`);

  const db = new DatabaseSync(dbFile, { timeout: 5000 });
  let changed = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT id, name FROM files WHERE id = ?').get(localId);
    if (!row) {
      const error = new Error('本地歌曲不存在');
      error.status = 404;
      throw error;
    }
    const oldName = String(row.name || '');
    if (oldName === nextName) {
      db.exec('COMMIT');
      const track = mapRow({ id: localId, name: oldName }, root, 0);
      return { id: localId, name: oldName, title: track.title, artist: track.artist, oldName };
    }

    const duplicate = db
      .prepare('SELECT id FROM files WHERE name = ? AND id <> ?')
      .get(nextName, localId);
    if (duplicate) {
      const error = new Error(`文件名已存在: ${nextName}`);
      error.status = 409;
      throw error;
    }

    const oldFiles = mediaPaths(root, oldName);
    const nextFiles = mediaPaths(root, nextName);
    if (Object.values(nextFiles).some((file) => fs.existsSync(file))) {
      const error = new Error(`目标文件已存在: ${nextName}.mp4`);
      error.status = 409;
      throw error;
    }

    const moved = [];
    try {
      for (const key of ['video', 'vocals', 'accompaniment']) {
        if (!fs.existsSync(oldFiles[key])) continue;
        fs.renameSync(oldFiles[key], nextFiles[key]);
        moved.push([oldFiles[key], nextFiles[key]]);
      }
      db.prepare(
        'UPDATE files SET name = ?, update_time = CURRENT_TIMESTAMP WHERE id = ?',
      ).run(nextName, localId);
      const historyTable = db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'history'")
        .get();
      if (historyTable) {
        db.prepare(
          'UPDATE history SET name = ?, update_time = CURRENT_TIMESTAMP WHERE name = ?',
        ).run(nextName, oldName);
      }
      db.exec('COMMIT');
      changed = true;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      for (const [from, to] of moved.reverse()) {
        try {
          fs.renameSync(to, from);
        } catch {
          // best effort restore
        }
      }
      throw error;
    }

    const track = mapRow({ id: localId, name: nextName }, root, 0);
    return {
      id: localId,
      name: nextName,
      oldName,
      title: track.title,
      artist: track.artist,
      renamedFiles: moved.map(([, to]) => path.basename(to)),
    };
  } catch (error) {
    if (changed) throw error;
    try {
      db.exec('ROLLBACK');
    } catch {
      // transaction may already be closed
    }
    throw error;
  } finally {
    db.close();
    if (changed) invalidateCaches();
  }
}

export function deleteLocalTrack(id) {
  const localId = Number(id);
  if (!Number.isInteger(localId) || localId <= 0) throw new Error('无效的曲库歌曲 ID');
  const root = resolveRoot();
  const dbFile = dbPathFor(root);
  if (!fs.existsSync(dbFile)) throw new Error(`本地曲库数据库不存在: ${dbFile}`);

  const db = new DatabaseSync(dbFile, { timeout: 5000 });
  let changed = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT id, name FROM files WHERE id = ?').get(localId);
    if (!row) {
      const error = new Error('本地歌曲不存在');
      error.status = 404;
      throw error;
    }
    const name = String(row.name || '');
    const files = mediaPaths(root, name);
    const moved = [];
    const stamp = `${process.pid}-${Date.now()}`;
    try {
      let index = 0;
      for (const key of ['video', 'vocals', 'accompaniment']) {
        if (!fs.existsSync(files[key])) continue;
        const temporary = `${files[key]}.deleting-${stamp}-${index++}`;
        fs.renameSync(files[key], temporary);
        moved.push([files[key], temporary]);
      }

      const relationsTable = db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'songtagrelation'")
        .get();
      if (relationsTable) {
        db.prepare('DELETE FROM songtagrelation WHERE song_id = ?').run(localId);
      }
      const historyTable = db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'history'")
        .get();
      if (historyTable) {
        db.prepare('DELETE FROM history WHERE name = ?').run(name);
      }
      db.prepare('DELETE FROM files WHERE id = ?').run(localId);
      db.exec('COMMIT');
      changed = true;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      for (const [original, temporary] of moved.reverse()) {
        try {
          fs.renameSync(temporary, original);
        } catch {
          // best effort restore
        }
      }
      throw error;
    }

    for (const [, temporary] of moved) {
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // The database row is already gone; leave the temp file for manual cleanup.
      }
    }
    return {
      id: localId,
      name,
      deletedFiles: moved.map(([original]) => path.basename(original)),
    };
  } catch (error) {
    if (!changed) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // transaction may already be closed
      }
    }
    throw error;
  } finally {
    db.close();
    if (changed) invalidateCaches();
  }
}
