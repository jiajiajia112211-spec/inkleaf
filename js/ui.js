// ui.js — 自绘通用组件：Toast、底部 Sheet、Action Sheet、确认 / 输入对话框、分段控件、开关。
// 不使用原生 alert / confirm / prompt。

/** 从 HTML 字符串创建元素（仅用于静态模板；外部数据一律用 textContent 写入） */
export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = String(html).trim();
  return t.content.firstElementChild;
}

/* ---------- Toast（同时最多一条） ---------- */

let activeToast = null;

/**
 * @param {string} msg
 * @param {{duration?:number, sticky?:boolean, actionLabel?:string, onAction?:Function}} opts
 */
export function toast(msg, opts = {}) {
  const host = document.getElementById('toast-host');
  if (!host) return;
  if (activeToast) {
    if (activeToast._msg === msg && activeToast._sticky === !!opts.sticky) return;
    activeToast._remove(true);
  }
  const node = el('<div class="toast" role="status"></div>');
  if (opts.sticky) node.classList.add('sticky');
  const text = el('<span></span>');
  text.textContent = msg;
  node.appendChild(text);
  let timer = null;
  const entry = {
    _msg: msg, _sticky: !!opts.sticky,
    _remove(immediate) {
      if (timer) { clearTimeout(timer); timer = null; }
      if (activeToast === entry) activeToast = null;
      node.classList.remove('show');
      if (immediate) node.remove();
      else setTimeout(() => node.remove(), 240);
    },
  };
  if (opts.actionLabel) {
    const act = el('<button type="button" class="t-close" style="width:auto;border-radius:12px;padding:0 10px;height:26px;font-size:12px;font-weight:600;background:var(--accent);color:var(--accent-fg)"></button>');
    act.textContent = opts.actionLabel;
    act.addEventListener('click', () => {
      const fn = opts.onAction;
      entry._remove(false);
      if (fn) fn();
    });
    node.appendChild(act);
  }
  if (opts.sticky) {
    const x = el('<button type="button" class="t-close" aria-label="关闭">×</button>');
    x.addEventListener('click', () => entry._remove(false));
    node.appendChild(x);
  }
  host.appendChild(node);
  activeToast = entry;
  requestAnimationFrame(() => node.classList.add('show'));
  if (!opts.sticky) {
    timer = setTimeout(() => entry._remove(false), opts.duration || 1800);
  }
  return entry;
}

export function dismissToast() {
  if (activeToast) activeToast._remove(false);
}

/* ---------- 底部面板 Sheet ---------- */

let currentSheet = null;

function lockScroll() { /* 面板打开期间页面本身不可滚动（各视图独立滚动） */ }

/**
 * 打开底部 Sheet。
 * @param {{title?:string, subtitle?:string, content?:Node|string, className?:string, flush?:boolean, dismissible?:boolean, onClose?:Function, maxHeight?:string}} opts
 * @returns {{close:Function, sheet:HTMLElement, body:HTMLElement}}
 */
