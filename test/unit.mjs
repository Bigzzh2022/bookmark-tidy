// Bookmark Tidy —— 纯函数单元测试（零依赖，可直接 `node test/unit.mjs` 重跑）
import assert from 'node:assert/strict';
import { normalizeUrl, nearKey, getOrigin, isHomepage } from '../src/lib/url.js';
import { cleanTitle } from '../src/lib/titleClean.js';
import { findDuplicates } from '../src/lib/dedupe.js';
import { classifyUrl } from '../src/lib/rules.js';
import { buildInverseOps } from '../src/lib/store.js';
import { exportHtml } from '../src/lib/html.js';
import { checkLinks, STATUS } from '../src/lib/deadlink.js';
import { extractJson, classifyBatch, classifyAll, shouldAutoCheck, callLLM } from '../src/lib/ai.js';

let pass = 0, fail = 0;
const failures = [];
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

// mock fetch 包裹器：map[url] = 数字状态码 或 'throw'（模拟网络失败）
const realFetch = global.fetch;
function withFetch(map, fn) {
  return async () => {
    global.fetch = async (url) => {
      if (map[url] === 'throw') throw new Error('network down');
      return { status: map[url] ?? 200, body: { cancel: async () => {} } };
    };
    try { await fn(); } finally { global.fetch = realFetch; }
  };
}

// ---------- url.js ----------
test('normalizeUrl: 剔除跟踪参数', () => {
  assert.equal(normalizeUrl('https://a.com/x?utm_source=b&id=1'), 'https://a.com/x?id=1');
});
test('normalizeUrl: 去 www + 小写 host + 去 hash + 去尾斜杠 + 参数排序', () => {
  assert.equal(normalizeUrl('https://www.A.com/X/?b=2&a=1#frag'), 'https://a.com/X?a=1&b=2');
});
test('normalizeUrl: 去默认端口', () => {
  assert.equal(normalizeUrl('http://a.com:80/x'), 'http://a.com/x');
  assert.equal(normalizeUrl('https://a.com:443/x'), 'https://a.com/x');
});
test('normalizeUrl: 非 http(s) 原样返回', () => {
  assert.equal(normalizeUrl('javascript:alert(1)'), 'javascript:alert(1)');
  assert.equal(normalizeUrl('chrome://bookmarks'), 'chrome://bookmarks');
});
test('normalizeUrl: 额外跟踪参数', () => {
  assert.equal(normalizeUrl('https://a.com/x?myparam=1', ['myparam']), 'https://a.com/x');
});
test('nearKey: 忽略 query 的路径 key', () => {
  assert.equal(nearKey('https://a.com/p?q=1'), 'https://a.com/p');
  assert.equal(nearKey('not-a-url'), null);
});
test('isHomepage', () => {
  assert.equal(isHomepage('https://a.com/'), true);
  assert.equal(isHomepage('https://a.com'), true);
  assert.equal(isHomepage('https://a.com/x'), false);
});
test('getOrigin', () => {
  assert.equal(getOrigin('https://a.com/x?y=1'), 'https://a.com');
  assert.equal(getOrigin('bad'), null);
});

// ---------- titleClean.js ----------
test('cleanTitle: 去掉开头 (3) 计数', () => {
  assert.equal(cleanTitle('(3) Facebook').title, 'Facebook');
});
test('cleanTitle: 去掉中文消息计数', () => {
  assert.equal(cleanTitle('【5条消息】知乎').title, '知乎');
  assert.equal(cleanTitle('(3 封私信) 微博').title, '微博');
});
test('cleanTitle: 无变化时 changed=false', () => {
  assert.equal(cleanTitle('正常标题').changed, false);
});
test('cleanTitle: 超长截短 + 省略号', () => {
  const long = 'a'.repeat(80);
  const r = cleanTitle(long, [], 20);
  assert.ok(r.changed);
  assert.ok(r.title.endsWith('…'));
  assert.ok(r.title.length <= 20);
});
test('cleanTitle: maxLen=0 不截短', () => {
  const long = 'a'.repeat(80);
  assert.equal(cleanTitle(long, [], 0).title, long);
});
test('cleanTitle: 清洗后为空则不改动', () => {
  assert.equal(cleanTitle('(3)').changed, false); // 仅噪声 → 结果空，不改
});

