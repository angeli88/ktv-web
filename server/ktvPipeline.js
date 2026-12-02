import { spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getLocalSongById,
  localLibraryHealth,
  publishLocalTrack,
} from './localLibrary.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(process.env.KTV_DATA_DIR || path.join(__dirname, 'data/ktv-jobs'));
const PIPELINE_DIR = path.resolve(
  process.env.KTV_PIPELINE_DIR || path.join(__dirname, '../services/ktv-pipeline'),
);
const VENV_PYTHON = path.join(PIPELINE_DIR, '.venv/bin/python');
const PYTHON = process.env.KTV_PYTHON || (fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : 'python3');
const requestedConcurrency = Number(process.env.KTV_CONCURRENCY || 1);
const MAX_CONCURRENCY =
  Number.isFinite(requestedConcurrency) && requestedConcurrency >= 1
    ? Math.floor(requestedConcurrency)
    : 1;
let healthCache = { at: 0, value: null };
const STAGE_LABELS = {
  download: '下载视频',
  lyrics: '准备歌词',
  separate: '分离人声',
  align: '逐字对齐',
  render: '渲染视频',
  done: '完成',
};
const IMPORT_STAGE_LABELS = {
  download: '下载视频',
  done: '完成',
};
const LOCAL_STAGE_LABELS = {
  ...STAGE_LABELS,
  download: '读取本地视频',
};

const pending = [];
const running = new Map();
const LYRIC_SOURCES = new Set(['netease', 'qq', 'lrclib']);

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function jobDir(id) {
  return path.join(DATA_DIR, id);
}

function jobFile(id) {
  return path.join(jobDir(id), 'job.json');
}

function readJob(id) {
  try {
    return JSON.parse(fs.readFileSync(jobFile(id), 'utf8'));
  } catch {
    return null;
  }
}

function writeJob(id, job) {
  ensureDir(jobDir(id));
  job.updatedAt = Date.now();
  const temp = `${jobFile(id)}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(job, null, 2)}\n`);
  fs.renameSync(temp, jobFile(id));
}

function makeId() {
  return `ktv-${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}`;
}

function cleanText(value, limit) {
  return String(value || '').trim().slice(0, limit);
}

function validUrl(raw) {
  try {
    const url = new URL(String(raw));
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}

function cleanDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function parseJsonOutput(text) {
  const output = String(text || '').trim();
  if (!output) return null;
  try {
    return JSON.parse(output);
  } catch {
    for (const line of output.split(/\r?\n/).reverse()) {
      try {
        return JSON.parse(line);
      } catch {
        // Keep looking for the final JSON line.
      }
    }
  }
  return null;
}

function runPipelineJson(args, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, args, {
      cwd: PIPELINE_DIR,
      env: {
        ...process.env,
        PYTHONPATH: PIPELINE_DIR,
        PYTHONUNBUFFERED: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(reject, new Error('歌词服务响应超时，请稍后重试'));
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 2_000_000) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      finish(reject, new Error(`无法启动歌词服务：${error.message}`));
    });
    child.on('close', (code) => {
      const payload = parseJsonOutput(stdout);
      if (payload?.error) {
        finish(reject, new Error(String(payload.error)));
        return;
      }
      if (code !== 0) {
        const detail = String(stderr || stdout || '').trim();
        finish(reject, new Error(detail || `歌词服务异常退出（code ${code}）`));
        return;
      }
      if (!payload) {
        finish(reject, new Error('歌词服务返回了无法解析的结果'));
        return;
      }
      finish(resolve, payload);
    });
  });
}

function publicJob(job) {
  if (!job) return null;
  const { sourcePath, ...visible } = job;
  const files = {};
  for (const [key, relative] of Object.entries(job.artifacts || {})) {
    if (!relative) continue;
    if (key === 'video') {
      const filename = path.basename(relative);
      const stat = fs.existsSync(path.join(jobDir(job.id), relative))
        ? fs.statSync(path.join(jobDir(job.id), relative))
        : null;
      const version = stat ? Math.floor(stat.mtimeMs) : 0;
      files[key] = `/api/ktv/jobs/${job.id}/video?v=${version}`;
      files[`${key}Name`] = filename;
    } else {
      files[key] = `/api/ktv/jobs/${job.id}/file/${encodeURIComponent(path.basename(relative))}`;
    }
  }
  return {
    ...visible,
    files,
    stageLabel: job.stageLabels?.[job.stage] || STAGE_LABELS[job.stage] || job.stage,
  };
}

