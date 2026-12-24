// util.js — 通用纯函数：哈希、日期、防抖、自然排序、格式化、颜色与基础判断。
// 本模块不依赖 DOM，可直接在 Node 中单测。

/** 生成短 id：前缀 + 时间戳 + 随机 */
export function uid(prefix = 'id') {
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${rnd}`;
}

/** 稳定 32 位字符串哈希（FNV-1a），用于生成封面配色、隐私书脊配色 */
export function hashStr(str) {
  let h = 2166136261 >>> 0;
  const s = String(str == null ? '' : str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

export function pad2(n) { return n < 10 ? '0' + n : '' + n; }

/** 防抖：返回带 cancel 的函数 */
export function debounce(fn, ms) {
  let timer = null;
  const wrapped = function (...args) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; fn.apply(this, args); }, ms);
  };
  wrapped.cancel = () => { if (timer) clearTimeout(timer); timer = null; };
  wrapped.flush = function (...args) { wrapped.cancel(); fn.apply(this, args); };
  return wrapped;
}

/** 让出主线程一次，避免长任务占死界面 */
export function yieldMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** ZIP 魔数：PK\x03\x04 / PK\x05\x06（空包） / PK\x07\x08 */
export function isZipBytes(u8) {
  return !!u8 && u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B &&
    ((u8[2] === 3 && u8[3] === 4) || (u8[2] === 5 && u8[3] === 6) || (u8[2] === 7 && u8[3] === 8));
}

export function extOf(name) {
  const base = String(name || '').split(/[\\/]/).pop();
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1).toLowerCase() : '';
}

export function stripExt(name) {
  const base = String(name || '').split(/[\\/]/).pop();
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(0, i) : base;
}

/** 文件名清理：去扩展名、下划线/连续空白替换为空格、去首尾空白 */
export function cleanTitle(name) {
  return stripExt(name).replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || '未命名';
}

/** 自然排序比较：路径分段，数字段按数值比较（2 < 10），大小写不敏感（纯函数、可单测） */
export function naturalCompare(a, b) {
  const ax = String(a == null ? '' : a).split(/[\\/]+/).filter(Boolean);
  const bx = String(b == null ? '' : b).split(/[\\/]+/).filter(Boolean);
  const n = Math.min(ax.length, bx.length);
  for (let i = 0; i < n; i++) {
    const c = compareSegment(ax[i], bx[i]);
    if (c !== 0) return c;
  }
  return ax.length - bx.length;
}

function compareSegment(a, b) {
  const al = a.toLowerCase(), bl = b.toLowerCase();
  const at = al.match(/\d+|\D+/g) || [];
  const bt = bl.match(/\d+|\D+/g) || [];
  const n = Math.min(at.length, bt.length);
  for (let i = 0; i < n; i++) {
    const x = at[i], y = bt[i];
    const xn = /^\d/.test(x), yn = /^\d/.test(y);
    if (xn && yn) {
      // 数值比较：先比有效长度再比字典序，兼容超长数字
      const xs = x.replace(/^0+/, ''), ys = y.replace(/^0+/, '');
      if (xs.length !== ys.length) return xs.length - ys.length;
      if (xs !== ys) return xs < ys ? -1 : 1;
      if (x.length !== y.length) return x.length - y.length;
    } else if (xn !== yn) {
      return xn ? -1 : 1;
    } else {
      if (x !== y) return x < y ? -1 : 1;
    }
  }
  if (at.length !== bt.length) return at.length - bt.length;
  return 0;
}

/** 自然排序，稳定（按原索引兜底） */
export function naturalSort(list, keyFn = (x) => x) {
  return list
    .map((v, i) => ({ v, i, k: keyFn(v) }))
    .sort((p, q) => naturalCompare(p.k, q.k) || p.i - q.i)
    .map((p) => p.v);
}

/* ---------- 漫画压缩包条目规则 ---------- */

const IMG_EXT = /\.(jpe?g|png|webp|gif)$/i;
const JUNK_BASE = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);

/** 目录、__MACOSX、隐藏文件与系统缩略图缓存都忽略 */
export function isJunkEntry(path) {
  const p = String(path || '').replace(/\\/g, '/');
  if (!p || p.endsWith('/')) return true;
  const parts = p.split('/');
  if (parts[0] === '__MACOSX' || parts.includes('__MACOSX')) return true;
  const base = parts[parts.length - 1];
  if (!base || base.startsWith('.') || base.startsWith('._')) return true;
  if (JUNK_BASE.has(base.toLowerCase())) return true;
  return false;
}

export function isComicImage(path) {
  if (isJunkEntry(path)) return false;
  return IMG_EXT.test(path);
}

export function mimeForImage(name) {
  const e = extOf(name);
  if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
  if (e === 'png') return 'image/png';
  if (e === 'webp') return 'image/webp';
  if (e === 'gif') return 'image/gif';
  return 'application/octet-stream';
}

export function mimeForPath(name) {
  const e = extOf(name);
  const map = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
    svg: 'image/svg+xml', bmp: 'image/bmp', css: 'text/css', js: 'text/javascript',
    xhtml: 'application/xhtml+xml', html: 'text/html', htm: 'text/html', xml: 'application/xml',
    ncx: 'application/x-dtbncx+xml', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
    json: 'application/json',
  };
  return map[e] || 'application/octet-stream';
}

/** 明确不支持的扩展名 */
export const UNSUPPORTED_EXT = new Set(['mobi', 'azw', 'azw3', 'pdf', 'rar', 'cbr', '7z', 'djvu', 'doc', 'docx', 'chm']);

/* ---------- 日期与时长 ---------- */

export function dateKey(d = new Date()) {
  const t = (d instanceof Date) ? d : new Date(d);
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
}

/** offset = 0 今天，-1 昨天 …（本地时区） */
export function dayKeyOffset(offset) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return dateKey(d);
}

export function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s < 60) return s < 1 ? '不到 1 分钟' : `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60), rm = m % 60;
  return rm ? `${h} 小时 ${rm} 分` : `${h} 小时`;
}

