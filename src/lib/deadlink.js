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
    // reached=true 表示服务器有响应（哪怕是 4xx/5xx）；reached=false 表示根本没触达服务器
    if (res.status === 404 || res.status === 410) return { status: STATUS.PAGE_DEAD, reached: true };
    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
      return { status: STATUS.UNREACHABLE, reached: true };
    }
    return { status: STATUS.OK, reached: true }; // 2xx/3xx
  } catch {
    // 超时、DNS 失败、连接拒绝等 —— 服务器未响应
    return { status: STATUS.UNREACHABLE, reached: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 并发探测全部链接，再按域名聚合判定整站嫌疑。
 * @param items [{id,url}]
 * @param opts { concurrency, timeout, onProgress(done,total) }
 * @returns Map<id, {status, reached:boolean}>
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
      results.set(it.id, await probe(it.url, timeout));
      done++;
      onProgress(done, done + queue.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));

  // 域名聚合：只有当某域名下所有探针都「根本没触达服务器」（DNS/连接/超时，reached=false）
  // 且数量 ≥3 时，才判整站嫌疑。404/403/500 都说明服务器有响应 → 站点是活的，只能算单页/暂时问题。
  const byHost = new Map();
  for (const it of items) {
    const st = results.get(it.id);
    if (!st) continue;
    const h = getHost(it.url);
    if (!h) continue;
    if (!byHost.has(h)) byHost.set(h, { total: 0, networkFail: 0, ids: [] });
    const agg = byHost.get(h);
    agg.total++;
    if (st.reached === false) {
      agg.networkFail++;
      agg.ids.push(it.id);
    }
  }
  for (const agg of byHost.values()) {
    if (agg.total >= 3 && agg.networkFail === agg.total) {
      for (const id of agg.ids) results.set(id, { status: STATUS.SITE_SUSPECT, reached: false });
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
