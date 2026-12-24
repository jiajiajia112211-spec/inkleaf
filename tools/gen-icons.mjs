#!/usr/bin/env node
// tools/gen-icons.mjs — 由 icons/icon.svg 生成 PWA 所需的 PNG 图标（开发用，不参与运行）。
// 依赖 Playwright（不随仓库提交 node_modules）。用法：
//   node tools/gen-icons.mjs
// 若 Playwright 不在项目目录，可用环境变量 PLAYWRIGHT_MODULES 指向已安装的 node_modules 目录。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(__filename), '..');
const iconsDir = path.join(root, 'icons');
const svg = fs.readFileSync(path.join(iconsDir, 'icon.svg'), 'utf8');

function maskableSvg() {
  // 内容在中心 80% 安全区内：整幅背景铺满，主体缩放 0.8 居中
  return svg
    .replace('<rect width="512" height="512" rx="116" fill="url(#bg)"/>', '<rect width="512" height="512" fill="url(#bg)"/>')
    .replace('</defs>', '</defs><g transform="translate(51.2 51.2) scale(0.8)">')
    .replace('</svg>', '</g></svg>');
}

async function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = ['playwright', 'playwright-core'];
  const extra = process.env.PLAYWRIGHT_MODULES ? [path.join(process.env.PLAYWRIGHT_MODULES, 'playwright'), path.join(process.env.PLAYWRIGHT_MODULES, 'playwright-core')] : [];
  for (const c of [...candidates, ...extra]) {
    try { return require(c); } catch { /* try next */ }
  }
  throw new Error('未找到 Playwright。请先执行：npm i -D playwright && npx playwright install chromium（或用 PLAYWRIGHT_MODULES 指向已有 node_modules）');
}

const jobs = [
  { file: 'apple-touch-icon-180.png', size: 180, source: svg },
  { file: 'icon-192.png', size: 192, source: svg },
  { file: 'icon-512.png', size: 512, source: svg },
  { file: 'maskable-512.png', size: 512, source: maskableSvg() },
];

function findChromiumExecutable() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const base = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : '';
  if (!base || !fs.existsSync(base)) return '';
  const dirs = fs.readdirSync(base).filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d)).sort().reverse();
  for (const d of dirs) {
    const candidates = [
      path.join(base, d, 'chrome-win64', 'chrome.exe'),
      path.join(base, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
      path.join(base, d, 'chrome-linux', 'chrome'),
      path.join(base, d, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    ];
    for (const c of candidates) if (fs.existsSync(c)) return c;
  }
  return '';
}

const { chromium } = await loadPlaywright();
const exe = findChromiumExecutable();
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const j of jobs) {
    await page.setViewportSize({ width: j.size, height: j.size });
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent}svg{display:block;width:${j.size}px;height:${j.size}px}</style></head><body>${j.source}</body></html>`;
    await page.setContent(html, { waitUntil: 'load' });
    const out = path.join(iconsDir, j.file);
    await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: j.size, height: j.size } });
    console.log(`已生成 ${j.file} (${j.size}×${j.size})`);
  }
} finally {
  await browser.close();
}
