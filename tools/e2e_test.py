# -*- coding: utf-8 -*-
"""露頭さがしを、使う人と同じ操作でひととおり試す（Playwright + PC の Edge）

使い方:  python tools/e2e_test.py [出力フォルダ]
  画面の写真・書き出したファイル・結果の一覧（results.json）を出力フォルダに置く。
  ネット（地理院タイル・産総研）につながっている必要がある。
"""
import base64, hashlib, io, json, os, re, socket, subprocess, sys, time, zipfile, xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "_e2e")
os.makedirs(OUT, exist_ok=True)
GEOMAP = os.path.join(os.path.dirname(ROOT), "地質図作成アプリ", "index.html")
ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
HAKU = (35.4975, 133.048)   # 白鹿山・法吉町
R = []


def check(scene, name, ok, detail=""):
    R.append((scene, name, bool(ok), str(detail)))
    print(("  OK " if ok else "  NG ") + f"[{scene}] {name}  {detail}", flush=True)


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def test_photo(path):
    im = Image.new("RGB", (2400, 1800), (150, 120, 90))
    d = ImageDraw.Draw(im)
    for i in range(0, 1800, 90):
        d.rectangle([0, i, 2400, i + 40], fill=(190, 160, 120))
    im.save(path, quality=90)


def errors_of(logs):
    return [l for l in logs if l.startswith("PAGEERROR") or (l.startswith("error") and "404" not in l and "Failed to load resource" not in l)]


