/* 露頭さがし 本体
 * 地図（MapLibre GL JS ＋ 地理院タイル）、露頭候補のさがし方の段取り、候補の確認、
 * 現地での記録、書き出し、スマホへの受け渡し、圏外用の保存。
 * 計算そのものは analysis.js（Web Worker）。
 */
'use strict';

const VERSION = '1.7';
const PUBLIC_URL = 'https://z1170099-code.github.io/rotou-sagashi/';
const GSI = 'https://cyberjapandata.gsi.go.jp/xyz';
const GEO_TILES = 'https://gbank.gsj.jp/seamless/v2/api/1.2/tiles/{z}/{y}/{x}.png';
const HOME = { lat: 35.4975, lon: 133.048, z: 14 };   // 松江市北部（白鹿山・法吉町あたり）
const ATTR_GSI = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>';
const ATTR_GSJ = '<a href="https://gbank.gsj.jp/seamless/" target="_blank" rel="noopener">産総研 シームレス地質図</a>';
const BASES = {
  std:   { label: '標準地図',   url: `${GSI}/std/{z}/{x}/{y}.png`,           maxzoom: 18 },
  pale:  { label: '淡色地図',   url: `${GSI}/pale/{z}/{x}/{y}.png`,          maxzoom: 18 },
  photo: { label: '写真',       url: `${GSI}/seamlessphoto/{z}/{x}/{y}.jpg`, maxzoom: 18 },
  hill:  { label: '陰影起伏図', url: `${GSI}/hillshademap/{z}/{x}/{y}.png`,  maxzoom: 16 },
  slope: { label: '傾斜量図',   url: `${GSI}/slopemap/{z}/{x}/{y}.png`,      maxzoom: 15 },
};
const CUE_LABEL = ['岩がけ', '土がけ', '道路の切土', '沢沿い', '海食崖', '急斜面', '街なかの斜面'];
const STATUS = { new: '未確認', star: '★行きたい', hit: '露頭あり', covered: '覆われていた', miss: '露頭なし' };
const ST_CODE = { new: 0, star: 1, hit: 2, covered: 3, miss: 4 };
const ST_FROM = ['new', 'star', 'hit', 'covered', 'miss'];
const REC_STATUS = { outcrop: '露頭あり', covered: '覆われていた', none: '露頭なし' };
const REC_TO_CAND = { outcrop: 'hit', covered: 'covered', none: 'miss' };
const DEF_OPT = { w: { cliff: 1, road: 0.85, stream: 0.8, sea: 0.9, steep: 0.6, town: 0.6, geo: 0.3 }, thr: 0.5, maxN: 40, minSep: 80, sv: 'only', v: 3 };
// sv：'only' ストリートビューで見られそうな所だけ候補にする／'first' 見られそうな所を先に並べる／'off' 区別しない
const MAXPX = 1100;        // 1 辺のマス数の上限（5 m なら約 4.3 km、10 m なら約 8.6 km）
const BUF_M = 300;         // 沢の計算のため、さがす範囲の外に取る余白
const CHAN_AREA = 20000;   // 沢とみなす集水面積（m²）= 2 ha
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const DIR8 = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];

/* ===================== 小さな道具 ===================== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r1 = (v) => Math.round(v * 10) / 10, r3 = (v) => Math.round(v * 1000) / 1000;
const r5 = (v) => Math.round(v * 1e5) / 1e5, r6 = (v) => Math.round(v * 1e6) / 1e6;
const dir8 = (az) => DIR8[Math.round((((az % 360) + 360) % 360) / 45) % 8];
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const isMobile = () => matchMedia('(max-width:760px)').matches;
const IS_TOUCH = matchMedia('(pointer:coarse)').matches;
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : Math.round(m) + ' m'; }
function fmtArea(m2) { return m2 >= 1e6 ? (m2 / 1e6).toFixed(1) + ' km²' : m2 >= 1e4 ? (m2 / 1e4).toFixed(1) + ' ha' : Math.round(m2) + ' m²'; }
function ymd(t = Date.now()) { const d = new Date(t); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; }
function timeText(t) { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; }
let toastTimer = null;
function toast(msg, ms = 3400) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 使えないときは何もしない */ } },
};
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

/* ---- 端末の中の保存場所（IndexedDB）：記録・写真・色の地図 ---- */
const IDB = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => {
      const r = indexedDB.open('rotou-sagashi', 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('records', { keyPath: 'id' });
        const p = db.createObjectStore('photos', { keyPath: 'id' });
        p.createIndex('recId', 'recId');
        db.createObjectStore('kv');
      };
      r.onsuccess = () => { this.db = r.result; res(this.db); };
      r.onerror = () => rej(r.error);
    });
  },
  async tx(store, mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      let out;
      const q = fn(t.objectStore(store));
      if (q) q.onsuccess = () => { out = q.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  get(s, k) { return this.tx(s, 'readonly', (o) => o.get(k)); },
  all(s) { return this.tx(s, 'readonly', (o) => o.getAll()); },
  put(s, v, k) { return this.tx(s, 'readwrite', (o) => (k === undefined ? o.put(v) : o.put(v, k))); },
  del(s, k) { return this.tx(s, 'readwrite', (o) => o.delete(k)); },
};

/* ---- 地図の座標（Web メルカトル、タイル 256 px） ---- */
const lon2x = (lon, z) => ((lon + 180) / 360) * 256 * 2 ** z;
const lat2y = (lat, z) => { const s = Math.sin(lat * D2R); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * 2 ** z; };
const x2lon = (x, z) => (x / (256 * 2 ** z)) * 360 - 180;
const y2lat = (y, z) => R2D * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * y) / (256 * 2 ** z)));
function distM(a, b) {
  const p1 = a.lat * D2R, p2 = b.lat * D2R, dp = p2 - p1, dl = (b.lon - a.lon) * D2R;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const p1 = a.lat * D2R, p2 = b.lat * D2R, dl = (b.lon - a.lon) * D2R;
  const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}
const FC = (features) => ({ type: 'FeatureCollection', features });
function circlePoly(c, r, n = 48) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    pts.push([c.lon + (r * Math.sin(a)) / (111320 * Math.cos(c.lat * D2R)), c.lat + (r * Math.cos(a)) / 110950]);
  }
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [pts] }, properties: {} };
}

/* ---- キャンバス ---- */
function mkCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
async function canvasToAB(c) {
  const blob = c.convertToBlob ? await c.convertToBlob({ type: 'image/png' }) : await new Promise((r) => c.toBlob(r, 'image/png'));
  return blob.arrayBuffer();
}
let CTX256 = null;
function ctx256() {
  if (!CTX256) CTX256 = mkCanvas(256, 256).getContext('2d', { willReadFrequently: true });
  return CTX256;
}
// 地理院の標高タイル（PNG）の 1 画素を標高（m）に。データなしは NaN
function gsiH(r, g, b, a) {
  if (a === 0) return NaN;
  const x = r * 65536 + g * 256 + b;
  if (x === 8388608) return NaN;
  return (x < 8388608 ? x : x - 16777216) * 0.01;
}

/* ===================== 状態 ===================== */
let map = null;
let PLAN = null;           // 候補の一覧と、さがした範囲
let RECS = [];             // 現地の記録
let SEL = null;            // 選んでいるもの {type:'cand'|'rec', id}
let ME = null;             // 現在地
let NAV_OFF = false;
let CAND_FILTER = 'all';
let BUSY = false;
const candMarkers = new Map(), recMarkers = new Map();
const UI = Object.assign({ base: 'std', heat: true, rrim: false, geo: false, geoOp: 0.55, three: false, ex: 1.5, view: null, opt: null, recPlace: null }, LS.get('rotou.ui', {}));
UI.opt = normOpt(UI.opt);
function normOpt(o) {
  o = o || {};
  const w = Object.assign({}, DEF_OPT.w, o.w || {});
  // 1.2 のはじめの値（街なか 0.8）のまま保存されていたら、1.3 のはじめの値に直す。自分で変えた値はそのまま
  if ((o.v || 1) < 2 && w.town === 0.8) w.town = DEF_OPT.w.town;
  // 1.4 までの sv は true/false（先に並べるか）。1.5 から、ユーザーの希望（2026-12-04）で「見られそうな所だけ」をはじめの値にした
  let sv = (o.v || 1) < 3 ? DEF_OPT.sv : o.sv;
  if (!['only', 'first', 'off'].includes(sv)) sv = DEF_OPT.sv;
  return { w, thr: o.thr ?? DEF_OPT.thr, maxN: o.maxN ?? DEF_OPT.maxN, minSep: o.minSep ?? DEF_OPT.minSep, sv, v: DEF_OPT.v };
}
const saveUI = debounce(() => LS.set('rotou.ui', UI), 300);
const candById = (id) => (PLAN ? PLAN.cands.find((c) => c.id === id) : null);
const recById = (id) => RECS.find((r) => r.id === id);

/* ===================== 地図 ===================== */
let FLAT_PNG = null;
async function flatPNG() {
  if (FLAT_PNG) return FLAT_PNG;
  const c = mkCanvas(256, 256);
  const x = c.getContext('2d'); x.fillStyle = 'rgb(128,0,0)'; x.fillRect(0, 0, 256, 256);
  FLAT_PNG = await canvasToAB(c);
  return FLAT_PNG;
}
// 立体表示：地理院の標高タイルを MapLibre が読める形（Terrarium）に直す
maplibregl.addProtocol('gsidem', async (params, abort) => {
  const m = /gsidem:\/\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
  const r = await fetch(`${GSI}/dem_png/${m[1]}/${m[2]}/${m[3]}.png`, { signal: abort.signal });
  if (!r.ok) return { data: (await flatPNG()).slice(0) };
  const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = mkCanvas(256, 256);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const im = ctx.getImageData(0, 0, 256, 256), d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    let h = gsiH(d[i], d[i + 1], d[i + 2], d[i + 3]);
    if (h !== h) h = 0;
    const v = h + 32768, R = Math.floor(v / 256), G = Math.floor(v) - R * 256, B = Math.floor((v - Math.floor(v)) * 256);
    d[i] = R; d[i + 1] = G; d[i + 2] = B; d[i + 3] = 255;
  }
  ctx.putImageData(im, 0, 0);
  return { data: await canvasToAB(c) };
});

function initMap() {
  const p = new URLSearchParams(location.search);
  let v = UI.view || HOME;
  const at = p.get('at');
  if (at) {
    const a = at.split(',').map(Number);
    if (isFinite(a[0]) && isFinite(a[1])) v = { lat: a[0], lon: a[1], z: isFinite(a[2]) ? a[2] : 15 };
  }
  const sources = {}, layers = [];
  for (const [k, b] of Object.entries(BASES)) {
    sources['b-' + k] = { type: 'raster', tiles: [b.url], tileSize: 256, maxzoom: b.maxzoom, attribution: ATTR_GSI };
    layers.push({ id: 'b-' + k, type: 'raster', source: 'b-' + k, layout: { visibility: k === UI.base ? 'visible' : 'none' } });
  }
  sources.geo = { type: 'raster', tiles: [GEO_TILES], tileSize: 256, maxzoom: 13, attribution: ATTR_GSJ };
  layers.push({ id: 'geo', type: 'raster', source: 'geo', layout: { visibility: UI.geo ? 'visible' : 'none' }, paint: { 'raster-opacity': UI.geoOp } });
  sources.gsidem = { type: 'raster-dem', tiles: ['gsidem://{z}/{x}/{y}'], tileSize: 256, maxzoom: 14, encoding: 'terrarium', attribution: ATTR_GSI };
  sources.area = { type: 'geojson', data: FC([]) };
  sources.me = { type: 'geojson', data: FC([]) };
  layers.push({ id: 'area', type: 'line', source: 'area', paint: { 'line-color': '#174ea6', 'line-width': 2, 'line-dasharray': [3, 2] } });
  layers.push({ id: 'me-acc', type: 'fill', source: 'me', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.13 } });
  layers.push({ id: 'me-dot', type: 'circle', source: 'me', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 7, 'circle-color': '#2563eb', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5 } });
  map = new maplibregl.Map({
    container: 'map', style: { version: 8, sources, layers },
    center: [v.lon, v.lat], zoom: v.z, maxZoom: 18.5, maxPitch: 80, attributionControl: false,
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  map.on('moveend', () => {
    const c = map.getCenter();
    UI.view = { lat: r5(c.lat), lon: r5(c.lng), z: Math.round(map.getZoom() * 100) / 100 };
    saveUI();
  });
  map.on('rotate', updateNav);
  map.on('click', onMapClick);
}

function setBase(k) {
  for (const b of Object.keys(BASES)) map.setLayoutProperty('b-' + b, 'visibility', b === k ? 'visible' : 'none');
  UI.base = k; saveUI();
}
function setVis(id, on) { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); }
function setImageLayer(id, url, coords, opacity) {
  const src = map.getSource(id);
  if (src) src.updateImage({ url, coordinates: coords });
  else {
    map.addSource(id, { type: 'image', url, coordinates: coords });
    map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0 } }, 'area');
  }
  setVis('rrim', UI.rrim); setVis('heat', UI.heat);
  if (map.getLayer('rrim') && map.getLayer('heat')) map.moveLayer('rrim', 'heat');
}
function removeImageLayer(id) { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); }

function set3D(on, opt = {}) {
  UI.three = on; saveUI();
  $('#fab3D').setAttribute('aria-pressed', String(on));
  $('#ov3d').checked = on;
  if (on) {
    map.setTerrain({ source: 'gsidem', exaggeration: UI.ex });
    if (!opt.keepCam && map.getPitch() < 20) map.easeTo({ pitch: 60, duration: 800 });
  } else {
    map.setTerrain(null);
    if (!opt.keepCam) map.easeTo({ pitch: 0, bearing: 0, duration: 600 });
  }
}
// スマホでは下のパネルに隠れないよう、見える部分の真ん中へ動かす
function flyTo(lat, lon, zoom, extra = {}) {
  const off = isMobile() ? [0, -sheetPx() / 2] : [0, 0];
  map.flyTo(Object.assign({ center: [lon, lat], zoom: zoom ?? map.getZoom(), offset: off, duration: 1200, essential: true }, extra));
}
function sheetPx() { return isMobile() ? $('#panel').getBoundingClientRect().height : 0; }

// いま画面に見えている範囲（傾き・回転は無視して、真上から見た四角として扱う）
function viewBox() {
  const el = map.getContainer();
  const w = el.clientWidth, h = el.clientHeight;
  const bottom = isMobile() ? Math.max(120, h - sheetPx()) : h;
  const z = map.getZoom(), c = map.getCenter();
  const ws = 512 * 2 ** z;
  const cx = ((c.lng + 180) / 360) * ws, cy = (lat2y(c.lat, 0) / 256) * ws;
  const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy - h / 2 + bottom;
  return { w: (x0 / ws) * 360 - 180, e: (x1 / ws) * 360 - 180, n: y2lat((y0 / ws) * 256, 0), s: y2lat((y1 / ws) * 256, 0) };
}

async function onMapClick(e) {
  const t = e.originalEvent && e.originalEvent.target;
  if (t && t.closest && t.closest('.mk,.mk-rec')) return;
  if (MOVE_REC) return;
  if (!UI.geo) return;
  const { lng, lat } = e.lngLat;
  try {
    const r = await fetch(`https://gbank.gsj.jp/seamless/v2/api/1.2/legend.json?point=${lat.toFixed(6)},${lng.toFixed(6)}`);
    const j = await r.json();
    if (!j || !j.lithology_ja) { toast('ここには地質図の情報がありません'); return; }
    new maplibregl.Popup({ maxWidth: '280px' }).setLngLat(e.lngLat).setHTML(
      `<b>${esc(j.lithology_ja)}</b><br>${esc(j.formationAge_ja || '')}<br><span style="color:#666">${esc(j.group_ja || '')}（記号 ${esc(j.symbol || '')}）</span><br><small style="color:#666">産総研 20万分の1日本シームレス地質図 V2</small>`
    ).addTo(map);
  } catch { toast('地質図の説明を読み込めませんでした'); }
}

/* ===================== 地名検索 ===================== */
async function placeSearch(q) {
  q = q.trim();
  const box = $('#results');
  if (!q) { box.hidden = true; return; }
  const m = q.normalize('NFKC').replace(/[、，]/g, ',').match(/^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) {
    let a = +m[1], b = +m[2];
    if (Math.abs(a) > 90) [a, b] = [b, a];
    box.hidden = true; flyTo(a, b, 15); return;
  }
  try {
    const r = await fetch('https://msearch.gsi.go.jp/address-search/AddressSearch?q=' + encodeURIComponent(q));
    const js = await r.json();
    if (!js.length) { box.innerHTML = '<div>見つかりませんでした</div>'; box.hidden = false; return; }
    box.innerHTML = js.slice(0, 12).map((f, i) => `<div data-i="${i}">${esc(f.properties.title)}</div>`).join('');
    box.hidden = false;
    box.onclick = (e) => {
      const d = e.target.closest('[data-i]'); if (!d) return;
      const f = js[+d.dataset.i];
      box.hidden = true;
      flyTo(f.geometry.coordinates[1], f.geometry.coordinates[0], 15);
    };
  } catch { toast('地名検索につながりません。電波を確かめてください'); }
}

/* ===================== 現在地（GPS） ===================== */
let watchId = null, firstFix = false, fixWaiters = [];
function gpsOn() {
  if (!navigator.geolocation) { toast('この端末では現在地が使えません'); return false; }
  if (watchId != null) return true;
  firstFix = false;
  watchId = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  $('#fabGPS').setAttribute('aria-pressed', 'true');
  return true;
}
function gpsOff() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null; ME = null;
  $('#fabGPS').setAttribute('aria-pressed', 'false');
  map.getSource('me').setData(FC([]));
  updateNav();
}
function onPos(p) {
  ME = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
  map.getSource('me').setData(FC([circlePoly(ME, ME.acc), { type: 'Feature', geometry: { type: 'Point', coordinates: [ME.lon, ME.lat] }, properties: {} }]));
  if (!firstFix) { firstFix = true; if (!SEL) flyTo(ME.lat, ME.lon, Math.max(map.getZoom(), 16)); }
  updateNav();
  const w = fixWaiters; fixWaiters = [];
  w.forEach((f) => f(ME));
}
function onPosErr(e) {
  const msg = e.code === 1 ? '位置情報の使用が許可されていません（ブラウザの設定で許可してください）' : '現在地を取得できません（空の見える所で待ってください）';
  toast(msg);
  if (e.code === 1) gpsOff();
}
// 記録用：精度 25 m 以内になるまで最大 waitMs 待つ（それまでのいちばん良い値を返す）
function getFix(waitMs = 12000) {
  return new Promise((res) => {
    if (ME && Date.now() - ME.t < 15000 && ME.acc <= 25) { res(ME); return; }
    if (!gpsOn()) { res(null); return; }
    let best = ME && Date.now() - ME.t < 60000 ? ME : null;
    const t0 = Date.now();
    const on = (m) => {
      if (!best || m.acc < best.acc) best = m;
      if (m.acc <= 25 || Date.now() - t0 > waitMs) res(best); else fixWaiters.push(on);
    };
    fixWaiters.push(on);
    setTimeout(() => res(best), waitMs + 500);
  });
}

