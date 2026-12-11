// URL 规则分类：账号链接 / 版本链接 / 一次性文章 vs 网站（纯函数）
import { isHomepage, getOrigin } from './url.js';

// 账号相关（带个人身份参数的链接，通常换设备/换账号就失效）
export const DEFAULT_ACCOUNT_PATTERNS = [
  '[?&](uid|user_id|userid|mid|openid|token|session|sid|auth|access_token)=',
  '/(users?|u|member|profile|space|home)/[@\\w.-]+',
  '/(my|me|account|personal)(/|$)',
  'member\\.php',
];

// 版本/语言相关（如文档的特定版本、特定语言页，容易过时）
export const DEFAULT_VERSION_PATTERNS = [
  '/(en|en-us|zh|zh-cn|zh-tw|cn|ja|ko)(/|$)',
  '[?&](lang|locale|language)=',
  '/(stable|latest|beta|dev|nightly|master)(/|$)',
  '/v?\\d+(\\.\\d+)+/',          // /v1.2/ /3.4.1/
];

// 一次性文章（读后基本不会再访问，建议归档而非留在常用夹）
export const DEFAULT_ARTICLE_PATTERNS = [
  '/(article|post|blog|p|news|story|item|detail|note)s?/\\S*\\d+',
  '/\\d{4}/\\d{2}(/\\d{2})?/',   // 日期路径
  '[?&](id|p|aid|nid|vid)=\\d+',
  '\\.(html?|shtml|aspx?|php)$',
];

function matchAny(url, patterns) {
  for (const p of patterns || []) {
    try {
      if (new RegExp(p, 'i').test(url)) return p;
    } catch { /* 忽略坏正则 */ }
  }
  return null;
}

/**
 * 分类一条书签 URL。
 * @returns {{ tags: string[], suggestion: null | {type: string, text: string, newUrl?: string} }}
 */
export function classifyUrl(url, rules = {}) {
  const tags = [];
  let suggestion = null;
  const accountP = rules.accountPatterns || DEFAULT_ACCOUNT_PATTERNS;
  const versionP = rules.versionPatterns || DEFAULT_VERSION_PATTERNS;
  const articleP = rules.articlePatterns || DEFAULT_ARTICLE_PATTERNS;

  if (matchAny(url, accountP)) {
    tags.push('account');
    const origin = getOrigin(url);
    if (origin && !isHomepage(url)) {
      suggestion = {
        type: 'account',
        text: '疑似带账号/会话参数，换设备或退出登录后可能失效，建议改存首页',
        newUrl: origin + '/',
      };
    }
  }
  if (matchAny(url, versionP)) {
    tags.push('version');
    if (!suggestion) {
      suggestion = { type: 'version', text: '疑似特定版本/语言页面，注意可能随版本更新过时' };
    }
  }
  if (matchAny(url, articleP) && !isHomepage(url)) {
    tags.push('article');
    if (!suggestion) {
      suggestion = { type: 'article', text: '疑似一次性文章，建议移入「待读/归档」文件夹' };
    }
  }
  if (tags.length === 0) tags.push(isHomepage(url) ? 'homepage' : 'site');
  return { tags, suggestion };
}
