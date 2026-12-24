// settings.js — 全局设置读写、外观主题应用、阅读主题变量、阅读面板（样式 / 设置）与「我的」页。

import { kvGet, kvSet } from './db.js';
import {
  clamp, contrastRatio, isHexColor, mixHex, debounce, bytesToSize
} from './util.js';
import { toast, openSheet, closeSheet, actionSheet, confirmDialog, segmented, switchEl, el } from './ui.js';
import { renderSecuritySection } from './privacy.js';

export const APP_VERSION = '1.0.1';

export const PAGE_MODES = [
  { value: 'slide', label: '滑动' },
  { value: 'cover', label: '覆盖' },
  { value: 'fade', label: '淡入' },
  { value: 'scroll', label: '上下滚动' },
];

export const DEFAULT_READER = {
  theme: 'paper',            // paper | sepia | green | night | black | custom
  customBg: '#FAF7F2',
  customFg: '#2B2622',
  font: 'song',              // system | song | kai | yuan
  fontSize: 20,              // 14–36
  lineHeight: 1.8,           // 1.2–2.4
  paraSpacing: 0.6,          // em
  margin: 24,                // px
  indent: true,
  justify: true,
  pageMode: 'slide',         // slide | cover | fade | scroll
  clickZone: 'lr',           // lr | rl | tmb
  showHeader: true,
  showFooter: true,
  brightness: 0,             // 0–0.7
  comic: { fit: 'width', rtl: false, preload: 2, doublePage: false },
  lastLightTheme: 'paper',
};

export const DEFAULT_APP = {
  theme: 'system',           // system | light | dark
  shelfView: 'grid',         // grid | list
  sort: 'recent',            // recent | added | title | author | progress
  showProgress: true,
  openAt: 'last',            // start | last
};

/** 6 套阅读主题的固定配色（自定义主题用 customBg / customFg） */
export const READER_THEMES = [
  { id: 'paper', name: '纸白', bg: '#FAF7F0', fg: '#2B2A26' },
  { id: 'sepia', name: '米黄', bg: '#F4ECD8', fg: '#3B3327' },
  { id: 'green', name: '豆绿', bg: '#DDE8D6', fg: '#2E3A2D' },
  { id: 'night', name: '夜间', bg: '#16171A', fg: '#B8BCC4' },
  { id: 'black', name: '纯黑', bg: '#000000', fg: '#9B9B9B' },
  { id: 'custom', name: '自定义', bg: '#FAF7F2', fg: '#2B2622' },
];

export const CUSTOM_THEME_PRESETS = [
  '#FAF7F2', '#F3EEE4', '#F6F0E0', '#E9EFE4', '#E4EDF2', '#E8E6F0',
  '#2B2622', '#3A3A3C', '#4A4038', '#1B2A25', '#1F2430', '#2E2A36',
];

/** 当前全局设置（live binding：其它模块 import { S } 始终读到最新值） */
export let S = normalizeSettings(null);

function enumOr(v, list, def) { return list.includes(v) ? v : def; }
function numOr(v, min, max, def) {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, min, max) : def;
}

