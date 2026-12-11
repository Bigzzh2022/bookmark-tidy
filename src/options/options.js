import { loadRules, saveRules, DEFAULTS } from '../lib/rulesStore.js';

const FIELDS = ['trackingParams', 'noisePatterns', 'accountPatterns', 'versionPatterns', 'articlePatterns'];

async function init() {
  const rules = await loadRules();
  for (const f of FIELDS) {
    document.getElementById(f).value = (rules[f] || []).join('\n');
  }
  document.getElementById('archiveFolder').value = rules.archiveFolder || DEFAULTS.archiveFolder;
  document.getElementById('titleMaxLen').value = rules.titleMaxLen ?? DEFAULTS.titleMaxLen;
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
