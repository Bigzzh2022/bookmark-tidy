// 死链三态检测：page-dead（单页失效）/ site-suspect（整站疑似失效）/ unreachable（反爬或暂时不可达）
import { getHost } from './url.js';

export const STATUS = {
  OK: 'ok',
  PAGE_DEAD: 'page-dead',
  UNREACHABLE: 'unreachable',
  SITE_SUSPECT: 'site-suspect',
};

async function probe(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: ctrl.signal,
      credentials: 'omit',
      redirect: 'follow',
      cache: 'no-store',
    });
    // 不消费 body，立刻断开，省流量
    try { res.body?.cancel(); } catch { /* ignore */ }
    if (res.status === 404 || res.status === 410) return STATUS.PAGE_DEAD;
    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
      return STATUS.UNREACHABLE;
    }
    return STATUS.OK; // 2xx/3xx
  } catch {
    // 超时、DNS 失败、连接拒绝等 —— 可能是暂时不可达，也可能是整站没了，先记 unreachable
    return STATUS.UNREACHABLE;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 并发探测全部链接，再按域名聚合判定整站嫌疑。
 * @param items [{id,url}]
 * @param opts { concurrency, timeout, onProgress(done,total) }
 * @returns Map<id, {status, httpChecked:boolean}>
 */
export async function checkLinks(items, opts = {}) {
  const concurrency = opts.concurrency ?? 6;
  const timeout = opts.timeout ?? 8000;
  const onProgress = opts.onProgress || (() => {});
  const results = new Map();
  const queue = items.filter((i) => i.url && /^https?:/i.test(i.url));
  let done = 0;

  async function worker() {
    while (queue.length) {
      const it = queue.shift();
      if (!it) break;
      results.set(it.id, { status: await probe(it.url, timeout) });
      done++;
      onProgress(done, done + queue.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));

  // 域名聚合：同域名 ≥3 条且全部失败 → 整站嫌疑（覆盖其中的 unreachable/page-dead）
  const byHost = new Map();
  for (const it of items) {
    const st = results.get(it.id);
    if (!st) continue;
    const h = getHost(it.url);
    if (!h) continue;
    if (!byHost.has(h)) byHost.set(h, { total: 0, failed: 0, ids: [] });
    const agg = byHost.get(h);
    agg.total++;
    if (st.status !== STATUS.OK) {
      agg.failed++;
      agg.ids.push(it.id);
    }
  }
  for (const agg of byHost.values()) {
    if (agg.total >= 3 && agg.failed === agg.total) {
      for (const id of agg.ids) results.set(id, { status: STATUS.SITE_SUSPECT });
    }
  }
  return results;
}

export const STATUS_LABEL = {
  [STATUS.OK]: '正常',
  [STATUS.PAGE_DEAD]: '页面失效 (404/410)',
  [STATUS.UNREACHABLE]: '暂时不可达 / 反爬',
  [STATUS.SITE_SUSPECT]: '整站疑似失效',
};
