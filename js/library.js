// library.js — 书架（网格 / 列表、继续阅读、分组、排序、搜索、多选、详情）与「足迹」页。
// 所有用户输入均通过 textContent 写入 DOM；私密书在锁定态下不出现在任何聚合视图。

import {
  dbGet, dbPut, dbDel, dbGetAll, deleteBookCascade, deleteBooks
} from './db.js';
import {
  uid, hashStr, clamp, pct, bytesToSize, fmtDate, fmtDateTime, fmtRelTime,
  dateKey, dayKeyOffset, durationParts, fmtDuration, highlightParts, debounce, naturalCompare
} from './util.js';
import {
  el, toast, openSheet, closeSheet, actionSheet, confirmDialog, inputDialog
} from './ui.js';
import {
  getSecurity, isPrivateUnlocked, unlockPrivateGroup, lockPrivateGroup, onPrivacyChange
} from './privacy.js';
import { formatLabel } from './import.js';

/* ---------- 生成封面配色（8 组低饱和纸感） ---------- */

export const COVER_PALETTES = [
  { bg: 'linear-gradient(160deg, #E9DCC6 0%, #CDB999 100%)', fg: '#3A2F22' }, // 暖砂
  { bg: 'linear-gradient(160deg, #D7E4DE 0%, #A9C2B8 100%)', fg: '#23332D' }, // 雾青
  { bg: 'linear-gradient(160deg, #E3D9E4 0%, #BFAEC5 100%)', fg: '#33293A' }, // 藕紫
  { bg: 'linear-gradient(160deg, #E5D6C4 0%, #C2A585 100%)', fg: '#392A1C' }, // 茶褐
  { bg: 'linear-gradient(160deg, #D9E2CD 0%, #B0C29D 100%)', fg: '#2D3A24' }, // 苔绿
  { bg: 'linear-gradient(160deg, #D2DCE6 0%, #A4B6C8 100%)', fg: '#22303E' }, // 黛蓝
  { bg: 'linear-gradient(160deg, #F0DFC8 0%, #DDB58E 100%)', fg: '#3D2C1C' }, // 杏色
  { bg: 'linear-gradient(160deg, #E6D5D7 0%, #C7A8AD 100%)', fg: '#3A272B' }, // 灰玫
];
const SPINE_COLORS = ['#2F6B5E', '#455B77', '#6B4F6E', '#775A3A', '#3F5B4A', '#5A4A63', '#4E5F72', '#6A4A3C'];

export function paletteOf(book) { return COVER_PALETTES[Math.abs(hashStr(book.title || '')) % COVER_PALETTES.length]; }
export function spineColorOf(book) { return SPINE_COLORS[Math.abs(hashStr(book.title || '')) % SPINE_COLORS.length]; }

const coverUrls = new Map();
export function coverUrl(book) {
  if (!book || !book.cover) return '';
  if (coverUrls.has(book.id)) return coverUrls.get(book.id);
  const url = URL.createObjectURL(book.cover);
  coverUrls.set(book.id, url);
  return url;
}
export function invalidateCover(id) {
  if (coverUrls.has(id)) {
    try { URL.revokeObjectURL(coverUrls.get(id)); } catch { /* ignore */ }
    coverUrls.delete(id);
  }
}

/** 是否处于隐私封面替换状态 */
export function isCoverMasked(book, sec = getSecurity()) {
  if (sec.privateCover === 'all') return true;
  if (sec.privateCover === 'secret' && book.secret) return true;
  return false;
}

/** 生成封面（DOM/CSS 绘制，不存图片） */
export function genCoverEl(book, small = false) {
  const pal = paletteOf(book);
  const div = el(`<div class="gcover${small ? ' small' : ''}"></div>`);
  div.style.background = pal.bg;
  div.style.color = pal.fg;
  const t = el('<div class="gtitle"></div>'); t.textContent = book.title || '未命名';
  const a = el('<div class="gauthor"></div>'); a.textContent = book.author && book.author !== '佚名' ? book.author : '';
  const g = el('<div class="gtag"></div>'); g.textContent = book.format === 'comic' ? '漫画' : (book.format || 'txt').toUpperCase();
  div.appendChild(t); div.appendChild(a); div.appendChild(g);
  return div;
}

/** 隐私封面：纯色书脊 + 书签线稿 */
export function spineCoverEl(book) {
  const div = el('<div class="gcover spine"></div>');
  div.style.background = spineColorOf(book);
  div.innerHTML = '<svg class="bookmark-shape" viewBox="0 0 26 34" aria-hidden="true"><path d="M5 3h16v28l-8-6-8 6z" fill="none" stroke="rgba(255,255,255,.92)" stroke-width="1.8" stroke-linejoin="round"/></svg><span class="masked-line"></span>';
  return div;
}

/** 封面元素（img / 生成封面 / 隐私书脊） */
export function coverEl(book, { small = false } = {}) {
  const sec = getSecurity();
  if (isCoverMasked(book, sec)) return spineCoverEl(book);
  const url = coverUrl(book);
  if (url) {
    const img = el('<img loading="lazy" decoding="async" alt="">');
    img.src = url;
    return img;
  }
  return genCoverEl(book, small);
}

const CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
const LOCK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>';
const SEARCH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>';
const PLUS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const LOCK_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>';

/* ---------- 状态 ---------- */

const st = {
  group: 'all',
  editing: false,
  selected: new Set(),
  query: '',
  searchOpen: false,
  scrollTop: 0,
  boundPrivacy: false,
};

export function getLibraryState() { return st; }
export function setLibraryGroup(group) { st.group = group; st.editing = false; st.selected.clear(); }

const SORT_LABELS = { recent: '最近阅读', added: '最近导入', title: '书名', author: '作者', progress: '阅读进度' };
export { SORT_LABELS };

function sortBooks(list, sort) {
  const arr = [...list];
  if (sort === 'added') arr.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  else if (sort === 'title') arr.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN'));
  else if (sort === 'author') arr.sort((a, b) => String(a.author || '').localeCompare(String(b.author || ''), 'zh-Hans-CN') || String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN'));
  else if (sort === 'progress') arr.sort((a, b) => ((b.progress && b.progress.ratio) || 0) - ((a.progress && a.progress.ratio) || 0));
  else arr.sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0) || (b.addedAt || 0) - (a.addedAt || 0));
  return arr;
}

function groupNameOf(app, gid) {
  if (!gid) return '未分组';
  const g = (app.groups || []).find((x) => x.id === gid);
  return g ? g.name : '未分组';
}

function ratioOf(book) {
  if (book.finished) return 1;
  return book.progress && Number.isFinite(book.progress.ratio) ? clamp(book.progress.ratio, 0, 1) : 0;
}