def main():
    port = free_port()
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"], cwd=ROOT,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.0)
    base = f"http://127.0.0.1:{port}/index.html"
    photo = os.path.join(OUT, "test_photo.jpg"); test_photo(photo)
    try:
        with sync_playwright() as p:
            br = p.chromium.launch(channel="msedge", headless=True, args=ARGS)
            run_pc(br, base, photo)
            run_phone(br, base)
            run_sync(br, base, photo)
            run_offline(br, base)
            run_geomap(br)
            br.close()
    finally:
        srv.terminate()
    ok = sum(1 for r in R if r[2])
    print(f"\n{ok} / {len(R)} OK")
    json.dump([dict(scene=a, name=b, ok=c, detail=d) for a, b, c, d in R], open(os.path.join(OUT, "results.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    sys.exit(0 if ok == len(R) else 1)


# 地図の部品をネットから読み終わるまで待つと、回線や PC が混んでいるとき 30 秒をこえる。
# 画面の部品がそろった所で進み、アプリの準備は ready() で待つ
GO = {"wait_until": "domcontentloaded", "timeout": 60000}


def ready(pg):
    pg.wait_for_function("window.__rotouReady === true", timeout=60000)


def search(pg, timeout=240000):
    before = pg.evaluate("window.__rotou.plan ? window.__rotou.plan.made : 0")
    pg.click("#btnSearch")
    pg.wait_for_function(f"window.__rotou.plan && window.__rotou.plan.made !== {before} && !document.querySelector('#btnSearch').disabled", timeout=timeout)


def dl(pg, sel, name):
    with pg.expect_download(timeout=30000) as d:
        pg.click(sel)
    path = os.path.join(OUT, name)
    d.value.save_as(path)
    return path


def dlg_click(pg, label):
    pg.wait_for_selector("#dlg[open]", timeout=10000)
    pg.click(f"#dlgBtns button:has-text('{label}')")


# ------------------------------------------------------------------ PC
def run_pc(br, base, photo):
    S = "PC"
    ctx = br.new_context(viewport={"width": 1400, "height": 900}, geolocation={"latitude": 35.4990, "longitude": 133.0530, "accuracy": 8},
                         permissions=["geolocation"], accept_downloads=True)
    pg = ctx.new_page()
    logs = []
    pg.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
    pg.on("pageerror", lambda e: logs.append(f"PAGEERROR: {e}"))
    pg.goto(f"{base}?at={HAKU[0]},{HAKU[1]},14.5", **GO)
    ready(pg)
    check(S, "開く", True)

    # 地名検索
    pg.fill("#q", "白鹿山"); pg.press("#q", "Enter")
    pg.wait_for_selector("#results div[data-i]", timeout=20000)
    n_res = pg.locator("#results div[data-i]").count()
    pg.click("#results div[data-i] >> nth=0"); time.sleep(1.8)
    c = pg.evaluate("[window.__rotou.map.getCenter().lat, window.__rotou.map.getCenter().lng]")
    check(S, "地名検索（白鹿山）", n_res > 0 and abs(c[0] - 35.499) < 0.01 and abs(c[1] - 133.054) < 0.01, f"候補 {n_res}・中心 {c[0]:.4f},{c[1]:.4f}")
    pg.evaluate(f"window.__rotou.map.jumpTo({{center:[{HAKU[1]},{HAKU[0]}], zoom:14.5}})"); time.sleep(1)

    # さがす
    t0 = time.time(); search(pg); sec = time.time() - t0
    plan = pg.evaluate("window.__rotou.plan")
    n = len(plan["cands"])
    check(S, "候補をさがす", n >= 10, f"{n} 件・{sec:.1f} 秒・{json.dumps({k: plan['info'][k] for k in ('areaKm2', 'frac5', 'secDem', 'secVec', 'secCalc')}, ensure_ascii=False)}")
    check(S, "マーカーと一覧の数が合う", pg.locator(".mk").count() == n and pg.locator("#candList li[data-id]").count() == n)
    check(S, "色の地図が重なる", pg.evaluate("!!window.__rotou.map.getLayer('heat')"))
    ok_c = all(0 <= c["score"] <= 1 and len(c["cues"]) == 7 and c["elev"] == c["elev"] for c in plan["cands"])
    check(S, "候補の値がそろっている", ok_c)
    gc = [c for c in plan["cands"] if not c.get("kept")]
    geos = sorted({f"{c.get('geo')}（{c.get('gh')}）" for c in gc})
    check(S, "候補に地質図の地質と硬さが入る", all(c.get("geo") and c.get("gh") in (0.2, 0.6, 1) and len(c.get("cr") or []) == 7 for c in gc)
          and not plan["info"].get("geoFail"), " / ".join(geos)[:160])
    town = [c for c in plan["cands"] if c["cues"][6] >= 0.3]
    nvis = sum(1 for c in plan["cands"] if c.get("svVis"))
    check(S, "街なかの斜面の候補が出る", len(town) >= 1 and all(c.get("sv") for c in town), f"街なか {len(town)} 件・道から見える {nvis} 件")
    newc = [c for c in plan["cands"] if not c.get("kept")]
    check(S, "ストリートビューで見られそうな所だけが候補", len(newc) > 0 and all(c.get("svVis") for c in newc) and "見られそうな所だけ" in pg.inner_text("#sum"), f"{nvis} / {len(newc)} 件")
    check(S, "海のない範囲で海の距離が空", all(c["seaD"] is None for c in plan["cands"]))
    time.sleep(2); pg.screenshot(path=os.path.join(OUT, "pc_01_search.png"))

    # 詳しい画面
    pg.click("#candList li[data-id] >> nth=0"); time.sleep(1.5)
    det = pg.inner_text("#candDetail")
    ge = pg.get_attribute("#candDetail a:has-text('Google Earth')", "href")
    check(S, "候補の詳しい画面", "この場所を選んだ理由" in det and "標高" in det, det.split("\n")[2] if "\n" in det else det[:60])
    check(S, "Google Earth のリンク", ge.startswith("https://earth.google.com/web/@") and ge.endswith("t,0r"), ge)
    sv = pg.locator("#candDetail a:has-text('ストリートビュー')")
    if sv.count():
        href = sv.get_attribute("href")
        check(S, "ストリートビューのリンク", "map_action=pano" in href and "viewpoint=" in href and "heading=" in href, href)
    gm = pg.get_attribute("#candDetail a:has-text('Google マップ')", "href")
    check(S, "Google マップの経路リンク", gm.startswith("https://www.google.com/maps/dir/?api=1&destination="), gm)
    pg.screenshot(path=os.path.join(OUT, "pc_02_detail.png"))
    first_id = plan["cands"][0]["id"]
    pg.click("#candStatus button[data-st=star]")
    pg.fill("#candNote", "試験のメモ"); time.sleep(0.8)
    saved = pg.evaluate("JSON.parse(localStorage.getItem('rotou.plan.v1')).cands[0]")
    check(S, "★とメモが保存される", saved["status"] == "star" and saved["note"] == "試験のメモ")
    check(S, "マーカーに★の印", "st-star" in pg.get_attribute(f".mk.sel", "class"))
    pg.click("#candJudge button[data-jd=rock]"); time.sleep(0.4)
    pg.click("#candJudge button[data-jd=concrete]"); time.sleep(0.6)
    labs = pg.evaluate("[...window.__rotou.labels.values()].filter(l => !l.del)")
    det2 = pg.inner_text("#candDetail")
    check(S, "ストリートビューの判定を残す（押し直すと書きかえ）", len(labs) == 1 and labs[0]["sv"] == "concrete" and len(labs[0]["f"]["c"]) == 7 and "地質図" in det2,
          f"{[l['sv'] for l in labs]}・硬さ {labs[0]['f'].get('h') if labs else ''}")

    # 立体
    pg.click("#candDetail button[data-act='3d']"); time.sleep(4)
    st = pg.evaluate("[!!window.__rotou.map.getTerrain(), window.__rotou.map.getPitch()]")
    check(S, "アプリの中で立体に", st[0] and st[1] > 50, f"pitch {st[1]:.0f}")
    pg.screenshot(path=os.path.join(OUT, "pc_03_3d.png"))
    pg.click("#fab3D"); time.sleep(1.5)
    check(S, "立体をやめる", not pg.evaluate("!!window.__rotou.map.getTerrain()"))

    # 重みを変えて計算し直す（道路 0）
    pg.click("#candDetail button[data-act='back']")
    pg.click("#opts summary")
    pg.evaluate("() => { const el = document.querySelector('#w_road'); el.value = 0; el.dispatchEvent(new Event('input')); }")
    t0 = time.time(); pg.click("#btnRescore")
    pg.wait_for_function(f"window.__rotou.plan.made !== {plan['made']}", timeout=60000); sec = time.time() - t0
    p2 = pg.evaluate("window.__rotou.plan")
    road_max = max((c["cues"][2] for c in p2["cands"] if not c.get("kept")), default=-1)
    star = [c for c in p2["cands"] if c["id"] == first_id]
    check(S, "重みを変えて計算し直す（速い）", road_max == 0 and sec < 15, f"{sec:.1f} 秒・道路の手がかり最大 {road_max}")
    check(S, "★の候補を引きつぐ", len(star) == 1 and star[0]["status"] == "star" and star[0]["note"] == "試験のメモ")
    # 山の中の候補も出す設定
    pg.click("#btnResetW")
    pg.select_option("#o_sv", "first")
    m0 = pg.evaluate("window.__rotou.plan.made")
    pg.click("#btnRescore"); pg.wait_for_function(f"window.__rotou.plan.made !== {m0}", timeout=60000)
    p3 = pg.evaluate("window.__rotou.plan")
    nfree = sum(1 for c in p3["cands"] if not c.get("svVis") and not c.get("kept"))
    sumt = pg.inner_text("#sum")
    pg.click("#btnResetW")
    back = pg.evaluate("[document.querySelector('#o_sv').value, JSON.parse(localStorage.getItem('rotou.ui')||'{}').opt?.sv ?? null]")
    check(S, "設定で山の中の候補も出せる（はじめの値に戻せる）", nfree > 0 and "道から見える" in sumt and back[0] == "only", f"道から見えない候補 {nfree} 件・戻すと {back[0]}")
    pg.click("#btnRescore"); time.sleep(3)

    # 絞り込み
    pg.click("#candFilter [data-f=star]")
    check(S, "★だけ表示", pg.locator("#candList li[data-id]").count() == 1)
    pg.click("#candFilter [data-f=sv]")
    nv = pg.evaluate("window.__rotou.plan.cands.filter(c => c.svVis).length")
    check(S, "道から見える候補だけ表示", pg.locator("#candList li[data-id]").count() == nv and pg.locator("#candList .tag.sv").count() == nv, f"{nv} 件")
    pg.click("#candFilter [data-f=all]")

    # 重ねる地図
    pg.click("#tabs button[data-tab=layers]")
    pg.check("#ovRrim"); pg.uncheck("#ovHeat"); time.sleep(2)
    check(S, "赤色立体ふうを重ねる", pg.evaluate("window.__rotou.map.getLayoutProperty('rrim','visibility')") == "visible")
    pg.screenshot(path=os.path.join(OUT, "pc_04_rrim.png"))
    pg.uncheck("#ovRrim"); pg.check("#ovHeat"); pg.check("#ovGeo"); time.sleep(2)
    box = pg.locator("#map").bounding_box()
    pg.mouse.click(box["x"] + box["width"] * 0.45, box["y"] + box["height"] * 0.6)
    try:
        pg.wait_for_selector(".maplibregl-popup-content", timeout=15000)
        txt = pg.inner_text(".maplibregl-popup-content")
    except Exception:
        txt = ""
    check(S, "地質図をタップして説明", "シームレス" in txt, txt.replace("\n", " ")[:60])
    pg.screenshot(path=os.path.join(OUT, "pc_05_geo.png"))
    pg.uncheck("#ovGeo")
    pg.keyboard.press("Escape")

    # 記録：候補から
    pg.click("#tabs button[data-tab=find]")
    pg.click("#candList li[data-id] >> nth=1"); time.sleep(1)
    pg.click("#candDetail button[data-act='rec']"); time.sleep(1)
    check(S, "候補から記録を作る", pg.is_visible("#recEdit") and pg.input_value("#r_no") == "R1")
    pg.fill("#r_lith", "砂岩泥岩互層"); pg.fill("#r_sd", "N30E40SE"); pg.fill("#r_memo", "層理明瞭\n生痕化石あり")
    pg.click("#r_status button[data-v=covered]")
    pg.set_input_files("#r_pick", [photo, photo])
    # 写真は縮めてから保存するので、PC が混んでいると 2 秒では間に合わないことがある
    try: pg.wait_for_function("document.querySelectorAll('#r_photos img').length === 2", timeout=10000)
    except Exception: pass
    check(S, "写真を 2 枚つける", pg.locator("#r_photos img").count() == 2)
    pg.click("#r_photos button[data-del] >> nth=1"); time.sleep(0.8)
    check(S, "写真を 1 枚消す", pg.locator("#r_photos img").count() == 1)
    time.sleep(0.8)
    rec = pg.evaluate("window.__rotou.recs[0]")
    cand2 = pg.evaluate(f"window.__rotou.plan.cands.find(c => c.id === '{rec['candId']}')")
    check(S, "記録の中身", rec["lith"] == "砂岩泥岩互層" and rec["sd"] == "N30E40SE" and rec["status"] == "covered" and len(rec["photos"]) == 1)
    check(S, "記録の結果が候補にうつる", cand2 and cand2["status"] == "covered")
    lab = pg.evaluate(f"(() => {{ const c = window.__rotou.plan.cands.find(c => c.id === '{rec['candId']}'); return [...window.__rotou.labels.values()].filter(l => !l.del && Math.abs(l.lat - c.lat) < 1e-4 && Math.abs(l.lon - c.lon) < 1e-4).map(l => l.field); }})()")
    check(S, "現地の結果も判定に入る", lab == ["covered"], str(lab))
    pg.click("#r_status button[data-v=outcrop]"); time.sleep(0.5)
    pg.click("#btnRecBack")

    # 記録：GPS（現在地）
    pg.click("#btnRecHere")
    pg.wait_for_function("window.__rotou.recs.length === 2", timeout=30000); time.sleep(0.8)
    r2 = pg.evaluate("window.__rotou.recs[1]")
    check(S, "現在地で記録", abs(r2["lat"] - 35.499) < 1e-4 and abs(r2["lon"] - 133.053) < 1e-4 and r2["acc"] == 8, f"{r2['lat']},{r2['lon']} ±{r2['acc']}")
    pg.fill("#r_lith", "凝灰岩"); pg.fill("#r_sd", "N10W 20NE"); time.sleep(0.8)
    pg.click("#btnRecBack")
    # 案内（GPS）
    pg.click("#tabs button[data-tab=find]")
    pg.click("#candList li[data-id] >> nth=0"); time.sleep(1)
    pg.click("#candDetail button[data-act='nav']"); time.sleep(2)
    nav = pg.inner_text("#navText") if pg.is_visible("#navbar") else ""
    check(S, "候補まで案内", "まで" in nav, nav)
    pg.screenshot(path=os.path.join(OUT, "pc_06_nav.png"))

    # 再読み込みしても残る
    n_before = pg.evaluate("window.__rotou.plan.cands.length")
    pg.reload(); ready(pg); time.sleep(1)
    st = pg.evaluate("[window.__rotou.plan.cands.length, window.__rotou.recs.length, !!window.__rotou.map.getLayer('heat')]")
    check(S, "読み込み直しても候補・記録・色の地図が残る", st[0] == n_before and st[1] == 2 and st[2], f"{st}（前 {n_before} 件）")

    # 書き出し
    pg.click("#tabs button[data-tab=rec]")
    kmz = dl(pg, "#btnExpKMZ", "out.kmz")
    z = zipfile.ZipFile(kmz)
    names = z.namelist()
    kml = ET.fromstring(z.read("doc.kml"))
    ns = {"k": "http://www.opengis.net/kml/2.2"}
    pms = kml.findall(".//k:Placemark", ns)
    img_ref = [n for n in names if n.startswith("files/")]
    desc = "".join(d.text or "" for d in kml.findall(".//k:description", ns))
    check(S, "KMZ（Google Earth）", names[0] == "doc.kml" and len(img_ref) == 1 and len(pms) == st[0] + 2 and img_ref[0] in desc, f"{len(pms)} 地点・写真 {img_ref}")
    gj = json.load(open(dl(pg, "#btnExpRecGJ", "rec.geojson"), encoding="utf-8"))
    check(S, "記録の GeoJSON", gj["type"] == "FeatureCollection" and len(gj["features"]) == 2 and gj["features"][0]["properties"]["strike_dip"] == "N30E40SE")
    gm = json.load(open(dl(pg, "#btnExpGeomap", "geomap.json"), encoding="utf-8"))
    check(S, "地質図メーカー用", gm["v"] == 1 and len(gm["points"]) == 2 and gm["points"][0]["sd"] == "N30E40SE" and set(gm["points"][0]) == {"no", "lat", "lon", "sd", "lith", "memo", "mode"})
    csv = open(dl(pg, "#btnExpCSV", "rec.csv"), encoding="utf-8-sig").read().splitlines()
    check(S, "CSV", len(csv) >= 3 and csv[0].startswith("番号,結果,緯度") and csv[0].endswith(",場所"), csv[0])

    # 場所ごとに分ける
    try: pg.wait_for_function("window.__rotou.recs.length === 2 && window.__rotou.recs.every(r => r.place)", timeout=20000)
    except Exception: pass
    places = pg.evaluate("window.__rotou.recs.map(r => r.place || '')")
    check(S, "記録に場所が自動で入る（地理院の住所）", all(p.startswith("松江市") for p in places), " / ".join(places))
    lp = pg.evaluate("(async () => { const r = window.__rotou.recs[0]; delete r.place; await window.__rotou.fillPlaces(); return r.place || ''; })()")
    check(S, "1.5 までの記録（場所なし）にも場所が入る", lp.startswith("松江市"), lp)
    places = pg.evaluate("window.__rotou.recs.map(r => r.place)")
    first = pg.evaluate("document.querySelector('#recList li.grp').dataset.place")
    n0 = places.count(first)
    pg.locator("#recList li.grp").first.locator("[data-ren]").click()
    pg.wait_for_selector("#dlg[open] #dlgPlace"); pg.fill("#dlgPlace", "白鹿山ルート"); dlg_click(pg, "変える"); time.sleep(0.8)
    places2 = pg.evaluate("window.__rotou.recs.map(r => r.place)")
    check(S, "場所の名前をまとめて変える", n0 >= 1 and places2.count("白鹿山ルート") == n0, f"{first} → 白鹿山ルート（{n0} 件）")
    r2id = pg.evaluate("window.__rotou.recs[1].id")
    pg.click(f"#recList li[data-id='{r2id}']"); pg.wait_for_selector("#recEdit:not([hidden])")
    pg.fill("#r_place", "法吉の崖"); time.sleep(0.8); pg.click("#btnRecBack"); time.sleep(0.3)
    p1 = pg.evaluate("window.__rotou.recs[0].place")
    ngrp = pg.locator("#recList li.grp").count()
    pg.select_option("#recPlace", "p:" + p1); time.sleep(0.8)
    nli = pg.locator("#recList li[data-id]").count(); nmk = pg.locator(".mk-rec").count()
    fe = json.load(open(dl(pg, "#btnExpRecGJ", "rec_place.geojson"), encoding="utf-8"))["features"]
    note = pg.inner_text("#expNote")
    check(S, "場所を選ぶと、その場所の記録だけを地図と一覧に出して書き出す",
          ngrp == 2 and nli == 1 and nmk == 1 and len(fe) == 1 and fe[0]["properties"]["place"] == p1 and p1 in note,
          f"場所 {ngrp} つ・「{p1}」：一覧 {nli}・地図 {nmk}・GeoJSON {len(fe)}")
    pg.select_option("#recPlace", "*"); time.sleep(0.5)
    pg.screenshot(path=os.path.join(OUT, "pc_08_places.png"))
    nlab = pg.evaluate("window.__rotou.labels.size")
    bk = dl(pg, "#btnBackup", "backup.json")
    pg.click("#tabs button[data-tab=find]")
    ck = ET.parse(dl(pg, "#btnExpCandKML", "cand.kml")).getroot()
    check(S, "候補の KML", len(ck.findall(".//k:Placemark", ns)) == st[0])
    cg = json.load(open(dl(pg, "#btnExpCandGJ", "cand.geojson"), encoding="utf-8"))
    check(S, "候補の GeoJSON", len(cg["features"]) == st[0] and "reasons" in cg["features"][0]["properties"])

    # QR
    pg.click("#btnQR"); pg.wait_for_selector("#dlg[open] #qrBox svg", timeout=10000)
    check(S, "QR コード", pg.locator("#qrBox svg").count() == 1)
    pg.screenshot(path=os.path.join(OUT, "pc_07_qr.png"))
    dlg_click(pg, "閉じる")
    url = pg.evaluate("(async () => { const P = window.__rotou.plan; return location.origin + location.pathname + '#p=' + await window.__rotou.packPlan(P, P.cands.filter(c => c.status !== 'miss')); })()")
    check(S, "QR の中身の長さ", len(url) < 3000, f"{len(url)} 文字")
    rt = pg.evaluate("""(async (u) => { const P = window.__rotou.plan; const a = P.cands.filter(c => c.status !== 'miss');
      const b = (await window.__rotou.unpackPlan(u.split('#p=')[1])).cands;
      const ok = a.length === b.length && a.every((c, i) => c.svVis === b[i].svVis && (c.svD ?? -1) === (b[i].svD ?? -1)
        && (!c.sv || (Math.abs(c.sv.lat - b[i].sv.lat) < 2e-5 && Math.abs(c.sv.lon - b[i].sv.lon) < 2e-5)) && c.cues.length === b[i].cues.length);
      const okg = a.every((c, i) => (c.geo || '') === (b[i].geo || '') && (c.gh ?? null) === (b[i].gh ?? null) && (!c.cr || c.cr.every((v, j) => Math.abs(v - b[i].cr[j]) < 0.06)));
      return [ok && okg, a.filter(c => c.svVis).length, b.filter(c => c.svVis).length]; })""", url)
    check(S, "QR で「道から見える」も送れる", rt[0], f"{rt[1]} → {rt[2]} 件")

    # 判定から重みを計算する（硬い岩の弱い切土が岩、軟らかい地層の強い切土がコンクリート、という判定を作る）
    pg.click("#tabs button[data-tab=find]")
    if not pg.evaluate("document.querySelector('#opts').open"): pg.click("#opts summary")
    pg.evaluate("""(async () => { const R = window.__rotou; const L = [];
      for (let i = 0; i < 30; i++) { const pos = i < 10; const x = [0, 0, pos ? 0.5 + (i % 3) * 0.1 : 0.8 + (i % 3) * 0.1, 0, 0, 0, 0];
        L.push({ id: 'ltest' + i, lat: 35 + i * 0.01, lon: 132.5, at: 1, sv: pos ? 'rock' : (i % 2 ? 'concrete' : 'veg'), field: null, f: { c: x, h: pos ? 1 : 0.2, sl: 45, v: 1, g: '' }, ver: 'test' }); }
      R.mergeLabels(L); await R.saveLabels(); })()""")
    pg.wait_for_selector("#btnFit:not([disabled])", timeout=5000)
    pg.click("#btnFit"); pg.wait_for_selector("#btnFitUse", timeout=60000)
    a = [float(pg.inner_text(s)) for s in ("#fitA0", "#fitA1", "#fitCV")]
    g0 = pg.evaluate("window.__rotou.ui.opt.w.geo")
    pg.locator("#fitOut").scroll_into_view_if_needed(); pg.screenshot(path=os.path.join(OUT, "pc_09_fit.png"))
    pg.click("#btnFitUse"); time.sleep(1)
    g1 = pg.evaluate("window.__rotou.ui.opt.w.geo")
    check(S, "判定から重みを計算して使う", a[1] > a[0] and g1 > g0, f"AUC {a[0]} → {a[1]}（使わなかった判定で {a[2]}）・地質の重み {g0} → {g1}")
    csvl = open(dl(pg, "#btnLabelsCSV", "labels.csv"), encoding="utf-8-sig").read().splitlines()
    check(S, "判定の CSV", csvl[0].startswith("id,緯度,経度,ストリートビュー,現地") and len(csvl) >= 32, f"{len(csvl) - 1} 件・{csvl[0][:40]}")
    errs = errors_of(logs)
    check(S, "エラーなし", not errs, " / ".join(errs[:3]))
    ctx.close()

    # まるごと読み込み（別の端末のつもり）
    ctx2 = br.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True)
    p2g = ctx2.new_page()
    p2g.goto(base, **GO); ready(p2g)
    p2g.click("#tabs button[data-tab=rec]")
    p2g.set_input_files("#inBackup", bk)
    p2g.wait_for_function("window.__rotou.recs.length === 2", timeout=20000)
    try: dlg_click(p2g, "置きかえる")
    except Exception: pass
    time.sleep(1.5)
    s2 = p2g.evaluate("[window.__rotou.recs.length, window.__rotou.recs[0].photos.length, window.__rotou.plan ? window.__rotou.plan.cands.length : 0]")
    p2g.click("#recList li[data-id] >> nth=1"); time.sleep(1)
    s3 = p2g.evaluate("document.querySelector('#r_photos img') ? document.querySelector('#r_photos img').naturalWidth : 0")
    nl2 = p2g.evaluate("window.__rotou.labels.size")
    check("別の端末", "まるごと読み込みで判定も移る", nlab >= 1 and nl2 == nlab, f"{nlab} → {nl2} 件")
    check("別の端末", "まるごと読み込み（記録・写真・候補）", s2[0] == 2 and s2[1] == 1 and s2[2] == st[0] and s3 == 1600, f"{s2}・写真の幅 {s3}")
    ctx2.close()
    run_pc.qr_url = url


# ------------------------------------------------------------------ スマホ
def run_phone(br, base):
    S = "スマホ"
    ctx = br.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                         geolocation={"latitude": 35.4985, "longitude": 133.0470, "accuracy": 12}, permissions=["geolocation"])
    pg = ctx.new_page()
    logs = []
    pg.on("pageerror", lambda e: logs.append(f"PAGEERROR: {e}"))
    url = run_pc.qr_url.replace("index.html", "index.html")
    pg.goto(url, **GO); ready(pg); time.sleep(2)
    st = pg.evaluate("[window.__rotou.plan ? window.__rotou.plan.cands.length : 0, window.__rotou.plan ? window.__rotou.plan.cands.filter(c => c.status === 'star').length : 0, location.hash]")
    check(S, "QR のリンクで候補を受け取る", st[0] >= 10 and st[1] == 1 and st[2] == "", str(st))
    pg.screenshot(path=os.path.join(OUT, "phone_01_received.png"))
    pg.click("#btnRecalc")
    pg.wait_for_function("window.__rotou.plan && window.__rotou.plan.ctx", timeout=240000); time.sleep(2)
    st2 = pg.evaluate("[!!window.__rotou.map.getLayer('heat'), window.__rotou.plan.cands.filter(c => c.status === 'star').length]")
    check(S, "スマホで計算し直す（★は残る）", st2[0] and st2[1] == 1, str(st2))
    pg.screenshot(path=os.path.join(OUT, "phone_02_heat.png"))
    pg.click("#grip"); time.sleep(0.5)
    check(S, "パネルを広げる", pg.get_attribute("#panel", "data-sheet") == "full")
    pg.click("#candList li[data-id] >> nth=0"); time.sleep(1.5)
    pg.screenshot(path=os.path.join(OUT, "phone_03_detail.png"))
    pg.click("#candDetail button[data-act='nav']"); time.sleep(1.5)
    pg.click("#grip"); time.sleep(0.6)
    check(S, "案内の表示", pg.is_visible("#navbar"), pg.inner_text("#navText") if pg.is_visible("#navbar") else "")
    pg.screenshot(path=os.path.join(OUT, "phone_04_nav.png"))
    pg.click("#tabs button[data-tab=rec]"); time.sleep(0.4)
    pg.click("#btnRecHere")
    pg.wait_for_function("window.__rotou.recs.length === 1", timeout=30000); time.sleep(0.8)
    pg.screenshot(path=os.path.join(OUT, "phone_05_record.png"))
    check(S, "現在地で記録", pg.is_visible("#recEdit"))
    check(S, "エラーなし", not logs, " / ".join(logs[:3]))
    # 横はみ出しがない
    sw = pg.evaluate("[document.documentElement.scrollWidth, innerWidth]")
    check(S, "横にはみ出さない", sw[0] <= sw[1], str(sw))
    ctx.close()


# ------------------------------------------------------------------ クラウド（GitHub）
class FakeGitHub:
    """GitHub の API のうちアプリが使う所だけをまねる（本物のリポジトリは使わない）"""
    REPO = "me/rotou-records"
    TOKEN = "tok-good"

    def __init__(self):
        self.files = {"README.md": b"# rotou-records\n"}
        self.puts = 0

    @staticmethod
    def sha(b):
        return hashlib.sha1(b"blob %d\0" % len(b) + b).hexdigest()

    def count(self, prefix):
        return sum(1 for k in self.files if k.startswith(prefix))

    def records(self):
        return [json.loads(v) for k, v in self.files.items() if k.startswith("records/")]

    def handle(self, route):
        req = route.request
        h = {"access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, accept",
             "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS", "content-type": "application/json"}
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=h)
        out = lambda st, js: route.fulfill(status=st, headers=h, body=json.dumps(js))
        if req.headers.get("authorization", "") != "Bearer " + self.TOKEN:
            return out(401, {"message": "Bad credentials"})
        u = req.url.split("api.github.com", 1)[1].split("?")[0]
        pre = "/repos/" + self.REPO
        if not u.startswith(pre):
            return out(404, {"message": "Not Found"})
        u = u[len(pre):]
        if u == "" and req.method == "GET":
            return out(200, {"full_name": self.REPO, "private": True, "default_branch": "main", "permissions": {"push": True}})
        if u.startswith("/git/trees/"):
            return out(200, {"tree": [{"path": k, "type": "blob", "sha": self.sha(v)} for k, v in self.files.items()], "truncated": False})
        m = re.match(r"/git/blobs/(\w+)$", u)
        if m:
            for v in self.files.values():
                if self.sha(v) == m.group(1):
                    return out(200, {"content": base64.encodebytes(v).decode(), "encoding": "base64"})
            return out(404, {"message": "Not Found"})
        m = re.match(r"/contents/(.+)$", u)
        if m:
            path, body = m.group(1), json.loads(req.post_data or "{}")
            cur = self.files.get(path)
            if cur is not None and body.get("sha") != self.sha(cur):
                return out(409, {"message": "sha does not match"})
            if req.method == "PUT":
                if cur is None and body.get("sha"):
                    return out(422, {"message": "sha given for a new file"})
                b = base64.b64decode(body["content"]); self.files[path] = b; self.puts += 1
                return out(201 if cur is None else 200, {"content": {"path": path, "sha": self.sha(b)}})
            if req.method == "DELETE":
                if cur is None:
                    return out(404, {"message": "Not Found"})
                del self.files[path]
                return out(200, {"commit": {}})
        return out(404, {"message": "Not Found"})


