import type {
  KtvHealth,
  KtvJob,
  KtvLyricCandidate,
  KtvLyricsSearchResult,
  KtvSelectedLyric,
} from '../types';

async function parseJson<T>(res: Response, fallback: string): Promise<T> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json as { error?: string }).error || fallback);
  return json as T;
}

export async function fetchKtvHealth(): Promise<KtvHealth> {
  const res = await fetch('/api/ktv/health');
  return parseJson<KtvHealth>(res, '无法检查制作环境');
}

export async function fetchKtvJobs(): Promise<KtvJob[]> {
  const res = await fetch('/api/ktv/jobs?limit=30');
  const data = await parseJson<{ jobs?: KtvJob[] }>(res, '加载制作记录失败');
  return Array.isArray(data.jobs) ? data.jobs : [];
}

export async function fetchKtvJob(id: string): Promise<KtvJob> {
  const res = await fetch(`/api/ktv/jobs/${encodeURIComponent(id)}`);
  const data = await parseJson<{ job?: KtvJob }>(res, '加载任务失败');
  if (!data.job) throw new Error('任务不存在');
  return data.job;
}

export async function searchKtvLyrics(input: {
  keyword?: string;
  title?: string;
  artist?: string;
  duration?: number;
}): Promise<KtvLyricsSearchResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value != null && value !== '') params.set(key, String(value));
  }
  const res = await fetch(`/api/ktv/lyrics/search?${params}`);
  const data = await parseJson<KtvLyricsSearchResult>(res, '搜索歌词失败');
  return {
    keyword: data.keyword || input.keyword || '',
    candidates: Array.isArray(data.candidates) ? data.candidates : [],
    errors: Array.isArray(data.errors) ? data.errors : [],
  };
}

export async function fetchKtvLyric(candidate: KtvLyricCandidate): Promise<KtvSelectedLyric> {
  const res = await fetch('/api/ktv/lyrics/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source: candidate.source,
      providerId: candidate.providerId,
      title: candidate.title,
      artist: candidate.artist,
      duration: candidate.duration || 0,
    }),
  });
  const data = await parseJson<{ lyric?: KtvSelectedLyric }>(res, '加载歌词失败');
  if (!data.lyric) throw new Error('这个候选没有可用歌词');
  return data.lyric;
}

export async function deleteKtvJob(id: string): Promise<void> {
  const res = await fetch(`/api/ktv/jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await parseJson<{ ok?: boolean }>(res, '删除任务失败');
}

export async function publishKtvJob(id: string): Promise<KtvJob> {
  const res = await fetch(`/api/ktv/jobs/${encodeURIComponent(id)}/publish`, {
    method: 'POST',
  });
  const data = await parseJson<{ job?: KtvJob }>(res, '提交到本地曲库失败');
  if (!data.job) throw new Error('提交到本地曲库失败');
  return data.job;
}

export async function createKtvJob(input: {
  source?: 'url' | 'local';
  url?: string;
  localId?: number;
  title?: string;
  artist?: string;
  lyrics?: string;
  language?: string;
  mode?: 'ktv' | 'import';
  autoPublish?: boolean;
}): Promise<KtvJob> {
  const res = await fetch('/api/ktv/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJson<{ job?: KtvJob }>(res, '创建制作任务失败');
  if (!data.job) throw new Error('创建任务失败');
  return data.job;
}
