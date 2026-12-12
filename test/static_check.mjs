// 静态完整性校验：manifest 字段、引用资源、JS 模块导入路径
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))); // repo root
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

let errors = 0;
const e = (msg) => { console.error('✗', msg); errors++; };
const ok = (msg) => console.log('✓', msg);

// 1. MV3 + 必填字段
if (manifest.manifest_version === 3) ok('manifest_version = 3'); else e('manifest_version 必须为 3');
for (const k of ['name', 'version', 'description', 'permissions', 'host_permissions', 'background', 'action', 'options_page', 'icons']) {
  if (k in manifest) ok(`manifest 含 ${k}`); else e(`manifest 缺少 ${k}`);
}
if (manifest.background?.service_worker) ok(`background.service_worker 存在`); else e('缺少 service_worker');

// 2. manifest 引用的文件都存在
const refs = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  manifest.options_page,
  ...Object.values(manifest.icons || {}),
];
for (const r of refs.filter(Boolean)) {
  fs.existsSync(path.join(root, r)) ? ok(`资源存在: ${r}`) : e(`资源缺失: ${r}`);
}

// 3. 遍历所有 .js，校验相对 import 目标存在
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const p = path.join(dir, d.name);
  return d.isDirectory() ? walk(p) : (p.endsWith('.js') ? [p] : []);
});
const jsFiles = walk(path.join(root, 'src'));
for (const f of jsFiles) {
  const src = fs.readFileSync(f, 'utf8');
  const re = /import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    const spec = m[1];
    if (spec.startsWith('.')) {
      const target = path.resolve(path.dirname(f), spec);
      const candidates = [target, target + '.js', path.join(target, 'index.js')];
      if (!candidates.some(fs.existsSync)) e(`无法解析 import: ${spec}  (in ${path.relative(root, f)})`);
    }
  }
}
ok(`扫描了 ${jsFiles.length} 个 JS 模块的导入路径`);

// 4. HTML 引用的本地脚本存在
for (const html of walk(path.join(root, 'src')).filter((p) => p.endsWith('.html'))) {
  const src = fs.readFileSync(html, 'utf8');
  const re = /src="([^"]+)"/g;
  let m;
  while ((m = re.exec(src))) {
    const u = m[1];
    if (u.startsWith('chrome://') || u.startsWith('data:') || u.startsWith('http')) continue;
    const target = path.resolve(path.dirname(html), u.replace(/^\.\.\/+/, ''));
    // popup/manager/options html uses relative ../../ — resolve from html dir
    const rel = path.resolve(path.dirname(html), u);
    if (!fs.existsSync(rel)) e(`HTML 脚本缺失: ${u} (in ${path.relative(root, html)})`);
  }
}

console.log(`\n==== static check: ${errors === 0 ? 'PASS' : errors + ' errors'} ====`);
process.exit(errors ? 1 : 0);
