#!/usr/bin/env python3
"""
Compose the 东门老街线 art: people cut out of the queue illustration, recoloured bikes with drawn props,
and drawn old-street shop fronts. Writes art-raw/*.png; run `npm run assets` afterwards.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "art-raw"
spec = importlib.util.spec_from_file_location("bz", ROOT / "scripts/compose-beizhan-art.py")
bz = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bz)
lz, Pen, S = bz.lz, bz.Pen, bz.S
INK = bz.INK
INKA = INK + (255,)


def largest_part(im: Image.Image, count: int = 1) -> list[Image.Image]:
    a = np.array(im)
    n, lab, stats, _ = cv2.connectedComponentsWithStats((a[:, :, 3] > 60).astype(np.uint8), connectivity=8)
    order = sorted(range(1, n), key=lambda i: -stats[i, cv2.CC_STAT_AREA])[:count]
    out = []
    for i in order:
        b = a.copy()
        near = cv2.dilate((lab == i).astype(np.uint8), np.ones((5, 5), np.uint8))
        b[near == 0, 3] = 0
        out.append((stats[i, 0], Image.fromarray(b)))
    return [im for _, im in sorted(out, key=lambda t: t[0])]


def walkers() -> None:
    src = Image.open(RAW / "obstacle_queue.png").convert("RGB")
    cut = lz.pa.remove_white_background(src)
    people = largest_part(cut, 5)
    k = 2
    for im, key, kind in zip(people[:3], ("npc_walker_a", "npc_walker_b", "npc_walker_c"), ("hat", "hair", "bun")):
        box = im.getbbox()
        im = im.crop(box)
        w, h = im.size
        pad = 46
        big = Image.new("RGBA", ((w + pad * 2) * k, (h + pad * 2) * k), (0, 0, 0, 0))
        big.alpha_composite(im.resize((w * k, h * k), Image.Resampling.LANCZOS), (pad * k, pad * k))
        a = np.array(im)[:, :, 3] > 100
        # Head: the widest run of the top part
        rows = [np.flatnonzero(r) for r in a[: h // 3]]
        r0 = max(rows, key=lambda r: (r[-1] - r[0]) if len(r) else 0)
        cx, rad = (r0[0] + r0[-1]) / 2 + pad, (r0[-1] - r0[0]) / 2
        cy = pad + rad
        d = ImageDraw.Draw(big)
        e = lambda x0, y0, x1, y1: [x0 * k, y0 * k, x1 * k, y1 * k]
        if kind == "hat":
            d.chord(e(cx - rad * .82, cy - rad * 1.42, cx + rad * .82, cy + rad * .1), 180, 360, fill=(246, 222, 160, 255), outline=INKA, width=4 * k)
            d.rectangle(e(cx - rad * .8, cy - rad * .78, cx + rad * .8, cy - rad * .6), fill=(214, 84, 92, 255))
            d.ellipse(e(cx - rad * 1.32, cy - rad * .74, cx + rad * 1.32, cy - rad * .4), fill=(240, 212, 146, 255), outline=INKA, width=4 * k)
        else:
            c = (58, 48, 50, 255) if kind == "hair" else (112, 66, 44, 255)
            if kind == "bun":
                d.ellipse(e(cx - rad * .1, cy - rad * 1.42, cx + rad * .62, cy - rad * .76), fill=c, outline=INKA, width=4 * k)
            d.chord(e(cx - rad * 1.03, cy - rad * 1.06, cx + rad * 1.03, cy + rad * .98), 196, 350, fill=c, outline=INKA, width=4 * k)
        lz.save_sprite(big.resize((big.width // k, big.height // k), Image.Resampling.LANCZOS), key)


def weaver() -> None:
    bike = lz.rehue(lz.cut("bike_normal"), 168, 11, 25, 0.95, 1.05, 112, keep=(465, 300, 620, 420))
    bike = lz.rehue(bike, 98, 118, 78, 0.8, 1.05, 70)
    layer = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    # A steaming soup pot tied on the back rack
    for i, x in enumerate((690, 745, 800)):
        pts = [(x + 14 * np.sin(t / 3.0 + i), 420 - t * 7) for t in range(16)]
        d.line(pts, fill=(170, 182, 192, 255), width=11, joint="curve")
    d.rounded_rectangle([632, 455, 858, 612], 26, fill=(196, 206, 214, 255), outline=INKA, width=11)
    d.rectangle([650, 480, 680, 596], fill=(228, 234, 238, 255))
    d.rounded_rectangle([616, 432, 874, 470], 16, fill=(168, 180, 190, 255), outline=INKA, width=11)
    d.rounded_rectangle([722, 408, 768, 436], 8, fill=(90, 98, 108, 255), outline=INKA, width=8)
    d.line([(640, 530), (850, 530)], fill=(196, 62, 58, 255), width=20)
    layer.alpha_composite(bike)
    lz.save_sprite(layer, "bike_weaver")


def horn_king() -> None:
    bike = largest_part(lz.cut("bike_dj"))[0]
    bike = lz.rehue(bike, 168, 14, 24, 0.95, 1.06, 125, keep=(470, 330, 590, 430))
    bike = lz.rehue(bike, 98, 118, 176, 0.95, 1.1, 70)
    ox, oy = 90, 60
    layer = Image.new("RGBA", (1160, 1090), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    # Sale banner on a pole; its two characters are drawn by the game so they never appear mirrored
    d.line([(868, 660), (868, 40)], fill=INKA, width=26)
    d.line([(868, 660), (868, 40)], fill=(176, 132, 84, 255), width=12)
    d.polygon([(868, 60), (1136, 84), (1120, 226), (1140, 372), (868, 352)], fill=(222, 48, 48, 255))
    d.line([(868, 60), (1136, 84), (1120, 226), (1140, 372), (868, 352), (868, 60)], fill=INKA, width=12, joint="curve")
    d.line([(886, 86), (1108, 106), (1096, 226), (1112, 344), (886, 328), (886, 86)], fill=(252, 214, 84, 255), width=8, joint="curve")
    layer.alpha_composite(bike, (ox, oy))
    d = ImageDraw.Draw(layer)
    # The giant loudspeaker strapped on top of the speaker box
    d.line([(360, 520), (392, 440)], fill=INKA, width=40)
    d.rounded_rectangle([318, 340, 420, 470], 22, fill=(74, 82, 94, 255), outline=INKA, width=11)
    cone = [(112, 208), (338, 352), (338, 458), (112, 566)]
    d.polygon(cone, fill=(236, 78, 58, 255))
    d.polygon([(112, 440), (338, 420), (338, 458), (112, 566)], fill=(190, 50, 44, 255))
    d.line(cone + [cone[0]], fill=INKA, width=12, joint="curve")
    d.ellipse([44, 200, 180, 574], fill=(250, 244, 226, 255), outline=INKA, width=13)
    d.ellipse([72, 262, 152, 512], fill=(78, 70, 74, 255), outline=INKA, width=8)
    d.ellipse([92, 334, 134, 440], fill=(250, 206, 78, 255), outline=INKA, width=7)
    for x, y, dx, dy in ((22, 214, -16, -34), (12, 390, -12, 0), (22, 566, -16, 34)):
        d.line([(x + 10, y), (x + dx + 6, y + dy)], fill=INKA, width=10)
    lz.save_sprite(layer, "bike_boss_horn")


def shop_row(entrance: bool) -> Image.Image:
    """Old-street arcade: upper floors with shutters over shops with blank signboards. Tiles every 1280 px."""
    p = Pen(1280, 270, (214, 226, 230))
    walls = [(236, 206, 164), (204, 222, 206), (240, 196, 176), (228, 218, 190), (190, 210, 224)]
    signs = [(216, 62, 56), (44, 126, 116), (238, 170, 54), (52, 104, 172), (206, 84, 128)]
    for i in range(5):
        x = i * 256
        w, c = walls[i], signs[i]
        p.rect(x, 14 + (i % 2) * 12, x + 256, 262, w)
        p.rect(x - 4, 8 + (i % 2) * 12, x + 260, 24 + (i % 2) * 12, tuple(v - 34 for v in w))
        for j in range(3):
            wx = x + 26 + j * 76
            p.rect(wx, 56, wx + 50, 112, (118, 152, 164))
            for s in range(2):
                p.rect(wx + s * 25, 56, wx + 25 + s * 25, 112, (86, 132, 118) if i % 2 else (142, 104, 78), 1.8)
                for l in range(5):
                    p.seg(wx + 4 + s * 25, 65 + l * 10, wx + 21 + s * 25, 65 + l * 10, (54, 82, 76) if i % 2 else (96, 68, 52), 1.6)
            p.rect(wx - 5, 112, wx + 55, 119, (240, 234, 218), 1.8)
        p.rect(x + 8, 124, x + 248, 164, c)
        p.rect(x + 16, 131, x + 240, 157, tuple(min(255, v + 34) for v in c), 0)
        p.rect(x + 14, 172, x + 242, 262, (92, 74, 66))
        p.rect(x + 14, 172, x + 242, 184, (252, 224, 150), 0)
        for r in range(2):
            y = 196 + r * 34
            for q in range(9):
                gx = x + 26 + q * 24
                col = [(230, 96, 92), (250, 200, 96), (108, 178, 160), (238, 234, 222), (120, 150, 206)][(q * 2 + r + i) % 5]
                if i % 2:
                    p.poly([(gx, y), (gx + 6, y - 4), (gx + 13, y - 4), (gx + 19, y), (gx + 16, y + 6), (gx + 16, y + 24), (gx + 3, y + 24), (gx + 3, y + 6)], col, 1.4)
                else:
                    p.rect(gx, y + 4, gx + 18, y + 24, col, 1.4)
            p.seg(x + 16, y + 26, x + 240, y + 26, (214, 178, 124), 4)
        # Striped awning
        for s in range(12):
            a = x + 6 + s * 20.5
            p.poly([(a + 4, 164), (a + 20, 164), (a + 20.5, 184), (a, 184)], c if s % 2 else (250, 244, 228), 1.4)
    p.rect(-20, 256, 1300, 274, (190, 184, 172))
    if entrance:
        # A street gate in front of the shops, once per tile
        for x in (470, 790):
            p.rect(x - 15, 60, x + 15, 262, (196, 62, 52))
            p.rect(x - 22, 240, x + 22, 266, (206, 200, 188))
        p.poly([(420, 66), (840, 66), (862, 40), (800, 30), (460, 30), (398, 40)], (52, 116, 104))
        p.poly([(520, 32), (740, 32), (762, 10), (498, 10)], (52, 116, 104))
        for t in range(16):
            p.seg(440 + t * 25, 34, 436 + t * 25.6, 64, (32, 78, 72), 2)
        p.rect(456, 66, 804, 106, (224, 176, 84))
        p.rect(540, 72, 720, 100, (150, 40, 40))
        for x in (506, 754):
            p.d.ellipse([(x - 17) * S, 112 * S, (x + 17) * S, 148 * S], fill=(232, 70, 54), outline=INK, width=7)
            p.seg(x, 148, x, 166, (240, 190, 76), 4)
            p.seg(x, 104, x, 112, w=3)
    else:
        # Lantern strings across the street
        for i in range(4):
            x = i * 320
            pts = [(x + t * 16, 22 + 26 * np.sin(np.pi * t / 20)) for t in range(21)]
            for a, b in zip(pts, pts[1:]):
                p.seg(*a, *b, w=2.6)
            for t in (4, 10, 16):
                lx, ly = pts[t]
                p.d.ellipse([(lx - 13) * S, (ly + 3) * S, (lx + 13) * S, (ly + 30) * S], fill=(232, 70, 54), outline=INK, width=6)
                p.seg(lx, ly + 30, lx, ly + 41, (240, 190, 76), 3)
    return p.done()


def street(entrance: bool, key: str, tone: tuple[float, float, float]) -> None:
    a = lz.bg("bg_seg5_subway")
    a[262:634] = lz.tint(a[262:634], tone)
    a[:270] = np.array(shop_row(entrance))
    a[268:275] = (190, 184, 172)  # hides the old kerb line
    # Stall roofs along the near side
    p = Pen(1280, 90, (0, 0, 0))
    p.im.paste(Image.fromarray(a[630:]).resize((1280 * S, 90 * S), Image.Resampling.LANCZOS))
    p.d = ImageDraw.Draw(p.im)
    cols = [(216, 62, 56), (44, 126, 116), (238, 170, 54), (52, 104, 172)]
    p.rect(-20, 18, 1300, 110, (150, 132, 112))
    for i in range(4):
        x = i * 320 + 20
        for s in range(10):
            q = x + s * 28
            p.poly([(q + 4, 22), (q + 30, 22), (q + 28, 66), (q, 66)], cols[i] if s % 2 else (250, 244, 228), 1.8)
            p.d.pieslice([q * S, 54 * S, (q + 28) * S, 80 * S], 0, 180, fill=cols[i] if s % 2 else (250, 244, 228), outline=INK, width=5)
    a[630:] = np.array(p.done())
    Image.fromarray(a).save(RAW / f"{key}.png")


def stalls() -> None:
    a = lz.bg("bg_seg4_huaqiangbei")
    hsv = cv2.cvtColor(a[:150], cv2.COLOR_RGB2HSV)
    strong = hsv[:, :, 1] > 90
    hsv[strong, 0] = (hsv[strong, 0].astype(int) + 168) % 180
    hsv[strong, 1] = (hsv[strong, 1] * 0.88).astype(np.uint8)
    a[:150] = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)
    a[262:612] = lz.tint(a[262:612], (1.12, 1.06, 1.0))
    im = Image.fromarray(a)
    big = im.crop((0, 0, 1280, 160)).resize((1280 * S, 160 * S), Image.Resampling.LANCZOS)
    d = ImageDraw.Draw(big)
    cols = [(232, 70, 54), (250, 204, 80), (74, 164, 146), (250, 244, 228)]
    for i in range(4):
        x = i * 320
        pts = [((x + t * 16) * S, (100 + 24 * np.sin(np.pi * t / 20)) * S) for t in range(21)]
        d.line(pts, fill=INK, width=6)
        for t in range(20):
            (ax, ay), (bx, by) = pts[t], pts[t + 1]
            d.polygon([(ax + 3, ay), (bx - 3, by), ((ax + bx) / 2, (ay + by) / 2 + 17 * S)], fill=cols[t % 4], outline=INK, width=4)
    im.paste(big.resize((1280, 160), Image.Resampling.LANCZOS), (0, 0))
    im.save(RAW / "bg_dm_3_stalls.png")


if __name__ == "__main__":
    walkers()
    weaver()
    horn_king()
    street(True, "bg_dm_1_entrance", (1.0, 0.97, 0.93))
    street(False, "bg_dm_2_oldstreet", (1.0, 0.94, 0.86))
    stalls()