export function listKtvJobs(limit = 20) {
  ensureDir(DATA_DIR);
  const jobs = [];
  for (const entry of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const job = readJob(entry.name);
    if (job) jobs.push(publicJob(job));
  }
  jobs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return jobs.slice(0, Math.max(1, Math.min(100, Number(limit) || 20)));
}

export function getKtvJob(id) {
  return publicJob(readJob(String(id || '')));
}

function findActiveJobByUrl(url) {
  ensureDir(DATA_DIR);
  for (const entry of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const job = readJob(entry.name);
    if (
      job?.url === url &&
      (job.status === 'queued' || job.status === 'running')
    ) {
      return job;
    }
  }
  return null;
}

function findActiveJobByLocalId(localId) {
  ensureDir(DATA_DIR);
  for (const entry of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const job = readJob(entry.name);
    if (
      job?.sourceKind === 'local' &&
      Number(job.sourceLocalId) === localId &&
      (job.status === 'queued' || job.status === 'running')
    ) {
      return job;
    }
  }
  return null;
}

export function deleteKtvJob(id) {
  const key = String(id || '');
  const job = readJob(key);
  if (!job) return false;
  if (job.status === 'running') {
    const error = new Error('任务正在处理，无法删除');
    error.status = 409;
    throw error;
  }
  const queued = pending.indexOf(key);
  if (queued >= 0) pending.splice(queued, 1);
  const dir = path.resolve(jobDir(key));
  const root = path.resolve(DATA_DIR);
  if (!dir.startsWith(`${root}${path.sep}`)) {
    const error = new Error('无效的任务路径');
    error.status = 400;
    throw error;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

export function publishKtvJob(id) {
  const key = String(id || '');
  const job = readJob(key);
  if (!job) {
    const error = new Error('任务不存在');
    error.status = 404;
    throw error;
  }
  if (job.status !== 'completed') {
    const error = new Error('任务尚未完成，无法入库');
    error.status = 409;
    throw error;
  }
  const video = resolveKtvVideo(key);
  if (!video) {
    const error = new Error('成片文件不存在');
    error.status = 409;
    throw error;
  }
  const title =
    cleanText(job.song?.title || job.request?.title || '', 120) || '未命名 KTV';
  const artist = cleanText(job.song?.artist || job.request?.artist || '', 80);
  const local = publishLocalTrack({ title, artist, videoPath: video });
  job.local = { ...local, publishedAt: Date.now() };
  job.message =
    job.mode === 'import' ? '原视频已加入本地曲库' : 'KTV 视频已加入本地曲库';
  delete job.publishError;
  writeJob(key, job);
  return publicJob(job);
}

function autoPublishJob(id) {
  const job = readJob(id);
  if (!job?.autoPublish || job.local || job.status !== 'completed') return;
  try {
    publishKtvJob(id);
  } catch (error) {
    const latest = readJob(id);
    if (!latest) return;
    latest.publishError = {
      message: String(error?.message || error),
      at: Date.now(),
    };
    writeJob(id, latest);
  }
}

export async function searchKtvLyrics(input = {}) {
  const keyword = cleanText(input.keyword, 200);
  const title = cleanText(input.title, 200);
  const artist = cleanText(input.artist, 200);
  if (!keyword && !title && !artist) {
    const error = new Error('请先填写歌名、歌手或搜索关键词');
    error.status = 400;
    throw error;
  }
  const payload = await runPipelineJson([
    '-m',
    'ktv_pipeline.lyrics_tool',
    'search',
    '--keyword',
    keyword,
    '--title',
    title,
    '--artist',
    artist,
    '--duration',
    String(cleanDuration(input.duration)),
  ]);
  return {
    keyword: String(payload.keyword || keyword || `${title} ${artist}`.trim()),
    candidates: Array.isArray(payload.candidates) ? payload.candidates : [],
    errors: Array.isArray(payload.errors) ? payload.errors.map(String) : [],
  };
}

export async function fetchKtvLyric(input = {}) {
  const source = cleanText(input.source, 20).toLowerCase();
  const providerId = cleanText(input.providerId, 200);
  if (!LYRIC_SOURCES.has(source) || !providerId) {
    const error = new Error('歌词候选参数无效');
    error.status = 400;
    throw error;
  }
  const payload = await runPipelineJson([
    '-m',
    'ktv_pipeline.lyrics_tool',
    'fetch',
    '--source',
    source,
    '--provider-id',
    providerId,
    '--title',
    cleanText(input.title, 200),
    '--artist',
    cleanText(input.artist, 200),
    '--duration',
    String(cleanDuration(input.duration)),
  ]);
  if (!payload.lyric) throw new Error('这个候选没有可用歌词');
  return payload.lyric;
}

export function createKtvJob(input = {}) {
  const requestedMode = cleanText(input.mode, 20).toLowerCase();
  if (requestedMode && requestedMode !== 'ktv' && requestedMode !== 'import') {
    const error = new Error('不支持的任务类型');
    error.status = 400;
    throw error;
  }
  const mode = requestedMode === 'import' ? 'import' : 'ktv';
  const requestedSource = cleanText(input.source, 12).toLowerCase();
  if (requestedSource && requestedSource !== 'url' && requestedSource !== 'local') {
    const error = new Error('不支持的视频来源');
    error.status = 400;
    throw error;
  }
  const hasLocalId = input.localId != null && String(input.localId).trim() !== '';
  const useLocal = requestedSource === 'local' || (requestedSource !== 'url' && hasLocalId);
  let url = '';
  let localTrack = null;
  let localFiles = null;
  if (useLocal) {
    if (mode === 'import') {
      const error = new Error('本地曲库视频已经在曲库中，无需再次入库');
      error.status = 400;
      throw error;
    }
    const localId = Number(input.localId);
    if (!Number.isInteger(localId) || localId <= 0) {
      const error = new Error('请选择有效的本地曲库视频');
      error.status = 400;
      throw error;
    }
    try {
      ({ track: localTrack, files: localFiles } = getLocalSongById(localId));
    } catch {
      const error = new Error('本地曲库视频不存在或已被删除');
      error.status = 404;
      throw error;
    }
    const active = findActiveJobByLocalId(localId);
    if (active) {
      const error = new Error('这个本地曲库视频已经在制作队列中');
      error.status = 409;
      throw error;
    }
    url = `local://library/${localId}`;
  } else {
    url = cleanText(input.url, 2048);
    if (!validUrl(url)) {
      const error = new Error('请输入有效的视频链接');
      error.status = 400;
      throw error;
    }
  }
  if (mode === 'import') {
    const active = findActiveJobByUrl(url);
    if (active) {
      const error = new Error('这个视频已经在下载或制作队列中');
      error.status = 409;
      throw error;
    }
  }
  const lyrics = cleanText(input.lyrics, 50000);
  const id = makeId();
  const now = Date.now();
  const stageLabels =
    mode === 'import'
      ? IMPORT_STAGE_LABELS
      : useLocal
        ? LOCAL_STAGE_LABELS
        : STAGE_LABELS;
  const title = cleanText(input.title, 200) || cleanText(localTrack?.title, 200);
  const artist = cleanText(input.artist, 200) || cleanText(localTrack?.artist, 80);
  const job = {
    id,
    url,
    mode,
    sourceKind: useLocal ? 'local' : 'url',
    sourceLocalId: useLocal ? Number(input.localId) : null,
    sourceName: useLocal ? localTrack?.localName || '' : null,
    sourcePath: useLocal ? localFiles?.video || null : null,
    autoPublish: mode === 'import' ? true : Boolean(input.autoPublish),
    status: 'queued',
    stage: 'download',
    stageLabel: stageLabels.download,
    progress: 0,
    message: mode === 'import' ? '等待下载…' : '等待处理…',
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    request: {
      title,
      artist,
      language: cleanText(input.language, 20) || 'auto',
      lyrics: lyrics || null,
    },
    stageLabels,
    stages: Object.entries(stageLabels)
      .filter(([key]) => key !== 'done')
      .map(([key, label]) => ({
        key,
        label,
        status: 'pending',
        startedAt: null,
        finishedAt: null,
        message: '',
      })),
    artifacts: {},
    error: null,
  };
  ensureDir(path.join(jobDir(id), 'work'));
  ensureDir(path.join(jobDir(id), 'output'));
  writeJob(id, job);
  enqueue(id);
  return publicJob(job);
}

function enqueue(id) {
  pending.push(id);
  pump();
}

function markFailed(id, message) {
  const job = readJob(id);
  if (!job || job.status === 'completed' || job.status === 'failed') return;
  job.status = 'failed';
  job.message = message;
  job.error = { code: `${job.stage || 'processing'}_failed`, message };
  job.finishedAt = Date.now();
  for (const stage of job.stages || []) {
    if (stage.key === job.stage && stage.status === 'running') {
      stage.status = 'failed';
      stage.finishedAt = Date.now();
      stage.message = message;
    }
  }
  writeJob(id, job);
}

function pump() {
  while (running.size < MAX_CONCURRENCY && pending.length) {
    const id = pending.shift();
    const job = readJob(id);
    if (!job) continue;
    if (job.status !== 'queued') continue;

    job.status = 'running';
    job.startedAt = job.startedAt || Date.now();
    job.message = '流水线启动中…';
    writeJob(id, job);

    const logPath = path.join(jobDir(id), 'pipeline.log');
    const logStream = fs.createWriteStream(logPath, { flags: 'a' });
    const child = spawn(PYTHON, ['-m', 'ktv_pipeline.main', '--job', jobFile(id)], {
      cwd: PIPELINE_DIR,
      env: {
        ...process.env,
        PORT: process.env.PORT || '5173',
        PYTHONPATH: PIPELINE_DIR,
        PYTHONUNBUFFERED: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    running.set(id, child);
    child.stdout.pipe(logStream, { end: false });
    child.stderr.pipe(logStream, { end: false });

    const finish = (message) => {
      running.delete(id);
      logStream.end();
      if (message) markFailed(id, message);
      pump();
    };
    child.on('error', (error) => {
      finish(`无法启动 KTV 流水线：${error.message}`);
    });
    child.on('close', (code) => {
      const latest = readJob(id);
      if (code !== 0 && latest?.status !== 'failed') {
        finish(`KTV 流水线异常退出（code ${code}）`);
      } else if (code === 0 && latest?.status !== 'completed') {
        finish('KTV 流水线结束，但没有生成完整成品');
      } else {
        autoPublishJob(id);
        finish(null);
      }
    });
  }
}

export function resolveKtvArtifact(id, filename) {
  const job = readJob(String(id || ''));
  if (!job) return null;
  const wanted = path.basename(String(filename || ''));
  for (const [key, relative] of Object.entries(job.artifacts || {})) {
    if (!relative || path.basename(relative) !== wanted) continue;
    const absolute = path.resolve(jobDir(job.id), relative);
    const root = path.resolve(jobDir(job.id));
    if (!absolute.startsWith(`${root}${path.sep}`) || !fs.existsSync(absolute)) return null;
    return { key, path: absolute };
  }
  return null;
}

export function resolveKtvVideo(id) {
  const job = readJob(String(id || ''));
  const relative = job?.artifacts?.video;
  if (!relative) return null;
  const absolute = path.resolve(jobDir(job.id), relative);
  const root = path.resolve(jobDir(job.id));
  if (!absolute.startsWith(`${root}${path.sep}`) || !fs.existsSync(absolute)) return null;
  return absolute;
}

function commandExists(command) {
  if (!command) return false;
  return spawnSync(command, ['--version'], { stdio: 'ignore', timeout: 5000 }).status === 0;
}

function pythonHealth() {
  const result = spawnSync(PYTHON, ['-m', 'ktv_pipeline.main', '--check'], {
    cwd: PIPELINE_DIR,
    env: { ...process.env, PYTHONPATH: PIPELINE_DIR, KTV_HEALTH_LOCAL_ONLY: '1' },
    encoding: 'utf8',
    timeout: 20000,
  });
  const output = String(result.stdout || '').trim();
  if (!output) {
    return {
      ok: false,
      available: false,
      checks: {},
      detail: result.error?.message || String(result.stderr || '').trim() || 'Python 环境不可用',
    };
  }
  try {
    return { ...JSON.parse(output), available: true };
  } catch {
    return { ok: false, available: false, checks: {}, detail: 'Python 环境检查返回了无法解析的结果' };
  }
}

export async function getKtvHealth() {
  if (healthCache.value && Date.now() - healthCache.at < 20_000) {
    return healthCache.value;
  }
  const biliBase = (process.env.BILI_API_URL || 'http://127.0.0.1:8091').replace(/\/$/, '');
  let bilibiliBridge = false;
  try {
    const response = await fetch(`${biliBase}/health`, { signal: AbortSignal.timeout(3000) });
    bilibiliBridge = response.ok;
  } catch {
    bilibiliBridge = false;
  }
  const local = pythonHealth();
  const localChecks = local.checks || {};
  const aligner = (process.env.KTV_ALIGNER || 'qwen').trim().toLowerCase();
  const useQwen = !['whisper', 'asr'].includes(aligner);
  const ytdlpCommand = process.env.KTV_YTDLP || 'yt-dlp';
  const ytdlp = commandExists(ytdlpCommand);
  const localLibrary = localLibraryHealth().ok;
  const checks = {
    ffmpeg: Boolean(localChecks.ffmpeg),
    ffprobe: Boolean(localChecks.ffprobe),
    assFilter: Boolean(localChecks.assFilter),
    qwenAligner: Boolean(localChecks.qwenAligner),
    fasterWhisper: Boolean(localChecks.fasterWhisper),
    audioSeparator: Boolean(localChecks.audioSeparator),
    pipelinePython: Boolean(local.available),
    bilibiliBridge,
    ytdlp,
    localLibrary,
  };
  const alignerReady = useQwen ? checks.qwenAligner : checks.fasterWhisper;
  const localReady =
    checks.ffmpeg &&
    checks.ffprobe &&
    checks.assFilter &&
    alignerReady &&
    checks.audioSeparator &&
    checks.pipelinePython;
  const sourceReady = checks.bilibiliBridge || checks.ytdlp || checks.localLibrary;
  let hint = null;
  if (!checks.pipelinePython) {
    hint = local.detail || '未找到可用的 KTV Python 环境，请运行 npm run ktv:setup 或设置 KTV_PYTHON';
  } else if (!checks.ffmpeg || !checks.ffprobe) {
    hint = '缺少 ffmpeg / ffprobe，请先安装';
  } else if (!checks.assFilter) {
    hint = '当前 ffmpeg 未启用 ass 字幕滤镜，请安装带 libass 的版本';
  } else if (!alignerReady || !checks.audioSeparator) {
    const missing = [
      !alignerReady && (useQwen ? 'qwen-asr' : 'faster-whisper'),
      !checks.audioSeparator && 'audio-separator',
    ].filter(Boolean);
    hint = `Python 环境缺少 ${missing.join(' 和 ')}，请运行 npm run ktv:setup`;
  } else if (!sourceReady) {
    hint = 'B 站解析服务未启动，本地曲库也不可用；请检查曲库目录或安装 yt-dlp';
  }
  const value = {
    ok: localReady && sourceReady,
    detail: local.detail || null,
    checks: {
      ffmpeg: checks.ffmpeg,
      ffprobe: checks.ffprobe,
      assFilter: checks.assFilter,
      qwenAligner: checks.qwenAligner,
      fasterWhisper: checks.fasterWhisper,
      audioSeparator: checks.audioSeparator,
      pipelinePython: checks.pipelinePython,
      bilibiliBridge: checks.bilibiliBridge,
      ytdlp: checks.ytdlp,
      localLibrary: checks.localLibrary,
    },
    python: PYTHON,
    venv: path.isAbsolute(PYTHON) && fs.existsSync(PYTHON),
    aligner: useQwen ? 'qwen' : 'whisper',
    pipelineDir: PIPELINE_DIR,
    qwenModel: process.env.KTV_QWEN_MODEL || 'Qwen/Qwen3-ForcedAligner-0.6B',
    whisperModel: process.env.KTV_WHISPER_MODEL || 'small',
    separatorModel: process.env.KTV_SEPARATOR_MODEL || 'UVR-MDX-NET-Inst_HQ_3.onnx',
    concurrency: MAX_CONCURRENCY,
    hint,
  };
  healthCache = { at: Date.now(), value };
  return value;
}

export function recoverKtvJobs() {
  ensureDir(DATA_DIR);
  for (const entry of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const job = readJob(entry.name);
    if (job?.status === 'queued' || job?.status === 'running') {
      job.status = 'failed';
      job.error = { code: 'interrupted', message: '服务重启导致任务中断，请重新提交' };
      job.message = job.error.message;
      job.finishedAt = Date.now();
      writeJob(entry.name, job);
    }
  }
}
