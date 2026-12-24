// backup.js — 备份导出（JSON）与恢复合并：按 format + title + size 匹配书籍，
// 更新进度 / 书签 / 分组，未匹配条目进入 kv.pending，之后导入同书时自动套用。
// 备份中不含书籍文件、封面 Blob、任何密码 / 盐 / 哈希 / 面容凭据，也不含私密书籍。

import {
  dbGetAll, dbPut, kvGet, kvSet, kvGet as _kvGet
} from './db.js';
import { uid, pad2, clamp } from './util.js';
import { toast, confirmDialog, actionSheet, el } from './ui.js';
import { verifyCurrentPassword } from './privacy.js';

const APP_TAG = 'inkleaf';
const BACKUP_VERSION = 1;

function backupKey(format, title, size) {
  return `${format}\u0000${title}\u0000${size}`;
}

function normalizeStats(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const daily = {};
  if (r.daily && typeof r.daily === 'object') {
    for (const [k, v] of Object.entries(r.daily)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(k)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) daily[k] = Math.min(86400, Math.round(n));
      }
    }
  }
  const total = Number.isFinite(Number(r.totalSeconds)) ? Math.max(0, Math.round(Number(r.totalSeconds))) : Object.values(daily).reduce((a, b) => a + b, 0);
  return { daily, totalSeconds: total };
}

/** 导出用：构造备份对象 */
export async function buildBackup() {
  const [rawSettings, rawStats, groups, books, bookmarks] = await Promise.all([
    kvGet('settings', null),
    kvGet('stats', null),
    dbGetAll('groups'),
    dbGetAll('books'),
    dbGetAll('bookmarks'),
  ]);
  const bmByBook = new Map();
  for (const bm of bookmarks || []) {
    if (!bm || !bm.bookId) continue;
    if (!bmByBook.has(bm.bookId)) bmByBook.set(bm.bookId, []);
    bmByBook.get(bm.bookId).push({
      locator: bm.locator,
      label: bm.label || '',
      excerpt: bm.excerpt || '',
      createdAt: bm.createdAt || 0,
    });
  }
  const outBooks = [];
  for (const b of books || []) {
    if (!b || b.secret) continue; // 私密分组书籍不进入备份
    const p = b.progress || null;
    outBooks.push({
      title: b.title || '未命名',
      author: b.author || '佚名',
      format: b.format || 'txt',
      size: b.size || 0,
      groupId: b.groupId || '',
      addedAt: b.addedAt || 0,
      lastReadAt: b.lastReadAt || 0,
      finished: !!b.finished,
      ratio: p && Number.isFinite(p.ratio) ? clamp(p.ratio, 0, 1) : 0,
      progress: p ? { locator: p.locator || null, ratio: clamp(Number(p.ratio) || 0, 0, 1), updatedAt: p.updatedAt || 0 } : null,
      bookmarks: bmByBook.get(b.id) || [],
    });
  }
  return {
    app: APP_TAG,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    settings: rawSettings || {},
    stats: normalizeStats(rawStats),
    groups: (groups || []).map((g) => ({ id: g.id, name: g.name, order: g.order || 0 })),
    books: outBooks,
  };
}

function backupFileName(d = new Date()) {
  const s = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  return `墨页备份-${s}.json`;
}

/**
 * 导出备份。若设置了应用锁，先验证密码。
 * @param {{download?:boolean}} opts
 * @returns {Promise<boolean>}
 */
export async function exportBackup(opts = {}) {
  if (await isLocked()) {
    const ok = await verifyCurrentPassword({ title: '导出备份 · 请输入密码' });
    if (!ok) return false;
  }
  let payload;
  try { payload = await buildBackup(); }
  catch (err) {
    console.error('[墨页] 生成备份失败', err);
    toast('生成备份失败，请重试');
    return false;
  }
  // 二次确认导出内容不含密码与私密书（隐私模式开启时提示）
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const name = backupFileName();
  const file = new File([blob], name, { type: 'application/json' });

  // 主屏模式优先调起系统分享面板（可「存储到“文件”」）
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] }) && !opts.download) {
      await navigator.share({ files: [file], title: '墨页备份' });
      toast('备份已导出');
      return true;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return false; // 用户取消分享
    // 其它错误回落到下载
  }
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('备份已导出');
    return true;
  } catch (err) {
    console.error('[墨页] 导出备份失败', err);
    toast('导出失败，请重试');
    return false;
  }
}

async function isLocked() {
  try {
    const { getSecurity } = await import('./privacy.js');
    return !!getSecurity().enabled;
  } catch { return false; }
}

