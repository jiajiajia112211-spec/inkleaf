// reader.js — 阅读器：文字（分页 / 上下滚动）与漫画共用 HUD。
// 文字以「章」为分页单元（CSS 多列 + translateX），用逻辑定位器 {chapter, block, char} 记录与恢复位置，
// 不以页码恢复；进度按全书字数权重计算；无痕阅读只保存在内存，结束恢复原进度。

import {
  dbGet, dbPut, dbDel, dbGetAll, getAllByBook
} from './db.js';
import {
  uid, clamp, pct, fmtDateTime, yieldMain, debounce
} from './util.js';
import { toast, actionSheet, openSheet, closeSheet, isSheetOpen, el } from './ui.js';
import {
  S, saveSettings, saveSettingsDebounced, applyReaderTheme, readerThemeColors,
  renderStylePanel, renderSettingsPanel, syncMetaTheme, PAGE_MODES
} from './settings.js';
import { getSecurity, isPrivateUnlocked } from './privacy.js';
import { ComicViewer } from './comicview.js';
import { paragraphsOf, chapterText } from './txt.js';

let R = null;
let openToken = 0;

/* ---------- SVG 图标 ---------- */
const SVG_BACK = '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>';
const SVG_MORE = '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/></svg>';
const SVG_TOC = '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></svg>';
const SVG_BM = '<svg viewBox="0 0 24 24"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z"/></svg>';
const SVG_MOON = '<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5z"/></svg>';
const SVG_STYLE = '<svg viewBox="0 0 24 24"><path d="M4 18L8.6 6l4.6 12M5.6 14h6"/><path d="M15 18l2.3-6 2.3 6M15.7 16h3.2"/></svg>';
const SVG_SETTINGS = '<svg viewBox="0 0 24 24"><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/></svg>';
const SVG_CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
const FONT_STACKS = {
  system: 'var(--font-ui)',
  song: 'var(--font-serif)',
  kai: 'var(--font-kai)',
  yuan: 'var(--font-yuan)',
};

const BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'figure', 'table', 'hr', 'img']);

function pxVar(node, name) {
  try {
    const v = getComputedStyle(node || document.documentElement).getPropertyValue(name);
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  } catch { return 0; }
}

/* 直接量安全区：把 env() 写在普通 padding 上再用探针测量。
   原因：--st 等自定义属性写成 env(...) 时，部分 WebKit 版本 getComputedStyle 返回的是
   "env(safe-area-inset-top, 0px)" 字面量，parseFloat 得 NaN → 阅读器顶部/底部被灵动岛与 Home 横条压住。 */
let _insetProbe = null;
function safeInsets() {
  try {
    if (!_insetProbe || !_insetProbe.isConnected) {
      _insetProbe = document.createElement('div');
      _insetProbe.setAttribute('aria-hidden', 'true');
      _insetProbe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
        'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);';
      document.body.appendChild(_insetProbe);
    }
    const cs = getComputedStyle(_insetProbe);
    const px = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    return { st: px(cs.paddingTop), sr: px(cs.paddingRight), sb: px(cs.paddingBottom), sl: px(cs.paddingLeft) };
  } catch { return { st: 0, sr: 0, sb: 0, sl: 0 }; }
}

function safeCloneProgress(p) {
  if (!p) return null;
  return { locator: p.locator ? { ...p.locator } : null, ratio: p.ratio, updatedAt: p.updatedAt };
}

/* ============================================================
 * 入口：打开阅读器
 * ============================================================ */

/**
 * @param {string} bookId
 * @param {{locator?:object, fromStart?:boolean}} opts
 * @param {{openDetail?:Function, onOpen?:Function, onClose?:Function,
 *          statsStart?:Function, statsStop?:Function, statsSetIncognito?:Function}} ctx
 */
export async function openReader(bookId, opts = {}, ctx = {}) {
  if (R) await closeReader({ immediate: true, silent: true });
  const token = ++openToken;

  let book;
  try { book = await dbGet('books', bookId); }
  catch (err) { console.error('[墨页] 读取书籍失败', err); }
  if (!book) { toast('这本书已不在书架上'); return; }

  const isComic = book.format === 'comic';
  let content = null;
  let pagesCount = 0;
  try {
    content = await dbGet('contents', bookId);
    if (isComic) {
      if (content && content.pageCount) pagesCount = content.pageCount;
      else pagesCount = (await getAllByBook('pages', bookId)).length;
    }
  } catch (err) { console.error('[墨页] 读取书内容失败', err); }
  if (token !== openToken) return;

  if (!isComic && (!content || !content.chapters || !content.chapters.length)) {
    toast('这本书的正文数据缺失，请重新导入');
    return;
  }
  if (isComic && pagesCount <= 0) {
    toast('这本漫画的图片数据缺失，请重新导入');
    return;
  }

  const root = document.getElementById('reader');
  if (!root) return;
  root.className = '';
  root.innerHTML = '';
  root.classList.remove('hidden');
  const tabbar = document.getElementById('tabbar');
  if (tabbar) tabbar.classList.add('tab-hidden');
  const toastHost = document.getElementById('toast-host');
  if (toastHost) toastHost.classList.add('reader-open');

  applyReaderTheme(root, S.reader);

  const security = getSecurity();
  const incognitoStart = !!security.incognitoDefault;
  const savedProgress = safeCloneProgress(book.progress);
  const savedFinished = !!book.finished;

  R = {
    token, bookId, book, content, isComic, ctx, opts,
    root,
    isMobileFrame: true,
    chapters: isComic ? [] : content.chapters,
    totalChars: 0,
    prefix: [0],
    hudVisible: true,
    mode: isComic ? 'comic' : 'page',   // page | scroll | comic
    chapter: 0, page: 0, pages: 1,
    pageCount: isComic ? pagesCount : 0,
    blocks: [], blockStarts: [], textLens: [], pageW: 300,
    flow: null, viewport: null,
    scrollEl: null, scrollInner: null, scrollSections: new Map(), scrollBusy: false, scrollRaf: 0, scrollLocator: null,
    comic: null,
    els: {},
    bookmarks: [],
    assetUrls: {},
    finished: savedFinished,
    incognito: incognitoStart,
    incognitoEverOn: incognitoStart,
    incogRestore: incognitoStart ? { progress: savedProgress, finished: savedFinished, lastReadAt: book.lastReadAt || 0 } : null,
    saveTimer: null, saveChain: Promise.resolve(),
    resizeTimer: null, autoHideTimer: null, pageFlashTimer: null,
    ghosts: [], drag: null, fadeToken: 0,
    previewRatio: null,
    lastHudTap: 0,
    keyHandler: null, resizeHandler: null, visHandler: null,
  };

  if (!isComic) {
    R.totalChars = content.chapters.reduce((a, c) => a + (c.ch || c.chars || 0), 0) || 1;
    R.prefix = [0];
    for (const c of content.chapters) R.prefix.push(R.prefix[R.prefix.length - 1] + (c.chars || 1));
    R.totalChars = R.prefix[R.prefix.length - 1] || 1;
    try { R.bookmarks = (await dbGetAll('bookmarks')).filter((b) => b.bookId === bookId); }
    catch { R.bookmarks = []; }
    if (token !== openToken) return;
    if (content.kind === 'epub') {
      try {
        const assets = await getAllByBook('assets', bookId);
        for (const a of assets) {
          if (a && a.blob) R.assetUrls[a.path] = URL.createObjectURL(a.blob);
        }
      } catch (err) { console.warn('[墨页] 加载 EPUB 图片失败', err); }
      if (token !== openToken) return;
    }
  } else {
    try { R.bookmarks = (await dbGetAll('bookmarks')).filter((b) => b.bookId === bookId); }
    catch { R.bookmarks = []; }
  }

  buildBaseDom(root, R);

  // 阅读器自己的键盘 / 窗口尺寸 / 可见性监听
  R.keyHandler = (e) => onKeyDown(e);
  window.addEventListener('keydown', R.keyHandler);
  R.resizeHandler = debounce(() => {
    if (!R || R.token !== token || R.isComic) return;
    if (R.mode === 'page') {
      const loc = captureLocator();
      applyTextVars();
      renderChapterPage(loc.chapter, loc, { noFlash: true });
      updateHud();
    }
  }, 180);
  window.addEventListener('resize', R.resizeHandler);
  window.addEventListener('orientationchange', R.resizeHandler);
  R.visHandler = () => {
    if (!R || R.token !== token) return;
    if (document.visibilityState === 'hidden') {
      if (!R.incognito) flushSave();
      if (R.ctx && typeof R.ctx.statsSettle === 'function') R.ctx.statsSettle();
    }
  };
  document.addEventListener('visibilitychange', R.visHandler);

  if (typeof R.ctx.onOpen === 'function') { try { R.ctx.onOpen(); } catch (err) { console.warn(err); } }
  if (typeof R.ctx.statsStart === 'function') { try { R.ctx.statsStart(R.incognito); } catch (err) { console.warn(err); } }
  syncMetaTheme(readerThemeColors(S.reader).bg);
  applyReaderStyle();
  setHud(true);

  if (isComic) {
    await initComicReader(token);
  } else {
    initTextReader(token);
  }
  if (!R || R.token !== token) return;
  updateHud();
}

