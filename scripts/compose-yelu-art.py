#!/usr/bin/env python3
"""
Compose the 下班夜路线 art from existing illustrations plus drawn night shop fronts and neon parts.
The darkness itself is drawn by the game (src/systems/Night.ts). Writes art-raw/*.png.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "art-raw"
spec = importlib.util.spec_from_file_location("dm", ROOT / "scripts/compose-dongmen-art.py")
dm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dm)
lz, Pen, S, INK, INKA = dm.lz, dm.Pen, dm.S, dm.INK, dm.INKA
NIGHT = (0.80, 0.86, 1.04)


def office() -> None:
    a = lz.bg("bg_kjy_1_apartment")
    a[262:] = lz.tint(a[262:], NIGHT)
    p = Pen(1280, 262, (36, 46, 78))
    lit, dim = (255, 226, 142), (58, 74, 112)
    for i in range(4):
        x = i * 320
        p.rect(x, -8, x + 320, 128, (62, 78, 116))
        for r in range(3):
            for c in range(8):
                on = (i * 7 + r * 5 + c * 3) % 11 in (0, 4)
                p.rect(x + 10 + c * 38, 4 + r * 40, x + 42 + c * 38, 34 + r * 40, lit if on else dim, 1.8)
                if on:
                    p.rect(x + 18 + c * 38, 22 + r * 40, x + 30 + c * 38, 34 + r * 40, (120, 92, 70), 1.2)
        # Lobby still lit
        p.rect(x, 126, x + 320, 142, (176, 186, 204))
        p.rect(x + 8, 142, x + 312, 254, (255, 238, 186))
        p.rect(x + 8, 142, x + 312, 158, (255, 250, 226), 0)
        for lx in (60, 160, 260):
            p.rect(x + lx - 18, 146, x + lx + 18, 153, (255, 255, 250), 1.4)
        p.rect(x + 34, 206, x + 104, 246, (168, 118, 82))
        p.rect(x + 28, 200, x + 110, 210, (206, 158, 112))
        p.rect(x + 232, 218, x + 264, 246, (222, 226, 230), 1.8)
        p.poly([(x + 248, 220), (x + 226, 190), (x + 240, 196), (x + 246, 176), (x + 254, 196), (x + 272, 186)], (74, 150, 96), 1.8)
        for gx in (8, 84, 212, 288):
            p.rect(x + gx, 142, x + gx + 6, 254, (112, 126, 150), 1.6)
        p.rect(x + 128, 160, x + 192, 254, (206, 226, 232))
        p.seg(x + 160, 160, x + 160, 254, w=3)
        for hx in (152, 168):
            p.seg(x + hx, 200, x + hx, 222, (90, 98, 110), 4)
    p.rect(-20, 250, 1300, 270, (150, 158, 176))
    a[:262] = np.array(p.done())
    a[262:268] = (150, 158, 176)
    Image.fromarray(a).save(RAW / "bg_yl_1_office.png")


def bbq() -> None:
    a = lz.bg("bg_kjy_2_breakfast")
    a[:196] = lz.tint(a[:196], (0.86, 0.72, 0.70))
    a[196:] = lz.tint(a[196:], NIGHT)
    p = Pen(1280, 200, (0, 0, 0))
    p.im.paste(Image.fromarray(a[:200]).resize((1280 * S, 200 * S), Image.Resampling.LANCZOS))
    p.d = ImageDraw.Draw(p.im)
    for i in range(4):
        x = i * 320
        # Bulbs on a wire
        pts = [(x + t * 16, 58 + 20 * np.sin(np.pi * t / 20)) for t in range(21)]
        for u, v in zip(pts, pts[1:]):
            p.seg(*u, *v, w=2.6)
        for t in range(2, 20, 4):
            bx, by = pts[t]
            p.d.ellipse([(bx - 7) * S, (by + 2) * S, (bx + 7) * S, (by + 18) * S], fill=(255, 232, 140), outline=INK, width=5)
        # Charcoal grill with skewers
        gx = x + 78
        for lx in (gx + 14, gx + 150):
            p.seg(lx, 176, lx, 198, w=6)
        p.rect(gx, 154, gx + 164, 180, (64, 66, 74))
        p.rect(gx + 6, 160, gx + 158, 168, (246, 112, 46), 1.4)
        for q in range(7):
            sx = gx + 14 + q * 21
            p.seg(sx, 138, sx, 176, (196, 158, 106), 3)
            for k in range(3):
                p.rect(sx - 5, 141 + k * 8, sx + 5, 148 + k * 8, (150, 72, 44) if k != 1 else (86, 150, 74), 1.2)
        # Beer crate
        p.rect(gx + 196, 162, gx + 236, 194, (214, 66, 56))
        for q in range(3):
            p.rect(gx + 200 + q * 12, 148, gx + 208 + q * 12, 166, (64, 132, 84), 1.4)
    a[:200] = np.array(p.done())
    Image.fromarray(a).save(RAW / "bg_yl_2_bbq.png")


def dark_walk() -> None:
    a = lz.bg("bg_seg2_sidewalk")
    a[:192] = lz.tint(a[:192], (0.50, 0.62, 0.86))
    a[192:] = lz.tint(a[192:], (0.76, 0.84, 1.04))
    Image.fromarray(a).save(RAW / "bg_yl_3_darkwalk.png")


def unlit() -> None:
    bike = lz.rehue(lz.cut("bike_normal"), 168, 11, 118, 0.45, 0.42, 112, keep=(465, 300, 620, 420))
    bike = lz.rehue(bike, 98, 118, 118, 0.55, 0.62, 70)
    lz.save_sprite(bike, "bike_unlit")


def glow_line(layer: Image.Image, pts, color, width: int) -> None:
    halo = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    ImageDraw.Draw(halo).line(pts, fill=color + (150,), width=width * 3, joint="curve")
    # Keep the halo on the sprite itself so the white background can still be removed cleanly
    halo = halo.filter(ImageFilter.GaussianBlur(9))
    h = np.array(halo)
    h[:, :, 3] = np.minimum(h[:, :, 3], np.array(layer)[:, :, 3])
    layer.alpha_composite(Image.fromarray(h))
    d = ImageDraw.Draw(layer)
    d.line(pts, fill=INKA, width=width + 10, joint="curve")
    d.line(pts, fill=color + (255,), width=width, joint="curve")


def neon_king() -> None:
    bike = dm.largest_part(lz.cut("bike_dj"))[0]
    bike = lz.rehue(bike, 168, 14, 146, 0.95, 0.95, 125, keep=(470, 330, 590, 430))
    bike = lz.rehue(bike, 98, 118, 128, 1.0, 0.75, 70)
    ox, oy = 60, 230
    layer = Image.new("RGBA", (1190, 1250), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    # Speaker tower on the back seat
    for y, r in ((400, 92), (630, 112)):
        w = 250
        d.rounded_rectangle([750, y - 118, 750 + w, y + 112], 20, fill=(52, 48, 66, 255), outline=INKA, width=13)
        cx, cy = 750 + w // 2, y
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(30, 28, 38, 255), outline=(236, 72, 190, 255), width=13)
        d.ellipse([cx - r * .55, cy - r * .55, cx + r * .55, cy + r * .55], fill=(92, 88, 112, 255), outline=INKA, width=8)
        d.ellipse([cx - 20, cy - 20, cx + 20, cy + 20], fill=(60, 214, 236, 255))
    d.rectangle([766, 742, 986, 836], fill=(52, 48, 66, 255), outline=INKA, width=12)
    layer.alpha_composite(bike, (ox, oy))
    # Light bar over the rider, held by two posts
    d = ImageDraw.Draw(layer)
    d.line([(800, 300), (770, 220)], fill=INKA, width=24)
    d.rounded_rectangle([290, 166, 860, 230], 26, fill=(44, 42, 56, 255), outline=INKA, width=13)
    for i, c in enumerate([(60, 214, 236), (250, 204, 72), (236, 72, 190), (110, 226, 120), (60, 214, 236), (250, 204, 72)]):
        x = 326 + i * 86
        d.ellipse([x, 178, x + 52, 218], fill=c + (255,), outline=INKA, width=7)
    # Neon tubes along the body and under the footrest
    glow_line(layer, [(ox + 400, oy + 735), (ox + 455, oy + 815), (ox + 640, oy + 790)], (60, 226, 240), 13)
    glow_line(layer, [(ox + 600, oy + 690), (ox + 700, oy + 668), (ox + 770, oy + 640)], (250, 214, 80), 12)
    lz.save_sprite(layer, "bike_boss_neon")


if __name__ == "__main__":
    office()
    bbq()
    dark_walk()
    unlit()
    neon_king()