// ---------- dedupe.js ----------
const dupItems = [
  { id: '1', url: 'https://a.com/x?utm_source=b', title: 'A', dateAdded: 10 },
  { id: '2', url: 'https://a.com/x', title: 'A2', dateAdded: 20 },
  { id: '3', url: 'https://b.com/p?id=1', title: 'B', dateAdded: 30 },
  { id: '4', url: 'https://b.com/p?id=2', title: 'B2', dateAdded: 40 },
];
test('findDuplicates: 精确重复组（跟踪参数不同）', () => {
  const d = findDuplicates(dupItems);
  assert.equal(d.exact.length, 1);
  assert.deepEqual(d.exact[0].items.map((i) => i.id), ['1', '2']);
});
test('findDuplicates: 近似重复组（同页面不同参数）', () => {
  const d = findDuplicates(dupItems);
  assert.equal(d.near.length, 1);
  assert.deepEqual(d.near[0].items.map((i) => i.id), ['3', '4']);
});
test('findDuplicates: 近似组不包含已被精确覆盖的 id', () => {
  const d = findDuplicates([
    { id: '1', url: 'https://a.com/x?a=1', dateAdded: 1 },
    { id: '2', url: 'https://a.com/x?a=2', dateAdded: 2 },
  ]);
  assert.equal(d.exact.length, 0); // 参数不同不算精确
  assert.equal(d.near.length, 1);
});

// ---------- rules.js ----------
test('classifyUrl: 账号链接给改存首页建议', () => {
  const c = classifyUrl('https://site.com/user/zhangsan?uid=123');
  assert.ok(c.tags.includes('account'));
  assert.equal(c.suggestion?.newUrl, 'https://site.com/');
});
test('classifyUrl: 干净首页不命中账号、无建议', () => {
  const c = classifyUrl('https://site.com/');
  assert.equal(c.suggestion, null);
  assert.deepEqual(c.tags, ['homepage']);
});
test('classifyUrl: 首页但带账号参数 → 仍给改存首页建议', () => {
  const c = classifyUrl('https://site.com/?uid=1');
  assert.ok(c.tags.includes('account'));
  assert.equal(c.suggestion?.newUrl, 'https://site.com/');
});
test('classifyUrl: 版本链接', () => {
  assert.ok(classifyUrl('https://docs.com/en/v2/guide').tags.includes('version'));
  assert.ok(classifyUrl('https://docs.com?lang=en').tags.includes('version'));
});
test('classifyUrl: 文章链接', () => {
  assert.ok(classifyUrl('https://blog.com/2024/01/05/hello.html').tags.includes('article'));
  assert.ok(classifyUrl('https://blog.com/post/123').tags.includes('article'));
});
test('classifyUrl: 普通首页 → homepage', () => {
  assert.deepEqual(classifyUrl('https://example.com/').tags, ['homepage']);
});
test('classifyUrl: 账号+文章同时命中，account 优先给建议但 tags 含两者', () => {
  const c = classifyUrl('https://blog.com/user/me/2024/01/x.html');
  assert.ok(c.tags.includes('account'));
  assert.equal(c.suggestion.type, 'account');
});

// ---------- store.js 逆操作 ----------
test('buildInverseOps: update 记录旧 title/url', () => {
  const byId = new Map([['1', { id: '1', title: '旧', url: 'https://old.com', parentId: 'p', index: 0 }]]);
  const inv = buildInverseOps([{ type: 'update', id: '1', changes: { title: '新', url: 'https://new.com' } }], byId);
  assert.equal(inv.length, 1);
  assert.deepEqual(inv[0].previous, { title: '旧', url: 'https://old.com' });
});
test('buildInverseOps: move 记录旧 parentId/index', () => {
  const byId = new Map([['1', { id: '1', title: 'x', parentId: 'old', index: 2 }]]);
  const inv = buildInverseOps([{ type: 'move', id: '1', destination: { parentId: 'new' } }], byId);
  assert.deepEqual(inv[0].previous, { parentId: 'old', index: 2 });
});
test('buildInverseOps: remove 存完整节点快照', () => {
  const node = { id: '1', title: 'x', url: 'https://x.com', parentId: 'p', index: 0, dateAdded: 5 };
  const byId = new Map([['1', node]]);
  const inv = buildInverseOps([{ type: 'remove', id: '1' }], byId);
  assert.equal(inv[0].type, 'create');
  assert.equal(inv[0].node.url, 'https://x.com');
});

