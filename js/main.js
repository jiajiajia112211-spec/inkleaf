// main.js — 启动、Tab 路由、导入面板、阅读统计计时、应用锁门禁、隐私遮罩、Service Worker 更新与主屏引导。

import {
  openDB, dbGetAll, kvGet, kvSet, dbGet, delMany, storageEstimate, storagePersisted, requestPersist as dbRequestPersist
} from './db.js';
import {
  dateKey, fmtDuration, clamp, bytesToSize, yieldMain
} from './util.js';
import {
  toast, openSheet, closeSheet, isSheetOpen, actionSheet, confirmDialog, closeTopOverlay, el
} from './ui.js';
import {
  S, loadSettings, saveSettings, applyAppearance, replaceSettings, isStandalone,
  renderMeTab, APP_VERSION
} from './settings.js';
import {
  loadSecurity, getSecurity, isAppLockEnabled, showLockScreen, autoLockDelayMs,
  engageMask, releaseMask, isMaskEngaged, isLockShowing, lockPrivateGroup,
  onPrivacyChange, renderSecuritySection, isPrivateUnlocked
} from './privacy.js';
import {
  renderLibrary, renderFootprint, showBookDetail, openAddSheet, getLibraryState,
  setLibraryGroup, invalidateCover
} from './library.js';
import {
  importFiles, importSamples, formatLabel
} from './import.js';
import {
  exportBackup as doExportBackup, restoreBackupFile, normalizeStats, buildBackup
} from './backup.js';
import {
  openReader, closeReader, isReaderOpen, isReaderIncognito, flushReaderSave
} from './reader.js';

let currentTab = 'library';
let booted = false;
let hiddenAt = 0;
let lastVisibleAt = 0;
let lastStatsSave = 0;
let samplesSeeding = false;

const views = { library: null, foot: null, me: null };

/* ============================================================
 * 应用对象（供 settings.js / library.js / privacy.js 回调）
 * ============================================================ */

const app = {
  books: [],
  groups: [],
  bookmarks: [],
  stats: { daily: {}, totalSeconds: 0 },
  storageInfo: { usage: 0, quota: 0, persisted: false },
  get settings() { return S; },

  async loadData() {
    const [books, groups, bookmarks, rawStats] = await Promise.all([
      dbGetAll('books'), dbGetAll('groups'), dbGetAll('bookmarks'), kvGet('stats', null),
    ]);
    app.books = (books || []).sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0) || (b.addedAt || 0) - (a.addedAt || 0));
    app.groups = groups || [];
    app.bookmarks = bookmarks || [];
    app.stats = normalizeStats(rawStats);
    return app;
  },
  async loadStorageInfo() {
    try {
      const [est, persisted] = await Promise.all([storageEstimate(), storagePersisted()]);
      app.storageInfo = { usage: est.usage || 0, quota: est.quota || 0, persisted: !!persisted };
    } catch {
      app.storageInfo = { usage: 0, quota: 0, persisted: false };
    }
    return app.storageInfo;
  },
  async refreshAll() {
    await app.loadData();
    renderCurrentTab();
  },
  refreshLibrary() { renderCurrentTab(); },
  refreshFootprint() { if (currentTab === 'foot') renderFootprint(views.foot, app); },
  async refreshMe() {
    await app.loadStorageInfo();
    if (currentTab === 'me') renderMeTab(views.me, app);
  },
  async afterSettingChange() {
    applyAppearance();
    await saveSettings();
    renderCurrentTab();
  },
  async applyBackupSettings(raw) {
    await replaceSettings(raw);
    applyAppearance();
  },
  onRestored: async () => {
    await app.loadData();
    renderCurrentTab();
  },
  pickFiles() {
    const input = document.getElementById('file-input');
    if (input) input.click();
  },
  async addSamples() {
    startSamplesImport(true);
  },
  openBook(bookId, opts) {
    openBookFlow(bookId, opts || {});
  },
  openDetail(bookId) {
    showBookDetail(bookId, app);
  },
  openPrivateGroup() {
    setLibraryGroup('private');
    switchTab('library');
  },
  exportBackup() {
    doExportBackup({}).catch((err) => console.warn(err));
  },
  restoreBackup() {
    const input = document.getElementById('restore-input');
    if (input) { input.value = ''; input.click(); }
  },
  async verifyLibrary() { await verifyLibraryFlow(); },
  async requestPersist() {
    const ok = await dbRequestPersist();
    toast(ok ? '已开启持久化存储' : '系统未授予持久化存储，仍可正常使用；建议定期导出备份');
    await app.loadStorageInfo();
    if (currentTab === 'me') renderMeTab(views.me, app);
  },
  showInstallGuide() { showInstallGuideSheet(); },
  showUpdateLog() { showUpdateLogSheet(); },
  showLicense() { showLicenseSheet(); },
  showPlatformNotes() { showPlatformNotesSheet(); },
};