let ARRIVED = null;
function updateNav() {
  const nb = $('#navbar');
  // 案内は候補だけ（記録はふつう今いる場所なので出さない）
  const t = SEL && SEL.type === 'cand' ? candById(SEL.id) : null;
  if (!t || !ME || NAV_OFF) { nb.hidden = true; return; }
  const d = distM(ME, t), b = bearing(ME, t);
  const label = `候補 ${t.n}`;
  $('#navText').textContent = `${label} まで ${fmtDist(d)}（${dir8(b)}）${ME.acc > 30 ? ` ±${Math.round(ME.acc)} m` : ''}`;
  $('#navArrow').style.transform = `rotate(${b - map.getBearing()}deg)`;
  nb.hidden = false;
  const key = SEL.type + SEL.id;
  if (d < 25 && ARRIVED !== key) {
    ARRIVED = key;
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    toast(`${label} のすぐ近くです`);
  }
}

/* ===================== タイルの読み込み ===================== */
let tileMem = new Map();
async function fetchRetry(url, tries = 2) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (r.ok || r.status === 404 || i >= tries) return r;
    } catch (e) { if (i >= tries) throw e; }
    await sleep(500 * (i + 1));
  }
}
async function pool(items, n, fn, onDone) {
  let i = 0, done = 0;
  const out = new Array(items.length);
  const run = async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k], k);
      done++;
      if (onDone) onDone(done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
  return out;
}
function memo(url, fn) {
  if (tileMem.has(url)) return tileMem.get(url);
  const p = fn();
  tileMem.set(url, p);
  p.catch(() => tileMem.delete(url));
  return p;
}
function demTile(z, x, y, kind) {
  const url = `${GSI}/${kind}/${z}/${x}/${y}.png`;
  return memo(url, async () => {
    const r = await fetchRetry(url);
    if (!r.ok) { if (r.status === 404) return null; throw new Error(`標高タイルを読めません（${r.status}）`); }
    const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const ctx = ctx256();
    ctx.clearRect(0, 0, 256, 256);
    ctx.drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    const d = ctx.getImageData(0, 0, 256, 256).data;
    const h = new Float32Array(65536);
    let nan = 0;
    for (let i = 0, j = 0; i < 65536; i++, j += 4) { const v = gsiH(d[j], d[j + 1], d[j + 2], d[j + 3]); h[i] = v; if (v !== v) nan++; }
    return { h, nan };
  });
}
// z15（約 4 m 画素）：5 m レーザー（DEM5A）→ 5 m 写真測量（DEM5B）→ 10 m（DEM10B を 2 倍に補間）の順に埋める
async function demTile15(x, y) {
  const a = await demTile(15, x, y, 'dem5a_png');
  const h = a ? Float32Array.from(a.h) : new Float32Array(65536).fill(NaN);
  let nan = a ? a.nan : 65536;
  let n5 = 65536 - nan;
  if (nan > 0) {
    const b = await demTile(15, x, y, 'dem5b_png');
    if (b) for (let i = 0; i < 65536; i++) if (h[i] !== h[i] && b.h[i] === b.h[i]) { h[i] = b.h[i]; nan--; n5++; }
  }
  if (nan > 0) {
    const p = await demTile(14, x >> 1, y >> 1, 'dem_png');
    if (p) {
      const P = p.h, ox = (x & 1) * 128, oy = (y & 1) * 128;
      for (let j = 0; j < 256; j++) {
        const v = oy + (j + 0.5) / 2 - 0.5;
        let v0 = Math.floor(v); const fv = v - v0; const v1 = Math.min(255, v0 + 1); v0 = Math.max(0, v0);
        for (let i = 0; i < 256; i++) {
          const k = j * 256 + i;
          if (h[k] === h[k]) continue;
          const u = ox + (i + 0.5) / 2 - 0.5;
          let u0 = Math.floor(u); const fu = u - u0; const u1 = Math.min(255, u0 + 1); u0 = Math.max(0, u0);
          const a00 = P[v0 * 256 + u0], a01 = P[v0 * 256 + u1], a10 = P[v1 * 256 + u0], a11 = P[v1 * 256 + u1];
          h[k] = (a00 === a00 && a01 === a01 && a10 === a10 && a11 === a11)
            ? (a00 * (1 - fu) + a01 * fu) * (1 - fv) + (a10 * (1 - fu) + a11 * fu) * fv
            : P[(fv < 0.5 ? v0 : v1) * 256 + (fu < 0.5 ? u0 : u1)];
        }
      }
    }
  }
  return { h, n5 };
}
async function loadDEM(g, onProg) {
  const { zA, gx0, gy0, W, H } = g;
  const elev = new Float32Array(W * H).fill(NaN);
  const tx0 = Math.floor(gx0 / 256), tx1 = Math.floor((gx0 + W - 1) / 256);
  const ty0 = Math.floor(gy0 / 256), ty1 = Math.floor((gy0 + H - 1) / 256);
  const tiles = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) tiles.push({ x: tx, y: ty });
  let n5 = 0;
  await pool(tiles, 6, async (t) => {
    const r = zA === 15 ? await demTile15(t.x, t.y) : await demTile(14, t.x, t.y, 'dem_png');
    if (!r) return;
    if (zA === 15) n5 += r.n5;
    const H0 = r.h;
    const ox = t.x * 256 - gx0, oy = t.y * 256 - gy0;
    const xa = Math.max(0, -ox), xb = Math.min(256, W - ox);
    const ya = Math.max(0, -oy), yb = Math.min(256, H - oy);
    for (let py = ya; py < yb; py++) {
      const row = (oy + py) * W + ox;
      for (let px = xa; px < xb; px++) elev[row + px] = H0[py * 256 + px];
    }
  }, (d, n) => onProg(d / n));
  return { elev, frac5: zA === 15 ? n5 / (tiles.length * 65536) : 0 };
}

