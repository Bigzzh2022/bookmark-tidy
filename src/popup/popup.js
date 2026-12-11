import { getTree, flatten } from '../lib/bookmarks.js';
import { exportHtml } from '../lib/html.js';

async function refreshStats() {
  const tree = await getTree();
  const { items, folders } = flatten(tree);
  document.getElementById('bmCount').textContent = items.length;
  document.getElementById('folderCount').textContent = folders.length;
}

document.getElementById('openManager').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/manager/manager.html') });
  window.close();
});

document.getElementById('openOptions').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

document.getElementById('quickExport').addEventListener('click', async () => {
  const tree = await getTree();
  const html = exportHtml(tree);
  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const ts = new Date().toISOString().slice(0, 10);
  await chrome.downloads.download({ url, filename: `bookmarks-backup-${ts}.html`, saveAs: true });
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

refreshStats();