function buildBaseDom(root, r) {
  r.els.bright = el('<div class="r-bright"></div>');
  r.els.incogBar = el('<div class="r-incog-bar"></div>');
  root.appendChild(r.els.bright);
  root.appendChild(r.els.incogBar);

  // 顶栏
  const header = el('<header class="r-header"></header>');
  const back = el('<button type="button" class="r-ghost-btn" aria-label="返回书架"></button>');
  back.innerHTML = SVG_BACK;
  back.addEventListener('click', () => closeReader());
  const titleWrap = el('<div class="r-title-wrap"></div>');
  const title = el('<div class="r-title"></div>');
  const titleText = document.createElement('span');
  titleText.textContent = r.book.title || r.book.sourceName || '未命名';
  const pill = el('<span class="r-incognito-pill hidden">无痕</span>');
  title.appendChild(titleText); title.appendChild(pill);
  const sub = el('<div class="r-sub"></div>');
  sub.textContent = r.isComic ? `漫画 · ${r.book.author || '佚名'}` : (r.book.author || '佚名');
  titleWrap.appendChild(title); titleWrap.appendChild(sub);
  const more = el('<button type="button" class="r-ghost-btn" aria-label="更多"></button>');
  more.innerHTML = SVG_MORE;
  more.addEventListener('click', () => openMoreMenu());
  header.appendChild(back); header.appendChild(titleWrap); header.appendChild(more);
  root.appendChild(header);

  // 底栏 HUD
  const footer = el('<footer class="r-footer"></footer>');
  const prog = el('<div class="r-prog" role="slider" aria-label="阅读进度"></div>');
  prog.innerHTML = '<div class="r-prog-track"><div class="r-prog-fill"></div></div><div class="r-prog-thumb"></div><div class="r-prog-bubble"></div>';
  const meta = el('<div class="r-meta"></div>');
  const metaChapter = el('<span class="r-meta-chapter"></span>');
  const metaPage = el('<span class="r-meta-page"></span>');
  meta.appendChild(metaChapter); meta.appendChild(metaPage);
  const tools = el('<div class="r-tools"></div>');
  const mkTool = (key, svg, label, title, onClick, plain = true) => {
    const b = el(`<button type="button" class="r-tool${plain ? ' plain' : ''}" aria-label="${title}"></button>`);
    b.innerHTML = svg;
    const s = el('<span></span>'); s.textContent = label;
    b.appendChild(s);
    b.addEventListener('click', onClick);
    tools.appendChild(b);
    return b;
  };
  r.els.tocBtn = mkTool('toc', SVG_TOC, '目录', '目录', () => openToc());
  r.els.bmBtn = mkTool('bm', SVG_BM, '书签', '书签', () => toggleBookmark(), false);
  r.els.nightBtn = mkTool('night', SVG_MOON, '夜间', '夜间 / 日间切换', () => toggleNight(), false);
  r.els.styleBtn = mkTool('style', SVG_STYLE, '样式', '样式', () => openReaderPanel('style'));
  r.els.settingsBtn = mkTool('settings', SVG_SETTINGS, '设置', '设置', () => openReaderPanel('settings'));
  footer.appendChild(prog); footer.appendChild(meta); footer.appendChild(tools);
  root.appendChild(footer);

  r.els.header = header; r.els.footer = footer;
  r.els.prog = prog; r.els.progFill = prog.querySelector('.r-prog-fill');
  r.els.progThumb = prog.querySelector('.r-prog-thumb'); r.els.progBubble = prog.querySelector('.r-prog-bubble');
  r.els.metaChapter = metaChapter; r.els.metaPage = metaPage;
  r.els.pill = pill;
  r.els.titleText = titleText;
  bindProgressBar(r);

  if (r.isComic) {
    if (r.els.tocBtn) r.els.tocBtn.classList.add('hidden');
    if (r.els.bmBtn) r.els.bmBtn.classList.add('hidden');
  } else {
    r.els.tocBtn.classList.remove('hidden');
    r.els.bmBtn.classList.remove('hidden');
  }
}

/* ---------- 阅读器样式变量 ---------- */

function applyReaderStyle() {
  if (!R) return;
  const rs = S.reader;
  const root = R.root;
  applyReaderTheme(root, rs);
  root.style.setProperty('--r-fs', `${rs.fontSize}px`);
  root.style.setProperty('--r-lh', String(rs.lineHeight));
  root.style.setProperty('--r-indent', rs.indent ? '2em' : '0');
  root.style.setProperty('--r-align', rs.justify ? 'justify' : 'left');
  root.style.setProperty('--r-para-gap', `${rs.paraSpacing}em`);
  root.style.fontFamily = FONT_STACKS[rs.font] || FONT_STACKS.song;
  if (R.els.bright) R.els.bright.style.opacity = String(clamp(Number(rs.brightness) || 0, 0, 0.7));
  root.classList.toggle('incognito', !!R.incognito);
  if (R.els.pill) R.els.pill.classList.toggle('hidden', !R.incognito);
  // 页眉页脚文字显示
  if (R.viewport) {
    const head = R.viewport.querySelector('.r-head-text');
    const foot = R.viewport.querySelector('.r-foot-text');
    if (head) head.style.display = (rs.showHeader && R.mode === 'page') ? 'flex' : 'none';
    if (foot) foot.style.display = (rs.showFooter && R.mode === 'page') ? 'flex' : 'none';
  }
  if (R.isComic) {
    root.classList.remove('r-text-root');
  } else {
    root.classList.add('r-text-root');
  }
  // 书签按钮状态
  if (R.els.bmBtn) {
    const on = !R.isComic && isBookmarkedNow();
    R.els.bmBtn.classList.toggle('on', on);
    R.els.bmBtn.classList.toggle('plain', !on);
    R.els.bmBtn.style.opacity = R.incognito ? '.32' : '';
  }
  if (R.els.nightBtn) {
    R.els.nightBtn.classList.toggle('on', rs.theme === 'night' || rs.theme === 'black');
  }
}

/* ============================================================
 * HUD 显示 / 更新
 * ============================================================ */

function setHud(show) {
  if (!R) return;
  R.hudVisible = !!show;
  R.root.classList.toggle('hud-off', !show);
  if (R.autoHideTimer && !show) { clearTimeout(R.autoHideTimer); R.autoHideTimer = null; }
}

function toggleHud() {
  if (!R) return;
  setHud(!R.hudVisible);
}

function autoHideHud(ms = 1200) {
  if (!R) return;
  if (R.autoHideTimer) clearTimeout(R.autoHideTimer);
  R.autoHideTimer = setTimeout(() => {
    R.autoHideTimer = null;
    if (R && R.hudVisible) setHud(false);
  }, ms);
}

function currentRatio() {
  if (!R) return 0;
  if (R.isComic) {
    const v = R.comic && R.comic.viewer;
    const total = R.comic ? R.comic.count : 1;
    const page = v ? v.current : 0;
    return clamp((page + 1) / Math.max(1, total), 0, 1);
  }
  if (R.mode === 'page') return ratioFromLocator(captureLocator());
  return ratioFromLocator(captureScrollLocator());
}

function updateHud() {
  if (!R) return;
  const ratio = currentRatio();
  const rs = S.reader;
  // 进度条
  if (R.els.progFill) R.els.progFill.style.width = `${(ratio * 100).toFixed(2)}%`;
  if (R.els.progThumb) R.els.progThumb.style.left = `${(ratio * 100).toFixed(2)}%`;
  if (!R.els.prog.classList.contains('dragging')) {
    R.els.prog.setAttribute('aria-valuenow', String(pct(ratio)));
  }
  if (R.isComic) {
    const v = R.comic && R.comic.viewer;
    const total = R.comic ? R.comic.count : 0;
    const page = v ? v.current : 0;
    R.els.metaChapter.textContent = '漫画';
    R.els.metaPage.textContent = `第 ${page + 1} / ${total} 页`;
  } else if (R.mode === 'page') {
    const chTitle = (R.chapters[R.chapter] && R.chapters[R.chapter].title) || '';
    R.els.metaChapter.textContent = chTitle;
    R.els.metaPage.textContent = `第 ${R.page + 1}/${R.pages} 页 · 第 ${R.chapter + 1}/${R.chapters.length} 章`;
    if (R.viewport) {
      const hc = R.viewport.querySelector('.r-head-chapter');
      const fb = R.viewport.querySelector('.r-foot-book');
      const fp = R.viewport.querySelector('.r-foot-page');
      if (hc) hc.textContent = chTitle;
      if (fb) fb.textContent = R.book.title || '';
      if (fp) fp.textContent = `第 ${R.page + 1}/${R.pages} 页 · ${pct(ratio)}%`;
      const head = R.viewport.querySelector('.r-head-text');
      const foot = R.viewport.querySelector('.r-foot-text');
      if (head) head.style.display = (rs.showHeader && R.mode === 'page') ? 'flex' : 'none';
      if (foot) foot.style.display = (rs.showFooter && R.mode === 'page') ? 'flex' : 'none';
    }
  } else {
    const chTitle = (R.chapters[R.chapter] && R.chapters[R.chapter].title) || '';
    R.els.metaChapter.textContent = chTitle;
    R.els.metaPage.textContent = `${pct(ratio)}% · 第 ${R.chapter + 1}/${R.chapters.length} 章`;
  }
  // 书签状态
  if (R.els.bmBtn && !R.isComic) {
    const on = isBookmarkedNow();
    R.els.bmBtn.classList.toggle('on', on);
    R.els.bmBtn.classList.toggle('plain', !on);
  }
}

function flashPage(text) {
  if (!R) return;
  const root = R.root;
  let pf = root.querySelector('.r-pageflash');
  if (!pf) {
    pf = el('<div class="r-pageflash"></div>');
    root.appendChild(pf);
  }
  pf.textContent = text;
  pf.classList.add('show');
  if (R.pageFlashTimer) clearTimeout(R.pageFlashTimer);
  R.pageFlashTimer = setTimeout(() => { pf.classList.remove('show'); R.pageFlashTimer = null; }, 900);
}

/* ---------- 进度条拖动 ---------- */

function bubbleTextForRatio(ratio) {
  if (!R) return '';
  if (R.isComic) {
    const total = R.comic ? R.comic.count : 0;
    const page = Math.round(clamp(ratio, 0, 1) * Math.max(0, total - 1));
    return `第 ${page + 1} 页 · ${pct(ratio)}%`;
  }
  const total = R.totalChars || 1;
  const target = ratio * total;
  let ch = 0;
  for (let i = 0; i < R.chapters.length; i++) {
    if (R.prefix[i] <= target) ch = i; else break;
  }
  return `第 ${ch + 1} 章 · ${pct(ratio)}%`;
}

