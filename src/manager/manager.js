// 整理面板主逻辑：扫描 → 建议清单 → 勾选 → 备份 → 应用 → 可撤销
import { getTree, flatten, updateBookmark, moveBookmark, removeBookmark, createBookmark, ensureFolderPath } from '../lib/bookmarks.js';
import { cleanTitle } from '../lib/titleClean.js';
import { findDuplicates } from '../lib/dedupe.js';
import { classifyUrl } from '../lib/rules.js';
import { checkLinks, STATUS, STATUS_LABEL } from '../lib/deadlink.js';
import { normalizeUrl } from '../lib/url.js';
import { loadRules, loadAIConfig } from '../lib/rulesStore.js';
import { buildInverseOps, pushUndo, undoLast } from '../lib/store.js';
import { exportHtml, parseHtml } from '../lib/html.js';
import { classifyAll, shouldAutoCheck } from '../lib/ai.js';

const $ = (id) => document.getElementById(id);
const state = {
  items: [],
  folders: [],
  itemById: new Map(),
  rules: null,
  deadResults: null, // Map<id,{status}>
  aiResults: null,   // Map<id,{folder,confidence,reason}>
  aiConfig: null,
  suggestions: [],
  checked: new Set(),
};

// ---------- 工具 ----------

function status(msg, isError = false) {
  const bar = $('statusBar');
  bar.textContent = msg || '';
  bar.style.color = isError ? '#b91c1c' : '';
  bar.style.background = isError ? '#fef2f2' : '';
  bar.style.borderColor = isError ? '#fecaca' : '';
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function reload() {
  const tree = await getTree();
  const { items, folders } = flatten(tree);
  state.items = items;
  state.folders = folders;
  state.itemById = new Map(items.map((i) => [i.id, i]));
  state.rules = await loadRules();
}

// ---------- 建议生成 ----------

function buildSuggestions() {
  const out = [];
  const { rules, items } = state;

  // 1. 标题清洗
  for (const it of items) {
    const r = cleanTitle(it.title, rules.noisePatterns, rules.titleMaxLen);
    if (r.changed) {
      out.push({
        key: `title:${it.id}`,
        section: 'title',
        title: it.title,
        url: it.url,
        detail: `<span class="arrow">→</span> ${esc(r.title)}`,
        op: { type: 'update', id: it.id, changes: { title: r.title } },
        checked: true,
      });
    }
  }

  // 2. 重复
  const { exact, near } = findDuplicates(items, rules.trackingParams);
  let gi = 0;
  for (const g of exact) {
    gi++;
    g.items.forEach((it, idx) => {
      out.push({
        key: `dup:${gi}:${it.id}`,
        section: 'dup',
        group: `重复组 ${gi}（保留最早添加的一条）`,
        title: it.title,
        url: it.url,
        meta: `${it.parentTitle || ''} · ${idx === 0 ? '保留' : '删除'}`,
        tag: idx === 0 ? ['保留', 'green'] : ['重复', 'red'],
        op: idx === 0 ? null : { type: 'remove', id: it.id },
        checked: idx !== 0,
      });
    });
  }
  for (const g of near) {
    gi++;
    g.items.forEach((it, idx) => {
      out.push({
        key: `near:${gi}:${it.id}`,
        section: 'dup',
        group: `近似重复组 ${gi}（同页面不同参数，请人工确认）`,
        title: it.title,
        url: it.url,
        meta: `${it.parentTitle || ''} · ${idx === 0 ? '保留' : '删除'}`,
        tag: idx === 0 ? ['保留', 'green'] : ['近似重复', 'orange'],
        op: idx === 0 ? null : { type: 'remove', id: it.id },
        checked: false,
      });
    });
  }

  // 3. 死链（仅检测后生成）
  if (state.deadResults) {
    for (const [id, r] of state.deadResults) {
      if (r.status === STATUS.OK) continue;
      const it = state.itemById.get(id);
      if (!it) continue;
      const isDead = r.status === STATUS.PAGE_DEAD;
      const isSite = r.status === STATUS.SITE_SUSPECT;
      out.push({
        key: `dead:${id}`,
        section: 'dead',
        title: it.title,
        url: it.url,
        meta: it.parentTitle || '',
        tag: [STATUS_LABEL[r.status], isDead ? 'red' : isSite ? 'orange' : 'gray'],
        op: isDead || isSite ? { type: 'remove', id } : null,
        checked: isDead, // 整站嫌疑/不可达默认不勾，防误删
      });
    }
  }

  // 4/5. 账号、版本、文章分类
  for (const it of items) {
    const c = classifyUrl(it.url, {
      accountPatterns: rules.accountPatterns,
      versionPatterns: rules.versionPatterns,
      articlePatterns: rules.articlePatterns,
    });
    if (c.tags.includes('account') && c.suggestion?.newUrl) {
      out.push({
        key: `account:${it.id}`,
        section: 'link',
        title: it.title,
        url: it.url,
        detail: `${esc(c.suggestion.text)} <span class="arrow">→</span> ${esc(c.suggestion.newUrl)}`,
        tag: ['账号链接', 'blue'],
        op: { type: 'update', id: it.id, changes: { url: c.suggestion.newUrl } },
        checked: true,
      });
    } else if (c.tags.includes('version')) {
      out.push({
        key: `version:${it.id}`,
        section: 'link',
        title: it.title,
        url: it.url,
        detail: esc(c.suggestion?.text || ''),
        tag: ['版本链接', 'blue'],
        op: null,
        checked: false,
      });
    }
    if (c.tags.includes('article')) {
      out.push({
        key: `article:${it.id}`,
        section: 'article',
        title: it.title,
        url: it.url,
        meta: it.parentTitle || '',
        detail: `建议移入「${esc(rules.archiveFolder)}」`,
        tag: ['文章', 'gray'],
        op: { type: 'move', id: it.id, folderName: rules.archiveFolder },
        checked: true,
      });
    }
  }

  // 6. AI 自动归类（仅在运行 AI 归类后生成；文件夹可在 UI 编辑）
  if (state.aiResults) {
    const existingNames = (state.folders || []).map((f) => f.title);
    const strategy = state.aiConfig?.strategy || 'balanced';
    for (const it of items) {
      const r = state.aiResults.get(it.id);
      if (!r || r.error || !r.folder) continue;
      if (r.folder === it.parentTitle) continue; // 已在目标文件夹
      const conf = r.confidence || 0;
      const auto = shouldAutoCheck(r, existingNames, strategy);
      const tagColor = conf >= 0.8 ? 'green' : conf >= 0.6 ? 'blue' : 'gray';
      out.push({
        key: `ai:${it.id}`,
        section: 'ai',
        title: it.title,
        url: it.url,
        meta: `当前：${it.parentTitle || '(根)'}`,
        tag: [`AI ${Math.round(conf * 100)}%`, tagColor],
        op: { type: 'move', id: it.id, folderName: r.folder, fromAi: true },
        checked: auto,
        folderInputHtml: `<div class="meta">移至：<input type="text" data-ai-folder="${esc(it.id)}" value="${esc(r.folder)}" style="width:200px;padding:3px 6px;border:1px solid #cbd5e1;border-radius:5px;font-size:12px"> <span style="color:#94a3b8">可编辑</span>${r.reason ? ` · ${esc(r.reason)}` : ''}</div>`,
      });
    }
  }
  return out;
}

// ---------- 渲染 ----------

const SECTION_DEFS = [
  ['ai', 'AI 自动归类（先 review 再应用，目标文件夹可编辑）'],
  ['title', '标题清洗（去消息计数噪声 / 超长截短）'],
  ['dup', '重复书签（精确 + 近似）'],
  ['dead', '死链检测（三态判定）'],
  ['link', '账号 / 版本链接'],
  ['article', '一次性文章归档建议'],
];

function render() {
  const box = $('sections');
  box.innerHTML = '';
  for (const [secId, secTitle] of SECTION_DEFS) {
    const list = state.suggestions.filter((s) => s.section === secId);
    const sec = document.createElement('div');
    sec.className = 'section';
    const actionable = list.filter((s) => s.op).length;
    sec.innerHTML = `<h2><span>${secTitle}<span class="count">${list.length}</span></span>
      <span class="meta">${actionable} 项可执行</span></h2>`;
    const body = document.createElement('div');
    body.className = 'body';
    if (!list.length) {
      body.innerHTML = '<div class="empty">没有发现问题</div>';
    } else {
      let lastGroup = null;
      for (const s of list) {
        if (s.group && s.group !== lastGroup) {
          lastGroup = s.group;
          const gh = document.createElement('div');
          gh.className = 'groupHead';
          gh.textContent = s.group;
          body.appendChild(gh);
        }
        const row = document.createElement('div');
        row.className = 'row';
        const cb = s.op
          ? `<input type="checkbox" data-key="${esc(s.key)}" ${state.checked.has(s.key) ? 'checked' : ''}>`
          : '<input type="checkbox" disabled>';
        row.innerHTML = `${cb}
          <div class="main">
            <div class="title">${esc(s.title)}${s.tag ? `<span class="tag ${s.tag[1]}">${esc(s.tag[0])}</span>` : ''}</div>
            <div class="url">${esc(s.url)}</div>
            ${s.detail ? `<div class="meta">${s.detail}</div>` : ''}
            ${s.meta ? `<div class="meta">${esc(s.meta)}</div>` : ''}
            ${s.folderInputHtml || ''}
          </div>`;
        body.appendChild(row);
      }
    }
    sec.appendChild(body);
    box.appendChild(sec);
  }
  updateSelInfo();
}

function updateSelInfo() {
  const n = [...state.checked].filter((k) => {
    const s = state.suggestions.find((x) => x.key === k);
    return s && s.op;
  }).length;
  $('selInfo').textContent = `已选 ${n} 项`;
  $('btnApply').disabled = n === 0;
}

$('sections').addEventListener('change', (e) => {
  const key = e.target?.dataset?.key;
  if (!key) return;
  if (e.target.checked) state.checked.add(key);
  else state.checked.delete(key);
  updateSelInfo();
});

// ---------- 扫描 ----------

async function scanLocal() {
  status('正在扫描本地问题…');
  await reload();
  state.suggestions = buildSuggestions();
  // 保留仍有效的勾选
  const valid = new Set(state.suggestions.filter((s) => s.checked).map((s) => s.key));
  state.checked = valid;
  render();
  status(`扫描完成：共 ${state.suggestions.length} 条建议。`);
}

async function scanDead() {
  await reload();
  const btn = $('btnDead');
  btn.disabled = true;
  status('死链检测中（联网探测，请稍候）…');
  state.deadResults = await checkLinks(state.items, {
    concurrency: 6,
    timeout: 8000,
    onProgress: (done, total) => status(`死链检测中… ${done}/${total}`),
  });
  btn.disabled = false;
  state.suggestions = buildSuggestions();
  const valid = new Set(state.suggestions.filter((s) => s.checked).map((s) => s.key));
  state.checked = valid;
  render();
  const bad = [...state.deadResults.values()].filter((r) => r.status !== STATUS.OK).length;
  status(`死链检测完成：${bad} 条异常（含三态判定）。`);
}

async function scanAI() {
  await reload();
  const cfg = await loadAIConfig();
  state.aiConfig = cfg;
  if (!cfg.apiKey && cfg.provider !== 'ollama') {
    status('请先在「规则设置」中配置 AI 的 API Key（密钥仅存本机）。', true);
    chrome.runtime.openOptionsPage();
    return;
  }
  const btn = $('btnAI');
  btn.disabled = true;
  const targets = state.items.map((it) => ({
    id: it.id, title: it.title, url: it.url, parentTitle: it.parentTitle,
  }));
  status(`AI 归类中（每批 ${cfg.batchSize} 条，共 ${targets.length} 条）…`);
  let errCount = 0;
  const { results, errors } = await classifyAll(targets, cfg, {
    onProgress: (d, t) => status(`AI 归类中… ${d}/${t}${errCount ? `（${errCount} 批失败）` : ''}`),
  });
  errCount = errors.length;
  state.aiResults = results;
  btn.disabled = false;
  state.suggestions = buildSuggestions();
  const valid = new Set(state.suggestions.filter((s) => s.checked).map((s) => s.key));
  state.checked = valid;
  render();
  const moved = state.suggestions.filter((s) => s.section === 'ai').length;
  status(`AI 归类完成：建议移动 ${moved} 条${errCount ? `，${errCount} 批失败` : ''}。请 review 后勾选应用。`);
}

// ---------- 应用与撤销 ----------

async function applySelected() {
  const chosen = state.suggestions.filter((s) => s.op && state.checked.has(s.key));
  if (!chosen.length) return;
  const btn = $('btnApply');
  btn.disabled = true;
  status('正在应用改动（先备份）…');
  try {
    // 解析需要目标文件夹的 move 操作
    const ops = [];
    for (const s of chosen) {
      const op = { ...s.op };
      if (op.type === 'move' && op.folderName) {
        // AI 建议的文件夹以用户在输入框里编辑后的值为准（清空则跳过）
        if (op.fromAi) {
          const input = document.querySelector(`input[data-ai-folder="${CSS.escape(String(op.id))}"]`);
          const v = input?.value.trim();
          if (!v) continue;
          op.folderName = v;
          delete op.fromAi;
        }
        const folderId = await ensureFolderPath([op.folderName]);
        op.destination = { parentId: folderId };
        delete op.folderName;
      }
      ops.push(op);
    }
    const inverse = buildInverseOps(ops, state.itemById);
    await pushUndo(`${new Date().toLocaleString()} 应用 ${ops.length} 项`, inverse);

    let done = 0;
    for (const op of ops) {
      try {
        if (op.type === 'update') await updateBookmark(op.id, op.changes);
        else if (op.type === 'move') await moveBookmark(op.id, op.destination);
        else if (op.type === 'remove') await removeBookmark(op.id);
        done++;
        status(`正在应用… ${done}/${ops.length}`);
      } catch (e) {
        console.warn('[BookmarkTidy] apply failed', op, e);
      }
    }
    status(`已应用 ${done}/${ops.length} 项，可用「撤销上一步」回滚。`);
  } catch (e) {
    status(`应用失败：${e.message}`, true);
  }
  await scanLocal();
}

async function undo() {
  const batch = await undoLast();
  if (batch) status(`已撤销：${batch.label}`);
  else status('没有可撤销的操作。');
  await scanLocal();
}

// ---------- 导入导出 ----------

async function fetchFaviconMap(items) {
  const map = new Map();
  const queue = [...items];
  async function worker() {
    while (queue.length) {
      const it = queue.shift();
      if (!it?.url || !/^https?:/i.test(it.url)) continue;
      try {
        const u = chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(it.url)}&size=32`);
        const res = await fetch(u);
        const blob = await res.blob();
        const dataUrl = await new Promise((resolve) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.readAsDataURL(blob);
        });
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image')) map.set(it.url, dataUrl);
      } catch { /* favicon 缺失可忽略 */ }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  return map;
}

async function doExport() {
  status('正在导出（含 favicon，稍候）…');
  const tree = await getTree();
  const { items } = flatten(tree);
  const favicons = await fetchFaviconMap(items);
  const html = exportHtml(tree, favicons);
  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const ts = new Date().toISOString().slice(0, 10);
  await chrome.downloads.download({ url, filename: `bookmarks-${ts}.html`, saveAs: true });
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  status(`已导出 ${items.length} 条书签（含 ${favicons.size} 个 favicon）。`);
}

async function doImport(file) {
  const text = await file.text();
  const entries = parseHtml(text);
  if (!entries.length) {
    status('未在文件中解析到书签。', true);
    return;
  }
  await reload();
  const existing = new Set(state.items.map((i) => normalizeUrl(i.url, state.rules.trackingParams)));
  const rootName = `导入的书签 ${new Date().toISOString().slice(0, 10)}`;
  const rootId = await ensureFolderPath([rootName]);
  const folderCache = new Map([['', rootId]]);
  let created = 0, skipped = 0;
  for (const e of entries) {
    if (existing.has(normalizeUrl(e.url, state.rules.trackingParams))) {
      skipped++;
      continue;
    }
    const pathKey = e.folderPath.join('/');
    if (!folderCache.has(pathKey)) {
      const pid = await ensureFolderPath([rootName, ...e.folderPath]);
      folderCache.set(pathKey, pid);
    }
    await createBookmark({ parentId: folderCache.get(pathKey), title: e.title, url: e.url });
    created++;
  }
  status(`导入完成：新增 ${created} 条，跳过重复 ${skipped} 条（在「${rootName}」文件夹）。`);
  await scanLocal();
}

// ---------- 事件绑定 ----------

$('btnScan').addEventListener('click', scanLocal);
$('btnDead').addEventListener('click', scanDead);
$('btnAI').addEventListener('click', scanAI);
$('btnApply').addEventListener('click', applySelected);
$('btnUndo').addEventListener('click', undo);
$('btnExport').addEventListener('click', doExport);
$('btnImport').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (e) => {
  if (e.target.files?.[0]) doImport(e.target.files[0]);
  e.target.value = '';
});
$('btnOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('btnSelectAll').addEventListener('click', () => {
  for (const s of state.suggestions) if (s.op) state.checked.add(s.key);
  render();
});

// 初始扫描
scanLocal();