export function openSheet(opts = {}) {
  const host = document.getElementById('sheet-host');
  if (!host) return { close() {}, sheet: null, body: null };
  // 同一时间仅一个 Sheet
  closeSheet(true);

  host.classList.remove('hidden');
  host.innerHTML = '';
  const scrim = el('<div class="scrim"></div>');
  const sheet = el('<div class="sheet" role="dialog" aria-modal="true"></div>');
  if (opts.className) sheet.className = 'sheet ' + opts.className;
  if (opts.maxHeight) sheet.style.maxHeight = opts.maxHeight;
  sheet.appendChild(el('<div class="grabber"></div>'));

  const head = el('<div class="sheet-head"></div>');
  const titles = el('<div style="flex:1;min-width:0"></div>');
  const h2 = el('<h2></h2>');
  h2.textContent = opts.title || '';
  titles.appendChild(h2);
  if (opts.subtitle) {
    const sub = el('<div class="sheet-title-sub"></div>');
    sub.textContent = opts.subtitle;
    titles.appendChild(sub);
  }
  head.appendChild(titles);
  if (opts.dismissible !== false) {
    const closeBtn = el('<button type="button" aria-label="关闭">关闭</button>');
    closeBtn.addEventListener('click', () => closeSheet(false));
    head.appendChild(closeBtn);
  }
  sheet.appendChild(head);

  const body = el('<div class="sheet-body"></div>');
  if (opts.flush) body.classList.add('flush');
  if (opts.content instanceof Node) body.appendChild(opts.content);
  else if (typeof opts.content === 'string') body.innerHTML = opts.content;
  sheet.appendChild(body);
  host.appendChild(scrim);
  host.appendChild(sheet);

  let closed = false;
  const onClose = opts.onClose;
  const handle = {
    sheet, body,
    close(immediate) { closeSheet(immediate); },
  };
  currentSheet = { handle, scrim, sheet, host, onClose, dismissible: opts.dismissible !== false, closed: false };

  if (opts.dismissible !== false) {
    scrim.addEventListener('click', () => closeSheet(false));
  }

  // 下拉关闭（从顶部把手区域拖动）
  let dragStart = null;
  const dragZone = el('<div style="position:absolute;left:0;right:0;top:0;height:34px"></div>');
  sheet.style.position = 'absolute';
  // 简单拖拽：监听 grabber 与 head 的 pointerdown
  const onDown = (e) => {
    if (e.button != null && e.button !== 0) return;
    // 点按标题栏里的按钮（如「关闭」）不启动下拉手势，避免 pointer capture 吞掉 click
    if (e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, [role="button"], [role="slider"]')) return;
    dragStart = { y: e.clientY, dy: 0, t: Date.now() };
    sheet.style.transition = 'none';
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const onMove = (e) => {
    if (!dragStart) return;
    const dy = Math.max(0, e.clientY - dragStart.y);
    dragStart.dy = dy;
    sheet.style.transform = `translateY(${dy}px)`;
  };
  const onUp = () => {
    if (!dragStart) return;
    const dy = dragStart.dy, dt = Date.now() - dragStart.t;
    dragStart = null;
    sheet.style.transition = '';
    sheet.style.transform = '';
    if (dy > 90 || (dy > 30 && dt < 220)) closeSheet(false);
  };
  const grab = sheet.querySelector('.grabber');
  const headEl = sheet.querySelector('.sheet-head');
  for (const zone of [grab, headEl]) {
    if (!zone) continue;
    zone.addEventListener('pointerdown', onDown);
    zone.addEventListener('pointermove', onMove);
    zone.addEventListener('pointerup', onUp);
    zone.addEventListener('pointercancel', onUp);
  }

  requestAnimationFrame(() => {
    if (currentSheet && currentSheet.closed) return;
    scrim.classList.add('show');
    sheet.classList.add('show');
  });
  return handle;
}

/** 关闭当前 Sheet。immediate=true 时无动画立即清理（用于立即打开另一个面板） */
export function closeSheet(immediate = false) {
  const cur = currentSheet;
  if (!cur) return;
  currentSheet = null;
  cur.closed = true;
  cur.scrim.classList.remove('show');
  cur.sheet.classList.remove('show');
  const cleanup = () => {
    if (currentSheet) return; // 已有新面板占用 host
    cur.host.classList.add('hidden');
    cur.host.innerHTML = '';
    if (typeof cur.onClose === 'function') {
      try { cur.onClose(); } catch (err) { console.warn('[墨页] 面板关闭回调出错', err); }
    }
  };
  if (immediate) cleanup();
  else setTimeout(cleanup, 300);
}

export function isSheetOpen() { return !!currentSheet; }

/** 强制立即关闭所有浮层（锁定应用前调用，避免敏感内容停留在遮罩之上） */
export function forceCloseOverlays() {
  if (currentActionSheetCancel) { try { currentActionSheetCancel(); } catch { /* ignore */ } }
  closeSheet(true);
  if (currentActionSheetCancel) { try { currentActionSheetCancel(); } catch { /* ignore */ } }
  const sh = document.getElementById('sheet-host');
  if (sh) { sh.classList.add('hidden'); sh.innerHTML = ''; }
  const d = document.getElementById('dialog-host');
  if (d) { d.className = 'hidden'; d.innerHTML = ''; }
}

let currentActionSheetCancel = null;

/* ---------- Action Sheet ---------- */

/**
 * @param {{title?:string, message?:string, items:Array<{label:string, sub?:string, danger?:boolean, onPick?:Function}>, cancelLabel?:string}} opts
 * @returns {Promise<any|null>} 选中项 onPick 的返回值；取消为 null
 */
export function actionSheet(opts = {}) {
  return new Promise((resolve) => {
    const host = document.getElementById('sheet-host');
    if (!host) { resolve(null); return; }
    closeSheet(true);
    host.classList.remove('hidden');
    host.innerHTML = '';
    const scrim = el('<div class="scrim"></div>');
    const wrap = el('<div class="action-sheet" role="dialog" aria-modal="true"></div>');

    const grp = el('<div class="as-group"></div>');
    if (opts.title || opts.message) {
      const head = el('<div class="as-head"></div>');
      if (opts.title) { const t = el('<div class="as-title"></div>'); t.textContent = opts.title; head.appendChild(t); }
      if (opts.message) { const m = el('<div class="as-msg"></div>'); m.textContent = opts.message; head.appendChild(m); }
      grp.appendChild(head);
    }
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      if (currentActionSheetCancel === cancelFn) currentActionSheetCancel = null;
      scrim.classList.remove('show');
      wrap.classList.remove('show');
      setTimeout(() => {
        if (!currentSheet && !host.querySelector('.sheet')) {
          host.classList.add('hidden');
          host.innerHTML = '';
        }
        resolve(val);
      }, 280);
    };
    const cancelFn = () => finish(null);
    currentActionSheetCancel = cancelFn;
    for (const it of opts.items || []) {
      const b = el('<button type="button" class="as-item"></button>');
      if (it.danger) b.classList.add('danger');
      const span = el('<span></span>');
      span.textContent = it.label;
      if (it.sub) {
        const small = el('<small></small>');
        small.textContent = it.sub;
        // 用外层包裹避免 <strong> 嵌套问题
        b.appendChild(span);
        b.appendChild(small);
      } else {
        b.appendChild(span);
      }
      b.addEventListener('click', () => {
        let val = null;
        try { val = typeof it.onPick === 'function' ? it.onPick() : (it.value != null ? it.value : it.label); } catch (err) { console.warn(err); }
        finish(val === undefined ? null : val);
      });
      grp.appendChild(b);
    }
    wrap.appendChild(grp);
    const cancel = el('<button type="button" class="as-cancel"></button>');
    cancel.textContent = opts.cancelLabel || '取消';
    cancel.addEventListener('click', cancelFn);
    wrap.appendChild(cancel);
    scrim.addEventListener('click', cancelFn);
    host.appendChild(scrim); host.appendChild(wrap);
    requestAnimationFrame(() => { scrim.classList.add('show'); wrap.classList.add('show'); });
  });
}

/* ---------- 对话框 ---------- */

function openDialog(build) {
  return new Promise((resolve) => {
    const host = document.getElementById('dialog-host');
    if (!host) { resolve(null); return; }
    host.className = 'overlay-host dialog-host';
    host.innerHTML = '';
    const scrim = el('<div class="scrim"></div>');
    const dlg = el('<div class="dialog" role="dialog" aria-modal="true"></div>');
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      scrim.classList.remove('show');
      dlg.classList.remove('show');
      setTimeout(() => {
        host.className = 'hidden';
        host.innerHTML = '';
        resolve(val);
      }, 200);
    };
    build({ dlg, finish });
    scrim.addEventListener('click', () => finish(null));
    host.appendChild(scrim); host.appendChild(dlg);
    requestAnimationFrame(() => { scrim.classList.add('show'); dlg.classList.add('show'); });
  });
}