/** 合并默认值并裁剪到合法范围（也用于恢复备份时校验） */
export function normalizeSettings(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const ra = (r.app && typeof r.app === 'object') ? r.app : {};
  const rr = (r.reader && typeof r.reader === 'object') ? r.reader : {};
  const rc = (rr.comic && typeof rr.comic === 'object') ? rr.comic : {};
  const app = {
    theme: enumOr(ra.theme, ['system', 'light', 'dark'], DEFAULT_APP.theme),
    shelfView: enumOr(ra.shelfView, ['grid', 'list'], DEFAULT_APP.shelfView),
    sort: enumOr(ra.sort, ['recent', 'added', 'title', 'author', 'progress'], DEFAULT_APP.sort),
    showProgress: ra.showProgress !== false,
    openAt: enumOr(ra.openAt, ['start', 'last'], DEFAULT_APP.openAt),
  };
  const reader = {
    theme: enumOr(rr.theme, ['paper', 'sepia', 'green', 'night', 'black', 'custom'], DEFAULT_READER.theme),
    customBg: isHexColor(rr.customBg) ? rr.customBg : DEFAULT_READER.customBg,
    customFg: isHexColor(rr.customFg) ? rr.customFg : DEFAULT_READER.customFg,
    font: enumOr(rr.font, ['system', 'song', 'kai', 'yuan'], DEFAULT_READER.font),
    fontSize: Math.round(numOr(rr.fontSize, 14, 36, DEFAULT_READER.fontSize)),
    lineHeight: Math.round(numOr(rr.lineHeight, 1.2, 2.4, DEFAULT_READER.lineHeight) * 10) / 10,
    paraSpacing: Math.round(numOr(rr.paraSpacing, 0, 1.5, DEFAULT_READER.paraSpacing) * 10) / 10,
    margin: Math.round(numOr(rr.margin, 12, 48, DEFAULT_READER.margin) / 2) * 2,
    indent: rr.indent !== false,
    justify: rr.justify !== false,
    pageMode: enumOr(rr.pageMode, ['slide', 'cover', 'fade', 'scroll'], DEFAULT_READER.pageMode),
    clickZone: enumOr(rr.clickZone, ['lr', 'rl', 'tmb'], DEFAULT_READER.clickZone),
    showHeader: rr.showHeader !== false,
    showFooter: rr.showFooter !== false,
    brightness: Math.round(numOr(rr.brightness, 0, 0.7, DEFAULT_READER.brightness) * 100) / 100,
    comic: {
      fit: enumOr(rc.fit, ['width', 'height', 'contain'], DEFAULT_READER.comic.fit),
      rtl: rc.rtl === true,
      preload: enumOr(Number(rc.preload), [1, 2, 3, 4], DEFAULT_READER.comic.preload),
      doublePage: rc.doublePage === true,
    },
    lastLightTheme: enumOr(rr.lastLightTheme, ['paper', 'sepia', 'green'], DEFAULT_READER.lastLightTheme),
  };
  return { app, reader };
}

export async function loadSettings() {
  const raw = await kvGet('settings', null);
  S = normalizeSettings(raw);
  return S;
}

export async function saveSettings() {
  try {
    await kvSet('settings', JSON.parse(JSON.stringify(S)));
  } catch (err) {
    console.error('[墨页] 保存设置失败', err);
  }
}

export const saveSettingsDebounced = debounce(() => { saveSettings(); }, 250);

/** 把设置写回并广播（设置页里使用；视情况刷新界面） */
export async function commitSettings() {
  await saveSettings();
}

/* ---------- 外观主题 ---------- */

export function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
}

