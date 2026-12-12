import { loadRules, saveRules, DEFAULTS, loadAIConfig, saveAIConfig, AI_DEFAULTS } from '../lib/rulesStore.js';
import { classifyBatch, PROVIDERS } from '../lib/ai.js';

const FIELDS = ['trackingParams', 'noisePatterns', 'accountPatterns', 'versionPatterns', 'articlePatterns'];

async function init() {
  const rules = await loadRules();
  for (const f of FIELDS) {
    document.getElementById(f).value = (rules[f] || []).join('\n');
  }
  document.getElementById('archiveFolder').value = rules.archiveFolder || DEFAULTS.archiveFolder;
  document.getElementById('titleMaxLen').value = rules.titleMaxLen ?? DEFAULTS.titleMaxLen;
  await initAI();
}

async function initAI() {
  const c = await loadAIConfig();
  $('aiProvider').value = c.provider || AI_DEFAULTS.provider;
  $('aiModel').value = c.model || '';
  $('aiBaseUrl').value = c.baseUrl || '';
  $('aiApiKey').value = c.apiKey || '';
  $('aiBatchSize').value = c.batchSize || AI_DEFAULTS.batchSize;
  $('aiStrategy').value = c.strategy || AI_DEFAULTS.strategy;
  $('aiCategories').value = (c.categories || []).join('\n');
  syncAIPlaceholders();
}

function collectAI() {
  return {
    provider: $('aiProvider').value,
    model: $('aiModel').value.trim(),
    baseUrl: $('aiBaseUrl').value.trim(),
    apiKey: $('aiApiKey').value.trim(),
    batchSize: Math.max(1, Number($('aiBatchSize').value) || AI_DEFAULTS.batchSize),
    strategy: $('aiStrategy').value,
    categories: $('aiCategories').value.split('\n').map((s) => s.trim()).filter(Boolean),
  };
}

function syncAIPlaceholders() {
  const p = PROVIDERS[$('aiProvider').value];
  if (p) {
    $('aiBaseUrl').placeholder = p.baseUrl || 'https://...';
    $('aiModel').placeholder = p.model || 'model-name';
  }
}
const $ = (id) => document.getElementById(id);

$('aiProvider').addEventListener('change', syncAIPlaceholders);
$('aiSave').addEventListener('click', async () => {
  await saveAIConfig(collectAI());
  aiFlash('AI 配置已保存 ✓');
});
$('aiTest').addEventListener('click', async () => {
  const btn = $('aiTest');
  btn.disabled = true;
  aiFlash('正在测试连接…');
  try {
    const cfg = collectAI();
    if (!cfg.apiKey && cfg.provider !== 'ollama') throw new Error('请先填写 API Key');
    const r = await classifyBatch(
      [{ id: 'probe', title: 'GitHub', url: 'https://github.com', parentTitle: '根' }],
      cfg, cfg.categories, cfg.strategy,
    );
    const got = r[0];
    aiFlash(`连接成功 ✓ 模型返回：folder=${JSON.stringify(got.folder)} conf=${got.confidence} reason=${JSON.stringify(got.reason)}`);
  } catch (e) {
    aiFlash('连接失败：' + String(e.message || e), true);
  } finally {
    btn.disabled = false;
  }
});
function aiFlash(msg, isError) {
  const el = $('aiStatus');
  el.textContent = msg;
  el.style.color = isError ? '#dc2626' : '#16a34a';
  setTimeout(() => (el.textContent = ''), 5000);
}

function collect() {
  const out = {};
  for (const f of FIELDS) {
    out[f] = document.getElementById(f).value.split('\n').map((s) => s.trim()).filter(Boolean);
  }
  out.archiveFolder = document.getElementById('archiveFolder').value.trim() || DEFAULTS.archiveFolder;
  out.titleMaxLen = Number(document.getElementById('titleMaxLen').value) || 0;
  return out;
}

document.getElementById('save').addEventListener('click', async () => {
  await saveRules(collect());
  flash('已保存 ✓');
});

document.getElementById('reset').addEventListener('click', async () => {
  for (const f of FIELDS) document.getElementById(f).value = DEFAULTS[f].join('\n');
  document.getElementById('archiveFolder').value = DEFAULTS.archiveFolder;
  document.getElementById('titleMaxLen').value = DEFAULTS.titleMaxLen;
  await saveRules(collect());
  flash('已恢复默认 ✓');
});

function flash(msg) {
  const el = document.getElementById('status');
  el.textContent = msg;
  setTimeout(() => (el.textContent = ''), 2000);
}

init();
