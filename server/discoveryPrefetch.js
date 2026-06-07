import {
  fetchArtistList,
  fetchChartList,
  fetchChartTracks,
  fetchPlaylistList,
  musicServicesHealth,
} from './musicBridge.js';

const HOT_CHART_RE = /热歌|飙升|新歌|流行|抖音|巅峰|原创/;
const WARM_CHART_COUNT = 4;
const WARMUP_DELAY_MS = 4000;
const QQ_WARM_GAP_MS = 600;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function pickHotCharts(charts) {
  if (!Array.isArray(charts) || !charts.length) return [];
  const hot = charts.filter((c) => HOT_CHART_RE.test(c.name || ''));
  return (hot.length ? hot : charts).slice(0, WARM_CHART_COUNT);
}

async function warmSource(source) {
  const { charts } = await fetchChartList(source);
  const hot = pickHotCharts(charts);
  await fetchArtistList(source, { page: 1 });
  await fetchPlaylistList(source);
  const gap = source === 'qq' ? QQ_WARM_GAP_MS : 0;
  for (const chart of hot) {
    await fetchChartTracks(source, chart.id, 1);
    if (gap) await sleep(gap);
  }
  console.log(
    `[discovery-cache] ${source} 已预热：榜单 ${charts.length} 个，热门榜歌曲 ${hot.length} 个，歌手列表 1 页`,
  );
}

export async function warmDiscoveryCache() {
  const health = await musicServicesHealth();
  if (!health.ncm && !health.qq) {
    console.warn('[discovery-cache] 音乐 API 未就绪，跳过预热');
    return;
  }

  console.log('[discovery-cache] 开始预热（榜单/歌手/歌单 24h，我的歌单 5h）…');
  try {
    if (health.ncm) await warmSource('netease');
    if (health.qq) await warmSource('qq');
  } catch (e) {
    console.warn('[discovery-cache] 预热失败:', e.message);
  }
  console.log('[discovery-cache] 预热任务结束');
}

/** 服务启动后延迟执行，避免与 ncm/qq 同时抢端口 */
export function startDiscoveryCacheWarmup() {
  setTimeout(() => {
    warmDiscoveryCache().catch((e) => {
      console.warn('[discovery-cache] 预热异常:', e.message);
    });
  }, WARMUP_DELAY_MS).unref();
}
