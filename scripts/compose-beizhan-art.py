#!/usr/bin/env python3
"""
Compose the 深圳北站线 art: recoloured/cut existing illustrations plus drawn station buildings in the
same ink-outline style. Writes art-raw/*.png; run `npm run assets` afterwards.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "art-raw"
spec = importlib.util.spec_from_file_location("lz", ROOT / "scripts/compose-lingzhi-art.py")
lz = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lz)
INK = (34, 38, 46)
S = 3  # supersampling


class Pen:
    """Draws flat shapes with ink outlines on a supersampled strip that wraps horizontally."""

    def __init__(self, w: int, h: int, bg: tuple[int, int, int]):
        self.im = Image.new("RGB", (w * S, h * S), bg)
        self.d = ImageDraw.Draw(self.im)

    def poly(self, pts, fill, line=2.4):
        p = [(x * S, y * S) for x, y in pts]
        self.d.polygon(p, fill=fill)
        if line:
            self.d.line(p + [p[0], p[1]], fill=INK, width=round(line * S), joint="curve")

    def rect(self, x0, y0, x1, y1, fill, line=2.4):
        self.poly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], fill, line)

    def seg(self, x0, y0, x1, y1, fill=INK, w=2.0):
        self.d.line([(x0 * S, y0 * S), (x1 * S, y1 * S)], fill=fill, width=round(w * S))

    def done(self) -> Image.Image:
        return self.im.resize((self.im.width // S, self.im.height // S), Image.Resampling.LANCZOS)


def glass(p: Pen, x0, y0, x1, y1, cols, tone=(176, 208, 222)):
    p.rect(x0, y0, x1, y1, tone)
    step = (x1 - x0) / cols
    for i in range(cols):
        a = x0 + i * step
        p.poly([(a + step * .15, y1 - 2), (a + step * .5, y0 + 2), (a + step * .72, y0 + 2), (a + step * .37, y1 - 2)], tuple(min(255, c + 20) for c in tone), 0)
        p.seg(a, y0, a, y1, w=1.8)


def bus_stop() -> None:
    a = lz.bg("bg_seg2_sidewalk")
    top = Image.fromarray(a[:194])
    im = Image.new("RGB", (1280, 194))
    im.paste(top)
    p = Pen(1280, 194, (0, 0, 0))
    p.im.paste(top.resize((1280 * S, 194 * S), Image.Resampling.LANCZOS))
    p.d = ImageDraw.Draw(p.im)
    for x, c in [(70, (226, 92, 72)), (500, (56, 140, 170)), (930, (88, 158, 108))]:
        glass(p, x + 14, 100, x + 286, 168, 4, (196, 222, 230))
        ad = (x + 206, 104, x + 278, 164)
        p.rect(*ad, c)
        p.d.ellipse([(ad[0] + 18) * S, 116 * S, (ad[0] + 54) * S, 152 * S], fill=(250, 238, 210), outline=INK, width=6)
        for bx in (x + 14, x + 286):
            p.rect(bx - 4, 92, bx + 4, 184, (110, 122, 134))
        p.poly([(x - 8, 78), (x + 308, 78), (x + 296, 98), (x + 4, 98)], c)
        p.rect(x + 40, 152, x + 180, 160, (196, 150, 96))
        for bx in (x + 56, x + 164):
            p.seg(bx, 160, bx, 182, w=4)
        # Round stop sign without any text: just a little bus
        sx = x + 340
        p.rect(sx - 3, 104, sx + 3, 186, (110, 122, 134))
        p.d.ellipse([(sx - 25) * S, 66 * S, (sx + 25) * S, 116 * S], fill=(46, 112, 190), outline=INK, width=8)
        p.rect(sx - 14, 80, sx + 14, 99, (250, 250, 250), 1.6)
        p.rect(sx - 11, 83, sx + 11, 90, (120, 170, 210), 0)
        for wx in (sx - 8, sx + 8):
            p.d.ellipse([(wx - 3.5) * S, 96 * S, (wx + 3.5) * S, 103 * S], fill=INK)
    a[:194] = np.array(p.done())
    Image.fromarray(a).save(RAW / "bg_bz_2_busstop.png")


def station_front(gates: bool) -> Image.Image:
    p = Pen(1280, 270, (206, 226, 236))
    # Sweeping white roof over a glass hall; everything repeats every 320 px, so the strip tiles
    for i in range(-1, 5):
        x = i * 320
        glass(p, x, 118, x + 320, 236 if gates else 250, 8, (164, 198, 214))
    for i in range(-1, 5):
        x = i * 320
        curve = [(x + t * 16, 112 - 34 * np.sin(np.pi * t / 20)) for t in range(21)]
        p.poly(curve + [(x + 320, 128), (x, 128)], (240, 243, 244))
        p.seg(x + 6, 121, x + 314, 121, (168, 178, 188), 3)
        p.poly([(x - 13, 128), (x + 13, 128), (x + 8, 262), (x - 8, 262)], (222, 227, 230))
    p.rect(-20, 252, 1300, 274, (196, 198, 196))
    if gates:
        for i in range(16):
            x = i * 80 + 18
            p.rect(x, 206, x + 24, 256, (92, 108, 126))
            p.rect(x + 3, 211, x + 21, 221, (92, 214, 142) if i % 4 else (236, 96, 84), 1.4)
            p.poly([(x + 24, 230), (x + 50, 226), (x + 50, 246), (x + 24, 248)], (240, 118, 66), 1.6)
    else:
        for i in range(4):
            x = i * 320 + 104
            p.rect(x, 170, x + 112, 252, (86, 104, 120))
            glass(p, x + 6, 176, x + 106, 252, 4, (206, 228, 236))
    return p.done()


def plaza_and_gate() -> None:
    floor = lz.bg("bg_seg5_subway")
    a = floor.copy()
    a[270:612] = lz.tint(a[270:612], (1.0, 0.965, 0.93))
    a[:270] = np.array(station_front(False))
    Image.fromarray(a).save(RAW / "bg_bz_3_plaza.png")
    b = floor.copy()
    b[270:612] = lz.tint(b[270:612], (0.93, 0.96, 1.0))
    b[:270] = np.array(station_front(True))
    b[634:] = lz.tint(np.full_like(b[634:], 210), (0.92, 0.95, 0.98))
    im = Image.fromarray(b)
    d = ImageDraw.Draw(im)
    for x in range(0, 1280, 80):
        d.line([(x + 40, 636), (x + 40, 676)], fill=(112, 122, 134), width=8)
        d.ellipse([x + 33, 630, x + 47, 642], fill=(226, 168, 60), outline=INK, width=2)
    for y in (650, 664):
        d.line([(0, y), (1280, y)], fill=(206, 84, 70), width=5)
    im.save(RAW / "bg_bz_5_gate.png")


def drop_off() -> None:
    a = lz.bg("bg_seg3_crosswalk")
    a[170:632] = lz.tint(a[170:632], (1.12, 1.12, 1.2))
    p = Pen(1280, 128, (188, 212, 224))
    for i in range(-1, 9):
        x = i * 160
        glass(p, x, 30, x + 160, 112, 4, (164, 198, 214))
    p.rect(-20, 8, 1300, 32, (238, 241, 242))
    for i in range(-1, 5):
        x = i * 320 + 60
        p.rect(x - 11, 30, x + 11, 122, (222, 227, 230))
        p.rect(x + 90, 62, x + 214, 96, (40, 112, 178))
        p.poly([(x + 112, 70), (x + 140, 70), (x + 140, 88), (x + 112, 88)], (250, 250, 250), 0)  # car boot icon
        p.poly([(x + 172, 90), (x + 160, 78), (x + 167, 78), (x + 167, 68), (x + 177, 68), (x + 177, 78), (x + 184, 78)], (250, 250, 250), 0)
    p.rect(-20, 112, 1300, 134, (200, 202, 200))
    a[:128] = np.array(p.done())
    Image.fromarray(a).save(RAW / "bg_bz_4_dropoff.png")


def tout() -> None:
    bike = lz.rehue(lz.cut("bike_sidewalk"), 168, 11, 14, 0.95, 1.0, 112, keep=(465, 325, 565, 405))
    bike = lz.rehue(bike, 98, 118, 150, 0.55, 1.05, 70)
    a = np.array(bike)
    a[:592, :285, 3] = 0  # phone sound waves
    bike = Image.fromarray(a)
    layer = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    layer.alpha_composite(bike)
    # A spare helmet on the back seat: "come on, hop on"
    helmet = lz.cut("item_helmet")
    helmet = helmet.crop(helmet.getbbox())
    helmet = helmet.resize((170, round(170 * helmet.height / helmet.width)), Image.Resampling.LANCZOS)
    layer.alpha_composite(helmet, (618, 575 - helmet.height))
    lz.save_sprite(layer, "bike_tout")


def luggage() -> None:
    s = 4
    im = Image.new("RGBA", (300 * s, 440 * s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    b = lambda *v: [k * s for k in v]
    ink = INK + (255,)
    d.rounded_rectangle(b(92, 12, 208, 150), 20 * s, outline=ink, width=26 * s)
    d.rounded_rectangle(b(100, 20, 200, 142), 14 * s, outline=(176, 184, 194, 255), width=10 * s)
    for x in (74, 226):
        d.ellipse(b(x - 26, 374, x + 26, 426), fill=(70, 72, 78, 255), outline=ink, width=10 * s)
    d.rounded_rectangle(b(24, 110, 276, 396), 40 * s, fill=(226, 74, 92, 255), outline=ink, width=13 * s)
    d.rounded_rectangle(b(44, 128, 92, 376), 20 * s, fill=(242, 118, 128, 255))
    for x in (122, 178, 232):
        d.line(b(x, 132, x, 376), fill=(170, 42, 64, 255), width=9 * s)
    d.rounded_rectangle(b(150, 206, 246, 276), 10 * s, fill=(250, 214, 96, 255), outline=ink, width=8 * s)
    d.ellipse(b(178, 222, 218, 260), fill=(250, 250, 244, 255), outline=ink, width=6 * s)
    im = im.resize((300, 440), Image.Resampling.LANCZOS)
    lz.save_sprite(im, "prop_luggage")


if __name__ == "__main__":
    bus_stop()
    plaza_and_gate()
    drop_off()
    tout()
    luggage()