/** 首页统计格：数值 + 单位 */
export function durationParts(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s < 3600) return { v: s < 60 ? (s > 0 ? 1 : 0) : Math.round(s / 60), unit: s < 60 ? '分钟' : '分钟' };
  const h = s / 3600;
  return { v: h >= 10 ? Math.round(h) : Math.round(h * 10) / 10, unit: '小时' };
}

export function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

export function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fmtRelTime(ts) {
  if (!ts) return '—';
  const diff = Date.now() - ts;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 3600 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 24 * 3600 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  return fmtDate(ts);
}

export function bytesToSize(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 进度百分比（整数） */
export function pct(ratio) { return Math.round(clamp(Number(ratio) || 0, 0, 1) * 100); }

/* ---------- HTML 转义（仅在必须拼字符串时使用；数据优先 textContent） ---------- */
export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------- 颜色工具（自定义阅读主题对比度校验） ---------- */
export function hexToRgb(hex) {
  let h = String(hex || '').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return { r: 0, g: 0, b: 0 };
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

export function rgbToHex({ r, g, b }) {
  const to = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return '#' + to(r) + to(g) + to(b);
}

export function mixHex(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex({ r: A.r + (B.r - A.r) * t, g: A.g + (B.g - A.g) * t, b: A.b + (B.b - A.b) * t });
}

export function relLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG 对比度，范围 1–21 */
export function contrastRatio(a, b) {
  const l1 = relLuminance(a), l2 = relLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function isHexColor(s) { return /^#[0-9a-fA-F]{6}$/.test(String(s || '')); }

/* ---------- 安全 JSON ---------- */
export function safeJsonParse(text, fallback = null) {
  try { return JSON.parse(text); } catch { return fallback; }
}

/** 判断是否从 URL / 字符串中精确命中（搜索高亮用，纯逻辑） */
export function highlightParts(text, query) {
  // 返回 [{t, hit}] 片段，大小写不敏感，供界面用 textContent 拼装高亮
  const src = String(text == null ? '' : text);
  const q = String(query || '');
  if (!q) return [{ t: src, hit: false }];
  const lower = src.toLowerCase(), ql = q.toLowerCase();
  const parts = [];
  let i = 0;
  while (i < src.length) {
    const j = lower.indexOf(ql, i);
    if (j < 0) { parts.push({ t: src.slice(i), hit: false }); break; }
    if (j > i) parts.push({ t: src.slice(i, j), hit: false });
    parts.push({ t: src.slice(j, j + q.length), hit: true });
    i = j + q.length;
  }
  return parts;
}
