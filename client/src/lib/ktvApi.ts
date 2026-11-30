import type { KtvHealth, KtvJob } from '../types';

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

export async function createKtvJob(input: {
  url: string;
  title?: string;
  artist?: string;
  lyrics?: string;
  language?: string;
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