/** 带高亮的安全标题节点 */
function titleNode(text, query, tag = 'div', cls = '') {
  const node = el(`<${tag}${cls ? ` class="${cls}"` : ''}></${tag}>`);
  const parts = query ? highlightParts(text || '', query) : [{ t: text || '', hit: false }];
  for (const p of parts) {
    if (p.hit) {
      const m = document.createElement('mark');
      m.textContent = p.t;
      node.appendChild(m);
    } else {
      node.appendChild(document.createTextNode(p.t));
    }
  }
  return node;
}

/* ---------- 主渲染：书架 ---------- */

export function renderLibrary(host, app) {
  const prevScroll = host.querySelector('.view-scroll');
  if (prevScroll) st.scrollTop = prevScroll.scrollTop;
  if (!st.boundPrivacy) {
    st.boundPrivacy = true;
    onPrivacyChange(() => {
      // 私密分组被重新锁定时自动退回「全部」
      if (st.group === 'private' && !isPrivateUnlocked()) {
        st.group = 'all';
        st.editing = false;
        st.selected.clear();
      }
      const cur = host.closest ? host : null;
      void cur;
    });
  }
  // 若私密分组已锁定，退回全部
  if (st.group === 'private' && !isPrivateUnlocked()) {
    st.group = 'all';
    st.editing = false;
    st.selected.clear();
  }

  const books = app.books || [];
  const groups = [...(app.groups || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
  const sec = getSecurity();
  const tabbar = document.getElementById('tabbar');
  if (tabbar) tabbar.classList.toggle('tab-hidden', st.editing);
  // 清理已不存在的选择项
  const idSet = new Set(books.map((b) => b.id));
  for (const id of [...st.selected]) if (!idSet.has(id)) st.selected.delete(id);

  host.innerHTML = '';
  const scroll = el('<div class="view-scroll"></div>');
  host.appendChild(scroll);

  /* ----- 顶栏 ----- */
  const head = el('<div class="lib-head"></div>');
  const h1 = el('<h1></h1>');
  h1.textContent = st.editing ? `已选 ${st.selected.size} 项` : '书架';
  head.appendChild(h1);
  const actions = el('<div class="head-actions"></div>');

  if (st.editing) {
    const allVisible = visibleBooks(app, st.group, st.query, sec).length;
    const allSelected = allVisible > 0 && visibleBooks(app, st.group, st.query, sec).every((b) => st.selected.has(b.id));
    const selBtn = el('<button type="button" class="icon-btn text"></button>');
    selBtn.textContent = allSelected ? '取消全选' : '全选';
    selBtn.addEventListener('click', () => {
      if (allSelected) st.selected.clear();
      else for (const b of visibleBooks(app, st.group, st.query, sec)) st.selected.add(b.id);
      renderLibrary(host, app);
    });
    const doneBtn = el('<button type="button" class="icon-btn text"></button>');
    doneBtn.textContent = '完成';
    doneBtn.addEventListener('click', () => exitEdit(host, app));
    actions.appendChild(selBtn); actions.appendChild(doneBtn);
  } else {
    const searchBtn = el('<button type="button" class="icon-btn" aria-label="搜索"></button>');
    searchBtn.innerHTML = SEARCH_SVG;
    searchBtn.addEventListener('click', () => {
      st.searchOpen = true;
      st.group = st.group === 'private' && !isPrivateUnlocked() ? 'all' : st.group;
      renderLibrary(host, app);
      const input = host.querySelector('.search-box input');
      if (input) { try { input.focus(); } catch { /* ignore */ } }
    });
    const addBtn = el('<button type="button" class="icon-btn accent" aria-label="导入"></button>');
    addBtn.innerHTML = PLUS_SVG;
    addBtn.addEventListener('click', () => openAddSheet(app));
    const editBtn = el('<button type="button" class="icon-btn text"></button>');
    editBtn.textContent = '编辑';
    editBtn.addEventListener('click', () => {
      st.editing = true;
      st.selected.clear();
      st.searchOpen = false;
      st.query = '';
      renderLibrary(host, app);
    });
    actions.appendChild(searchBtn); actions.appendChild(addBtn); actions.appendChild(editBtn);
  }
  head.appendChild(actions);
  scroll.appendChild(head);

  /* ----- 搜索框 ----- */
  if (st.searchOpen && !st.editing) {
    const row = el('<div class="search-row"></div>');
    const box = el('<div class="search-box"></div>');
    box.innerHTML = SEARCH_SVG;
    const input = el('<input type="text" placeholder="搜索书名或作者" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="搜索书名或作者">');
    input.value = st.query;
    const clear = el('<button type="button" class="search-clear" aria-label="清空">×</button>');
    clear.classList.toggle('show', st.query.length > 0);
    const applyQuery = debounce((v) => {
      st.query = v;
      renderLibrary(host, app);
      const nextInput = host.querySelector('.search-box input');
      if (nextInput) {
        nextInput.focus();
        try { nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length); } catch { /* ignore */ }
      }
    }, 180);
    input.addEventListener('input', () => {
      clear.classList.toggle('show', input.value.length > 0);
      applyQuery(input.value.trim());
    });
    clear.addEventListener('click', () => {
      input.value = '';
      st.query = '';
      renderLibrary(host, app);
      const nextInput = host.querySelector('.search-box input');
      if (nextInput) nextInput.focus();
    });
    box.appendChild(input); box.appendChild(clear);
    const cancel = el('<button type="button" class="search-cancel">取消</button>');
    cancel.addEventListener('click', () => {
      st.searchOpen = false;
      st.query = '';
      renderLibrary(host, app);
    });
    row.appendChild(box); row.appendChild(cancel);
    scroll.appendChild(row);
  }

  /* ----- 继续阅读卡片 ----- */
  if (!st.editing && !st.query && st.group === 'all') {
    const card = buildContinueCard(app, sec);
    if (card) scroll.appendChild(card);
  }

  /* ----- 分组 chips ----- */
  if (!st.editing) scroll.appendChild(buildChips(host, app, groups, sec));

  /* ----- 列表 ----- */
  const list = visibleBooks(app, st.group, st.query, sec);
  const shown = sortBooks(list, app.settings ? app.settings.sort : 'recent');
  const view = app.settings ? app.settings.shelfView : 'grid';

  if (!shown.length) {
    scroll.appendChild(buildEmpty(app, host, sec));
  } else if (view === 'list') {
    const wrap = el('<div class="books-list"></div>');
    for (const b of shown) wrap.appendChild(buildRow(b, host, app, sec));
    scroll.appendChild(wrap);
  } else {
    const wrap = el('<div class="books-grid"></div>');
    for (const b of shown) wrap.appendChild(buildCard(b, host, app, sec));
    scroll.appendChild(wrap);
  }

  /* ----- 私密分组占位卡（全部页尾，锁定态） ----- */
  const hasSecret = books.some((b) => b.secret);
  if (!st.editing && !st.query && st.group === 'all' && !isPrivateUnlocked() && hasSecret) {
    scroll.appendChild(buildPrivateCard(host, app));
  }

  /* ----- 编辑底栏 ----- */
  if (st.editing) scroll.appendChild(buildEditBar(host, app));

  // 分组目录/管理入口
  void groups;

  host.appendChild(scroll);
  requestAnimationFrame(() => {
    const cur = host.querySelector('.view-scroll');
    if (cur) cur.scrollTop = st.scrollTop;
  });
}

function visibleBooks(app, group, query, sec) {
  const books = app.books || [];
  let list;
  if (group === 'private') {
    if (!isPrivateUnlocked()) return [];
    list = books.filter((b) => b.secret);
  } else if (group === 'all') {
    list = books.filter((b) => !b.secret);
  } else if (group === 'ungrouped') {
    list = books.filter((b) => !b.secret && !b.groupId);
  } else {
    list = books.filter((b) => !b.secret && b.groupId === group);
  }
  const q = String(query || '').trim().toLowerCase();
  if (q) {
    list = list.filter((b) => {
      const t = String(b.title || '').toLowerCase();
      const a = String(b.author || '').toLowerCase();
      return t.includes(q) || a.includes(q);
    });
  }
  void sec;
  return list;
}

function exitEdit(host, app) {
  st.editing = false;
  st.selected.clear();
  const tabbar = document.getElementById('tabbar');
  if (tabbar) tabbar.classList.remove('tab-hidden');
  renderLibrary(host, app);
}

/* ---------- 继续阅读卡片 ---------- */

function buildContinueCard(app, sec) {
  const books = (app.books || []).filter((b) => !b.secret);
  const reading = books
    .filter((b) => b.progress && (b.lastReadAt || 0) > 0 && !b.finished)
    .sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));
  let book = reading[0];
  let finishedMode = false;
  if (!book) {
    const done = books.filter((b) => b.finished && (b.lastReadAt || 0) > 0).sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));
    book = done[0];
    finishedMode = !!book;
  }
  if (!book) return null;
  const masked = isCoverMasked(book, sec);
  const card = el('<button type="button" class="continue-card"></button>');
  const bg = el('<div class="cc-bg"></div>');
  const url = coverUrl(book);
  if (masked) bg.style.background = `linear-gradient(135deg, ${spineColorOf(book)}, ${spineColorOf(book)}cc)`;
  else if (url) bg.style.backgroundImage = `url("${url}")`;
  else bg.style.background = paletteOf(book).bg;
  card.appendChild(bg);
  card.appendChild(el('<div class="cc-shade"></div>'));
  const cc = el('<div class="cc-cover"></div>');
  cc.appendChild(coverEl(book, { small: true }));
  card.appendChild(cc);

  const body = el('<div class="cc-body"></div>');
  const kicker = el('<div class="cc-kicker"></div>');
  kicker.textContent = finishedMode ? `已读完 · ${formatLabel(book.format)}` : `继续阅读 · ${formatLabel(book.format)}`;
  const title = el('<div class="cc-title"></div>');
  title.textContent = masked ? '•••' : (book.title || '未命名');
  const author = el('<div class="cc-author"></div>');
  author.textContent = masked ? '' : (book.author || '佚名');
  const prog = el('<div class="cc-progress"></div>');
  const r = finishedMode ? 1 : ratioOf(book);
  const bar = el('<div class="cc-bar"><i></i></div>');
  bar.querySelector('i').style.width = `${Math.round(r * 100)}%`;
  const percent = el('<span class="cc-pct"></span>');
  percent.textContent = finishedMode ? '100%' : `${pct(r)}%`;
  const go = el('<span class="cc-go"></span>');
  go.textContent = finishedMode ? '重新阅读 ›' : '继续阅读 ›';
  prog.appendChild(bar); prog.appendChild(percent); prog.appendChild(go);
  body.appendChild(kicker); body.appendChild(title); body.appendChild(author); body.appendChild(prog);
  card.appendChild(body);
  card.addEventListener('click', () => {
    if (finishedMode) app.openBook(book.id, { fromStart: true });
    else app.openBook(book.id, {});
  });
  return card;
}

