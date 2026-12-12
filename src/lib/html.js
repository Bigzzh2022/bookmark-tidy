// 标准 NETSCAPE-Bookmark-file-1 导入导出，保留 ADD_DATE 与 ICON（favicon）

const HEADER = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
`;

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toSec(ms) {
  return Math.floor((ms || Date.now()) / 1000);
}

/**
 * 导出书签树为 HTML 字符串。
 * tree: chrome.bookmarks.getTree() 结果
 * favicons: Map<url, dataUrl>（可选，chrome://favicon 抓取结果）
 */
export function exportHtml(tree, favicons = new Map()) {
  // getTree() 的根节点（id '0'、空 title）不是真实文件夹，不能导出成 <H3>，否则整体多套一层无名文件夹
  let top = tree;
  if (Array.isArray(tree) && tree.length === 1 && !tree[0].url && (!tree[0].title || tree[0].id === '0')) {
    top = tree[0].children || [];
  }
  const parts = [HEADER, '<DL><p>\n'];
  const walk = (nodes, indent) => {
    const pad = '    '.repeat(indent);
    for (const n of nodes || []) {
      if (n.url) {
        const icon = favicons.get(n.url);
        const iconAttr = icon ? ` ICON="${escapeHtml(icon)}"` : '';
        parts.push(
          `${pad}<DT><A HREF="${escapeHtml(n.url)}" ADD_DATE="${toSec(n.dateAdded)}"${iconAttr}>${escapeHtml(n.title)}</A>\n`,
        );
      } else {
        parts.push(`${pad}<DT><H3 ADD_DATE="${toSec(n.dateAdded)}">${escapeHtml(n.title)}</H3>\n`);
        parts.push(`${pad}<DL><p>\n`);
        walk(n.children, indent + 1);
        parts.push(`${pad}</DL><p>\n`);
      }
    }
  };
  walk(top, 1);
  parts.push('</DL><p>\n');
  return parts.join('');
}

/**
 * 解析书签 HTML → [{title,url,addDate,icon, folderPath:[...] }]
 * 在页面上下文运行（需要 DOMParser）。
 */
export function parseHtml(htmlText) {
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  const out = [];
  const walkDl = (dl, path) => {
    for (const el of dl.children) {
      if (el.tagName !== 'DT') continue;
      const a = el.querySelector(':scope > A');
      const h3 = el.querySelector(':scope > H3');
      if (a) {
        const url = a.getAttribute('href') || '';
        if (!url) continue;
        out.push({
          title: a.textContent || url,
          url,
          addDate: Number(a.getAttribute('add_date') || 0) * 1000,
          icon: a.getAttribute('icon') || null,
          folderPath: [...path],
        });
      } else if (h3) {
        const sub = el.querySelector(':scope > DL');
        if (sub) walkDl(sub, [...path, h3.textContent || '(未命名文件夹)']);
      }
    }
  };
  const root = doc.querySelector('DL');
  if (root) walkDl(root, []);
  return out;
}
