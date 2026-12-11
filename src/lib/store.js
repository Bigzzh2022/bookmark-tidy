// 可逆备份：应用任何改动前先生成逆操作快照，支持一键撤销
import { updateBookmark, moveBookmark, createBookmark } from './bookmarks.js';

const UNDO_KEY = 'undoStack';
const MAX_STACK = 10;

async function getStack() {
  const o = await chrome.storage.local.get(UNDO_KEY);
  return o[UNDO_KEY] || [];
}

async function setStack(stack) {
  await chrome.storage.local.set({ [UNDO_KEY]: stack.slice(0, MAX_STACK) });
}

/**
 * 在执行 ops 之前抓取逆操作。
 * ops: [{type:'update',id,changes:{title?,url?}} | {type:'move',id,destination} | {type:'remove',id, node:{...}}]
 * 注意 remove 需在调用方先取回节点完整信息（含 parentId/index/title/url/dateAdded）。
 */
export async function pushUndo(label, inverseOps) {
  const stack = await getStack();
  stack.unshift({ label, time: Date.now(), ops: inverseOps });
  await setStack(stack);
}

export async function getUndoList() {
  return (await getStack()).map(({ label, time, ops }) => ({ label, time, count: ops.length }));
}

/** 撤销最近一批操作 */
export async function undoLast() {
  const stack = await getStack();
  const batch = stack.shift();
  if (!batch) return null;
  // 逆序执行逆操作（例如先恢复删除，再恢复移动）
  for (const op of [...batch.ops].reverse()) {
    try {
      if (op.type === 'update') {
        await updateBookmark(op.id, op.previous);
      } else if (op.type === 'move') {
        await moveBookmark(op.id, { parentId: op.previous.parentId, index: op.previous.index });
      } else if (op.type === 'create') {
        // 删除的逆操作：原位置重建
        await createBookmark({
          parentId: op.node.parentId,
          index: op.node.index,
          title: op.node.title,
          url: op.node.url,
        });
      }
    } catch (e) {
      console.warn('[BookmarkTidy] undo op failed', op, e);
    }
  }
  await setStack(stack);
  return batch;
}

/** 由待执行 ops + 当前树，生成逆操作 */
export function buildInverseOps(ops, itemById) {
  const inverse = [];
  for (const op of ops) {
    const cur = itemById.get(op.id);
    if (!cur) continue;
    if (op.type === 'update') {
      const previous = {};
      if (op.changes.title !== undefined) previous.title = cur.title;
      if (op.changes.url !== undefined) previous.url = cur.url;
      inverse.push({ type: 'update', id: op.id, previous });
    } else if (op.type === 'move') {
      inverse.push({
        type: 'move',
        id: op.id,
        previous: { parentId: cur.parentId, index: cur.index },
      });
    } else if (op.type === 'remove') {
      inverse.push({ type: 'create', id: op.id, node: { ...cur } });
    }
  }
  return inverse;
}