/* ---------- 分组 chips ---------- */

function buildChips(host, app, groups, sec) {
  const row = el('<div class="chips-row no-scrollbar" role="tablist" aria-label="分组"></div>');
  const mkChip = (id, label, extraCls = '') => {
    const b = el(`<button type="button" class="chip${st.group === id ? ' active' : ''}${extraCls ? ' ' + extraCls : ''}" role="tab"></button>`);
    b.dataset.group = id;
    b.textContent = label;
    b.addEventListener('click', async () => {
      if (id === 'private' && !isPrivateUnlocked()) {
        const ok = await unlockPrivateGroup();
        if (!ok) { renderLibrary(host, app); return; }
        if (app && typeof app.refreshMe === 'function') app.refreshMe();
      }
      st.group = id;
      st.editing = false;
      st.selected.clear();
      renderLibrary(host, app);
    });
    return b;
  };
  row.appendChild(mkChip('all', '全部'));
  row.appendChild(mkChip('ungrouped', '未分组'));
  for (const g of groups) row.appendChild(mkChip(g.id, g.name));
  // 私密分组 chip（锁定态带锁图标）
  const priv = el(`<button type="button" class="chip${st.group === 'private' ? ' active' : ''}" role="tab"></button>`);
  priv.dataset.group = 'private';
  if (!isPrivateUnlocked()) {
    const ic = el('<span aria-hidden="true" style="display:inline-flex;width:13px;height:13px"></span>');
    ic.innerHTML = LOCK_SVG;
    ic.querySelector('svg').style.cssText = 'width:13px;height:13px;stroke:currentColor;fill:none;stroke-width:1.8';
    priv.appendChild(ic);
  }
  priv.appendChild(document.createTextNode('私密'));
  priv.addEventListener('click', async () => {
    if (!isPrivateUnlocked()) {
      const ok = await unlockPrivateGroup();
      if (!ok) { renderLibrary(host, app); return; }
      if (app && typeof app.refreshMe === 'function') app.refreshMe();
    }
    st.group = 'private';
    st.editing = false;
    st.selected.clear();
    renderLibrary(host, app);
  });
  row.appendChild(priv);
  // 管理 chip
  const mg = el('<button type="button" class="chip manage">管理</button>');
  mg.addEventListener('click', () => openGroupManageSheet(host, app));
  row.appendChild(mg);
  void sec;
  return row;
}

/* ---------- 书籍卡片 / 行 ---------- */

function attachBookEvents(elm, book, host, app) {
  let pressTimer = null;
  let longPressed = false;
  let startX = 0, startY = 0;
  const clear = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
  elm.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    longPressed = false;
    startX = e.clientX; startY = e.clientY;
    clear();
    pressTimer = setTimeout(() => {
      longPressed = true;
      openBookActionSheet(book, host, app);
    }, 500);
  });
  elm.addEventListener('pointermove', (e) => {
    if (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8) clear();
  });
  elm.addEventListener('pointerup', clear);
  elm.addEventListener('pointercancel', clear);
  elm.addEventListener('pointerleave', clear);
  elm.addEventListener('click', (e) => {
    e.preventDefault();
    if (longPressed) { longPressed = false; return; }
    if (st.editing) {
      if (st.selected.has(book.id)) st.selected.delete(book.id);
      else st.selected.add(book.id);
      renderLibrary(host, app);
      return;
    }
    app.openBook(book.id, {});
  });
  elm.addEventListener('contextmenu', (e) => e.preventDefault());
}

