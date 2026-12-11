// 标题清洗：去除"(N 封私信)""(N)""【N条消息】"类噪声，超长截短（纯函数）

// 默认噪声正则（用户可在 options 页增删）
export const DEFAULT_NOISE_PATTERNS = [
  '^[（(]\\d+[)）]\\s*',                                        // (3) Facebook
  '[（(【\\[]\\s*\\d+\\s*(封私信|条私信|条消息|条评论|条回复|封邮件|个通知|条未读|封未读|new|条微博)\\s*[)）】\\]]', // 中文消息计数
  '^\\s*\\d+\\s*条?(未读|消息|通知)[：:|-]?\\s*',              // 3条消息：
  '\\s*[-–—_]\\s*\\(\\d+\\)\\s*$',                            // 尾部 " - (12)"
];

export function compilePatterns(list) {
  const out = [];
  for (const p of list || []) {
    try {
      out.push(new RegExp(p, 'gi'));
    } catch {
      // 忽略用户写的坏正则
    }
  }
  return out;
}

/**
 * 清洗标题，返回 null 表示无需修改。
 * @returns {{title: string, changed: boolean}}
 */
export function cleanTitle(title, noisePatterns = DEFAULT_NOISE_PATTERNS, maxLen = 60) {
  let t = (title || '').trim();
  const before = t;
  for (const re of compilePatterns(noisePatterns)) {
    t = t.replace(re, '').trim();
  }
  // 连续分隔符/空白收敛
  t = t.replace(/\s{2,}/g, ' ').replace(/^[-–—_|·\s]+|[-–—_|·\s]+$/g, '');
  if (maxLen > 0 && t.length > maxLen) {
    t = t.slice(0, maxLen - 1).replace(/[-–—_|·\s]+$/, '') + '…';
  }
  return { title: t, changed: t !== before && t.length > 0 };
}
