// import.js — 导入调度：内容嗅探（TXT / EPUB / ZIP / CBZ）、解析、逐页解包、原子写入与回滚。
// 任何失败都不会留下半本书：先完整解析，再用单事务写入全部记录。

import { unzipSync, strFromU8 } from '../vendor/fflate.module.js';
import {
  uid, cleanTitle, extOf, isZipBytes, UNSUPPORTED_EXT, yieldMain, clamp
} from './util.js';
import { parseTxtBuffer } from './txt.js';
import { parseEpub, looksLikeEpub } from './epub.js';
import {
  parseComicFiles, filterComicEntries, zipTextEntries, mergeZipTexts
} from './comic.js';
import { putMany, kvGet, kvSet, requestPersist } from './db.js';
import { applyPendingToBook } from './backup.js';

const LIMITS = {
  txt: 30 * 1024 * 1024,
  epub: 100 * 1024 * 1024,
  comic: 300 * 1024 * 1024,
  comicPages: 2000,
};

/** 把二进制嗅探结果描述为中文格式名 */
export function formatLabel(format) {
  return format === 'txt' ? 'TXT' : format === 'epub' ? 'EPUB' : '漫画';
}

/** 从文件名猜测是否属于明确不支持的格式 */
function unsupportedError(name) {
  const ext = extOf(name);
  if (UNSUPPORTED_EXT.has(ext)) {
    return '暂不支持 MOBI / PDF / RAR 等格式，请先转换为 EPUB、TXT 或 ZIP';
  }
  return '';
}

