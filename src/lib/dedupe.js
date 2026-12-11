// 重复书签检测：精确（归一化后相同）+ 近似（同页面不同参数）（纯函数）
import { normalizeUrl, nearKey } from './url.js';

/**
 * @param items 扁平书签数组 [{id,title,url,parentTitle,dateAdded}]
 * @returns {{ exact: Array<{key:string, items:Array}>, near: Array<{key:string, items:Array}> }}
 */
export function findDuplicates(items, extraTrackingParams = []) {
  const byNorm = new Map();
  const byNear = new Map();

  for (const it of items) {
    if (!it.url) continue;
    const n = normalizeUrl(it.url, extraTrackingParams);
    if (!byNorm.has(n)) byNorm.set(n, []);
    byNorm.get(n).push(it);

    const k = nearKey(it.url);
    if (k) {
      if (!byNear.has(k)) byNear.set(k, []);
      byNear.get(k).push(it);
    }
  }

  const exact = [...byNorm.entries()]
    .filter(([, arr]) => arr.length > 1)
    .map(([key, arr]) => ({ key, items: arr.sort((a, b) => (a.dateAdded || 0) - (b.dateAdded || 0)) }));

  // 近似重复：排除已被精确重复覆盖的组合
  const exactIds = new Set(exact.flatMap((g) => g.items.map((i) => i.id)));
  const near = [...byNear.entries()]
    .filter(([, arr]) => arr.length > 1)
    .map(([key, arr]) => ({ key, items: arr.filter((i) => !exactIds.has(i.id)) }))
    .filter((g) => g.items.length > 1);

  return { exact, near };
}
