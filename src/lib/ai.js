// AI 自动归类：多 provider 抽象 + 批量 + JSON 解析 + 策略决策（先 review 再应用）
// 纯逻辑，调用方注入 fetch（便于单测 mock）。密钥由调用方从 storage 传入，不落库到本文件。

export const PROVIDERS = {
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', kind: 'openai' },
  openai:   { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', kind: 'openai' },
  ollama:   { label: 'Ollama（本地）', baseUrl: 'http://localhost:11434/v1', model: 'llama3', kind: 'openai' },
  gemini:   { label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.0-flash', kind: 'gemini' },
  custom:   { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', kind: 'openai' },
};

/** 三档策略对应的自动勾选阈值（低于阈值不自动勾选，但仍展示供人工决定） */
export const STRATEGY = {
  conservative: { label: '保守', threshold: 0.8, preferExisting: true },
  balanced:     { label: '平衡', threshold: 0.6, preferExisting: false },
  aggressive:   { label: '激进', threshold: 0.3, preferExisting: false },
};

function pickProvider(config) {
  const p = PROVIDERS[config.provider] || PROVIDERS.deepseek;
  return {
    kind: p.kind,
    baseUrl: (config.baseUrl || p.baseUrl || '').replace(/\/+$/, ''),
    model: config.model || p.model,
    apiKey: config.apiKey || '',
  };
}

/** 构造提示词：要求严格 JSON 输出 */
export function buildPrompt(items, categories, strategy) {
  const catText = (categories && categories.length)
    ? `优先从以下已有分类中选择（找不到合适的才新建，新建名称用中文，2-6 字）：\n${categories.map((c) => `- ${c}`).join('\n')}`
    : '请根据内容自行生成分类名称（中文，2-6 字，如「技术」「阅读」「购物」「工具」）。';

  const rows = items.map((it, i) =>
    `${i}. 标题=${JSON.stringify(it.title || '')} 网址=${it.url || ''} 当前文件夹=${it.parentTitle || '(根)'}`,
  ).join('\n');

  const sys = `你是浏览器书签整理助手。把用户给的一批书签归类到文件夹。
规则：
- 只输出 JSON，不要任何解释文字或 markdown 代码块标记。
- 输出一个数组，每个元素对应输入顺序：{"i":序号,"folder":"分类名","confidence":0到1的小数,"reason":"不超过15字的理由"}。
- confidence 表示你对归类的把握；不确定时给低分。
- ${strategy === 'conservative' ? '保守：拿不准就保持原文件夹（folder 留空字符串），confidence 给低分。' :
    strategy === 'aggressive' ? '激进：尽量给出明确分类，允许新建文件夹。' :
    '平衡：大多数给出分类，明显拿不准的留空。'}
- folder 留空字符串表示"不移动"。`;

  const user = `${catText}\n\n待分类书签（共 ${items.length} 条）：\n${rows}\n\n请输出 JSON 数组：`;
  return { sys, user };
}

/** 从模型返回文本里稳健提取 JSON 数组 */
export function extractJson(text) {
  if (!text) return null;
  // 去掉可能的 ```json ... ``` 包裹
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('[');
  const end = body.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    // 尝试修复常见问题：尾逗号
    try {
      const fixed = body.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(fixed);
    } catch {
      return null;
    }
  }
}

function normalizeResultEntry(e, idx) {
  const folder = typeof e?.folder === 'string' ? e.folder.trim() : '';
  let conf = Number(e?.confidence);
  if (!Number.isFinite(conf)) conf = 0.5;
  if (conf > 1) conf = conf / 100; // 模型可能返回 0-100
  conf = Math.max(0, Math.min(1, conf));
  return {
    i: typeof e?.i === 'number' ? e.i : idx,
    folder,
    confidence: conf,
    reason: typeof e?.reason === 'string' ? e.reason.slice(0, 40) : '',
  };
}

async function postJson(url, headers, body, fetchFn, signal) {
  const res = await fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  return { status: res.status, text };
}

async function callOpenAI(p, messages, fetchFn, signal) {
  const url = p.baseUrl.endsWith('/v1') ? `${p.baseUrl}/chat/completions` : `${p.baseUrl}/v1/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (p.apiKey) headers['Authorization'] = `Bearer ${p.apiKey}`;
  const body = { model: p.model, messages, temperature: 0.1, response_format: { type: 'json_object' } };
  let r = await postJson(url, headers, body, fetchFn, signal);
  // 部分端点不支持 response_format → 400，去掉后重试一次
  if (r.status === 400) {
    const { response_format, ...rest } = body;
    r = await postJson(url, headers, rest, fetchFn, signal);
  }
  if (r.status >= 400) throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 200)}`);
  let data;
  try { data = JSON.parse(r.text); } catch { throw new Error('响应不是 JSON'); }
  return data?.choices?.[0]?.message?.content || '';
}

async function callGemini(p, messages, fetchFn, signal) {
  const url = `${p.baseUrl}/v1beta/models/${encodeURIComponent(p.model)}:generateContent?key=${encodeURIComponent(p.apiKey)}`;
  const text = messages.map((m) => m.content).join('\n');
  const body = {
    contents: [{ parts: [{ text }] }],
    generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
  };
  const r = await postJson(url, { 'Content-Type': 'application/json' }, body, fetchFn, signal);
  if (r.status >= 400) throw new Error(`HTTP ${r.status}: ${r.text.slice(0, 200)}`);
  let data;
  try { data = JSON.parse(r.text); } catch { throw new Error('响应不是 JSON'); }
  return data?.candidates?.[0]?.content?.parts?.map((p2) => p2.text).join('') || '';
}

/** 调用一次 LLM，返回模型文本（含 429/5xx 重试，指数退避） */
export async function callLLM(config, messages, opts = {}) {
  const fetchFn = opts.fetch || globalThis.fetch;
  const p = pickProvider(config);
  const kind = p.kind === 'gemini' ? callGemini : callOpenAI;
  const maxRetries = opts.maxRetries ?? 2;
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await kind(p, messages, fetchFn, opts.signal);
    } catch (e) {
      lastErr = e;
      const msg = String(e.message || e);
      const retryable = /429|5\d{2}|timeout|network|fetch failed|ECONN/i.test(msg);
      if (!retryable || attempt === maxRetries) break;
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
    }
  }
  throw lastErr;
}