function bindProgressBar(r) {
  const bar = r.els.prog;
  let drag = null;
  const ratioAt = (clientX) => {
    const rect = bar.getBoundingClientRect();
    return clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  };
  const paint = (ratio) => {
    r.els.progFill.style.width = `${(ratio * 100).toFixed(2)}%`;
    r.els.progThumb.style.left = `${(ratio * 100).toFixed(2)}%`;
    r.els.progBubble.style.left = `${(ratio * 100).toFixed(2)}%`;
    r.els.progBubble.textContent = bubbleTextForRatio(ratio);
  };
  bar.addEventListener('pointerdown', (e) => {
    if (!R || r !== R) return;
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    try { bar.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    drag = { id: e.pointerId };
    R.previewRatio = ratioAt(e.clientX);
    bar.classList.add('dragging');
    paint(R.previewRatio);
  });
  bar.addEventListener('pointermove', (e) => {
    if (!drag || !R || drag.id !== e.pointerId) return;
    R.previewRatio = ratioAt(e.clientX);
    paint(R.previewRatio);
  });
  const finish = (commit, e) => {
    if (!drag) return;
    drag = null;
    bar.classList.remove('dragging');
    if (!R) return;
    const target = R.previewRatio != null ? R.previewRatio : ratioAt(e.clientX);
    R.previewRatio = null;
    if (commit) {
      jumpToRatio(target);
      autoHideHud(1200);
    } else updateHud();
  };
  bar.addEventListener('pointerup', (e) => finish(true, e));
  bar.addEventListener('pointercancel', (e) => finish(false, e));
}

/* ---------- 更多菜单 ---------- */

async function openMoreMenu() {
  if (!R) return;
  const items = [
    { label: '书籍详情', onPick: () => 'detail' },
    { label: R.incognito ? '关闭无痕阅读' : '开启无痕阅读', sub: R.incognito ? '恢复正常记录进度、书签与统计' : '本次阅读不写进度、书签与统计', onPick: () => 'incog' },
  ];
  if (R.isComic) {
    items.push({ label: S.reader.comic.doublePage ? '关闭漫画双页' : '开启漫画双页', sub: '仅横屏且屏宽大于 700px 时生效', onPick: () => 'double' });
  }
  const pick = await actionSheet({ title: R.book.title || '阅读', items });
  if (!R || !pick) return;
  if (pick === 'detail') {
    const id = R.bookId;
    const cb = R.ctx && R.ctx.openDetail;
    await closeReader();
    if (typeof cb === 'function') cb(id);
  } else if (pick === 'incog') {
    setIncognito(!R.incognito);
  } else if (pick === 'double') {
    S.reader.comic.doublePage = !S.reader.comic.doublePage;
    saveSettingsDebounced();
    if (R.isComic && R.comic && R.comic.viewer) {
      const v = R.comic.viewer;
      v.goTo(v.current, { reset: true });
    }
    updateHud();
    toast(S.reader.comic.doublePage ? '漫画双页已开启' : '漫画双页已关闭');
  }
}

function setIncognito(on) {
  if (!R || R.incognito === on) return;
  if (on) {
    // 开启前先落盘当前进度，并记住它，退出时还原
    if (!R.incognito) {
      R.incogRestore = {
        progress: safeCloneProgress(R.book.progress),
        finished: R.book.finished,
        lastReadAt: R.book.lastReadAt || 0,
      };
    }
    R.incognitoEverOn = true;
    R.incognito = true;
    if (R.saveTimer) { clearTimeout(R.saveTimer); R.saveTimer = null; }
    toast('无痕阅读已开启：本次不记录进度、书签与统计');
  } else {
    R.incognito = false;
    R.incogRestore = null;
    toast('无痕阅读已关闭');
  }
  if (R.ctx && typeof R.ctx.statsSetIncognito === 'function') {
    try { R.ctx.statsSetIncognito(R.incognito); } catch { /* ignore */ }
  }
  applyReaderStyle();
  scheduleSave();
}

/* ---------- 夜间切换 ---------- */

function toggleNight() {
  if (!R) return;
  const rs = S.reader;
  if (rs.theme === 'night' || rs.theme === 'black') {
    rs.theme = rs.lastLightTheme || 'paper';
  } else {
    rs.lastLightTheme = rs.theme;
    rs.theme = 'night';
  }
  const loc = R.isComic ? null : (R.mode === 'scroll' ? captureScrollLocator() : captureLocator());
  applyReaderStyle();
  syncMetaTheme(readerThemeColors(rs).bg);
  if (!R.isComic) relayoutTextWithLocator(loc);
  else if (R.comic && R.comic.viewer) {
    const v = R.comic.viewer;
    v.goTo(v.current, { reset: false, silent: true });
  }
  if (R.sheetEl) applyReaderTheme(R.sheetEl, rs);
  saveSettingsDebounced();
  updateHud();
}

/* ---------- 阅读面板（样式 / 设置） ---------- */

function openReaderPanel(kind) {
  if (!R) return;
  if (isSheetOpen()) closeSheet(true);
  const sheet = openSheet({
    title: kind === 'style' ? '样式' : '设置',
    className: 'r-sheet',
    content: document.createElement('div'),
    onClose: () => {
      if (!R) return;
      R.sheetEl = null;
      saveSettings();
      applyReaderStyle();
      updateHud();
    },
  });
  R.sheetEl = sheet.sheet;
  applyReaderTheme(sheet.sheet, S.reader);
  const onChange = () => {
    if (!R) return;
    const loc = R.isComic ? null : (R.mode === 'scroll' ? captureScrollLocator() : captureLocator());
    applyReaderStyle();
    applyReaderTheme(R.root, S.reader);
    applyReaderTheme(sheet.sheet, S.reader);
    syncMetaTheme(readerThemeColors(S.reader).bg);
    if (!R.isComic) relayoutTextWithLocator(loc);
    else if (R.comic && R.comic.viewer) {
      const v = R.comic.viewer;
      v.goTo(v.current, { reset: true, silent: true });
    }
    saveSettingsDebounced();
    updateHud();
  };
  if (kind === 'style') renderStylePanel(sheet.body, { isComic: R.isComic, onChange });
  else renderSettingsPanel(sheet.body, { isComic: R.isComic, onChange });
}

/* ============================================================
 * 文字阅读：章节渲染 / 分页 / 定位器
 * ============================================================ */

function initTextReader(token) {
  if (!R || R.token !== token) return;
  const chapterCount = R.chapters.length;
  let startLoc = { chapter: 0, block: 0, char: 0 };
  let pageRatio = null;
  const opts = R.opts || {};
  const saved = opts.locator || (R.book.progress && R.book.progress.locator) || null;
  const savedRatio = R.book.progress && Number.isFinite(R.book.progress.ratio) ? clamp(R.book.progress.ratio, 0, 1) : 0;

  if (opts.fromStart || (S.app.openAt === 'start' && !opts.locator)) {
    startLoc = { chapter: 0, block: 0, char: 0 };
  } else if (saved && Number.isFinite(saved.chapter)) {
    startLoc = {
      chapter: clamp(Math.round(saved.chapter), 0, chapterCount - 1),
      block: Math.max(0, Math.round(saved.block || 0)),
      char: Math.max(0, Math.round(saved.char || 0)),
    };
  } else if (savedRatio > 0) {
    const total = R.totalChars || 1;
    const target = savedRatio * total;
    let ch = 0;
    for (let i = 0; i < chapterCount; i++) { if (R.prefix[i] <= target) ch = i; else break; }
    const chLen = Math.max(1, R.chapters[ch].chars || 1);
    pageRatio = clamp((target - R.prefix[ch]) / chLen, 0, 1);
    startLoc = { chapter: ch, block: 0, char: 0 };
  }

  if (S.reader.pageMode === 'scroll') {
    buildScrollDom();
    rebuildScroll(startLoc, { pageRatio });
  } else {
    buildPaginatedDom();
    applyTextVars();
    renderChapterPage(startLoc.chapter, startLoc, { pageRatio });
  }
  updateHud();
}

/** 设置分页 CSS 变量并返回几何参数 */
function applyTextVars() {
  if (!R || !R.viewport) return null;
  const root = R.root;
  const appW = root.clientWidth || window.innerWidth;
  const appH = root.clientHeight || window.innerHeight;
  const { st, sb, sl, sr } = safeInsets();
  const rs = S.reader;
  const margin = clamp(Number(rs.margin) || 24, 12, 48);
  const effW = Math.min(appW, 700);
  const baseX = (appW - effW) / 2;
  const colW = Math.max(80, effW - 2 * margin - sl - sr);
  const gap = 2 * margin;
  const pageW = colW + gap;
  const topPad = st + (rs.showHeader ? 32 : 14);
  const bottomPad = sb + (rs.showFooter ? 32 : 14);
  const flowH = Math.max(120, appH - topPad - bottomPad);
  const flowL = baseX + margin + sl;
  const vp = R.viewport;
  vp.style.setProperty('--flow-t', `${topPad}px`);
  vp.style.setProperty('--flow-l', `${flowL}px`);
  vp.style.setProperty('--col-w', `${colW}px`);
  vp.style.setProperty('--flow-h', `${flowH}px`);
  vp.style.setProperty('--gap', `${gap}px`);
  vp.style.setProperty('--st', `${st}px`);
  vp.style.setProperty('--sb', `${sb}px`);
  R.pageW = pageW;
  return { colW, gap, pageW, flowH, topPad, bottomPad, flowL, appW, appH };
}

function buildPaginatedDom() {
  if (!R) return;
  teardownTextBodies();
  const vp = el('<div class="r-viewport"></div>');
  vp.innerHTML = '<div class="r-head-text"><span class="r-head-chapter"></span></div><div class="r-flow"></div><div class="r-foot-text"><span class="r-foot-book"></span><span class="r-foot-page"></span></div>';
  R.root.insertBefore(vp, R.els.header);
  R.viewport = vp;
  R.flow = vp.querySelector('.r-flow');
  R.mode = 'page';
  bindTextGestures(vp);
}

function teardownTextBodies() {
  if (!R) return;
  removeGhosts();
  if (R.drag) { R.drag = null; }
  if (R.viewport) {
    if (R.viewport._gestureCleanup) { try { R.viewport._gestureCleanup(); } catch { /* ignore */ } }
    R.viewport.remove();
    R.viewport = null; R.flow = null;
  }
  if (R.scrollEl) {
    if (R.scrollEl._tapCleanup) { try { R.scrollEl._tapCleanup(); } catch { /* ignore */ } }
    R.scrollEl.remove();
  }
  R.scrollEl = null; R.scrollInner = null; R.scrollSections = new Map();
  if (R.scrollRaf) { cancelAnimationFrame(R.scrollRaf); R.scrollRaf = 0; }
}

function removeGhosts() {
  if (!R) return;
  for (const g of R.ghosts) { try { g.remove(); } catch { /* ignore */ } }
  R.ghosts = [];
}

/** 构建某章正文块（分页与滚动共用，保证 block 索引一致） */
function renderChapterBlocks(chIndex) {
  const chEl = el('<section class="ch"></section>');
  const blocks = [];
  if (R.content.kind === 'txt') {
    const title = (R.chapters[chIndex] && R.chapters[chIndex].title) || '';
    if (title) {
      const h = document.createElement('h1');
      h.textContent = title;
      chEl.appendChild(h);
    }
    const text = chapterText(R.content, chIndex);
    const paras = paragraphsOf(text);
    for (const line of paras) {
      const p = document.createElement('p');
      if (line === '') { p.className = 'blank'; p.textContent = '\u00A0'; }
      else p.textContent = line;
      chEl.appendChild(p);
    }
  } else {
    // EPUB：content.html 已由 epub.js 按白名单净化
    const tmp = document.createElement('div');
    tmp.innerHTML = R.chapters[chIndex].html || '';
    let inlineBuf = null;
    const flushInline = () => {
      if (!inlineBuf) return;
      const hasContent = inlineBuf.textContent.trim().length > 0 || inlineBuf.querySelector('img,ruby');
      if (hasContent) {
        const p = document.createElement('p');
        while (inlineBuf.firstChild) p.appendChild(inlineBuf.firstChild);
        chEl.appendChild(p);
      }
      inlineBuf = null;
    };
    for (const node of [...tmp.childNodes]) {
      if (node.nodeType === 3) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        if (!inlineBuf) inlineBuf = document.createElement('p');
        inlineBuf.appendChild(document.createTextNode(node.nodeValue));
      } else if (node.nodeType === 1) {
        const tag = node.tagName.toLowerCase();
        if (BLOCK_TAGS.has(tag)) {
          flushInline();
          chEl.appendChild(node);
        } else {
          if (!inlineBuf) inlineBuf = document.createElement('p');
          inlineBuf.appendChild(node);
        }
      }
    }
    flushInline();
    // 目录标题不在正文内时补一个标题
    const firstEl = chEl.firstElementChild;
    if (!firstEl || !/^h[1-3]$/i.test(firstEl.tagName)) {
      const title = (R.chapters[chIndex] && R.chapters[chIndex].title) || '';
      if (title) {
        const h = document.createElement('h2');
        h.textContent = title;
        chEl.insertBefore(h, chEl.firstChild);
      }
    }
    // 修正图片：本地资源换为 blob URL；缺失则替换占位
    for (const img of [...chEl.querySelectorAll('img')]) {
      const asset = img.getAttribute('data-asset');
      if (asset != null) {
        img.removeAttribute('data-asset');
        const url = R.assetUrls[asset];
        if (url) img.src = url;
        else {
          const ph = el('<span class="img-missing"></span>');
          ph.textContent = '图片缺失';
          img.replaceWith(ph);
        }
      }
    }
    for (const br of [...chEl.querySelectorAll(':scope > br')]) br.remove();
  }
  for (const child of [...chEl.children]) blocks.push(child);
  return { el: chEl, blocks };
}