/* ============================================================
 * 启动
 * ============================================================ */

async function boot() {
  views.library = document.getElementById('view-library');
  views.foot = document.getElementById('view-foot');
  views.me = document.getElementById('view-me');

  try { await loadSettings(); } catch (err) { console.warn('[墨页] 加载设置失败', err); }
  applyAppearance();
  try { await loadSecurity(); } catch (err) { console.warn('[墨页] 加载安全设置失败', err); }
  try { await openDB(); } catch (err) { console.error('[墨页] 打开数据库失败', err); }
  try { await app.loadData(); } catch (err) { console.warn('[墨页] 加载书库失败', err); }
  try { await app.loadStorageInfo(); } catch { /* ignore */ }

  bindGlobalUI();
  installMaskListeners();

  if (isAppLockEnabled()) {
    // 锁屏之下的书架先不渲染，避免敏感内容在锁屏后可见
    hideBoot();
    await showLockScreen({ reason: 'boot' });
    releaseMask();
  }

  // 首次启动：自动导入两本示例书（走真实导入管线）
  if (!samplesSeeding && await needsSeeding()) {
    samplesSeeding = true;
    await kvSet('samplesSeeded', true);
    try { await seedSamples(); } catch (err) { console.warn('[墨页] 示例书导入失败', err); }
    samplesSeeding = false;
  }
  try { await app.loadData(); } catch { /* ignore */ }
  renderCurrentTab();
  hideBoot();
  maybeShowHomeGuide();
  registerServiceWorker();

  booted = true;
  try { window.__ink = { app, version: APP_VERSION }; } catch { /* ignore */ }
}

function hideBoot() {
  const bootEl = document.getElementById('boot');
  if (!bootEl) return;
  bootEl.classList.add('fade');
  setTimeout(() => { try { bootEl.remove(); } catch { /* ignore */ } }, 220);
}

async function needsSeeding() {
  try {
    const seeded = await kvGet('samplesSeeded', false);
    if (seeded) return false;
    const books = await dbGetAll('books');
    return !books || books.length === 0;
  } catch { return false; }
}

async function seedSamples() {
  const res = await importSamples(app.books, {});
  if (res.ok && res.ok.length) {
    toast('已放入两本示例书，可在书架里删除');
  } else if (res.failed && res.failed.length) {
    console.warn('[墨页] 示例书导入失败', res.failed);
  }
}

/* ============================================================
 * 全局 UI 绑定
 * ============================================================ */

