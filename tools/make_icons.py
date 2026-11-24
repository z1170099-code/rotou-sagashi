# -*- coding: utf-8 -*-
"""アプリのアイコン（崖の地層と虫めがね）を作る。 python tools/make_icons.py"""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def draw(size):
    S = 4 * size  # 大きく描いて縮める（ふちをなめらかに）
    im = Image.new("RGB", (S, S), (31, 92, 69))
    d = ImageDraw.Draw(im)
    u = S / 100
    # 崖：傾いた地層の帯
    cols = [(214, 178, 120), (176, 120, 72), (232, 214, 170), (150, 98, 60), (205, 160, 104)]
    for i, c in enumerate(cols):
        y0 = 30 + i * 11
        d.polygon([(10 * u, (y0 + 6) * u), (70 * u, (y0 - 6) * u), (70 * u, (y0 + 5) * u), (10 * u, (y0 + 17) * u)], fill=c)
    # 崖の左側を斜めに切る（崖の面）
    d.polygon([(0, 0), (34 * u, 0), (22 * u, 100 * u), (0, 100 * u)], fill=(31, 92, 69))
    d.polygon([(70 * u, 0), (100 * u, 0), (100 * u, 100 * u), (70 * u, 100 * u)], fill=(31, 92, 69))
    d.rectangle([0, 86 * u, S, S], fill=(31, 92, 69))
    # 虫めがね
    cx, cy, r = 66 * u, 60 * u, 17 * u
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(255, 255, 255), width=int(5 * u))
    d.line([(cx + r * 0.72, cy + r * 0.72), (cx + r * 1.65, cy + r * 1.65)], fill=(255, 255, 255), width=int(7 * u))
    return im.resize((size, size), Image.LANCZOS)


for s in (192, 512):
    draw(s).save(os.path.join(ROOT, f"icon-{s}.png"))
    print("icon", s)