function blockLen(b) { return (b.textContent || '').length; }

function measureBlockStarts(blocks) {
  const starts = [];
  let sum = 0;
  for (const b of blocks) { starts.push(sum); sum += blockLen(b); }
  return { starts, total: sum };
}

/* ---------- 分页 ---------- */

function renderChapterPage(chIndex, locator, opts = {}) {
  if (!R || !R.flow) return;
  chIndex = clamp(chIndex, 0, R.chapters.length - 1);
  const wasPage = R.page;
  R.chapter = chIndex;
  R.page = 0;
  R.pages = 1;
  removeGhosts();
  const { el: chEl, blocks } = renderChapterBlocks(chIndex);
  R.blocks = blocks;
  const { starts, total } = measureBlockStarts(blocks);
  R.blockStarts = starts; R.textLens = blocks.map(blockLen);
  const flow = R.flow;
  flow.classList.add('no-anim');
  flow.style.opacity = '';
  flow.style.removeProperty('--tx');
  flow.innerHTML = '';
  flow.appendChild(chEl);
  flow.style.setProperty('--tx', '0px');
  void flow.offsetWidth;

  const pars = applyTextVars();
  const pageW = R.pageW || (pars ? pars.pageW : 300);
  // 计算总页数
  void flow.offsetWidth;
  const sw = flow.scrollWidth || 0;
  let pages = 1;
  if (pars) pages = Math.max(1, Math.round((sw + pars.gap) / pageW));
  R.pages = pages;

  // 目标页
  let targetPage = 0;
  if (opts && opts.toLastPage) {
    targetPage = pages - 1;
  } else if (opts && opts.pageRatio != null) {
    targetPage = clamp(Math.round(opts.pageRatio * (pages - 1)), 0, pages - 1);
  } else if (locator && locator.chapter === chIndex) {
    targetPage = pageFromLocator(locator);
  } else if (locator && locator.chapter < chIndex) {
    targetPage = 0;
  }
  R.page = clamp(targetPage, 0, pages - 1);
  flow.style.setProperty('--tx', `${-R.page * pageW}px`);
  void flow.offsetWidth;
  flow.classList.remove('no-anim');

  // EPUB 图片加载后重新分页（保持位置）
  const imgs = [...chEl.querySelectorAll('img')];
  let pendingImgs = 0;
  let reloadScheduled = false;
  const afterImg = () => {
    if (reloadScheduled || !R) return;
    reloadScheduled = true;
    setTimeout(() => {
      if (!R || R.mode !== 'page' || R.chapter !== chIndex) return;
      const loc = captureLocator();
      renderChapterPage(chIndex, loc, { noFlash: true });
      updateHud();
      scheduleSave();
    }, 60);
  };
  for (const img of imgs) {
    if (!img.complete) {
      pendingImgs++;
      img.addEventListener('load', afterImg, { once: true });
      img.addEventListener('error', afterImg, { once: true });
    }
  }
  void pendingImgs;

  if (!opts.noFlash && (wasPage !== R.page || opts.flash)) {
    // 章节切换时的页脚浮字由调用方控制
  }
  R.bookmarks = R.bookmarks || [];
}

function pageFromRect(rect) {
  if (!R || !R.flow) return 0;
  const fr = R.flow.getBoundingClientRect();
  const pageW = R.pageW || 1;
  return clamp(Math.round((rect.left - fr.left) / pageW), 0, Math.max(0, R.pages - 1));
}

function pageOfBlockRaw(block) {
  let r = null;
  try {
    const rects = block.getClientRects ? block.getClientRects() : null;
    if (rects && rects.length) r = rects[0];
    else r = block.getBoundingClientRect();
  } catch { return 0; }
  if (!r) return 0;
  return pageFromRect(r);
}

function pageOfBlock(block) {
  if (!block) return 0;
  const len = blockLen(block);
  if (len > 0) {
    const p = pageOfChar(block, 0);
    if (p != null) return p;
  }
  return pageOfBlockRaw(block);
}

function findCharRect(block, char) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let remain = Math.max(0, char);
  let node = null, offset = 0, lastNode = null;
  let n;
  while ((n = walker.nextNode())) {
    const l = n.nodeValue.length;
    if (l === 0) continue;
    lastNode = n;
    if (remain < l) { node = n; offset = remain; break; }
    remain -= l;
  }
  if (!node) {
    if (!lastNode) return null;
    node = lastNode;
    offset = lastNode.nodeValue.length - 1;
  }
  try {
    const range = document.createRange();
    range.setStart(node, Math.min(offset, node.nodeValue.length));
    range.setEnd(node, Math.min(offset + 1, node.nodeValue.length));
    const rects = range.getClientRects();
    if (rects && rects.length) return rects[0];
    const r = range.getBoundingClientRect();
    if (r && (r.width || r.height)) return r;
    // 折叠范围没有矩形时再用开始位置尝试
    const r2 = document.createRange();
    r2.setStart(node, Math.min(offset, node.nodeValue.length));
    r2.collapse(true);
    const rr = r2.getClientRects();
    return (rr && rr.length) ? rr[0] : r2.getBoundingClientRect();
  } catch { return null; }
}

function pageOfChar(block, char) {
  if (!block) return 0;
  const len = blockLen(block);
  if (len <= 0) return pageOfBlockRaw(block);
  char = clamp(Math.round(char), 0, len - 1);
  const rect = findCharRect(block, char);
  if (!rect || (!rect.width && !rect.height && !rect.left)) return pageOfBlockRaw(block);
  return pageFromRect(rect);
}

/** 当前分页页 → 逻辑定位器 {chapter, block, char} */
function locatorFromPage(page) {
  const blocks = R.blocks || [];
  if (!blocks.length) return { chapter: R.chapter, block: 0, char: 0 };
  page = clamp(page, 0, R.pages - 1);
  let best = 0;
  for (let b = 0; b < blocks.length; b++) {
    const s = pageOfBlock(blocks[b]);
    if (s > page) break;
    best = b;
  }
  // 优先找从本页开始的第一个块
  for (let b = 0; b < blocks.length; b++) {
    const pS = pageOfBlock(blocks[b]);
    if (pS > page) break;
    const len = R.textLens[b] || 0;
    const pE = len > 0 ? pageOfChar(blocks[b], len - 1) : pS;
    if (page >= pS && page <= pE) {
      if (pS === page) return { chapter: R.chapter, block: b, char: 0 };
      if (len > 1) {
        // 二分查找本页第一个字符
        let lo = 1, hi = len - 1, ans = len - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (pageOfChar(blocks[b], mid) >= page) { ans = mid; hi = mid - 1; }
          else lo = mid + 1;
        }
        return { chapter: R.chapter, block: b, char: ans };
      }
      return { chapter: R.chapter, block: b, char: 0 };
    }
  }
  return { chapter: R.chapter, block: best, char: 0 };
}