function bindGlobalUI() {
  // Tab 栏
  document.querySelectorAll('#tabbar .tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (tab) switchTab(tab);
    });
  });

  // 文件选择 -> 导入面板
  const fileInput = document.getElementById('file-input');
  if (fileInput) {
    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
      if (files.length) runImportPanel(files);
    });
  }
  // 恢复备份文件
  const restoreInput = document.getElementById('restore-input');
  if (restoreInput) {
    restoreInput.addEventListener('change', async () => {
      const file = restoreInput.files && restoreInput.files[0];
      restoreInput.value = '';
      if (!file) return;
      await restoreBackupFile(file, app);
    });
  }

  // 桌面键盘 Esc：关闭浮层
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (isReaderOpen()) return; // 阅读器自己处理
    closeTopOverlay();
  });

  // 隐私状态变化：若私密分组被重新锁定，退出私密分组并刷新界面
  onPrivacyChange(() => {
    const st = getLibraryState();
    if (st.group === 'private' && !isPrivateUnlocked()) {
      setLibraryGroup('all');
    }
    if (booted && !isReaderOpen() && currentTab === 'library') {
      renderLibrary(views.library, app);
    }
  });
}

function switchTab(tab) {
  if (!views[tab]) return;
  currentTab = tab;
  for (const key of Object.keys(views)) {
    views[key].classList.toggle('active', key === tab);
  }
  document.querySelectorAll('#tabbar .tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  renderCurrentTab();
}

function renderCurrentTab() {
  if (!booted && isAppLockEnabled() && isLockShowing()) return;
  if (currentTab === 'library') {
    if (views.library) renderLibrary(views.library, app);
  } else if (currentTab === 'foot') {
    if (views.foot) renderFootprint(views.foot, app);
  } else if (currentTab === 'me') {
    if (views.me) renderMeTab(views.me, app);
    app.loadStorageInfo().then(() => {
      if (currentTab === 'me' && views.me && document.querySelector('#view-me .view-scroll')) {
        // 仅当存储用量变化时刷新说明文字：简单重渲染（保留滚动）
        renderMeTab(views.me, app);
      }
    }).catch(() => {});
  }
}

/* ============================================================
 * 导入面板
 * ============================================================ */

function runImportPanel(files) {
  const states = files.map((f) => ({ name: f.name || '未命名文件', stage: '等待', pct: 0, status: 'wait' }));
  const wrap = el('<div class="import-panel"></div>');
  const summary = el('<div class="imp-summary"></div>');
  const list = el('<div class="imp-list"></div>');
  const actions = el('<div class="imp-actions"></div>');
  const stopBtn = el('<button type="button" class="btn block" style="flex:1">取消剩余</button>');
  actions.appendChild(stopBtn);
  wrap.appendChild(summary); wrap.appendChild(list); wrap.appendChild(actions);

  let cancelled = false;
  let finished = false;
  const rows = states.map((s) => {
    const item = el('<div class="imp-item"></div>');
    const top = el('<div class="imp-top"></div>');
    const name = el('<div class="imp-name"></div>'); name.textContent = s.name;
    const p = el('<div class="imp-pct"></div>'); p.textContent = '0%';
    top.appendChild(name); top.appendChild(p);
    const stage = el('<div class="imp-stage"></div>'); stage.textContent = '等待中';
    const bar = el('<div class="imp-bar"><i></i></div>');
    const inner = bar.querySelector('i');
    item.appendChild(top); item.appendChild(stage); item.appendChild(bar);
    list.appendChild(item);
    return { item, stage, p, inner, name };
  });
  summary.textContent = `准备导入 ${files.length} 个文件`;

  const sheet = openSheet({ title: '导入', content: wrap, dismissible: false });
  stopBtn.addEventListener('click', () => {
    if (finished) { closeSheet(false); return; }
    cancelled = true;
    stopBtn.textContent = '正在取消…';
    stopBtn.disabled = true;
    for (const r of rows) {
      const s = states[rows.indexOf(r)];
      if (s.status === 'wait' || s.status === 'run') {
        r.stage.textContent = '将取消';
      }
    }
  });

  const doneCount = () => states.filter((s) => s.status === 'ok' || s.status === 'err' || s.status === 'skip').length;

  const onItem = (index, patch) => {
    const s = states[index];
    const r = rows[index];
    if (!s || !r) return;
    if (patch.stage != null) { s.stage = patch.stage; r.stage.textContent = patch.stage; }
    if (patch.pct != null) { s.pct = patch.pct; r.p.textContent = `${Math.round(patch.pct)}%`; r.inner.style.width = `${Math.max(0, Math.min(100, patch.pct))}%`; }
    if (patch.status) {
      s.status = patch.status;
      r.item.classList.remove('run', 'ok', 'err', 'skip');
      if (patch.status === 'ok') r.item.classList.add('ok');
      else if (patch.status === 'err') r.item.classList.add('err');
      else if (patch.status === 'skip') r.item.classList.add('skip');
      else r.item.classList.add('run');
    }
    summary.textContent = `已处理 ${doneCount()} / ${files.length}` + (cancelled ? '（正在取消剩余）' : '');
  };

  importFiles(files, {
    existing: app.books,
    onItem,
    isCancelled: () => cancelled,
  }).then(async (res) => {
    finished = true;
    summary.textContent = `共 ${files.length} 个文件：成功 ${res.ok.length}，跳过 ${res.skipped.length}，失败 ${res.failed.length}`;
    // 失败明细
    if (res.failed.length) {
      const fails = el('<div class="imp-fails"></div>');
      fails.style.userSelect = 'text';
      fails.style.webkitUserSelect = 'text';
      for (const f of res.failed) {
        const line = el('<div></div>');
        const b = el('<b></b>'); b.textContent = f.name;
        line.appendChild(b);
        line.appendChild(document.createTextNode(`：${f.reason}`));
        fails.appendChild(line);
      }
      wrap.appendChild(fails);
    }
    if (res.warnings && res.warnings.length) {
      const note = el('<div class="imp-fails" style="background:var(--surface-2)"></div>');
      for (const w of res.warnings) {
        const line = el('<div></div>');
        line.textContent = `${w.name}：${w.warnings.join('；')}`;
        note.appendChild(line);
      }
      wrap.appendChild(note);
    }
    actions.innerHTML = '';
    const doneBtn = el('<button type="button" class="btn primary block" style="flex:1">完成</button>');
    doneBtn.addEventListener('click', () => closeSheet(false));
    actions.appendChild(doneBtn);

    if (res.ok.length) {
      try { await app.loadData(); } catch { /* ignore */ }
      // 新书归未分组：若当前在某个分组，提示
      const st = getLibraryState();
      if (st.group && st.group !== 'all' && res.ok.some((b) => !b.groupId)) {
        // 留在当前分组，仅提示
      }
    }
    // Toast 汇总
    if (res.skipped.length) {
      toast(`《${res.skipped[0].title}》已在书架中`);
    } else if (res.ok.length && res.failed.length) {
      toast(`已导入 ${res.ok.length} 本，${res.failed.length} 本失败`);
    } else if (res.ok.length) {
      toast(`已导入 ${res.ok.length} 本` + (res.cancelled ? '（已取消剩余）' : ''));
    } else if (res.failed.length) {
      toast('导入未完成，请查看失败原因');
    } else if (res.cancelled) {
      toast('已取消导入');
    }
    await app.loadData();
    renderCurrentTab();
  }).catch((err) => {
    console.error('[墨页] 导入异常', err);
    finished = true;
    summary.textContent = '导入中断，请重试';
    const doneBtn = el('<button type="button" class="btn primary block" style="flex:1">关闭</button>');
    doneBtn.addEventListener('click', () => closeSheet(false));
    actions.innerHTML = '';
    actions.appendChild(doneBtn);
  });
}

async function startSamplesImport(showPanel) {
  const { sampleTxt, sampleComic } = await import('./samples.js');
  const files = [];
  if (!(app.books || []).some((b) => b.sourceName === '纸上的灯.txt')) {
    try { files.push(sampleTxt()); } catch (err) { console.warn(err); }
  }
  if (!(app.books || []).some((b) => b.sourceName === '灯与狐狸.cbz')) {
    try { files.push(await sampleComic()); } catch (err) { console.warn(err); }
  }
  if (!files.length) { toast('示例书已经在书架中了'); return; }
  if (showPanel) {
    runImportPanel(files);
  } else {
    const res = await importSamples(app.books, {});
    await app.loadData();
    renderCurrentTab();
    if (res.ok.length) toast(`已添加 ${res.ok.length} 本示例书`);
    else toast('示例书导入失败');
  }
}

/* ============================================================
 * 打开书籍 / 阅读器上下文
 * ============================================================ */

function openBookFlow(bookId, opts) {
  if (isSheetOpen()) closeSheet(true);
  const ctx = {
    openDetail(id) { showBookDetail(id, app); },
    onOpen() { /* 阅读器已自行隐藏 Tab 栏 */ },
    onClose() {
      // 进度已写库，刷新书库与足迹
      app.refreshAll().catch((err) => console.warn(err));
    },
    statsStart(incognito) { readingStart(!!incognito); },
    statsStop() { readingStop(); },
    statsSettle() { readingSettle(); },
    statsSetIncognito(v) { readingSetIncognito(!!v); },
  };
  openReader(bookId, opts || {}, ctx).catch((err) => {
    console.error('[墨页] 打开阅读器失败', err);
    toast('打开失败，请重试');
  });
}

/* ============================================================
 * 阅读统计计时（15 秒累加一次，单次上限 20 秒；无痕暂停；不可见 / 锁定时不计）
 * ============================================================ */

const reading = {
  active: false, incognito: false, lastTick: 0, timer: null,
};

function addReadingSeconds(sec) {
  sec = Math.round(sec);
  if (sec <= 0) return;
  const key = dateKey();
  if (!app.stats.daily) app.stats.daily = {};
  app.stats.daily[key] = Math.min(86400, (app.stats.daily[key] || 0) + sec);
  app.stats.totalSeconds = (app.stats.totalSeconds || 0) + sec;
  scheduleStatsSave();
}

function scheduleStatsSave() {
  const now = Date.now();
  if (now - lastStatsSave > 800) saveStatsNow();
  else {
    clearTimeout(scheduleStatsSave._t);
    scheduleStatsSave._t = setTimeout(() => saveStatsNow(), 900);
  }
}

async function saveStatsNow() {
  lastStatsSave = Date.now();
  try { await kvSet('stats', { daily: { ...(app.stats.daily || {}) }, totalSeconds: app.stats.totalSeconds || 0 }); }
  catch (err) { console.warn('[墨页] 保存统计失败', err); }
}

function readingTick() {
  if (!reading.active) return;
  const now = Date.now();
  const elapsed = (now - reading.lastTick) / 1000;
  reading.lastTick = now;
  if (reading.incognito) return;
  if (document.visibilityState !== 'visible') return;
  if (isLockShowing()) return;
  addReadingSeconds(Math.min(20, Math.max(0, elapsed)));
}

function readingStart(incognito) {
  reading.active = true;
  reading.incognito = !!incognito;
  reading.lastTick = Date.now();
  if (reading.timer) clearInterval(reading.timer);
  reading.timer = setInterval(readingTick, 15000);
  // 兜底：状态变化时也同步一次
  readingTick();
}

function readingStop() {
  if (!reading.active) return;
  readingTick();
  reading.active = false;
  if (reading.timer) { clearInterval(reading.timer); reading.timer = null; }
  saveStatsNow();
}

function readingSettle() {
  if (!reading.active) return;
  readingTick();
  saveStatsNow();
}

function readingSetIncognito(v) {
  if (reading.active) readingTick();
  reading.incognito = !!v;
  reading.lastTick = Date.now();
  if (reading.active && !reading.incognito) saveStatsNow();
}

/* ============================================================
 * 隐私遮罩与自动锁定
 * ============================================================ */

function installMaskListeners() {
  // 首次加载时如果遮罩类意外存在，立即清理
  releaseMask();
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    // 同步加遮罩：应用切换器快照里不出现书名 / 封面 / 正文
    try { engageMask(); } catch (err) { console.warn(err); }
    try { if (isReaderOpen()) flushReaderSaveSafe(); } catch { /* ignore */ }
    readingTick();
    saveStatsNow();
  } else if (document.visibilityState === 'visible') {
    const now = Date.now();
    const elapsed = hiddenAt ? now - hiddenAt : 0;
    hiddenAt = 0;
    lastVisibleAt = now;
    const delay = autoLockDelayMs();
    const needLock = isAppLockEnabled() && elapsed >= delay;
    if (needLock) {
      // 先在遮罩下挂载锁屏，再移除遮罩
      const p = showLockScreen({ reason: 'resume' });
      releaseMask();
      p.then(() => {
        releaseMask();
        privUnlockedRefresh();
      }).catch(() => { releaseMask(); });
    } else {
      releaseMask();
    }
  }
}

