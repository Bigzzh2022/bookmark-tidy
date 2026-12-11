// 书签树读写层：封装 chrome.bookmarks，构建内存副本

export async function getTree() {
  return chrome.bookmarks.getTree();
}

/**
 * 拍平书签树 → [{id,title,url,parentId,parentTitle,dateAdded,index}]
 * 只含书签（有 url），文件夹另返回 folders 数组。
 */
export function flatten(tree) {
  const items = [];
  const folders = [];
  const walk = (nodes, parentId, parentTitle, path) => {
    for (const n of nodes || []) {
      if (n.url) {
        items.push({
          id: n.id,
          title: n.title || '',
          url: n.url,
          parentId: n.parentId,
          parentTitle,
          path,
          dateAdded: n.dateAdded || 0,
          index: n.index ?? 0,
        });
      } else {
        const title = n.title || '(未命名文件夹)';
        folders.push({ id: n.id, title, parentId: n.parentId, dateAdded: n.dateAdded || 0 });
        walk(n.children, n.id, title, path ? `${path}/${title}` : title);
      }
    }
  };
  walk(tree, null, '', '');
  return { items, folders };
}

export async function updateBookmark(id, changes) {
  return chrome.bookmarks.update(id, changes);
}

export async function moveBookmark(id, destination) {
  return chrome.bookmarks.move(id, destination);
}

export async function removeBookmark(id) {
  return chrome.bookmarks.remove(id);
}

export async function createBookmark(node) {
  return chrome.bookmarks.create(node);
}

/** 找到或创建指定路径的文件夹，如 ["Bookmark Tidy","待读/归档"] */
export async function ensureFolderPath(pathArr) {
  const tree = await getTree();
  let nodes = tree;
  let parentId = null;
  for (const name of pathArr) {
    const found = findFolder(nodes, name, parentId);
    if (found) {
      parentId = found.id;
      nodes = found.children || [];
    } else {
      const created = await createBookmark({ parentId: parentId ?? undefined, title: name });
      parentId = created.id;
      nodes = [];
    }
  }
  return parentId;
}

function findFolder(nodes, title, parentId) {
  const walk = (list) => {
    for (const n of list || []) {
      if (!n.url && n.title === title && (parentId === null || n.parentId === parentId)) return n;
      const r = walk(n.children);
      if (r) return r;
    }
    return null;
  };
  return walk(nodes);
}
