// epub.js — EPUB 2/3 解析：容器 → OPF → 元数据 / 封面 / 目录 / spine；
// XHTML 按白名单重建净化（不直接 innerHTML 原始内容），图片转为本书内部资源引用。
// 纯规则函数（resolveHref / classifyImageSrc / filterAttrs）可在 Node 中单测。

import { unzipSync, strFromU8 } from '../vendor/fflate.module.js';

const MAX_DATA_IMAGE_BYTES = 1024 * 1024;

/** 允许保留的标签白名单（4.4 安全红线） */
export const ALLOWED_TAGS = new Set([
  'p', 'div', 'span', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'ul', 'ol', 'li', 'em', 'strong', 'b', 'i', 'u', 's',
  'sub', 'sup', 'ruby', 'rt', 'rp', 'img', 'figure', 'figcaption',
  'table', 'thead', 'tbody', 'tr', 'td', 'th',
]);

/** 连同内容整体移除的危险 / 非正文标签 */
export const DROP_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button',
  'link', 'meta', 'svg', 'video', 'audio', 'canvas', 'noscript', 'template',
  'head', 'title', 'select', 'textarea', 'option', 'base', 'frame', 'frameset',
]);

const IMAGE_MIME_EXT = /\.(jpe?g|png|gif|webp|bmp)$/i;

export function dirOf(path) {
  const p = String(path || '').replace(/\\/g, '/');
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(0, i) : '';
}