/**
 * 确认对话框
 * @returns {Promise<boolean>}
 */
export function confirmDialog({ title, message, confirmText = '确定', cancelText = '取消', danger = false }) {
  return openDialog(({ dlg, finish }) => {
    const h = el('<h3></h3>'); h.textContent = title || ''; dlg.appendChild(h);
    if (message) { const p = el('<p></p>'); p.textContent = message; dlg.appendChild(p); }
    const btns = el('<div class="dlg-btns"></div>');
    const cancel = el('<button type="button" class="btn"></button>');
    cancel.textContent = cancelText;
    cancel.addEventListener('click', () => finish(false));
    const ok = el('<button type="button" class="btn"></button>');
    ok.classList.add(danger ? 'danger' : 'primary');
    ok.textContent = confirmText;
    ok.addEventListener('click', () => finish(true));
    btns.appendChild(cancel); btns.appendChild(ok);
    dlg.appendChild(btns);
  }).then((v) => v === true);
}

/**
 * 单行 / 多行文本输入对话框
 * @returns {Promise<string|null>} 取消返回 null；确认返回去掉首尾空白后的文本
 */
export function inputDialog({ title, message, value = '', placeholder = '', maxlength = 60, multiline = false, confirmText = '保存', allowEmpty = false, inputMode = 'text', validate = null }) {
  return openDialog(({ dlg, finish }) => {
    const h = el('<h3></h3>'); h.textContent = title || ''; dlg.appendChild(h);
    if (message) { const p = el('<p></p>'); p.textContent = message; dlg.appendChild(p); }
    let input;
    if (multiline) {
      input = el('<textarea rows="3"></textarea>');
      input.style.minHeight = '84px';
      input.style.resize = 'none';
    } else {
      input = el('<input type="text">');
    }
    input.value = value || '';
    input.placeholder = placeholder || '';
    input.maxLength = maxlength;
    if (inputMode && inputMode !== 'text') input.setAttribute('inputmode', inputMode);
    else input.setAttribute('inputmode', 'text');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    dlg.appendChild(input);
    const count = el('<div class="dlg-count"></div>');
    const errEl = el('<div class="dlg-error"></div>');
    errEl.style.cssText = 'font-size:12px;color:var(--danger);text-align:center;margin:-8px 0 10px;min-height:16px;line-height:1.4';
    const sync = () => {
      count.textContent = `${input.value.length} / ${maxlength}`;
      errEl.textContent = '';
    };
    sync();
    input.addEventListener('input', sync);
    dlg.appendChild(count);
    dlg.appendChild(errEl);

    const btns = el('<div class="dlg-btns"></div>');
    const cancel = el('<button type="button" class="btn"></button>');
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => finish(null));
    const ok = el('<button type="button" class="btn primary"></button>');
    ok.textContent = confirmText;
    const syncOk = () => { ok.disabled = !allowEmpty && input.value.trim().length === 0; };
    syncOk();
    input.addEventListener('input', syncOk);
    const submit = () => {
      const v = input.value.trim();
      if (!allowEmpty && !v) return;
      if (typeof validate === 'function') {
        const msg = validate(v);
        if (msg) { errEl.textContent = msg; return; }
      }
      finish(v);
    };
    ok.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !multiline) { e.preventDefault(); ok.click(); }
      if (e.key === 'Escape') finish(null);
    });
    btns.appendChild(cancel); btns.appendChild(ok);
    dlg.appendChild(btns);
    setTimeout(() => { try { input.focus({ preventScroll: true }); } catch { /* ignore */ } }, 120);
  });
}

