// privacy.js — 隐私能力：应用锁（数字密码 / PBKDF2）、可选面容、自动锁定、私密分组会话、
// 隐私模式总开关（快照还原）、隐私封面配置、应用切换遮罩。
// 密码只以「随机盐 + PBKDF2 哈希」形式存储，绝不保存明文或可逆值。

import { kvGet, kvSet, deleteDatabase } from './db.js';
import { uid, clamp } from './util.js';
import { toast, confirmDialog, inputDialog, actionSheet, el, segmented, switchEl } from './ui.js';

const DEFAULT_SECURITY = {
  enabled: false,            // 应用锁开关
  digits: 4,                 // 4 | 6
  salt: null,                // base64
  hash: null,                // base64
  iterations: 100000,
  autoLock: 'immediate',     // immediate | 1m | 5m | 15m | never
  biometric: null,           // { credentialId } 或 null
  biometricReason: '',       // 不可用 / 注册失败原因（仅说明用）
  privateCover: 'off',       // off | secret | all
  incognitoDefault: false,
  switchMask: true,
  privacyMode: false,
  privacySnapshot: null,     // 打开隐私模式前的四项快照
  failedCount: 0,            // 连续错误次数（持久化）
  cooldownUntil: 0,          // 冷却截止时间戳
};

const AUTO_LOCK_OPTIONS = [
  { value: 'immediate', label: '立即' },
  { value: '1m', label: '1 分钟' },
  { value: '5m', label: '5 分钟' },
  { value: '15m', label: '15 分钟' },
  { value: 'never', label: '不自动锁定' },
];

const PRIVATE_COVER_OPTIONS = [
  { value: 'off', label: '关' },
  { value: 'secret', label: '仅私密分组' },
  { value: 'all', label: '全部' },
];

let sec = normalizeSecurity(null);
let privateUnlocked = false;   // 当前会话私密分组是否已解锁
let lockShowing = false;       // 锁屏是否正在显示
let maskEngaged = false;       // 应用切换遮罩是否已覆盖
const listeners = new Set();

function normalizeSecurity(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const okAuto = AUTO_LOCK_OPTIONS.some((o) => o.value === r.autoLock);
  const okCover = PRIVATE_COVER_OPTIONS.some((o) => o.value === r.privateCover);
  return {
    enabled: r.enabled === true && !!r.salt && !!r.hash,
    digits: r.digits === 6 ? 6 : 4,
    salt: typeof r.salt === 'string' ? r.salt : null,
    hash: typeof r.hash === 'string' ? r.hash : null,
    iterations: Number.isFinite(r.iterations) && r.iterations >= 10000 ? Math.round(r.iterations) : 100000,
    autoLock: okAuto ? r.autoLock : 'immediate',
    biometric: r.biometric && typeof r.biometric.credentialId === 'string' ? { credentialId: r.biometric.credentialId } : null,
    biometricReason: typeof r.biometricReason === 'string' ? r.biometricReason : '',
    privateCover: okCover ? r.privateCover : 'off',
    incognitoDefault: r.incognitoDefault === true,
    switchMask: r.switchMask !== false,
    privacyMode: r.privacyMode === true,
    privacySnapshot: (r.privacySnapshot && typeof r.privacySnapshot === 'object') ? r.privacySnapshot : null,
    failedCount: Number.isFinite(r.failedCount) ? Math.max(0, Math.round(r.failedCount)) : 0,
    cooldownUntil: Number.isFinite(r.cooldownUntil) ? Math.round(r.cooldownUntil) : 0,
  };
}

export function getSecurity() { return sec; }
export function isAppLockEnabled() { return !!sec.enabled; }
export function isPrivateUnlocked() { return privateUnlocked; }
export function isLockShowing() { return lockShowing; }
export function isMaskEngaged() { return maskEngaged; }

export function onPrivacyChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit() {
  for (const fn of [...listeners]) {
    try { fn(); } catch (err) { console.warn('[墨页] 隐私状态回调出错', err); }
  }
}

export async function loadSecurity() {
  const raw = await kvGet('security', null);
  sec = normalizeSecurity(raw);
  // 冷却已过期则清零错误计数
  if (sec.cooldownUntil && Date.now() >= sec.cooldownUntil) {
    sec.cooldownUntil = 0;
    sec.failedCount = 0;
    await saveSecurity();
  }
  return sec;
}