function flushReaderSaveSafe() {
  // 通过阅读器公开接口落盘
  try {
    const mod = readerFlushRef;
    if (mod) mod();
  } catch { /* ignore */ }
}
let readerFlushRef = null;

function onPageHide() {
  try { engageMask(); } catch { /* ignore */ }
  try { if (readerFlushRef) readerFlushRef(); } catch { /* ignore */ }
  if (reading.active) readingSettle();
}

function privUnlockedRefresh() {
  // 解锁后刷新私密分组状态
  if (booted && !isReaderOpen()) {
    app.refreshAll().catch(() => {});
  }
}

/* ============================================================
 * 存储管理：校验书库（清理孤儿）
 * ============================================================ */

async function verifyLibraryFlow() {
  try {
    const books = await dbGetAll('books');
    const liveIds = new Set(books.map((b) => b.id));
    const [contents, assets, pages, bookmarks] = await Promise.all([
      dbGetAll('contents'), dbGetAll('assets'), dbGetAll('pages'), dbGetAll('bookmarks'),
    ]);
    const dels = [];
    let orphanContents = 0, orphanAssets = 0, orphanPages = 0, orphanBm = 0;
    const liveWithContent = new Set();
    for (const c of contents) {
      if (!c || !liveIds.has(c.bookId)) { dels.push({ store: 'contents', key: c.bookId }); orphanContents++; }
      else liveWithContent.add(c.bookId);
    }
    for (const a of assets) {
      if (!a || !liveIds.has(a.bookId)) { dels.push({ store: 'assets', key: [a.bookId, a.path] }); orphanAssets++; }
    }
    for (const p of pages) {
      if (!p || !liveIds.has(p.bookId)) { dels.push({ store: 'pages', key: [p.bookId, p.index] }); orphanPages++; }
    }
    for (const b of bookmarks) {
      if (!b || !liveIds.has(b.bookId)) { dels.push({ store: 'bookmarks', key: b.id }); orphanBm++; }
    }
    if (!dels.length) {
      await confirmDialog({ title: '校验书库', message: '书库完好，没有发现孤儿记录。', confirmText: '好的', cancelText: '关闭' });
      return;
    }
    // 分批清理，避免单事务过大
    const total = dels.length;
    for (let i = 0; i < dels.length; i += 200) {
      await delMany(dels.slice(i, i + 200));
    }
    await app.loadStorageInfo();
    await app.refreshAll();
    const parts = [];
    if (orphanContents) parts.push(`正文 ${orphanContents}`);
    if (orphanAssets) parts.push(`图片资源 ${orphanAssets}`);
    if (orphanPages) parts.push(`漫画页 ${orphanPages}`);
    if (orphanBm) parts.push(`书签 ${orphanBm}`);
    await confirmDialog({
      title: '校验书库',
      message: `已清理 ${total} 条孤儿记录（${parts.join('、')}）。`,
      confirmText: '好的', cancelText: '关闭',
    });
  } catch (err) {
    console.error('[墨页] 校验书库失败', err);
    toast('校验失败，请重试');
  }
}