function buildCard(book, host, app, sec) {
  const masked = isCoverMasked(book, sec);
  const card = el('<div class="book-card" role="button" tabindex="0"></div>');
  card.dataset.id = book.id;
  if (st.editing) card.classList.add('editing');
  if (st.selected.has(book.id)) card.classList.add('selected');
  const cover = el('<div class="bcover"></div>');
  cover.appendChild(coverEl(book));
  const showProg = app.settings ? app.settings.showProgress !== false : true;
  if (showProg && (book.progress || book.finished)) {
    const p = ratioOf(book);
    if (p > 0) {
      const bar = el('<div class="bprog"><i></i></div>');
      bar.querySelector('i').style.width = `${Math.round(p * 100)}%`;
      cover.appendChild(bar);
    }
  }
  if (book.finished) {
    const fin = el('<span class="ffin">读完</span>');
    cover.appendChild(fin);
  }
  const dot = el('<span class="sel-dot"></span>');
  dot.innerHTML = CHECK_SVG;
  cover.appendChild(dot);
  card.appendChild(cover);

  const title = titleNode(masked ? '•••' : book.title, masked ? '' : st.query, 'div', 'btitle');
  card.appendChild(title);
  const author = el('<div class="bauthor"></div>');
  author.textContent = masked ? '' : (book.author || '佚名');
  card.appendChild(author);

  attachBookEvents(card, book, host, app);
  return card;
}

function buildRow(book, host, app, sec) {
  const masked = isCoverMasked(book, sec);
  const row = el('<div class="book-row" role="button" tabindex="0"></div>');
  row.dataset.id = book.id;
  if (st.editing) row.classList.add('editing');
  if (st.selected.has(book.id)) row.classList.add('selected');
  const dot = el('<span class="sel-dot"></span>');
  dot.innerHTML = CHECK_SVG;
  row.appendChild(dot);

  const cover = el('<div class="rcover"></div>');
  cover.appendChild(coverEl(book, { small: true }));
  row.appendChild(cover);

  const body = el('<div class="rbody"></div>');
  body.appendChild(titleNode(masked ? '•••' : book.title, masked ? '' : st.query, 'div', 'rtitle'));
  const au = el('<div class="rauthor"></div>');
  au.textContent = masked ? '' : `${book.author || '佚名'} · ${formatLabel(book.format)}`;
  body.appendChild(au);
  const showProg = app.settings ? app.settings.showProgress !== false : true;
  const p = ratioOf(book);
  if (showProg && p > 0) {
    const bar = el('<div class="rbar"><i></i></div>');
    bar.querySelector('i').style.width = `${Math.round(p * 100)}%`;
    body.appendChild(bar);
  }
  row.appendChild(body);

  const meta = el('<div class="rmeta"></div>');
  const pEl = el('<span></span>');
  pEl.textContent = book.finished ? '已读完' : (p > 0 ? `${pct(p)}%` : '');
  meta.appendChild(pEl);
  row.appendChild(meta);

  attachBookEvents(row, book, host, app);
  return row;
}

/* ---------- 空态 / 私密占位卡 / 编辑栏 ---------- */

function emptyIcon() {
  const s = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h9a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z"/><path d="M17 8.5h2v11a1.5 1.5 0 0 1-3 0"/><path d="M8 8h6M8 11.5h4"/></svg>';
  return s;
}

function buildEmpty(app, host, sec) {
  const wrap = el('<div class="empty"></div>');
  wrap.innerHTML = emptyIcon();
  const allBooks = app.books || [];
  if (st.query) {
    const h = el('<h3></h3>'); h.textContent = `没有找到“${st.query}”相关的书`;
    const p = el('<p></p>'); p.textContent = '换个书名或作者试试，或者清空搜索看看全部书。';
    const btn = el('<button type="button" class="btn primary">清空搜索</button>');
    btn.addEventListener('click', () => { st.query = ''; st.searchOpen = false; renderLibrary(host, app); });
    wrap.appendChild(h); wrap.appendChild(p); wrap.appendChild(btn);
    return wrap;
  }
  if (st.group === 'all' && !allBooks.some((b) => !b.secret)) {
    const h = el('<h3></h3>'); h.textContent = '书架还空着';
    const p = el('<p></p>'); p.textContent = '点右上角 ＋，从“文件”里选一本 TXT、EPUB 或漫画包';
    const btn = el('<button type="button" class="btn primary">导入第一本书</button>');
    btn.addEventListener('click', () => app.pickFiles());
    wrap.appendChild(h); wrap.appendChild(p); wrap.appendChild(btn);
    return wrap;
  }
  const h = el('<h3></h3>'); h.textContent = '这个分组还没有书';
  const p = el('<p></p>'); p.textContent = '在书架上长按一本书，选择「移动分组」就能把它放进来。';
  const btn = el('<button type="button" class="btn">去书架挑几本</button>');
  btn.addEventListener('click', () => { st.group = 'all'; renderLibrary(host, app); });
  wrap.appendChild(h); wrap.appendChild(p); wrap.appendChild(btn);
  void sec;
  return wrap;
}

function buildPrivateCard(host, app) {
  const card = el('<button type="button" class="private-card"></button>');
  const icon = el('<span class="pc-icon"></span>');
  icon.innerHTML = LOCK_ICON_SVG;
  const mid = el('<div style="flex:1;min-width:0"></div>');
  const t = el('<div class="pc-title"></div>'); t.textContent = '私密分组 · 已锁定';
  const s = el('<div class="pc-sub"></div>'); s.textContent = '用数字密码解锁后，才能看到里面的书';
  mid.appendChild(t); mid.appendChild(s);
  const go = el('<span class="pc-go"></span>'); go.textContent = '解锁 ›';
  card.appendChild(icon); card.appendChild(mid); card.appendChild(go);
  card.addEventListener('click', async () => {
    const ok = await unlockPrivateGroup();
    if (ok) {
      st.group = 'private';
      if (app && typeof app.refreshMe === 'function') app.refreshMe();
    }
    renderLibrary(host, app);
  });
  return card;
}