export async function saveSecurity() {
  try {
    await kvSet('security', { ...sec });
  } catch (err) {
    console.error('[墨页] 保存安全设置失败', err);
  }
}

/* ---------- WebCrypto 基础 ---------- */

function bytesToB64(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function b64url(bytes) {
  return bytesToB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBytes(s) {
  let b = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  return b64ToBytes(b);
}
function randomBytes(n) {
  const u = new Uint8Array(n);
  crypto.getRandomValues(u);
  return u;
}
function timingSafeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function derive(password, saltBytes, iterations) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' }, key, 256
  );
  return new Uint8Array(bits);
}

/** 校验密码（在冷却期内直接返回 false，不进行派生） */
async function verifyPassword(password) {
  if (!sec.enabled || !sec.salt || !sec.hash) return false;
  try {
    const got = await derive(password, b64ToBytes(sec.salt), sec.iterations);
    return timingSafeEqual(got, b64ToBytes(sec.hash));
  } catch (err) {
    console.error('[墨页] 密码校验出错', err);
    return false;
  }
}

/* ---------- 锁屏 / 数字键盘（自绘） ---------- */

const KEYPAD_SVG_DEL = '<svg viewBox="0 0 24 24"><path d="M9 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6-7z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/></svg>';
const KEYPAD_SVG_FACE = '<svg viewBox="0 0 24 24"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3.2"/></svg>';

function hapticShake(node) {
  if (!node) return;
  node.classList.remove('shake');
  // 强制回流以重启动画
  void node.offsetWidth;
  node.classList.add('shake');
  setTimeout(() => node.classList.remove('shake'), 340);
}

/**
 * 在 #lock-host 里挂载一个数字键盘界面。
 * @param {{subtitle?:string, title?:string, digits?:number, cancelable?:boolean, allowForgot?:boolean,
 *          showBiometric?:boolean, onSubmit:(code:string)=>Promise<boolean|'keep'|'close'>,
 *          onCancel?:Function, onForgot?:Function, digitsChooser?:boolean, chooserValue?:number,
 *          onDigitsChange?:Function, plain?:boolean}} opts
 * @returns {{destroy:Function, setSubtitle:Function, setMsg:Function, clear:Function, setDigits:Function, getDigits:Function, shake:Function, setBusy:Function}}
 */