/* ============================================================
 * 添加到主屏幕引导
 * ============================================================ */

function maybeShowHomeGuide() {
  if (isStandalone()) return;
  let dismissedAt = 0;
  try { dismissedAt = Number(localStorage.getItem('inkleaf.homeGuideDismissedAt') || 0); } catch { /* ignore */ }
  if (dismissedAt && Date.now() - dismissedAt < 7 * 86400000) return;
  const host = document.getElementById('home-guide');
  if (!host) return;
  host.innerHTML = '';
  const text = el('<div class="hg-text"></div>');
  const b = el('<b></b>'); b.textContent = '添加到主屏幕';
  text.appendChild(b);
  text.appendChild(document.createTextNode('，像 App 一样离线阅读'));
  const go = el('<button type="button" class="hg-go">查看</button>');
  const x = el('<button type="button" class="hg-x" aria-label="关闭">×</button>');
  host.appendChild(text); host.appendChild(go); host.appendChild(x);
  host.classList.remove('hidden');
  go.addEventListener('click', () => showInstallGuideSheet());
  x.addEventListener('click', () => {
    host.classList.add('hidden');
    try { localStorage.setItem('inkleaf.homeGuideDismissedAt', String(Date.now())); } catch { /* ignore */ }
  });
}

function showInstallGuideSheet() {
  const wrap = el('<div></div>');
  const steps = el('<ol class="steps-list"></ol>');
  for (const s of [
    '在 Safari 中打开本页，点击底部的「分享」按钮',
    '向下滑动，找到并点击「添加到主屏幕」',
    '确认名称为「墨页」，点击右上角「添加」',
    '从主屏幕图标启动，再在 App 里导入你的书',
  ]) {
    const li = document.createElement('li'); li.textContent = s; steps.appendChild(li);
  }
  wrap.appendChild(steps);
  const note = el('<div class="steps-note"></div>');
  note.textContent = '重要：Safari 标签页与主屏幕 App 的本地数据相互隔离。在 Safari 里导入的书不会出现在主屏幕 App 中——请先添加到主屏幕，再从主屏 App 里导入。删除主屏幕图标会连带清除其中的全部书库与进度，重要进度请在「我的 → 导出备份」中保存。';
  wrap.appendChild(note);
  openSheet({ title: '添加到主屏幕', content: wrap, onClose: () => { if (!isStandalone()) { const host = document.getElementById('home-guide'); if (host) host.classList.add('hidden'); try { localStorage.setItem('inkleaf.homeGuideDismissedAt', String(Date.now())); } catch { /* ignore */ } } } });
}