// ---------- html.js exportHtml（纯字符串） ----------
const fakeTree = [{
  title: '', children: [
    { title: '书签栏', children: [
      { title: 'A', url: 'https://a.com', dateAdded: 1700000000000 },
      { title: '子夹', children: [
        { title: 'B', url: 'https://b.com', dateAdded: 1600000000000 },
      ]},
    ]},
  ],
}];
test('exportHtml: 含 NETSCAPE 头 + ADD_DATE + 嵌套文件夹', () => {
  const html = exportHtml(fakeTree, new Map([['https://a.com', 'data:image/png;base64,xx']]));
  assert.ok(html.includes('NETSCAPE-Bookmark-file-1'));
  assert.ok(html.includes('ADD_DATE="1700000000"'));
  assert.ok(html.includes('ICON="data:image/png;base64,xx"'));
  assert.ok(html.includes('<H3 ADD_DATE=') && html.includes('子夹'));
  assert.ok(html.includes('HREF="https://b.com"'));
});
test('exportHtml: 保留所有书签链接', () => {
  const html = exportHtml(fakeTree);
  assert.ok(html.includes('https://a.com'));
  assert.ok(html.includes('https://b.com'));
});

// ---------- deadlink.js 逻辑（mock fetch，确定性覆盖所有分支） ----------
test('死链：同域 ok + 单页 404 → 404 保持 page-dead，不被误升整站', withFetch({
  'https://a.com/ok': 200, 'https://a.com/gone': 404,
}, async () => {
  const r = await checkLinks([
    { id: 'ok', url: 'https://a.com/ok' }, { id: 'gone', url: 'https://a.com/gone' },
  ]);
  assert.equal(r.get('ok').status, STATUS.OK);
  assert.equal(r.get('gone').status, STATUS.PAGE_DEAD);
}));
test('死链回归：同域 3 个 404 → 仍 page-dead（服务器有响应，绝不算整站失效）', withFetch({
  'https://b.com/x': 404, 'https://b.com/y': 404, 'https://b.com/z': 404,
}, async () => {
  const r = await checkLinks([
    { id: 'x', url: 'https://b.com/x' }, { id: 'y', url: 'https://b.com/y' }, { id: 'z', url: 'https://b.com/z' },
  ]);
  assert.equal(r.get('x').status, STATUS.PAGE_DEAD);
  assert.equal(r.get('y').status, STATUS.PAGE_DEAD);
  assert.equal(r.get('z').status, STATUS.PAGE_DEAD);
}));
test('死链：同域 3 条全部网络失败 → 整站嫌疑', withFetch({
  'https://c.com/a': 'throw', 'https://c.com/b': 'throw', 'https://c.com/c': 'throw',
}, async () => {
  const r = await checkLinks([
    { id: 'a', url: 'https://c.com/a' }, { id: 'b', url: 'https://c.com/b' }, { id: 'c', url: 'https://c.com/c' },
  ]);
  assert.equal(r.get('a').status, STATUS.SITE_SUSPECT);
  assert.equal(r.get('b').status, STATUS.SITE_SUSPECT);
  assert.equal(r.get('c').status, STATUS.SITE_SUSPECT);
}));
test('死链：单条网络失败 → unreachable（<3 不升整站）', withFetch({
  'https://d.com/a': 'throw',
}, async () => {
  const r = await checkLinks([{ id: 'a', url: 'https://d.com/a' }]);
  assert.equal(r.get('a').status, STATUS.UNREACHABLE);
}));
test('死链：5xx/403 服务器有响应 → unreachable，不升整站', withFetch({
  'https://e.com/a': 500, 'https://e.com/b': 403,
}, async () => {
  const r = await checkLinks([{ id: 'a', url: 'https://e.com/a' }, { id: 'b', url: 'https://e.com/b' }]);
  assert.equal(r.get('a').status, STATUS.UNREACHABLE);
  assert.equal(r.get('b').status, STATUS.UNREACHABLE);
}));
test('死链：reached 标记正确（有响应 vs 纯网络失败）', withFetch({
  'https://f.com/ok': 200, 'https://f.com/dead': 404, 'https://f.com/err': 500, 'https://f.com/down': 'throw',
}, async () => {
  const r = await checkLinks([
    { id: 'ok', url: 'https://f.com/ok' }, { id: 'dead', url: 'https://f.com/dead' },
    { id: 'err', url: 'https://f.com/err' }, { id: 'down', url: 'https://f.com/down' },
  ]);
  assert.equal(r.get('ok').reached, true);
  assert.equal(r.get('dead').reached, true);
  assert.equal(r.get('err').reached, true);
  assert.equal(r.get('down').reached, false);
}));