function mountKeypad(opts) {
  const host = document.getElementById('lock-host');
  const prevHtml = host.innerHTML;
  const wasHidden = host.classList.contains('hidden');
  host.classList.remove('hidden');
  host.innerHTML = '';

  const screen = el('<div class="lock-screen" role="dialog" aria-modal="true"></div>');
  const icon = el('<div class="lk-icon"><img src="./icons/icon-192.png" alt=""></div>');
  const name = el('<div class="lk-name"></div>'); name.textContent = '墨页';
  const sub = el('<div class="lk-sub"></div>'); sub.textContent = opts.subtitle || '';
  screen.appendChild(icon); screen.appendChild(name); screen.appendChild(sub);

  let digitsCount = opts.digits || 4;
  if (opts.digitsChooser) {
    const chooser = el('<div class="pill-row" style="margin-top:12px;justify-content:center"></div>');
    const mk = (n) => {
      const b = el('<button type="button" class="pill"></button>');
      b.textContent = `${n} 位`;
      if (n === digitsCount) b.classList.add('active');
      b.addEventListener('click', () => {
        if (digitsCount === n) return;
        digitsCount = n;
        chooser.querySelectorAll('.pill').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        api.setDigits(n, true);
        if (opts.onDigitsChange) opts.onDigitsChange(n);
      });
      chooser.appendChild(b);
    };
    mk(4); mk(6);
    screen.appendChild(chooser);
  }

  const dots = el('<div class="lk-dots"></div>');
  const msg = el('<div class="lk-msg"></div>');
  screen.appendChild(dots); screen.appendChild(msg);

  const pad = el('<div class="lk-pad"></div>');
  let input = '';
  let busy = false;
  let lockedOut = false;
  let destroyed = false;

  const renderDots = () => {
    dots.innerHTML = '';
    for (let i = 0; i < digitsCount; i++) {
      const d = el('<span class="lk-dot"></span>');
      if (i < input.length) d.classList.add('on');
      dots.appendChild(d);
    }
  };

  const setKeysDisabled = (disabled) => {
    pad.querySelectorAll('.lk-key').forEach((k) => {
      if (k.classList.contains('plain')) return;
      if (disabled) k.setAttribute('disabled', '');
      else k.removeAttribute('disabled');
    });
  };

  const shake = () => {
    hapticShake(dots);
    hapticShake(pad);
  };

  const finishSubmit = async () => {
    if (busy || lockedOut) return;
    busy = true;
    let res = false;
    try {
      res = await opts.onSubmit(input);
    } catch (err) {
      console.error('[墨页] 锁屏提交出错', err);
      res = false;
    }
    busy = false;
    if (destroyed) return;
    if (res === 'close') { api.destroy(); return; }
    if (res === 'keep') { input = ''; renderDots(); return; }
    if (res !== true) {
      input = '';
      renderDots();
      shake();
    }
  };

  const press = (ch) => {
    if (busy || lockedOut) return;
    if (input.length >= digitsCount) return;
    input += ch;
    renderDots();
    if (input.length === digitsCount) setTimeout(() => { finishSubmit(); }, 90);
  };

  const removeOne = () => {
    if (busy || lockedOut) return;
    input = input.slice(0, -1);
    renderDots();
  };

  const keyDefs = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'blank', '0', 'del'];
  for (const k of keyDefs) {
    let b;
    if (k === 'blank') {
      b = el('<span class="lk-key plain" style="background:transparent;box-shadow:none"></span>');
      b.setAttribute('aria-hidden', 'true');
    } else if (k === 'del') {
      b = el('<button type="button" class="lk-key plain" aria-label="删除"></button>');
      b.innerHTML = KEYPAD_SVG_DEL;
      b.addEventListener('click', removeOne);
    } else {
      b = el('<button type="button" class="lk-key"></button>');
      b.textContent = k;
      b.setAttribute('aria-label', k);
      b.addEventListener('click', () => press(k));
    }
    pad.appendChild(b);
  }
  screen.appendChild(pad);

  const bottom = el('<div class="lk-bottom"></div>');
  const leftSlot = el('<div></div>');
  const rightSlot = el('<div></div>');
  bottom.appendChild(leftSlot); bottom.appendChild(rightSlot);

  if (opts.showBiometric) {
    const bio = el('<button type="button" class="lk-link accent" aria-label="面容或指纹解锁"></button>');
    bio.innerHTML = KEYPAD_SVG_FACE + '<span style="margin-left:4px">面容解锁</span>';
    bio.style.display = 'inline-flex'; bio.style.alignItems = 'center'; bio.style.gap = '4px';
    bio.addEventListener('click', async () => {
      if (busy || lockedOut) return;
      const ok = await opts.onBiometric();
      if (ok) api.destroy();
    });
    leftSlot.appendChild(bio);
  } else if (opts.cancelable) {
    const cancel = el('<button type="button" class="lk-link">取消</button>');
    cancel.addEventListener('click', () => { api.destroy(); if (opts.onCancel) opts.onCancel(); });
    leftSlot.appendChild(cancel);
  }
  if (opts.allowForgot) {
    const forgot = el('<button type="button" class="lk-link">忘记密码？</button>');
    forgot.addEventListener('click', () => { if (opts.onForgot) opts.onForgot(); });
    rightSlot.appendChild(forgot);
  }
  screen.appendChild(bottom);
  host.appendChild(screen);

  renderDots();

  let cooldownTimer = null;
  const api = {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
      if (opts.onDestroy) opts.onDestroy();
      host.innerHTML = '';
      host.classList.add('hidden');
      if (!wasHidden) { host.classList.add('hidden'); }
      void prevHtml;
    },
    setSubtitle(t) { sub.textContent = t || ''; },
    setMsg(t, info) {
      msg.textContent = t || '';
      msg.classList.toggle('info', !!info);
      if (info) msg.style.color = '';
    },
    clear() { input = ''; renderDots(); },
    setDigits(n, keepInput) { digitsCount = n; if (!keepInput) input = ''; renderDots(); },
    getDigits() { return digitsCount; },
    shake,
    setBusy(b) { busy = !!b; },
    setLockedOut(until, formatLeft) {
      if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
      const tick = () => {
        const left = Math.ceil((until - Date.now()) / 1000);
        if (left <= 0) {
          lockedOut = false;
          setKeysDisabled(false);
          msg.textContent = '';
          msg.style.color = '';
          if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; }
          return;
        }
        lockedOut = true;
        setKeysDisabled(true);
        msg.style.color = '';
        msg.textContent = formatLeft ? formatLeft(left) : `请 ${left} 秒后再试`;
      };
      tick();
      if (lockedOut) cooldownTimer = setInterval(tick, 500);
    },
    isLockedOut() { return lockedOut; },
  };
  return api;
}