/** 用 Canvas 生成 300×400 JPEG 封面缩略图（≤ 40KB 量级）；失败返回 null */
async function makeThumb(blob) {
  if (!blob) return null;
  let url = null;
  try {
    url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('封面图片无法解码'));
      img.src = url;
    });
    const W = 300, H = 400;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    // 居中裁切（cover）
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    if (!sw || !sh) return null;
    const targetRatio = W / H;
    let cw = sw, ch = sh, cx = 0, cy = 0;
    if (sw / sh > targetRatio) { cw = sh * targetRatio; cx = (sw - cw) / 2; }
    else { ch = sw / targetRatio; cy = (sh - ch) / 2; }
    ctx.fillStyle = '#EFECE5';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, cx, cy, cw, ch, 0, 0, W, H);
    const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    return out || null;
  } catch (err) {
    console.warn('[墨页] 生成封面缩略图失败', err && err.message);
    return null;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

function errText(err) {
  const name = err && err.name;
  if (name === 'QuotaExceededError' || /quota/i.test(String(err && err.message))) {
    return '存储空间不足，已删除部分大文件或清理浏览器数据后重试';
  }
  return (err && err.message) ? String(err.message) : '解析失败';
}

function newBookRecord({ title, author, format, file, meta, cover }) {
  const now = Date.now();
  const id = 'b_' + now + '_' + Math.random().toString(36).slice(2, 8);
  return {
    id,
    title: (title || '未命名').slice(0, 60),
    author: (author || '佚名').slice(0, 40),
    format,
    sourceName: file.name || '',
    size: file.size || 0,
    addedAt: now,
    lastReadAt: 0,
    groupId: '',
    secret: false,
    finished: false,
    edited: false,
    meta: meta || {},
    progress: null,
    cover: cover || null,
  };
}

/**
 * 嗅探并解析单个文件。返回待写入的记录清单（books / contents / assets / pages）。
 * @param {File} file
 * @param {{onStage?:Function}} hooks
 */
async function prepareOne(file, hooks) {
  const stage = (s, pct) => { if (hooks && hooks.onStage) hooks.onStage(s, pct); };
  const name = file.name || '未命名文件';
  const ext = extOf(name);
  const unsupported = unsupportedError(name);

  if (!file.size) throw new Error('文件是空的，没有可阅读的内容');
  if (unsupported) throw new Error(unsupported);
  if (file.size > 600 * 1024 * 1024) throw new Error('文件过大，无法在本机处理');

  stage('读取', 4);
  let buf;
  try { buf = new Uint8Array(await file.arrayBuffer()); }
  catch (err) { throw new Error('无法读取文件，请重试'); }
  const u8 = buf;
  await yieldMain();

  const isZip = isZipBytes(u8);
  let unzipped = null;
  if (isZip) {
    stage('解析', 12);
    try { unzipped = unzipSync(u8); }
    catch (err) { throw new Error('ZIP 已损坏，无法解包'); }
    await yieldMain();
  }

  /* ---------- EPUB ---------- */
  const looksEpub = isZip && looksLikeEpub(unzipped);
  if (looksEpub || (ext === 'epub' && isZip)) {
    if (file.size > LIMITS.epub) throw new Error('EPUB 文件超过 100MB 上限');
    stage('解析', 20);
    let parsed;
    try { parsed = await parseEpub(u8, { filename: name }); }
    catch (err) { throw new Error(errText(err)); }
    stage('解析', 62);
    const bookId = 'b_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const warnings = [];
    if (!parsed.chapters.length) throw new Error('EPUB 中没有可阅读的正文');
    if (parsed.chapters.length > 3000) throw new Error('EPUB 章节过多，无法处理');
    const totalChars = parsed.chapters.reduce((a, c) => a + (c.chars || 0), 0);

    stage('生成封面', 70);
    let cover = null;
    if (parsed.cover && parsed.cover.bytes) {
      cover = await makeThumb(new Blob([parsed.cover.bytes], { type: parsed.cover.mime || 'image/jpeg' }));
    }
    stage('写入', 78);
    const entries = [];
    const book = newBookRecord({
      title: parsed.title || cleanTitle(name),
      author: parsed.author || '佚名',
      format: 'epub',
      file,
      meta: {
        chapterCount: parsed.chapters.length,
        charCount: totalChars,
        publisher: parsed.publisher || '',
        year: parsed.year || '',
      },
      cover,
    });
    book.id = bookId;
    entries.push({ store: 'books', value: book });
    const assetMap = {};
    for (const a of parsed.assets || []) {
      assetMap[a.path] = a.mime;
      entries.push({ store: 'assets', value: { bookId, path: a.path, mime: a.mime, blob: new Blob([a.bytes], { type: a.mime || 'application/octet-stream' }) } });
    }
    entries.push({
      store: 'contents',
      value: {
        bookId, kind: 'epub',
        chapters: parsed.chapters.map((c) => ({ title: c.title, html: c.html, chars: c.chars, depth: c.depth || 0 })),
        assets: assetMap,
      },
    });
    return { book, entries, format: 'epub', warnings };
  }

  /* ---------- ZIP 家族：漫画 / 多 TXT / 未知 ---------- */
  if (isZip) {
    const paths = Object.keys(unzipped).filter((p) => !p.endsWith('/'));
    const comicEntries = filterComicEntries(paths);
    const textEntries = zipTextEntries(paths);

    if (comicEntries.length) {
      if (file.size > LIMITS.comic) throw new Error('漫画包超过 300MB 上限');
      if (comicEntries.length > LIMITS.comicPages) throw new Error(`漫画超过 ${LIMITS.comicPages} 页上限`);
      stage('解包', 16);
      let parsed;
      try { parsed = parseComicFiles(unzipped, name); }
      catch (err) { throw new Error(errText(err)); }
      const bookId = 'b_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      const total = parsed.pages.length;
      const entries = [];
      for (let i = 0; i < total; i++) {
        const pg = parsed.pages[i];
        entries.push({
          store: 'pages',
          value: { bookId, index: pg.index, mime: pg.mime, size: pg.bytes.length, blob: new Blob([pg.bytes], { type: pg.mime }) },
        });
        const pct = 16 + Math.round(((i + 1) / total) * 60);
        stage(`解包 ${i + 1} / ${total}`, pct);
        if (i % 3 === 0) { await yieldMain(); if (hooks && hooks.cancelled && hooks.cancelled()) throw new Error('已取消'); }
      }
      stage('生成封面', 80);
      const first = parsed.pages[0];
      const cover = await makeThumb(new Blob([first.bytes], { type: first.mime }));
      stage('写入', 88);
      const book = newBookRecord({
        title: parsed.title || cleanTitle(name),
        author: parsed.author || '佚名',
        format: 'comic',
        file,
        meta: { pageCount: total, chapterCount: 1 },
        cover,
      });
      book.id = bookId;
      entries.push({ store: 'books', value: book });
      entries.push({ store: 'contents', value: { bookId, kind: 'comic', pageCount: total } });
      const warnings = [];
      if (parsed.skipped) warnings.push(`跳过 ${parsed.skipped} 个无法读取的图片条目`);
      return { book, entries, format: 'comic', warnings };
    }

    if (textEntries.length) {
      stage('解析', 22);
      const decoder = new TextDecoder('utf-8');
      const parts = mergeZipTexts(unzipped, textEntries);
      if (!parts.length) throw new Error('压缩包里的文本文件都是空的');
      // 合并为一部文字书：每个文件前插入分部标题
      let merged = '';
      for (const p of parts) {
        merged += `第 ${parts.indexOf(p) + 1} 部 ${p.name}\n\n${p.text}\n\n`;
      }
      const chapters = [];
      let offset = 0;
      for (const p of parts) {
        const heading = `第 ${parts.indexOf(p) + 1} 部 ${p.name}`;
        const body = p.text;
        chapters.push({ title: heading, start: offset, end: offset + body.length, chars: body.length });
        offset += body.length + 1;
      }
      // 直接用合并后的正文与章节；保留原始偏移
      const text = merged;
      // 重新计算章节偏移（按 merged 中的实际位置）
      const realChapters = [];
      let pos = 0;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        const heading = `第 ${i + 1} 部 ${p.name}`;
        const headStart = pos;
        const nl = text.indexOf('\n', headStart);
        let bodyStart = nl >= 0 ? nl + 1 : headStart;
        while (bodyStart < text.length && text[bodyStart] === '\n') bodyStart++;
        realChapters.push({ title: heading, start: bodyStart, end: bodyStart + p.text.length, chars: p.text.length });
        pos = bodyStart + p.text.length;
        // 跳过两个换行
        while (pos < text.length && text[pos] === '\n') pos++;
      }
      stage('生成封面', 60);
      stage('写入', 80);
      const book = newBookRecord({
        title: cleanTitle(name) || '未命名',
        author: '佚名',
        format: 'txt',
        file,
        meta: { chapterCount: realChapters.length, charCount: text.length },
        cover: null,
      });
      const entries = [
        { store: 'books', value: book },
        { store: 'contents', value: { bookId: book.id, kind: 'txt', text, chapters: realChapters } },
      ];
      void decoder; void chapters;
      return { book, entries, format: 'txt', warnings: [] };
    }

    throw new Error('这个压缩包里没有找到可阅读的图片或文本');
  }

  /* ---------- 其余按 TXT 处理（以内容嗅探为准，扩展名为辅） ---------- */
  if (ext === 'epub' && !isZip) throw new Error('这个文件不是有效的 EPUB 文件');
  if (file.size > LIMITS.txt) throw new Error('文本文件超过 30MB 上限，请拆分后再导入');
  stage('解析', 18);
  let parsed;
  try { parsed = parseTxtBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), name); }
  catch (err) { throw new Error(errText(err)); }
  if (!parsed.text || !parsed.text.trim()) throw new Error('文件里没有可阅读的文字');
  stage('写入', 74);
  const book = newBookRecord({
    title: parsed.title || cleanTitle(name),
    author: parsed.author || '佚名',
    format: 'txt',
    file,
    meta: { chapterCount: parsed.chapters.length, charCount: parsed.chars },
    cover: null,
  });
  const entries = [
    { store: 'books', value: book },
    { store: 'contents', value: { bookId: book.id, kind: 'txt', text: parsed.text, chapters: parsed.chapters, encoding: parsed.encoding } },
  ];
  return { book, entries, format: 'txt', warnings: [] };
}

