// sw.js — 墨页 Service Worker：预缓存全部静态资源，离线可用；所有地址均为相对 SW 自身的相对路径。
// 每次修改壳文件（index.html / css / js / 图标 / manifest）必须递增 VERSION。

const VERSION = 'v1.0.1';
const CACHE = 'inkleaf-shell-v1.0.1'; // 与 VERSION 同步递增；字面量便于发布时直接检索

const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/app.css',
  './css/reader.css',
  './js/main.js',
  './js/db.js',
  './js/util.js',
  './js/import.js',
  './js/txt.js',
  './js/epub.js',
  './js/comic.js',
  './js/library.js',
  './js/reader.js',
  './js/comicview.js',
  './js/settings.js',
  './js/privacy.js',
  './js/backup.js',
  './js/samples.js',
  './js/ui.js',
  './vendor/fflate.module.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon-180.png',
  './icons/maskable-512.png',
];

self.addEventListener('install', (event) => {
  // 不自动 skipWaiting：由页面在用户点「立即更新」后发消息触发
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => {
      // 安装完成但等待激活，等待页面消息
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k.startsWith('inkleaf-') && k !== CACHE).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.origin !== self.location.origin) return; // 跨域请求不拦截（应用本身不会发出）

  // 导航请求：返回缓存的首页（纯客户端单页应用）
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cached) => {
        if (cached) return cached;
        return fetch(req).catch(() => caches.match('./'));
      })
    );
    return;
  }

  // 静态资源：缓存优先，未命中再走网络并写回缓存
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => { cache.put(req, copy).catch(() => {}); }).catch(() => {});
        }
        return res;
      }).catch((err) => {
        if (req.destination === 'document') return caches.match('./index.html').then((c) => c || Response.error());
        throw err;
      });
    })
  );
});