/* ---------- 忘记密码：清空全部数据 ---------- */

async function forgotPasswordFlow(lockApi) {
  const ok1 = await confirmDialog({
    title: '忘记密码',
    message: '本机没有后门，忘记密码只能清空全部书库、进度、书签与设置。清空后无法恢复。',
    confirmText: '继续',
    danger: true,
  });
  if (!ok1) return;
  const typed = await inputDialog({
    title: '确认清空',
    message: '请输入「清空」二字确认。此操作会删除本机全部数据并回到初始状态。',
    placeholder: '清空',
    maxlength: 4,
    confirmText: '清空并重置',
    validate: (v) => (v === '清空' ? '' : '请输入「清空」二字'),
  });
  if (typed !== '清空') return;
  try { if (lockApi) lockApi.destroy(); } catch { /* ignore */ }
  try { await deleteDatabase(); } catch (err) { console.warn('[墨页] 清空数据库失败', err); }
  try { localStorage.clear(); } catch { /* ignore */ }
  try { sessionStorage.clear(); } catch { /* ignore */ }
  // 重新加载到初始状态
  location.reload();
}

/* ---------- 解锁 / 验证 浮层 ---------- */

/**
 * 应用锁解锁界面（冷启动 / 返回前台触发）。
 * @param {{reason?:string}} opts
 * @returns {Promise<boolean>}
 */
export function showLockScreen(opts = {}) {
  if (!sec.enabled) return Promise.resolve(true);
  if (lockShowing) return Promise.resolve(false);
  lockShowing = true;
  privateUnlocked = false;
  emit();
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      lockShowing = false;
      resolve(ok);
    };
    const mount = () => {
      const kp = mountKeypad({
        subtitle: sec.digits === 6 ? '输入 6 位密码' : '输入 4 位密码',
        digits: sec.digits,
        allowForgot: true,
        showBiometric: !!sec.biometric,
        onBiometric: async () => {
          const ok = await verifyBiometric();
          if (ok) {
            await clearFailures();
            finish(true);
            return true;
          }
          toast('面容验证未通过，请使用数字密码');
          return false;
        },
        onForgot: () => { forgotPasswordFlow(kp); },
        onSubmit: async (code) => {
          if (kp.isLockedOut()) return 'keep';
          const ok = await verifyPassword(code);
          if (ok) {
            await clearFailures();
            kp.destroy();
            finish(true);
            return true;
          }
          await registerFailure();
          if (sec.cooldownUntil && Date.now() < sec.cooldownUntil) {
            kp.setMsg('');
            kp.setLockedOut(sec.cooldownUntil);
          } else {
            kp.setMsg(sec.failedCount > 0 ? `密码不正确，还剩 ${Math.max(0, 5 - sec.failedCount)} 次机会` : '密码不正确');
          }
          return false;
        },
        onDestroy: () => { /* finish is called by callers */ },
      });
      if (sec.cooldownUntil && Date.now() < sec.cooldownUntil) {
        kp.setMsg('');
        kp.setLockedOut(sec.cooldownUntil);
      }
    };
    mount();
  });
}

async function registerFailure() {
  // 冷却期已过则重新计数
  if (sec.cooldownUntil && Date.now() >= sec.cooldownUntil) {
    sec.cooldownUntil = 0;
    sec.failedCount = 0;
  }
  sec.failedCount = (sec.failedCount || 0) + 1;
  if (sec.failedCount >= 5) {
    sec.cooldownUntil = Date.now() + 30000;
    sec.failedCount = 5;
  }
  await saveSecurity();
}
async function clearFailures() {
  if (sec.failedCount || sec.cooldownUntil) {
    sec.failedCount = 0;
    sec.cooldownUntil = 0;
    await saveSecurity();
  }
}

/**
 * 验证当前密码（可取消），用于修改密码、关闭应用锁、导出备份等敏感操作。
 * @param {{title?:string}} opts
 * @returns {Promise<boolean>}
 */
