/* 无头浏览器端到端冒烟测试（开发用，不参与站点运行）
 * 用法：node tools/e2e.mjs [baseUrl]
 * 依赖本机 Playwright 的 chromium，或 PLAYWRIGHT_MODULES 指定的 node_modules。
 */
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';

const BASE = process.argv[2] || 'http://127.0.0.1:8137/';
const require = createRequire(import.meta.url);

function loadPlaywright() {
  const cands = ['playwright-core', 'playwright'];
  const dirs = [process.env.PLAYWRIGHT_MODULES, 'D:/AI/comic-IOS/tools/node_modules'].filter(Boolean);
  for (const d of dirs) {
    for (const m of cands) {
      try { return require(join(d, m)); } catch { /* next */ }
    }
  }
  for (const m of cands) { try { return require(m); } catch { /* next */ } }
  throw new Error('找不到 playwright-core');
}

function findChromium() {
  const roots = [join(os.homedir(), 'AppData', 'Local', 'ms-playwright'), join(os.homedir(), 'Library', 'Caches', 'ms-playwright')];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const dirs = readdirSync(root).filter((n) => n.startsWith('chromium-')).sort().reverse();
    for (const d of dirs) {
      for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux/chrome']) {
        const p = join(root, d, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureHud(page) {
  const off = await page.evaluate(() => {
    const r = document.getElementById('reader');
    return !!r && !r.classList.contains('hidden') && r.classList.contains('hud-off');
  });
  if (off) {
    await page.touchscreen.tap(195, 330);
    await sleep(380);
  }
  return !(await page.evaluate(() => document.getElementById('reader').classList.contains('hud-off')));
}

async function finishImport(page) {
  const btn = page.locator('#sheet-host button', { hasText: '完成' });
  for (let i = 0; i < 40 && !(await btn.count()); i++) await sleep(150);
  if (await btn.count()) await btn.first().click();
  await page.waitForFunction(() => document.getElementById('sheet-host').classList.contains('hidden'), null, { timeout: 5000 });
  await sleep(350);
}

async function main() {
  const { chromium } = loadPlaywright();
  const exe = findChromium();
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    locale: 'zh-CN',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));

  /* ---------- 1. 启动 ---------- */
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__ink, null, { timeout: 15000 });
  await page.waitForFunction(() => !document.getElementById('boot'), null, { timeout: 5000 }).catch(() => {});
  check('启动：window.__ink 就绪', true, 'version=' + await page.evaluate(() => window.__ink.version));
  check('启动：启动占位已移除', !(await page.evaluate(() => !!document.getElementById('boot'))));
  await sleep(300);

  /* ---------- 2. 示例书自动导入 ---------- */
  await page.waitForFunction(() => (window.__ink.app.books || []).length >= 2, null, { timeout: 15000 });
  const seedTitles = await page.evaluate(() => window.__ink.app.books.map((b) => b.title + ':' + b.format));
  check('示例书：自动导入 2 本', seedTitles.length === 2 && seedTitles.some((t) => t.includes('纸上的灯')) && seedTitles.some((t) => t.includes('灯与狐狸')), seedTitles.join(' | '));
  await page.waitForSelector('.book-card', { timeout: 5000 });
  check('书架：渲染书籍卡片', (await page.locator('.book-card').count()) === 2);

  // 关闭主屏引导条
  if (await page.locator('#home-guide .hg-x').count()) await page.locator('#home-guide .hg-x').click();
  await sleep(200);

  /* ---------- 3. 文字阅读器：打开 / 翻页 / 目录 / 书签 / 样式面板 ---------- */
  await page.locator('.book-card', { hasText: '纸上的灯' }).first().click();
  await page.waitForSelector('#reader:not(.hidden) .r-flow', { timeout: 8000 });
  await sleep(500);
  const meta1 = (await page.locator('#reader .r-meta-page').innerText()).trim();
  check('文字阅读器：分页容器已挂载', /第\s*\d+\s*\/\s*\d+/.test(meta1), meta1);
  const blocks = await page.locator('#reader .r-flow .r-para, #reader .r-flow p, #reader .r-flow h1, #reader .r-flow h2').count();
  check('文字阅读器：正文已渲染', blocks > 0, 'blocks=' + blocks);

  // 翻页（键盘方向键），等待变化
  await page.keyboard.press('ArrowRight');
  await sleep(450);
  const meta2 = (await page.locator('#reader .r-meta-page').innerText()).trim();
  const ch2 = (await page.locator('#reader .r-meta-chapter').innerText()).trim();
  check('文字阅读器：可翻页', meta1 !== meta2, `${meta1} → ${meta2}（${ch2}）`);

  // 目录
  await ensureHud(page);
  await page.locator('#reader .r-tool[aria-label="目录"]').click();
  await page.waitForSelector('#reader .toc.show', { timeout: 4000 });
  const tocCount = await page.locator('#reader .toc .toc-item').count();
  check('目录：抽屉打开且章节数正确', tocCount === 3, 'chapters=' + tocCount);
  await page.locator('#reader .toc .toc-item').nth(2).click();
  await sleep(500);
  const chAfterToc = (await page.locator('#reader .r-meta-chapter').innerText()).trim();
  check('目录：点击可跳转章节', chAfterToc.includes('第三') || chAfterToc.includes('3'), chAfterToc);

  // 书签
  await ensureHud(page);
  const bmBefore = await page.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('inkleaf'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return await new Promise((res) => { const tx = db.transaction('bookmarks', 'readonly'); const rq = tx.objectStore('bookmarks').getAll(); rq.onsuccess = () => res(rq.result.length); });
  });
  await page.locator('#reader .r-tool[aria-label="书签"]').click();
  await sleep(500);
  const bmAfter = await page.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('inkleaf'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return await new Promise((res) => { const tx = db.transaction('bookmarks', 'readonly'); const rq = tx.objectStore('bookmarks').getAll(); rq.onsuccess = () => res(rq.result.length); });
  });
  check('书签：添加成功并落库', bmAfter === bmBefore + 1, `${bmBefore} → ${bmAfter}`);

  // 样式面板
  await ensureHud(page);
  await page.locator('#reader .r-tool[aria-label="样式"]').click();
  await page.waitForSelector('#sheet-host:not(.hidden) .sheet.r-sheet', { timeout: 4000 });
  check('样式面板：打开', true, await page.locator('#sheet-host .sheet-body').evaluate((n) => n.id || n.className));
  await page.locator('#sheet-host .sheet-head button[aria-label="关闭"]').click();
  await sleep(400);

  // 夜间切换
  await ensureHud(page);
  const rtBefore = await page.evaluate(() => document.getElementById('reader').getAttribute('data-rt'));
  await page.locator('#reader .r-tool[aria-label="夜间 / 日间切换"]').click();
  await sleep(250);
  const rtAfter = await page.evaluate(() => document.getElementById('reader').getAttribute('data-rt'));
  check('夜间切换：主题变化', rtBefore !== rtAfter, `${rtBefore} → ${rtAfter}`);
  await page.locator('#reader .r-tool[aria-label="夜间 / 日间切换"]').click();
  await sleep(200);

  // 设置面板
  await ensureHud(page);
  await page.locator('#reader .r-tool[aria-label="设置"]').click();
  await page.waitForSelector('#sheet-host:not(.hidden) .sheet', { timeout: 4000 });
  check('阅读设置面板：打开', true);
  await page.locator('#sheet-host .sheet-head button[aria-label="关闭"]').click();
  await sleep(400);

  // 关闭阅读器并验证进度落盘
  await ensureHud(page);
  await page.locator('#reader .r-ghost-btn[aria-label="返回书架"]').click();
  await page.waitForFunction(() => document.getElementById('reader').classList.contains('hidden'), null, { timeout: 4000 });
  await sleep(900);
  const prog1 = await page.evaluate(() => {
    const b = window.__ink.app.books.find((x) => x.title.includes('纸上的灯'));
    return b && b.progress ? JSON.stringify(b.progress) : null;
  });
  check('进度：关闭后写回书籍记录', !!prog1, String(prog1).slice(0, 120));

  // 重新打开应恢复位置（不是从头）
  await page.locator('.book-card', { hasText: '纸上的灯' }).first().click();
  await page.waitForSelector('#reader:not(.hidden) .r-flow', { timeout: 8000 });
  await sleep(600);
  await ensureHud(page);
  const chRe = (await page.locator('#reader .r-meta-chapter').innerText()).trim();
  check('进度：重新打开恢复到上次章节', chRe.includes('第三') || chRe.includes('3'), chRe);
  await ensureHud(page);
  await page.locator('#reader .r-ghost-btn[aria-label="返回书架"]').click();
  await page.waitForFunction(() => document.getElementById('reader').classList.contains('hidden'), null, { timeout: 4000 });
  await sleep(700);

  /* ---------- 4. 漫画阅读器 ---------- */
  await page.locator('.book-card', { hasText: '灯与狐狸' }).first().click();
  await page.waitForSelector('#reader:not(.hidden) .comic-view', { timeout: 8000 });
  await page.waitForSelector('#reader .comic-stage img', { timeout: 8000 });
  await sleep(700);
  await ensureHud(page);
  const cmeta1 = (await page.locator('#reader .r-meta-page').innerText()).trim();
  const imgOk = await page.evaluate(() => { const im = document.querySelector('#reader .comic-stage img'); return !!im && im.naturalWidth > 0; });
  check('漫画阅读器：图片加载成功', imgOk, cmeta1);
  await page.keyboard.press('ArrowRight');
  await sleep(700);
  const cmeta2 = (await page.locator('#reader .r-meta-page').innerText()).trim();
  check('漫画阅读器：可翻页', cmeta1 !== cmeta2, `${cmeta1} → ${cmeta2}`);
  await ensureHud(page);
  await page.locator('#reader .r-ghost-btn[aria-label="返回书架"]').click();
  await page.waitForFunction(() => document.getElementById('reader').classList.contains('hidden'), null, { timeout: 4000 });
  await sleep(700);

  /* ---------- 5. 导入：TXT + 极简 EPUB ---------- */
  const txt = '书名：测试导入\n作者：验证员\n\n第一章 开端\n这是导入的测试文本第一段。\n\n第二章 继续\n这是导入的测试文本第二段，内容足够长以形成可阅读的段落。\n';
  await page.setInputFiles('#file-input', { name: '导入测试.txt', mimeType: 'text/plain', buffer: Buffer.from(txt, 'utf8') });
  await page.waitForFunction(() => (window.__ink.app.books || []).some((b) => b.title === '测试导入'), null, { timeout: 10000 });
  check('导入：TXT 导入成功并解析元数据', true, JSON.stringify(await page.evaluate(() => { const b = window.__ink.app.books.find((x) => x.title === '测试导入'); return { author: b.author, format: b.format, chapters: b.chapters }; })));
  await finishImport(page);

  // 极简 EPUB（含一章 + 一张图）
  const fflate = await import(pathToFileURL(join(process.cwd(), 'vendor', 'fflate.module.js')).href);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const enc = new TextEncoder();
  const epubFiles = {
    'mimetype': [enc.encode('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': [enc.encode(`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`)],
    'OEBPS/content.opf': [enc.encode(`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>测试EPUB</dc:title><dc:creator>制作者</dc:creator><dc:language>zh</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/><item id="img1" href="Images/pic.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/></spine></package>`)],
    'OEBPS/nav.xhtml': [enc.encode(`<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>导航</title></head><body><nav epub:type="toc"><ol><li><a href="Text/ch1.xhtml">第一章 电子书</a></li></ol></nav></body></html>`)],
    'OEBPS/Text/ch1.xhtml': [enc.encode(`<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title><script>window.__evil=1</script></head><body><h1>第一章 电子书</h1><p onclick="alert(1)">这是 EPUB 正文段落。</p><p><img src="../Images/pic.png" alt="插图"/></p><p><a href="https://example.com/x">外部链接</a></p></body></html>`)],
    'OEBPS/Images/pic.png': [png],
  };
  const epubObj = {};
  for (const [k, v] of Object.entries(epubFiles)) epubObj[k] = new File([v[0]], k);
  const zipped = fflate.zipSync ? null : null;
  // zipSync 需要 Uint8Array 映射
  const zipInput = {};
  for (const [k, v] of Object.entries(epubFiles)) zipInput[k] = typeof v[1] !== 'undefined' ? v : v[0];
  const epubBuf = Buffer.from(fflate.zipSync(zipInput, { level: 6 }));
  await page.setInputFiles('#file-input', { name: '测试电子书.epub', mimeType: 'application/epub+zip', buffer: epubBuf });
  await page.waitForFunction(() => (window.__ink.app.books || []).some((b) => b.title === '测试EPUB'), null, { timeout: 12000 }).catch(() => {});
  const epubBook = await page.evaluate(() => { const b = window.__ink.app.books.find((x) => x.title === '测试EPUB'); return b ? { format: b.format, author: b.author, chapters: b.chapters } : null; });
  check('导入：EPUB 导入成功', !!epubBook, JSON.stringify(epubBook));
  await finishImport(page);
  if (epubBook) {
    await page.locator('.book-card', { hasText: '测试EPUB' }).first().click();
    await page.waitForSelector('#reader:not(.hidden) .r-flow', { timeout: 8000 });
    await sleep(600);
    const html = await page.locator('#reader .r-flow').innerHTML();
    check('EPUB：正文渲染且脚本/事件被净化', html.includes('这是 EPUB 正文段落') && !html.includes('__evil') && !html.includes('onclick'), 'len=' + html.length);
    const imgRes = await page.evaluate(() => { const im = document.querySelector('#reader .r-flow img'); return im ? { ok: im.naturalWidth > 0, src: im.src.slice(0, 20) } : null; });
    check('EPUB：本地插图替换为 blob 并加载', !!imgRes && imgRes.ok && imgRes.src.startsWith('blob:'), JSON.stringify(imgRes));
    check('EPUB：外链已处理为不可点击', !html.includes('example.com/x"'));
    await ensureHud(page);
    await page.locator('#reader .r-ghost-btn[aria-label="返回书架"]').click();
    await page.waitForFunction(() => document.getElementById('reader').classList.contains('hidden'), null, { timeout: 4000 });
    await sleep(600);
  }

  /* ---------- 6. 恢复备份文件（构造一份最小备份） ---------- */
  const backup = {
    app: 'inkleaf', version: 1, exportedAt: new Date().toISOString(),
    settings: { app: { theme: 'dark' } }, stats: { totalSeconds: 123, days: {} }, groups: [{ id: 'g1', name: '备份分组' }],
    books: [{ title: '纸上的灯', author: '佚名', format: 'txt', size: 0, groupId: 'g1', progress: { locator: { chapter: 0, block: 0, char: 0 }, ratio: 0.42, updatedAt: Date.now() }, bookmarks: [{ locator: { chapter: 0, block: 0, char: 0 }, label: '备份书签', excerpt: '备份书签摘录', createdAt: 1700000000123 }] }],
  };
  // 先拿到真实的纸上的灯 size
  backup.books[0].size = await page.evaluate(() => { const b = window.__ink.app.books.find((x) => x.title.includes('纸上的灯')); return b ? b.size : 0; });
  await page.setInputFiles('#restore-input', { name: '备份.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup), 'utf8') });
  const dlg = await page.waitForSelector('#dialog-host:not(.hidden) .dialog', { timeout: 5000 }).catch(() => null);
  check('恢复：弹出确认框', !!dlg);
  if (dlg) {
    const confirmBtn = page.locator('#dialog-host .dialog button', { hasText: /恢复|确定|继续/ }).last();
    await confirmBtn.click();
    await sleep(1500);
    const restored = await page.evaluate(() => {
      const b = window.__ink.app.books.find((x) => x.title.includes('纸上的灯'));
      const g = (window.__ink.app.groups || []).find((x) => x.id === (b && b.groupId));
      return { ratio: b && b.progress && b.progress.ratio, gid: b && b.groupId, gname: g && g.name, stats: window.__ink.app.stats && window.__ink.app.stats.totalSeconds };
    });
    check('恢复：进度/分组/统计已合并', restored.ratio === 0.42 && restored.gname === '备份分组' && restored.stats === 123, JSON.stringify(restored));
  }

  /* ---------- 7. 搜索 ---------- */
  await page.locator('.lib-head button[aria-label="搜索"]').click();
  await page.waitForSelector('.search-box input', { timeout: 3000 });
  await page.locator('.search-box input').fill('狐狸');
  await sleep(450);
  const searchCount = await page.locator('.book-card').count();
  check('搜索：按关键词过滤', searchCount === 1, 'cards=' + searchCount);
  await page.locator('.search-cancel').click();
  await sleep(250);

  /* ---------- 8. 我的：隐私面板 / 设置 ---------- */
  await page.locator('#tabbar .tab[data-tab="me"]').click();
  await page.waitForSelector('#view-me:not(.hidden)', { timeout: 4000 });
  const meText = await page.locator('#view-me').innerText();
  check('我的：设置与隐私分区渲染', meText.includes('隐私与安全') && meText.includes('存储与备份'), (meText.includes('隐私与安全') ? 'ok' : 'no-隐私') + '/' + (meText.includes('存储与备份') ? 'ok' : 'no-存储') + ' len=' + meText.length);
  // 开启隐私模式，验证隐私封面
  const privRow = page.locator('#view-me .list-row, #view-me .switch-row, #view-me *', { hasText: '隐私模式' }).first();
  check('我的：存在隐私模式开关', (await privRow.count()) > 0);
  // 足迹
  await page.locator('#tabbar .tab[data-tab="foot"]').click();
  await page.waitForSelector('#view-foot:not(.hidden)', { timeout: 4000 });
  const footText = await page.locator('#view-foot').innerText();
  const bmCount = await page.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('inkleaf'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return await new Promise((res) => { const tx = db.transaction('bookmarks', 'readonly'); const rq = tx.objectStore('bookmarks').getAll(); rq.onsuccess = () => res(rq.result.filter((b) => b.label === '备份书签').length); });
  });
  check('足迹：统计与书签渲染', footText.includes('累计阅读') && bmCount === 1, '累计=' + footText.includes('累计阅读') + ' 备份书签=' + bmCount);
  await page.locator('#tabbar .tab[data-tab="library"]').click();
  await sleep(300);

  /* ---------- 9. 导出备份（下载） ---------- */
  const dlPromise = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
  await page.evaluate(() => window.__ink.app.exportBackup({ download: true }));
  const dl = await dlPromise;
  if (dl) {
    const p = await dl.path();
    const j = JSON.parse(readFileSync(p, 'utf8'));
    check('备份：导出 JSON 结构正确', j.app === 'inkleaf' && Array.isArray(j.books) && j.books.length >= 4, `books=${j.books.length}, file=${dl.suggestedFilename()}`);
  } else {
    check('备份：导出 JSON 结构正确', false, '未捕获到下载事件（可能触发了分享）');
  }

  /* ---------- 10. 应用锁：设密码 → 锁屏 → 解锁 ---------- */
  // 用键盘输入走完整流程
  await page.locator('#tabbar .tab[data-tab="me"]').click();
  await sleep(350);
  const lockRow = page.locator('#view-me .list-row', { hasText: '应用锁' }).first();
  if (await lockRow.count()) {
    await lockRow.click();
    await page.waitForSelector('#lock-host:not(.hidden) .lk-key', { timeout: 4000 }).catch(() => {});
    await sleep(400);
    const key = (d) => page.locator(`#lock-host .lk-key[aria-label="${d}"]`).first();
    for (const d of ['1', '2', '3', '4']) { await key(d).click(); await sleep(60); }
    await sleep(500);
    for (const d of ['1', '2', '3', '4']) { await key(d).click(); await sleep(60); }
    await sleep(900);
    const sec = await page.evaluate(async () => { const m = await import('./js/privacy.js'); return { enabled: m.isAppLockEnabled(), locked: m.isLockShowing(), digits: m.getSecurity().digits }; });
    check('应用锁：设置密码流程完成', sec.enabled === true && sec.digits === 4, JSON.stringify(sec));
    // 手动上锁：我的 → 应用锁 → 立即锁定
    await page.locator('#tabbar .tab[data-tab="me"]').click();
    await sleep(350);
    await page.locator('#view-me .list-row', { hasText: '应用锁' }).first().click();
    await page.waitForSelector('#sheet-host:not(.hidden) .action-sheet, #sheet-host:not(.hidden) .as-item, #sheet-host:not(.hidden) .sheet', { timeout: 4000 }).catch(() => {});
    await sleep(400);
    await page.locator('#sheet-host button', { hasText: '立即锁定' }).first().click();
    await sleep(600);
    const lockShown = await page.locator('#lock-host:not(.hidden) .lk-key').count();
    check('应用锁：手动上锁显示锁屏', lockShown > 0, 'keys=' + lockShown);
    for (const d of ['1', '2', '3', '4']) { await key(d).click(); await sleep(60); }
    await sleep(1200);
    const unlocked = await page.evaluate(async () => { const m = await import('./js/privacy.js'); return { locked: m.isLockShowing(), enabled: m.isAppLockEnabled() }; });
    check('应用锁：输入正确密码解锁', unlocked.locked === false && unlocked.enabled === true, JSON.stringify(unlocked));
  } else {
    check('应用锁：设置密码流程完成', false, '未找到应用锁入口');
  }

  /* ---------- 11. Service Worker 与离线 ---------- */
  const sw = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return { supported: false };
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 30000))]);
    if (!reg) return { supported: true, ready: false };
    const keys = await caches.keys();
    let cached = 0;
    const c = await caches.open('inkleaf-shell-v1.0.2');
    cached = (await c.keys()).length;
    return { supported: true, ready: true, active: !!reg.active, controller: !!navigator.serviceWorker.controller, keys, cached };
  });
  check('SW：已注册并激活', !!sw.ready && sw.active, JSON.stringify(sw));
  check('SW：缓存名与条目数正确', (sw.keys || []).includes('inkleaf-shell-v1.0.2') && sw.cached === 27, `cached=${sw.cached}`);

  // 首次安装：全新上下文里 SW 接管（clients.claim）不应触发页面刷新
  {
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ctx2.addInitScript(() => {
      const n = Number(sessionStorage.getItem('__e2eNav') || 0) + 1;
      sessionStorage.setItem('__e2eNav', String(n));
      window.__e2eNav = n;
    });
    const p2 = await ctx2.newPage();
    const navs = [];
    p2.on('framenavigated', (f) => { if (f === p2.mainFrame()) navs.push(f.url()); });
    await p2.goto(BASE, { waitUntil: 'domcontentloaded' });
    await p2.waitForFunction(() => !!window.__ink, null, { timeout: 20000 });
    const first = await p2.evaluate(async () => {
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 30000))]);
      if (!reg) return null;
      for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 700));
      return { controller: !!navigator.serviceWorker.controller, nav: Number(sessionStorage.getItem('__e2eNav') || 0), alive: window.__e2eNav === 1 };
    });
    check('SW：首次安装不意外刷新页面', !!first && first.controller && first.nav === 1 && first.alive, JSON.stringify(first) + ' navs=' + navs.length);
    await ctx2.close();
  }

  // 离线重载
  try {
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 12000 });
    // 已开启应用锁：离线冷启动会先显示锁屏
    await page.waitForSelector('#lock-host:not(.hidden) .lk-key', { timeout: 12000 });
    check('离线：断网重载后锁屏门禁生效', true);
    const key = (d) => page.locator(`#lock-host .lk-key[aria-label="${d}"]`).first();
    for (const d of ['1', '2', '3', '4']) { await key(d).click(); await sleep(60); }
    await page.waitForFunction(() => !!window.__ink, null, { timeout: 12000 });
    await sleep(600);
    const offLine = await page.locator('.book-card, .private-card').count();
    check('离线：断网重载仍可用', offLine >= 2, 'cards=' + offLine);
  } catch (e) {
    check('离线：断网重载仍可用', false, e.message);
  } finally {
    await context.setOffline(false);
  }

  /* ---------- 12. 横屏铺满 / 桌面画框 / 安全区 ---------- */
  {
    // 手机横屏（触屏、无 hover）：#app 与漫画舞台都必须铺满整屏，不出现桌面手机画框
    const lctx = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const lp = await lctx.newPage();
    const lerrs = [];
    lp.on('pageerror', (e) => lerrs.push(String(e)));
    await lp.goto(BASE, { waitUntil: 'domcontentloaded' });
    await lp.waitForFunction(() => window.__ink && window.__ink.app.books.length >= 2, null, { timeout: 20000 });
    await sleep(700);
    if (await lp.locator('#home-guide .hg-x').count()) await lp.locator('#home-guide .hg-x').click();
    await sleep(400);
    const lgeo = await lp.evaluate(() => {
      const app = document.getElementById('app').getBoundingClientRect();
      const tab = document.getElementById('tabbar').getBoundingClientRect();
      return { appW: Math.round(app.width), appH: Math.round(app.height), tabW: Math.round(tab.width), coarse: matchMedia('(pointer: coarse)').matches, vw: innerWidth };
    });
    check('横屏：书架铺满整屏（无桌面画框）', lgeo.appW === 844 && lgeo.appH === 390 && lgeo.tabW === 844, JSON.stringify(lgeo));
    await lp.locator('.book-card', { hasText: '灯与狐狸' }).first().click();
    await lp.waitForSelector('#reader:not(.hidden) .comic-view');
    await lp.waitForSelector('#reader .comic-stage img');
    await sleep(900);
    const cgeo = await lp.evaluate(() => {
      const cv = document.querySelector('#reader .comic-view').getBoundingClientRect();
      const st = document.querySelector('#reader .comic-stage').getBoundingClientRect();
      const img = document.querySelector('#reader .comic-stage img').getBoundingClientRect();
      return { cvW: Math.round(cv.width), cvH: Math.round(cv.height), stW: Math.round(st.width), stH: Math.round(st.height), imgW: Math.round(img.width), imgH: Math.round(img.height) };
    });
    check('横屏：漫画阅读器铺满整屏', cgeo.cvW === 844 && cgeo.cvH === 390 && cgeo.stW === 844 && cgeo.stH === 390 && cgeo.imgH > 300, JSON.stringify(cgeo));
    check('横屏：无运行时错误', lerrs.length === 0, lerrs.slice(0, 3).join(' | '));
    await lctx.close();
  }
  {
    // 桌面（宽屏 + 鼠标）：仍保留居中手机画框
    const dctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const dp = await dctx.newPage();
    await dp.goto(BASE, { waitUntil: 'domcontentloaded' });
    await dp.waitForFunction(() => !!window.__ink, null, { timeout: 20000 });
    await sleep(500);
    const dgeo = await dp.evaluate(() => {
      const r = document.getElementById('app').getBoundingClientRect();
      return { w: Math.round(r.width), fine: matchMedia('(pointer: fine)').matches && matchMedia('(hover: hover)').matches };
    });
    check('桌面：宽屏鼠标环境仍为居中手机画框', dgeo.w === (dgeo.fine ? 430 : 1280), JSON.stringify(dgeo));
    await dctx.close();
  }
  {
    // 模拟 iPhone 安全区（上 62 / 下 34）：书架与阅读器都要避开状态栏与 Home 横条
    const sctx = await browser.newContext({ viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const sp = await sctx.newPage();
    let cdpOk = true;
    try {
      const cdp = await sctx.newCDPSession(sp);
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 62, bottom: 34, left: 0, right: 0 } });
    } catch { cdpOk = false; }
    await sp.goto(BASE, { waitUntil: 'domcontentloaded' });
    await sp.waitForFunction(() => window.__ink && window.__ink.app.books.length >= 2, null, { timeout: 20000 });
    await sleep(700);
    if (await sp.locator('#home-guide .hg-x').count()) await sp.locator('#home-guide .hg-x').click();
    await sleep(400);
    const safe = await sp.evaluate(() => {
      const title = document.querySelector('.lib-head h1').getBoundingClientRect();
      const tab = document.getElementById('tabbar');
      return { titleTop: Math.round(title.top), tabPb: getComputedStyle(tab).paddingBottom, st: getComputedStyle(document.documentElement).getPropertyValue('--st').trim(), sb: getComputedStyle(document.documentElement).getPropertyValue('--sb').trim() };
    });
    check('安全区：书架顶部标题与底部导航避开状态栏/Home 横条', !cdpOk || (safe.titleTop >= 62 && safe.tabPb === '34px'), `cdp=${cdpOk} ` + JSON.stringify(safe));
    await sp.locator('.book-card', { hasText: '纸上的灯' }).first().click();
    await sp.waitForSelector('#reader:not(.hidden) .r-flow');
    await sleep(900);
    const rsafe = await sp.evaluate(() => {
      const head = document.querySelector('#reader .r-head-text').getBoundingClientRect();
      const foot = document.querySelector('#reader .r-foot-text').getBoundingClientRect();
      return { headTop: Math.round(head.top), footBottom: Math.round(foot.bottom), vh: innerHeight };
    });
    check('安全区：阅读器页眉页脚避开状态栏与 Home 横条', !cdpOk || (rsafe.headTop >= 62 && rsafe.footBottom <= 874 - 34), `cdp=${cdpOk} ` + JSON.stringify(rsafe));
    await sctx.close();
  }

  check('全程无 console.error / pageerror', errors.length === 0, errors.slice(0, 6).join(' || '));

  await browser.close();
  console.log(`\n合计 ${results.length} 项，失败 ${failed} 项`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('E2E 异常终止：', e); process.exit(2); });