/* ---- 地理院ベクトルタイル（Mapbox Vector Tile）を読む ---- */
class PB {
  constructor(buf, pos = 0, end = buf.length) { this.b = buf; this.pos = pos; this.end = end; }
  varint() {
    let r = 0, m = 1, c;
    do { c = this.b[this.pos++]; r += (c & 0x7f) * m; m *= 128; } while (c & 0x80);
    return r;
  }
  skip(t) {
    if (t === 0) this.varint();
    else if (t === 1) this.pos += 8;
    else if (t === 2) { const l = this.varint(); this.pos += l; }
    else if (t === 5) this.pos += 4;
    else throw new Error('pbf wire type ' + t);
  }
}
const TD = new TextDecoder();
const WANT_LAYERS = new Set(['RdCL', 'TpgphLine', 'WL', 'RvrCL', 'WA']);
function decodeMVT(buf) {
  const out = {};
  const r = new PB(buf);
  while (r.pos < r.end) {
    const tag = r.varint(), f = Math.floor(tag / 8), t = tag & 7;
    if (f === 3 && t === 2) {
      const len = r.varint();
      const L = readLayer(buf, r.pos, r.pos + len);
      r.pos += len;
      if (L && WANT_LAYERS.has(L.name)) out[L.name] = L;
    } else r.skip(t);
  }
  return out;
}
function readLayer(buf, start, end) {
  const r = new PB(buf, start, end);
  const L = { name: '', extent: 4096, keys: [], vals: [], feats: [] };
  const fpos = [];
  while (r.pos < r.end) {
    const tag = r.varint(), f = Math.floor(tag / 8), t = tag & 7;
    if (f === 1 && t === 2) { const l = r.varint(); L.name = TD.decode(buf.subarray(r.pos, r.pos + l)); r.pos += l; }
    else if (f === 2 && t === 2) { const l = r.varint(); fpos.push([r.pos, r.pos + l]); r.pos += l; }
    else if (f === 3 && t === 2) { const l = r.varint(); L.keys.push(TD.decode(buf.subarray(r.pos, r.pos + l))); r.pos += l; }
    else if (f === 4 && t === 2) { const l = r.varint(); L.vals.push(readValue(buf, r.pos, r.pos + l)); r.pos += l; }
    else if (f === 5 && t === 0) L.extent = r.varint();
    else r.skip(t);
  }
  if (!WANT_LAYERS.has(L.name)) return L;
  const kCode = L.keys.indexOf('vt_code'), kWid = L.keys.indexOf('vt_rnkwidth');
  for (const [a, b] of fpos) {
    const fr = new PB(buf, a, b);
    let type = 0, code = null, wid = null, geom = null;
    while (fr.pos < fr.end) {
      const tag = fr.varint(), f = Math.floor(tag / 8), t = tag & 7;
      if (f === 2 && t === 2) {
        const l = fr.varint(), e = fr.pos + l;
        while (fr.pos < e) { const k = fr.varint(), v = fr.varint(); if (k === kCode) code = L.vals[v]; else if (k === kWid) wid = L.vals[v]; }
      } else if (f === 3 && t === 0) type = fr.varint();
      else if (f === 4 && t === 2) { const l = fr.varint(); geom = [fr.pos, fr.pos + l]; fr.pos += l; }
      else fr.skip(t);
    }
    if (!geom) continue;
    L.feats.push({ type, code, wid, parts: readGeom(buf, geom[0], geom[1]) });
  }
  return L;
}
function readValue(buf, a, b) {
  const r = new PB(buf, a, b);
  let v = null;
  while (r.pos < r.end) {
    const tag = r.varint(), f = Math.floor(tag / 8), t = tag & 7;
    if (f === 1 && t === 2) { const l = r.varint(); v = TD.decode(buf.subarray(r.pos, r.pos + l)); r.pos += l; }
    else if (f === 2 && t === 5) { v = new DataView(buf.buffer, buf.byteOffset + r.pos, 4).getFloat32(0, true); r.pos += 4; }
    else if (f === 3 && t === 1) { v = new DataView(buf.buffer, buf.byteOffset + r.pos, 8).getFloat64(0, true); r.pos += 8; }
    else if ((f === 4 || f === 5) && t === 0) v = r.varint();
    else if (f === 6 && t === 0) { const z = r.varint(); v = z % 2 ? -(z + 1) / 2 : z / 2; }
    else if (f === 7 && t === 0) v = !!r.varint();
    else r.skip(t);
  }
  return v;
}
function readGeom(buf, a, b) {
  const r = new PB(buf, a, b);
  const parts = [];
  let x = 0, y = 0, cur = null, cmd = 0, cnt = 0;
  while (r.pos < r.end) {
    if (cnt === 0) { const c = r.varint(); cmd = c & 7; cnt = c >> 3; if (cmd === 7) { if (cur && cur.length >= 2) cur.push(cur[0], cur[1]); cnt = 0; continue; } }
    cnt--;
    const dx = r.varint(), dy = r.varint();
    x += dx % 2 ? -(dx + 1) / 2 : dx / 2;
    y += dy % 2 ? -(dy + 1) / 2 : dy / 2;
    if (cmd === 1) { cur = [x, y]; parts.push(cur); } else if (cur) cur.push(x, y);
  }
  return parts;
}
async function gunzip(u8) {
  const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
function vecTile(x, y) {
  const url = `${GSI}/optimal_bvmap-v1/15/${x}/${y}.pbf`;
  return memo(url, async () => {
    const r = await fetchRetry(url);
    if (!r.ok) { if (r.status === 404) return null; throw new Error(`地図データを読めません（${r.status}）`); }
    let buf = new Uint8Array(await r.arrayBuffer());
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = await gunzip(buf);
    return decodeMVT(buf);
  });
}
async function loadVectors(g, onProg) {
  const { zA, gx0, gy0, W, H } = g;
  const k = 2 ** (15 - zA);   // z15 の画素 → 格子の画素
  const tx0 = Math.floor((gx0 * k) / 256), tx1 = Math.floor(((gx0 + W) * k - 1) / 256);
  const ty0 = Math.floor((gy0 * k) / 256), ty1 = Math.floor(((gy0 + H) * k - 1) / 256);
  const tiles = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) tiles.push({ x: tx, y: ty });
  const cats = { road: [], lane: [], path: [], rock: [], earth: [], water: [], sea: [] };
  const nodes = [];   // 車道の線の端（交差点・行き止まり）
  let nFail = 0;
  await pool(tiles, 6, async (t) => {
    let L;
    try { L = await vecTile(t.x, t.y); } catch { nFail++; return; }
    if (!L) return;
    const add = (layer, pick, type = 2) => {
      if (!layer) return;
      const s = 256 / layer.extent;
      for (const f of layer.feats) {
        if (f.type !== type) continue;
        const cat = pick(f.code, f);
        if (!cat) continue;
        for (const part of f.parts) {
          if (part.length < 4) continue;
          const flat = new Float32Array(part.length);
          for (let i = 0; i < part.length; i += 2) {
            flat[i] = (t.x * 256 + part[i] * s) / k - gx0;
            flat[i + 1] = (t.y * 256 + part[i + 1] * s) / k - gy0;
          }
          cats[cat].push(flat);
        }
      }
    };
    // 道路中心線 vt_code：十の位 0 車道・1 軽車道・2 徒歩道・3 階段、一の位 3 橋・4 トンネル
    //  切土の手がかりは、地面を走る幅 3 m 以上の車道だけ
    //   ・橋の下は谷底なので、まわりの谷壁が切土に見えてしまう
    //   ・幅 3 m 未満の道（林道・農道）は大きく削らない。2026-11-25 に白鹿山の上位 24 件を
    //     Google Earth で見たら、3 m 未満の道ぞいの候補はすべて木に覆われていた
    //  幅 3 m 未満の車道（lane）は、街なかではストリートビューの車が走っていそうな道として使う
    //  「道から何 m」は、細い道・徒歩道も含める
    add(L.RdCL, (c, f) => {
      const kind = Math.floor((c % 100) / 10), part = c % 10;
      if (part === 4) return null;
      if (kind <= 1 && part !== 3) return f.wid !== '3m未満' ? 'road' : 'lane';
      if (kind <= 2) return 'path';
      return null;
    });
    // 交差点・行き止まり：車道の線の端。タイルの縁で切れた端は数えない
    if (L.RdCL) {
      const s = 256 / L.RdCL.extent, E = L.RdCL.extent;
      for (const f of L.RdCL.feats) {
        if (f.type !== 2) continue;
        const kind = Math.floor((f.code % 100) / 10), part = f.code % 10;
        if (kind > 1 || part === 4) continue;
        for (const pr of f.parts) {
          if (pr.length < 4) continue;
          for (const j of [0, pr.length - 2]) {
            const px = pr[j], py = pr[j + 1];
            if (px <= 2 || py <= 2 || px >= E - 2 || py >= E - 2) continue;
            nodes.push((t.x * 256 + px * s) / k - gx0, (t.y * 256 + py * s) / k - gy0);
          }
        }
      }
    }
    add(L.TpgphLine, (c) => (c === 7509 ? 'rock' : c === 7501 || c === 7502 ? 'earth' : null));
    add(L.WL, () => 'water');
    add(L.RvrCL, () => 'water');
    add(L.WA, (c) => (c === 5100 ? 'sea' : null), 3);   // 海の面（5 m 標高は海面にも値があるので、これで海を決める）
  }, (d, n) => onProg(d / n));
  const lw = zA === 15 ? 2 : 1.5;
  const masks = {};
  for (const c of Object.keys(cats)) masks[c] = c === 'sea' ? rasterFill(W, H, cats[c]) : rasterLines(W, H, cats[c], lw);
  // 同じ交差点に集まる線の端は同じマスに入るので、1 か所として数える
  masks.node = new Uint8Array(W * H);
  for (let q = 0; q < nodes.length; q += 2) {
    const x = Math.floor(nodes[q]), y = Math.floor(nodes[q + 1]);
    if (x >= 0 && y >= 0 && x < W && y < H) masks.node[y * W + x] = 1;
  }
  cats.node = { length: nodes.length / 2 };
  return { masks, nFail, nTiles: tiles.length, counts: Object.fromEntries(Object.entries(cats).map(([a, b]) => [a, b.length])) };
}
function rasterLines(W, H, lines, lw) { return raster(W, H, lines, (ctx) => { ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#000'; ctx.stroke(); }); }
// 面：輪の向き（外側は時計回り、穴は反時計回り）で穴が抜けるよう nonzero で塗る
function rasterFill(W, H, rings) { return raster(W, H, rings, (ctx) => { ctx.fillStyle = '#000'; ctx.fill('nonzero'); }, true); }
function raster(W, H, lines, paint, close) {
  const m = new Uint8Array(W * H);
  if (!lines.length) return m;
  const c = mkCanvas(W, H);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.beginPath();
  for (const p of lines) {
    ctx.moveTo(p[0], p[1]);
    for (let k = 2; k < p.length; k += 2) ctx.lineTo(p[k], p[k + 1]);
    if (close) ctx.closePath();
  }
  paint(ctx);
  const d = ctx.getImageData(0, 0, W, H).data;
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] > 60 ? 1 : 0;
  return m;
}

/* ---- 産総研 シームレス地質図（地質の硬さ） ----
   地質だけの絵（layer=g。境界線や記号は入らない）の色を、その範囲の凡例（legend.json?box=）の色と照らして、マスごとに地質を決める。
   凡例 2416 種類の色はすべてちがうので、色から地質が 1 つに決まる。z13 の絵は 1 画素およそ 16 m（20 万分の 1 の地図には十分） */
const GEO_API = 'https://gbank.gsj.jp/seamless/v2/api/1.2';
const GEO_Z = 13;
let GEO_UNITS = [];   // いま計算している範囲の凡例（候補の地質の名前に使う）
// 地質の硬さ：1 硬い岩、0.6 中くらい、0.2 軟らかい地層。急な斜面が吹付けなしで岩のまま立つかの目安。
// 2026-12-08 に松江のストリートビュー確認 79 件を地質図で引くと、デイサイト・流紋岩（中新世の溶岩・火砕岩）で 29 件中 9 件、
// 中新世の堆積岩と谷底平野堆積物で 50 件中 4 件に岩が見えた。ほかの区分は地質学の一般的な目安で決めた
function hardOf(u) {
  const g = u.group_ja || '', a = u.formationAge_ja || '', l = u.lithology_ja || '';
  const q = a.includes('第四紀');
  if (/超苦鉄質|蛇紋/.test(l)) return 0.6;   // 蛇紋岩は割れやすく崩れやすい
  if (g === '変成岩') return 1;
  if (g === '付加体') return /混在岩|多色泥岩/.test(l) ? 0.6 : 1;
  if (g === '火成岩') {
    if (/岩屑なだれ|扇状地|大規模火砕流/.test(l)) return q ? 0.2 : 0.6;   // 第四紀の火砕流（シラスなど）は固まっていない
    return 1;   // 溶岩・火砕岩、貫入岩、深成岩
  }
  if (g === '堆積岩') {
    if (q) return /石灰岩/.test(l) ? 0.6 : 0.2;   // 段丘・扇状地・沖積層など
    if (/古生代|中生代/.test(a)) return 1;
    return 0.6;   // 古第三紀・新第三紀の堆積岩
  }
  return 0.6;
}
const hardText = (h) => (h == null ? '' : h >= 0.9 ? '硬い岩' : h >= 0.5 ? '中くらいの硬さ' : '軟らかい地層');
async function loadGeology(g) {
  const { zA, gx0, gy0, W, H } = g;
  const box = { w: x2lon(gx0, zA), e: x2lon(gx0 + W, zA), n: y2lat(gy0, zA), s: y2lat(gy0 + H, zA) };
  const r = await fetchRetry(`${GEO_API}/legend.json?box=${box.s.toFixed(5)},${box.w.toFixed(5)},${box.n.toFixed(5)},${box.e.toFixed(5)}`);
  if (!r.ok) throw new Error(`地質図の凡例を読めません（${r.status}）`);
  const units = await r.json();
  if (!Array.isArray(units) || !units.length) throw new Error('この範囲に地質図がありません');
  const f = 2 ** (zA - GEO_Z);
  const px0 = Math.floor(gx0 / f), py0 = Math.floor(gy0 / f);
  const px1 = Math.ceil((gx0 + W) / f), py1 = Math.ceil((gy0 + H) / f);
  const MW = px1 - px0, MH = py1 - py0;
  const cv = mkCanvas(MW, MH);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const tiles = [];
  for (let ty = Math.floor(py0 / 256); ty <= Math.floor((py1 - 1) / 256); ty++) for (let tx = Math.floor(px0 / 256); tx <= Math.floor((px1 - 1) / 256); tx++) tiles.push({ x: tx, y: ty });
  let nOk = 0;
  await pool(tiles, 4, async (t) => {
    try {
      const rr = await fetchRetry(`${GEO_API}/tiles/${GEO_Z}/${t.y}/${t.x}.png?layer=g`);
      if (!rr.ok) return;
      // 色を変えずに読む（色で地質を決めるので）
      const bmp = await createImageBitmap(await rr.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      ctx.drawImage(bmp, t.x * 256 - px0, t.y * 256 - py0);
      if (bmp.close) bmp.close();
      nOk++;
    } catch { /* 読めない絵の所は「分からない」のまま */ }
  });
  if (!nOk) throw new Error('地質図の絵を読めません');
  const px = ctx.getImageData(0, 0, MW, MH).data;
  const byColor = new Map();
  const look = (r0, g0, b0) => {
    const k = (r0 << 16) | (g0 << 8) | b0;
    let v = byColor.get(k);
    if (v === undefined) {
      // ふつうは色がぴったり合う。境目でにじんだ色は、いちばん近い色の地質にする（離れすぎなら分からない）
      v = 0;
      let bd = 3 * 12 * 12;
      units.forEach((u, i) => { const d = (u.r - r0) ** 2 + (u.g - g0) ** 2 + (u.b - b0) ** 2; if (d < bd) { bd = d; v = i + 1; } });
      byColor.set(k, v);
    }
    return v;
  };
  const idx = new Uint16Array(W * H);
  for (let y = 0; y < H; y++) {
    const my = Math.min(MH - 1, Math.floor((gy0 + y + 0.5) / f) - py0);
    for (let x = 0; x < W; x++) {
      const mx = Math.min(MW - 1, Math.floor((gx0 + x + 0.5) / f) - px0);
      const o = (my * MW + mx) * 4;
      if (px[o + 3] < 128) continue;   // 海・データなし
      idx[y * W + x] = look(px[o], px[o + 1], px[o + 2]);
    }
  }
  return { idx, units, hard: Float32Array.from(units, hardOf) };
}

/* ===================== 計算係（Worker）とのやりとり ===================== */
let WORKER = null;
function worker() {
  if (!WORKER) {
    const src = '(' + ROTOU_WORKER.toString() + ')()';
    WORKER = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  }
  return WORKER;
}
function wcall(msg, transfer) {
  return new Promise((res, rej) => {
    const w = worker();
    w.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'progress') setProg(null, m.text);
      else if (m.cmd === 'error') rej(new Error(m.msg));
      else res(m);
    };
    w.onerror = (e) => rej(new Error(e.message || '計算でエラーが起きました'));
    w.postMessage(msg, transfer || []);
  });
}

/* ===================== 露頭さがし ===================== */
function setProg(frac, text) {
  const p = $('#prog');
  p.hidden = false;
  if (frac != null) $('#prog i').style.width = Math.round(frac * 100) + '%';
  if (text != null) $('#prog span').textContent = text;
}
function gridFor(box) {
  const latC = (box.n + box.s) / 2;
  let zA = 15;
  const px = (z) => ({ x0: Math.floor(lon2x(box.w, z)), x1: Math.ceil(lon2x(box.e, z)), y0: Math.floor(lat2y(box.n, z)), y1: Math.ceil(lat2y(box.s, z)) });
  let ib = px(15);
  if (ib.x1 - ib.x0 > MAXPX || ib.y1 - ib.y0 > MAXPX) { zA = 14; ib = px(14); }
  if (ib.x1 - ib.x0 > MAXPX || ib.y1 - ib.y0 > MAXPX) return null;
  const res = (40075016.686 * Math.cos(latC * D2R)) / (256 * 2 ** zA);
  const buf = Math.ceil(BUF_M / res);
  const gx0 = ib.x0 - buf, gy0 = ib.y0 - buf;
  const W = ib.x1 - ib.x0 + 2 * buf, H = ib.y1 - ib.y0 + 2 * buf;
  const inner = { x0: buf, y0: buf, x1: buf + ib.x1 - ib.x0, y1: buf + ib.y1 - ib.y0 };
  return { zA, res, gx0, gy0, W, H, inner, key: `${zA}/${gx0}/${gy0}/${W}/${H}` };
}
function boxOfGrid(g) {
  return {
    w: x2lon(g.gx0 + g.inner.x0, g.zA), e: x2lon(g.gx0 + g.inner.x1, g.zA),
    n: y2lat(g.gy0 + g.inner.y0, g.zA), s: y2lat(g.gy0 + g.inner.y1, g.zA),
  };
}
const boxCoords = (b) => [[b.w, b.n], [b.e, b.n], [b.e, b.s], [b.w, b.s]];

async function runSearch(opt = {}) {
  if (BUSY) return;
  const box = opt.box || viewBox();
  const g = gridFor(box);
  if (!g) {
    const km = Math.max(distM({ lat: box.n, lon: box.w }, { lat: box.n, lon: box.e }), distM({ lat: box.n, lon: box.w }, { lat: box.s, lon: box.w })) / 1000;
    toast(`範囲が広すぎます（いまは約 ${km.toFixed(0)} km）。8 km 四方以内になるまでズームしてください`, 5000);
    return;
  }
  if (PLAN && !opt.box) {
    const ib0 = boxOfGrid(g);
    const lost = PLAN.cands.filter((c) => marked(c) && !inBox(c, ib0));
    if (lost.length && !(await confirmDlg(`前の候補のうち、★や結果・メモをつけた ${lost.length} 件が今回の範囲の外にあり、一覧から消えます。残したいときは「やめる」を押し、先に「候補をファイルに保存」してください。`, '続ける'))) return;
  }
  BUSY = true;
  $('#btnSearch').disabled = true; $('#btnRescore').disabled = true;
  const t0 = Date.now();
  try {
    if (tileMem.size > 500) tileMem = new Map();
    setProg(0, '標高タイルを読み込んでいます');
    const dem = await loadDEM(g, (f) => setProg(f * 0.45, `標高タイルを読み込んでいます（${Math.round(f * 100)}%）`));
    const t1 = Date.now();
    setProg(0.45, '地図データ（道路・崖・川）を読み込んでいます');
    const vec = await loadVectors(g, (f) => setProg(0.45 + f * 0.25, `地図データを読み込んでいます（${Math.round(f * 100)}%）`));
    const t2 = Date.now();
    setProg(0.7, '地質図を読み込んでいます');
    let geo = null;
    try { geo = await loadGeology(g); } catch (e) { console.warn('地質図', e); }
    GEO_UNITS = geo ? geo.units : [];
    setProg(0.72, '計算しています');
    const m = vec.masks;
    let nSeaFix = 0;
    for (let i = 0; i < m.sea.length; i++) if (m.sea[i] && dem.elev[i] === dem.elev[i]) { dem.elev[i] = NaN; nSeaFix++; }
    if (window.__rotouDebug) window.__rotouDbg = { g, elev: dem.elev.slice(), sea: m.sea.slice(), rock: m.rock.slice(), road: m.road.slice(), lane: m.lane.slice(), node: m.node.slice() };
    const loaded = await wcall({
      cmd: 'load', key: g.key, W: g.W, H: g.H, res: g.res, inner: g.inner, chanArea: CHAN_AREA,
      elev: dem.elev, road: m.road, lane: m.lane, path: m.path, node: m.node, rock: m.rock, earth: m.earth, water: m.water,
      geoIdx: geo ? geo.idx : null, geoH: geo ? geo.hard : null,
    }, [dem.elev.buffer, m.road.buffer, m.lane.buffer, m.path.buffer, m.node.buffer, m.rock.buffer, m.earth.buffer, m.water.buffer, ...(geo ? [geo.idx.buffer] : [])]);
    setProg(0.9, '点数をつけています');
    const sc = await wcall({ cmd: 'score', opt: UI.opt });
    const ibox = boxOfGrid(g);
    const rrimUrl = imgToURL(loaded.rrim, loaded.iw, loaded.ih);
    const ctx = { zA: g.zA, gx0: g.gx0, gy0: g.gy0, inner: g.inner, res: g.res, key: g.key };
    const info = {
      areaKm2: (distM({ lat: ibox.n, lon: ibox.w }, { lat: ibox.n, lon: ibox.e }) * distM({ lat: ibox.n, lon: ibox.w }, { lat: ibox.s, lon: ibox.w })) / 1e6,
      frac5: dem.frac5, landFrac: loaded.stats.landFrac, vecFail: vec.nFail, sec: (Date.now() - t0) / 1000,
      secDem: (t1 - t0) / 1000, secVec: (t2 - t1) / 1000, secCalc: (Date.now() - t2) / 1000, seaFixed: nSeaFix, counts: vec.counts, townFrac: loaded.stats.townFrac, geoFail: !geo, geoUnits: GEO_UNITS.length,
    };
    await applyScore(sc, ctx, ibox, { info, rrimUrl });
    setProg(1, '');
    $('#prog').hidden = true;
    if (!PLAN.cands.length) {
      toast(UI.opt.sv === 'only'
        ? 'ストリートビューで見られそうな所には候補がありませんでした。山の中も見るときは「細かい設定」の「ストリートビュー」を変えてください'
        : 'この範囲では候補が見つかりませんでした。点数の基準を下げると出ることがあります', 7000);
    }
  } catch (e) {
    console.error(e);
    setProg(null, 'うまくいきませんでした：' + (e.message || e));
    toast('うまくいきませんでした。電波を確かめて、もう一度押してください', 5000);
  } finally {
    BUSY = false;
    $('#btnSearch').disabled = false; $('#btnRescore').disabled = false;
  }
}
function imgToURL(px, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
  return c.toDataURL('image/png');
}
async function rescore() {
  if (BUSY) return;
  if (!PLAN) { runSearch(); return; }
  let ready = false;
  try { const p = await wcall({ cmd: 'ping' }); ready = p.ready && PLAN.ctx && p.key === PLAN.ctx.key; } catch { ready = false; }
  if (!ready) { runSearch({ box: PLAN.bbox, keep: true }); return; }
  BUSY = true;
  try {
    setProg(0.9, '点数をつけ直しています');
    const sc = await wcall({ cmd: 'score', opt: UI.opt });
    await applyScore(sc, PLAN.ctx, PLAN.bbox, { info: PLAN.info });
    $('#prog').hidden = true;
  } catch (e) { setProg(null, 'うまくいきませんでした：' + e.message); }
  finally { BUSY = false; }
}
function toCands(r, ctx) {
  const ll = (x, y) => ({ lat: r6(y2lat(ctx.gy0 + y + 0.5, ctx.zA)), lon: r6(x2lon(ctx.gx0 + x + 0.5, ctx.zA)) });
  return r.cands.map((c, i) => {
    const p = ll(c.x, c.y);
    return {
      id: uid('c'), n: i + 1, lat: p.lat, lon: p.lon,
      score: r3(c.score), area: Math.round(c.area), cues: c.cues.map(r3),
      elev: r1(c.elev), slope: Math.round(c.slope), aspect: Number.isFinite(c.aspect) ? Math.round(c.aspect) : null,
      roadD: c.roadD != null ? Math.round(c.roadD) : null, road: c.rx >= 0 ? ll(c.rx, c.ry) : null,
      accD: c.accD != null ? Math.round(c.accD) : null,
      svD: c.svD != null ? Math.round(c.svD) : null, sv: c.sx >= 0 ? ll(c.sx, c.sy) : null, svVis: !!c.svVis,
      hRoad: c.hRoad != null ? r1(c.hRoad) : null, chanA: c.chanA === -1 ? -1 : Math.round(c.chanA),
      seaD: c.seaD != null ? Math.round(c.seaD) : null,
      // 重みをかけない手がかり（判定から重みを計算するのに使う）と、地質図の地質・硬さ
      cr: c.raw.map(r3), gh: c.gh != null ? r1(c.gh) : null,
      geo: c.geo >= 0 && GEO_UNITS[c.geo] ? GEO_UNITS[c.geo].lithology_ja.replace(/\s+/g, ' ') : '', gs: c.geo >= 0 && GEO_UNITS[c.geo] ? GEO_UNITS[c.geo].symbol : '',
      status: 'new', note: '',
    };
  });
}
const inBox = (p, b) => p.lon >= b.w && p.lon <= b.e && p.lat >= b.s && p.lat <= b.n;
const marked = (c) => c.status !== 'new' || !!c.note;
// 前の候補と 25 m 以内なら、同じ候補として番号札（id）・結果・メモを引きつぐ
function carry(oldC, newC, box) {
  const used = new Set();
  for (const c of newC) {
    let best = null, bd = 25;
    for (const o of oldC) { if (used.has(o.id)) continue; const d = distM(o, c); if (d < bd) { bd = d; best = o; } }
    if (best) { used.add(best.id); c.id = best.id; c.status = best.status; c.note = best.note; }
  }
  // 結果やメモを書いた候補は、新しい計算で外れても（範囲の中なら）残す
  const keep = oldC.filter((o) => !used.has(o.id) && marked(o) && inBox(o, box));
  for (const o of keep) newC.push(Object.assign({}, o, { kept: true }));
  newC.forEach((c, i) => { c.n = i + 1; });
}
async function applyScore(sc, ctx, ibox, o) {
  const cands = toCands(sc, ctx);
  if (PLAN) carry(PLAN.cands, cands, ibox);
  const heatUrl = imgToURL(sc.heat, sc.iw, sc.ih);
  const coords = boxCoords(ibox);
  setImageLayer('heat', heatUrl, coords, 0.78);
  if (o.rrimUrl) setImageLayer('rrim', o.rrimUrl, coords, 0.85);
  map.getSource('area').setData(FC([{ type: 'Feature', geometry: { type: 'LineString', coordinates: [...coords, coords[0]] }, properties: {} }]));
  PLAN = { v: 1, made: Date.now(), bbox: ibox, ctx, opt: JSON.parse(JSON.stringify(UI.opt)), info: Object.assign({}, o.info, { above: sc.above / sc.total }), cands };
  savePlan();
  try {
    await IDB.put('kv', { url: heatUrl, coords }, 'heat');
    if (o.rrimUrl) await IDB.put('kv', { url: o.rrimUrl, coords }, 'rrim');
  } catch { /* 保存できなくても表示はできる */ }
  SEL = null;
  renderPlan();
  showFindMain();
}
function savePlan() { if (PLAN) LS.set('rotou.plan.v1', PLAN); else LS.del('rotou.plan.v1'); }
async function restorePlan() {
  PLAN = LS.get('rotou.plan.v1', null);
  if (!PLAN) return;
  if (PLAN.bbox) {
    const coords = boxCoords(PLAN.bbox);
    map.getSource('area').setData(FC([{ type: 'Feature', geometry: { type: 'LineString', coordinates: [...coords, coords[0]] }, properties: {} }]));
  }
  try {
    const h = await IDB.get('kv', 'heat'); if (h) setImageLayer('heat', h.url, h.coords, 0.78);
    const r = await IDB.get('kv', 'rrim'); if (r) setImageLayer('rrim', r.url, r.coords, 0.85);
  } catch { /* なくてもよい */ }
  renderPlan();
}

/* ===================== 候補の表示 ===================== */
const band = (c) => (c.score >= 0.8 ? 'b-hi' : c.score >= 0.65 ? 'b-mid' : 'b-lo');
function statusTag(s) {
  if (s === 'new') return '';
  const cls = { star: 'star', hit: 'hit', miss: 'miss', covered: 'covered' }[s];
  return `<span class="tag ${cls}">${STATUS[s]}</span>`;
}
// 道路の切土（2）と街なかの斜面（6）は同じ証拠なので、強いほうだけ見せる（点数も強いほうだけで計算している）
function shownCues(c) {
  const v = c.cues.slice();
  if (v.length > 6) { if (v[6] > v[2]) v[2] = 0; else v[6] = 0; }
  return v;
}
function topCues(c, min = 0.3) {
  return shownCues(c).map((v, i) => [v, i]).filter(([v]) => v >= min).sort((a, b) => b[0] - a[0]).map(([, i]) => CUE_LABEL[i]);
}
function shortReasons(c) { const t = topCues(c); return t.length ? t.join('・') : '弱い手がかりの重なり'; }
// 徒歩道のほうが車道より近いときは「山道から」と出す
const onPath = (c) => c.accD != null && (c.roadD == null || c.accD < c.roadD - 5);
function roadText(c) {
  if (onPath(c)) return `山道から ${fmtDist(c.accD)}（車道 ${c.roadD != null ? fmtDist(c.roadD) : 'なし'}）`;
  return c.roadD != null ? `道から ${fmtDist(c.roadD)}` : '近くに道なし';
}
function accessText(c) {
  const a = [];
  a.push(roadText(c));
  if (c.aspect != null) a.push(`${dir8(c.aspect)}向き ${c.slope}°`);
  a.push(`標高 ${Math.round(c.elev)} m`);
  return a.join('・');
}
function reasonList(c) {
  const [rock, earth, road, stream, sea, steep, town] = shownCues(c);
  const out = [];
  if (rock >= 0.3) out.push('地形図に「岩がけ」の記号がある');
  if (earth >= 0.3) out.push('地形図に「土がけ」の記号がある（切土や崩れた斜面のことも多い）');
  if (road >= 0.3) out.push(`道路の山側の切土らしい斜面（道から ${c.roadD ?? '?'} m${c.hRoad != null && c.hRoad > 0 ? `、道より約 ${Math.round(c.hRoad)} m 高い` : ''}）。吹付けや法枠で覆われていることが多いので、ストリートビューで確かめる`);
  if (stream >= 0.3) out.push(`沢沿いの急な斜面（${c.chanA === -1 ? '地形図の川' : `集水面積 約 ${fmtArea(c.chanA)}`}）。河床や攻撃斜面に岩が出やすい`);
  if (sea >= 0.3) out.push(`海岸の急な崖（海から約 ${c.seaD} m）。海食崖や波食棚が見られることがある`);
  if (steep >= 0.3) out.push(`山地の急斜面（傾斜 ${c.slope}°）。土が薄く岩が出やすい`);
  if (town >= 0.3) out.push(`街なかの道に面した斜面（道から ${c.svD ?? '?'} m）。宅地や道を作るときに削った所で、ストリートビューで見やすい。擁壁・吹付け・石垣のことも多い`);
  if (c.geo && c.gh != null && c.gh >= 0.9) out.push(`地質図では硬い岩（${c.geo}）。硬い岩は吹付けなしで急な崖のまま立ちやすい`);
  if (!out.length) out.push('弱い手がかりがいくつか重なっている');
  return out;
}
function renderPlan() {
  for (const m of candMarkers.values()) m.remove();
  candMarkers.clear();
  const has = !!(PLAN && PLAN.cands);
  $('#candFilter').hidden = !has || !PLAN.cands.length;
  $('#planTools').hidden = !has;
  const bd = $('#bdCand');
  bd.hidden = !has; bd.textContent = has ? PLAN.cands.length : '';
  if (!has) { $('#sum').innerHTML = ''; $('#candList').innerHTML = ''; return; }
  for (const c of PLAN.cands) {
    const el = document.createElement('div');
    el.className = `mk ${band(c)} st-${c.status}` + (SEL && SEL.type === 'cand' && SEL.id === c.id ? ' sel' : '');
    el.textContent = c.n;
    el.title = `候補 ${c.n}　${shortReasons(c)}`;
    el.addEventListener('click', (e) => { e.stopPropagation(); selectCand(c.id, { fly: false }); });
    const mk = new maplibregl.Marker({ element: el }).setLngLat([c.lon, c.lat]).addTo(map);
    candMarkers.set(c.id, mk);
  }
  const I = PLAN.info || {};
  const parts = [`<b>候補 ${PLAN.cands.length} 件</b>`];
  if (I.areaKm2) parts.push(`範囲 約 ${I.areaKm2.toFixed(1)} km²`);
  if (PLAN.ctx) parts.push(PLAN.ctx.zA === 15 ? `約 ${PLAN.ctx.res.toFixed(1)} m マス（5 m 標高 ${Math.round((I.frac5 || 0) * 100)}%）` : `約 ${PLAN.ctx.res.toFixed(1)} m マス（10 m 標高）`);
  const nSv = PLAN.cands.filter((c) => c.svVis).length;
  // 「見られそうな所だけ」で計算した候補（前の計算から残したものは除く）がすべて道から見えるときだけ、そう書く
  const svOnly = PLAN.opt && PLAN.opt.sv === 'only' && PLAN.cands.every((c) => c.kept || c.svVis);
  if (svOnly) parts.push('ストリートビューで見られそうな所だけ');
  else if (nSv) parts.push(`道から見える ${nSv} 件`);
  let html = parts.join('・');
  if (I.vecFail) html += `<br><span style="color:var(--warn)">地図データ ${I.vecFail} 枚が読めず、その部分は道路・崖記号を使っていません</span>`;
  if (I.geoFail) html += '<br><span style="color:var(--warn)">地質図を読めなかったので、今回は地質を使っていません</span>';
  if (!PLAN.ctx) html += `<br><span class="small">ほかの端末から受け取った候補です。色の地図を出すには </span><button class="btn" id="btnRecalc" style="min-height:30px;padding:3px 8px">この範囲で計算し直す</button>`;
  $('#sum').innerHTML = html;
  const rb = $('#btnRecalc'); if (rb) rb.onclick = () => runSearch({ box: PLAN.bbox, keep: true });
  renderCandList();
}
function renderCandList() {
  if (!PLAN) return;
  const f = CAND_FILTER;
  const L = PLAN.cands.filter((c) => f === 'all' || (f === 'star' && c.status === 'star') || (f === 'new' && c.status === 'new') || (f === 'done' && ['hit', 'miss', 'covered'].includes(c.status)) || (f === 'sv' && c.svVis) || (f === 'nojd' && !(labelNear(c) || {}).sv));
  $('#candList').innerHTML = L.map((c) => `<li data-id="${c.id}" class="${SEL && SEL.id === c.id ? 'sel' : ''}">
    <span class="num ${band(c)} st-${c.status}">${c.n}</span>
    <div class="li-main"><b>露頭らしさ ${c.score.toFixed(2)}</b> ${statusTag(c.status)}${c.svVis ? '<span class="tag sv" title="道に面していて、ストリートビューで見られそう">道から見える</span>' : ''}${c.kept ? '<span class="tag">前の計算から</span>' : ''}${jdTag(c)}
    <small>${esc(shortReasons(c))}</small><small>${esc(accessText(c))}</small>${c.note ? `<small>📝 ${esc(c.note)}</small>` : ''}</div></li>`).join('')
    || '<li style="cursor:default"><span class="small">この条件の候補はありません。</span></li>';
}
function refreshCandMarker(c) {
  const mk = candMarkers.get(c.id);
  if (!mk) return;
  mk.getElement().className = `mk ${band(c)} st-${c.status}` + (SEL && SEL.type === 'cand' && SEL.id === c.id ? ' sel' : '');
}
function setSel(sel) {
  const prev = SEL;
  SEL = sel;
  if (prev && prev.type === 'cand') { const c = candById(prev.id); if (c) refreshCandMarker(c); }
  if (prev && prev.type === 'rec') { const m = recMarkers.get(prev.id); if (m) m.getElement().classList.remove('sel'); }
  if (sel && sel.type === 'cand') { const c = candById(sel.id); if (c) refreshCandMarker(c); }
  if (sel && sel.type === 'rec') { const m = recMarkers.get(sel.id); if (m) m.getElement().classList.add('sel'); }
  // 候補以外を選んだら、さがすタブは一覧に戻しておく（古い詳しい画面を残さない）
  if ((!sel || sel.type !== 'cand') && !$('#candDetail').hidden) { $('#candDetail').hidden = true; $('#findMain').hidden = false; renderCandList(); }
  ARRIVED = null;
  updateNav();
}
function selectCand(id, o = {}) {
  const c = candById(id);
  if (!c) return;
  setSel({ type: 'cand', id });
  setTab('find');
  showCandDetail(c);
  if (o.fly !== false) flyTo(c.lat, c.lon, Math.max(map.getZoom(), 16));
}
function showFindMain() {
  $('#candDetail').hidden = true;
  $('#findMain').hidden = false;
  renderCandList();
}
function gearthURL(c) {
  const h = c.aspect != null ? Math.round((c.aspect + 180) % 360) : 0;
  return `https://earth.google.com/web/@${c.lat.toFixed(6)},${c.lon.toFixed(6)},${Math.round(c.elev || 0)}a,380d,35y,${h}h,65t,0r`;
}
// ストリートビューの道（街なかの細い道を含む）があればそこから、なければいちばん近い車道から見る
const svPoint = (c) => (c.sv && c.svD != null && (c.roadD == null || c.svD <= c.roadD) ? { p: c.sv, d: c.svD } : c.road && c.roadD != null ? { p: c.road, d: c.roadD } : null);
function streetURL(c) {
  const sp = svPoint(c);
  const p = sp ? sp.p : c;
  const h = sp ? Math.round(bearing(sp.p, c)) : 0;
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${p.lat.toFixed(6)},${p.lon.toFixed(6)}&heading=${h}&pitch=15&fov=80`;
}
const gmapsDir = (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
const gsiURL = (c) => `https://maps.gsi.go.jp/#17/${c.lat.toFixed(6)}/${c.lon.toFixed(6)}/`;
function showCandDetail(c) {
  $('#findMain').hidden = true;
  const d = $('#candDetail');
  d.hidden = false;
  const sp = svPoint(c);
  const sv = !!sp && sp.d <= 200;
  const linked = RECS.filter((r) => r.candId === c.id);
  const jd = (labelNear(c) || {}).sv || null;
  d.innerHTML = `
    <button class="back" data-act="back">‹ 候補の一覧へ</button>
    <div style="display:flex;align-items:center;gap:10px;margin:6px 0">
      <span class="num ${band(c)} st-${c.status}" style="width:36px;height:36px;font-size:15px">${c.n}</span>
      <div><b style="font-size:17px">候補 ${c.n}</b><br><span class="small">露頭らしさ ${c.score.toFixed(2)}・点数の高い所の広さ 約 ${c.area} m²</span></div>
    </div>
    <h3>この場所を選んだ理由</h3>
    <ul class="reasons">${reasonList(c).map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
    <dl class="facts">
      <dt>標高</dt><dd>${Math.round(c.elev)} m</dd>
      <dt>傾斜</dt><dd>${c.slope}°</dd>
      <dt>斜面の向き</dt><dd>${c.aspect != null ? `${dir8(c.aspect)}向き（${c.aspect}°）` : '—'}</dd>
      <dt>道路から</dt><dd>${roadText(c).replace(/^道から /, '')}</dd>
      ${c.svVis ? `<dt>道から見えるか</dt><dd>見えそう（${sp && sp.d != null ? `${sp.d} m 先の道に面している` : '道に面している'}）</dd>` : ''}
      ${c.geo ? `<dt>地質図</dt><dd>${esc(c.geo)}（${hardText(c.gh)}）</dd>` : ''}
      <dt>緯度・経度</dt><dd>${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}</dd>
    </dl>
    <h3>見て確かめる</h3>
    <div class="grid2">
      <button class="btn" data-act="3d">アプリの中で立体に</button>
      <a class="btn" target="_blank" rel="noopener" href="${gearthURL(c)}">Google Earth</a>
      ${sv ? `<a class="btn" target="_blank" rel="noopener" href="${streetURL(c)}">ストリートビュー</a>` : '<button class="btn" disabled title="道路から 200 m 以上はなれています">ストリートビュー（道から遠い）</button>'}
      <a class="btn" target="_blank" rel="noopener" href="${gsiURL(c)}">地理院地図</a>
    </div>
    <h3>ストリートビューで見た結果</h3>
    <div class="seg" id="candJudge">${Object.entries(SVJ).map(([k, t]) => `<button data-jd="${k}" aria-pressed="${jd === k}">${t}</button>`).join('')}</div>
    <p class="small">判定は「細かい設定」の「判定から重みを計算する」に使います。同じボタンをもう一度押すと取り消せます。</p>
    <h3>行く</h3>
    <div class="grid2">
      <button class="btn" data-act="nav">ここまで案内（GPS）</button>
      <a class="btn" target="_blank" rel="noopener" href="${gmapsDir(c.road && c.roadD != null && c.roadD < 400 ? c.road : c)}">Google マップで経路</a>
    </div>
    <h3>結果</h3>
    <div class="seg" id="candStatus">${ST_FROM.map((s) => `<button data-st="${s}" aria-pressed="${c.status === s}">${STATUS[s]}</button>`).join('')}</div>
    <div class="field"><label for="candNote">メモ</label><textarea id="candNote" placeholder="ストリートビューで岩が見えた・私有地らしい など">${esc(c.note || '')}</textarea></div>
    <button class="btn primary big" data-act="rec">ここで記録する</button>
    ${linked.length ? `<p class="small">この候補の記録：${linked.map((r) => `<a href="#" data-rec="${r.id}">${esc(r.no)}</a>`).join('、')}</p>` : ''}
    <div class="warnbox">崖の下・海岸・沢では落石や増水に気をつけてください。私有地や立入禁止の場所には入らないでください。</div>`;
  const note = $('#candNote');
  note.addEventListener('input', debounce(() => { c.note = note.value; savePlan(); }, 400));
}
function onCandDetailClick(e) {
  const c = SEL && SEL.type === 'cand' ? candById(SEL.id) : null;
  const a = e.target.closest('[data-act],[data-st],[data-rec],[data-jd]');
  if (!a) return;
  if (a.dataset.rec) { e.preventDefault(); openRec(a.dataset.rec); return; }
  if (!c) return;
  if (a.dataset.jd) {
    const cur = (labelNear(c) || {}).sv || null;
    const v = cur === a.dataset.jd ? null : a.dataset.jd;
    setLabel(c, { sv: v });
    $$('#candJudge button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.jd === v)));
    renderCandList();
    return;
  }
  if (a.dataset.st) { setCandStatus(c.id, a.dataset.st); $$('#candStatus button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.st === c.status))); return; }
  const act = a.dataset.act;
  if (act === 'back') { setSel(null); showFindMain(); }
  else if (act === '3d') view3D(c);
  else if (act === 'nav') { NAV_OFF = false; gpsOn(); updateNav(); toast('画面の上に、候補までの距離と方角が出ます'); }
  else if (act === 'rec') recordAtCand(c);
}
function setCandStatus(id, st) {
  const c = candById(id);
  if (!c) return;
  c.status = st;
  savePlan();
  refreshCandMarker(c);
  renderCandList();
  // 現地の結果も判定に入れる（ストリートビューの判定より確かなので、重みの計算ではこちらを使う）
  if (st === 'hit' || st === 'covered' || st === 'miss') setLabel(c, { field: st });
  else if ((labelNear(c) || {}).field) setLabel(c, { field: null });
}
function view3D(c) {
  if (!UI.three) set3D(true, { keepCam: true });
  const off = isMobile() ? [0, -sheetPx() / 2] : [0, 0];
  // 斜面の正面から、手前の尾根に隠れにくい高さ（傾き 55°）で見る
  map.flyTo({ center: [c.lon, c.lat], zoom: 16.8, pitch: 55, bearing: c.aspect != null ? (c.aspect + 180) % 360 : map.getBearing(), offset: off, duration: 2000, essential: true });
}

/* ===================== 現地の記録 ===================== */
let CUR_REC = null, MOVE_REC = null;
function nextRecNo() {
  let m = 0;
  for (const r of RECS) { const k = /^R(\d+)$/.exec(r.no); if (k) m = Math.max(m, +k[1]); }
  return 'R' + (m + 1);
}
async function loadRecs() {
  try { RECS = (await IDB.all('records')).sort((a, b) => a.time - b.time); }
  catch (e) { RECS = []; toast('この端末では記録を保存できません（' + e.message + '）', 6000); }
  renderRecs();
}
async function saveRec(r) {
  r.upd = Date.now();   // 同じ記録を 2 つの端末で直したとき、あとで直したほうを残すため
  try { await IDB.put('records', r); } catch (e) { toast('保存できませんでした：' + e.message, 6000); }
  markDirty([r.id]);
}
const saveRecSoon = debounce((r) => { saveRec(r); renderRecs(); }, 400);
async function newRecord(pos) {
  const r = {
    id: uid('r'), no: nextRecNo(), lat: r6(pos.lat), lon: r6(pos.lon), acc: pos.acc != null ? Math.round(pos.acc) : null, posSrc: pos.src,
    time: Date.now(), status: 'outcrop', lith: '', sd: '', memo: '', candId: pos.candId || null, photos: [],
  };
  // 一覧で場所を選んでいるときはその場所に足す（選んだまま記録して一覧から消えると分かりにくいので）。
  // そうでなければ、近くに場所の決まった記録があれば同じ場所（圏外でも決まる）。なければあとで地理院の住所を入れる
  const np = UI.recPlace || nearPlace(r);
  if (np != null) r.place = np;
  RECS.push(r);
  await saveRec(r);
  if (r.place === undefined) fillPlaces();
  if (r.candId) setCandStatus(r.candId, 'hit');
  renderRecs();
  openRec(r.id);
  return r;
}
async function recordHere() {
  toast('現在地を測っています…', 8000);
  const p = await getFix();
  if (!p) { toast('現在地が取れません。「地図の中心で記録」を使ってください'); return; }
  await newRecord({ lat: p.lat, lon: p.lon, acc: p.acc, src: 'gps' });
  toast(`現在地で記録を作りました（精度 ±${Math.round(p.acc)} m）`);
}
async function recordAtCand(c) {
  // 現在地が候補から 150 m 以内なら、現在地のほうが実際の露頭に近い
  if (ME && Date.now() - ME.t < 60000 && distM(ME, c) < 150) {
    await newRecord({ lat: ME.lat, lon: ME.lon, acc: ME.acc, src: 'gps', candId: c.id });
    toast('現在地で記録を作りました');
  } else {
    await newRecord({ lat: c.lat, lon: c.lon, acc: null, src: 'cand', candId: c.id });
    toast('候補の位置で記録を作りました。現地では「現在地に置き直す」を押してください', 5000);
  }
}
function renderRecs() {
  for (const m of recMarkers.values()) m.remove();
  recMarkers.clear();
  const groups = placeGroups();
  if (UI.recPlace != null && (!groups.has(UI.recPlace) || groups.size < 2)) { UI.recPlace = null; saveUI(); }
  const shown = shownRecs();
  $('#btnRecFit').hidden = !shown.length;
  $('#btnRecFit').textContent = UI.recPlace == null ? '全部を地図で見る' : 'この場所を地図で見る';
  renderPlaceUI(groups, shown);
  for (const r of RECS) {
    if (!shown.includes(r) && r !== CUR_REC) continue;
    const el = document.createElement('div');
    el.className = 'mk-rec ' + (r.status === 'outcrop' ? '' : r.status) + (SEL && SEL.type === 'rec' && SEL.id === r.id ? ' sel' : '');
    el.textContent = r.no.length <= 3 ? r.no : r.no.slice(0, 3);
    el.title = `${r.no} ${REC_STATUS[r.status] || ''} ${r.lith || ''}`;
    el.addEventListener('click', (e) => { e.stopPropagation(); openRec(r.id); });
    const mk = new maplibregl.Marker({ element: el, draggable: MOVE_REC === r.id }).setLngLat([r.lon, r.lat]).addTo(map);
    if (MOVE_REC === r.id) mk.on('dragend', () => { const ll = mk.getLngLat(); r.lat = r6(ll.lat); r.lon = r6(ll.lng); r.acc = null; r.posSrc = 'map'; MOVE_REC = null; saveRec(r); renderRecs(); fillRecPos(r); toast('位置を直しました'); });
    recMarkers.set(r.id, mk);
  }
  const bd = $('#bdRec'); bd.hidden = !RECS.length; bd.textContent = RECS.length;
  const list = $('#recList');
  if (!RECS.length) { list.innerHTML = '<li style="cursor:default"><span class="small">まだ記録はありません。</span></li>'; return; }
  list.innerHTML = [...groups].filter(([k]) => UI.recPlace == null || k === UI.recPlace).map(([k, rs]) => `<li class="grp" data-place="${esc(k)}" title="この場所の記録を地図で見る">
    <b>${esc(k || NO_PLACE)}</b><span class="small">${rs.length} 件</span><button class="btn mini" data-ren>${k ? '名前を変える' : '名前をつける'}</button></li>`
    + rs.map(recLi).join('')).join('');
  loadThumbs(list);
}
function recLi(r) {
  return `<li data-id="${r.id}" class="${SEL && SEL.id === r.id ? 'sel' : ''}">
    ${r.photos.length ? `<img class="thumb" data-photo="${r.photos[0]}" alt="">` : `<span class="rmark">${esc(r.no.slice(0, 3))}</span>`}
    <div class="li-main"><b>${esc(r.no)}</b> <span class="tag ${r.status === 'outcrop' ? 'hit' : r.status === 'none' ? 'miss' : 'covered'}">${REC_STATUS[r.status]}</span>
    <small>${esc([r.lith, r.sd].filter(Boolean).join('　') || '岩相・走向傾斜はまだ')}</small>
    <small>${timeText(r.time)}${r.photos.length ? `・写真 ${r.photos.length} 枚` : ''}${r.memo ? '・' + esc(r.memo.slice(0, 24)) : ''}</small></div></li>`;
}

/* ---------- 記録の場所 ----------
   記録ごとに r.place（場所の名前）を持ち、一覧はこの名前でまとめる。はじめの名前は、
   1 km 以内に場所の決まった記録があればその名前（同じ調査の続き。圏外でも決まる）、なければ国土地理院の住所（市区町村＋町名）。
   r.place がない記録（1.5 までの記録や、圏外で近くに記録がなかったもの）は、電波があるときに埋める。
   手で消した名前（''）は「場所なし」のまま埋めない */
const PLACE_NEAR = 1000;
const NO_PLACE = '場所なし';
const placeOf = (r) => String(r.place ?? '').trim();
function placeGroups() {
  // 新しい記録のある場所を上に。場所の中も新しい順
  const g = new Map();
  for (const r of [...RECS].reverse()) { const k = placeOf(r); if (!g.has(k)) g.set(k, []); g.get(k).push(r); }
  return g;
}
const shownRecs = () => (UI.recPlace == null ? RECS : RECS.filter((r) => placeOf(r) === UI.recPlace));
function renderPlaceUI(groups, shown) {
  $('#recPlaceRow').hidden = groups.size < 2;
  const sel = $('#recPlace');
  sel.innerHTML = `<option value="*">すべての場所（${RECS.length} 件）</option>`
    + [...groups].map(([k, rs]) => `<option value="p:${esc(k)}">${esc(k || NO_PLACE)}（${rs.length} 件）</option>`).join('');
  sel.value = UI.recPlace == null ? '*' : 'p:' + UI.recPlace;
  $('#placeList').innerHTML = [...groups.keys()].filter(Boolean).map((k) => `<option value="${esc(k)}">`).join('');
  const note = $('#expNote');
  note.hidden = UI.recPlace == null;
  note.textContent = note.hidden ? '' : `「${UI.recPlace || NO_PLACE}」の ${shown.length} 件だけを書き出します（まるごと保存は全部）。`;
}
function choosePlace(k) {
  UI.recPlace = k; saveUI();
  renderRecs();
  if (k != null) fitRecs();
}
function nearPlace(r) {
  let best = null, bd = PLACE_NEAR;
  for (const o of RECS) {
    if (o === r || !placeOf(o)) continue;
    const d = distM(o, r);
    if (d < bd) { bd = d; best = o; }
  }
  return best ? placeOf(best) : null;
}
let MUNI = null;
async function muniName(cd) {
  if (!MUNI) {
    try { MUNI = await IDB.get('kv', 'muni'); } catch { /* なければ取りにいく */ }
    if (!MUNI) {
      const t = await (await fetch('https://maps.gsi.go.jp/js/muni.js')).text();
      const m = {};
      for (const x of t.matchAll(/MUNI_ARRAY\["(\d+)"\]\s*=\s*'[^,']*,[^,']*,\d+,([^']*)'/g)) m[x[1]] = x[2].replace(/[\s　]+/g, '');
      if (!Object.keys(m).length) throw new Error('市区町村の名前を読めません');
      MUNI = m;
      try { await IDB.put('kv', MUNI, 'muni'); } catch { /* 次にまた取る */ }
    }
  }
  return MUNI[String(+cd)] || '';
}
const addrCache = new Map();
// 国土地理院の逆ジオコーダー：緯度経度 → 市区町村コード＋町名。海の上などは ''。電波がないときは投げる
async function addressOf(lat, lon) {
  const k = lat.toFixed(4) + ',' + lon.toFixed(4);
  if (addrCache.has(k)) return addrCache.get(k);
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), 8000);
  try {
    const js = await (await fetch(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${lat}&lon=${lon}`, { signal: ctl.signal })).json();
    const res = js && js.results;
    let s = '';
    if (res && res.muniCd) {
      // 「西新宿二丁目」は「西新宿」、「大字法吉」は「法吉」にして、同じ町を 1 つにまとめる
      const town = String(res.lv01Nm || '').replace(/^大字/, '').replace(/[一二三四五六七八九十〇\d０-９]+丁目$/, '').replace(/^[－\-]$/, '');
      s = [await muniName(res.muniCd), town].filter(Boolean).join(' ');
    }
    addrCache.set(k, s);
    return s;
  } finally { clearTimeout(tm); }
}
let placeBusy = null;
function fillPlaces() {
  if (!placeBusy) placeBusy = fillPlacesRun().finally(() => { placeBusy = null; });
  return placeBusy;
}
async function fillPlacesRun() {
  let changed = false;
  for (const r of [...RECS].sort((a, b) => a.time - b.time)) {
    if (r.place !== undefined) continue;
    let p = nearPlace(r);
    if (p == null) {
      if (!navigator.onLine) break;
      try { p = await addressOf(r.lat, r.lon); } catch { break; }   // 電波が弱いときは次の機会に
    }
    if (r.place !== undefined || recById(r.id) !== r) continue;   // 待っている間に手で入れた・消した
    // upd は変えない：ほかの端末で直した中身（岩相・メモなど）より、自動で入れた名前を優先しないように
    r.place = p;
    try { await IDB.put('records', r); } catch { /* 表示はできる */ }
    await markDirty([r.id]);
    changed = true;
  }
  if (changed) { renderRecs(); if (CUR_REC) fillRecForm(CUR_REC); }
}
async function renamePlace(k) {
  const rs = RECS.filter((r) => placeOf(r) === k);
  if (!rs.length) return;
  const others = [...new Set(RECS.map(placeOf).filter((p) => p && p !== k))].map((p) => `<option value="${esc(p)}">`).join('');
  const ok = await dlg(`<p>${k ? `「${esc(k)}」の` : '場所の決まっていない'}記録 ${rs.length} 件の場所の名前を${k ? '変えます' : 'つけます'}。ほかの場所と同じ名前にすると、1 つにまとまります。</p>
    <input type="text" id="dlgPlace" list="dlgPlaceList" value="${esc(k)}" autocomplete="off" autofocus style="width:100%;box-sizing:border-box;padding:8px;font-size:16px">
    <datalist id="dlgPlaceList">${others}</datalist>`, [['やめる', false], ['変える', true, 'primary']]);
  if (ok !== true) return;
  const name = $('#dlgPlace').value.trim();
  if (name === k) return;
  for (const r of rs) { r.place = name; await saveRec(r); }
  if (UI.recPlace === k) { UI.recPlace = name; saveUI(); }
  renderRecs();
  toast(`${rs.length} 件を「${name || NO_PLACE}」にしました`);
}

/* ---------- 判定（ストリートビューや現地で見た結果） ----------
   候補ごとに「岩が見えた・コンクリート・草木・見られない」を残し、「判定から重みを計算する」に使う。
   判定は候補ではなく場所（緯度経度）につけるので、計算し直して候補が変わっても 15 m 以内の候補に出る。
   判定には、そのときの手がかりの値（f）を入れておく。ほかの範囲の判定も、まとめて重みの計算に使えるように。
   f = { c: 重みをかけない手がかり 7 つ, h: 地質の硬さ, sl: 傾斜, v: 道から見えるか, g: 地質の名前 } */
const SVJ = { rock: '岩が見えた', concrete: 'コンクリート', veg: '草木', nosv: '見られない' };
const SVJ_TAG = { rock: ['hit', 'SV 岩'], concrete: ['covered', 'SV コンクリート'], veg: ['covered', 'SV 草木'], nosv: ['', 'SV なし'] };
const LABEL_NEAR = 15;
const LABEL_PATH = 'labels.json';
let LABELS = new Map();
async function loadLabels() {
  try { const a = await IDB.get('kv', 'labels'); LABELS = new Map((a || []).map((l) => [l.id, l])); } catch { LABELS = new Map(); }
}
async function saveLabels() {
  try { await IDB.put('kv', [...LABELS.values()], 'labels'); } catch (e) { toast('判定を保存できませんでした：' + e.message); }
  if (SYNC.cfg) syncSoon();
  renderFitInfo();
}
function labelNear(p) {
  let best = null, bd = LABEL_NEAR;
  for (const l of LABELS.values()) {
    if (l.del) continue;
    const d = distM(l, p);
    if (d < bd) { bd = d; best = l; }
  }
  return best;
}
function jdTag(c) {
  const l = labelNear(c);
  if (!l || !l.sv) return '';
  const [cls, t] = SVJ_TAG[l.sv] || ['', l.sv];
  return `<span class="tag ${cls}">${t}</span>`;
}
function featOf(c) {
  let x = c.cr;
  // 1.6 までの候補には重みをかけない値がないので、重みで割って戻す（重み 0 の手がかりは 0 になる）
  if (!x && Array.isArray(c.cues) && PLAN && PLAN.opt) {
    const w = PLAN.opt.w, wv = [w.cliff, w.cliff * 0.6, w.road, w.stream, w.sea, w.steep, w.town ?? 0];
    x = c.cues.map((v, i) => (wv[i] > 0 ? Math.min(1, v / wv[i]) : 0));
  }
  return { c: x ? x.map(r3) : null, h: c.gh ?? null, sl: c.slope ?? null, v: c.svVis ? 1 : 0, g: c.geo || '' };
}
async function setLabel(c, patch) {
  const cur = labelNear(c);
  if (!cur && !patch.sv && !patch.field) return;
  const l = Object.assign({ id: uid('l'), lat: c.lat, lon: c.lon, sv: null, field: null }, cur || {}, patch, { at: Date.now(), f: featOf(c), ver: VERSION });
  if (!l.sv && !l.field) l.del = true; else delete l.del;   // 取り消した判定は、ほかの端末にも消したと伝えるため残す
  LABELS.set(l.id, l);
  await saveLabels();
}
function mergeLabels(arr) {
  let n = 0;
  for (const l of Array.isArray(arr) ? arr : []) {
    if (!l || typeof l.id !== 'string' || typeof l.lat !== 'number' || typeof l.lon !== 'number') continue;
    const cur = LABELS.get(l.id);
    if (!cur || (l.at || 0) > (cur.at || 0)) { LABELS.set(l.id, l); n++; }
  }
  return n;
}
// 送る形はいつも同じ並びにする（中身が同じなら sha も同じになり、送り直さない）
const canonLabel = (l) => ({ id: l.id, lat: l.lat, lon: l.lon, at: l.at || 0, sv: l.sv ?? null, field: l.field ?? null, del: l.del ? true : undefined, f: l.f ?? null, ver: l.ver ?? '' });
const labelBytes = () => new TextEncoder().encode(JSON.stringify([...LABELS.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(canonLabel)));
// いま読んでいる範囲の手がかりを、好きな地点で取る（判定の読み込みと試験に使う）
async function sampleAt(pts) {
  if (!PLAN || !PLAN.ctx) return pts.map(() => null);
  const c = PLAN.ctx;
  const xy = pts.map((p) => [Math.floor(lon2x(p.lon, c.zA) - c.gx0), Math.floor(lat2y(p.lat, c.zA) - c.gy0)]);
  const r = await wcall({ cmd: 'sample', pts: xy });
  return r.pts.map((s) => (s ? {
    c: s.raw.map(r3), h: s.gh != null ? r1(s.gh) : null, sl: Number.isFinite(s.slope) ? Math.round(s.slope) : null, v: s.vis ? 1 : 0,
    g: s.geo >= 0 && GEO_UNITS[s.geo] ? GEO_UNITS[s.geo].lithology_ja.replace(/\s+/g, ' ') : '',
  } : null));
}

/* ---------- 判定から重みを決める ----------
   アプリと同じ点数の式（手がかり × 重みを合わせ、地質の硬さをかける）で、重みだけを動かして、
   岩が見えた所が上に来る度合い（AUC）がいちばん高くなる重みをさがす。傾斜の目安（40〜50° など）は動かさない。
   判定が少ないうちは合わせすぎるので、判定を 5 組に分けて「計算に使わなかった判定」でも確かめる */
const FIT_KEYS = ['cliff', 'road', 'stream', 'sea', 'steep', 'town', 'geo'];
const FIT_LABEL = { cliff: '崖の記号', road: '道路の切土', stream: '沢沿い', sea: '海食崖', steep: '山地の急斜面', town: '街なかの斜面', geo: '地質（硬い岩）' };
let FIT_W = null;
// 現地の結果があればそちらを使う。見られない・分からないは使わない
function labelY(l) {
  if (l.del || !l.f || !Array.isArray(l.f.c)) return null;
  if (l.field === 'hit') return 1;
  if (l.field === 'covered' || l.field === 'miss') return 0;
  if (l.sv === 'rock') return 1;
  if (l.sv === 'concrete' || l.sv === 'veg') return 0;
  return null;
}
function fitData() {
  // 15 m 以内の判定は同じ斜面とみなし、新しいほうだけ使う
  const ls = [...LABELS.values()].filter((l) => labelY(l) != null).sort((a, b) => (b.at || 0) - (a.at || 0));
  const out = [];
  for (const l of ls) if (!out.some((o) => distM(o, l) < LABEL_NEAR)) out.push(l);
  return out.map((l) => ({ y: labelY(l), x: l.f.c, h: l.f.h ?? null, lat: l.lat, lon: l.lon }));
}
function scoreW(w, d) {
  const x = d.x, wv = [w.cliff, w.cliff * 0.6, w.road, w.stream, w.sea, w.steep, w.town];
  let p = 1;
  for (let c = 0; c < 7; c++) if (c !== 2 && c !== 6) p *= 1 - wv[c] * (x[c] || 0);
  p *= 1 - Math.max(wv[2] * (x[2] || 0), wv[6] * (x[6] || 0));
  return (1 - p) * (d.h == null ? 1 : 1 - w.geo * (1 - d.h));
}
// AUC を順位から出す（Mann–Whitney の U）。[同点を半分と数える AUC, 同点を数えない AUC]
function aucBoth(pairs) {
  const a = pairs.slice().sort((x, y) => x.s - y.s);
  let np = 0, nn = 0, rsum = 0, tie = 0;
  for (let i = 0; i < a.length;) {
    let j = i, p = 0, n = 0;
    while (j < a.length && a[j].s === a[i].s) { if (a[j].y) p++; else n++; j++; }
    rsum += p * (i + 1 + j) / 2;   // 同じ点数の組には順位の平均をつける
    tie += p * n; np += p; nn += n;
    i = j;
  }
  if (!np || !nn) return [NaN, NaN];
  const U = rsum - (np * (np + 1)) / 2;
  return [U / (np * nn), (U - 0.5 * tie) / (np * nn)];
}
const aucOf = (pairs) => aucBoth(pairs)[0];
const aucW = (w, D) => aucOf(D.map((d) => ({ y: d.y, s: scoreW(w, d) })));
function fitW(D, w0) {
  // 毎回、7 つの重みのどれか 1 つを 0.05 きざみで動かした中から、いちばんよくなるものを選ぶ（よくならなくなったら終わり）。
  // 点数が同じ組は「当たり」に数えない：重みを 0 にして全部同じ点数にすると AUC が 0.5 になり、それで止まってしまうので。
  // 今の重みから離れるほど少し損にする（判定が少ないときに合わせすぎないため）
  const pen = (w) => 0.02 * FIT_KEYS.reduce((s, k) => s + (w[k] - w0[k]) ** 2, 0);
  const obj = (w) => aucBoth(D.map((d) => ({ y: d.y, s: scoreW(w, d) })))[1] - pen(w);
  let w = Object.assign({}, w0), best = obj(w);
  for (let round = 0; round < 40; round++) {
    let bw = null, bo = best;
    for (const k of FIT_KEYS) {
      for (let j = 0; j <= 20; j++) {
        if (Math.abs(j / 20 - w[k]) < 1e-9) continue;
        const t = Object.assign({}, w, { [k]: j / 20 });
        const o = obj(t);
        if (o > bo + 1e-9) { bo = o; bw = t; }
      }
    }
    if (!bw) break;
    w = bw; best = bo;
  }
  return w;
}
function crossAuc(D, w0, k = 5) {
  // 岩とそれ以外を別々に k 組へ順に配る（毎回同じ分け方）
  const fold = new Map();
  D.filter((d) => d.y).forEach((d, i) => fold.set(d, i % k));
  D.filter((d) => !d.y).forEach((d, i) => fold.set(d, i % k));
  const held = [];
  for (let f = 0; f < k; f++) {
    const te = D.filter((d) => fold.get(d) === f);
    if (!te.length) continue;
    const w = fitW(D.filter((d) => fold.get(d) !== f), w0);
    for (const d of te) held.push({ y: d.y, s: scoreW(w, d) });
  }
  return aucOf(held);
}
function renderFitInfo() {
  const el = $('#fitInfo');
  if (!el) return;
  const all = [...LABELS.values()].filter((l) => !l.del);
  const n = (f) => all.filter(f).length;
  const D = fitData(), np = D.filter((d) => d.y).length, nn = D.length - np;
  let t = all.length
    ? `判定 ${all.length} 件（ストリートビュー：岩 ${n((l) => l.sv === 'rock')}・コンクリート ${n((l) => l.sv === 'concrete')}・草木 ${n((l) => l.sv === 'veg')}・見られない ${n((l) => l.sv === 'nosv')}／現地の結果 ${n((l) => !!l.field)}）。重みの計算に使えるのは、岩 ${np} 件とそれ以外 ${nn} 件。`
    : 'まだ判定がありません。候補の画面の「ストリートビューで見た結果」を押すと、ここにたまります。';
  if (np < 5 || nn < 5) t += '重みの計算には、岩とそれ以外が 5 件以上ずつ要ります。';
  el.textContent = t;
  $('#btnFit').disabled = np < 5 || nn < 5;
  $('#btnLabelsCSV').disabled = !all.length;
}
async function runFit() {
  const D = fitData();
  const out = $('#fitOut');
  out.innerHTML = '<p>計算しています…</p>';
  await sleep(30);
  const w0 = Object.assign({}, DEF_OPT.w, UI.opt.w);
  const w1 = fitW(D, w0);
  const a0 = aucW(w0, D), a1 = aucW(w1, D), cv = crossAuc(D, w0);
  const good = cv >= a0 + 0.03;
  FIT_W = w1;
  const np = D.filter((d) => d.y).length;
  out.innerHTML = `<table class="fit"><tr><th>手がかり</th><th>いま</th><th>計算した重み</th></tr>${FIT_KEYS.map((k) => `<tr><td>${FIT_LABEL[k]}</td><td>${w0[k].toFixed(2)}</td><td${Math.abs(w1[k] - w0[k]) >= 0.049 ? ' class="chg"' : ''}>${w1[k].toFixed(2)}</td></tr>`).join('')}</table>
    <p>判定 ${D.length} 件（岩 ${np} 件）で計算しました。岩が見えた所が上に来る度合い（AUC。岩が見えた所とそうでない所を 1 組ずつ比べて、岩のほうが点数の高い割合。0.5 はでたらめ、1 は完ぺき）は、いまの重みで <b id="fitA0">${a0.toFixed(2)}</b>、計算した重みで <b id="fitA1">${a1.toFixed(2)}</b>。計算に使わなかった判定で確かめると <b id="fitCV">${cv.toFixed(2)}</b>（判定を 5 組に分け、4 組で計算して残りの 1 組で確かめた）。</p>
    <p><b>${good ? '計算した重みのほうが、ほかの場所でもよく当たりそうです。' : '計算した重みは使った判定には合いますが、ほかの場所でも当たるとまでは言えません。判定を増やしてから計算し直すのがおすすめです。'}</b></p>
    <div class="row"><button class="btn${good ? ' primary' : ''}" id="btnFitUse">この重みを使う</button></div>`;
}
function useFit() {
  if (!FIT_W) return;
  UI.opt.w = Object.assign({}, UI.opt.w, FIT_W);
  saveUI(); syncOptUI();
  $('#fitOut').innerHTML = '<p>重みを変えました。「はじめの値に戻す」で元に戻せます。</p>';
  if (PLAN) rescore();
}
function exportLabelsCSV() {
  const ls = [...LABELS.values()].filter((l) => !l.del).sort((a, b) => (a.at || 0) - (b.at || 0));
  if (!ls.length) { toast('判定がありません'); return; }
  const rows = [['id', '緯度', '経度', 'ストリートビュー', '現地', '日時', ...CUE_LABEL, '地質の硬さ', '地質', '傾斜', '道から見える', '版']];
  for (const l of ls) {
    const f = l.f || {}, x = f.c || [];
    rows.push([l.id, l.lat, l.lon, l.sv ? SVJ[l.sv] : '', l.field ? STATUS[l.field] : '', new Date(l.at || 0).toLocaleString('ja-JP'),
      ...CUE_LABEL.map((_, i) => x[i] ?? ''), f.h ?? '', f.g || '', f.sl ?? '', f.v ? 'yes' : '', l.ver || '']);
  }
  deliver(`露頭さがし_判定_${ymd()}.csv`, csvBlob(rows));
}
const thumbURLs = new Map();
async function photoURL(id) {
  if (thumbURLs.has(id)) return thumbURLs.get(id);
  const p = await getPhoto(id);
  if (!p) return '';
  const u = URL.createObjectURL(p.blob);
  thumbURLs.set(id, u);
  return u;
}
async function loadThumbs(root) {
  for (const img of $$('img[data-photo]', root)) { try { img.src = await photoURL(img.dataset.photo); } catch { /* 写真がなくても続ける */ } }
}
function openRec(id) {
  const r = recById(id);
  if (!r) return;
  CUR_REC = r;
  setSel({ type: 'rec', id });
  setTab('rec');
  $('#recMain').hidden = true;
  $('#recEdit').hidden = false;
  fillRecForm(r);
  flyTo(r.lat, r.lon, Math.max(map.getZoom(), 16));
}
function fillRecForm(r) {
  // 入力中の欄は書きかえない（ほかの端末の変更が届いたときに、打っている文字が消えないように）
  for (const [id, k] of [['r_no', 'no'], ['r_place', 'place'], ['r_lith', 'lith'], ['r_sd', 'sd'], ['r_memo', 'memo']]) {
    const el = $('#' + id);
    if (document.activeElement !== el) el.value = r[k] ?? '';
  }
  $$('#r_status button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === r.status)));
  fillRecPos(r);
  renderPhotos(r);
}
function fillRecPos(r) {
  const src = { gps: 'GPS', cand: '候補の位置', map: '地図で指定', center: '地図の中心' }[r.posSrc] || '';
  $('#r_pos').textContent = `${r.lat.toFixed(6)}, ${r.lon.toFixed(6)}（${src}${r.acc != null ? ` ±${r.acc} m` : ''}）`;
}
function closeRec() {
  CUR_REC = null; MOVE_REC = null;
  $('#recEdit').hidden = true; $('#recMain').hidden = false;
  setSel(null);
  renderRecs();
}
async function renderPhotos(r) {
  const box = $('#r_photos');
  box.innerHTML = r.photos.map((p) => `<figure><img data-photo="${p}" alt=""><button data-del="${p}" aria-label="写真を消す">✕</button></figure>`).join('');
  await loadThumbs(box);
}
async function shrinkImage(file, max = 1600, q = 0.82) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  if (bmp.close) bmp.close();
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('画像を作れません'))), 'image/jpeg', q));
}
async function addPhotos(files) {
  const r = CUR_REC;
  if (!r) return;
  for (const f of files) {
    try {
      const blob = await shrinkImage(f);
      const id = uid('p');
      await IDB.put('photos', { id, recId: r.id, blob, time: Date.now() });
      r.photos.push(id);
    } catch (e) { toast('写真を読み込めませんでした：' + e.message); }
  }
  await saveRec(r);
  renderPhotos(r);
  renderRecs();
}
async function delPhoto(id) {
  const r = CUR_REC;
  if (!r) return;
  r.photos = r.photos.filter((p) => p !== id);
  try { await IDB.del('photos', id); } catch { /* なければよい */ }
  await markGone([phPath(id)]);
  await saveRec(r);
  renderPhotos(r); renderRecs();
}
async function delRec(r) {
  if (!(await confirmDlg(`${esc(r.no)} を消します。写真も消えます。`, '消す'))) return;
  for (const p of r.photos) { try { await IDB.del('photos', p); } catch { /* 続ける */ } }
  await IDB.del('records', r.id);
  RECS = RECS.filter((x) => x.id !== r.id);
  await markGone([recPath(r.id), ...r.photos.map(phPath)], r.id);
  closeRec();
}
function fitRecs() {
  const rs = shownRecs();
  if (!rs.length) { toast('記録がありません'); return; }
  if (isMobile()) setSheet('min');
  if (rs.length === 1) { flyTo(rs[0].lat, rs[0].lon, 16); return; }
  const b = new maplibregl.LngLatBounds();
  for (const r of rs) b.extend([r.lon, r.lat]);
  const pad = isMobile() ? { top: 70, bottom: 90, left: 40, right: 40 } : 70;
  setTimeout(() => map.fitBounds(b, { padding: pad, maxZoom: 16, duration: 800 }), isMobile() ? 280 : 0);
}

/* ===================== クラウドに自動で保存（GitHub の非公開リポジトリ） ===================== */
// 記録は records/<id>.json、写真は photos/<id>.jpg に 1 つずつ置く。別の記録は別のファイルなので、
// PC とスマホで同じころに記録してもぶつからない。同じ記録を両方で直したときは、あとで直したほう（upd）が残る。
// 圏外で書いた記録は「送る記録」として端末に覚えておき、電波が戻ったら送る。
const GH_API = 'https://api.github.com';
const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new?name=rotou-records&description='
  + encodeURIComponent('露頭さがしの記録と写真を保存する') + '&expires_in=366&contents=write';
const recPath = (id) => `records/${id}.json`;
const phPath = (id) => `photos/${id}.jpg`;
const SYNC = { cfg: LS.get('rotou.sync', null), st: null, busy: false, again: false, last: 0, err: '', fails: 0 };
// SYNC.st（IndexedDB の kv 'sync'）：{ repo, shas: {ファイル: GitHub の sha}, dirty: [送る記録の id], gone: [消すファイル] }
async function syncState() {
  if (SYNC.st) return SYNC.st;
  let st = null;
  try { st = await IDB.get('kv', 'sync'); } catch { /* なくてよい */ }
  const repo = SYNC.cfg ? SYNC.cfg.repo : '';
  SYNC.st = st && st.repo === repo ? st : { repo, shas: {}, dirty: [], gone: [] };
  return SYNC.st;
}
async function saveSyncState() { try { await IDB.put('kv', SYNC.st, 'sync'); } catch { /* 次の同期でやり直す */ } }
const syncSoon = debounce(() => syncNow(), 2500);
async function markDirty(ids) {
  if (!SYNC.cfg) return;
  const st = await syncState();
  for (const id of ids) if (!st.dirty.includes(id)) st.dirty.push(id);
  await saveSyncState(); renderSync(); syncSoon();
}
async function markGone(paths, recId) {
  if (!SYNC.cfg) return;
  const st = await syncState();
  for (const p of paths) if (!st.gone.includes(p)) st.gone.push(p);
  if (recId) st.dirty = st.dirty.filter((x) => x !== recId);
  await saveSyncState(); renderSync(); syncSoon();
}
async function gh(path, o = {}) {
  const r = await fetch(GH_API + path, {
    method: o.method || 'GET', cache: 'no-store',
    headers: Object.assign({ Authorization: 'Bearer ' + SYNC.cfg.token, Accept: 'application/vnd.github+json' }, o.body ? { 'Content-Type': 'application/json' } : {}),
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  if (r.status === 204) return null;
  const js = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(js.message || r.statusText || String(r.status)); e.status = r.status; throw e; }
  return js;
}
function b64std(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function unb64std(s) { const b = atob(s.replace(/\s/g, '')); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
// GitHub と同じ計算でファイルの sha を出す。同じ中身なら送らない（むだな更新をしない）
async function gitSha(u8) {
  if (!(window.crypto && crypto.subtle)) return '';
  const head = new TextEncoder().encode(`blob ${u8.length}\0`);
  const all = new Uint8Array(head.length + u8.length); all.set(head); all.set(u8, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function ghTree() {
  const m = new Map();
  try {
    const js = await gh(`/repos/${SYNC.cfg.repo}/git/trees/${encodeURIComponent(SYNC.cfg.branch)}?recursive=1`);
    for (const t of js.tree || []) if (t.type === 'blob') m.set(t.path, t.sha);
  } catch (e) { if (e.status !== 409) throw e; }   // 409 は中身が空のリポジトリ
  return m;
}
const ghBlob = async (sha) => unb64std((await gh(`/repos/${SYNC.cfg.repo}/git/blobs/${sha}`)).content);
async function ghPut(path, u8, sha, msg) {
  const body = { message: msg, content: b64std(u8), branch: SYNC.cfg.branch };
  if (sha) body.sha = sha;
  return (await gh(`/repos/${SYNC.cfg.repo}/contents/${path}`, { method: 'PUT', body })).content.sha;
}
const ghDel = (path, sha, msg) => gh(`/repos/${SYNC.cfg.repo}/contents/${path}`, { method: 'DELETE', body: { message: msg, sha, branch: SYNC.cfg.branch } });
const recBytes = (r) => new TextEncoder().encode(JSON.stringify(r, null, 1));

async function syncNow() {
  if (!SYNC.cfg) return false;
  if (SYNC.busy) { SYNC.again = true; return false; }
  if (!navigator.onLine) { SYNC.err = 'net'; renderSync(); return false; }
  SYNC.busy = true; SYNC.again = false; renderSync();
  let changed = false, labelsIn = 0;
  const st = await syncState();
  const isDirty = (id) => st.dirty.includes(id);
  const undirty = (id) => { st.dirty = st.dirty.filter((x) => x !== id); };
  try {
    const remote = await ghTree();
    for (const [p, sha] of remote) if (p.startsWith('photos/')) st.shas[p] = sha;   // 写真はあとで見るときに取りにいく
    // 1) ほかの端末で書いた記録・直した記録を取りこむ
    for (const [p, sha] of remote) {
      const m = /^records\/(.+)\.json$/.exec(p);
      if (!m || st.shas[p] === sha || st.gone.includes(p)) continue;
      let rr = null;
      try { rr = JSON.parse(new TextDecoder().decode(await ghBlob(sha))); } catch (e) { if (e.status) throw e; }
      if (!rr || rr.id !== m[1] || typeof rr.lat !== 'number' || typeof rr.lon !== 'number') { st.shas[p] = sha; continue; }
      if (!Array.isArray(rr.photos)) rr.photos = [];
      const r = recById(rr.id);
      if (!r || !isDirty(r.id) || (rr.upd || rr.time) > (r.upd || r.time)) {
        await applyRemoteRec(rr); undirty(rr.id); changed = true;
      }
      st.shas[p] = sha;
    }
    // ほかの端末で消された記録を消す（この端末で直したばかりの記録は残して送り直す）
    for (const p of Object.keys(st.shas)) {
      if (remote.has(p)) continue;
      delete st.shas[p];
      const m = /^records\/(.+)\.json$/.exec(p);
      if (m && recById(m[1]) && !isDirty(m[1])) { await dropLocalRec(m[1]); changed = true; }
    }
    // 判定（labels.json 1 つ）：ほかの端末の判定と合わせる。同じ判定は、あとで直したほうを残す
    if (remote.has(LABEL_PATH) && st.shas[LABEL_PATH] !== remote.get(LABEL_PATH)) {
      try { labelsIn = mergeLabels(JSON.parse(new TextDecoder().decode(await ghBlob(remote.get(LABEL_PATH))))); } catch (e) { if (e.status) throw e; }
      st.shas[LABEL_PATH] = remote.get(LABEL_PATH);
      if (labelsIn) { try { await IDB.put('kv', [...LABELS.values()], 'labels'); } catch { /* 表示はできる */ } }
    }
    await saveSyncState();
    // 2) この端末で消したものをクラウドからも消す
    for (const p of [...st.gone]) {
      if (remote.has(p)) await ghDel(p, remote.get(p), '記録・写真を消す');
      remote.delete(p); delete st.shas[p];
      st.gone = st.gone.filter((x) => x !== p);
      await saveSyncState();
    }
    // 3) この端末で書いた記録と写真を送る（写真が先。記録だけ届いて写真がない、を避ける）
    for (const id of [...st.dirty]) {
      const r = recById(id);
      if (!r) { undirty(id); continue; }
      for (const pid of r.photos) {
        if (remote.has(phPath(pid))) continue;
        const ph = await IDB.get('photos', pid);
        if (!ph) continue;
        const sha = await ghPut(phPath(pid), new Uint8Array(await ph.blob.arrayBuffer()), null, `${r.no} の写真`);
        remote.set(phPath(pid), sha);
      }
      const upd = r.upd, p = recPath(id), u8 = recBytes(r);
      if ((await gitSha(u8)) !== remote.get(p)) remote.set(p, await ghPut(p, u8, remote.get(p), `${r.no} を保存`));
      if (r.upd === upd) undirty(id);   // 送っている間に直されたら、もう一度送る
      st.shas[p] = remote.get(p);
      await saveSyncState();
    }
    // この端末の判定を送る（合わせた中身がクラウドと同じなら送らない）
    if (LABELS.size) {
      const u8 = labelBytes();
      if ((await gitSha(u8)) !== remote.get(LABEL_PATH)) remote.set(LABEL_PATH, await ghPut(LABEL_PATH, u8, remote.get(LABEL_PATH), '判定を保存'));
    }
    st.shas = Object.fromEntries(remote);
    st.at = Date.now();
    await saveSyncState();
    SYNC.last = Date.now(); SYNC.err = ''; SYNC.fails = 0;
  } catch (e) {
    const s = e.status;
    const net = !s && e instanceof TypeError && /fetch|network|load/i.test(e.message);
    SYNC.err = s === 401 ? 'token' : s === 403 || s === 404 ? 'repo' : s === 409 || s === 422 ? 'conflict' : net ? 'net' : 'other';
    SYNC.errMsg = e.message;
    // ほかの端末と同時に書いてぶつかったときは、読み直してやり直す（3 回まで）
    if (SYNC.err === 'conflict' && ++SYNC.fails <= 3) SYNC.again = true;
  } finally {
    SYNC.busy = false;
    if (changed) {
      RECS.sort((a, b) => a.time - b.time);
      renderRecs();
      if (CUR_REC) fillRecForm(CUR_REC);
      fillPlaces();
    }
    if (labelsIn) { renderCandList(); renderFitInfo(); }
    renderSync();
    if (SYNC.again && SYNC.cfg) { SYNC.again = false; setTimeout(syncNow, 1200); }
  }
  return !SYNC.err;
}
async function applyRemoteRec(rr) {
  const r = recById(rr.id);
  if (r) {
    for (const p of r.photos) if (!rr.photos.includes(p)) { try { await IDB.del('photos', p); } catch { /* なくてよい */ } }
    Object.assign(r, rr);
  } else RECS.push(rr);
  await IDB.put('records', r || rr);
}
async function dropLocalRec(id) {
  const r = recById(id);
  if (!r) return;
  for (const p of r.photos) { try { await IDB.del('photos', p); } catch { /* 続ける */ } }
  await IDB.del('records', id);
  RECS = RECS.filter((x) => x !== r);
  if (CUR_REC === r) closeRec();
}
// 写真：この端末になければクラウドから取ってきて端末に入れる（ほかの端末で撮った写真）
const photoLoading = new Map();
async function getPhoto(id) {
  const p = await IDB.get('photos', id).catch(() => null);
  if (p || !SYNC.cfg || !navigator.onLine) return p || null;
  if (!photoLoading.has(id)) {
    photoLoading.set(id, (async () => {
      const st = await syncState();
      const sha = st.shas[phPath(id)];
      if (!sha) return null;
      const r = RECS.find((x) => x.photos.includes(id));
      const ph = { id, recId: r ? r.id : null, blob: new Blob([await ghBlob(sha)], { type: 'image/jpeg' }), time: Date.now() };
      try { await IDB.put('photos', ph); } catch { /* 入らなくても表示はする */ }
      return ph;
    })().catch(() => null).finally(() => setTimeout(() => photoLoading.delete(id), 0)));
  }
  return photoLoading.get(id);
}
function cleanRepo(s) {
  return String(s || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
}
function syncKey() { return b64url(new TextEncoder().encode(JSON.stringify({ r: SYNC.cfg.repo, t: SYNC.cfg.token }))); }
function parseKey(s) {
  try { const o = JSON.parse(new TextDecoder().decode(unb64url(s))); return o && o.r && o.t ? o : null; } catch { return null; }
}
async function connectSync(repo, token) {
  token = String(token || '').trim();
  // 「スマホもつなぐ」のリンクを貼られたときも受けつける
  const k = /#k=([\w-]+)/.exec(token);
  if (k) { const o = parseKey(k[1]); if (o) { repo = o.r; token = o.t; } }
  repo = cleanRepo(repo);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { toast('リポジトリは「アカウント名/リポジトリ名」の形で入れてください', 5000); return false; }
  if (!token) { toast('トークンを入れてください'); return false; }
  const old = SYNC.cfg;
  SYNC.cfg = { repo, token, branch: 'main' };
  let info;
  try { info = await gh(`/repos/${repo}`); }
  catch (e) {
    SYNC.cfg = old;
    toast(e.status === 401 ? 'トークンが正しくないか、期限が切れています'
      : e.status === 403 || e.status === 404 ? 'リポジトリが見つかりません。トークンを作るとき、このリポジトリを選んだか確かめてください'
        : 'GitHub につながりません（' + e.message + '）', 7000);
    return false;
  }
  if (!info.private && !(await confirmDlg(`${esc(repo)} は<b>公開</b>リポジトリです。記録の位置や写真をだれでも見られるようになります。それでもつなぎますか？`, 'つなぐ'))) { SYNC.cfg = old; return false; }
  SYNC.cfg.branch = info.default_branch || 'main';
  LS.set('rotou.sync', SYNC.cfg);
  SYNC.st = null;
  // まだクラウドにない記録と、前の同期のあとで直した記録を送る（同じ中身なら送らない）。
  // 前に同期した記録を全部送ると、切っている間にほかの端末で消した記録が生き返る
  const st = await syncState();
  await markDirty(RECS.filter((r) => !st.shas[recPath(r.id)] || (r.upd || r.time) > (st.at || 0)).map((r) => r.id));
  $('#s_token').value = '';
  SYNC.re = false;
  renderSync();
  toast('クラウドにつなぎました');
  await syncNow();
  return true;
}
async function disconnectSync() {
  const st = SYNC.st, n = st ? st.dirty.length + st.gone.length : 0;
  const warn = n ? `<br><b>まだ送っていない記録が ${n} 件あります。</b>` : '';
  if (!(await confirmDlg(`この端末とクラウドの接続を切ります。記録はこの端末に残ります。${warn}`, '切る'))) return;
  LS.del('rotou.sync');
  SYNC.cfg = null; SYNC.err = ''; SYNC.re = false;
  renderSync();
  toast('接続を切りました');
}
async function showSyncQR() {
  if (!SYNC.cfg) return;
  const url = appBase() + '#k=' + syncKey();
  let svg = '';
  try { const qr = qrcode(0, 'M'); qr.addData(url); qr.make(); svg = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true }); }
  catch { svg = '<p>QR コードを作れませんでした。</p>'; }
  const html = `<h3 style="margin-top:0">スマホのカメラで読み取ってください</h3>
    <div id="qrBox">${svg}</div>
    <p class="small">スマホの露頭さがしが開き、同じクラウドにつながります。<b>この QR にはトークン（合いかぎ）が入っています。</b>人に見せたり、写真に残したりしないでください。</p>`;
  const v = await dlg(html, [['リンクをコピー', 'copy'], ['閉じる', null, 'primary']]);
  if (v === 'copy') { try { await navigator.clipboard.writeText(url); toast('リンクをコピーしました'); } catch { toast('コピーできませんでした'); } }
}
function renderSync() {
  const on = !!SYNC.cfg, st = SYNC.st;
  const n = on && st ? st.dirty.length + st.gone.length : 0;
  $('#syncOff').hidden = on && !SYNC.re; $('#syncOn').hidden = !on;
  if (on) $('#syncRepo').textContent = SYNC.cfg.repo;
  let s, cls = '';
  if (!on) s = '記録はこの端末の中に保存されます。下の「クラウドに自動で保存」をつなぐと、PC とスマホの記録がまとめて見られます。';
  else if (SYNC.busy) s = 'クラウドと同期しています…';
  else if (SYNC.err === 'token') { s = 'トークンが使えなくなりました（期限切れかもしれません）。下で作り直して「つなぎ直す」を押してください。'; cls = 'bad'; }
  else if (SYNC.err === 'repo') { s = 'クラウドに書きこめません。トークンにこのリポジトリへの「Contents の読み書き」がついているか確かめてください。'; cls = 'bad'; }
  else if (SYNC.err === 'net') s = n ? `電波がないので、送っていない記録が ${n} 件あります。つながったら自動で送ります。` : '電波がないので、クラウドとは同期していません。';
  else if (SYNC.err) { s = `同期できませんでした（${SYNC.errMsg || SYNC.err}）。しばらくして「いま同期する」を押してください。`; cls = 'bad'; }
  else if (n) s = `クラウドに送る記録が ${n} 件あります。`;
  else if (SYNC.last) s = `クラウドと同じです（${timeText(SYNC.last)} に確認）。ほかの端末の記録もここに出ます。`;
  else s = 'クラウドにつないでいます。';
  const el = $('#syncLine');
  el.textContent = s;
  el.className = 'small sync ' + (on ? 'on ' : '') + cls;
}
function initSync() {
  $('#s_repo').value = SYNC.cfg ? SYNC.cfg.repo : (/\.github\.io$/.test(location.hostname) ? location.hostname.split('.')[0] + '/rotou-records' : '');
  $('#lnkToken').href = TOKEN_URL;
  $('#btnSyncOn').addEventListener('click', () => connectSync($('#s_repo').value, $('#s_token').value));
  $('#btnSyncNow').addEventListener('click', async () => { SYNC.fails = 0; if (await syncNow()) toast('クラウドと同期しました'); });
  $('#btnSyncQR').addEventListener('click', showSyncQR);
  $('#btnSyncOff').addEventListener('click', disconnectSync);
  $('#btnSyncRe').addEventListener('click', () => { SYNC.re = true; renderSync(); $('#s_repo').value = SYNC.cfg.repo; $('#s_token').focus(); });
  const auto = () => { if (SYNC.err !== 'token' && SYNC.err !== 'repo') syncNow(); };
  addEventListener('online', auto);
  addEventListener('offline', () => { SYNC.err = 'net'; renderSync(); });
  // 開き直したとき・ほかのアプリから戻ったとき・開いている間はときどき、ほかの端末の記録を取りにいく
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - SYNC.last > 15000) auto(); });
  setInterval(() => { if (document.visibilityState === 'visible' && Date.now() - SYNC.last > 75000) auto(); }, 30000);
  renderSync();
}

/* ===================== 書き出し ===================== */
async function deliver(name, blob) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (IS_TOUCH && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
}
const cdata = (s) => '<![CDATA[' + String(s).replace(/]]>/g, ']]&gt;') + ']]>';
const KICON = 'http://maps.google.com/mapfiles/kml/paddle/';
function candStyle(c) { return c.status === 'star' ? 'c_star' : c.status === 'hit' ? 'c_hit' : c.status === 'miss' || c.status === 'covered' ? 'c_done' : c.score >= 0.8 ? 'c_hi' : c.score >= 0.65 ? 'c_mid' : 'c_lo'; }
function buildKML(cands, recs, photoPath) {
  const st = (id, icon) => `<Style id="${id}"><IconStyle><scale>1.1</scale><Icon><href>${KICON}${icon}.png</href></Icon></IconStyle><LabelStyle><scale>0.9</scale></LabelStyle></Style>`;
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>',
    `<name>露頭さがし ${ymd()}</name>`,
    st('c_hi', 'red-circle'), st('c_mid', 'orange-circle'), st('c_lo', 'ylw-circle'), st('c_star', 'purple-circle'),
    st('c_hit', 'grn-circle'), st('c_done', 'wht-circle'), st('r_out', 'blu-square'), st('r_other', 'wht-blank'),
  ];
  if (cands.length) {
    parts.push('<Folder><name>露頭の候補</name>');
    for (const c of cands) {
      const html = `<b>露頭らしさ ${c.score.toFixed(2)}</b>（${STATUS[c.status]}）<ul>${reasonList(c).map((r) => `<li>${esc(r)}</li>`).join('')}</ul>標高 ${Math.round(c.elev)} m・傾斜 ${c.slope}°${c.aspect != null ? `・${dir8(c.aspect)}向き` : ''}・道から ${c.roadD != null ? c.roadD + ' m' : '—'}${c.svVis ? '・道から見えそう' : ''}${c.geo ? `<br>地質図：${esc(c.geo)}（${hardText(c.gh)}）` : ''}${c.note ? `<br>メモ：${esc(c.note)}` : ''}`;
      parts.push(`<Placemark><name>候補${c.n}</name><styleUrl>#${candStyle(c)}</styleUrl><description>${cdata(html)}</description><Point><coordinates>${c.lon},${c.lat},0</coordinates></Point></Placemark>`);
    }
    parts.push('</Folder>');
  }
  if (recs.length) {
    parts.push('<Folder><name>現地の記録</name>');
    const byPlace = new Map();
    for (const r of recs) { const k = placeOf(r) || NO_PLACE; if (!byPlace.has(k)) byPlace.set(k, []); byPlace.get(k).push(r); }
    const sub = byPlace.size > 1;   // 場所が 2 つ以上なら、場所ごとのフォルダに分ける
    for (const [k, rs] of byPlace) {
      if (sub) parts.push(`<Folder><name>${esc(k)}</name>`);
      for (const r of rs) {
        const imgs = (photoPath ? r.photos.map((p, i) => photoPath(r, p, i)).filter(Boolean) : []).map((src) => `<br><img src="${src}" width="420">`).join('');
        const html = `<b>${esc(REC_STATUS[r.status])}</b><br>場所：${esc(placeOf(r) || '—')}<br>岩相：${esc(r.lith || '—')}<br>走向・傾斜：${esc(r.sd || '—')}<br>${esc(r.memo || '').replace(/\n/g, '<br>')}<br><small>${new Date(r.time).toLocaleString('ja-JP')}${r.acc != null ? `・位置の精度 ±${r.acc} m` : ''}</small>${imgs}`;
        parts.push(`<Placemark><name>${esc(r.no)}</name><styleUrl>#${r.status === 'outcrop' ? 'r_out' : 'r_other'}</styleUrl><description>${cdata(html)}</description><Point><coordinates>${r.lon},${r.lat},0</coordinates></Point></Placemark>`);
      }
      if (sub) parts.push('</Folder>');
    }
    parts.push('</Folder>');
  }
  parts.push('</Document></kml>');
  return parts.join('\n');
}
// 圧縮しない ZIP（KMZ 用）
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let off = 0;
  const d = new Date();
  const dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), data = f.data, crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, dosT, true); h.setUint16(12, dosD, true); h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    chunks.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, dosT, true); c.setUint16(14, dosD, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint16(30, 0, true); c.setUint16(32, 0, true); c.setUint16(34, 0, true); c.setUint16(36, 0, true);
    c.setUint32(38, 0, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, a) => s + a.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  return new Blob([...chunks, ...central, new Uint8Array(e.buffer)], { type: 'application/vnd.google-earth.kmz' });
}
const placeTag = () => (UI.recPlace == null ? '' : '_' + (UI.recPlace || NO_PLACE).replace(/[\\/:*?"<>|\s]+/g, '_'));
async function exportKMZ() {
  const recs = shownRecs();
  if (!recs.length && !(PLAN && PLAN.cands.length)) { toast('書き出すものがありません'); return; }
  const files = [], names = new Map();
  for (const r of recs) {
    for (let i = 0; i < r.photos.length; i++) {
      const p = await getPhoto(r.photos[i]);
      if (!p) continue;
      const nm = `files/${r.no.replace(/[^\w-]/g, '_')}_${i + 1}.jpg`;
      files.push({ name: nm, data: new Uint8Array(await p.blob.arrayBuffer()) });
      names.set(r.photos[i], nm);
    }
  }
  const kml = buildKML(PLAN ? PLAN.cands : [], recs, (r, p) => names.get(p));
  files.unshift({ name: 'doc.kml', data: new TextEncoder().encode(kml) });
  await deliver(`露頭さがし${placeTag()}_${ymd()}.kmz`, makeZip(files));
}
function exportCandKML() {
  if (!PLAN || !PLAN.cands.length) { toast('候補がありません'); return; }
  deliver(`露頭候補_${ymd()}.kml`, new Blob([buildKML(PLAN.cands, [], null)], { type: 'application/vnd.google-earth.kml+xml' }));
}
function candGeoJSON() {
  return FC(PLAN.cands.map((c) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
    properties: { no: c.n, score: c.score, status: STATUS[c.status], reasons: shortReasons(c), elev_m: Math.round(c.elev), slope_deg: c.slope, face: c.aspect != null ? dir8(c.aspect) : '', road_m: c.roadD, streetview: c.svVis ? 'yes' : '', geology: c.geo || '', hardness: c.gh ?? '', note: c.note || '' },
  })));
}
function exportCandGJ() {
  if (!PLAN || !PLAN.cands.length) { toast('候補がありません'); return; }
  deliver(`露頭候補_${ymd()}.geojson`, new Blob([JSON.stringify(Object.assign({ name: '露頭候補' }, candGeoJSON()), null, 1)], { type: 'application/geo+json' }));
}
function exportRecGJ() {
  const recs = shownRecs();
  if (!recs.length) { toast('記録がありません'); return; }
  const fc = Object.assign({ name: '露頭の記録' }, FC(recs.map((r) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] },
    properties: { no: r.no, place: placeOf(r), status: REC_STATUS[r.status], lith: r.lith, strike_dip: r.sd, memo: r.memo, time: new Date(r.time).toISOString(), acc_m: r.acc, photos: r.photos.length, cand: r.candId ? (candById(r.candId) || {}).n ?? '' : '' },
  }))));
  deliver(`露頭の記録${placeTag()}_${ymd()}.geojson`, new Blob([JSON.stringify(fc, null, 1)], { type: 'application/geo+json' }));
}
function exportGeomap() {
  const pts = shownRecs().filter((r) => r.status === 'outcrop');
  if (!pts.length) { toast('「露頭あり」の記録がありません'); return; }
  const out = {
    v: 1, title: `露頭さがしの記録${UI.recPlace ? ' ' + UI.recPlace : ''}（${ymd()}）`,
    points: pts.map((r) => ({ no: r.no, lat: r.lat.toFixed(6), lon: r.lon.toFixed(6), sd: r.sd || '', lith: r.lith || '', memo: r.memo || '', mode: 'auto' })),
    settings: {}, lithColors: {},
  };
  deliver(`露頭さがし_地質図メーカー用${placeTag()}_${ymd()}.json`, new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
}
function exportCSV() {
  const recs = shownRecs();
  if (!recs.length) { toast('記録がありません'); return; }
  // 場所の列は 1.6 で足した。前からの列の並びは変えない
  const rows = [['番号', '結果', '緯度', '経度', '精度m', '岩相', '走向傾斜', 'メモ', '写真枚数', '日時', '候補番号', '場所']];
  for (const r of recs) rows.push([r.no, REC_STATUS[r.status], r.lat, r.lon, r.acc ?? '', r.lith, r.sd, r.memo, r.photos.length, new Date(r.time).toLocaleString('ja-JP'), r.candId ? (candById(r.candId) || {}).n ?? '' : '', placeOf(r)]);
  deliver(`露頭の記録${placeTag()}_${ymd()}.csv`, csvBlob(rows));
}
// Excel で文字化けしないよう、先頭に BOM をつける
const csvBlob = (rows) => {
  const q = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return new Blob(['\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' });
};
const blobToDataURL = (b) => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = () => rej(f.error); f.readAsDataURL(b); });
async function exportBackup() {
  const photos = [];
  for (const r of RECS) for (const id of r.photos) { const p = await getPhoto(id); if (p) photos.push({ id: p.id, recId: p.recId, time: p.time, data: await blobToDataURL(p.blob) }); }
  const out = { app: 'rotou-sagashi', v: 1, saved: new Date().toISOString(), plan: PLAN, records: RECS, photos, labels: [...LABELS.values()] };
  await deliver(`露頭さがし_まるごと_${ymd()}.json`, new Blob([JSON.stringify(out)], { type: 'application/json' }));
}
async function importBackup(file) {
  let js;
  try { js = JSON.parse(await file.text()); } catch { toast('ファイルを読めませんでした'); return; }
  if (js.app !== 'rotou-sagashi') { toast('露頭さがしのファイルではありません'); return; }
  let nR = 0, nP = 0;
  for (const p of js.photos || []) {
    const blob = await (await fetch(p.data)).blob();
    await IDB.put('photos', { id: p.id, recId: p.recId, time: p.time, blob }); nP++;
  }
  const got = [];
  for (const r of js.records || []) {
    const cur = recById(r.id);
    if (cur && (cur.upd || cur.time) > (r.upd || r.time)) continue;   // この端末のほうが新しい
    await IDB.put('records', r); got.push(r.id); nR++;
  }
  await loadRecs();
  await markDirty(got);
  if (js.plan && js.plan.cands) {
    if (!PLAN || (await confirmDlg(`ファイルの候補 ${js.plan.cands.length} 件で、いまの候補を置きかえますか？`, '置きかえる'))) { await setPlanFromOutside(js.plan, { stay: !!js.records?.length }); }
  }
  let nL = 0;
  if (Array.isArray(js.labels)) { nL = mergeLabels(js.labels); if (nL) { await saveLabels(); renderCandList(); } }
  toast(`記録 ${nR} 件・写真 ${nP} 枚${nL ? `・判定 ${nL} 件` : ''}を読み込みました`);
}
async function setPlanFromOutside(p, o = {}) {
  PLAN = p;
  PLAN.ctx = p.ctx || null;
  savePlan();
  removeImageLayer('heat'); removeImageLayer('rrim');
  try { await IDB.del('kv', 'heat'); await IDB.del('kv', 'rrim'); } catch { /* なくてよい */ }
  if (p.bbox) {
    const coords = boxCoords(p.bbox);
    map.getSource('area').setData(FC([{ type: 'Feature', geometry: { type: 'LineString', coordinates: [...coords, coords[0]] }, properties: {} }]));
    map.fitBounds([[p.bbox.w, p.bbox.s], [p.bbox.e, p.bbox.n]], { padding: 30, duration: 800 });
  }
  setSel(null);
  renderPlan();
  showFindMain();
  if (!o.stay) setTab('find');
}