// ---------- ai.js：JSON 解析 / 批量 / 重试 / 策略 ----------
function withAIFetch(makeResp, fn) {
  return async () => {
    let n = 0;
    global.fetch = async () => { const r = makeResp(n++); return { status: r.status, async text() { return r.body; } }; };
    try { await fn(); } finally { global.fetch = realFetch; }
  };
}
const aiOk = (content) => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content } }] }) });

test('AI extractJson: 普通数组 / ```json 包裹 / 尾逗号修复 / 无 JSON', () => {
  assert.deepEqual(extractJson('[{"i":0,"folder":"技术"}]'), [{ i: 0, folder: '技术' }]);
  assert.deepEqual(extractJson('```json\n[{"i":0}]\n```'), [{ i: 0 }]);
  assert.deepEqual(extractJson('[{"i":0},]'), [{ i: 0 }]);
  assert.equal(extractJson('no json here'), null);
});
test('AI classifyBatch: 按 i 映射、confidence 0-100 归一化、缺失项默认空', withAIFetch(() => aiOk('[{"i":0,"folder":"技术","confidence":90,"reason":"代码"},{"i":1,"folder":"","confidence":0.5}]'), async () => {
  const items = [{ id: 'a', title: 'A', parentTitle: '根' }, { id: 'b', title: 'B', parentTitle: '根' }, { id: 'c', title: 'C', parentTitle: '根' }];
  const r = await classifyBatch(items, { provider: 'deepseek', apiKey: 'k' }, [], 'balanced');
  assert.equal(r.length, 3);
  assert.equal(r[0].folder, '技术');
  assert.equal(r[0].confidence, 0.9);
  assert.equal(r[1].folder, '');
  assert.equal(r[2].folder, '');
}));
test('AI classifyAll: 分批调用次数 + 进度回调', withAIFetch(() => aiOk('[{"i":0,"folder":"技术","confidence":0.9}]'), async () => {
  const items = Array.from({ length: 5 }, (_, i) => ({ id: String(i), title: 't' + i, parentTitle: '根' }));
  const calls = [];
  let prog = [];
  await classifyAll(items, { provider: 'deepseek', apiKey: 'k', batchSize: 2, strategy: 'balanced' }, {
    fetch: async () => { calls.push(1); return aiOk('[{"i":0,"folder":"技术","confidence":0.9}]'); },
    onProgress: (d, t) => prog.push([d, t]),
  });
  assert.equal(calls.length, 3);
  assert.equal(prog[prog.length - 1][0], 5);
}));
test('AI callLLM: 429 自动重试后成功', withAIFetch((i) => (i < 2 ? { status: 429, body: 'rate limited' } : aiOk('ok-content')), async () => {
  const text = await callLLM({ provider: 'deepseek', apiKey: 'k' }, [], { maxRetries: 2 });
  assert.ok(text.includes('ok-content'));
}));
test('AI callLLM: 400 回退去掉 response_format 后成功', withAIFetch((i) => (i === 0 ? { status: 400, body: 'unsupported' } : aiOk('fallback-ok')), async () => {
  const text = await callLLM({ provider: 'deepseek', apiKey: 'k' }, [], { maxRetries: 0 });
  assert.ok(text.includes('fallback-ok'));
}));
test('AI shouldAutoCheck: 三档阈值 + 保守偏好已有分类 + 空/错误不勾', () => {
  const existing = ['技术', '阅读'];
  assert.equal(shouldAutoCheck({ folder: '技术', confidence: 0.9 }, existing, 'conservative'), true);
  assert.equal(shouldAutoCheck({ folder: '新建分类', confidence: 0.9 }, existing, 'conservative'), false);
  assert.equal(shouldAutoCheck({ folder: '新建分类', confidence: 0.9 }, existing, 'aggressive'), true);
  assert.equal(shouldAutoCheck({ folder: '技术', confidence: 0.5 }, existing, 'balanced'), false);
  assert.equal(shouldAutoCheck({ folder: '', confidence: 0.9 }, existing, 'balanced'), false);
  assert.equal(shouldAutoCheck({ folder: '技术', confidence: 0.9, error: true }, existing, 'balanced'), false);
});

// ---------- 运行 ----------
for (const { name, fn } of tests) {
  try { await fn(); pass++; }
  catch (e) { fail++; failures.push({ name, err: e.message }); }
}
console.log(`\n==== unit tests: ${pass} passed, ${fail} failed ====`);
if (fail) {
  for (const f of failures) console.error(`  ✗ ${f.name}\n    ${f.err}`);
  process.exit(1);
}