/* ============================================================
 * 关于：更新日志 / 许可 / 平台限制
 * ============================================================ */

function sheetText(title, paragraphs) {
  const wrap = el('<div></div>');
  for (const p of paragraphs) {
    const div = el('<p style="margin:0 0 10px;font-size:13.5px;line-height:1.7;color:var(--text-2)"></p>');
    if (typeof p === 'string') div.textContent = p;
    else { div.innerHTML = ''; div.appendChild(p); }
    wrap.appendChild(div);
  }
  openSheet({ title, content: wrap });
}

function showUpdateLogSheet() {
  const wrap = el('<div></div>');
  const card = el('<div class="about-card"></div>');
  card.innerHTML = '<div class="ab-icon"><img src="./icons/icon-192.png" alt=""></div><div class="ab-name">墨页</div><div class="ab-ver">v' + APP_VERSION + '</div><div class="ab-desc">本地优先的小说与漫画阅读器，离线可用，数据只留在本机。</div>';
  wrap.appendChild(card);
  const list = el('<div class="list-group"></div>');
  const row = el('<div class="list-row" style="display:block;padding:12px 14px"></div>');
  const t = el('<div style="font-size:14px;font-weight:600;margin-bottom:4px"></div>'); t.textContent = 'v1.0.0 · 首个版本';
  const d = el('<div style="font-size:12.5px;line-height:1.7;color:var(--text-2)"></div>');
  d.textContent = '书架与分组管理、TXT / EPUB / ZIP / CBZ 导入、文字分页与上下滚动阅读、漫画阅读（适宽 / 适高 / 完整、缩放、预读、日漫方向、横屏双页）、样式与设置面板、目录 / 书签 / 进度、足迹统计、应用锁与私密分组、无痕阅读、隐私封面、应用切换遮罩、备份与恢复、离线可用。';
  row.appendChild(t); row.appendChild(d);
  list.appendChild(row);
  wrap.appendChild(list);
  openSheet({ title: '更新日志', content: wrap });
}

