/* 露頭さがし：計算の部分（Web Worker の中で動く）
 *
 * app.js がこの関数を文字にして Blob から Worker を作る。
 * 別ファイルの Worker にしないのは、PC で index.html をダブルクリックして開いた
 * （file://）ときにも動かすため。
 *
 * 受け取るもの（cmd:'load'）
 *   W, H     … 格子の大きさ（周りに 300 m の余白を含む）
 *   res      … 1 マスの大きさ（m）
 *   inner    … 余白を除いた「さがす範囲」 {x0,y0,x1,y1}
 *   elev     … 標高（Float32Array、データなしは NaN。海の上もデータなし）
 *   road, rock, earth, water … 地理院ベクトルの線を塗った印（Uint8Array）
 *   lane     … 幅 3 m 未満の車道の印（街なかならストリートビューの車が走っていそうな道）
 *   path     … 徒歩道・橋の印（歩いて近づけるかの目安だけ）
 *   node     … 車道の線の端（交差点・行き止まり）の印。街なかの見分けに使う
 *   chanArea … 沢とみなす集水面積（m²）
 *   geoIdx   … マスごとの地質（産総研シームレス地質図の凡例の番号＋1、0 は分からない）。読めなかったときは null
 *   geoH     … 凡例ごとの硬さ（1 硬い岩・0.6 中くらい・0.2 軟らかい地層）
 */