function buildEditBar(host, app) {
  const bar = el('<div class="edit-bar"></div>');
  const n = st.selected.size;
  const mk = (label, svg, fn, cls = '') => {
    const b = el(`<button type="button"${cls ? ` class="${cls}"` : ''}${n === 0 ? ' disabled' : ''}></button>`);
    b.innerHTML = svg;
    const s = el('<span></span>'); s.textContent = label;
    b.appendChild(s);
    b.addEventListener('click', fn);
    return b;
  };
  const ICON_GRP = '<svg viewBox="0 0 24 24"><path d="M4 7h6l2 2h8v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z"/></svg>';
  const ICON_LOCK = '<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 24 24"><path d="M5 7h14M9.5 7V5h5v2M7 7l1 12.5h8L17 7"/><path d="M10.5 11v5M13.5 11v5"/></svg>';
  const inPrivate = st.group === 'private';
  bar.appendChild(mk('分组', ICON_GRP, () => openMoveSheet(host, app, [...st.selected])));
  bar.appendChild(mk(inPrivate ? '移出私密' : '移入私密', ICON_LOCK, () => batchToggleSecret(host, app, inPrivate)));
  bar.appendChild(mk('删除', ICON_DEL, () => batchDelete(host, app), 'danger'));
  return bar;
}

/* ---------- 操作：移动 / 私密 / 删除 ---------- */

async function refreshAll(app) {
  try { if (app && typeof app.refreshAll === 'function') await app.refreshAll(); } catch (err) { console.warn(err); }
}

async function batchDelete(host, app) {
  const ids = [...st.selected];
  if (!ids.length) return;
  const ok = await confirmDialog({
    title: `删除 ${ids.length} 本书`,
    message: '将删除这些书及其进度、书签与缓存，且无法恢复。',
    confirmText: '删除',
    danger: true,
  });
  if (!ok) return;
  for (const id of ids) invalidateCover(id);
  try { await deleteBooks(ids); }
  catch (err) { console.error(err); toast('删除失败，请重试'); return; }
  st.selected.clear();
  st.editing = false;
  const tabbar = document.getElementById('tabbar');
  if (tabbar) tabbar.classList.remove('tab-hidden');
  toast(`已删除 ${ids.length} 本`);
  await refreshAll(app);
  renderLibrary(host, app);
}

async function batchToggleSecret(host, app, moveOut) {
  const ids = [...st.selected];
  if (!ids.length) return;
  const books = (app.books || []).filter((b) => ids.includes(b.id));
  if (moveOut) {
    if (!isPrivateUnlocked()) {
      const ok = await unlockPrivateGroup();
      if (!ok) return;
    }
    for (const b of books) {
      if (!b.secret) continue;
      b.secret = false;
      b.groupId = '';
      await dbPut('books', b);
    }
    st.selected.clear();
    st.editing = false;
    const tabbar = document.getElementById('tabbar');
    if (tabbar) tabbar.classList.remove('tab-hidden');
    toast('已移出私密分组，回到未分组');
    await refreshAll(app);
    st.group = 'all';
    renderLibrary(host, app);
    return;
  }
  // 移入私密：未解锁时先解锁或设置密码
  if (!isPrivateUnlocked()) {
    const ok = await unlockPrivateGroup();
    if (!ok) return;
  }
  for (const b of books) {
    if (b.secret) continue;
    b.secret = true;
    await dbPut('books', b);
  }
  st.selected.clear();
  st.editing = false;
  const tabbar = document.getElementById('tabbar');
  if (tabbar) tabbar.classList.remove('tab-hidden');
  toast('已移入私密分组');
  await refreshAll(app);
  renderLibrary(host, app);
}

export async function moveBooksToGroup(ids, groupId, app) {
  if (!ids || !ids.length) return;
  const books = (app.books || []).filter((b) => ids.includes(b.id));
  for (const b of books) {
    b.groupId = groupId || '';
    await dbPut('books', b);
  }
  toast(groupId ? `已移动到「${groupNameOf(app, groupId)}」` : '已移动到「未分组」');
  await refreshAll(app);
}