function showLicenseSheet() {
  sheetText('开源许可', [
    '墨页自身代码以仓库内 LICENSE 为准。',
    '第三方代码：fflate（MIT License）— 用于浏览器内离线解压 ZIP / EPUB / CBZ。版权归 101arrowz 及贡献者所有，许可原文见仓库 vendor/fflate.LICENSE。',
    '图标为原创矢量图形，未使用任何第三方图片、字体文件或音频素材。示例书《纸上的灯》与《灯与狐狸》均为本项目原创并在运行时生成。',
  ]);
}

function showPlatformNotesSheet() {
  sheetText('平台限制说明', [
    '1. 必须通过 HTTPS（或 localhost）访问：Service Worker 只在安全上下文注册，file:// 双击打开无法离线运行。',
    '2. Safari 标签页与主屏幕 App 的数据相互隔离：在 Safari 里导入的书不会出现在桌面 App。请先添加到主屏幕，再在 App 内导入书。',
    '3. 删除主屏幕图标会连带清除该 App 的全部本地数据；更换仓库名或域名等同于换了新站点。重要进度请用「导出备份」保存 JSON。',
    '4. 系统可能在存储紧张时回收本地数据：首次导入后会申请持久化存储，但仍建议留有备份。',
    '5. 无法阻止截屏 / 录屏；无法隐藏系统状态栏与底部 Home 横条（只能适配安全区）；没有触感反馈 API；无法后台下载或后台计时。隐私模式是界面级与访问控制级保护，不是内容加密。',
    '6. 不能直接浏览 iCloud 云盘目录：只能通过系统文件选择器选择文件（支持多选）。',
    '7. 面容 / 指纹解锁仅在平台认证器可用且注册成功时显示；任何一步失败都会静默降级为数字密码。',
  ]);
}

