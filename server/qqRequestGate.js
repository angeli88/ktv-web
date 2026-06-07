/** QQ 本地 API 请求串行化，避免触发 429 限流 */

const MIN_GAP_MS = 450;
const QQ_429_BACKOFF_MS = [2000, 5000, 10000];

let chain = Promise.resolve();
let lastAt = 0;

/** @type {Map<string, Promise<unknown>>} */
const inflight = new Map();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isRateLimited(err) {
  const msg = String(err?.message || err);
  return err?.status === 429 || msg.includes('429') || msg.includes('过于频繁');
}

export function runQQRequest(task) {
  const run = chain.then(async () => {
    const wait = Math.max(0, MIN_GAP_MS - (Date.now() - lastAt));
    if (wait) await sleep(wait);
    lastAt = Date.now();
    return task();
  });
  chain = run.catch(() => {});
  return run;
}

/** 同 URL 并发去重 + 串行队列 + 429 退避重试 */
export async function fetchQQThroughGate(url, fetcher, retries = 3) {
  const existing = inflight.get(url);
  if (existing) return existing;

  const job = runQQRequest(async () => {
    let lastErr;
    for (let i = 0; i < retries; i++) {
      try {
        return await fetcher();
      } catch (e) {
        lastErr = e;
        if (i >= retries - 1) break;
        const delay = isRateLimited(e) ? QQ_429_BACKOFF_MS[i] ?? 10000 : 400 * (i + 1);
        await sleep(delay);
      }
    }
    throw lastErr;
  }).finally(() => {
    inflight.delete(url);
  });

  inflight.set(url, job);
  return job;
}