function pageFromLocator(loc) {
  if (!loc || loc.chapter !== R.chapter) return 0;
  const blocks = R.blocks || [];
  if (!blocks.length) return 0;
  const b = clamp(Math.round(loc.block || 0), 0, blocks.length - 1);
  let p = pageOfBlock(blocks[b]);
  const char = Math.max(0, Math.round(loc.char || 0));
  if (char > 0) {
    const len = R.textLens[b] || 0;
    if (len > 0) p = pageOfChar(blocks[b], Math.min(char, len - 1));
  }
  return clamp(p, 0, Math.max(0, R.pages - 1));
}

function captureLocator() {
  if (!R) return { chapter: 0, block: 0, char: 0 };
  if (R.isComic) {
    const v = R.comic && R.comic.viewer;
    return { page: v ? v.current : 0 };
  }
  if (R.mode === 'scroll') return captureScrollLocator();
  return locatorFromPage(R.page);
}

function ratioFromLocator(loc) {
  if (!R) return 0;
  if (R.isComic) return clamp((((loc && loc.page) || 0) + 1) / Math.max(1, R.comic ? R.comic.count : 1), 0, 1);
  const total = R.totalChars || 1;
  const ch = clamp(loc.chapter || 0, 0, R.chapters.length - 1);
  let within = 0;
  if (R.mode === 'page') {
    const b = clamp(loc.block || 0, 0, Math.max(0, (R.blockStarts.length || 1) - 1));
    within = (R.blockStarts[b] || 0) + Math.max(0, loc.char || 0);
  } else {
    // 滚动模式：若目标块在当前已渲染区域，用真实块偏移；否则按字符比例估算
    if (loc.chapter === R.chapter && R.blockStarts && R.blockStarts.length) {
      const b = clamp(loc.block || 0, 0, R.blockStarts.length - 1);
      within = (R.blockStarts[b] || 0) + Math.max(0, loc.char || 0);
    } else {
      within = 0;
    }
  }
  return clamp((R.prefix[ch] + within) / total, 0, 1);
}

/* ---------- 翻页 ---------- */

function setPage(p, opts = {}) {
  if (!R || !R.flow) return;
  p = clamp(p, 0, R.pages - 1);
  const old = R.page;
  if (p === old && !opts.force) { updateHud(); return; }
  const pageW = R.pageW;
  const targetTx = -p * pageW;
  const mode = S.reader.pageMode;
  const flow = R.flow;
  const animate = opts.animate !== false;
  const dir = p > old ? 1 : -1;

  if (!animate || mode === 'slide' || mode === 'scroll') {
    flow.style.setProperty('--tx', `${targetTx}px`);
    R.page = p;
  } else if (mode === 'fade') {
    const tk = ++R.fadeToken;
    flow.style.opacity = '0';
    setTimeout(() => {
      if (!R || R.token == null || tk !== R.fadeToken || !R.flow) return;
      flow.classList.add('no-anim');
      flow.style.setProperty('--tx', `${targetTx}px`);
      R.page = p;
      void flow.offsetWidth;
      flow.classList.remove('no-anim');
      flow.style.opacity = '1';
      updateHud();
      scheduleSave();
      if (opts.flash) flashPage(pageFlashLabel());
    }, 150);
    return;
  } else if (mode === 'cover' && animate) {
    // 覆盖：旧页停留，新页从侧边滑入盖住旧页
    const oldTx = -old * pageW;
    const ghost = flow.cloneNode(true);
    ghost.classList.add('cover-ghost');
    ghost.style.cssText = `position:absolute;top:var(--flow-t,0);left:var(--flow-l,24px);width:var(--col-w,300px);height:var(--flow-h,500px);margin:0;background:var(--r-bg);transform:translateX(${oldTx}px);transition:none;z-index:1;pointer-events:none;`;
    ghost.removeAttribute('class');
    ghost.className = 'r-flow cover-ghost no-anim';
    R.viewport.insertBefore(ghost, flow);
    R.ghosts.push(ghost);
    flow.style.zIndex = '2';
    flow.classList.add('no-anim');
    flow.style.setProperty('--tx', `${targetTx + dir * pageW}px`);
    void flow.offsetWidth;
    flow.classList.remove('no-anim');
    flow.style.setProperty('--tx', `${targetTx}px`);
    R.page = p;
    const g = ghost;
    setTimeout(() => {
      try { g.remove(); } catch { /* ignore */ }
      if (R && R.ghosts) R.ghosts = R.ghosts.filter((x) => x !== g);
      if (R && R.flow) R.flow.style.zIndex = '';
    }, 300);
  } else {
    flow.style.setProperty('--tx', `${targetTx}px`);
    R.page = p;
  }
  updateHud();
  scheduleSave();
  if (opts.flash) flashPage(pageFlashLabel());
}

function pageFlashLabel() {
  if (!R) return '';
  if (R.isComic) return `第 ${(R.comic && R.comic.viewer ? R.comic.viewer.current : 0) + 1}/${R.comic ? R.comic.count : 0} 页`;
  return `第 ${R.page + 1}/${R.pages} 页`;
}

function bounce(dir) {
  if (!R || !R.viewport) return;
  const cls = dir < 0 ? 'bounce-left' : 'bounce-right';
  R.viewport.classList.remove('bounce-left', 'bounce-right');
  void R.viewport.offsetWidth;
  R.viewport.classList.add(cls);
  setTimeout(() => { if (R && R.viewport) R.viewport.classList.remove(cls); }, 220);
}

function goChapterPage(ch, locator, opts = {}) {
  if (!R) return;
  if (ch < 0) { bounce(-1); return; }
  if (ch >= R.chapters.length) {
    if (!R.finished) {
      R.finished = true;
      updateHud();
      scheduleSave(true);
      toast('已读完 · 在书架里可以看到标记');
    }
    bounce(1);
    return;
  }
  renderChapterPage(ch, locator, opts);
  updateHud();
  scheduleSave();
  if (opts.flash) flashPage(pageFlashLabel());
}

function nextPage() {
  if (!R) return;
  if (R.mode === 'scroll') { nextChapterScroll(); return; }
  if (R.page < R.pages - 1) setPage(R.page + 1, { flash: true });
  else if (R.chapter < R.chapters.length - 1) goChapterPage(R.chapter + 1, { chapter: R.chapter + 1, block: 0, char: 0 }, { flash: true });
  else {
    // 最后一页再往后：标记读完并回弹
    if (!R.finished) {
      R.finished = true;
      scheduleSave(true);
      toast('已读完');
    }
    bounce(1);
  }
}

function prevPage() {
  if (!R) return;
  if (R.mode === 'scroll') { prevChapterScroll(); return; }
  if (R.page > 0) setPage(R.page - 1, { flash: true });
  else if (R.chapter > 0) goChapterPage(R.chapter - 1, { chapter: R.chapter - 1, block: 1e9, char: 0 }, { flash: true, toLastPage: true });
  else bounce(-1);
}

/* ---------- 文字点击 / 拖拽手势 ---------- */

function resolveZone(xf, yf) {
  const zone = S.reader.clickZone;
  if (zone === 'tmb') {
    if (yf < 0.25) return 'prev';
    if (yf > 0.75) return 'next';
    return 'hud';
  }
  const reversed = zone === 'rl';
  if (xf < 0.3) return reversed ? 'next' : 'prev';
  if (xf > 0.7) return reversed ? 'prev' : 'next';
  return 'hud';
}

function handleTextTap(xf, yf) {
  if (!R) return;
  const act = resolveZone(xf, yf);
  if (act === 'hud') { toggleHud(); return; }
  if (!R.hudVisible && R.mode === 'page') {
    // 手势翻页时 HUD 保持隐藏
  }
  if (act === 'next') nextPage(); else prevPage();
}