/* ---------- 表单控件 ---------- */

/**
 * iOS 式分段控件
 * @param {Array<{value:any, label:string}>} options
 */
export function segmented(options, value, onChange, className = '') {
  const wrap = el('<div class="segmented"></div>');
  if (className) wrap.className = 'segmented ' + className;
  wrap.setAttribute('role', 'group');
  for (const o of options) {
    const b = el('<button type="button"></button>');
    b.textContent = o.label;
    if (o.value === value) b.classList.add('active');
    b.addEventListener('click', () => {
      if (b.classList.contains('active')) return;
      wrap.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      if (typeof onChange === 'function') onChange(o.value);
    });
    wrap.appendChild(b);
  }
  return wrap;
}

/** iOS 式开关 */
export function switchEl(checked, onChange, disabled = false) {
  const label = el('<label class="switch"></label>');
  const input = el('<input type="checkbox">');
  input.checked = !!checked;
  input.disabled = !!disabled;
  if (disabled) input.disabled = true;
  input.addEventListener('change', () => { if (typeof onChange === 'function') onChange(input.checked); });
  label.appendChild(input);
  label.appendChild(el('<span class="track"></span>'));
  return label;
}

/** 紧凑图标按钮（SVG 字符串需由调用方提供可信常量） */
export function iconButton(svg, label, onClick, extraClass = '') {
  const b = el('<button type="button" class="icon-btn"></button>');
  if (extraClass) b.className = 'icon-btn ' + extraClass;
  b.setAttribute('aria-label', label);
  b.title = label;
  b.innerHTML = svg;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/** 关闭顶部所有浮层（Esc） */
export function closeTopOverlay() {
  const dlg = document.getElementById('dialog-host');
  if (dlg && !dlg.classList.contains('hidden')) {
    const c = dlg.querySelector('.dialog .btn');
    if (c) c.click();
    return true;
  }
  if (currentSheet) { closeSheet(false); return true; }
  const s = document.getElementById('sheet-host');
  if (s && !s.classList.contains('hidden')) { closeSheet(false); return true; }
  return false;
}