function ROTOU_WORKER() {
  'use strict';
  let G = null;
  const post = (m, t) => self.postMessage(m, t || []);
  const prog = (text) => post({ cmd: 'progress', text });
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const ramp = (v, a, b) => clamp01((v - a) / (b - a));
  const NC = 7;                 // 手がかりの数
  const TOWN_A = 60, TOWN_B = 180; // 街なかとみなす交差点・行き止まりの数（1 km² あたり）：60 で 0、180 で 1
  const SV_NEAR = 35;           // ストリートビューの道から見える距離（m）
  const SV_BONUS = 0.1;         // 見えそうな候補を前に出す量（並べる順だけ。露頭らしさの点数は変えない）
                                // 1.2 では街なかを満額にしたが、2026-12-02 のストリートビュー確認で
                                // 街なかの斜面は 46 件中 32 件がコンクリートだったので、街なかを特別扱いしない
  const DX = [-1, 0, 1, -1, 1, -1, 0, 1];
  const DY = [-1, -1, -1, 0, 0, 1, 1, 1];

  self.onmessage = (e) => {
    const m = e.data;
    try {
      if (m.cmd === 'load') {
        prepare(m);
        const img = G.rrimImg; G.rrimImg = null;
        post({ cmd: 'loaded', rrim: img, iw: G.iw, ih: G.ih, stats: G.stats }, [img.buffer]);
      } else if (m.cmd === 'score') {
        if (!G) throw new Error('NO_DATA');
        const r = score(m.opt);
        post(Object.assign({ cmd: 'scored' }, r), [r.heat.buffer]);
      } else if (m.cmd === 'sample') {
        if (!G) throw new Error('NO_DATA');
        post({ cmd: 'sampled', pts: m.pts.map((p) => sampleAt(p[0], p[1])) });
      } else if (m.cmd === 'ping') {
        post({ cmd: 'pong', ready: !!G, key: G ? G.key : null });
      }
    } catch (err) {
      post({ cmd: 'error', msg: String((err && err.stack) || err) });
    }
  };

  /* ---------- 小さな二分ヒープ（優先度つき待ち行列） ---------- */
  function Heap(cap) { this.k = new Float64Array(cap); this.v = new Int32Array(cap); this.n = 0; }
  Heap.prototype.push = function (key, val) {
    let i = this.n++;
    const k = this.k, v = this.v;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  };
  Heap.prototype.pop = function () {
    const k = this.k, v = this.v;
    const top = v[0];
    const n = --this.n;
    if (n > 0) {
      const key = k[n], val = v[n];
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = (r < n && k[r] < k[l]) ? r : l;
        if (k[c] >= key) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = key; v[i] = val;
    }
    return top;
  };

  /* ---------- いちばん近い「印」までの距離（マス単位）と、その印の位置 ----------
     2 回の走査で近い印の番号を伝えていく方法（8SSEDT に近い）。誤差は 1 マス以下。 */
  function edt(W, H, mask) {
    const n = W * H, INF = 3e38;
    const src = new Int32Array(n).fill(-1);
    const d = new Float32Array(n).fill(INF);
    let any = false;
    for (let i = 0; i < n; i++) if (mask[i]) { src[i] = i; d[i] = 0; any = true; }
    if (any) {
      const tryN = (i, x, y, j) => {
        const s = src[j];
        if (s < 0) return;
        const dx = x - (s % W), dy = y - ((s / W) | 0);
        const dd = dx * dx + dy * dy;
        if (dd < d[i]) { d[i] = dd; src[i] = s; }
      };
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (x > 0) tryN(i, x, y, i - 1);
          if (y > 0) {
            tryN(i, x, y, i - W);
            if (x > 0) tryN(i, x, y, i - W - 1);
            if (x < W - 1) tryN(i, x, y, i - W + 1);
          }
        }
        for (let x = W - 1; x >= 0; x--) { const i = y * W + x; if (x < W - 1) tryN(i, x, y, i + 1); }
      }
      for (let y = H - 1; y >= 0; y--) {
        for (let x = W - 1; x >= 0; x--) {
          const i = y * W + x;
          if (x < W - 1) tryN(i, x, y, i + 1);
          if (y < H - 1) {
            tryN(i, x, y, i + W);
            if (x < W - 1) tryN(i, x, y, i + W + 1);
            if (x > 0) tryN(i, x, y, i + W - 1);
          }
        }
        for (let x = 0; x < W; x++) { const i = y * W + x; if (x > 0) tryN(i, x, y, i - 1); }
      }
    }
    for (let i = 0; i < n; i++) d[i] = d[i] >= INF ? 1e9 : Math.sqrt(d[i]);
    return { d, src };
  }

  /* ---------- 下ごしらえ（範囲を読み込んだときに 1 回だけ） ---------- */
  function prepare(m) {
    const W = m.W, H = m.H, res = m.res, inner = m.inner, elev = m.elev;
    const n = W * H;
    const t0 = Date.now();

    // 1) 傾斜（Horn の方法、3×3 マス）
    prog('傾斜を計算しています');
    const slope = new Float32Array(n).fill(NaN);
    const k8 = 1 / (8 * res);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const z0 = elev[i];
        if (z0 !== z0) continue;
        const g = (dx, dy) => {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) return z0;
          const v = elev[yy * W + xx];
          return v !== v ? z0 : v;
        };
        const a = g(-1, -1), b = g(0, -1), c = g(1, -1), d = g(-1, 0), f = g(1, 0), gg = g(-1, 1), h = g(0, 1), ii = g(1, 1);
        const dzdx = ((c + 2 * f + ii) - (a + 2 * d + gg)) * k8;
        const dzdy = ((gg + 2 * h + ii) - (a + 2 * b + c)) * k8;
        slope[i] = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy)) * 57.29578;
      }
    }

    // 2) 水の流れ（くぼ地を埋めながら低い所から順にたどる Priority-Flood 法）
    //    それぞれのマスは「自分を見つけたとなりのマス」へ流れる。たどった順の逆に足せば集水面積になる。
    prog('水の集まり方（沢）を計算しています');
    const recv = new Int32Array(n).fill(-1);
    const order = new Int32Array(n);
    let no = 0;
    {
      const closed = new Uint8Array(n);
      const F = new Float64Array(n);
      const heap = new Heap(n);
      const pit = new Int32Array(n);
      let ph = 0, pt = 0;
      for (let i = 0; i < n; i++) if (elev[i] !== elev[i]) closed[i] = 1;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (closed[i]) continue;
          let edge = x === 0 || y === 0 || x === W - 1 || y === H - 1;
          if (!edge) {
            for (let k = 0; k < 8; k++) { const j = i + DY[k] * W + DX[k]; if (elev[j] !== elev[j]) { edge = true; break; } }
          }
          if (edge) { closed[i] = 1; F[i] = elev[i]; heap.push(F[i], i); }
        }
      }
      while (ph < pt || heap.n > 0) {
        const c = ph < pt ? pit[ph++] : heap.pop();
        order[no++] = c;
        const cx = c % W, cy = (c / W) | 0, fc = F[c];
        for (let k = 0; k < 8; k++) {
          const nx = cx + DX[k], ny = cy + DY[k];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (closed[j]) continue;
          closed[j] = 1;
          recv[j] = c;
          const e = elev[j];
          if (e <= fc) { F[j] = fc + 1e-6; pit[pt++] = j; }
          else { F[j] = e; heap.push(e, j); }
        }
      }
    }
    const acc = new Float32Array(n);
    for (let k = no - 1; k >= 0; k--) {
      const c = order[k];
      acc[c] += 1;
      const r = recv[c];
      if (r >= 0) acc[r] += acc[c];
    }

    // 3) 沢（集水面積が chanArea 以上のマス）と、地形図の川
    const chanCells = m.chanArea / (res * res);
    const chan = new Uint8Array(n);
    let nChan = 0;
    for (let i = 0; i < n; i++) if ((acc[i] >= chanCells && elev[i] === elev[i]) || m.water[i]) { chan[i] = 1; nChan++; }

    // 4) 道路・沢・崖記号・海からの距離
    prog('道路・沢・崖・海からの距離を計算しています');
    const road = edt(W, H, m.road);
    const lane = m.lane || new Uint8Array(n);
    // 徒歩道・細い道は「歩いて近づけるか」の目安に使う（道路の切土の手がかりには使わない）
    let pathD = null;
    if (m.path || m.lane) {
      const both = new Uint8Array(n);
      for (let i = 0; i < n; i++) both[i] = m.road[i] | lane[i] | (m.path ? m.path[i] : 0);
      pathD = edt(W, H, both).d;
    }

    // 4b) 街なからしさ：まわり約 300 m 四方の、交差点・行き止まりの数（1 km² あたり）
    //     z15 の建物データは大きな建物だけなので、建物ではなく道の形で決める。
    //     道路の長さの密度では、つづら折りの山道も街なかに見えてしまう（2026-11-26 に白鹿山で確認）。
    //     地理院タイル 1 枚ずつ数えると、住宅地は 260〜380、村や街のはずれは 100〜170、山林は 6〜46。
    prog('街なかの道を調べています');
    const town = new Float32Array(n);
    let nTown = 0;
    if (m.node) {
      const R = Math.max(3, Math.round(150 / res));
      const W1 = W + 1;
      const I = new Int32Array(W1 * (H + 1));
      for (let y = 0; y < H; y++) {
        let rs = 0;
        for (let x = 0; x < W; x++) {
          rs += m.node[y * W + x];
          I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + rs;
        }
      }
      const cellKm2 = (res * res) / 1e6;
      for (let y = 0; y < H; y++) {
        const y0 = Math.max(0, y - R), y1 = Math.min(H, y + R + 1);
        for (let x = 0; x < W; x++) {
          const x0 = Math.max(0, x - R), x1 = Math.min(W, x + R + 1);
          const cnt = I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0];
          const dens = cnt / ((x1 - x0) * (y1 - y0) * cellKm2);
          const t = ramp(dens, TOWN_A, TOWN_B);
          town[y * W + x] = t;
          if (t >= 0.5) nTown++;
        }
      }
    }
    // ストリートビューで見られそうな道：幅 3 m 以上の車道すべてと、街なかの細い車道
    const svMask = new Uint8Array(n);
    for (let i = 0; i < n; i++) svMask[i] = m.road[i] || (lane[i] && town[i] >= 0.5) ? 1 : 0;
    const sv = edt(W, H, svMask);
    const ch = edt(W, H, chan);
    const rockD = edt(W, H, m.rock).d;
    const earthD = edt(W, H, m.earth).d;
    const seaMask = new Uint8Array(n);
    let nSea = 0;
    for (let i = 0; i < n; i++) if (elev[i] !== elev[i]) { seaMask[i] = 1; nSea++; }
    const seaD = edt(W, H, seaMask).d;

    // 5) 山地らしさ：約 200 m 四方の起伏（最高と最低の差）
    const B = Math.max(2, Math.round(40 / res));
    const bw = Math.ceil(W / B), bh = Math.ceil(H / B);
    const bmin = new Float32Array(bw * bh).fill(Infinity);
    const bmax = new Float32Array(bw * bh).fill(-Infinity);
    for (let y = 0; y < H; y++) {
      const by = (y / B) | 0;
      for (let x = 0; x < W; x++) {
        const v = elev[y * W + x];
        if (v !== v) continue;
        const b = by * bw + ((x / B) | 0);
        if (v < bmin[b]) bmin[b] = v;
        if (v > bmax[b]) bmax[b] = v;
      }
    }
    const mount = new Float32Array(bw * bh);
    const relief = new Float32Array(bw * bh);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let lo = Infinity, hi = -Infinity;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = by + dy; if (yy < 0 || yy >= bh) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const xx = bx + dx; if (xx < 0 || xx >= bw) continue;
            const b = yy * bw + xx;
            if (bmin[b] < lo) lo = bmin[b];
            if (bmax[b] > hi) hi = bmax[b];
          }
        }
        const r = hi > lo ? hi - lo : 0;
        relief[by * bw + bx] = r;
        mount[by * bw + bx] = ramp(r, 15, 40);
      }
    }

    // 6) 「赤色立体地図ふう」の絵（さがす範囲だけ）
    //    赤み＝傾斜、明るさ＝まわり約 20 m の平均より高いか低いか（尾根は明るく、谷は暗く）
    prog('赤色立体ふうの絵を作っています');
    const iw = inner.x1 - inner.x0, ih = inner.y1 - inner.y0;
    const rrimImg = new Uint8ClampedArray(iw * ih * 4);
    {
      const r = Math.max(2, Math.round(20 / res));
      const W1 = W + 1;
      const Sx = new Float64Array(W1 * (H + 1));
      const Cn = new Int32Array(W1 * (H + 1));
      for (let y = 0; y < H; y++) {
        let rs = 0, rc = 0;
        for (let x = 0; x < W; x++) {
          const v = elev[y * W + x];
          if (v === v) { rs += v; rc++; }
          Sx[(y + 1) * W1 + x + 1] = Sx[y * W1 + x + 1] + rs;
          Cn[(y + 1) * W1 + x + 1] = Cn[y * W1 + x + 1] + rc;
        }
      }
      for (let yy = 0; yy < ih; yy++) {
        const y = yy + inner.y0;
        const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
        for (let xx = 0; xx < iw; xx++) {
          const x = xx + inner.x0;
          const i = y * W + x, o = (yy * iw + xx) * 4;
          const v = elev[i];
          if (v !== v) { rrimImg[o + 3] = 0; continue; }
          const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
          const s = Sx[y1 * W1 + x1] - Sx[y0 * W1 + x1] - Sx[y1 * W1 + x0] + Sx[y0 * W1 + x0];
          const c = Cn[y1 * W1 + x1] - Cn[y0 * W1 + x1] - Cn[y1 * W1 + x0] + Cn[y0 * W1 + x0];
          const dv = v - s / c;
          const S = clamp01(slope[i] / 45);
          const L = clamp01(0.5 + dv / 8);
          const k = 0.22 + 0.78 * Math.pow(L, 0.9);
          rrimImg[o] = 255 * k;
          rrimImg[o + 1] = 255 * (1 - 0.86 * S) * k;
          rrimImg[o + 2] = 255 * (1 - 0.9 * S) * k;
          rrimImg[o + 3] = 255;
        }
      }
    }

    let nValid = 0;
    for (let yy = inner.y0; yy < inner.y1; yy++) for (let xx = inner.x0; xx < inner.x1; xx++) if (elev[yy * W + xx] === elev[yy * W + xx]) nValid++;

    G = {
      key: m.key, W, H, res, inner, iw, ih, elev, slope, acc,
      roadD: road.d, roadSrc: road.src, accD: pathD || road.d, chanD: ch.d, chanSrc: ch.src, water: m.water,
      svD: sv.d, svSrc: sv.src, town, geoIdx: m.geoIdx || null, geoH: m.geoH || null,
      rockD, earthD, seaD, mount, relief, B, bw, rrimImg,
      stats: { ms: Date.now() - t0, nChan, nSea, landFrac: nValid / (iw * ih), townFrac: nTown / n },
    };
  }

  /* ---------- 斜面が道の方を向いているか（0〜1） ----------
     i のマスの下り坂の向きと、i から道の点 s への向きがなす角で決める。
     60° 以内なら 1、90° で 0（横向き・裏向きの斜面は道から見えない） */
  function faceAt(i, s) {
    const W = G.W;
    const x = i % W, y = (i / W) | 0;
    const vx = (s % W) - x, vy = ((s / W) | 0) - y;
    const vl = Math.sqrt(vx * vx + vy * vy);
    if (vl < 2) return 1;
    const u = downhill(x, y);
    if (!u) return 1;
    return ramp((u[0] * vx + u[1] * vy) / vl, 0, 0.5);
  }
  // 地質の硬さ。地質図のないマス（海・データなし）は中くらいとして扱う
  function hardAt(i) {
    const k = G.geoIdx ? G.geoIdx[i] : 0;
    return k ? G.geoH[k - 1] : 0.6;
  }
  // 1 か所の手がかり（重みをかけない値、まわり 3 マスでいちばん強い値）。判定を読み込むときと試験に使う
  function sampleAt(gx, gy) {
    const { W, H } = G;
    if (!(gx >= 0 && gy >= 0 && gx < W && gy < H)) return null;
    const cu = new Float32Array(NC), raw = new Array(NC).fill(0);
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const xx = gx + dx, yy = gy + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        if (cueAt(yy * W + xx, cu)) for (let c = 0; c < NC; c++) if (cu[c] > raw[c]) raw[c] = cu[c];
      }
    }
    const i = gy * W + gx;
    return { raw, slope: G.slope[i], gh: G.geoIdx && G.geoIdx[i] ? hardAt(i) : null, geo: G.geoIdx ? G.geoIdx[i] - 1 : -1, vis: svVisible(i) };
  }
  // ストリートビューの道から見えそうなら 1、見えなければ 0
  function svVisible(i) {
    const s = G.svSrc[i];
    if (s < 0 || G.svD[i] * G.res > SV_NEAR) return 0;
    const h = G.elev[i] - G.elev[s];
    return h >= 1 && faceAt(i, s) >= 0.5 ? 1 : 0;
  }

  /* ---------- 1 マスの手がかり（0〜1） ----------
     out[0] 岩がけ記号, [1] 土がけ記号, [2] 道路の切土, [3] 沢沿い, [4] 海食崖, [5] 山地の急斜面,
     [6] 街なかの斜面（ストリートビューの道に面した斜面） */
  function cueAt(i, out) {
    for (let k = 0; k < NC; k++) out[k] = 0;
    const sl = G.slope[i];
    if (sl !== sl) return false;
    const res = G.res, W = G.W;
    const dRock = G.rockD[i] * res;
    out[0] = dRock <= 8 ? 1 : 1 - ramp(dRock, 8, 20);
    const dEarth = G.earthD[i] * res;
    // 街なかの土がけ記号は宅地や道の人工斜面で、ストリートビューでは 8 件すべてコンクリートだった（2026-12-02）
    out[1] = (dEarth <= 8 ? 1 : 1 - ramp(dEarth, 8, 20)) * (1 - 0.8 * G.town[i]);
    const dRoad = G.roadD[i] * res;
    if (dRoad <= 40) {
      const s = G.roadSrc[i];
      const h = G.elev[i] - G.elev[s];
      // 傾斜は 40° で 0、50° で 1。2026-12-02 のストリートビュー確認では、道ぞいの切土で岩が見えたのは
      // 50° 以上で 15 件中 6 件、45〜49° で 16 件中 3 件、40〜44° で 6 件中 1 件。硬い岩は急な切土でも立つが、
      // 軟らかい所は緩く削られて草や吹付けに覆われる
      if (h === h) out[2] = (1 - ramp(dRoad, 25, 40)) * ramp(sl, 40, 50) * ramp(h, 1.5, 5);
    }
    const x = i % W, y = (i / W) | 0;
    const M = G.mount[((y / G.B) | 0) * G.bw + ((x / G.B) | 0)];
    const dC = G.chanD[i] * res;
    if (dC <= 25) {
      const s = G.chanSrc[i];
      const A = G.water[s] ? 1e6 : G.acc[s] * res * res;
      const st = 0.5 + 0.5 * ramp(Math.log10(A), 4.3, 5.7);
      out[3] = (1 - ramp(dC, 10, 25)) * ramp(sl, 25, 40) * M * st;
    }
    const dS = G.seaD[i] * res;
    out[4] = (1 - ramp(dS, 40, 100)) * ramp(sl, 25, 40);
    out[5] = ramp(sl, 35, 55) * M;
    // 街なかの斜面：住宅地の道ぞいの小さな切土や、寺・公園の丘のへり。
    //  5 m の格子では高さ数 m の切土は 25〜35° にならされるので、道路の切土より緩い傾斜から数える。
    //  ただし 35° 未満の 27 件で岩が見えたのは 1 件だけだったので、1.3 で 20〜35° から 30〜45° に上げた
    const dSv = G.svD[i] * res;
    if (dSv <= SV_NEAR) {
      const s = G.svSrc[i];
      const T = G.town[s];
      const h = G.elev[i] - G.elev[s];
      if (T > 0 && h > 1.5) out[6] = (1 - ramp(dSv, 15, SV_NEAR)) * ramp(sl, 30, 45) * ramp(h, 1.5, 4) * T * faceAt(i, s);
    }
    return true;
  }

  // 下り坂の向き（格子の向き：x は東、y は南の単位ベクトル）。平らなときは null
  function downhill(x, y) {
    const W = G.W, H = G.H, e = G.elev;
    const at = (xx, yy) => {
      xx = Math.max(0, Math.min(W - 1, xx)); yy = Math.max(0, Math.min(H - 1, yy));
      return e[yy * W + xx];
    };
    const r = 2;
    let gx = 0, gy = 0, cnt = 0;
    for (let d = -1; d <= 1; d++) {
      const a = at(x + r, y + d) - at(x - r, y + d);
      const b = at(x + d, y + r) - at(x + d, y - r);
      if (a === a && b === b) { gx += a; gy += b; cnt++; }
    }
    if (!cnt) return null;
    const gE = gx / cnt, gS = gy / cnt;
    const L = Math.sqrt(gE * gE + gS * gS);
    if (L < 1e-6) return null;
    return [-gE / L, -gS / L];
  }
  // 斜面が向いている方角（下り坂の向き、北から時計回り）
  function aspectAt(x, y) {
    const u = downhill(x, y);
    return u ? (Math.atan2(u[0], -u[1]) * 57.29578 + 360) % 360 : NaN;
  }

  /* ---------- 点数と候補 ---------- */
  function score(opt) {
    const { W, iw, ih, inner, res } = G;
    const w = opt.w;
    const wv = [w.cliff, w.cliff * 0.6, w.road, w.stream, w.sea, w.steep, w.town ?? 0];
    const thr = opt.thr;
    // 地質：硬い岩ほど急な斜面が岩のまま立つ。点数に 1 − 重み ×（1 − 硬さ）をかける（硬い岩は 1 倍、軟らかい地層ほど下がる）
    const wg = G.geoIdx ? (w.geo ?? 0) : 0;
    const sc = new Float32Array(iw * ih);
    const heat = new Uint8ClampedArray(iw * ih * 4);
    const cu = new Float32Array(NC);
    let above = 0;
    for (let yy = 0; yy < ih; yy++) {
      for (let xx = 0; xx < iw; xx++) {
        const i = (yy + inner.y0) * W + (xx + inner.x0);
        const k = yy * iw + xx;
        if (!cueAt(i, cu)) { sc[k] = -1; continue; }
        let p = 1;
        // 道路の切土（2）と街なかの斜面（6）は「道の上の削られた斜面」という同じ証拠なので、強いほうだけ使う
        for (let c = 0; c < NC; c++) if (c !== 2 && c !== 6) p *= 1 - wv[c] * cu[c];
        p *= 1 - Math.max(wv[2] * cu[2], wv[6] * cu[6]);
        const s = (1 - p) * (wg ? 1 - wg * (1 - hardAt(i)) : 1);
        sc[k] = s;
        if (s >= thr) above++;
        if (s >= 0.25) {
          const t = ramp(s, 0.25, 0.95);
          const o = k * 4;
          // 黄 → だいだい → 赤 → 赤紫
          let r, g, b;
          if (t < 0.5) { const u = t / 0.5; r = 255; g = 225 - 95 * u; b = 0; }
          else if (t < 0.85) { const u = (t - 0.5) / 0.35; r = 255 - 25 * u; g = 130 - 130 * u; b = 0; }
          else { const u = (t - 0.85) / 0.15; r = 230 - 50 * u; g = 0; b = 120 * u; }
          heat[o] = r; heat[o + 1] = g; heat[o + 2] = b; heat[o + 3] = 70 + 170 * t;
        }
      }
    }

    // 候補：点数の高いマスから順に、ほかの候補と minSep 以上はなれたものを選ぶ
    const idx = [];
    for (let k = 0; k < sc.length; k++) if (sc[k] >= thr) idx.push(k);
    idx.sort((a, b) => sc[b] - sc[a]);
    const sep = opt.minSep / res, sep2 = sep * sep;
    const cell = Math.max(1, sep);
    const hash = new Map();
    const picks = [];
    const limit = opt.maxN * 3;
    // ストリートビュー：'only' は見られそうなマスだけを候補にする。'first' は並べる順で前に出す（1.4 までの true と同じ）
    const svMode = opt.sv === true ? 'first' : opt.sv || 'off';
    for (const k of idx) {
      const x = k % iw, y = (k / iw) | 0;
      if (svMode === 'only' && !svVisible((y + inner.y0) * W + (x + inner.x0))) continue;
      const hx = Math.floor(x / cell), hy = Math.floor(y / cell);
      let ok = true;
      for (let a = -1; a <= 1 && ok; a++) {
        for (let b = -1; b <= 1 && ok; b++) {
          const L = hash.get((hx + a) + ',' + (hy + b));
          if (!L) continue;
          for (const p of L) { const dx = p[0] - x, dy = p[1] - y; if (dx * dx + dy * dy < sep2) { ok = false; break; } }
        }
      }
      if (!ok) continue;
      const key = hx + ',' + hy;
      if (!hash.has(key)) hash.set(key, []);
      hash.get(key).push([x, y]);
      picks.push(k);
      if (picks.length >= limit) break;
    }

    const rpx = Math.max(2, Math.round(30 / res));
    const ranked = picks.map((k) => {
      const x = k % iw, y = (k / iw) | 0;
      let cnt = 0;
      for (let dy = -rpx; dy <= rpx; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= ih) continue;
        for (let dx = -rpx; dx <= rpx; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= iw) continue;
          if (dx * dx + dy * dy > rpx * rpx) continue;
          if (sc[yy * iw + xx] >= thr) cnt++;
        }
      }
      const area = cnt * res * res;
      const vis = svVisible((y + inner.y0) * W + (x + inner.x0));
      // 「ストリートビューで見られそうな候補を先に」のときは、見えそうな候補を前に出す
      const rankKey = 0.85 * sc[k] + 0.15 * ramp(Math.log10(Math.max(1, area)), Math.log10(25), Math.log10(3000)) + (svMode === 'first' ? SV_BONUS * vis : 0);
      return { k, x, y, area, rankKey, vis: vis > 0 };
    });
    ranked.sort((a, b) => b.rankKey - a.rankKey);
    const top = ranked.slice(0, opt.maxN);

    const cands = top.map((p) => {
      const gx = p.x + inner.x0, gy = p.y + inner.y0;
      const i = gy * W + gx;
      // 理由は、まわり 3 マスの中でいちばん強い値を使う（点の位置が 1 マスずれても説明が変わらないように）
      const best = new Array(NC).fill(0), raw = new Array(NC).fill(0);
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const xx = gx + dx, yy = gy + dy;
          if (xx < inner.x0 || yy < inner.y0 || xx >= inner.x1 || yy >= inner.y1) continue;
          if (cueAt(yy * W + xx, cu)) for (let c = 0; c < NC; c++) { if (wv[c] * cu[c] > best[c]) best[c] = wv[c] * cu[c]; if (cu[c] > raw[c]) raw[c] = cu[c]; }
        }
      }
      // 道路：いちばん近い道路の点
      const rd = G.roadD[i] * res;
      let rx = -1, ry = -1, hRoad = NaN;
      if (G.roadSrc[i] >= 0 && rd < 5000) {
        const s = G.roadSrc[i];
        rx = s % W; ry = (s / W) | 0;
        hRoad = G.elev[i] - G.elev[s];
      }
      // 沢：いちばん近い沢の集水面積
      let chanA = 0;
      const cd = G.chanD[i] * res;
      if (G.chanSrc[i] >= 0 && cd <= 40) {
        const s = G.chanSrc[i];
        chanA = G.water[s] ? -1 : G.acc[s] * res * res;
      }
      const bi = ((gy / G.B) | 0) * G.bw + ((gx / G.B) | 0);
      const ad = G.accD[i] * res;
      // ストリートビューの道のいちばん近い点（街なかの細い道を含むので、上の「道路」とちがうことがある）
      const svd = G.svD[i] * res;
      let sx = -1, sy = -1;
      if (G.svSrc[i] >= 0 && svd < 5000) { sx = G.svSrc[i] % W; sy = (G.svSrc[i] / W) | 0; }
      return {
        accD: ad < 5000 ? ad : null,
        svD: sx >= 0 ? svd : null, sx, sy, svVis: p.vis, town: G.town[i],
        x: gx, y: gy, score: sc[p.k], rankKey: p.rankKey, area: p.area,
        cues: best, raw, geo: G.geoIdx ? G.geoIdx[i] - 1 : -1, gh: G.geoIdx && G.geoIdx[i] ? hardAt(i) : null,
        elev: G.elev[i], slope: G.slope[i], aspect: aspectAt(gx, gy),
        roadD: rd < 5000 ? rd : null, rx, ry, hRoad: hRoad === hRoad ? hRoad : null,
        chanA, chanD: cd, seaD: G.seaD[i] >= 1e8 ? null : G.seaD[i] * res, relief: G.relief[bi],
      };
    });

    return { heat, iw, ih, cands, above, total: sc.length };
  }
}