function bindTextGestures(vp) {
  let drag = null;
  const onDown = (e) => {
    if (!R || R.mode !== 'page' || !R.flow) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = vp.getBoundingClientRect();
    const ry = e.clientY - rect.top;
    // 避开顶部通知中心与底部主屏幕手势区
    if (ry < 36 || ry > rect.height - 16) return;
    if (R.els.header && R.els.header.contains(e.target)) return;
    if (R.els.footer && R.els.footer.contains(e.target)) return;
    try { vp.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    R.flow.classList.add('no-anim');
    drag = {
      id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(),
      tx0: -R.page * R.pageW, moved: false, lastX: e.clientX, lastT: performance.now(), vel: 0,
    };
    R.drag = drag;
  };
  const onMove = (e) => {
    if (!drag || !R || !R.flow || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.moved) {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.4) drag.moved = true;
      else if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { /* 纵向滑动不翻页 */ }
    }
    if (drag.moved) {
      const now = performance.now();
      const dt = Math.max(1, now - drag.lastT);
      const v = (e.clientX - drag.lastX) / dt;
      if (Math.abs(v) > 0.05) drag.vel = v;
      drag.lastX = e.clientX; drag.lastT = now;
      const minTx = -(R.pages - 1) * R.pageW - R.pageW * 0.25;
      const maxTx = R.pageW * 0.25;
      const tx = clamp(drag.tx0 + dx, minTx, maxTx);
      R.flow.style.setProperty('--tx', `${tx}px`);
    }
  };
  const finish = (e, cancelled) => {
    if (!drag || !R || !R.flow || drag.id !== e.pointerId) return;
    const d = drag; drag = null; R.drag = null;
    const flow = R.flow;
    const rect = vp.getBoundingClientRect();
    const W = rect.width || 1, H = rect.height || 1;
    if (!d.moved || cancelled) {
      flow.classList.remove('no-anim');
      // 回弹到当前页
      if (d.moved) flow.style.setProperty('--tx', `${-R.page * R.pageW}px`);
      if (!cancelled && !d.moved) {
        const dt = performance.now() - d.t0;
        if (dt < 450) handleTextTap(clamp((e.clientX - rect.left) / W, 0, 1), clamp((e.clientY - rect.top) / H, 0, 1));
      }
      return;
    }
    const dx = e.clientX - d.x0;
    const dt = Math.max(1, performance.now() - d.t0);
    const threshold = R.pageW * 0.25;
    const fast = Math.abs(dx) / dt > 0.35;
    const now = performance.now();
    const recentVel = (now - d.lastT < 120) ? d.vel : dx / dt;
    const passed = Math.abs(dx) > threshold || (Math.abs(dx) > 20 && (fast || Math.abs(recentVel) > 0.35));
    flow.classList.remove('no-anim');
    if (passed) {
      if (dx < 0) nextPage(); else prevPage();
    } else {
      flow.style.setProperty('--tx', `${-R.page * R.pageW}px`);
    }
  };
  const onUp = (e) => finish(e, false);
  const onCancel = (e) => finish(e, true);
  vp.addEventListener('pointerdown', onDown);
  vp.addEventListener('pointermove', onMove);
  vp.addEventListener('pointerup', onUp);
  vp.addEventListener('pointercancel', onCancel);
  vp._gestureCleanup = () => {
    vp.removeEventListener('pointerdown', onDown);
    vp.removeEventListener('pointermove', onMove);
    vp.removeEventListener('pointerup', onUp);
    vp.removeEventListener('pointercancel', onCancel);
  };
}

/* ============================================================
 * 上下滚动模式
 * ============================================================ */

function buildScrollDom() {
  if (!R) return;
  teardownTextBodies();
  const sc = el('<div class="r-scroll"></div>');
  const inner = el('<div class="r-scroll-inner"></div>');
  sc.appendChild(inner);
  R.root.insertBefore(sc, R.els.header);
  R.scrollEl = sc; R.scrollInner = inner;
  R.mode = 'scroll';
  applyScrollVars();
  sc.addEventListener('scroll', onScroll, { passive: true });
  bindScrollTaps(sc);
}

function applyScrollVars() {
  if (!R || !R.scrollEl) return;
  const root = R.root;
  const { st, sb, sl, sr } = safeInsets();
  const margin = clamp(Number(S.reader.margin) || 24, 12, 48);
  const sc = R.scrollEl;
  sc.style.setProperty('--scroll-t', `${st + 52}px`);
  sc.style.setProperty('--scroll-b', `${sb + 64}px`);
  sc.style.setProperty('--scroll-x', `${Math.max(margin, 16) + sl + sr}px`);
}

function bindScrollTaps(sc) {
  let down = null;
  const onDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY, t: performance.now() };
  };
  const onUp = (e) => {
    if (!down || !R || R.mode !== 'scroll') { down = null; return; }
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    const dt = performance.now() - down.t;
    down = null;
    if (Math.hypot(dx, dy) > 10 || dt > 500) return;
    const rect = sc.getBoundingClientRect();
    const xf = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const yf = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    const act = resolveZone(xf, yf);
    if (act === 'hud') toggleHud();
    else if (act === 'next') nextChapterScroll();
    else prevChapterScroll();
  };
  sc.addEventListener('pointerdown', onDown);
  sc.addEventListener('pointerup', onUp);
  sc._tapCleanup = () => {
    sc.removeEventListener('pointerdown', onDown);
    sc.removeEventListener('pointerup', onUp);
  };
}

function sectionOfChapter(ch) {
  if (!R) return null;
  return R.scrollSections.get(ch) || null;
}

function appendScrollSection(ch) {
  if (!R || ch < 0 || ch >= R.chapters.length || R.scrollSections.has(ch)) return null;
  const { el: chEl, blocks } = renderChapterBlocks(ch);
  chEl.dataset.ch = String(ch);
  if (ch === R.chapters.length - 1) {
    const end = el('<div class="ch-end-space"></div>');
    chEl.appendChild(end);
  }
  R.scrollInner.appendChild(chEl);
  const { starts } = measureBlockStarts(blocks);
  const rec = { el: chEl, blocks, starts };
  R.scrollSections.set(ch, rec);
  return rec;
}

function prependScrollSection(ch) {
  if (!R || ch < 0 || ch >= R.chapters.length || R.scrollSections.has(ch)) return null;
  const { el: chEl, blocks } = renderChapterBlocks(ch);
  chEl.dataset.ch = String(ch);
  const first = R.scrollInner.firstChild;
  R.scrollInner.insertBefore(chEl, first);
  const { starts } = measureBlockStarts(blocks);
  const rec = { el: chEl, blocks, starts };
  R.scrollSections.set(ch, rec);
  return rec;
}

function rebuildScroll(locator, opts = {}) {
  if (!R || !R.scrollInner) return;
  locator = locator || { chapter: 0, block: 0, char: 0 };
  const ch = clamp(locator.chapter || 0, 0, R.chapters.length - 1);
  R.scrollBusy = true;
  R.scrollInner.innerHTML = '';
  R.scrollSections = new Map();
  if (ch > 0) appendScrollSection(ch - 1);
  appendScrollSection(ch);
  if (ch < R.chapters.length - 1) appendScrollSection(ch + 1);
  R.chapter = ch;
  const rec = sectionOfChapter(ch);
  if (rec) {
    R.blocks = rec.blocks;
    R.blockStarts = rec.starts;
  }
  applyScrollVars();
  const pageRatio = opts.pageRatio;
  // 定位
  requestAnimationFrame(() => {
    if (!R || R.mode !== 'scroll' || !R.scrollEl) return;
    const sec = sectionOfChapter(ch);
    if (!sec) { R.scrollBusy = false; return; }
    let target = null;
    if (pageRatio != null) {
      const idx = clamp(Math.round(pageRatio * (sec.blocks.length - 1)), 0, Math.max(0, sec.blocks.length - 1));
      target = sec.blocks[idx];
    } else {
      const b = clamp(Math.round(locator.block || 0), 0, Math.max(0, sec.blocks.length - 1));
      target = sec.blocks[b];
    }
    if (target) {
      const top = absTop(target, R.scrollEl) - 14;
      R.scrollEl.scrollTop = Math.max(0, top);
    }
    R.scrollLocator = { chapter: ch, block: Math.max(0, Math.round(locator.block || 0)), char: 0 };
    requestAnimationFrame(() => { if (R) R.scrollBusy = false; });
  });
}

function absTop(node, container) {
  return node.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
}

function onScroll() {
  if (!R || R.mode !== 'scroll' || R.scrollBusy) return;
  if (R.scrollRaf) return;
  R.scrollRaf = requestAnimationFrame(() => {
    R.scrollRaf = 0;
    if (!R || R.mode !== 'scroll') return;
    handleScroll();
  });
}

function handleScroll() {
  if (!R || !R.scrollEl) return;
  const sc = R.scrollEl;
  // 在前/后在需要时补一章
  const nearBottom = sc.scrollTop + sc.clientHeight > sc.scrollHeight - 320;
  const nearTop = sc.scrollTop < 120;
  if (nearBottom) {
    const maxCh = Math.max(...R.scrollSections.keys());
    if (maxCh < R.chapters.length - 1) appendScrollSection(maxCh + 1);
  }
  if (nearTop) {
    const minCh = Math.min(...R.scrollSections.keys());
    if (minCh > 0) {
      const before = R.scrollEl.scrollHeight;
      prependScrollSection(minCh - 1);
      const after = R.scrollEl.scrollHeight;
      const delta = after - before;
      R.scrollBusy = true;
      sc.scrollTop += delta;
      requestAnimationFrame(() => { if (R) R.scrollBusy = false; });
    }
  }
  // 清理离当前太远的章节（保留 5 章窗口），并修正滚动位置
  const chs = [...R.scrollSections.keys()].sort((a, b) => a - b);
  if (chs.length > 5) {
    const minCh = chs[0], maxCh = chs[chs.length - 1];
    const cur = R.chapter;
    if (cur - minCh > 3) {
      const rec = R.scrollSections.get(minCh);
      if (rec) {
        const h = rec.el.getBoundingClientRect().height;
        R.scrollBusy = true;
        sc.scrollTop -= h;
        rec.el.remove();
        R.scrollSections.delete(minCh);
        requestAnimationFrame(() => { if (R) R.scrollBusy = false; });
      }
    }
    if (maxCh - cur > 3) {
      const rec = R.scrollSections.get(maxCh);
      if (rec && absTop(rec.el, sc) > sc.scrollTop + sc.clientHeight) {
        rec.el.remove();
        R.scrollSections.delete(maxCh);
      }
    }
  }
  // 当前章节：顶边进入视口上 35% 的最靠下章节
  const probeY = sc.getBoundingClientRect().top + sc.clientHeight * 0.32;
  let active = null;
  for (const [ch, rec] of R.scrollSections) {
    const r = rec.el.getBoundingClientRect();
    if (r.top <= probeY && r.bottom > probeY) { active = ch; break; }
  }
  if (active == null) {
    // 兜底：取第一个在视口下方的章节
    let best = null;
    for (const [ch, rec] of R.scrollSections) {
      const r = rec.el.getBoundingClientRect();
      if (!best || r.top > sc.getBoundingClientRect().top) { if (r.top <= sc.getBoundingClientRect().bottom) best = ch; }
    }
    active = best != null ? best : R.chapter;
  }
  const rec = R.scrollSections.get(active);
  if (!rec) return;
  R.chapter = active;
  R.blocks = rec.blocks;
  R.blockStarts = rec.starts;
  // 当前块：第一个顶边 >= 视口顶（留 6px）
  const topLine = sc.getBoundingClientRect().top + 6;
  let blockIdx = 0;
  for (let i = 0; i < rec.blocks.length; i++) {
    const r = rec.blocks[i].getBoundingClientRect();
    if (r.bottom > topLine) { blockIdx = i; break; }
    blockIdx = i;
  }
  R.scrollLocator = { chapter: active, block: blockIdx, char: 0 };
  updateHud();
  scheduleSave();
}