export function verifyCurrentPassword(opts = {}) {
  if (!sec.enabled) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    const kp = mountKeypad({
      subtitle: opts.title || '请输入当前密码',
      digits: sec.digits,
      cancelable: true,
      showBiometric: false,
      onCancel: () => finish(false),
      onSubmit: async (code) => {
        if (kp.isLockedOut()) return 'keep';
        const ok = await verifyPassword(code);
        if (ok) {
          finish(true);
          kp.destroy();
          return true;
        }
        await registerFailure();
        if (sec.cooldownUntil && Date.now() < sec.cooldownUntil) kp.setLockedOut(sec.cooldownUntil);
        else kp.setMsg('密码不正确');
        return false;
      },
      onDestroy: () => finish(false),
    });
    if (sec.cooldownUntil && Date.now() < sec.cooldownUntil) kp.setLockedOut(sec.cooldownUntil);
  });
}

/**
 * 设置新密码流程：选择 4/6 位 → 输入两次 → 返回派生结果。
 * @returns {Promise<{digits:number, salt:string, hash:string, iterations:number}|null>}
 */
export function setupPasswordFlow() {
  return new Promise((resolve) => {
    let result = null;
    let step = 'first';
    let firstCode = '';
    let digits = 4;
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const kp = mountKeypad({
      subtitle: '设置 4 位数字密码',
      digits,
      digitsChooser: true,
      cancelable: true,
      allowForgot: false,
      onDigitsChange: (n) => {
        digits = n;
        if (step === 'first') kp.setSubtitle(`设置 ${n} 位数字密码`);
        else kp.setSubtitle(`再输入一次确认（${n} 位）`);
      },
      onCancel: () => { kp.destroy(); finish(null); },
      onSubmit: async (code) => {
        if (step === 'first') {
          firstCode = code;
          step = 'confirm';
          kp.setDigits(digits, false);
          kp.setSubtitle(`再输入一次确认（${digits} 位）`);
          kp.setMsg('');
          kp.clear();
          return 'keep';
        }
        if (code !== firstCode) {
          firstCode = '';
          step = 'first';
          kp.clear();
          kp.setSubtitle(`设置 ${digits} 位数字密码`);
          kp.setMsg('两次输入不一致，请重新设置');
          return false;
        }
        const salt = randomBytes(16);
        const iterations = 100000;
        const hash = await derive(code, salt, iterations);
        result = { digits, salt: bytesToB64(salt), hash: bytesToB64(hash), iterations };
        kp.destroy();
        finish(result);
        return true;
      },
      onDestroy: () => finish(result),
    });
  });
}

/* ---------- 面容 / 指纹（WebAuthn 平台认证器，可选） ---------- */

export async function biometricAvailable() {
  try {
    if (!window.PublicKeyCredential || !navigator.credentials) return false;
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') return false;
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch { return false; }
}

export async function registerBiometric() {
  try {
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: randomBytes(32),
        rp: { name: '墨页' },
        user: { id: randomBytes(16), name: 'inkleaf-local', displayName: '墨页' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
        timeout: 60000,
        attestation: 'none',
      },
    });
    if (!cred || !cred.rawId) return false;
    sec.biometric = { credentialId: bytesToB64(new Uint8Array(cred.rawId)) };
    sec.biometricReason = '';
    await saveSecurity();
    return true;
  } catch (err) {
    sec.biometricReason = '注册未完成或当前环境不支持';
    console.warn('[墨页] 面容注册未完成', err && err.name);
    return false;
  }
}

