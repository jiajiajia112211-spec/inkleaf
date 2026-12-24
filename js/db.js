// db.js — IndexedDB 封装（库名 inkleaf，版本 1）：事务、批量原子写入、级联删除、kv 读写。

export const DB_NAME = 'inkleaf';
export const DB_VERSION = 1;

export const STORES = {
  books: { keyPath: 'id' },
  contents: { keyPath: 'bookId' },
  assets: { keyPath: ['bookId', 'path'] },
  pages: { keyPath: ['bookId', 'index'] },
  bookmarks: { keyPath: 'id', indexes: [{ name: 'byBook', keyPath: 'bookId' }] },
  groups: { keyPath: 'id' },
  kv: { keyPath: 'key' },
};

let dbPromise = null;

/** 打开数据库（单例）。首次创建全部对象仓库与索引。 */
export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('当前环境不支持 IndexedDB')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, def] of Object.entries(STORES)) {
        if (!db.objectStoreNames.contains(name)) {
          const os = db.createObjectStore(name, { keyPath: def.keyPath });
          for (const idx of def.indexes || []) os.createIndex(idx.name, idx.keyPath, { unique: false });
        }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error || new Error('无法打开本地数据库')); };
    req.onblocked = () => { /* 其它标签页占用，等待其关闭 */ };
  });
  return dbPromise;
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('事务已中止'));
    tx.onerror = () => { /* 错误会冒泡到 abort，由 onabort 统一 reject */ };
  });
}

export async function dbGet(store, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function dbGetAll(store) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function dbPut(store, value) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  await txDone(tx);
  return value;
}

export async function dbDel(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await txDone(tx);
}

/** 读取某本书的全部关联记录（assets / pages），按 [bookId, x] 范围查询 */
export async function getAllByBook(store, bookId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll(IDBKeyRange.bound([bookId], [bookId, []]));
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

/**
 * 单事务原子写入：entries = [{store, value}, ...]。
 * 任一写入失败（如 QuotaExceededError）整个事务回滚，不留半本书；跨 store 用同一个事务保证原子性。
 */
export async function putMany(entries) {
  if (!entries || !entries.length) return;
  const db = await openDB();
  const stores = [...new Set(entries.map((e) => e.store))];
  const tx = db.transaction(stores, 'readwrite');
  try {
    for (const e of entries) tx.objectStore(e.store).put(e.value);
  } catch (err) {
    try { tx.abort(); } catch { /* ignore */ }
    throw err;
  }
  await txDone(tx);
}

/** 单事务删除若干条记录：entries = [{store, key}, ...] */
export async function delMany(entries) {
  if (!entries || !entries.length) return;
  const db = await openDB();
  const stores = [...new Set(entries.map((e) => e.store))];
  const tx = db.transaction(stores, 'readwrite');
  try {
    for (const e of entries) tx.objectStore(e.store).delete(e.key);
  } catch (err) {
    try { tx.abort(); } catch { /* ignore */ }
    throw err;
  }
  await txDone(tx);
}

/** kv 便捷读写（key 为字符串，value 为任意可结构化克隆对象） */
export async function kvGet(key, fallback = undefined) {
  const rec = await dbGet('kv', key);
  return rec && 'v' in rec ? rec.v : fallback;
}

export async function kvSet(key, value) {
  await dbPut('kv', { key, v: value });
  return value;
}

/** 级联删除一本书：书、正文、资源、漫画页、书签，同一事务完成 */
export async function deleteBookCascade(bookId) {
  const db = await openDB();
  const tx = db.transaction(['books', 'contents', 'assets', 'pages', 'bookmarks'], 'readwrite');
  try {
    tx.objectStore('books').delete(bookId);
    tx.objectStore('contents').delete(bookId);
    tx.objectStore('assets').delete(IDBKeyRange.bound([bookId], [bookId, []]));
    tx.objectStore('pages').delete(IDBKeyRange.bound([bookId], [bookId, []]));
    const idx = tx.objectStore('bookmarks').index('byBook');
    const keysReq = idx.getAllKeys(bookId);
    keysReq.onsuccess = () => {
      for (const k of keysReq.result || []) tx.objectStore('bookmarks').delete(k);
    };
  } catch (err) {
    try { tx.abort(); } catch { /* ignore */ }
    throw err;
  }
  await txDone(tx);
}

/** 批量删除书籍（每本一个事务，逐个清理） */
export async function deleteBooks(ids) {
  for (const id of ids) await deleteBookCascade(id);
}

/** 彻底清空整库（忘记密码 / 重置） */
export function deleteDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { resolve(); return; }
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve(); // 其它连接会在刷新后释放
  });
}

/** 存储用量估算（用于「存储管理」与导入前提示） */
export async function storageEstimate() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      return { usage: est.usage || 0, quota: est.quota || 0 };
    }
  } catch { /* ignore */ }
  return { usage: 0, quota: 0 };
}

export async function storagePersisted() {
  try {
    if (navigator.storage && navigator.storage.persisted) return await navigator.storage.persisted();
  } catch { /* ignore */ }
  return false;
}

export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch { /* ignore */ }
  return false;
}

export { reqPromise };