function captureScrollLocator() {
  if (!R) return { chapter: 0, block: 0, char: 0 };
  if (R.scrollLocator) return { ...R.scrollLocator };
  return { chapter: R.chapter, block: 0, char: 0 };
}

function scrollToLocator(loc) {
  if (!R || R.mode !== 'scroll' || !R.scrollEl) return;
  const ch = clamp(loc.chapter || 0, 0, R.chapters.length - 1);
  const rec = sectionOfChapter(ch);
  if (!rec) { rebuildScroll(loc); return; }
  R.scrollBusy = true;
  const b = clamp(Math.round(loc.block || 0), 0, Math.max(0, rec.blocks.length - 1));
  const target = rec.blocks[b];
  if (target) R.scrollEl.scrollTop = Math.max(0, absTop(target, R.scrollEl) - 14);
  R.chapter = ch; R.blocks = rec.blocks; R.blockStarts = rec.starts;
  R.scrollLocator = { chapter: ch, block: b, char: 0 };
  requestAnimationFrame(() => { if (R) R.scrollBusy = false; });
  updateHud();
  scheduleSave();
}

function nextChapterScroll() {
  if (!R) return;
  if (R.chapter >= R.chapters.length - 1) {
    if (!R.finished) { R.finished = true; scheduleSave(true); toast('已读完'); }
    return;
  }
  const ch = R.chapter + 1;
  const rec = sectionOfChapter(ch);
  if (rec) scrollToLocator({ chapter: ch, block: 0, char: 0 });
  else rebuildScroll({ chapter: ch, block: 0, char: 0 });
}

function prevChapterScroll() {
  if (!R) return;
  if (R.chapter <= 0) { if (R.scrollEl) R.scrollEl.scrollTop = 0; return; }
  const ch = R.chapter - 1;
  const rec = sectionOfChapter(ch);
  if (rec) scrollToLocator({ chapter: ch, block: 0, char: 0 });
  else rebuildScroll({ chapter: ch, block: 0, char: 0 });
}

/* ============================================================
 * 跳转：目录 / 进度条 / 书签
 * ============================================================ */

function jumpToChapter(ch) {
  if (!R) return;
  ch = clamp(ch, 0, R.chapters.length - 1);
  const loc = { chapter: ch, block: 0, char: 0 };
  if (R.mode === 'scroll') rebuildScroll(loc);
  else { renderChapterPage(ch, loc); flashPage(pageFlashLabel()); }
  updateHud();
  scheduleSave();
  autoHideHud(1200);
}

function jumpToRatio(ratio) {
  if (!R) return;
  ratio = clamp(ratio, 0, 1);
  if (R.isComic) {
    const v = R.comic && R.comic.viewer;
    if (!v) return;
    const page = clamp(Math.round(ratio * Math.max(0, R.comic.count - 1)), 0, R.comic.count - 1);
    v.goTo(page);
    updateHud();
    return;
  }
  const total = R.totalChars || 1;
  const target = ratio * total;
  let ch = 0;
  for (let i = 0; i < R.chapters.length; i++) { if (R.prefix[i] <= target) ch = i; else break; }
  const chStart = R.prefix[ch] || 0;
  const chLen = Math.max(1, R.chapters[ch].chars || 1);
  const frac = clamp((target - chStart) / chLen, 0, 1);
  if (R.mode === 'scroll') {
    rebuildScroll({ chapter: ch, block: 0, char: 0, }, { pageRatio: frac });
  } else {
    renderChapterPage(ch, null, { pageRatio: frac });
    flashPage(pageFlashLabel());
  }
  updateHud();
  scheduleSave();
}

/* ---------- 目录抽屉 ---------- */

function openToc() {
  if (!R || R.isComic) { toast('漫画没有目录'); return; }
  closeToc();
  const scrim = el('<div class="toc-scrim"></div>');
  const toc = el('<aside class="toc" role="dialog" aria-label="目录"></aside>');
  applyReaderTheme(toc, S.reader);
  const head = el('<div class="toc-head"></div>');
  const book = el('<div class="toc-book"></div>');
  const bt = el('<div class="toc-bt"></div>'); bt.textContent = R.book.title || '未命名';
  const ba = el('<div class="toc-ba"></div>'); ba.textContent = R.book.author || '佚名';
  book.appendChild(bt); book.appendChild(ba);
  const close = el('<button type="button" class="r-ghost-btn" aria-label="关闭目录"></button>');
  close.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  close.style.color = 'var(--r-fg)';
  head.appendChild(book); head.appendChild(close);
  const list = el('<div class="toc-list"></div>');
  R.chapters.forEach((ch, i) => {
    const b = el('<button type="button" class="toc-item"></button>');
    const depth = ch.depth || 0;
    if (depth === 1) b.classList.add('lvl-1');
    else if (depth >= 2) b.classList.add('lvl-2');
    if (i === R.chapter) b.classList.add('active');
    const t = el('<span class="ti-t"></span>'); t.textContent = ch.title || `第 ${i + 1} 章`;
    b.appendChild(t);
    b.addEventListener('click', () => {
      const target = i;
      closeToc();
      jumpToChapter(target);
    });
    list.appendChild(b);
  });
  const foot = el('<div class="toc-foot"></div>');
  foot.textContent = `共 ${R.chapters.length} 章`;
  toc.appendChild(head); toc.appendChild(list); toc.appendChild(foot);
  R.root.appendChild(scrim); R.root.appendChild(toc);
  R.tocEl = toc; R.tocScrim = scrim;
  requestAnimationFrame(() => { scrim.classList.add('show'); toc.classList.add('show'); });
  const closeFn = () => closeToc();
  scrim.addEventListener('click', closeFn);
  close.addEventListener('click', closeFn);
  R.tocClose = closeFn;
  // 高亮项滚入视野
  const active = list.querySelector('.toc-item.active');
  if (active) requestAnimationFrame(() => { try { active.scrollIntoView({ block: 'center' }); } catch { /* ignore */ } });
  autoHideHud(1200);
}

function closeToc() {
  if (!R) return;
  const toc = R.tocEl, scrim = R.tocScrim;
  R.tocEl = null; R.tocScrim = null; R.tocClose = null;
  if (toc) { toc.classList.remove('show'); setTimeout(() => toc.remove(), 300); }
  if (scrim) { scrim.classList.remove('show'); setTimeout(() => scrim.remove(), 300); }
}

/* ============================================================
 * 书签
 * ============================================================ */

function isBookmarkedNow() {
  if (!R || R.isComic) return false;
  if (R.mode === 'page') {
    for (const bm of R.bookmarks) {
      if (!bm.locator || bm.locator.chapter !== R.chapter) continue;
      if (pageFromLocator(bm.locator) === R.page) return true;
    }
    return false;
  }
  const cur = R.scrollLocator;
  if (!cur) return false;
  return R.bookmarks.some((bm) => bm.locator && bm.locator.chapter === cur.chapter && bm.locator.block === cur.block);
}

function visibleExcerpt() {
  if (!R) return '';
  const out = [];
  if (R.mode === 'page') {
    for (let b = 0; b < R.blocks.length && out.join('').length < 24; b++) {
      const pS = pageOfBlock(R.blocks[b]);
      if (pS > R.page) break;
      const len = R.textLens[b] || 0;
      const pE = len > 0 ? pageOfChar(R.blocks[b], len - 1) : pS;
      if (R.page >= pS && R.page <= pE) {
        out.push((R.blocks[b].textContent || '').replace(/\s+/g, ''));
      }
    }
  } else {
    const rec = sectionOfChapter(R.chapter);
    const loc = R.scrollLocator || { block: 0 };
    if (rec) {
      for (let b = loc.block; b < rec.blocks.length && out.join('').length < 24; b++) {
        out.push((rec.blocks[b].textContent || '').replace(/\s+/g, ''));
      }
    }
  }
  let s = out.join('').replace(/\s+/g, '');
  if (!s) s = (R.chapters[R.chapter] && R.chapters[R.chapter].title) || '';
  return s.slice(0, 24);
}

function toggleBookmark() {
  if (!R) return;
  if (R.isComic) return;
  if (R.incognito) { toast('无痕阅读中不可添加书签'); return; }
  if (R.mode === 'page') {
    const idx = R.bookmarks.findIndex((bm) => bm.locator && bm.locator.chapter === R.chapter && pageFromLocator(bm.locator) === R.page);
    if (idx >= 0) {
      const bm = R.bookmarks[idx];
      dbDel('bookmarks', bm.id).catch((err) => console.warn(err));
      R.bookmarks.splice(idx, 1);
      toast('已移除书签');
    } else {
      const loc = locatorFromPage(R.page);
      const chTitle = (R.chapters[R.chapter] && R.chapters[R.chapter].title) || '';
      const rec = {
        id: uid('bm'), bookId: R.bookId, locator: loc,
        label: `${chTitle} · 第 ${R.page + 1} 页`,
        excerpt: visibleExcerpt(), createdAt: Date.now(),
      };
      R.bookmarks.push(rec);
      dbPut('bookmarks', rec).catch((err) => console.warn(err));
      toast(`已添加书签 · 第 ${R.page + 1} 页`);
    }
  } else {
    const cur = R.scrollLocator || { chapter: R.chapter, block: 0, char: 0 };
    const idx = R.bookmarks.findIndex((bm) => bm.locator && bm.locator.chapter === cur.chapter && bm.locator.block === cur.block);
    if (idx >= 0) {
      const bm = R.bookmarks[idx];
      dbDel('bookmarks', bm.id).catch((err) => console.warn(err));
      R.bookmarks.splice(idx, 1);
      toast('已移除书签');
    } else {
      const chTitle = (R.chapters[R.chapter] && R.chapters[R.chapter].title) || '';
      const rec = {
        id: uid('bm'), bookId: R.bookId, locator: { chapter: cur.chapter, block: cur.block, char: 0 },
        label: `${chTitle} · ${pct(currentRatio())}%`,
        excerpt: visibleExcerpt(), createdAt: Date.now(),
      };
      R.bookmarks.push(rec);
      dbPut('bookmarks', rec).catch((err) => console.warn(err));
      toast('已添加书签');
    }
  }
  applyReaderStyle();
  updateHud();
}