def wait_until(pg, fn, timeout=20):
    """Python 側の条件を待つ。待つ間も GitHub のまね（route）が動くように wait_for_timeout で待つ"""
    t0 = time.time()
    while time.time() - t0 < timeout:
        if fn():
            return True
        pg.wait_for_timeout(200)
    return fn()


def run_sync(br, base, photo):
    S = "クラウド"
    # 本物の GitHub に、アプリと同じ形（Authorization つき）で問い合わせられるか（CORS）。トークンは送らない
    c0 = br.new_context(); p0 = c0.new_page(); p0.goto(base, **GO); ready(p0)
    st = p0.evaluate("""fetch('https://api.github.com/repos/z1170099-code/rotou-records', {cache: 'no-store',
        headers: {Authorization: 'Bearer not-a-token', Accept: 'application/vnd.github+json', 'Content-Type': 'application/json'}})
        .then(r => r.status).catch(e => 'ERR ' + e.message)""")
    check(S, "本物の GitHub の API に問い合わせられる（CORS）", st == 401, f"答え {st}（トークンなしなので 401 が正しい）")
    c0.close()

    gh = FakeGitHub()
    ca = br.new_context(viewport={"width": 1400, "height": 900}, accept_downloads=True)
    cb = br.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                        geolocation={"latitude": 35.4985, "longitude": 133.0470, "accuracy": 12}, permissions=["geolocation"])
    ca.route("https://api.github.com/**", gh.handle)
    cb.route("https://api.github.com/**", gh.handle)
    logs = []
    pa = ca.new_page(); pa.on("pageerror", lambda e: logs.append(f"PAGEERROR(PC): {e}"))
    pa.goto(f"{base}?at={HAKU[0]},{HAKU[1]},15", **GO); ready(pa)
    pa.click("#tabs button[data-tab=rec]")
    check(S, "つなぐ前は「この端末の中」と出る", "この端末の中" in pa.inner_text("#syncLine") and pa.is_visible("#btnSyncOn"))
    pa.locator("#btnSyncOn").scroll_into_view_if_needed(); pa.screenshot(path=os.path.join(OUT, "sync_00_setup.png"))
    # つなぐ前に書いた記録（写真つき）
    pa.click("#btnRecCenter"); pa.wait_for_selector("#recEdit:not([hidden])")
    pa.fill("#r_lith", "流紋岩"); pa.fill("#r_memo", "PC で書いた")
    pa.set_input_files("#r_pick", photo)
    pa.wait_for_function("document.querySelectorAll('#r_photos img').length === 1", timeout=15000)
    pa.wait_for_timeout(800); pa.click("#btnRecBack")
    # トークンがちがうと断る
    pa.fill("#s_repo", gh.REPO); pa.fill("#s_token", "tok-bad"); pa.click("#btnSyncOn")
    pa.wait_for_function("document.querySelector('#toast').textContent.includes('トークン')", timeout=10000)
    check(S, "トークンがちがうと断る", pa.evaluate("window.__rotou.sync.cfg") is None, pa.inner_text("#toast"))
    pa.fill("#s_token", gh.TOKEN); pa.click("#btnSyncOn")
    ok = wait_until(pa, lambda: gh.count("records/") == 1 and gh.count("photos/") == 1)
    pa.wait_for_timeout(500)
    rec0 = gh.records()[0] if gh.records() else {}
    check(S, "つなぐと、前からある記録と写真が送られる", ok and rec0.get("lith") == "流紋岩", f"記録 {gh.count('records/')}・写真 {gh.count('photos/')}")
    check(S, "つないだら「クラウドと同じ」", "クラウドと同じ" in pa.inner_text("#syncLine") and pa.is_visible("#btnSyncQR"), pa.inner_text("#syncLine"))
    check(S, "トークンの欄は空にする", pa.input_value("#s_token") == "")
    pa.screenshot(path=os.path.join(OUT, "sync_01_pc.png"))
    pa.click("#btnSyncQR")
    pa.wait_for_selector("#dlg[open] #qrBox svg", timeout=10000)
    check(S, "スマホをつなぐ QR", pa.locator("#qrBox svg").count() == 1)
    pa.screenshot(path=os.path.join(OUT, "sync_02_qr.png"))
    dlg_click(pa, "閉じる")

    # スマホ：QR のリンクを開くとつながり、PC の記録と写真が出る
    key = base64.urlsafe_b64encode(json.dumps({"r": gh.REPO, "t": gh.TOKEN}).encode()).decode().rstrip("=")
    pb = cb.new_page(); pb.on("pageerror", lambda e: logs.append(f"PAGEERROR(スマホ): {e}"))
    pb.goto(f"{base}#k={key}", **GO)
    dlg_click(pb, "つなぐ")
    ready(pb)
    pb.wait_for_function("window.__rotou.recs.length === 1", timeout=20000)
    pb.click("#recList li[data-id] >> nth=0")
    try: pb.wait_for_function("(() => { const i = document.querySelector('#r_photos img'); return i && i.naturalWidth > 0; })()", timeout=15000)
    except Exception: pass
    st = pb.evaluate("[location.hash, window.__rotou.recs[0].lith, (document.querySelector('#r_photos img') || {}).naturalWidth || 0]")
    check(S, "スマホは QR のリンクでつながり、PC の記録と写真が出る", st[0] == "" and st[1] == "流紋岩" and st[2] == 1600, str(st))
    ok = wait_until(pb, lambda: any((r.get("place") or "").startswith("松江市") for r in gh.records()))
    pl = [pb.evaluate("window.__rotou.recs[0].place || ''"), next((r.get("place") for r in gh.records() if r.get("lith") == "流紋岩"), "")]
    check(S, "場所もクラウドで届く", ok and pl[0] == pl[1] and pl[0].startswith("松江市"), str(pl))
    pb.fill("#r_memo", "スマホで直した"); pb.wait_for_timeout(600)
    pb.click("#btnRecBack")
    pb.click("#btnRecCenter"); pb.wait_for_selector("#recEdit:not([hidden])")
    no_b = pb.input_value("#r_no")
    pb.fill("#r_lith", "安山岩"); pb.wait_for_timeout(600); pb.click("#btnRecBack")
    ok = wait_until(pb, lambda: gh.count("records/") == 2 and any(r.get("memo") == "スマホで直した" for r in gh.records()))
    check(S, "スマホの記録は番号がつづく（R2）", no_b == "R2", no_b)
    pb.screenshot(path=os.path.join(OUT, "sync_03_phone.png"))

    # PC：ファイルで移さなくても、スマホの記録と直したところが出る
    pa.click("#btnSyncNow")
    pa.wait_for_function("window.__rotou.recs.length === 2", timeout=20000); pa.wait_for_timeout(300)
    st = pa.evaluate("[window.__rotou.recs.map(r => r.lith).join(','), window.__rotou.recs[0].memo, document.querySelectorAll('#recList li[data-id]').length, document.querySelectorAll('.mk-rec').length]")
    pa.evaluate("window.__rotou.setLabel({lat: 35.4991, lon: 133.0531, slope: 50}, {sv: 'rock'})")
    ok_l = wait_until(pa, lambda: "labels.json" in gh.files)
    pb.evaluate("window.__rotou.syncNow()")
    try: pb.wait_for_function("window.__rotou.labels.size === 1", timeout=20000)
    except Exception: pass
    lb = pb.evaluate("[...window.__rotou.labels.values()].map(l => l.sv)")
    check(S, "判定もクラウドで届く", ok_l and lb == ["rock"], str(lb))
    check(S, "スマホの記録が PC にそのまま出る", ok and st[0] == "流紋岩,安山岩" and st[1] == "スマホで直した" and st[2] == 2 and st[3] == 2, str(st))

    # 圏外で書いた記録は、電波が戻ったら送られる
    cb.set_offline(True); pb.wait_for_timeout(300)
    pb.click("#btnRecCenter"); pb.wait_for_selector("#recEdit:not([hidden])")
    pb.fill("#r_lith", "凝灰岩"); pb.wait_for_timeout(3500); pb.click("#btnRecBack")
    line = pb.inner_text("#syncLine")
    check(S, "圏外では「送っていない記録」と出る", "送っていない記録が 1 件" in line and gh.count("records/") == 2, line)
    cb.set_offline(False)
    ok = wait_until(pb, lambda: gh.count("records/") == 3)
    check(S, "電波が戻ると自動で送られる", ok, f"クラウドの記録 {gh.count('records/')} 件")

    # PC で消した記録は、スマホからも消える
    pa.click("#btnSyncNow"); pa.wait_for_function("window.__rotou.recs.length === 3", timeout=20000)
    pa.click("#recList li[data-id] >> nth=-1"); pa.wait_for_selector("#recEdit:not([hidden])")
    pa.click("#btnRecDel"); dlg_click(pa, "消す")
    ok = wait_until(pa, lambda: gh.count("records/") == 2 and gh.count("photos/") == 0)
    pb.evaluate("window.__rotou.syncNow()")
    pb.wait_for_function("window.__rotou.recs.length === 2", timeout=20000)
    check(S, "PC で消した記録はクラウドとスマホからも消える", ok and pb.evaluate("window.__rotou.recs.every(r => r.lith !== '流紋岩')"), f"クラウド {gh.count('records/')} 件・写真 {gh.count('photos/')} 枚")

    # 全部を地図で見る
    pa.click("#btnRecFit"); pa.wait_for_timeout(1500)
    inb = pa.evaluate("(() => { const b = window.__rotou.map.getBounds(); return window.__rotou.recs.every(r => b.contains([r.lon, r.lat])); })()")
    check(S, "全部を地図で見る", inb)
    pa.screenshot(path=os.path.join(OUT, "sync_04_fit.png"))

    # 同じ中身は送り直さない
    n_put = gh.puts
    pa.click("#btnSyncNow"); pa.wait_for_timeout(1500)
    check(S, "同じ中身は送り直さない", gh.puts == n_put, f"PUT {gh.puts - n_put} 回")

    # 接続を切っても記録は残る
    pa.click("#btnSyncOff"); dlg_click(pa, "切る"); pa.wait_for_timeout(300)
    st = pa.evaluate("[window.__rotou.sync.cfg, localStorage.getItem('rotou.sync'), window.__rotou.recs.length]")
    check(S, "接続を切っても記録は残る", st[0] is None and st[1] is None and st[2] == 2, str(st))
    # 切っている間にスマホで消した記録は、つなぎ直しても生き返らない。壊れたファイルがあっても止まらない
    gh.files["records/bad.json"] = b"{broken"
    pb.click("#recList li[data-id]:has-text('安山岩')"); pb.wait_for_selector("#recEdit:not([hidden])")
    pb.click("#btnRecDel"); dlg_click(pb, "消す")
    wait_until(pb, lambda: gh.count("records/") == 2)
    pa.fill("#s_repo", gh.REPO); pa.fill("#s_token", gh.TOKEN); pa.click("#btnSyncOn")
    pa.wait_for_function("window.__rotou.sync.cfg && !window.__rotou.sync.busy && window.__rotou.recs.length === 1", timeout=20000)
    pa.wait_for_timeout(3500)
    st = pa.evaluate("[window.__rotou.recs.map(r => r.lith).join(','), window.__rotou.sync.err, document.querySelector('#syncLine').textContent]")
    check(S, "つなぎ直しても、ほかの端末で消した記録は戻らない", st[0] == "凝灰岩" and st[1] == "" and gh.count("records/") == 2, str(st))
    sw = pb.evaluate("[document.documentElement.scrollWidth, innerWidth]")
    check(S, "スマホで横にはみ出さない", sw[0] <= sw[1], str(sw))
    check(S, "エラーなし", not logs, " / ".join(logs[:3]))
    ca.close(); cb.close()