export async function verifyBiometric() {
  if (!sec.biometric) return false;
  try {
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        allowCredentials: [{ type: 'public-key', id: b64urlToBytes(b64ToB64url(sec.biometric.credentialId)) }],
        userVerification: 'required',
        timeout: 60000,
      },
    });
    return !!cred;
  } catch (err) {
    console.warn('[墨页] 面容验证未完成', err && err.name);
    return false;
  }
}
function b64ToB64url(b64) {
  return String(b64).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* ---------- 应用锁配置操作 ---------- */

export async function enableAppLock() {
  const res = await setupPasswordFlow();
  if (!res) return false;
  sec.enabled = true;
  sec.digits = res.digits;
  sec.salt = res.salt;
  sec.hash = res.hash;
  sec.iterations = res.iterations;
  sec.failedCount = 0;
  sec.cooldownUntil = 0;
  await saveSecurity();
  emit();
  return true;
}

export async function changePassword() {
  const ok = await verifyCurrentPassword({ title: '修改密码 · 请先输入当前密码' });
  if (!ok) return false;
  const res = await setupPasswordFlow();
  if (!res) return false;
  sec.digits = res.digits;
  sec.salt = res.salt;
  sec.hash = res.hash;
  sec.iterations = res.iterations;
  sec.failedCount = 0;
  sec.cooldownUntil = 0;
  await saveSecurity();
  emit();
  // 修改密码后立即重新上锁一次
  await showLockScreen({ reason: 'changed' });
  return true;
}

export async function disableAppLock() {
  const ok = await verifyCurrentPassword({ title: '关闭应用锁 · 请输入当前密码' });
  if (!ok) return false;
  sec.enabled = false;
  sec.salt = null;
  sec.hash = null;
  sec.biometric = null;
  sec.failedCount = 0;
  sec.cooldownUntil = 0;
  privateUnlocked = false;
  await saveSecurity();
  emit();
  return true;
}

/** 立即锁定：收起私密分组并（若已开启应用锁）立刻显示锁屏 */
export function lockNow() {
  privateUnlocked = false;
  emit();
  if (sec.enabled && !lockShowing) {
    try { showLockScreen({ reason: 'manual' }).then(() => emit()); } catch { /* ignore */ }
  }
}

export function autoLockDelayMs() {
  switch (sec.autoLock) {
    case 'immediate': return 0;
    case '1m': return 60 * 1000;
    case '5m': return 5 * 60 * 1000;
    case '15m': return 15 * 60 * 1000;
    default: return Infinity;
  }
}

/* ---------- 私密分组 ---------- */

export function lockPrivateGroup() {
  if (!privateUnlocked) return;
  privateUnlocked = false;
  emit();
}

/**
 * 解锁私密分组（当前会话）。若尚未设置应用锁，则先引导设置密码。
 * @returns {Promise<boolean>}
 */
export async function unlockPrivateGroup() {
  if (privateUnlocked) return true;
  if (!sec.enabled) {
    const okSet = await confirmDialog({
      title: '先设置应用锁',
      message: '私密分组需要数字密码保护。现在设置一个 4 位或 6 位密码？',
      confirmText: '设置密码',
    });
    if (!okSet) return false;
    const enabled = await enableAppLock();
    if (!enabled) return false;
    privateUnlocked = true;
    emit();
    return true;
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    const kp = mountKeypad({
      subtitle: '解锁私密分组',
      digits: sec.digits,
      cancelable: true,
      showBiometric: !!sec.biometric,
      onBiometric: async () => {
        const ok = await verifyBiometric();
        if (ok) {
          await clearFailures();
          privateUnlocked = true;
          emit();
          finish(true);
          kp.destroy();
          return true;
        }
        toast('面容验证未通过，请使用数字密码');
        return false;
      },
      onCancel: () => finish(false),
      onSubmit: async (code) => {
        if (kp.isLockedOut()) return 'keep';
        const ok = await verifyPassword(code);
        if (ok) {
          await clearFailures();
          privateUnlocked = true;
          emit();
          finish(true);
          kp.destroy();
          return true;
        }
        await registerFailure();
        if (sec.cooldownUntil && Date.now() < sec.cooldownUntil) kp.setLockedOut(sec.cooldownUntil);
        else kp.setMsg('密码不正确');
        return false;
      },
      onDestroy: () => finish(false),
    });
    if (sec.cooldownUntil && Date.now() < sec.cooldownUntil) kp.setLockedOut(sec.cooldownUntil);
  });
}

/* ---------- 隐私模式总开关 ---------- */

export async function setPrivacyMode(on) {
  if (on === sec.privacyMode) return;
  if (on) {
    sec.privacySnapshot = {
      switchMask: sec.switchMask,
      privateCover: sec.privateCover,
      incognitoDefault: sec.incognitoDefault,
      autoLock: sec.autoLock,
    };
    sec.privacyMode = true;
    sec.switchMask = true;
    sec.privateCover = 'all';
    sec.incognitoDefault = true;
    sec.autoLock = 'immediate';
  } else {
    const snap = sec.privacySnapshot || {};
    sec.privacyMode = false;
    if (typeof snap.switchMask === 'boolean') sec.switchMask = snap.switchMask;
    if (PRIVATE_COVER_OPTIONS.some((o) => o.value === snap.privateCover)) sec.privateCover = snap.privateCover;
    if (typeof snap.incognitoDefault === 'boolean') sec.incognitoDefault = snap.incognitoDefault;
    if (AUTO_LOCK_OPTIONS.some((o) => o.value === snap.autoLock)) sec.autoLock = snap.autoLock;
    sec.privacySnapshot = null;
  }
  await saveSecurity();
  emit();
}