/* ============================================================
 * 进度保存
 * ============================================================ */

function scheduleSave(immediate = false) {
  if (!R) return;
  if (R.incognito) { updateHud(); return; }
  if (R.saveTimer) { clearTimeout(R.saveTimer); R.saveTimer = null; }
  if (immediate) { flushSave(); return; }
  R.saveTimer = setTimeout(() => {
    R.saveTimer = null;
    flushSave();
  }, 500);
}

function flushSave() {
  if (!R) return;
  if (R.saveTimer) { clearTimeout(R.saveTimer); R.saveTimer = null; }
  if (R.incognito) return;
  const token = R.token;
  const bookId = R.bookId;
  const locator = R.isComic ? { page: R.comic && R.comic.viewer ? R.comic.viewer.current : 0 } : (R.mode === 'scroll' ? captureScrollLocator() : captureLocator());
  const ratio = R.isComic
    ? (((locator.page || 0) + 1) / Math.max(1, R.comic ? R.comic.count : 1))
    : ratioFromLocator(locator);
  const finished = !!R.finished;
  const now = Date.now();
  R.saveChain = R.saveChain.then(async () => {
    const cur = await dbGet('books', bookId);
    if (!cur) return;
    const prog = { locator, ratio: clamp(ratio, 0, 1), updatedAt: now };
    cur.progress = prog;
    cur.lastReadAt = now;
    if (finished) cur.finished = true;
    await dbPut('books', cur);
    if (R && R.token === token) {
      R.book.progress = prog;
      R.book.lastReadAt = now;
      R.book.finished = cur.finished;
    }
  }).catch((err) => console.warn('[墨页] 保存进度失败', err));
}

/* ---------- 键盘 ---------- */

function onKeyDown(e) {
  if (!R) return;
  if (e.key === 'Escape') {
    if (document.getElementById('dialog-host') && !document.getElementById('dialog-host').classList.contains('hidden')) return;
    if (isSheetOpen()) { closeSheet(false); return; }
    if (R.tocEl) { closeToc(); return; }
    closeReader();
    return;
  }
  if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
  if (isSheetOpen()) return;
  const isNext = e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ';
  const isPrev = e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp';
  if (!isNext && !isPrev) return;
  e.preventDefault();
  if (R.isComic) {
    const v = R.comic && R.comic.viewer;
    if (v) { if (isNext) v.next(); else v.prev(); }
  } else if (R.mode === 'scroll') {
    if (isNext) nextChapterScroll(); else prevChapterScroll();
  } else {
    if (isNext) nextPage(); else prevPage();
  }
}

/* ============================================================
 * 漫画阅读接入
 * ============================================================ */

async function initComicReader(token) {
  if (!R || R.token !== token) return;
  const host = el('<div style="position:absolute;inset:0"></div>');
  R.root.insertBefore(host, R.els.bright);
  const book = R.book;
  const pagesCount = R.pageCount || 0;
  const saved = R.opts.locator || (book.progress && book.progress.locator) || null;
  const ratio = book.progress && Number.isFinite(book.progress.ratio) ? clamp(book.progress.ratio, 0, 1) : 0;
  let startPage = 0;
  if (R.opts.fromStart || (S.app.openAt === 'start' && !R.opts.locator)) startPage = 0;
  else if (saved && Number.isFinite(saved.page)) startPage = clamp(Math.round(saved.page), 0, Math.max(0, pagesCount - 1));
  else if (ratio > 0) startPage = clamp(Math.round(ratio * pagesCount) - 1, 0, Math.max(0, pagesCount - 1));

  const viewer = new ComicViewer({
    host,
    count: pagesCount,
    getPageBlob: async (i) => {
      try {
        const rec = await dbGet('pages', [R ? R.bookId : null, i]);
        return rec && rec.blob ? rec.blob : null;
      } catch { return null; }
    },
    getFit: () => S.reader.comic.fit,
    getRtl: () => S.reader.comic.rtl,
    getPreload: () => S.reader.comic.preload,
    getDoublePage: () => S.reader.comic.doublePage,
    onPageChange: () => {
      if (!R) return;
      updateHud();
      scheduleSave();
    },
    onTapAt: (xf, yf) => {
      if (!R) return;
      let act = resolveZone(xf, yf);
      if (act !== 'hud' && S.reader.comic.rtl) act = act === 'prev' ? 'next' : 'prev';
      if (act === 'hud') { toggleHud(); return; }
      if (act === 'next') { if (!viewer.next()) flashPage('已是最后一页'); }
      else if (!viewer.prev()) flashPage('已是第一页');
    },
  });
  R.comic = { viewer, count: pagesCount, page: startPage };
  // 修正 startPage 上界（pagesCount 在 R 创建后才确定）
  startPage = clamp(startPage, 0, pagesCount - 1);
  R.comic.page = startPage;
  viewer.mount();
  R.root.classList.remove('r-text-root');
  await viewer.init(startPage);
  if (!R || R.token !== token) { try { viewer.destroy(); } catch { /* ignore */ } return; }
  updateHud();
}

/* ============================================================
 * 设置变化后的重排
 * ============================================================ */

function relayoutTextWithLocator(loc) {
  if (!R || R.isComic) return;
  if (!loc) loc = R.mode === 'scroll' ? captureScrollLocator() : captureLocator();
  if (S.reader.pageMode === 'scroll') {
    if (R.mode !== 'scroll') {
      buildScrollDom();
      rebuildScroll(loc);
    } else {
      applyScrollVars();
      const keep = loc;
      rebuildScroll(keep);
    }
  } else {
    if (R.mode === 'scroll') {
      buildPaginatedDom();
      applyTextVars();
      renderChapterPage(loc.chapter, loc, { noFlash: true });
    } else {
      applyTextVars();
      renderChapterPage(loc.chapter, loc, { noFlash: true });
    }
  }
  updateHud();
}

/* ============================================================
 * 关闭阅读器
 * ============================================================ */

export async function closeReader(opts = {}) {
  if (!R) return;
  const r = R;
  // 结算进度
  if (!opts.silent) {
    if (r.saveTimer) { clearTimeout(r.saveTimer); r.saveTimer = null; }
    if (r.incognito) {
      // 丢弃内存进度，恢复开启前的状态
      if (r.incogRestore != null) {
        const restore = r.incogRestore;
        r.saveChain = r.saveChain.then(async () => {
          const cur = await dbGet('books', r.bookId);
          if (!cur) return;
          cur.progress = restore.progress ? safeCloneProgress(restore.progress) : null;
          cur.finished = !!restore.finished;
          cur.lastReadAt = restore.lastReadAt || 0;
          await dbPut('books', cur);
        }).catch((err) => console.warn('[墨页] 恢复无痕前进度失败', err));
      }
      await r.saveChain;
    } else {
      flushSave();
      await r.saveChain;
    }
  }
  const token = r.token;
  openToken++;
  // 清理监听与资源
  try { if (r.keyHandler) window.removeEventListener('keydown', r.keyHandler); } catch { /* ignore */ }
  try { if (r.resizeHandler) { window.removeEventListener('resize', r.resizeHandler); window.removeEventListener('orientationchange', r.resizeHandler); } } catch { /* ignore */ }
  try { if (r.visHandler) document.removeEventListener('visibilitychange', r.visHandler); } catch { /* ignore */ }
  if (r.autoHideTimer) clearTimeout(r.autoHideTimer);
  if (r.pageFlashTimer) clearTimeout(r.pageFlashTimer);
  if (r.fadeToken) r.fadeToken++;
  if (r.sheetEl) { try { closeSheet(true); } catch { /* ignore */ } }
  try { if (r.comic && r.comic.viewer) r.comic.viewer.destroy(); } catch (err) { console.warn(err); }
  teardownTextBodies();
  for (const url of Object.values(r.assetUrls || {})) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
  if (typeof r.ctx.statsStop === 'function') { try { r.ctx.statsStop(); } catch (err) { console.warn(err); } }

  const root = r.root;
  if (opts.immediate || opts.silent) {
    finishClose();
  } else {
    root.classList.add('closing');
    await new Promise((res) => setTimeout(res, 220));
    finishClose();
  }

  function finishClose() {
    if (R && R.token !== token) return; // 已打开新书
    R = null;
    root.className = 'hidden';
    root.innerHTML = '';
    root.removeAttribute('data-rt');
    root.style.cssText = '';
    const tabbar = document.getElementById('tabbar');
    if (tabbar) tabbar.classList.remove('tab-hidden');
    const th = document.getElementById('toast-host');
    if (th) th.classList.remove('reader-open');
    syncMetaTheme(null);
    if (isSheetOpen()) closeSheet(true);
    if (typeof r.ctx.onClose === 'function') { try { r.ctx.onClose(); } catch (err) { console.warn(err); } }
  }
}

/** 阅读器是否打开（供主界面判断） */
export function isReaderOpen() { return !!R; }

/** 当前是否处于无痕阅读（供统计计时判断） */
export function isReaderIncognito() { return !!(R && R.incognito); }

/** 当前阅读的书籍 id */
export function currentReaderBookId() { return R ? R.bookId : null; }

/** 供主界面在应用隐藏前要求立即落盘（无痕时不写） */
export function flushReaderSave() { if (R && !R.incognito) flushSave(); }

export const __readerInternal = {
  pageOfBlock, pageOfChar, locatorFromPage, pageFromLocator, ratioFromLocator,
  resolveZone, captureLocator,
};