# ------------------------------------------------------------------ 圏外
def run_offline(br, base):
    S = "圏外"
    ctx = br.new_context(viewport={"width": 1200, "height": 800})
    pg = ctx.new_page()
    pg.goto(f"{base}?at={HAKU[0]},{HAKU[1]},16", **GO); ready(pg)
    pg.evaluate("navigator.serviceWorker.ready.then(() => true)")
    time.sleep(1)
    if not pg.evaluate("!!navigator.serviceWorker.controller"):
        pg.reload(); ready(pg)
    check(S, "Service Worker が動く", pg.evaluate("!!navigator.serviceWorker.controller"))
    pg.click("#tabs button[data-tab=layers]")
    pg.click("#btnOffSave")
    pg.wait_for_selector("#dlg[open]"); body = pg.inner_text("#dlgBody")
    dlg_click(pg, "保存する")
    pg.wait_for_function("document.querySelector('#offInfo').textContent.includes('保存しました')", timeout=180000)
    check(S, "この範囲を保存", True, body.strip()[:40] + " → " + pg.inner_text("#offInfo")[:60])
    ctx.set_offline(True)
    pg.reload(); ready(pg); time.sleep(4)
    loaded = pg.evaluate("window.__rotou.map.areTilesLoaded()")
    pg.screenshot(path=os.path.join(OUT, "offline_01.png"))
    # 地図の真ん中あたりが白（何も描けていない）でないか
    im = Image.open(os.path.join(OUT, "offline_01.png")).convert("L")
    w, h = im.size
    crop = im.crop((int(w * 0.5), int(h * 0.3), int(w * 0.9), int(h * 0.7)))
    var = sum((v - sum(crop.getdata()) / (crop.width * crop.height)) ** 2 for v in list(crop.getdata())[::50]) / len(list(crop.getdata())[::50])
    check(S, "電波なしで開いて地図が出る", var > 50, f"tilesLoaded={loaded}・画素のばらつき {var:.0f}")
    ctx.close()


# ------------------------------------------------------------------ 地質図メーカーで開く
def run_geomap(br):
    S = "地質図メーカー"
    if not os.path.exists(GEOMAP):
        check(S, "地質図メーカーが見つからない", False, GEOMAP); return
    ctx = br.new_context(viewport={"width": 1300, "height": 850})
    pg = ctx.new_page()
    import pathlib
    # 地図タイルを読み終わるまで待つと、PC が混んでいるとき 30 秒をこえるので、画面の部品がそろった所で進む
    pg.goto(pathlib.Path(GEOMAP).as_uri(), wait_until="domcontentloaded", timeout=60000)
    pg.wait_for_function("typeof state !== 'undefined' && !!document.querySelector('#fileIn')", timeout=60000); time.sleep(1)
    pg.set_input_files("#fileIn", os.path.join(OUT, "geomap.json")); time.sleep(2)
    n = pg.evaluate("state.points.length")
    sd = pg.evaluate("state.points.map(p => p.sd)")
    check(S, "書き出した記録を読み込める", n == 2 and "N30E40SE" in sd, str(sd))
    pg.screenshot(path=os.path.join(OUT, "geomap_01.png"))
    ctx.close()


if __name__ == "__main__":
    main()