/* ===================== スマホへ送る（QR・ファイル） ===================== */
function b64url(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64url(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
async function deflate(u8) { const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw')); return new Uint8Array(await new Response(s).arrayBuffer()); }
async function inflate(u8) { const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw')); return new Uint8Array(await new Response(s).arrayBuffer()); }
async function packPlan(plan, cands) {
  const b = plan.bbox;
  const gl = [...new Set(cands.map((x) => x.geo || '').filter(Boolean))];   // 地質の名前は表にして番号で送る（QR を短くするため）
  const c = {
    v: 1, m: plan.made, b: b ? [r5(b.w), r5(b.s), r5(b.e), r5(b.n)] : null, o: plan.opt, g: gl,
    c: cands.map((x) => [r5(x.lat), r5(x.lon), Math.round(x.score * 100), x.cues.map((v) => Math.round(v * 9)).join(''), Math.round(x.elev), x.slope, x.aspect ?? -1, x.roadD ?? -1, ST_CODE[x.status] ?? 0,
      x.road ? Math.round((x.road.lat - x.lat) * 1e5) : 0, x.road ? Math.round((x.road.lon - x.lon) * 1e5) : 0, x.hRoad != null ? Math.round(x.hRoad) : -999,
      x.chanA === -1 ? -1 : Math.round((x.chanA || 0) / 100), x.seaD ?? -1, x.area, x.note || '', x.accD ?? -1,
      x.svD ?? -1, x.sv ? Math.round((x.sv.lat - x.lat) * 1e5) : 0, x.sv ? Math.round((x.sv.lon - x.lon) * 1e5) : 0, x.svVis ? 1 : 0,
      gl.indexOf(x.geo || ''), x.gh != null ? Math.round(x.gh * 10) : -1, x.cr ? x.cr.map((v) => Math.round(v * 9)).join('') : '']),
  };
  const u8 = new TextEncoder().encode(JSON.stringify(c));
  if (typeof CompressionStream !== 'undefined') return 'z' + b64url(await deflate(u8));
  return 'j' + b64url(u8);
}
async function unpackPlan(s) {
  let u8 = unb64url(s.slice(1));
  if (s[0] === 'z') u8 = await inflate(u8);
  const c = JSON.parse(new TextDecoder().decode(u8));
  const cands = c.c.map((a, i) => ({
    id: uid('c'), n: i + 1, lat: a[0], lon: a[1], score: a[2] / 100, cues: String(a[3]).split('').map((d) => +d / 9),
    elev: a[4], slope: a[5], aspect: a[6] < 0 ? null : a[6], roadD: a[7] < 0 ? null : a[7], status: ST_FROM[a[8]] || 'new',
    road: a[7] < 0 ? null : { lat: r6(a[0] + a[9] / 1e5), lon: r6(a[1] + a[10] / 1e5) }, hRoad: a[11] === -999 ? null : a[11],
    chanA: a[12] === -1 ? -1 : a[12] * 100, seaD: a[13] < 0 ? null : a[13], area: a[14], note: a[15] || '',
    accD: a[16] == null || a[16] < 0 ? null : a[16],
    svD: a[17] == null || a[17] < 0 ? null : a[17],
    sv: a[17] == null || a[17] < 0 ? null : { lat: r6(a[0] + a[18] / 1e5), lon: r6(a[1] + a[19] / 1e5) }, svVis: a[20] === 1,
    geo: a[21] >= 0 && Array.isArray(c.g) ? c.g[a[21]] || '' : '', gh: a[22] == null || a[22] < 0 ? null : a[22] / 10,
    ...(a[23] ? { cr: String(a[23]).split('').map((d) => +d / 9) } : {}),
  }));
  return { v: 1, made: c.m, bbox: c.b ? { w: c.b[0], s: c.b[1], e: c.b[2], n: c.b[3] } : null, opt: normOpt(c.o), ctx: null, info: {}, cands };
}
function appBase() { return location.protocol === 'file:' ? PUBLIC_URL : location.origin + location.pathname; }
async function showQR() {
  if (!PLAN || !PLAN.cands.length) { toast('先に候補をさがしてください'); return; }
  // 外れの候補は送らない。長すぎると QR が細かくなり読み取りにくいので、上位から減らす
  const list = PLAN.cands.filter((c) => c.status !== 'miss');
  let n = list.length, url = '';
  for (;;) {
    url = appBase() + '#p=' + (await packPlan(PLAN, list.slice(0, n)));
    if (url.length <= 1500 || n <= 5) break;
    n = Math.max(5, Math.floor(n * 0.8));
  }
  let svg = '';
  try {
    const qr = qrcode(0, 'L'); qr.addData(url); qr.make();
    svg = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  } catch { svg = '<p>QR コードを作れませんでした。下の「リンクをコピー」を使ってください。</p>'; }
  const html = `<h3 style="margin-top:0">スマホのカメラで読み取ってください</h3>
    <div id="qrBox">${svg}</div>
    <p class="small">候補 ${n} 件${n < list.length ? `（上位から。全部で ${list.length} 件）` : ''}を送ります。読み取ると露頭さがしが開き、候補が入ります。色の地図はスマホで「この範囲で計算し直す」を押すと作れます。</p>
    ${location.protocol === 'file:' ? '<p class="small">送り先は公開版のアドレスです。</p>' : ''}`;
  const v = await dlg(html, [['リンクをコピー', 'copy'], ['閉じる', null, 'primary']]);
  if (v === 'copy') { try { await navigator.clipboard.writeText(url); toast('リンクをコピーしました'); } catch { toast('コピーできませんでした'); } }
  return url;
}
let KEY_HASH = null;
async function handleHash() {
  const h = KEY_HASH || location.hash;
  KEY_HASH = null;
  if (h.startsWith('#k=')) {
    history.replaceState(null, '', location.pathname + location.search);
    const o = parseKey(h.slice(3));
    if (!o) { toast('つなぐためのリンクを読めませんでした'); return; }
    if (SYNC.cfg && SYNC.cfg.repo === o.r && SYNC.cfg.token === o.t) { toast('もうクラウドにつながっています'); return; }
    if (!(await confirmDlg(`記録と写真を GitHub の ${esc(o.r)} に自動で保存するようにします。ほかの端末の記録もこの端末に出ます。`, 'つなぐ'))) return;
    setTab('rec');
    await connectSync(o.r, o.t);
    return;
  }
  if (!h.startsWith('#p=')) return;
  history.replaceState(null, '', location.pathname + location.search);
  let p;
  try { p = await unpackPlan(h.slice(3)); } catch (e) { toast('受け取った候補を読めませんでした'); return; }
  const ok = !PLAN || await confirmDlg(`候補 ${p.cands.length} 件を受け取りました。いまの候補（${PLAN.cands.length} 件）と置きかえますか？<br><span class="small">現地の記録はそのまま残ります。</span>`, '置きかえる');
  if (!ok) return;
  await setPlanFromOutside(p);
  toast(`候補 ${p.cands.length} 件を読み込みました`);
}
function savePlanFile() {
  if (!PLAN) return;
  deliver(`露頭候補_${ymd()}.json`, new Blob([JSON.stringify({ app: 'rotou-sagashi', v: 1, plan: PLAN, records: [], photos: [] })], { type: 'application/json' }));
}

/* ===================== 圏外用の保存 ===================== */
const canOffline = () => 'caches' in window && window.isSecureContext && location.protocol !== 'file:' && 'serviceWorker' in navigator;
function tileURLs(tmpl, box, z0, z1) {
  const out = [];
  for (let z = z0; z <= z1; z++) {
    const x0 = Math.floor(lon2x(box.w, z) / 256), x1 = Math.floor(lon2x(box.e, z) / 256);
    const y0 = Math.floor(lat2y(box.n, z) / 256), y1 = Math.floor(lat2y(box.s, z) / 256);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(tmpl.replace('{z}', z).replace('{x}', x).replace('{y}', y));
  }
  return out;
}
async function saveOffline() {
  if (!canOffline()) { toast('この機能は公開版（https のアドレス）で使えます'); return; }
  const box = viewBox();
  // MapLibre は画面のズーム +1 の地理院タイル（256 px）を読む。いまの表示の 1 段細かい所まで保存する
  const gz = Math.floor(map.getZoom()) + 1;
  const z0 = clamp(gz - 4, 8, 15), z1 = (mx) => Math.min(mx, gz + 1, 18);
  let urls = [];
  if ($('#offBase').checked) urls = urls.concat(tileURLs(BASES[UI.base].url, box, z0, z1(BASES[UI.base].maxzoom)));
  if ($('#offPhoto').checked && UI.base !== 'photo') urls = urls.concat(tileURLs(BASES.photo.url, box, z0, z1(18)));
  if ($('#offDem').checked) urls = urls.concat(tileURLs(`${GSI}/dem_png/{z}/{x}/{y}.png`, box, Math.min(z0, 12), 14));
  if (UI.geo) urls = urls.concat(tileURLs(GEO_TILES, box, Math.min(z0, 13), 13));
  urls = [...new Set(urls)];
  if (!urls.length) { toast('保存するものを選んでください'); return; }
  if (urls.length > 4000) { toast(`範囲が広すぎます（${urls.length} 枚）。もう少しズームしてください`, 5000); return; }
  if (!(await confirmDlg(`地図 ${urls.length} 枚（およそ ${Math.max(1, Math.round(urls.length * 0.03))} MB）を保存します。Wi-Fi のときがおすすめです。`, '保存する'))) return;
  const cache = await caches.open('rotou-tiles-saved');
  let fail = 0;
  const info = $('#offInfo');
  await pool(urls, 6, async (u) => {
    try {
      if (await cache.match(u)) return;
      const r = await fetch(u, { mode: 'cors' });
      if (r.ok) await cache.put(u, r); else if (r.status !== 404) fail++;
    } catch { fail++; }
  }, (d, n) => { info.textContent = `保存しています… ${d} / ${n}`; });
  const done = LS.get('rotou.off', []);
  done.push({ t: Date.now(), n: urls.length - fail, box: { w: r5(box.w), s: r5(box.s), e: r5(box.e), n: r5(box.n) } });
  LS.set('rotou.off', done.slice(-30));
  info.textContent = fail ? `保存しました（${urls.length - fail} 枚。${fail} 枚は失敗）` : `保存しました（${urls.length} 枚）`;
  showOffInfo(true);
}
async function showOffInfo(keep) {
  const info = $('#offInfo');
  if (!canOffline()) { $('#offBox').innerHTML = '<p class="small">この機能は公開版（https のアドレス）で使えます。PC でファイルを開いているときは使えません。</p>'; return; }
  let n = 0;
  try { const c = await caches.open('rotou-tiles-saved'); n = (await c.keys()).length; } catch { /* 数えられなくてもよい */ }
  let mb = '';
  try { const e = await navigator.storage.estimate(); mb = `・この端末で使っている量 約 ${Math.round(e.usage / 1e6)} MB`; } catch { /* なくてよい */ }
  const line = `保存してある地図 ${n} 枚${mb}`;
  info.textContent = keep ? info.textContent + '　' + line : line;
}
async function clearOffline() {
  if (!(await confirmDlg('保存した圏外用の地図を消します（記録は消えません）。', '消す'))) return;
  try { await caches.delete('rotou-tiles-saved'); } catch { /* なくてよい */ }
  LS.del('rotou.off');
  showOffInfo();
  toast('保存した地図を消しました');
}

/* ===================== 画面の部品 ===================== */
let dlgResolve = null;
function dlg(html, buttons) {
  return new Promise((res) => {
    const d = $('#dlg');
    if (dlgResolve) dlgResolve(null);
    dlgResolve = res;
    $('#dlgBody').innerHTML = html;
    const bx = $('#dlgBtns');
    bx.innerHTML = '';
    for (const [label, val, cls] of buttons) {
      const b = document.createElement('button');
      b.className = 'btn ' + (cls || '');
      b.textContent = label;
      b.onclick = () => { const r = dlgResolve; dlgResolve = null; d.close(); if (r) r(val); };
      bx.appendChild(b);
    }
    d.onclose = () => { const r = dlgResolve; dlgResolve = null; if (r) r(null); };
    d.showModal();
  });
}
const confirmDlg = async (html, ok = 'はい') => (await dlg(`<p>${html}</p>`, [['やめる', false], [ok, true, 'primary']])) === true;

function setTab(t) {
  $$('#tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
  $$('.tab').forEach((s) => { s.hidden = s.id !== 'tab-' + t; });
  if (isMobile() && $('#panel').dataset.sheet === 'min') setSheet('half');
  if (t === 'layers') showOffInfo();
}
function setSheet(s) {
  $('#panel').dataset.sheet = s;
  syncSheet();
  setTimeout(syncSheet, 260);
}
function syncSheet() {
  document.documentElement.style.setProperty('--sheet-px', (isMobile() ? $('#panel').getBoundingClientRect().height : 0) + 'px');
}
function bindSlider(id, get, set, fmt = (v) => v) {
  const el = $('#' + id), out = el.parentElement.querySelector('output');
  const show = () => { out.textContent = fmt(+el.value); };
  el.value = get();
  show();
  el.addEventListener('input', () => { set(+el.value); show(); });
}
function syncOptUI() {
  for (const k of Object.keys(DEF_OPT.w)) { const el = $('#w_' + k); el.value = UI.opt.w[k]; el.dispatchEvent(new Event('input')); }
  $('#o_sv').value = UI.opt.sv;
  for (const k of ['thr', 'maxN', 'minSep']) { const el = $('#o_' + k); el.value = UI.opt[k]; el.dispatchEvent(new Event('input')); }
}

function initUI() {
  $('#ver').textContent = 'v' + VERSION;
  // タブとパネル
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });
  $('#grip').addEventListener('click', () => { const s = $('#panel').dataset.sheet; setSheet(s === 'min' ? 'half' : s === 'half' ? 'full' : 'min'); });
  addEventListener('resize', syncSheet);
  // 地名検索
  $('#search').addEventListener('submit', (e) => { e.preventDefault(); $('#q').blur(); placeSearch($('#q').value); });
  $('#q').addEventListener('input', () => { if (!$('#q').value) $('#results').hidden = true; });
  // 地図の上のボタン
  $('#fabGPS').addEventListener('click', () => {
    if (watchId != null) {
      if (ME) flyTo(ME.lat, ME.lon, Math.max(map.getZoom(), 16)); else gpsOff();
      return;
    }
    if (gpsOn()) toast('現在地を探しています…');
  });
  $('#fabGPS').addEventListener('dblclick', gpsOff);
  $('#fab3D').addEventListener('click', () => set3D(!UI.three));
  $('#navClose').addEventListener('click', () => { NAV_OFF = true; updateNav(); });
  // さがす
  $('#btnSearch').addEventListener('click', () => runSearch());
  $('#btnRescore').addEventListener('click', () => rescore());
  $('#btnResetW').addEventListener('click', () => { UI.opt = normOpt(null); saveUI(); syncOptUI(); });
  for (const k of Object.keys(DEF_OPT.w)) bindSlider('w_' + k, () => UI.opt.w[k], (v) => { UI.opt.w[k] = v; saveUI(); }, (v) => v.toFixed(2));
  bindSlider('o_thr', () => UI.opt.thr, (v) => { UI.opt.thr = v; saveUI(); }, (v) => v.toFixed(2));
  bindSlider('o_maxN', () => UI.opt.maxN, (v) => { UI.opt.maxN = v; saveUI(); });
  bindSlider('o_minSep', () => UI.opt.minSep, (v) => { UI.opt.minSep = v; saveUI(); });
  $('#o_sv').value = UI.opt.sv;
  $('#o_sv').addEventListener('change', (e) => { UI.opt.sv = e.target.value; saveUI(); });
  $('#candFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    CAND_FILTER = b.dataset.f;
    $$('#candFilter .chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderCandList();
  });
  $('#candList').addEventListener('click', (e) => { const li = e.target.closest('li[data-id]'); if (li) selectCand(li.dataset.id); });
  $('#candDetail').addEventListener('click', onCandDetailClick);
  $('#btnQR').addEventListener('click', showQR);
  $('#btnPlanSave').addEventListener('click', savePlanFile);
  $('#inPlan').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) await importBackup(f); });
  $('#btnExpCandKML').addEventListener('click', exportCandKML);
  $('#btnExpCandGJ').addEventListener('click', exportCandGJ);
  $('#btnPlanClear').addEventListener('click', async () => {
    if (!(await confirmDlg('候補と色の地図を消します（現地の記録は消えません）。', '消す'))) return;
    PLAN = null; savePlan(); setSel(null);
    removeImageLayer('heat'); removeImageLayer('rrim');
    map.getSource('area').setData(FC([]));
    try { await IDB.del('kv', 'heat'); await IDB.del('kv', 'rrim'); } catch { /* なくてよい */ }
    renderPlan(); showFindMain();
  });
  // 記録
  $('#btnRecHere').addEventListener('click', recordHere);
  $('#btnRecCenter').addEventListener('click', () => {
    const el = map.getContainer();
    const y = isMobile() ? (el.clientHeight - sheetPx()) / 2 : el.clientHeight / 2;
    const ll = map.unproject([el.clientWidth / 2, y]);
    newRecord({ lat: ll.lat, lon: ll.lng, acc: null, src: 'center' });
  });
  $('#recList').addEventListener('click', (e) => {
    const g = e.target.closest('li.grp');
    if (g) { if (e.target.closest('[data-ren]')) renamePlace(g.dataset.place); else choosePlace(g.dataset.place); return; }
    const li = e.target.closest('li[data-id]'); if (li) openRec(li.dataset.id);
  });
  $('#recPlace').addEventListener('change', (e) => { const v = e.target.value; choosePlace(v === '*' ? null : v.slice(2)); });
  addEventListener('online', () => fillPlaces());
  $('#btnFit').addEventListener('click', runFit);
  $('#btnLabelsCSV').addEventListener('click', exportLabelsCSV);
  $('#fitOut').addEventListener('click', (e) => { if (e.target.closest('#btnFitUse')) useFit(); });
  $('#btnRecBack').addEventListener('click', closeRec);
  const field = (id, key) => $('#' + id).addEventListener('input', () => { if (!CUR_REC) return; CUR_REC[key] = $('#' + id).value; saveRecSoon(CUR_REC); });
  field('r_no', 'no'); field('r_place', 'place'); field('r_lith', 'lith'); field('r_sd', 'sd'); field('r_memo', 'memo');
  $('#r_status').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]'); if (!b || !CUR_REC) return;
    CUR_REC.status = b.dataset.v;
    $$('#r_status button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    saveRec(CUR_REC); renderRecs();
    if (CUR_REC.candId) setCandStatus(CUR_REC.candId, REC_TO_CAND[CUR_REC.status]);
  });
  $('#r_cam').addEventListener('change', async (e) => { const f = [...e.target.files]; e.target.value = ''; await addPhotos(f); });
  $('#r_pick').addEventListener('change', async (e) => { const f = [...e.target.files]; e.target.value = ''; await addPhotos(f); });
  $('#r_photos').addEventListener('click', (e) => { const b = e.target.closest('[data-del]'); if (b) delPhoto(b.dataset.del); });
  $('#btnRecMove').addEventListener('click', () => {
    if (!CUR_REC) return;
    MOVE_REC = CUR_REC.id; renderRecs();
    if (isMobile()) setSheet('min');
    toast('地図の上の印をドラッグして、正しい位置で離してください', 5000);
  });
  $('#btnRecGPS').addEventListener('click', async () => {
    if (!CUR_REC) return;
    const r = CUR_REC;
    toast('現在地を測っています…', 8000);
    const p = await getFix();
    if (!p) { toast('現在地が取れません'); return; }
    r.lat = r6(p.lat); r.lon = r6(p.lon); r.acc = Math.round(p.acc); r.posSrc = 'gps';
    await saveRec(r); renderRecs(); fillRecPos(r);
    toast(`現在地に置き直しました（±${r.acc} m）`);
  });
  $('#btnRecDel').addEventListener('click', () => { if (CUR_REC) delRec(CUR_REC); });
  $('#btnExpKMZ').addEventListener('click', exportKMZ);
  $('#btnExpRecGJ').addEventListener('click', exportRecGJ);
  $('#btnExpGeomap').addEventListener('click', exportGeomap);
  $('#btnExpCSV').addEventListener('click', exportCSV);
  $('#btnBackup').addEventListener('click', exportBackup);
  $('#btnRecFit').addEventListener('click', fitRecs);
  initSync();
  $('#inBackup').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) await importBackup(f); });
  // 地図タブ
  $('#baseList').innerHTML = Object.entries(BASES).map(([k, b]) => `<label class="radio"><input type="radio" name="base" value="${k}" ${k === UI.base ? 'checked' : ''}> ${b.label}</label>`).join('');
  $('#baseList').addEventListener('change', (e) => { if (e.target.name === 'base') setBase(e.target.value); });
  $('#ovHeat').checked = UI.heat; $('#ovRrim').checked = UI.rrim; $('#ovGeo').checked = UI.geo; $('#ov3d').checked = UI.three;
  $('#ovHeat').addEventListener('change', (e) => { UI.heat = e.target.checked; saveUI(); setVis('heat', UI.heat); });
  $('#ovRrim').addEventListener('change', (e) => { UI.rrim = e.target.checked; saveUI(); setVis('rrim', UI.rrim); if (UI.rrim && !map.getLayer('rrim')) toast('先に「さがす」で範囲を計算すると表示されます'); });
  $('#ovGeo').addEventListener('change', (e) => { UI.geo = e.target.checked; saveUI(); setVis('geo', UI.geo); });
  bindSlider('geoOp', () => UI.geoOp, (v) => { UI.geoOp = v; saveUI(); if (map.getLayer('geo')) map.setPaintProperty('geo', 'raster-opacity', v); }, (v) => v.toFixed(2));
  $('#ov3d').addEventListener('change', (e) => set3D(e.target.checked));
  bindSlider('exag', () => UI.ex, (v) => { UI.ex = v; saveUI(); if (UI.three) map.setTerrain({ source: 'gsidem', exaggeration: v }); }, (v) => v.toFixed(1) + '×');
  $('#btnOffSave').addEventListener('click', saveOffline);
  $('#btnOffClear').addEventListener('click', clearOffline);
  if (isMobile()) setSheet('half');
  syncSheet();
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (!(location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) return;
  navigator.serviceWorker.register('sw.js').catch(() => { /* 使えなくても動く */ });
}

/* ===================== はじまり ===================== */
function init() {
  if (location.hash.startsWith('#k=')) { KEY_HASH = location.hash; history.replaceState(null, '', location.pathname + location.search); }
  initMap();
  initUI();
  map.on('load', async () => {
    if (UI.three) set3D(true, { keepCam: true });
    await loadLabels();
    renderFitInfo();
    await restorePlan();
    await loadRecs();
    await handleHash();
    // クラウドの記録を先に受け取ってから、場所のない記録を埋める（ほかの端末で入れた名前を使えるように）
    Promise.resolve(syncNow()).catch(() => {}).then(() => fillPlaces());
    window.__rotouReady = true;
  });
  addEventListener('hashchange', handleHash);
  registerSW();
}
// 試験用の入口
window.__rotou = {
  get plan() { return PLAN; }, get recs() { return RECS; }, get ui() { return UI; }, get map() { return map; },
  runSearch, rescore, packPlan, unpackPlan, showQR, viewBox, selectCand, buildKML,
  get sync() { return SYNC; }, syncNow, fillPlaces, addressOf,
  get labels() { return LABELS; }, setLabel, sampleAt, fitData, aucW, aucBoth, fitW, mergeLabels, saveLabels, hardOf,
};
init();