/* ============================================================
 * Service Worker 注册与更新
 * ============================================================ */

let swRefreshing = false;

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const proto = location.protocol;
  const okProto = proto === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!okProto) return;

  // 注意：首次安装时 clients.claim() 同样会触发 controllerchange；只有用户点了「立即更新」
  // 才刷新页面，避免打断首次访问中的导入或阅读。
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!swRefreshing) return;
    location.reload();
  });

  navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
    const offerUpdate = (worker) => {
      if (!worker || !navigator.serviceWorker.controller) return;
      toast('新版本已就绪', {
        sticky: true,
        actionLabel: '立即更新',
        onAction: () => {
          swRefreshing = true;
          try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch (err) { console.warn(err); }
        },
      });
    };
    if (reg.waiting) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(nw);
      });
    });
    // 回到前台时检查更新（只影响当前上下文）
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') { try { reg.update(); } catch { /* ignore */ } }
    });
  }).catch((err) => {
    console.warn('[墨页] Service Worker 注册失败', err && err.message);
  });
}

/* ============================================================
 * 启动
 * ============================================================ */

readerFlushRef = flushReaderSave;

document.addEventListener('visibilitychange', onVisibilityChange);
window.addEventListener('pagehide', onPageHide);
window.addEventListener('beforeunload', () => { try { if (isReaderOpen()) flushReaderSave(); } catch { /* ignore */ } });

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { boot(); });
} else {
  boot();
}

// 防止未捕获的 Promise 错误静默丢失
window.addEventListener('unhandledrejection', (e) => {
  console.warn('[墨页] 未处理的异步错误', e.reason && e.reason.message ? e.reason.message : e.reason);
});