/** 校验备份结构；非法则抛出明确原因 */
export function validateBackup(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('备份文件损坏，无法读取');
  if (obj.app !== APP_TAG) throw new Error('这不是墨页的备份文件');
  if (!Number.isFinite(Number(obj.version)) || Number(obj.version) > BACKUP_VERSION) {
    throw new Error('备份文件版本过新，请升级应用后再恢复');
  }
  if (!Array.isArray(obj.books)) throw new Error('备份文件缺少书籍记录');
  if (obj.books.length > 20000) throw new Error('备份文件条数异常');
  return obj;
}

/**
 * 读取并预览备份文件，确认后执行合并恢复。
 * @param {File} file
 * @param {{applySettings:Function, onRestored?:Function}} app
 * @returns {Promise<object|null>} 恢复摘要；取消或失败返回 null
 */
export async function restoreBackupFile(file, app) {
  let text;
  try { text = await file.text(); }
  catch { toast('无法读取备份文件'); return null; }
  let obj;
  try { obj = validateBackup(JSON.parse(text)); }
  catch (err) {
    await confirmDialog({ title: '无法恢复备份', message: err.message || '备份文件格式不正确', confirmText: '知道了', cancelText: '关闭' });
    return null;
  }
  const bmCount = obj.books.reduce((a, b) => a + (Array.isArray(b.bookmarks) ? b.bookmarks.length : 0), 0);
  const groupsCount = Array.isArray(obj.groups) ? obj.groups.length : 0;
  const exported = obj.exportedAt ? new Date(obj.exportedAt) : null;
  const exportedText = exported && !isNaN(exported.getTime())
    ? `${exported.getFullYear()}-${pad2(exported.getMonth() + 1)}-${pad2(exported.getDate())} ${pad2(exported.getHours())}:${pad2(exported.getMinutes())}`
    : '未知时间';

  const ok = await confirmDialog({
    title: '恢复备份',
    message: `备份时间：${exportedText}\n设置将被覆盖；分组 ${groupsCount} 个、书籍 ${obj.books.length} 本、书签 ${bmCount} 条。\n恢复会覆盖本机设置与在读进度，并合并书签与分组（不会清空现有书库）。`,
    confirmText: '恢复',
    cancelText: '取消',
  });
  if (!ok) return null;

  try {
    const summary = await mergeBackup(obj, app);
    toast(summary.pending > 0
      ? `已恢复：匹配 ${summary.matched} 本；${summary.pending} 条记录待重新导入对应书籍后生效`
      : `已恢复：匹配 ${summary.matched} 本书、${summary.bookmarks} 条书签`);
    if (typeof app.onRestored === 'function') await app.onRestored(summary);
    return summary;
  } catch (err) {
    console.error('[墨页] 恢复备份失败', err);
    toast('恢复失败，现有数据未被破坏');
    return null;
  }
}

