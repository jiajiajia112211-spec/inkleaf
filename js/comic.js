// comic.js — 漫画 ZIP / CBZ 解析：条目过滤、自然排序、逐页字节提取（纯逻辑 + fflate 解包）。

import { unzipSync, strFromU8 } from '../vendor/fflate.module.js';
import { isComicImage, naturalSort, mimeForImage, cleanTitle } from './util.js';

/**
 * 过滤并自然排序漫画图片条目：
 * 过滤目录、__MACOSX、隐藏文件（. 或 ._ 开头）、Thumbs.db，仅保留 jpg/jpeg/png/webp/gif。
 */
export function filterComicEntries(paths) {
  const list = (paths || []).filter((p) => isComicImage(p));
  return naturalSort(list);
}

/** 在已解压的 ZIP 文件表中，按自然顺序拼页码；跳过 0 字节的损坏页 */
export function buildComicPages(files, entries) {
  const pages = [];
  let skipped = 0;
  for (const path of entries) {
    const bytes = files[path];
    if (!bytes || bytes.length === 0) { skipped++; continue; }
    pages.push({ path, index: pages.length, mime: mimeForImage(path), bytes });
  }
  return { pages, skipped };
}

/**
 * 解析 ZIP / CBZ 漫画字节流。
 * @returns {{title:string, author:string, pages:Array<{path:string,index:number,mime:string,bytes:Uint8Array}>, pageCount:number, skipped:number}}
 */
export function parseComicBytes(u8, filename = '') {
  let files;
  try {
    files = unzipSync(u8);
  } catch {
    throw new Error('ZIP 已损坏，无法解包');
  }
  return parseComicFiles(files, filename);
}

/** 在已解压的 files 上完成漫画解析（也供 ZIP 家族复用） */
export function parseComicFiles(files, filename = '') {
  const paths = Object.keys(files).filter((p) => !p.endsWith('/'));
  const entries = filterComicEntries(paths);
  if (!entries.length) throw new Error('这个压缩包里没有找到可阅读的图片或文本');
  const { pages, skipped } = buildComicPages(files, entries);
  if (!pages.length) throw new Error('压缩包里的图片都无法读取');
  const title = cleanTitle(filename) || '未命名漫画';
  return { title, author: '佚名', pages, pageCount: pages.length, skipped };
}

/** 从 ZIP 中找出所有 .txt 条目（自然排序），用于多 TXT 合并为一本文字书 */
export function zipTextEntries(paths) {
  return naturalSort((paths || []).filter((p) => !p.endsWith('/') && /\.txt$/i.test(p) && !/(^|\/)(__MACOSX|\.)/.test(p)));
}

/** 读出 ZIP 内多个 TXT，按条目顺序合并；每个文件前插入分部标题 */
export function mergeZipTexts(files, entries) {
  const decoder = new TextDecoder('utf-8');
  const parts = [];
  for (const path of entries) {
    let text = '';
    try {
      const b = files[path];
      if (!b || !b.length) continue;
      // 逐文件尝试 BOM / UTF-8 / GB18030
      if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) text = new TextDecoder('utf-16le').decode(b.subarray(2));
      else {
        try { text = decoder.decode(b); } catch { text = new TextDecoder('gb18030').decode(b); }
      }
    } catch { continue; }
    text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (!text) continue;
    const name = cleanTitle(path.split('/').pop());
    parts.push({ name, text });
  }
  return parts;
}

export { strFromU8 };