/* ---------- 应用切换遮罩 ---------- */

/** 同步加遮罩类并显示遮罩层（无动画、不依赖异步资源） */
export function engageMask() {
  if (!sec.switchMask) return;
  maskEngaged = true;
  document.documentElement.classList.add('privacy-mask');
  const m = document.getElementById('privacy-mask');
  if (m) m.classList.remove('hidden');
}

export function releaseMask() {
  if (!maskEngaged) return;
  maskEngaged = false;
  const m = document.getElementById('privacy-mask');
  if (m) m.classList.add('hidden');
  document.documentElement.classList.remove('privacy-mask');
}

/* ---------- 「我的 → 隐私与安全」区域 ---------- */

function secRow({ label, sub, value, valueClass, chevron, onClick, rightEl }) {
  const tag = onClick ? 'button' : 'div';
  const row = el(`<${tag} class="list-row"${onClick ? ' type="button"' : ''}></${tag}>`);
  const lab = el('<div class="lr-label"></div>');
  const t = el('<div></div>'); t.textContent = label;
  lab.appendChild(t);
  if (sub) { const s = el('<div class="lr-sub"></div>'); s.textContent = sub; lab.appendChild(s); }
  row.appendChild(lab);
  if (rightEl) row.appendChild(rightEl);
  if (value != null) {
    const v = el('<div class="lr-value"></div>');
    v.textContent = value;
    if (valueClass) v.classList.add(valueClass);
    row.appendChild(v);
  }
  if (chevron) row.appendChild(el('<svg class="chev" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>'));
  if (onClick) row.addEventListener('click', onClick);
  return row;
}

function refreshApp(app) {
  try { if (app && typeof app.refreshAll === 'function') app.refreshAll(); } catch (err) { console.warn(err); }
}

/**
 * 渲染「我的 → 隐私与安全」分组。app 需提供 refreshAll / refreshMe / refreshLibrary 等回调。
 */
