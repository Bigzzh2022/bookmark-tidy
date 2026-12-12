// 用户可编辑规则的存取（options 页配置，manager 使用）
import { DEFAULT_NOISE_PATTERNS } from './titleClean.js';
import { DEFAULT_ACCOUNT_PATTERNS, DEFAULT_VERSION_PATTERNS, DEFAULT_ARTICLE_PATTERNS } from './rules.js';
import { DEFAULT_TRACKING_PARAMS } from './url.js';

const RULES_KEY = 'userRules';

export const DEFAULTS = {
  trackingParams: DEFAULT_TRACKING_PARAMS,
  noisePatterns: DEFAULT_NOISE_PATTERNS,
  accountPatterns: DEFAULT_ACCOUNT_PATTERNS,
  versionPatterns: DEFAULT_VERSION_PATTERNS,
  articlePatterns: DEFAULT_ARTICLE_PATTERNS,
  archiveFolder: '待读/归档',
  titleMaxLen: 60,
};

export async function loadRules() {
  const o = await chrome.storage.local.get(RULES_KEY);
  return { ...DEFAULTS, ...(o[RULES_KEY] || {}) };
}

export async function saveRules(partial) {
  const cur = await loadRules();
  await chrome.storage.local.set({ [RULES_KEY]: { ...cur, ...partial } });
}

// ---------- AI 归类配置（含密钥，仅存本地 chrome.storage.local，不上传任何服务器）----------
const AI_KEY = 'aiConfig';

export const AI_DEFAULTS = {
  provider: 'deepseek',
  baseUrl: '',      // 留空用 provider 预设
  model: '',        // 留空用 provider 预设
  apiKey: '',
  batchSize: 25,
  strategy: 'balanced',
  categories: [],   // 优先分类名列表
};

export async function loadAIConfig() {
  const o = await chrome.storage.local.get(AI_KEY);
  return { ...AI_DEFAULTS, ...(o[AI_KEY] || {}) };
}

export async function saveAIConfig(partial) {
  const cur = await loadAIConfig();
  await chrome.storage.local.set({ [AI_KEY]: { ...cur, ...partial } });
}
