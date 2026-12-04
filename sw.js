/* 露頭さがし：Service Worker（圏外でも開けるようにする）
 * - アプリ本体：ネットを先に試し、だめなら保存しておいたものを使う（4 秒で見切る）
 * - 地図タイル：保存してあればそれを使う。なければ取りにいき、最近見たものとして残す
 * 版を上げるときは SHELL の数字を変える。
 */
const SHELL = 'rotou-shell-v6';
const RUN = 'rotou-tiles-run';
const RUN_MAX = 3000;
const LIBS = [
  'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.js',
  'https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.css',
  'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js',
];
const OWN = ['./', './index.html', './app.js', './analysis.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    await c.addAll(OWN);
    await Promise.all(LIBS.map((u) => fetch(u, { mode: 'cors' }).then((r) => (r.ok ? c.put(u, r) : null)).catch(() => null)));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('rotou-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

const isTile = (u) => (u.hostname === 'cyberjapandata.gsi.go.jp' && u.pathname.startsWith('/xyz/')) || (u.hostname === 'gbank.gsj.jp' && u.pathname.includes('/tiles/'));
let puts = 0;
async function trimRun() {
  const c = await caches.open(RUN);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - RUN_MAX; i++) await c.delete(keys[i]);
}
async function tile(req) {
  const hit = await caches.match(req.url, { ignoreVary: true });
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (r.ok && (r.type === 'cors' || r.type === 'basic')) {
      const c = await caches.open(RUN);
      await c.put(req.url, r.clone());
      if (++puts % 200 === 0) trimRun();
    }
    return r;
  } catch {
    return new Response('', { status: 504, statusText: 'offline' });
  }
}
async function own(req) {
  const c = await caches.open(SHELL);
  try {
    const r = await Promise.race([fetch(req), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]);
    if (r.ok) c.put(req, r.clone());
    return r;
  } catch {
    const m = (await c.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await c.match('./index.html') : null);
    return m || new Response('offline', { status: 504 });
  }
}
async function lib(req) {
  const m = await caches.match(req.url);
  if (m) return m;
  const r = await fetch(req);
  if (r.ok) (await caches.open(SHELL)).put(req.url, r.clone());
  return r;
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (isTile(u)) e.respondWith(tile(req));
  else if (u.origin === self.location.origin) e.respondWith(own(req));
  else if (LIBS.includes(req.url)) e.respondWith(lib(req));
});