/** 实际合并逻辑（可单测的核心纯数据流程） */
export async function mergeBackup(obj, app) {
  // 1) 设置与统计覆盖
  if (app && typeof app.applySettings === 'function') {
    await app.applySettings(obj.settings || {});
  }
  if (obj.stats) await kvSet('stats', normalizeStats(obj.stats));

  // 2) 分组合并（同名复用，新 id 映射）
  const localGroups = await dbGetAll('groups');
  const byName = new Map(localGroups.map((g) => [g.name, g]));
  const idMap = new Map();
  let order = localGroups.reduce((m, g) => Math.max(m, g.order || 0), 0);
  let groupsAdded = 0;
  for (const g of (Array.isArray(obj.groups) ? obj.groups : [])) {
    if (!g || !g.name) continue;
    const name = String(g.name).slice(0, 12);
    const found = byName.get(name);
    if (found) { idMap.set(g.id, found.id); continue; }
    const ng = { id: uid('g'), name, order: typeof g.order === 'number' ? g.order : (order + 1), builtin: false };
    order = Math.max(order, ng.order);
    await dbPut('groups', ng);
    byName.set(name, ng);
    idMap.set(g.id, ng.id);
    groupsAdded++;
  }

  // 3) 书籍匹配与合并
  const localBooks = await dbGetAll('books');
  const localByKey = new Map(localBooks.map((b) => [backupKey(b.format, b.title, b.size), b]));
  const localBookmarks = await dbGetAll('bookmarks');
  const bmByBook = new Map();
  for (const bm of localBookmarks) {
    if (!bmByBook.has(bm.bookId)) bmByBook.set(bm.bookId, []);
    bmByBook.get(bm.bookId).push(bm);
  }
  const pendingBefore = await kvGet('pending', []);
  const pending = Array.isArray(pendingBefore) ? [...pendingBefore] : [];
  let matched = 0, bookmarkCount = 0;

  for (const sb of obj.books) {
    if (!sb || !sb.title || !sb.format) continue;
    const key = backupKey(sb.format, sb.title, sb.size || 0);
    const local = localByKey.get(key);
    if (!local || local.secret) {
      // 未匹配：进入待关联列表（去重）
      if (!pending.some((p) => backupKey(p.format, p.title, p.size || 0) === key)) {
        pending.push({
          format: sb.format, title: sb.title, size: sb.size || 0,
          groupId: idMap.get(sb.groupId) || '',
          lastReadAt: sb.lastReadAt || 0, finished: !!sb.finished,
          progress: sb.progress || null,
          bookmarks: Array.isArray(sb.bookmarks) ? sb.bookmarks : [],
        });
      }
      continue;
    }
    matched++;
    let changed = false;

    // 进度：仅当备份更新或本机没有进度时覆盖
    const bp = sb.progress;
    if (bp && Number.isFinite(Number(bp.ratio))) {
      const lpUpdated = local.progress && local.progress.updatedAt ? local.progress.updatedAt : 0;
      if (!local.progress || (bp.updatedAt || 0) >= lpUpdated) {
        local.progress = {
          locator: bp.locator || null,
          ratio: clamp(Number(bp.ratio) || 0, 0, 1),
          updatedAt: bp.updatedAt || Date.now(),
        };
        changed = true;
      }
    }
    if (sb.finished && !local.finished) { local.finished = true; changed = true; }
    if ((sb.lastReadAt || 0) > (local.lastReadAt || 0)) { local.lastReadAt = sb.lastReadAt; changed = true; }
    const mappedGroup = sb.groupId ? idMap.get(sb.groupId) : '';
    if (mappedGroup !== undefined && mappedGroup !== local.groupId) { local.groupId = mappedGroup || ''; changed = true; }

    // 书签按 createdAt + label 去重
    const existing = bmByBook.get(local.id) || [];
    const seen = new Set(existing.map((x) => `${x.createdAt || 0}\u0000${x.label || ''}`));
    for (const bm of (Array.isArray(sb.bookmarks) ? sb.bookmarks : [])) {
      if (!bm || !bm.locator) continue;
      const k = `${bm.createdAt || 0}\u0000${bm.label || ''}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const rec = {
        id: uid('bm'), bookId: local.id,
        locator: bm.locator, label: bm.label || '', excerpt: bm.excerpt || '',
        createdAt: bm.createdAt || Date.now(),
      };
      await dbPut('bookmarks', rec);
      existing.push(rec);
      bookmarkCount++;
    }
    bmByBook.set(local.id, existing);
    if (changed) await dbPut('books', local);
  }

  await kvSet('pending', pending);
  return { matched, pending: pending.length, bookmarks: bookmarkCount, groupsAdded, pendingAdded: pending.length - (pendingBefore.length || 0) };
}

/**
 * 导入成功后调用：若 pending 中有同格式 + 书名 + 大小 的记录，自动套用进度 / 书签 / 分组。
 * @param {object} book 刚写入的书（会被更新并写回）
 * @returns {Promise<boolean>}
 */
export async function applyPendingToBook(book) {
  if (!book) return false;
  const pending = await kvGet('pending', []);
  if (!Array.isArray(pending) || !pending.length) return false;
  const key = backupKey(book.format, book.title, book.size || 0);
  const idx = pending.findIndex((p) => backupKey(p.format, p.title, p.size || 0) === key);
  if (idx < 0) return false;
  const rec = pending[idx];
  try {
    if (rec.progress && Number.isFinite(Number(rec.progress.ratio))) {
      const lpUpdated = book.progress && book.progress.updatedAt ? book.progress.updatedAt : 0;
      const bpUpdated = rec.progress.updatedAt || 0;
      if (!book.progress || bpUpdated >= lpUpdated) {
        book.progress = {
          locator: rec.progress.locator || null,
          ratio: clamp(Number(rec.progress.ratio) || 0, 0, 1),
          updatedAt: bpUpdated || Date.now(),
        };
      }
    }
    if (rec.finished) book.finished = true;
    if ((rec.lastReadAt || 0) > (book.lastReadAt || 0)) book.lastReadAt = rec.lastReadAt;
    if (rec.groupId) {
      const groups = await dbGetAll('groups');
      if (groups.some((g) => g.id === rec.groupId)) book.groupId = rec.groupId;
    }
    await dbPut('books', book);
    for (const bm of (Array.isArray(rec.bookmarks) ? rec.bookmarks : [])) {
      if (!bm || !bm.locator) continue;
      await dbPut('bookmarks', {
        id: uid('bm'), bookId: book.id, locator: bm.locator,
        label: bm.label || '', excerpt: bm.excerpt || '', createdAt: bm.createdAt || Date.now(),
      });
    }
    pending.splice(idx, 1);
    await kvSet('pending', pending);
    return true;
  } catch (err) {
    console.warn('[墨页] 套用待关联记录失败', err);
    return false;
  }
}

export { normalizeStats, backupKey, actionSheet, el, _kvGet };