function openMoveSheet(host, app, ids) {
  const groups = [...(app.groups || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
  const books = (app.books || []).filter((b) => ids.includes(b.id));
  const current = books.length && books.every((b) => b.groupId === books[0].groupId) ? (books[0].groupId || '') : '__mixed__';
  const wrap = el('<div></div>');
  const list = el('<div></div>');
  const rowFor = (gid, name) => {
    const row = el('<button type="button" class="grp-row" style="width:100%;text-align:left"></button>');
    const check = el('<span class="grp-check"></span>');
    check.textContent = current === gid ? '✓' : '';
    const nm = el('<span class="grp-name"></span>'); nm.textContent = name;
    row.appendChild(check); row.appendChild(nm);
    row.addEventListener('click', async () => {
      closeSheet(false);
      await moveBooksToGroup(ids, gid, app);
      if (st.editing) { st.editing = false; st.selected.clear(); const tabbar = document.getElementById('tabbar'); if (tabbar) tabbar.classList.remove('tab-hidden'); }
      renderLibrary(host, app);
    });
    return row;
  };
  list.appendChild(rowFor('', '未分组'));
  for (const g of groups) list.appendChild(rowFor(g.id, g.name));
  wrap.appendChild(list);
  const note = el('<div class="panel-sub" style="margin-top:10px"></div>');
  note.textContent = '私密分组不在此列表：请使用「移入私密」单独操作。';
  wrap.appendChild(note);
  openSheet({ title: `移动到分组（${ids.length} 本）`, content: wrap });
}

/* ---------- 添加 / 导入 Action Sheet ---------- */

export function openAddSheet(app) {
  const books = app.books || [];
  const hasTxt = books.some((b) => b.sourceName === '纸上的灯.txt');
  const hasCbz = books.some((b) => b.sourceName === '灯与狐狸.cbz');
  const items = [{ label: '从“文件”导入', sub: 'TXT / EPUB / ZIP / CBZ，可多选', onPick: () => 'file' }];
  if (!hasTxt || !hasCbz) items.push({ label: '添加示例书', sub: '《纸上的灯》与《灯与狐狸》', onPick: () => 'sample' });
  actionSheet({ title: '导入', items }).then((pick) => {
    if (pick === 'file') app.pickFiles();
    else if (pick === 'sample') app.addSamples();
  });
}

/* ---------- 书籍长按 Action Sheet ---------- */

async function openBookActionSheet(book, host, app) {
  const unlocked = isPrivateUnlocked();
  const items = [
    { label: '继续阅读', onPick: () => 'read' },
    { label: '书籍详情', onPick: () => 'detail' },
    { label: '移动分组', onPick: () => 'move' },
  ];
  if (book.secret) {
    if (unlocked) items.push({ label: '移出私密分组', onPick: () => 'unsecret' });
  } else {
    items.push({ label: '移入私密分组', onPick: () => 'secret' });
  }
  items.push({ label: '删除', danger: true, onPick: () => 'delete' });
  const pick = await actionSheet({ title: book.title || '未命名', message: `${book.author || '佚名'} · ${formatLabel(book.format)}`, items });
  if (pick === 'read') app.openBook(book.id, {});
  else if (pick === 'detail') showBookDetail(book.id, app);
  else if (pick === 'move') {
    if (book.secret && !unlocked) { toast('请先解锁私密分组'); return; }
    openMoveSheet(host, app, [book.id]);
  } else if (pick === 'secret') {
    if (!isPrivateUnlocked()) {
      const ok = await unlockPrivateGroup();
      if (!ok) return;
    }
    book.secret = true;
    await dbPut('books', book);
    toast('已移入私密分组');
    await refreshAll(app);
    renderLibrary(host, app);
  } else if (pick === 'unsecret') {
    if (!isPrivateUnlocked()) { toast('请先解锁私密分组'); return; }
    book.secret = false;
    book.groupId = '';
    await dbPut('books', book);
    toast('已移出私密分组');
    await refreshAll(app);
    if (st.group === 'private' && !(app.books || []).some((b) => b.secret)) st.group = 'all';
    renderLibrary(host, app);
  } else if (pick === 'delete') {
    const ok = await confirmDialog({
      title: '删除这本书',
      message: '将同时删除阅读进度与书签，且无法恢复。',
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    invalidateCover(book.id);
    try { await deleteBookCascade(book.id); }
    catch (err) { console.error(err); toast('删除失败，请重试'); return; }
    if (st.selected.has(book.id)) st.selected.delete(book.id);
    toast('已删除');
    await refreshAll(app);
    renderLibrary(host, app);
  }
}

/* ---------- 分组管理 ---------- */

function openGroupManageSheet(host, app) {
  let sheet = null;
  const build = () => {
    const body = el('<div></div>');
    const groups = [...(app.groups || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
    const books = app.books || [];
    const listWrap = el('<div></div>');
    if (!groups.length) {
      const p = el('<div class="panel-sub"></div>');
      p.textContent = '还没有自定义分组。新建一个，把书按主题或状态归类。';
      listWrap.appendChild(p);
    }
    const ICON_UP = '<svg viewBox="0 0 24 24"><path d="M6 14l6-6 6 6"/></svg>';
    const ICON_DOWN = '<svg viewBox="0 0 24 24"><path d="M6 10l6 6 6-6"/></svg>';
    const ICON_EDIT = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
    const ICON_DEL = '<svg viewBox="0 0 24 24"><path d="M5 7h14M9.5 7V5h5v2M7 7l1 12.5h8L17 7"/></svg>';
    const mkBtn = (svg, label, fn, cls = '', disabled = false) => {
      const b = el(`<button type="button" class="mini-btn${cls ? ' ' + cls : ''}"${disabled ? ' disabled' : ''}></button>`);
      b.innerHTML = svg;
      b.setAttribute('aria-label', label);
      b.addEventListener('click', fn);
      return b;
    };
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const row = el('<div class="grp-row"></div>');
      const nm = el('<span class="grp-name"></span>');
      nm.textContent = g.name;
      const count = el('<small></small>');
      count.textContent = `${books.filter((b) => b.groupId === g.id && !b.secret).length} 本`;
      nm.appendChild(count);
      row.appendChild(nm);
      row.appendChild(mkBtn(ICON_UP, '上移', () => reorder(i, -1), '', i === 0));
      row.appendChild(mkBtn(ICON_DOWN, '下移', () => reorder(i, 1), '', i === groups.length - 1));
      row.appendChild(mkBtn(ICON_EDIT, '重命名', () => rename(g)));
      row.appendChild(mkBtn(ICON_DEL, '删除', () => remove(g), 'danger'));
      listWrap.appendChild(row);
    }
    body.appendChild(listWrap);

    const addRow = el('<div class="add-row"></div>');
    const input = el('<input type="text" maxlength="12" placeholder="新分组名称（≤ 12 字）" autocomplete="off">');
    const addBtn = el('<button type="button" class="btn primary small" style="min-height:40px">添加</button>');
    const add = async () => {
      const name = input.value.trim();
      if (!name) { toast('请输入分组名称'); return; }
      if (name.length > 12) { toast('分组名称最多 12 个字'); return; }
      if ((app.groups || []).some((g) => g.name === name)) { toast('已有同名分组'); return; }
      if ((app.groups || []).length >= 20) { toast('最多新建 20 个分组'); return; }
      const maxOrder = (app.groups || []).reduce((m, g) => Math.max(m, g.order || 0), 0);
      const g = { id: uid('g'), name, order: maxOrder + 1, builtin: false };
      await dbPut('groups', g);
      app.groups = [...(app.groups || []), g];
      input.value = '';
      toast(`已新建分组「${name}」`);
      await refreshAll(app);
      rebuild();
    };
    addBtn.addEventListener('click', add);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    addRow.appendChild(input); addRow.appendChild(addBtn);
    body.appendChild(addRow);

    const note = el('<div class="panel-sub" style="margin-top:10px"></div>');
    note.textContent = '删除分组只删除分组本身，里面的书会回到「未分组」。系统分组（全部 / 未分组 / 私密）不可改名或删除。';
    body.appendChild(note);
    return body;

    async function reorder(index, delta) {
      const arr = [...groups];
      const j = index + delta;
      if (j < 0 || j >= arr.length) return;
      const tmp = arr[index]; arr[index] = arr[j]; arr[j] = tmp;
      for (let k = 0; k < arr.length; k++) {
        arr[k].order = k + 1;
        await dbPut('groups', arr[k]);
      }
      app.groups = arr;
      await refreshAll(app);
      rebuild();
    }
    async function rename(g) {
      const v = await inputDialog({
        title: '重命名分组', value: g.name, maxlength: 12, confirmText: '保存',
        validate: (val) => {
          if (!val) return '分组名称不能为空';
          if (val.length > 12) return '最多 12 个字';
          if ((app.groups || []).some((x) => x.id !== g.id && x.name === val)) return '已有同名分组';
          return '';
        },
      });
      if (v == null) return;
      g.name = v;
      await dbPut('groups', g);
      await refreshAll(app);
      rebuild();
    }
    async function remove(g) {
      const n = books.filter((b) => b.groupId === g.id && !b.secret).length;
      const ok = await confirmDialog({
        title: `删除分组「${g.name}」`,
        message: n > 0 ? `分组将删除，里面的 ${n} 本书会回到未分组。` : '分组将删除。',
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      for (const b of books.filter((x) => x.groupId === g.id)) {
        b.groupId = '';
        await dbPut('books', b);
      }
      await dbDel('groups', g.id);
      app.groups = (app.groups || []).filter((x) => x.id !== g.id);
      if (st.group === g.id) st.group = 'all';
      await refreshAll(app);
      rebuild();
    }
    function rebuild() {
      const fresh = build();
      if (sheet && sheet.body) {
        sheet.body.innerHTML = '';
        sheet.body.appendChild(fresh);
      }
    }
  };
  sheet = openSheet({ title: '分组管理', content: build(), onClose: () => { renderLibrary(host, app); } });
}

/* ---------- 书籍详情面板 ---------- */

export async function showBookDetail(bookId, app) {
  const book = await dbGet('books', bookId);
  if (!book) { toast('这本书已不在书架上'); await refreshAll(app); return; }
  const sec = getSecurity();
  const masked = isCoverMasked(book, sec);
  const wrap = el('<div></div>');

  // 封面与标题
  const top = el('<div style="display:flex;gap:14px;align-items:flex-start;margin-bottom:12px"></div>');
  const cover = el('<div style="width:92px;flex:none;aspect-ratio:2/3;border-radius:8px;overflow:hidden;box-shadow:var(--shadow-card);position:relative;background:var(--surface-2)"></div>');
  cover.appendChild(coverEl(book, { small: true }));
  const info = el('<div style="flex:1;min-width:0"></div>');
  const tBtn = el('<button type="button" style="display:block;width:100%;text-align:left;font-family:var(--font-serif);font-size:19px;font-weight:700;line-height:1.3;color:var(--text);word-break:break-word"></button>');
  tBtn.textContent = book.title || '未命名';
  tBtn.setAttribute('aria-label', '修改书名');
  tBtn.addEventListener('click', async () => {
    const v = await inputDialog({
      title: '修改书名', value: book.title, maxlength: 60, confirmText: '保存',
      validate: (val) => (val ? '' : '书名不能为空'),
    });
    if (v == null) return;
    book.title = v; book.edited = true;
    await dbPut('books', book);
    await refreshAll(app);
    closeSheet(true);
    showBookDetail(book.id, app);
  });
  const aBtn = el('<button type="button" style="display:block;margin-top:4px;font-size:13px;color:var(--text-2);text-align:left"></button>');
  aBtn.textContent = `${book.author || '佚名'} · 点击修改`;
  aBtn.setAttribute('aria-label', '修改作者');
  aBtn.addEventListener('click', async () => {
    const v = await inputDialog({
      title: '修改作者', value: book.author === '佚名' ? '' : book.author, maxlength: 40, confirmText: '保存', allowEmpty: true, placeholder: '留空则显示佚名',
    });
    if (v == null) return;
    book.author = v || '佚名'; book.edited = true;
    await dbPut('books', book);
    await refreshAll(app);
    closeSheet(true);
    showBookDetail(book.id, app);
  });
  info.appendChild(tBtn); info.appendChild(aBtn);
  const grp = el('<div style="margin-top:8px;font-size:12px;color:var(--text-3)"></div>');
  grp.textContent = `所在分组：${book.secret ? '私密分组' : groupNameOf(app, book.groupId)}`;
  info.appendChild(grp);
  top.appendChild(cover); top.appendChild(info);
  wrap.appendChild(top);

  // 元信息
  const list = el('<div class="list-group" style="margin-bottom:12px"></div>');
  const addRow = (label, value) => {
    const row = el('<div class="list-row" style="min-height:44px"></div>');
    const l = el('<div class="lr-label"></div>'); l.textContent = label;
    const v = el('<div class="lr-value" style="max-width:62%"></div>'); v.textContent = value;
    row.appendChild(l); row.appendChild(v);
    list.appendChild(row);
  };
  addRow('格式与大小', `${formatLabel(book.format)} · ${bytesToSize(book.size || 0)}`);
  if (book.format === 'comic') addRow('页数', `${(book.meta && book.meta.pageCount) || 0} 页`);
  else {
    addRow('章节数', `${(book.meta && book.meta.chapterCount) || 0} 章`);
    if (book.meta && book.meta.charCount) addRow('字数', `${book.meta.charCount.toLocaleString('zh-CN')} 字`);
  }
  if (book.meta && book.meta.publisher) addRow('出版社', book.meta.publisher);
  if (book.meta && book.meta.year) addRow('年份', book.meta.year);
  addRow('导入时间', fmtDateTime(book.addedAt));
  if (book.lastReadAt) addRow('最近阅读', `${fmtDateTime(book.lastReadAt)}（${fmtRelTime(book.lastReadAt)}）`);
  const r = ratioOf(book);
  addRow('阅读进度', book.finished ? '已读完' : `${pct(r)}%`);
  wrap.appendChild(list);

  // 操作按钮
  const acts = el('<div style="display:flex;flex-direction:column;gap:8px"></div>');
  const mk = (label, cls, fn) => {
    const b = el(`<button type="button" class="btn${cls ? ' ' + cls : ''} block"></button>`);
    b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  };
  acts.appendChild(mk(book.progress ? '继续阅读' : '开始阅读', 'primary', () => {
    closeSheet(true);
    app.openBook(book.id, {});
  }));
  const row2 = el('<div style="display:flex;gap:8px"></div>');
  const moveBtn = el('<button type="button" class="btn block" style="flex:1">移动分组</button>');
  moveBtn.addEventListener('click', () => {
    if (book.secret && !isPrivateUnlocked()) { toast('请先解锁私密分组'); return; }
    const body = el('<div></div>');
    const listEl = el('<div></div>');
    const groups = [...(app.groups || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
    const entry = (gid, name) => {
      const row = el('<button type="button" class="grp-row" style="width:100%;text-align:left"></button>');
      const ck = el('<span class="grp-check"></span>'); ck.textContent = (book.groupId || '') === gid ? '✓' : '';
      const nm = el('<span class="grp-name"></span>'); nm.textContent = name;
      row.appendChild(ck); row.appendChild(nm);
      row.addEventListener('click', async () => {
        closeSheet(true);
        await moveBooksToGroup([book.id], gid, app);
        showBookDetail(book.id, app);
      });
      return row;
    };
    listEl.appendChild(entry('', '未分组'));
    for (const g of groups) listEl.appendChild(entry(g.id, g.name));
    body.appendChild(listEl);
    openSheet({ title: '移动到分组', content: body });
  });
  const secretBtn = el('<button type="button" class="btn block" style="flex:1"></button>');
  secretBtn.textContent = book.secret ? '移出私密分组' : '移入私密分组';
  secretBtn.addEventListener('click', async () => {
    if (book.secret) {
      if (!isPrivateUnlocked()) { toast('请先解锁私密分组'); return; }
      book.secret = false; book.groupId = '';
      await dbPut('books', book);
      toast('已移出私密分组');
    } else {
      if (!isPrivateUnlocked()) {
        const ok = await unlockPrivateGroup();
        if (!ok) return;
      }
      book.secret = true;
      await dbPut('books', book);
      toast('已移入私密分组');
    }
    await refreshAll(app);
    closeSheet(true);
    showBookDetail(book.id, app);
  });
  row2.appendChild(moveBtn); row2.appendChild(secretBtn);
  acts.appendChild(row2);
  acts.appendChild(mk('删除这本书', 'danger', async () => {
    const ok = await confirmDialog({
      title: '删除这本书',
      message: '将同时删除阅读进度与书签，且无法恢复。',
      confirmText: '删除', danger: true,
    });
    if (!ok) return;
    invalidateCover(book.id);
    try { await deleteBookCascade(book.id); } catch (err) { console.error(err); toast('删除失败'); return; }
    closeSheet(true);
    toast('已删除');
    await refreshAll(app);
  }));
  wrap.appendChild(acts);

  openSheet({ title: masked ? '书籍详情' : '书籍详情', content: wrap, onClose: () => { /* 刷新由 refreshAll 完成 */ } });
}

/* ---------- 足迹（Tab 2） ---------- */

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

export function renderFootprint(host, app) {
  const prev = host.querySelector('.view-scroll');
  const prevScroll = prev ? prev.scrollTop : 0;
  host.innerHTML = '';
  const scroll = el('<div class="view-scroll"></div>');
  host.appendChild(scroll);
  const title = el('<h1 class="page-title"></h1>'); title.textContent = '足迹';
  scroll.appendChild(title);

  const books = app.books || [];
  const visible = books.filter((b) => !b.secret);
  const visibleIds = new Set(visible.map((b) => b.id));
  const stats = app.stats || { daily: {}, totalSeconds: 0 };
  const bookmarks = (app.bookmarks || []).filter((b) => visibleIds.has(b.bookId));

  /* 三格统计 */
  const grid = el('<div class="stats-grid"></div>');
  const parts = durationParts(stats.totalSeconds || 0);
  const cells = [
    { v: parts.value, u: parts.unit, label: '累计阅读' },
    { v: String(visible.filter((b) => b.finished).length), u: '本', label: '已读完' },
    { v: String(bookmarks.length), u: '条', label: '书签' },
  ];
  for (const c of cells) {
    const cell = el('<div class="stat-cell"></div>');
    const sv = el('<div class="sv"></div>');
    sv.textContent = c.v;
    const small = el('<small></small>'); small.textContent = c.u;
    sv.appendChild(small);
    const sl = el('<div class="sl"></div>'); sl.textContent = c.label;
    cell.appendChild(sv); cell.appendChild(sl);
    grid.appendChild(cell);
  }
  scroll.appendChild(grid);

  /* 本周阅读柱状图 */
  const week = el('<div class="card"></div>');
  const wt = el('<div class="card-title"></div>');
  const wtL = document.createElement('div'); wtL.textContent = '本周阅读';
  const wtR = el('<span></span>'); wtR.textContent = '最近 7 天';
  wt.appendChild(wtL); wt.appendChild(wtR);
  week.appendChild(wt);
  const bars = el('<div class="week-bars"></div>');
  const days = [];
  for (let off = -6; off <= 0; off++) {
    const key = dayKeyOffset(off);
    const sec = (stats.daily && stats.daily[key]) || 0;
    days.push({ key, sec, date: new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + off) });
  }
  const maxSec = Math.max(1, ...days.map((d) => d.sec));
  for (let i = 0; i < days.length; i++) {
    const d = days[i];
    const col = el(`<div class="wb${d.sec > 0 ? ' has' : ''}${i === days.length - 1 ? ' today' : ''}"></div>`);
    col.title = `${d.key} · ${d.sec > 0 ? fmtDuration(d.sec) : '没有阅读'}`;
    const bar = el('<div class="wb-bar"></div>');
    const pctH = d.sec > 0 ? Math.max(8, Math.round((d.sec / maxSec) * 100)) : 3;
    bar.style.height = `${pctH}%`;
    const lab = el('<div class="wb-label"></div>');
    lab.textContent = i === days.length - 1 ? '今天' : WEEKDAY[d.date.getDay()];
    col.appendChild(bar); col.appendChild(lab);
    bars.appendChild(col);
  }
  week.appendChild(bars);
  if (!(stats.totalSeconds > 0)) {
    const note = el('<div class="panel-sub" style="margin:8px 0 0"></div>');
    note.textContent = '开始阅读后，这里会出现你的阅读足迹。';
    week.appendChild(note);
  }
  scroll.appendChild(week);

  /* 最近阅读 */
  const recent = [...visible].filter((b) => (b.lastReadAt || 0) > 0).sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0)).slice(0, 5);
  if (recent.length) {
    const card = el('<div class="card"></div>');
    const ct = el('<div class="card-title"></div>');
    const ctL = document.createElement('div'); ctL.textContent = '最近阅读';
    ct.appendChild(ctL);
    card.appendChild(ct);
    const row = el('<div class="recent-scroll no-scrollbar"></div>');
    for (const b of recent) {
      const item = el('<button type="button" class="recent-item"></button>');
      const cov = el('<div class="rc-cover"></div>');
      cov.appendChild(coverEl(b, { small: true }));
      const t = el('<div class="rc-title"></div>'); t.textContent = isCoverMasked(b) ? '•••' : (b.title || '未命名');
      const p = el('<div class="rc-pct"></div>'); p.textContent = b.finished ? '已读完' : `${pct(ratioOf(b))}%`;
      item.appendChild(cov); item.appendChild(t); item.appendChild(p);
      item.addEventListener('click', () => app.openBook(b.id, {}));
      row.appendChild(item);
    }
    card.appendChild(row);
    scroll.appendChild(card);
  }

  /* 书签列表 */
  const bmCard = el('<div class="card"></div>');
  const bt = el('<div class="card-title"></div>');
  const btL = document.createElement('div'); btL.textContent = '书签';
  const btR = el('<span></span>'); btR.textContent = `${bookmarks.length} 条`;
  bt.appendChild(btL); bt.appendChild(btR);
  bmCard.appendChild(bt);
  if (!bookmarks.length) {
    const p = el('<div class="panel-sub" style="margin:0"></div>');
    p.textContent = '还没有书签。阅读时点底部的“书签”，把喜欢的那一页留下来。';
    bmCard.appendChild(p);
  } else {
    const listEl = el('<div class="bm-list"></div>');
    const sorted = [...bookmarks].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const bookById = new Map(books.map((b) => [b.id, b]));
    for (const bm of sorted) {
      const book = bookById.get(bm.bookId);
      if (!book) continue;
      const item = el('<div class="bm-item"></div>');
      const main = el('<button type="button" class="bm-main" style="text-align:left;background:none;border:0;padding:0;color:inherit;cursor:pointer"></button>');
      const bk = el('<div class="bm-book"></div>'); bk.textContent = book.title || '未命名';
      const ex = el('<div class="bm-excerpt"></div>'); ex.textContent = bm.excerpt || '（无摘录）';
      const meta = el('<div class="bm-meta"></div>');
      meta.textContent = `${bm.label || ''} · ${fmtRelTime(bm.createdAt)}`;
      main.appendChild(bk); main.appendChild(ex); main.appendChild(meta);
      main.addEventListener('click', () => app.openBook(book.id, { locator: bm.locator }));
      const del = el('<button type="button" class="bm-del" aria-label="删除书签"></button>');
      del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await dbDel('bookmarks', bm.id);
        toast('已删除书签');
        await refreshAll(app);
      });
      item.appendChild(main); item.appendChild(del);
      listEl.appendChild(item);
    }
    bmCard.appendChild(listEl);
  }
  scroll.appendChild(bmCard);

  requestAnimationFrame(() => { const cur = host.querySelector('.view-scroll'); if (cur) cur.scrollTop = prevScroll; });
}

export { bytesToSize, fmtDate, fmtDateTime, naturalCompare, dateKey };