export function applyAppearance() {
  const root = document.documentElement;
  if (S.app.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', S.app.theme);
}

const metaLight = () => document.querySelector('meta[name="theme-color"][media*="light"]');
const metaDark = () => document.querySelector('meta[name="theme-color"][media*="dark"]');

/** 非主屏（Safari 标签页）时，把 theme-color 同步为当前阅读主题背景；主屏保持系统外观 */
export function syncMetaTheme(readerBg) {
  const l = metaLight(), d = metaDark();
  if (!l || !d) return;
  if (readerBg) {
    if (isStandalone()) return;
    l.setAttribute('content', readerBg);
    d.setAttribute('content', readerBg);
  } else {
    l.setAttribute('content', '#F5F3EE');
    d.setAttribute('content', '#0F1113');
  }
}

/* ---------- 阅读主题变量 ---------- */

const CUSTOM_VARS = ['--r-bg', '--r-fg', '--r-muted', '--r-surface', '--r-panel', '--r-glass', '--r-line', '--r-accent', '--r-accent-soft', '--r-tap', '--r-on-accent'];

export function readerThemeBase(themeId) {
  return READER_THEMES.find((t) => t.id === themeId) || READER_THEMES[0];
}

/** 当前阅读主题的最终配色 { bg, fg, muted, isDark, accent } */
export function readerThemeColors(rs = S.reader) {
  if (rs.theme === 'custom') {
    const bg = rs.customBg, fg = rs.customFg;
    const isDark = luminance(bg) < 0.4;
    return { bg, fg, muted: mixHex(fg, bg, 0.42), isDark, accent: isDark ? '#74B8A8' : '#2F6B5E' };
  }
  const base = readerThemeBase(rs.theme);
  return { bg: base.bg, fg: base.fg, muted: mixHex(base.fg, base.bg, 0.42), isDark: base.id === 'night' || base.id === 'black', accent: base.id === 'night' ? '#74B8A8' : (base.id === 'black' ? '#8A8A8A' : base.id === 'sepia' ? '#7A5C33' : base.id === 'green' ? '#3F6B4F' : '#2F6B5E') };
}

function luminance(hex) {
  const c = hexToRgbLocal(hex);
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}
function hexToRgbLocal(hex) {
  let h = String(hex || '#000000').replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  return { r: parseInt(h.slice(0, 2), 16) || 0, g: parseInt(h.slice(2, 4), 16) || 0, b: parseInt(h.slice(4, 6), 16) || 0 };
}

/**
 * 把阅读主题变量写到某个元素（阅读器根、阅读面板、目录抽屉）上。
 * 固定主题靠 [data-rt] CSS 变量；自定义主题用内联变量覆盖。
 */
export function applyReaderTheme(elHost, rs = S.reader) {
  if (!elHost) return;
  elHost.setAttribute('data-rt', rs.theme);
  for (const v of CUSTOM_VARS) elHost.style.removeProperty(v);
  if (rs.theme !== 'custom') return;
  const c = readerThemeColors(rs);
  const isDark = c.isDark;
  const surface = isDark ? mixHex(c.bg, '#000000', 0.35) : mixHex(c.bg, '#FFFFFF', 0.55);
  const panel = mixHex(c.bg, c.fg, 0.04);
  const s = elHost.style;
  s.setProperty('--r-bg', c.bg);
  s.setProperty('--r-fg', c.fg);
  s.setProperty('--r-muted', c.muted);
  s.setProperty('--r-surface', surface);
  s.setProperty('--r-panel', panel);
  s.setProperty('--r-glass', panel);
  s.setProperty('--r-line', mixHex(c.bg, c.fg, 0.16));
  s.setProperty('--r-accent', c.accent);
  s.setProperty('--r-accent-soft', mixHex(c.bg, c.accent, 0.16));
  s.setProperty('--r-tap', mixHex(c.bg, c.fg, 0.07));
  s.setProperty('--r-on-accent', isDark ? '#101214' : '#FFFFFF');
}

/* ============================================================
 * 阅读面板：样式面板（「文A」）
 * ============================================================ */

function panelRow(labelText, rightEl, stacked = false) {
  const row = el('<div class="form-row"></div>');
  if (stacked) row.classList.add('stacked');
  const l = el('<span class="fl"></span>');
  l.textContent = labelText;
  const r = el('<div class="fr"></div>');
  if (rightEl) r.appendChild(rightEl);
  row.appendChild(l); row.appendChild(r);
  return row;
}

function sliderRow({ min, max, step, value, onInput, format, withStepButtons }) {
  const wrap = el('<div class="slider-row" style="width:100%"></div>');
  let cur = value;
  const valEl = el('<span class="fv"></span>');
  valEl.textContent = format(cur);
  let input;
  const apply = (v, fire = true) => {
    cur = clamp(v, min, max);
    if (step >= 1) cur = Math.round(cur / step) * step;
    else cur = Math.round(cur / step) * step;
    cur = Math.round(cur * 100) / 100;
    input.value = String(cur);
    valEl.textContent = format(cur);
    if (fire) onInput(cur);
  };
  if (withStepButtons) {
    const minus = el('<button type="button" class="btn small" aria-label="减小">A−</button>');
    minus.addEventListener('click', () => apply(cur - step));
    wrap.appendChild(minus);
  }
  input = el('<input type="range">');
  input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(value);
  input.addEventListener('input', () => { cur = Number(input.value); valEl.textContent = format(cur); onInput(cur); });
  wrap.appendChild(input);
  if (withStepButtons) {
    const plus = el('<button type="button" class="btn small" aria-label="增大">A+</button>');
    plus.addEventListener('click', () => apply(cur + step));
    wrap.appendChild(plus);
  }
  wrap.appendChild(valEl);
  return wrap;
}

/**
 * 渲染样式面板内容。
 * @param {HTMLElement} body 面板内容容器
 * @param {{isComic?:boolean, onChange:Function}} opt onChange 即时预览回调
 */
export function renderStylePanel(body, opt) {
  const onChange = opt && opt.onChange ? opt.onChange : () => {};
  const rs = S.reader;
  body.innerHTML = '';

  // 主题色块
  const swatches = el('<div class="swatches"></div>');
  const themeHint = el('<div class="panel-sub"></div>');
  const customBox = el('<div class="custom-colors hidden"></div>');

  const buildSwatches = () => {
    swatches.innerHTML = '';
    for (const t of READER_THEMES) {
      const b = el('<button type="button" class="swatch"></button>');
      b.setAttribute('aria-label', t.name);
      b.title = t.name;
      const dot = el('<span class="sw-dot"></span>');
      const colors = t.id === 'custom' ? readerThemeColors({ ...rs, theme: 'custom' }) : t;
      dot.style.background = t.id === 'custom'
        ? `linear-gradient(135deg, ${rs.customBg} 0 50%, ${rs.customFg} 50% 100%)`
        : t.bg;
      if (t.id === 'custom') dot.style.boxShadow = `inset 0 0 0 1px ${colors.isDark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.12)'}`;
      b.appendChild(dot);
      if (rs.theme === t.id) b.classList.add('active');
      b.addEventListener('click', () => {
        if (rs.theme !== t.id) {
          if (t.id === 'night' || t.id === 'black') {
            if (rs.theme !== 'night' && rs.theme !== 'black') S.reader.lastLightTheme = rs.theme;
          } else if (t.id !== 'custom') {
            S.reader.lastLightTheme = t.id;
          }
          S.reader.theme = t.id;
          afterChange();
        }
      });
      swatches.appendChild(b);
    }
  };

  // 自定义配色
  const buildCustom = () => {
    customBox.innerHTML = '';
    const warn = el('<div class="cc-warn"></div>');
    const makeRow = (labelText, key, presetLight) => {
      const row = el('<div class="cc-row"></div>');
      const lab = el('<span class="cc-label"></span>'); lab.textContent = labelText;
      const presets = el('<div class="cc-presets"></div>');
      const list = presetLight ? ['#FAF7F2', '#F4ECD8', '#DDE8D6', '#EFE9DF', '#FFFFFF', '#2B2622', '#3B3327', '#16171A', '#000000'] : ['#2B2622', '#3B3327', '#2E3A2D', '#8A857B', '#16171A', '#000000', '#B8BCC4', '#9B9B9B', '#F4ECD8'];
      for (const c of list) {
        const p = el('<button type="button" class="cc-preset" style="background:' + c + '"></button>');
        p.setAttribute('aria-label', c);
        if (S.reader[key] === c) p.classList.add('active');
        p.addEventListener('click', () => { S.reader[key] = c; afterChange(); });
        presets.appendChild(p);
      }
      const picker = el('<input type="color">');
      picker.value = S.reader[key];
      picker.addEventListener('input', () => { S.reader[key] = picker.value; afterChange(); });
      row.appendChild(lab); row.appendChild(presets); row.appendChild(picker);
      customBox.appendChild(row);
    };
    makeRow('底色', 'customBg', true);
    makeRow('文字', 'customFg', false);
    const cr = contrastRatio(S.reader.customBg, S.reader.customFg);
    if (cr < 4.5) {
      warn.textContent = `底色与文字对比度不足 4.5:1（当前 ${cr.toFixed(1)}:1），阅读可能费力`;
      warn.style.color = 'var(--danger)';
    } else {
      warn.textContent = `对比度 ${cr.toFixed(1)}:1，清晰可读`;
      warn.style.color = '';
    }
    customBox.appendChild(warn);
  };

  function afterChange() {
    buildSwatches();
    if (S.reader.theme === 'custom') buildCustom();
    customBox.classList.toggle('hidden', S.reader.theme !== 'custom');
    onChange();
  }

  body.appendChild(el('<div class="panel-sub">主题</div>'));
  body.appendChild(swatches);
  body.appendChild(customBox);
  body.appendChild(themeHint);
  themeHint.textContent = '自定义配色会自动校验对比度；底色与文字对比度低于 4.5:1 时仅提示、不强制阻止。';
  buildSwatches();
  if (rs.theme === 'custom') buildCustom(); else customBox.classList.add('hidden');

  // 字体
  const fonts = [
    { value: 'system', label: '系统', cls: 'font-system' },
    { value: 'song', label: '宋体', cls: 'font-song' },
    { value: 'kai', label: '楷体', cls: 'font-kai' },
    { value: 'yuan', label: '圆体', cls: 'font-yuan' },
  ];
  const fontRow = el('<div class="pill-row" style="gap:8px;flex-wrap:nowrap"></div>');
  for (const f of fonts) {
    const b = el('<button type="button" class="font-pill"></button>');
    b.textContent = f.label;
    b.style.fontFamily = f.value === 'song' ? 'var(--font-serif)' : f.value === 'kai' ? 'var(--font-kai)' : f.value === 'yuan' ? 'var(--font-yuan)' : 'var(--font-ui)';
    if (S.reader.font === f.value) b.classList.add('active');
    b.addEventListener('click', () => {
      S.reader.font = f.value;
      fontRow.querySelectorAll('.font-pill').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      onChange();
    });
    fontRow.appendChild(b);
  }
  body.appendChild(panelRow('字体', fontRow));

  // 字号
  const fsRow = sliderRow({ min: 14, max: 36, step: 1, value: S.reader.fontSize, format: (v) => `${v}`, withStepButtons: true, onInput: (v) => { S.reader.fontSize = v; onChange(); } });
  body.appendChild(panelRow('字号', fsRow));

  // 行高
  const lhRow = sliderRow({ min: 1.2, max: 2.4, step: 0.1, value: S.reader.lineHeight, format: (v) => v.toFixed(1), onInput: (v) => { S.reader.lineHeight = v; onChange(); } });
  body.appendChild(panelRow('行高', lhRow));

  // 段间距
  const psRow = sliderRow({ min: 0, max: 1.5, step: 0.1, value: S.reader.paraSpacing, format: (v) => v.toFixed(1), onInput: (v) => { S.reader.paraSpacing = v; onChange(); } });
  body.appendChild(panelRow('段间距', psRow));

  // 页边距
  const mgRow = sliderRow({ min: 12, max: 48, step: 2, value: S.reader.margin, format: (v) => `${v}`, onInput: (v) => { S.reader.margin = v; onChange(); } });
  body.appendChild(panelRow('页边距', mgRow));

  // 缩进与对齐
  const indentSw = switchEl(S.reader.indent, (v) => { S.reader.indent = v; onChange(); });
  body.appendChild(panelRow('首行缩进', indentSw));
  const justifySw = switchEl(S.reader.justify, (v) => { S.reader.justify = v; onChange(); });
  body.appendChild(panelRow('两端对齐', justifySw));
}

/* ============================================================
 * 阅读面板：设置面板
 * ============================================================ */

/**
 * @param {HTMLElement} body
 * @param {{isComic?:boolean, onChange:Function}} opt
 */
export function renderSettingsPanel(body, opt) {
  const onChange = opt && opt.onChange ? opt.onChange : () => {};
  const isComic = !!(opt && opt.isComic);
  const rs = S.reader;
  body.innerHTML = '';

  // 翻页方式：4 个图标胶囊
  const icons = {
    slide: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="10" height="14" rx="2"/><path d="M17 9l4 3-4 3"/></svg>',
    cover: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="9" height="14" rx="2"/><rect x="10" y="5" width="10" height="14" rx="2" fill="currentColor" fill-opacity=".16"/></svg>',
    fade: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="2" stroke-opacity=".35"/><rect x="8" y="7.5" width="12" height="9" rx="1.5"/></svg>',
    scroll: '<svg viewBox="0 0 24 24"><path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4"/></svg>',
  };
  const modeRow = el('<div class="icon-pills"></div>');
  for (const m of PAGE_MODES) {
    const b = el('<button type="button" class="icon-pill"></button>');
    b.innerHTML = icons[m.value];
    const s = el('<span></span>'); s.textContent = m.label;
    b.appendChild(s);
    if (S.reader.pageMode === m.value) b.classList.add('active');
    b.addEventListener('click', () => {
      S.reader.pageMode = m.value;
      modeRow.querySelectorAll('.icon-pill').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      onChange();
    });
    modeRow.appendChild(b);
  }
  body.appendChild(panelRow('翻页方式', modeRow, true));

  // 点击区域
  const zoneSeg = segmented([
    { value: 'lr', label: '左右' },
    { value: 'rl', label: '左右（反转）' },
    { value: 'tmb', label: '上中下' },
  ], S.reader.clickZone, (v) => { S.reader.clickZone = v; onChange(); }, 'wide grow');
  body.appendChild(panelRow('点击区域', zoneSeg));

  // 页眉 / 页脚
  body.appendChild(panelRow('页眉：显示章节名', switchEl(S.reader.showHeader, (v) => { S.reader.showHeader = v; onChange(); })));
  body.appendChild(panelRow('页脚：显示页码与进度', switchEl(S.reader.showFooter, (v) => { S.reader.showFooter = v; onChange(); })));

  if (isComic) {
    const fitSeg = segmented([
      { value: 'width', label: '适宽' },
      { value: 'height', label: '适高' },
      { value: 'contain', label: '完整显示' },
    ], S.reader.comic.fit, (v) => { S.reader.comic.fit = v; onChange(); }, 'wide grow');
    body.appendChild(panelRow('漫画适配', fitSeg));

    const rtlSeg = segmented([
      { value: 'ltr', label: '从左到右' },
      { value: 'rtl', label: '从右到左（日漫）' },
    ], S.reader.comic.rtl ? 'rtl' : 'ltr', (v) => { S.reader.comic.rtl = v === 'rtl'; onChange(); }, 'wide grow');
    body.appendChild(panelRow('阅读方向', rtlSeg));

    const preSeg = segmented([
      { value: 1, label: '1' }, { value: 2, label: '2' }, { value: 3, label: '3' },
    ], S.reader.comic.preload, (v) => { S.reader.comic.preload = Number(v); onChange(); }, 'wide grow');
    body.appendChild(panelRow('预读页数', preSeg));
  }

  // 亮度
  const brRow = sliderRow({ min: 0, max: 70, step: 5, value: Math.round(S.reader.brightness * 100), format: (v) => `${v}%`, onInput: (v) => { S.reader.brightness = v / 100; onChange(); } });
  body.appendChild(panelRow('亮度', brRow));

  if (isComic) {
    const dp = switchEl(S.reader.comic.doublePage, (v) => { S.reader.comic.doublePage = v; onChange(); });
    body.appendChild(panelRow('双页（仅横屏且屏宽 > 700px 时生效）', dp));
  }
}

/* ============================================================
 * 「我的」页
 * ============================================================ */

function listRow({ label, sub, value, valueClass, danger, chevron, onClick, rightEl, keep }) {
  const tag = onClick ? 'button' : 'div';
  const row = el(`<${tag} class="list-row"${onClick ? ' type="button"' : ''}></${tag}>`);
  if (danger) row.classList.add('danger');
  const lab = el('<div class="lr-label"></div>');
  const t = el('<div></div>'); t.textContent = label;
  lab.appendChild(t);
  if (sub) {
    const s = el('<div class="lr-sub"></div>');
    s.textContent = sub;
    lab.appendChild(s);
  }
  row.appendChild(lab);
  if (rightEl) row.appendChild(rightEl);
  if (value != null) {
    const v = el('<div class="lr-value"></div>');
    v.textContent = value;
    if (valueClass) v.classList.add(valueClass);
    if (keep) v.classList.add(keep);
    row.appendChild(v);
  }
  if (chevron) row.appendChild(el('<svg class="chev" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>'));
  if (onClick) row.addEventListener('click', onClick);
  return row;
}

function groupLabel(text) {
  const g = el('<div class="group-label"></div>');
  g.textContent = text;
  return g;
}

/** 渲染「我的」页。app 需提供：refreshMe, refreshLibrary, refreshFootprint, storageInfo, exportBackup, restoreBackup, verifyLibrary, requestPersist, showInstallGuide, showUpdateLog, showLicense, showPlatformNotes */
export function renderMeTab(host, app) {
  const prevScroll = host.querySelector('.view-scroll') ? host.querySelector('.view-scroll').scrollTop : 0;
  host.innerHTML = '';
  const scroll = el('<div class="view-scroll"></div>');
  host.appendChild(scroll);

  const title = el('<h1 class="page-title"></h1>');
  title.textContent = '我的';
  scroll.appendChild(title);

  /* ----- 阅读偏好 ----- */
  scroll.appendChild(groupLabel('阅读偏好'));
  const g1 = el('<div class="list-group"></div>');
  const modeLabel = (PAGE_MODES.find((m) => m.value === S.reader.pageMode) || PAGE_MODES[0]).label;
  g1.appendChild(listRow({
    label: '默认翻页方式', value: modeLabel, chevron: true,
    onClick: async () => {
      const pick = await actionSheet({
        title: '默认翻页方式',
        items: PAGE_MODES.map((m) => ({ label: m.label, onPick: () => m.value })),
      });
      if (pick) { S.reader.pageMode = pick; await app.afterSettingChange(); }
    },
  }));
  g1.appendChild(listRow({
    label: '默认字号', value: `${S.reader.fontSize} px`, chevron: true,
    onClick: () => openDefaultFontSheet(app),
  }));
  g1.appendChild(listRow({
    label: '打开新书时', sub: '从头开始，或回到上次位置',
    rightEl: segmented([
      { value: 'last', label: '上次位置' },
      { value: 'start', label: '从头开始' },
    ], S.app.openAt, async (v) => { S.app.openAt = v; await app.afterSettingChange(); }),
  }));
  scroll.appendChild(g1);

  /* ----- 外观 ----- */
  scroll.appendChild(groupLabel('外观'));
  const g2 = el('<div class="list-group"></div>');
  g2.appendChild(listRow({
    label: '主题',
    rightEl: segmented([
      { value: 'system', label: '跟随系统' },
      { value: 'light', label: '浅色' },
      { value: 'dark', label: '深色' },
    ], S.app.theme, async (v) => { S.app.theme = v; await app.afterSettingChange(); }, 'wide'),
  }));
  g2.appendChild(listRow({
    label: '书架视图',
    rightEl: segmented([
      { value: 'grid', label: '网格' },
      { value: 'list', label: '列表' },
    ], S.app.shelfView, async (v) => { S.app.shelfView = v; await app.afterSettingChange(); }),
  }));
  const sowRow = listRow({
    label: '显示阅读进度', sub: '封面底部细进度条；列表与详情中的百分比',
    rightEl: switchEl(S.app.showProgress, async (v) => { S.app.showProgress = v; await app.afterSettingChange(); }),
  });
  g2.appendChild(sowRow);
  g2.appendChild(listRow({
    label: '排序方式',
    rightEl: segmented([
      { value: 'recent', label: '最近' },
      { value: 'added', label: '导入' },
    ], (S.app.sort === 'title' || S.app.sort === 'author' || S.app.sort === 'progress') ? 'recent' : S.app.sort, async (v) => { S.app.sort = v; await app.afterSettingChange(); }),
  }));
  scroll.appendChild(g2);

  /* ----- 存储与备份 ----- */
  scroll.appendChild(groupLabel('存储与备份'));
  const g3 = el('<div class="list-group"></div>');
  const st = app.storageInfo || { usage: 0, quota: 0, persisted: false };
  const quotaPct = st.quota ? Math.round((st.usage / st.quota) * 100) : 0;
  const usageRow = el('<div class="list-row"></div>');
  const usageLab = el('<div class="lr-label"></div>');
  const ul1 = el('<div></div>'); ul1.textContent = '存储用量';
  const ul2 = el('<div class="lr-sub"></div>');
  ul2.textContent = st.quota ? `已用 ${bytesToSize(st.usage)}，约 ${quotaPct}%（配额 ${bytesToSize(st.quota)}）` : `已用 ${bytesToSize(st.usage)}`;
  const bar = el('<div style="height:4px;border-radius:2px;background:var(--surface-2);overflow:hidden;margin-top:7px;max-width:220px"><i style="display:block;height:100%;border-radius:2px;background:var(--accent);width:' + Math.min(100, quotaPct) + '%"></i></div>');
  usageLab.appendChild(ul1); usageLab.appendChild(ul2); usageLab.appendChild(bar);
  usageRow.appendChild(usageLab);
  g3.appendChild(usageRow);

  g3.appendChild(listRow({
    label: '持久化存储',
    sub: '首次导入后自动申请；开启后系统更不容易回收本地数据',
    value: st.persisted ? '已开启' : '未开启',
    valueClass: st.persisted ? 'accent' : '',
    chevron: true,
    onClick: async () => {
      if (app.storageInfo && app.storageInfo.persisted) { toast('持久化存储已开启'); return; }
      await app.requestPersist();
    },
  }));
  g3.appendChild(listRow({ label: '导出备份', sub: '设置、进度、书签、分组与统计（不含书籍文件与密码）', chevron: true, onClick: () => app.exportBackup() }));
  g3.appendChild(listRow({ label: '恢复备份', sub: '从 JSON 备份文件合并还原', chevron: true, onClick: () => app.restoreBackup() }));
  g3.appendChild(listRow({ label: '校验书库', sub: '清理已不存在书籍留下的孤儿记录', chevron: true, onClick: () => app.verifyLibrary() }));
  scroll.appendChild(g3);

  /* ----- 隐私与安全（由 privacy.js 渲染） ----- */
  const secHost = el('<div></div>');
  scroll.appendChild(secHost);
  renderSecuritySection(secHost, app);

  /* ----- 关于 ----- */
  scroll.appendChild(groupLabel('关于'));
  const g5 = el('<div class="list-group"></div>');
  g5.appendChild(listRow({ label: '版本', value: `v${APP_VERSION}` }));
  g5.appendChild(listRow({ label: '更新日志', chevron: true, onClick: () => app.showUpdateLog() }));
  g5.appendChild(listRow({ label: '开源许可', value: 'fflate · MIT', chevron: true, onClick: () => app.showLicense() }));
  g5.appendChild(listRow({ label: '平台限制说明', sub: 'iOS 下哪些事做不到，以及为什么', chevron: true, onClick: () => app.showPlatformNotes() }));
  if (!isStandalone()) {
    g5.appendChild(listRow({ label: '添加到主屏幕', sub: '像 App 一样全屏、离线阅读', value: '查看步骤', valueClass: 'accent', chevron: true, onClick: () => app.showInstallGuide() }));
  }
  scroll.appendChild(g5);

  const fn = el('<div class="footnote"></div>');
  fn.innerHTML = '<strong>免责声明</strong>：本应用仅用于阅读你本机已有的文件，不提供任何书源与下载。<br>' +
    '<strong>隐私</strong>：书籍、进度、书签、统计与密码哈希全部保存在本机浏览器存储中，不上传、不联网、无统计脚本。隐私模式用于防止他人随手翻看，无法阻止截屏、录屏或越狱设备读取本地数据。<br>' +
    '<strong>数据提醒</strong>：Safari 标签页与主屏幕 App 的本地数据相互隔离；删除主屏幕图标会连带清除其中的全部数据；重要进度请定期导出备份。';
  scroll.appendChild(fn);

  requestAnimationFrame(() => { scroll.scrollTop = prevScroll; });
}

/** 默认字号快捷面板（A− 滑杆 A+） */
function openDefaultFontSheet(app) {
  const wrap = el('<div></div>');
  const sub = el('<div class="panel-sub"></div>');
  sub.textContent = '新打开的书会使用这个字号；阅读中仍可在「样式」面板里单独调整。';
  const valLine = el('<div style="display:flex;align-items:center;gap:10px;margin:14px 0 4px"></div>');
  const minus = el('<button type="button" class="btn" style="width:52px">A−</button>');
  const slider = el('<input type="range" min="14" max="36" step="1" style="flex:1" aria-label="默认字号">');
  const plus = el('<button type="button" class="btn" style="width:52px">A+</button>');
  const val = el('<div style="text-align:center;font-size:13px;color:var(--text-2);font-variant-numeric:tabular-nums;margin-bottom:6px"></div>');
  slider.value = String(S.reader.fontSize);
  const sync = () => { slider.value = String(S.reader.fontSize); val.textContent = `${S.reader.fontSize} px`; };
  sync();
  slider.addEventListener('input', () => { S.reader.fontSize = Number(slider.value); sync(); });
  minus.addEventListener('click', () => { S.reader.fontSize = clamp(S.reader.fontSize - 1, 14, 36); sync(); });
  plus.addEventListener('click', () => { S.reader.fontSize = clamp(S.reader.fontSize + 1, 14, 36); sync(); });
  valLine.appendChild(minus); valLine.appendChild(slider); valLine.appendChild(plus);
  wrap.appendChild(sub); wrap.appendChild(valLine); wrap.appendChild(val);
  const sheet = openSheet({ title: '默认字号', content: wrap, onClose: async () => { await saveSettings(); await app.refreshMe(); } });
  return sheet;
}

/** 用备份中的设置覆盖当前设置（恢复备份用） */
export async function replaceSettings(raw) {
  S = normalizeSettings(raw);
  applyAppearance();
  await saveSettings();
  return S;
}