/** 单批分类：返回与 items 等长的结果数组（失败项 folder='' confidence=0） */
export async function classifyBatch(items, config, categories, strategy, opts = {}) {
  const { sys, user } = buildPrompt(items, categories, strategy);
  const text = await callLLM(config, [{ role: 'system', content: sys }, { role: 'user', content: user }], opts);
  const arr = extractJson(text);
  const out = items.map((it, idx) => ({
    id: it.id,
    title: it.title,
    url: it.url,
    parentTitle: it.parentTitle,
    folder: '',
    confidence: 0,
    reason: '',
    raw: text,
  }));
  if (Array.isArray(arr)) {
    for (const e of arr) {
      const n = normalizeResultEntry(e, 0);
      const idx = Number.isInteger(n.i) && n.i >= 0 && n.i < out.length ? n.i : null;
      if (idx !== null) {
        out[idx].folder = n.folder;
        out[idx].confidence = n.confidence;
        out[idx].reason = n.reason;
      }
    }
  }
  return out;
}

/** 分批全量分类。onProgress(done,total) */
export async function classifyAll(items, config, opts = {}) {
  const batchSize = Math.max(1, config.batchSize || 25);
  const strategy = config.strategy || 'balanced';
  const categories = config.categories || [];
  const onProgress = opts.onProgress || (() => {});
  const results = new Map();
  const errors = [];
  let done = 0;
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    try {
      const r = await classifyBatch(batch, config, categories, strategy, opts);
      for (const e of r) results.set(e.id, e);
    } catch (e) {
      errors.push({ range: [i, i + batch.length], error: String(e.message || e) });
      for (const it of batch) {
        results.set(it.id, { id: it.id, folder: '', confidence: 0, reason: '分类失败：' + String(e.message || e).slice(0, 60), error: true });
      }
    }
    done += batch.length;
    onProgress(done, items.length);
    if (opts.signal?.aborted) break;
  }
  return { results, errors };
}

/** 根据策略决定一条结果是否应自动勾选（返回建议勾选状态） */
export function shouldAutoCheck(res, existingFolderNames, strategy) {
  if (!res || res.error || !res.folder) return false;
  const s = STRATEGY[strategy] || STRATEGY.balanced;
  if (res.confidence < s.threshold) return false;
  if (s.preferExisting) {
    const exists = (existingFolderNames || []).some((f) => f && f === res.folder);
    if (!exists) return false; // 保守：非已有分类不自动勾选，但仍展示
  }
  return true;
}