/**
 * 批量导入文件（串行）。
 * @param {File[]|FileList} fileList
 * @param {{existing?:Array, onItem?:(index:number, patch:object)=>void, isCancelled?:()=>boolean, onPersist?:Function}} opts
 * @returns {Promise<{ok:Array, failed:Array, skipped:Array, cancelled:boolean, warnings:Array}>}
 */
export async function importFiles(fileList, opts = {}) {
  const files = Array.from(fileList || []);
  const existing = Array.isArray(opts.existing) ? opts.existing : [];
  const result = { ok: [], failed: [], skipped: [], cancelled: false, warnings: [] };
  const onItem = typeof opts.onItem === 'function' ? opts.onItem : () => {};
  const dedup = new Set(existing.map((b) => `${b.format}\u0000${b.title}\u0000${b.size}`));
  let persistedOnce = false;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const name = file.name || `文件 ${i + 1}`;
    if (opts.isCancelled && opts.isCancelled()) {
      result.cancelled = true;
      onItem(i, { stage: '已取消', status: 'skip' });
      for (let k = i + 1; k < files.length; k++) {
        onItem(k, { stage: '未处理', status: 'skip', pct: 0 });
      }
      break;
    }
    onItem(i, { stage: '准备', pct: 0, status: 'run' });
    try {
      const hooks = {
        onStage: (stage, pct) => onItem(i, { stage, pct, status: 'run' }),
        cancelled: opts.isCancelled,
      };
      const prepared = await prepareOne(file, hooks);
      const { book, entries, format, warnings } = prepared;
      const key = `${format}\u0000${book.title}\u0000${book.size}`;
      if (dedup.has(key)) {
        result.skipped.push({ name, title: book.title, reason: 'exists' });
        onItem(i, { stage: '已在书架中，跳过', pct: 100, status: 'skip', bookTitle: book.title });
        continue;
      }
      onItem(i, { stage: '写入书库', pct: 92, status: 'run' });
      await yieldMain();
      try { await putMany(entries); }
      catch (err) {
        // 单事务失败自动回滚，不会留下半本书
        throw new Error(errText(err));
      }
      dedup.add(key);
      // 备份恢复遗留的待关联记录：匹配则自动套用
      try { await applyPendingToBook(book); } catch (err) { console.warn('[墨页] 应用待关联进度失败', err); }
      if (warnings && warnings.length) result.warnings.push({ name, warnings });
      result.ok.push(book);
      onItem(i, { stage: '完成', pct: 100, status: 'ok', bookTitle: book.title, bookId: book.id });
      if (!persistedOnce) {
        persistedOnce = true;
        // 首次导入成功后申请持久化存储（不阻塞）
        requestPersist().then((ok) => { if (opts.onPersist) opts.onPersist(ok); }).catch(() => {});
      }
      await yieldMain();
    } catch (err) {
      const reason = errText(err);
      result.failed.push({ name, reason });
      onItem(i, { stage: reason, pct: 100, status: 'err', reason });
      await yieldMain();
    }
  }
  return result;
}

/** 导入内置示例书（走真实导入管线）；返回 importFiles 的结果 */
export async function importSamples(existing, opts = {}) {
  const { sampleTxt, sampleComic } = await import('./samples.js');
  let files = [];
  try {
    files.push(sampleTxt());
  } catch (err) { console.warn('[墨页] 生成示例 TXT 失败', err); }
  try {
    const cbz = await sampleComic();
    files.push(cbz);
  } catch (err) { console.warn('[墨页] 生成示例漫画失败', err); }
  return importFiles(files, { ...opts, existing });
}

export { kvGet, kvSet, strFromU8, clamp };