export function renderSecuritySection(host, app) {
  host.innerHTML = '';
  const label = el('<div class="group-label"></div>');
  label.textContent = '隐私与安全';
  host.appendChild(label);
  const group = el('<div class="list-group"></div>');
  host.appendChild(group);

  // 隐私模式总开关
  group.appendChild(secRow({
    label: '隐私模式',
    sub: '一键开启：遮罩、隐私封面、默认无痕阅读、立即自动锁定',
    rightEl: switchEl(sec.privacyMode, async (v) => {
      await setPrivacyMode(v);
      toast(v ? '隐私模式已开启' : '隐私模式已关闭');
      refreshApp(app);
    }),
  }));

  // 应用锁
  group.appendChild(secRow({
    label: '应用锁',
    sub: '4 位或 6 位数字密码，冷启动与返回前台时验证',
    value: sec.enabled ? '已开启' : '未开启',
    valueClass: sec.enabled ? 'accent' : '',
    chevron: true,
    onClick: async () => {
      if (!sec.enabled) {
        const ok = await enableAppLock();
        if (ok) toast('应用锁已开启');
        refreshApp(app);
        return;
      }
      const pick = await actionSheet({
        title: '应用锁',
        items: [
          { label: '立即锁定', onPick: () => 'lock' },
          { label: '修改密码', onPick: () => 'change' },
          { label: '关闭应用锁', danger: true, onPick: () => 'disable' },
        ],
      });
      if (pick === 'lock') {
        lockNow();
        return;
      }
      if (pick === 'change') {
        const ok = await changePassword();
        if (ok) toast('密码已更新');
        refreshApp(app);
      } else if (pick === 'disable') {
        const ok = await disableAppLock();
        if (ok) toast('应用锁已关闭');
        refreshApp(app);
      }
    },
  }));

  // 面容 / 指纹（仅应用锁开启且平台支持时显示可用状态）
  if (sec.enabled) {
    const bioRow = secRow({
      label: '使用面容 / 指纹解锁',
      sub: sec.biometric ? '已在本机注册平台认证器' : (sec.biometricReason || '仅在支持且注册成功时可用，失败自动回落数字密码'),
      rightEl: switchEl(!!sec.biometric, async (v) => {
        if (v) {
          const avail = await biometricAvailable();
          if (!avail) {
            sec.biometricReason = '当前环境不支持平台认证器';
            toast('当前环境不支持面容 / 指纹解锁');
          } else {
            const ok = await registerBiometric();
            if (ok) toast('面容 / 指纹已启用');
            else toast('未能完成注册，请继续使用数字密码');
          }
          await saveSecurity();
          refreshApp(app);
        } else {
          sec.biometric = null;
          sec.biometricReason = '';
          await saveSecurity();
          refreshApp(app);
        }
      }),
    });
    group.appendChild(bioRow);
  }

  // 自动锁定
  group.appendChild(secRow({
    label: '自动锁定',
    sub: '从后台回到前台时，按停留时长决定是否重新上锁',
    value: (AUTO_LOCK_OPTIONS.find((o) => o.value === sec.autoLock) || AUTO_LOCK_OPTIONS[0]).label,
    chevron: true,
    onClick: async () => {
      const pick = await actionSheet({
        title: '自动锁定',
        items: AUTO_LOCK_OPTIONS.map((o) => ({ label: o.label, onPick: () => o.value })),
      });
      if (pick) {
        sec.autoLock = pick;
        await saveSecurity();
        emit();
        refreshApp(app);
      }
    },
  }));

  // 私密分组入口
  group.appendChild(secRow({
    label: '私密分组',
    sub: '私密书不进「全部」、搜索、足迹与备份；锁定态只显示占位卡',
    value: privateUnlocked ? '已解锁' : (sec.enabled ? '已锁定' : '未设置密码'),
    valueClass: privateUnlocked ? 'accent' : '',
    chevron: true,
    onClick: async () => {
      if (privateUnlocked) {
        lockPrivateGroup();
        toast('私密分组已重新锁定');
        refreshApp(app);
        return;
      }
      const ok = await unlockPrivateGroup();
      if (ok) {
        // 进入私密分组
        try { if (app && typeof app.openPrivateGroup === 'function') app.openPrivateGroup(); } catch (err) { console.warn(err); }
      }
      refreshApp(app);
    },
  }));

  // 无痕阅读默认值
  group.appendChild(secRow({
    label: '无痕阅读',
    sub: '进入阅读器时默认不记录进度、书签与统计',
    rightEl: switchEl(sec.incognitoDefault, async (v) => {
      sec.incognitoDefault = v;
      await saveSecurity();
      emit();
    }),
  }));

  // 隐私封面
  group.appendChild(secRow({
    label: '隐私封面',
    sub: '替换封面与书名，防公共场合被瞥见',
    value: (PRIVATE_COVER_OPTIONS.find((o) => o.value === sec.privateCover) || PRIVATE_COVER_OPTIONS[0]).label,
    chevron: true,
    onClick: async () => {
      const pick = await actionSheet({
        title: '隐私封面',
        message: '开启后，对应书籍的封面会替换为纯色书脊，标题显示为「•••」。',
        items: PRIVATE_COVER_OPTIONS.map((o) => ({ label: o.label, onPick: () => o.value })),
      });
      if (pick) {
        sec.privateCover = pick;
        await saveSecurity();
        emit();
        refreshApp(app);
      }
    },
  }));

  // 应用切换遮罩
  group.appendChild(secRow({
    label: '应用切换遮罩',
    sub: '切到后台瞬间遮住界面，应用切换器里不出现封面与正文',
    rightEl: switchEl(sec.switchMask, async (v) => {
      sec.switchMask = v;
      await saveSecurity();
      emit();
    }),
  }));

  const fn = el('<div class="footnote"></div>');
  fn.textContent = '隐私模式用于防止他人随手翻看，无法阻止截屏、录屏或越狱设备读取本地数据。';
  host.appendChild(fn);

  // 若面容开关已打开但平台已不可用，异步更新说明
  if (sec.enabled) {
    biometricAvailable().then((avail) => {
      if (!avail && sec.biometric) {
        sec.biometricReason = '当前环境不可用';
      }
    }).catch(() => {});
  }
}

// 供测试 / 调试引用
export const __privacyInternals = { normalizeSecurity, derive, bytesToB64, b64ToBytes, clamp, uid };
