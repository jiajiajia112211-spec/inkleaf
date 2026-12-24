// comicview.js — 漫画阅读渲染：单页 / 横屏双页、适宽 / 适高 / 完整显示、条漫纵向拖动、
// 前后预读与离屏释放、双击与双指缩放、平移边界与翻页手势判定。

const clampNum = (n, a, b) => Math.min(b, Math.max(a, n));

export class ComicViewer {
  /**
   * @param {{
   *   host: HTMLElement, count: number, getPageBlob:(i:number)=>Promise<Blob|null>,
   *   getFit:()=>string, getRtl:()=>boolean, getPreload:()=>number, getDoublePage:()=>boolean,
   *   onPageChange:(i:number)=>void, onTapAt:(x:number,y:number)=>void,
   *   headerInset?:()=>{top:number,bottom:number}
   * }} opts
   */
  constructor(opts) {
    this.opts = opts;
    this.count = opts.count || 0;
    this.current = 0;
    this.cache = new Map(); // index → { url, img, w, h, ready, promise }
    this.scale = 1;
    this.tx = 0; this.ty = 0;
    this.disp = []; // [{index,w,h}]
    this.totalW = 0; this.totalH = 0;
    this.useDouble = false;
    this.destroyed = false;
    this.root = null;
    this.stage = null;
    this.zoom = null;
    this.skeleton = null;
    this.pointers = new Map();
    this.gesture = null;
    this.pinch = null;
    this.lastTap = null;
    this.tapTimer = null;
    this.preloadTimer = null;
    this.resizeTimer = null;
    this._onResize = () => {
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        if (this.destroyed) return;
        const cur = this.current;
        this.relayout(cur, true);
      }, 140);
    };
  }

  mount() {
    const host = this.opts.host;
    host.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'comic-view';
    const stage = document.createElement('div');
    stage.className = 'comic-stage';
    const zoom = document.createElement('div');
    zoom.className = 'comic-zoom';
    const sk = document.createElement('div');
    sk.className = 'comic-skeleton';
    stage.appendChild(zoom);
    stage.appendChild(sk);
    root.appendChild(stage);
    host.appendChild(root);
    this.root = root; this.stage = stage; this.zoom = zoom; this.skeleton = sk;

    this._pd = (e) => this.onPointerDown(e);
    this._pm = (e) => this.onPointerMove(e);
    this._pu = (e) => this.onPointerUp(e);
    this._pc = (e) => this.onPointerCancel(e);
    root.addEventListener('pointerdown', this._pd);
    root.addEventListener('pointermove', this._pm);
    root.addEventListener('pointerup', this._pu);
    root.addEventListener('pointercancel', this._pc);
    root.addEventListener('pointerleave', this._pu);
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onResize);
    return this;
  }

  async init(startIndex) {
    if (!this.count) return;
    await this.goTo(clampNum(startIndex || 0, 0, this.count - 1), { silent: true, reset: true });
  }

  stageSize() {
    return { w: this.stage ? this.stage.clientWidth : window.innerWidth, h: this.stage ? this.stage.clientHeight : window.innerHeight };
  }

  /* ---------- 缓存与加载 ---------- */

  loadPage(i) {
    if (i < 0 || i >= this.count) return Promise.resolve(null);
    if (this.cache.has(i)) return this.cache.get(i).promise;
    const entry = { url: null, img: null, w: 0, h: 0, ready: false, promise: null };
    entry.promise = (async () => {
      try {
        const blob = await this.opts.getPageBlob(i);
        if (!blob) throw new Error('页面不存在');
        if (this.destroyed) return entry;
        const url = URL.createObjectURL(blob);
        entry.url = url;
        const img = new Image();
        img.decoding = 'async';
        img.alt = '';
        img.draggable = false;
        img.src = url;
        entry.img = img;
        await new Promise((resolve) => {
          if (img.decode) img.decode().then(resolve, resolve);
          else { img.onload = resolve; img.onerror = resolve; }
        });
        entry.w = img.naturalWidth || 800;
        entry.h = img.naturalHeight || 1200;
        entry.ready = true;
        return entry;
      } catch (err) {
        console.warn('[墨页] 漫画页加载失败', i, err && err.message);
        entry.w = 800; entry.h = 1200; entry.ready = false;
        return entry;
      }
    })();
    this.cache.set(i, entry);
    return entry.promise;
  }

  releasePage(i) {
    const e = this.cache.get(i);
    if (!e) return;
    if (e.img) {
      try { e.img.removeAttribute('src'); } catch { /* ignore */ }
      try { if (e.img.parentNode) e.img.parentNode.removeChild(e.img); } catch { /* ignore */ }
    }
    if (e.url) { try { URL.revokeObjectURL(e.url); } catch { /* ignore */ } }
    this.cache.delete(i);
  }

  releaseFar() {
    for (const k of [...this.cache.keys()]) {
      if (Math.abs(k - this.current) > 5) this.releasePage(k);
    }
  }

  /* ---------- 双页判定 ---------- */

  computeDouble() {
    if (!this.opts.getDoublePage()) return false;
    const landscape = window.innerWidth > window.innerHeight;
    const { w } = this.stageSize();
    return landscape && window.innerWidth > 700 && w > 700 && this.count > 1;
  }

  pagesFor(i) {
    if (!this.useDouble) return [i];
    // 封面（第 1 页）单独显示；之后两页一组
    if (i === 0) return [0];
    const first = i % 2 === 0 ? i : i; // 起始页即当前页
    const partner = first + 1;
    return partner < this.count ? [first, partner] : [first];
  }

  /* ---------- 翻页 ---------- */

  async goTo(i, opts = {}) {
    if (this.destroyed) return;
    i = clampNum(Math.round(i), 0, this.count - 1);
    this.useDouble = this.computeDouble();
    const pages = this.pagesFor(i);
    this.current = i;
    if (opts.reset) this.resetZoom();
    if (this.skeleton) this.skeleton.classList.add('show');
    const entries = await Promise.all(pages.map((p) => this.loadPage(p)));
    if (this.destroyed) return;
    if (this.skeleton) this.skeleton.classList.remove('show');
    this.disp = [];
    this.zoom.innerHTML = '';
    // 阅读方向：从右到左时日漫第一页在右侧
    const rtl = !!this.opts.getRtl();
    const ordered = rtl ? [...pages].reverse() : [...pages];
    for (const p of ordered) {
      const e = this.cache.get(p);
      if (!e || !e.img) continue;
      if (!e.img.parentNode) this.zoom.appendChild(e.img);
      e.img.style.width = ''; e.img.style.height = '';
    }
    // 保证 DOM 顺序正确（清空后按顺序重新 append）
    for (const p of ordered) {
      const e = this.cache.get(p);
      if (e && e.img) this.zoom.appendChild(e.img);
    }
    this.ordered = ordered;
    this.layout();
    this.applyTransform();
    // 标记已就绪淡入
    requestAnimationFrame(() => {
      for (const p of ordered) {
        const e = this.cache.get(p);
        if (e && e.img && e.ready) e.img.classList.add('ready');
      }
    });
    this.releaseFar();
    this.schedulePreload();
    if (!opts.silent) {
      try { this.opts.onPageChange(this.current); } catch (err) { console.warn(err); }
    }
  }

  async relayout(i, resetZoom) {
    const wasDouble = this.useDouble;
    const pages = this.pagesFor(i);
    this.useDouble = this.computeDouble();
    if (wasDouble !== this.useDouble || resetZoom) {
      await this.goTo(i, { silent: true, reset: true });
    } else {
      // 尺寸变化：保留当前缩放比例，仅重新计算
      const keepScale = this.scale;
      const keepTx = this.tx, keepTy = this.ty;
      if (pages.some((p) => !this.cache.has(p))) await Promise.all(pages.map((p) => this.loadPage(p)));
      this.layout();
      if (Math.abs(keepScale - 1) < 0.01) { this.scale = 1; this.centerBase(); }
      else { this.scale = keepScale; this.tx = keepTx; this.ty = keepTy; this.clampTranslate(); }
      this.applyTransform();
    }
  }

  next() {
    if (this.scale > 1.01) return false;
    const pages = this.pagesFor(this.current);
    const step = pages.length;
    const target = this.current + step;
    if (target >= this.count) return false;
    this.goTo(target);
    return true;
  }

  prev() {
    if (this.scale > 1.01) return false;
    if (this.current <= 0) return false;
    this.goTo(Math.max(0, this.current - 1));
    return true;
  }

  /* ---------- 布局 ---------- */

  layout() {
    const { w: SW, h: SH } = this.stageSize();
    const fit = this.opts.getFit();
    const entries = (this.ordered || []).map((p) => this.cache.get(p)).filter((e) => e && e.w && e.h);
    if (!entries.length) return;
    const dims = entries.map((e) => {
      const strip = e.h / e.w > 2.2;
      let w, h;
      if (fit === 'width' || strip) { w = SW; h = w * (e.h / e.w); }
      else if (fit === 'height') { h = SH; w = h * (e.w / e.h); }
      else {
        const s = Math.min(SW / e.w, SH / e.h);
        w = e.w * s; h = e.h * s;
      }
      return { w, h };
    });
    if (entries.length === 2) {
      // 双页：按高度适配后，如总宽超屏则等比缩小
      const targetH = SH;
      for (let k = 0; k < dims.length; k++) {
        const e = entries[k];
        const w = targetH * (e.w / e.h);
        dims[k] = { w, h: targetH };
      }
      const total = dims[0].w + dims[1].w;
      if (total > SW) {
        const f = SW / total;
        for (const d of dims) { d.w *= f; d.h *= f; }
      }
    }
    let x = 0;
    this.totalW = dims.reduce((a, d) => a + d.w, 0);
    this.totalH = Math.max(...dims.map((d) => d.h));
    this.disp = [];
    for (let k = 0; k < entries.length; k++) {
      const e = entries[k], d = dims[k];
      this.disp.push({ w: d.w, h: d.h, x });
      if (e.img) {
        e.img.style.width = `${d.w}px`;
        e.img.style.height = `${d.h}px`;
      }
      x += d.w;
    }
    // 让 zoom 容器占满内容尺寸；img 按 flex 排列
    this.zoom.style.width = `${this.totalW}px`;
    this.zoom.style.height = `${this.totalH}px`;
    this.zoom.style.alignItems = 'flex-start';
    // 清掉内联 top/left，由 transform 定位
    this.zoom.style.left = '0px';
    this.zoom.style.top = '0px';
    if (this.scale === 1) this.centerBase();
  }

  centerBase() {
    const { w: SW, h: SH } = this.stageSize();
    this.scale = 1;
    this.tx = this.totalW <= SW ? (SW - this.totalW) / 2 : 0;
    this.ty = this.totalH <= SH ? (SH - this.totalH) / 2 : 0;
  }

  resetZoom() {
    this.scale = 1;
    this.centerBase();
  }

  clampTranslate() {
    const { w: SW, h: SH } = this.stageSize();
    const cw = this.totalW * this.scale;
    const ch = this.totalH * this.scale;
    if (cw <= SW) this.tx = (SW - cw) / 2;
    else this.tx = clampNum(this.tx, SW - cw, 0);
    if (ch <= SH) this.ty = (SH - ch) / 2;
    else this.ty = clampNum(this.ty, SH - ch, 0);
  }

  applyTransform() {
    this.clampTranslate();
    this.zoom.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
  }

  zoomAt(px, py, newScale) {
    newScale = clampNum(newScale, 1, 4);
    const old = this.scale;
    if (Math.abs(newScale - old) < 0.001) return;
    const cx = (px - this.tx) / old;
    const cy = (py - this.ty) / old;
    this.scale = newScale;
    this.tx = px - cx * newScale;
    this.ty = py - cy * newScale;
    this.applyTransform();
  }

  toggleZoomAt(px, py) {
    if (this.scale > 1.01) {
      this.resetZoom();
      this.applyTransform();
    } else {
      this.zoomAt(px, py, 2.2);
    }
  }

  /* ---------- 预读 ---------- */

  schedulePreload() {
    if (this.preloadTimer) clearTimeout(this.preloadTimer);
    this.preloadTimer = setTimeout(async () => {
      if (this.destroyed) return;
      const pre = Math.max(1, Number(this.opts.getPreload()) || 2);
      const pages = this.pagesFor(this.current);
      const last = pages[pages.length - 1];
      const targets = [];
      for (let k = 1; k <= pre; k++) {
        targets.push(this.current - k, last + k);
      }
      for (const t of targets) {
        if (t < 0 || t >= this.count || this.cache.has(t)) continue;
        await this.loadPage(t);
        if (this.destroyed) return;
      }
    }, 60);
  }

  /* ---------- 手势 ---------- */

  onPointerDown(e) {
    if (this.destroyed) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const p = this.pointers;
    try { this.root.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    p.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (p.size === 1) {
      this.gesture = {
        id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: Date.now(),
        tx0: this.tx, ty0: this.ty, moved: false, panMode: this.canPan(),
      };
    } else if (p.size === 2) {
      const arr = [...p.values()];
      this.pinch = {
        dist: Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y),
        mx: (arr[0].x + arr[1].x) / 2, my: (arr[0].y + arr[1].y) / 2,
        scale: this.scale, tx: this.tx, ty: this.ty,
      };
      if (this.gesture) this.gesture.moved = true;
    }
  }

  canPan() {
    const { w: SW, h: SH } = this.stageSize();
    return this.scale > 1.01 || this.totalH > SH + 1 || this.totalW > SW + 1;
  }

  onPointerMove(e) {
    if (this.destroyed || !this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2 && this.pinch) {
      const arr = [...this.pointers.values()];
      const dist = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
      const mx = (arr[0].x + arr[1].x) / 2, my = (arr[0].y + arr[1].y) / 2;
      const pin = this.pinch;
      const ns = clampNum(pin.scale * (dist / Math.max(1, pin.dist)), 1, 4);
      const r = this.root.getBoundingClientRect();
      const px = pin.mx - r.left, py = pin.my - r.top;
      // 以双指起始中点为锚缩放，并跟随中点平移
      const cx = (px - pin.tx) / pin.scale;
      const cy = (py - pin.ty) / pin.scale;
      this.scale = ns;
      this.tx = (mx - r.left) - cx * ns;
      this.ty = (my - r.top) - cy * ns;
      this.applyTransform();
      return;
    }
    const g = this.gesture;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (!g.moved && Math.hypot(dx, dy) > 7) g.moved = true;
    if (g.panMode && g.moved) {
      this.tx = g.tx0 + dx;
      this.ty = g.ty0 + dy;
      this.applyTransform();
    }
  }

  onPointerUp(e) {
    if (this.destroyed) return;
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    const g = this.gesture;
    if (!g || g.id !== e.pointerId) { if (this.pointers.size === 0) this.gesture = null; return; }
    this.gesture = null;
    const dt = Math.max(1, Date.now() - g.t0);
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    const dist = Math.hypot(dx, dy);
    const r = this.root.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;

    if (!g.moved && dist < 9 && dt < 380) {
      // 轻点：判断双击
      const now = Date.now();
      const lt = this.lastTap;
      if (lt && now - lt.t < 300 && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 44) {
        if (this.tapTimer) { clearTimeout(this.tapTimer); this.tapTimer = null; }
        this.lastTap = null;
        this.toggleZoomAt(px, py);
        return;
      }
      this.lastTap = { t: now, x: e.clientX, y: e.clientY };
      if (this.tapTimer) clearTimeout(this.tapTimer);
      this.tapTimer = setTimeout(() => {
        this.tapTimer = null;
        try { this.opts.onTapAt(clampNum(px / Math.max(1, r.width), 0, 1), clampNum(py / Math.max(1, r.height), 0, 1)); } catch (err) { console.warn(err); }
      }, 240);
      return;
    }

    if (g.panMode) {
      // 平移结束：回弹到边界
      this.applyTransform();
      return;
    }
    // 翻页手势：缩放 = 1 且横向位移超过阈值
    if (this.scale <= 1.01 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      const threshold = Math.max(48, r.width * 0.22);
      const fast = Math.abs(dx) / dt > 0.35;
      if (Math.abs(dx) > threshold || (fast && Math.abs(dx) > 24)) {
        const rtl = !!this.opts.getRtl();
        const toNext = (dx < 0) !== rtl;
        if (toNext) this.next(); else this.prev();
      }
    }
  }

  onPointerCancel(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (this.gesture && this.gesture.id === e.pointerId) this.gesture = null;
    this.applyTransform();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.preloadTimer) clearTimeout(this.preloadTimer);
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    if (this.tapTimer) clearTimeout(this.tapTimer);
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('orientationchange', this._onResize);
    for (const k of [...this.cache.keys()]) this.releasePage(k);
    this.cache.clear();
    if (this.root) {
      this.root.removeEventListener('pointerdown', this._pd);
      this.root.removeEventListener('pointermove', this._pm);
      this.root.removeEventListener('pointerup', this._pu);
      this.root.removeEventListener('pointercancel', this._pc);
      this.root.removeEventListener('pointerleave', this._pu);
      this.root.remove();
    }
    this.root = null; this.stage = null; this.zoom = null;
  }
}