/** 以 baseDir 为基准解析相对 href（去 #fragment 与 ?query，处理 ../ 与 ./，去掉开头的 /） */
export function resolveHref(baseDir, href) {
  let h = String(href || '').split('#')[0].split('?')[0].trim();
  try { h = decodeURIComponent(h); } catch { /* 保留原样 */ }
  h = h.replace(/\\/g, '/');
  const parts = h.startsWith('/') ? [] : String(baseDir || '').split('/').filter(Boolean);
  for (const seg of h.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

/** 图片地址分类：remote / data / local / other / empty（纯函数，单测覆盖远程图片判定） */
export function classifyImageSrc(src) {
  const s = String(src == null ? '' : src).trim();
  if (!s) return { type: 'empty' };
  if (/^(https?:)?\/\//i.test(s)) return { type: 'remote' };
  if (/^data:/i.test(s)) {
    return /^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(s) ? { type: 'data' } : { type: 'other' };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return { type: 'other' };
  return { type: 'local' };
}

/**
 * 属性白名单过滤（纯函数）：img 仅 src/alt/data-asset；td/th 仅 colspan/rowspan；
 * 其余标签的属性（id/class/style/dir/lang/on* 等）一律丢弃。
 */
export function filterAttrs(tag, attrs) {
  const t = String(tag || '').toLowerCase();
  const out = [];
  for (const a of attrs || []) {
    const n = String(a.name || '').toLowerCase();
    const v = a.value == null ? '' : String(a.value);
    if (t === 'img') {
      if (n === 'src' || n === 'alt' || n === 'data-asset') out.push({ name: n, value: v });
    } else if (t === 'td' || t === 'th') {
      if ((n === 'colspan' || n === 'rowspan') && /^\d{1,3}$/.test(v)) out.push({ name: n, value: v });
    }
  }
  return out;
}

/* ---------- DOM 辅助 ---------- */

function parseXml(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  let doc = new DOMParser().parseFromString(clean, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) {
    // 常见原因：未定义实体（&nbsp; 等），转义后重试一次
    const fixed = clean.replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');
    doc = new DOMParser().parseFromString(fixed, 'application/xml');
  }
  return doc;
}

function parseHtml(text) {
  const doc = new DOMParser().parseFromString(String(text || ''), 'text/html');
  return doc;
}

function localNameOf(el) {
  return String(el.localName || el.nodeName || '').split(':').pop().toLowerCase();
}

/** 按 localName 查找全部后代元素（忽略命名空间前缀差异） */
function findEls(root, local) {
  const out = [];
  const want = String(local).toLowerCase();
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    if (localNameOf(all[i]) === want) out.push(all[i]);
  }
  return out;
}

function firstText(root, local) {
  const el = findEls(root, local)[0];
  return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
}

function escAttr(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escText(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* ---------- 主入口 ---------- */

/**
 * 解析 EPUB 字节流。
 * @param {Uint8Array} u8
 * @param {{filename?:string}} opts
 * @returns {Promise<{title:string,author:string,publisher:string,year:string,chapters:Array,assets:Array,cover:Object|null}>}
 */
export async function parseEpub(u8, opts = {}) {
  let files;
  try {
    files = unzipSync(u8);
  } catch {
    throw new Error('ZIP 已损坏，无法解包');
  }
  const paths = Object.keys(files).filter((p) => !p.endsWith('/'));
  const hasContainer = paths.includes('META-INF/container.xml');
  let hasMime = false;
  if (paths.includes('mimetype')) {
    try { hasMime = strFromU8(files['mimetype']).trim().startsWith('application/epub+zip'); } catch { hasMime = false; }
  }
  if (!hasContainer && !hasMime) throw new Error('不是有效的 EPUB 文件');

  // DRM：encryption.xml 中存在加密方法 / 密文条目即拒绝导入
  if (files['META-INF/encryption.xml']) {
    let enc = '';
    try { enc = strFromU8(files['META-INF/encryption.xml']); } catch { enc = ''; }
    if (/EncryptionMethod|CipherData/i.test(enc)) throw new Error('这本书受 DRM 保护，无法导入');
  }

  // 大小写不敏感查找表（GitHub Pages 大小写敏感；压缩包内路径可能大小写不一）
  const lowerMap = new Map();
  for (const p of paths) lowerMap.set(p.toLowerCase(), p);
  const realPath = (p) => {
    const key = String(p || '').replace(/^\/+/, '');
    if (files[key]) return key;
    let dec = key;
    try { dec = decodeURIComponent(key); } catch { /* ignore */ }
    if (files[dec]) return dec;
    return lowerMap.get(dec.toLowerCase()) || null;
  };
  const readText = (p) => {
    const rp = realPath(p);
    if (!rp) return null;
    try { return strFromU8(files[rp]); } catch { return null; }
  };

  // 1) container.xml → OPF 路径
  let rootPath = '';
  const containerXml = readText('META-INF/container.xml');
  if (containerXml) {
    const cdoc = parseXml(containerXml);
    const rf = findEls(cdoc, 'rootfile')[0];
    if (rf) rootPath = rf.getAttribute('full-path') || '';
  }
  if (!rootPath || !realPath(rootPath)) {
    rootPath = paths.find((p) => p.toLowerCase().endsWith('.opf')) || '';
  }
  if (!rootPath) throw new Error('EPUB 缺少内容清单（OPF）');
  rootPath = realPath(rootPath);
  const opfDir = dirOf(rootPath);
  const opfText = readText(rootPath);
  if (!opfText) throw new Error('EPUB 内容清单无法读取');
  const opf = parseXml(opfText);

  // 2) 元数据
  const title = firstText(opf, 'title') || String(opts.filename || '').replace(/\.[^.]+$/, '').trim() || '未命名';
  const creators = findEls(opf, 'creator').map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const author = creators.length ? creators.join(' / ') : '佚名';
  const publisher = firstText(opf, 'publisher');
  const dateRaw = firstText(opf, 'date');
  const yearMatch = /\d{4}/.exec(dateRaw);
  const year = yearMatch ? yearMatch[0] : '';

  // 3) manifest
  const manifest = new Map();
  for (const item of findEls(opf, 'item')) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    if (!id || !href) continue;
    const path = realPath(resolveHref(opfDir, href));
    manifest.set(id, {
      id,
      href,
      path,
      mediaType: (item.getAttribute('media-type') || '').toLowerCase(),
      properties: (item.getAttribute('properties') || '').toLowerCase(),
    });
  }

  // 4) spine
  const spineEl = findEls(opf, 'spine')[0];
  const spineIdrefs = findEls(opf, 'itemref')
    .filter((el) => (el.getAttribute('linear') || '').toLowerCase() !== 'no')
    .map((el) => el.getAttribute('idref'))
    .filter(Boolean);
  const spine = spineIdrefs.map((id) => manifest.get(id)).filter((it) => it && it.path && realPath(it.path));
  if (!spine.length) throw new Error('EPUB 中没有可阅读的正文');

  // 5) 目录：优先 EPUB3 nav，否则 NCX
  let tocEntries = [];

  const navItem = [...manifest.values()].find((it) => it.properties.split(/\s+/).includes('nav') && it.path);
  if (navItem) {
    const navHtml = readText(navItem.path);
    if (navHtml) {
      const ndoc = parseHtml(navHtml);
      const navs = findEls(ndoc, 'nav');
      const tocNav = navs.find((n) => /toc/i.test(n.getAttribute('epub:type') || n.getAttribute('type') || '')) || navs[0];
      if (tocNav) {
        const base = dirOf(navItem.path);
        for (const a of findEls(tocNav, 'a')) {
          const href = a.getAttribute('href') || '';
          const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
          if (!label || !href) continue;
          const path = realPath(resolveHref(base, href));
          if (!path) continue;
          // 层级：统计祖先 ol 数量
          let depth = 0, cur = a.parentElement;
          while (cur && cur !== tocNav) {
            if (localNameOf(cur) === 'ol') depth++;
            cur = cur.parentElement;
          }
          tocEntries.push({ label, path, depth: Math.min(2, Math.max(0, depth - 1)) });
        }
      }
    }
  }

  if (!tocEntries.length) {
    const ncxItem = [...manifest.values()].find((it) => it.mediaType === 'application/x-dtbncx+xml' || /\.ncx$/i.test(it.href || '')) ||
      (spineEl && spineEl.getAttribute('toc') ? manifest.get(spineEl.getAttribute('toc')) : null);
    if (ncxItem && ncxItem.path) {
      const ncxXml = readText(ncxItem.path);
      if (ncxXml) {
        const ncx = parseXml(ncxXml);
        const base = dirOf(ncxItem.path);
        const walk = (parent, depth) => {
          for (const np of [...parent.children].filter((c) => localNameOf(c) === 'navpoint')) {
            const labelEl = findEls(np, 'text')[0];
            const label = labelEl ? (labelEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
            const src = (findEls(np, 'content')[0] || { getAttribute: () => '' }).getAttribute('src') || '';
            const path = src ? realPath(resolveHref(base, src)) : null;
            if (label && path) tocEntries.push({ label, path, depth });
            walk(np, Math.min(2, depth + 1));
          }
        };
        const navMap = findEls(ncx, 'navmap')[0];
        if (navMap) walk(navMap, 0);
      }
    }
  }

  const tocByPath = new Map();
  for (const e of tocEntries) {
    if (!tocByPath.has(e.path)) tocByPath.set(e.path, { label: e.label, depth: e.depth });
  }

  // 6) 封面：<meta name="cover"> 或 properties="cover-image"
  let coverItem = null;
  const metas = findEls(opf, 'meta');
  const coverMeta = metas.find((m) => (m.getAttribute('name') || '').toLowerCase() === 'cover');
  if (coverMeta && coverMeta.getAttribute('content')) coverItem = manifest.get(coverMeta.getAttribute('content')) || null;
  if (!coverItem) {
    coverItem = [...manifest.values()].find((it) => it.properties.split(/\s+/).includes('cover-image')) || null;
  }

  // 7) 正文净化 + 内嵌图片收集
  const images = new Map();       // 本书内部路径 → { mime, bytes }
  const lowerImageMap = new Map(); // 小写路径 → 原始路径，用于大小写兼容

  const makePlaceholder = (text) => `<span class="img-missing">${escText(text)}</span>`;

  function processImage(el, baseDir) {
    const src = (el.getAttribute('src') || el.getAttribute('xlink:href') || '').trim();
    const alt = el.getAttribute('alt') || '';
    const kind = classifyImageSrc(src);
    if (kind.type === 'empty') return makePlaceholder('图片缺失');
    if (kind.type === 'remote') return makePlaceholder('外链图片已略');
    if (kind.type === 'other') return makePlaceholder('图片已略');
    if (kind.type === 'data') {
      // data: 图片保留，但限制体积 ≤ 1MB
      const comma = src.indexOf(',');
      const approxBytes = comma >= 0 ? Math.floor((src.length - comma) * 0.75) : src.length;
      if (approxBytes > MAX_DATA_IMAGE_BYTES) return makePlaceholder('图片过大已略');
      return `<img src="${escAttr(src)}" alt="${escAttr(alt)}">`;
    }
    // 本地相对路径：按当前 XHTML 所在目录解析，从 ZIP 取出字节存入 assets
    const resolved = resolveHref(baseDir, src);
    const rp = realPath(resolved);
    if (!rp || !IMAGE_MIME_EXT.test(rp)) return makePlaceholder('图片缺失');
    const ext = (rp.match(/\.([^.]+)$/) || [])[1] || '';
    const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
    const mime = mimeMap[ext.toLowerCase()] || 'application/octet-stream';
    if (!images.has(rp)) images.set(rp, { mime, bytes: files[rp] });
    lowerImageMap.set(rp.toLowerCase(), rp);
    return `<img data-asset="${escAttr(rp)}" alt="${escAttr(alt)}">`;
  }

  /** 递归重建节点为安全 HTML 字符串 */
  function sanitizeNode(node, baseDir) {
    if (node.nodeType === 3) return escText(node.nodeValue);
    if (node.nodeType !== 1) return '';
    const tag = localNameOf(node);
    if (DROP_TAGS.has(tag)) return '';
    if (tag === 'a') {
      // a 标签只保留文字，不保留跳转
      let inner = '';
      for (const ch of node.childNodes) inner += sanitizeNode(ch, baseDir);
      return inner;
    }
    if (tag === 'img') return processImage(node, baseDir);
    if (tag === 'br') return '<br>';
    if (tag === 'hr') return '<hr>';

    let inner = '';
    for (const ch of node.childNodes) inner += sanitizeNode(ch, baseDir);

    if (!ALLOWED_TAGS.has(tag)) {
      // 未知标签（section/article/font/pre 等）：去壳保留子内容
      return inner;
    }
    const attrs = filterAttrs(tag, [...node.attributes].map((a) => ({ name: a.name, value: a.value })));
    // filterAttrs 对 img 的 src 是放行的；非 img 标签不会带 src
    let attrStr = '';
    for (const a of attrs) {
      if (a.name === 'data-asset') continue;
      attrStr += ` ${a.name}="${escAttr(a.value)}"`;
    }
    if (tag === 'img') return `<img${attrStr}>`; // img 分支已在上面处理，这里仅防御
    return `<${tag}${attrStr}>${inner}</${tag}>`;
  }

  function sanitizeDocument(htmlText, baseDir) {
    const doc = parseHtml(htmlText);
    const body = doc.body || doc.documentElement;
    if (!body) return { html: '', text: '' };
    let html = '';
    for (const ch of body.childNodes) html += sanitizeNode(ch, baseDir);
    const text = (body.textContent || '').replace(/\s+/g, '');
    return { html, text };
  }

  const chapters = [];
  let firstDocImage = null;
  let lastTocLabel = '';

  for (let i = 0; i < spine.length; i++) {
    const item = spine[i];
    const raw = readText(item.path);
    if (raw == null) continue;
    const baseDir = dirOf(item.path);
    const { html, text } = sanitizeDocument(raw, baseDir);
    const hasMedia = /<(img|table|hr|ruby)/i.test(html);
    if (!text && !hasMedia) continue;

    const toc = tocByPath.get(item.path);
    let chTitle = toc ? toc.label : '';
    if (!chTitle) {
      // 取本章第一个标题元素或正文首个短句
      const doc = parseHtml(raw);
      const h = doc.querySelector('h1,h2,h3,h4');
      if (h && (h.textContent || '').trim()) chTitle = h.textContent.trim().slice(0, 60);
    }
    if (!chTitle) chTitle = `第 ${chapters.length + 1} 章`;
    if (chTitle.length > 80) chTitle = chTitle.slice(0, 78) + '…';

    // 相邻章节若目录标题相同（目录只标到文件粒度），仍按文件独立成章，避免丢正文
    if (lastTocLabel === chTitle && !toc) chTitle = `${chTitle}（续）`;
    lastTocLabel = chTitle;

    chapters.push({
      title: chTitle,
      html,
      chars: Math.max(1, text.length),
      depth: toc ? toc.depth : 0,
    });

    if (!firstDocImage) {
      const m = /<img data-asset="([^"]+)"/.exec(html);
      if (m) firstDocImage = m[1];
    }
  }

  if (!chapters.length) throw new Error('EPUB 中没有可阅读的正文');

  // 8) 封面字节
  let cover = null;
  if (coverItem && coverItem.path && realPath(coverItem.path)) {
    const rp = realPath(coverItem.path);
    if (IMAGE_MIME_EXT.test(rp) && files[rp]) {
      const ext = (rp.match(/\.([^.]+)$/) || [])[1] || '';
      const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
      cover = { bytes: files[rp], mime: mimeMap[ext.toLowerCase()] || 'image/jpeg' };
    }
  }
  if (!cover && firstDocImage) {
    const rp = lowerImageMap.get(String(firstDocImage).toLowerCase());
    if (rp && images.has(rp)) {
      const it = images.get(rp);
      cover = { bytes: it.bytes, mime: it.mime };
    }
  }

  const assets = [];
  for (const [path, it] of images) assets.push({ path, mime: it.mime, bytes: it.bytes });

  return {
    title: title.slice(0, 60),
    author: author.slice(0, 40),
    publisher,
    year,
    chapters,
    assets,
    cover,
  };
}

/** 嗅探：是否像 EPUB（mimetype 或 META-INF/container.xml） */
export function looksLikeEpub(files) {
  if (!files) return false;
  if (files['META-INF/container.xml']) return true;
  try {
    return !!files['mimetype'] && strFromU8(files['mimetype']).trim().startsWith('application/epub+zip');
  } catch { return false; }
}
