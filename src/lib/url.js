// URL 归一化与去重比对（纯函数，可单测）

// 常见跟踪参数，去重比对前剔除
export const DEFAULT_TRACKING_PARAMS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'fbclid', 'gclid', 'dclid', 'msclkid', 'yclid', 'spm', 'scm',
  'ref', 'ref_src', 'ref_url', 'source', 'share_source',
  'mc_cid', 'mc_eid', 'igshid', '_ga', '_gl', '_openstat',
  'timestamp', 'ts', '_t', '_', 'from', 'bbid', 'vd_source',
];

/**
 * 归一化 URL：剔除跟踪参数、去 hash、小写 host、去 www、去默认端口、
 * 去路径尾斜杠、参数排序，得到稳定可比较的字符串。
 */
export function normalizeUrl(raw, extraParams = []) {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return raw;

    const drop = new Set([...DEFAULT_TRACKING_PARAMS, ...extraParams].map((s) => s.toLowerCase()));
    for (const k of [...u.searchParams.keys()]) {
      const lk = k.toLowerCase();
      if (drop.has(lk) || lk.startsWith('utm_')) u.searchParams.delete(k);
    }
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
      u.port = '';
    }
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
    // 参数排序保证比较稳定性
    const entries = [...u.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    u.search = '';
    for (const [k, v] of entries) u.searchParams.append(k, v);
    return u.href;
  } catch {
    return raw;
  }
}

/**
 * 近似重复 key：忽略全部 query，仅按 协议+host+路径 比对。
 * 用于发现"同一页面不同参数"的近似重复。
 */
export function nearKey(raw) {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return null;
    let p = u.pathname;
    if (p.length > 1) p = p.replace(/\/+$/, '');
    return `${u.protocol}//${u.hostname.toLowerCase().replace(/^www\./, '')}${p}`;
  } catch {
    return null;
  }
}

export function getOrigin(raw) {
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

export function getHost(raw) {
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** 是否站点首页（路径为空或仅 /） */
export function isHomepage(raw) {
  try {
    const u = new URL(raw);
    return (u.pathname === '/' || u.pathname === '') && !u.search;
  } catch {
    return false;
  }
}
