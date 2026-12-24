// txt.js — TXT 解码、规范化、自动分章与元数据识别（纯逻辑，可在 Node 中单测）。

/** 章节标题行正则（逐行匹配）：第X章/回/节/卷/部/篇/集 + 序章/引子/楔子/前言/尾声/后记/番外 */
export const CHAPTER_RE = /^\s*(第[零〇一二三四五六七八九十百千万两0-9]+[章回节卷部篇集].{0,30}|序[章言]?|引子|楔子|前言|尾声|后记|番外.{0,12})\s*$/;

const META_RE = /^\s*(书名|作者)\s*[:：]\s*(.+?)\s*$/;

/**
 * 解码字节流：BOM（UTF-8 / UTF-16LE / UTF-16BE）→ UTF-8 严格解码 → GB18030 兜底。
 * @returns {{text:string, encoding:string}}
 */
export function decodeBuffer(buffer) {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) {
    return { text: new TextDecoder('utf-8').decode(u8.subarray(3)), encoding: 'utf-8-bom' };
  }
  if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) {
    return { text: new TextDecoder('utf-16le').decode(u8.subarray(2)), encoding: 'utf-16le' };
  }
  if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) {
    try {
      return { text: new TextDecoder('utf-16be').decode(u8.subarray(2)), encoding: 'utf-16be' };
    } catch { /* 部分环境不支持 utf-16be，回退下面流程 */ }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('gb18030').decode(u8), encoding: 'gb18030' };
  }
}

/** 统一换行、压缩 3 个以上连续空行为 1 个、去除行首尾空白 */
export function normalizeText(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u3000]+$/gm, '')
    .replace(/^[ \t\u3000]+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
}

/** 从前 3 行识别「书名：」「作者：」；同时返回剔除元信息行后的正文 */
export function extractMeta(text) {
  const lines = text.split('\n');
  const meta = {};
  const drop = new Set();
  for (let i = 0; i < Math.min(3, lines.length); i++) {
    const m = META_RE.exec(lines[i]);
    if (m) {
      if (m[1] === '书名' && !meta.title) meta.title = m[2].slice(0, 60);
      if (m[1] === '作者' && !meta.author) meta.author = m[2].slice(0, 40);
      drop.add(i);
    }
  }
  let body = text;
  if (drop.size) {
    // 去掉元信息行，以及紧随其后、位于开头的空行
    const kept = [];
    for (let i = 0; i < lines.length; i++) {
      if (drop.has(i)) continue;
      if (lines[i] === '' && kept.length === 0 && drop.has(i - 1) && i <= 3) continue;
      kept.push(lines[i]);
    }
    body = kept.join('\n').replace(/^\n+/, '');
  }
  return { meta, body };
}

/** 按约 4000 字兜底切块，优先在段落边界切；全文 ≤ 4000 字则单章「正文」 */
export function chunkByLength(text, target = 4000) {
  const len = text.length;
  if (len <= target) {
    return [{ title: '正文', start: 0, end: len, chars: len }];
  }
  const chapters = [];
  let start = 0, n = 1;
  while (start < len) {
    let end = Math.min(len, start + target);
    if (end < len) {
      const nl = text.lastIndexOf('\n', end);
      if (nl > start + Math.floor(target * 0.55)) end = nl + 1;
    }
    chapters.push({ title: `第 ${n} 节`, start, end, chars: end - start });
    start = end;
    n++;
  }
  return chapters;
}

/**
 * 自动分章：命中标题行即开新章；命中 < 2 个时按约 4000 字兜底切块。
 * 每章 { title, start, end, chars }，start/end 为原文偏移（标题行不计入正文）。
 */
export function splitChapters(text, fallbackSize = 4000) {
  const heads = [];
  let pos = 0;
  while (pos <= text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl < 0) nl = text.length;
    const line = text.slice(pos, nl);
    const m = CHAPTER_RE.exec(line);
    if (m) {
      const raw = line.trim().replace(/\s+/g, ' ');
      // 排除以句末标点结尾的整行句子（例如「第二章的故事就这样开始了。」），避免把正文误判为标题
      const sentenceLike = /[。！？；，,.!?;]$/.test(raw) || /[。！？]/.test(raw);
      if (raw && raw.length <= 34 && !sentenceLike) {
        heads.push({ title: raw, lineStart: pos, lineEnd: Math.min(text.length, nl + 1) });
      }
    }
    if (nl >= text.length) break;
    pos = nl + 1;
  }
  if (heads.length < 2) return chunkByLength(text, fallbackSize);

  const chapters = [];
  const firstStart = heads[0].lineStart;
  if (text.slice(0, firstStart).trim().length > 0) {
    const pre = text.slice(0, firstStart);
    chapters.push({ title: '开始', start: 0, end: firstStart, chars: pre.length });
  }
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i];
    let start = h.lineEnd;
    const end = i + 1 < heads.length ? heads[i + 1].lineStart : text.length;
    // 去掉章首多余空行
    while (start < end && text[start] === '\n') start++;
    const body = text.slice(start, end).replace(/\n+$/, '');
    chapters.push({ title: h.title, start, end: start + body.length, chars: body.length });
  }
  return chapters;
}

/** 解析 TXT 字节为主的完整入口（不含 DOM） */
export function parseTxtBuffer(buffer, filename = '') {
  const { text: decoded, encoding } = decodeBuffer(buffer);
  const normalized = normalizeText(decoded);
  const { meta, body } = extractMeta(normalized);
  const chapters = splitChapters(body);
  const totalChars = body.length;
  const fallbackTitle = String(filename || '').replace(/\.[^.]+$/, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim() || '未命名';
  return {
    title: meta.title || fallbackTitle,
    author: meta.author || '佚名',
    text: body,
    chapters,
    chars: totalChars,
    encoding,
    chapterCount: chapters.length,
  };
}

/** 按章节取正文（分页渲染用）：去掉首尾空行，按空行/换行切成块 */
export function chapterText(content, chIndex) {
  const ch = content.chapters[chIndex];
  if (!ch) return '';
  return content.text.slice(ch.start, ch.end);
}

/** 把纯文本切成段落数组（空行保留为 ''，相邻合并） */
export function paragraphsOf(text) {
  return String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l, i, arr) => !(l === '' && (i === 0 || i === arr.length - 1)));
}

/** 某章之前累计字数（进度权重用）；prefix 可预先计算 */
export function charPrefix(chapters) {
  const out = [0];
  for (let i = 0; i < chapters.length; i++) out.push(out[i] + (chapters[i].chars || 0));
  return out;
}
