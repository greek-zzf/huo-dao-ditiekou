#!/usr/bin/env python3
"""
Draw the metro entrance at the end of every route: the entrance itself, its rolling shutter, a road-side
sign post and a traffic cone. All shapes are drawn here; the lettering is added by the game so that each
route can show its own station. Writes art-raw/*.png (needs `pip install cairocffi`).
"""
from __future__ import annotations

import math
from pathlib import Path

import cairocffi as cairo
import numpy as np
from PIL import Image

RAW = Path(__file__).resolve().parent.parent / "art-raw"
K = 3  # art pixels per game pixel
INK = (0.12, 0.13, 0.16)


def rgb(h: str):
    return tuple(int(h[i : i + 2], 16) / 255 for i in (0, 2, 4))


class Art:
    def __init__(self, w: int, h: int):
        self.w, self.h = w, h
        self.s = cairo.ImageSurface(cairo.FORMAT_ARGB32, w * K, h * K)
        self.c = cairo.Context(self.s)
        self.c.scale(K, K)
        self.c.set_line_join(cairo.LINE_JOIN_ROUND)
        self.c.set_line_cap(cairo.LINE_CAP_ROUND)

    def _paint(self, fill, line, ink=INK):
        c = self.c
        if fill is not None:
            if isinstance(fill, cairo.Pattern):
                c.set_source(fill)
            else:
                c.set_source_rgba(*(fill if len(fill) == 4 else (*fill, 1)))
            c.fill_preserve() if line else c.fill()
        if line:
            c.set_source_rgb(*ink)
            c.set_line_width(line)
            c.stroke()

    def poly(self, pts, fill, line=2.4):
        self.c.new_path()
        for p in pts:
            self.c.line_to(*p)
        self.c.close_path()
        self._paint(fill, line)

    def rect(self, x0, y0, x1, y1, fill, line=2.4, r=0.0):
        c = self.c
        c.new_path()
        if r:
            for cx, cy, a in ((x1 - r, y0 + r, -90), (x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180)):
                c.arc(cx, cy, r, math.radians(a), math.radians(a + 90))
            c.close_path()
        else:
            c.rectangle(x0, y0, x1 - x0, y1 - y0)
        self._paint(fill, line)

    def circle(self, x, y, r, fill, line=2.4):
        self.c.new_path()
        self.c.arc(x, y, r, 0, 2 * math.pi)
        self._paint(fill, line)

    def seg(self, x0, y0, x1, y1, w=2.0, col=INK):
        self.c.new_path()
        self.c.move_to(x0, y0)
        self.c.line_to(x1, y1)
        self.c.set_source_rgba(*(col if len(col) == 4 else (*col, 1)))
        self.c.set_line_width(w)
        self.c.stroke()

    def grad(self, y0, y1, a, b):
        g = cairo.LinearGradient(0, y0, 0, y1)
        g.add_color_stop_rgba(0, *a, 1)
        g.add_color_stop_rgba(1, *b, 1)
        return g

    def save(self, key: str) -> None:
        a = np.frombuffer(self.s.get_data(), np.uint8).reshape(self.h * K, self.w * K, 4).astype(np.float32)
        al = np.maximum(a[:, :, 3:4], 1)
        rgb_ = np.clip(a[:, :, 2::-1] * 255 / al, 0, 255)
        Image.fromarray(np.dstack([rgb_, a[:, :, 3]]).astype(np.uint8), "RGBA").save(RAW / f"{key}.png")


def train_icon(p: Art, x: float, y: float, r: float) -> None:
    """A little train seen from the front, in a white disc."""
    p.circle(x, y, r, (1, 1, 1), r * 0.11)
    u = r / 20
    blue = rgb("0f5fa8")
    p.rect(x - 9.5 * u, y - 12 * u, x + 9.5 * u, y + 8 * u, blue, 0, 5 * u)
    p.rect(x - 6.8 * u, y - 7.5 * u, x + 6.8 * u, y - 0.5 * u, (0.86, 0.95, 1), 0, 1.6 * u)
    p.rect(x - 3 * u, y - 10.6 * u, x + 3 * u, y - 9 * u, (1, 0.86, 0.3), 0, 0.7 * u)
    for sx in (-1, 1):
        p.circle(x + sx * 5.4 * u, y + 4 * u, 1.7 * u, (1, 0.86, 0.3), 0)
        p.seg(x + sx * 5 * u, y + 9.5 * u, x + sx * 8.5 * u, y + 14 * u, 2.2 * u, blue)
    p.seg(x - 6.4 * u, y + 11.4 * u, x + 6.4 * u, y + 11.4 * u, 1.8 * u, blue)


# Entrance geometry, shared with src/systems/MetroEntrance.ts (game px, origin top-left)
W, H = 250, 336
BASE = 318
MOUTH = (46, 134, 204, 300)  # x0, y0, x1, y1


def entrance() -> None:
    p = Art(W, H)
    x0, y0, x1, y1 = MOUTH
    concrete, concrete_d = rgb("cfc8b8"), rgb("a89f8d")
    steel, steel_d = rgb("8fa3b3"), rgb("5f7384")
    # Glass roof seen from slightly above, sloping backwards
    p.poly([(30, 14), (220, 14), (244, 62), (6, 62)], rgb("bfe0ea"))
    for t in (0.2, 0.4, 0.6, 0.8):
        p.seg(30 + 190 * t, 14, 6 + 238 * t, 62, 2, steel_d)
    for t in (0.1, 0.5):
        p.poly([(30 + 190 * t + 6, 17), (30 + 190 * t + 20, 17), (6 + 238 * t + 24, 59), (6 + 238 * t + 6, 59)], (1, 1, 1, 0.45), 0)
    p.rect(26, 8, 224, 17, steel)

    # --- inside -----------------------------------------------------------
    p.rect(x0, y0, x1, y1, p.grad(y0, y1, rgb("3b4a5a"), rgb("222c38")))
    ix0, ix1, iy0, iy1 = 82, 168, 158, 236  # far end of the staircase
    p.poly([(x0, y0), (x1, y0), (ix1, iy0), (ix0, iy0)], rgb("56687a"), 1.6)  # ceiling
    p.poly([(x0, y0), (ix0, iy0), (ix0, iy1), (x0, y1)], rgb("9fb4c0"), 1.6)  # tiled walls
    p.poly([(x1, y0), (ix1, iy0), (ix1, iy1), (x1, y1)], rgb("8ba1ae"), 1.6)
    for t in (0.25, 0.5, 0.75):
        p.seg(x0, y0 + (y1 - y0) * t, ix0, iy0 + (iy1 - iy0) * t, 1, rgb("7d929f"))
        p.seg(x1, y0 + (y1 - y0) * t, ix1, iy0 + (iy1 - iy0) * t, 1, rgb("6c818e"))
    # Bright concourse at the bottom
    p.rect(ix0, iy0, ix1, iy1, p.grad(iy0, iy1, rgb("fff6d2"), rgb("ffe08a")), 1.8)
    p.rect(ix0 + 16, iy0 + 12, ix1 - 16, iy0 + 27, rgb("0f5fa8"), 1.4)
    p.poly([(117, iy0 + 16.5), (127, iy0 + 16.5), (127, iy0 + 14.5), (134, iy0 + 19.5), (127, iy0 + 24.5), (127, iy0 + 22.5), (117, iy0 + 22.5)], (1, 1, 1), 0)
    for gx in (96, 114, 132, 150):
        p.rect(gx - 3.5, iy1 - 24, gx + 3.5, iy1, rgb("6b7c8c"), 1.2)
        p.rect(gx - 2, iy1 - 21, gx + 2, iy1 - 18, rgb("4ade80"), 0)
    # Light strips on the ceiling
    for t in (0.22, 0.6):
        yy = y0 + (iy0 - y0) * t
        half = 34 * (1 - 0.45 * t)
        p.poly([(125 - half, yy), (125 + half, yy), (125 + half * 0.9, yy + 5), (125 - half * 0.9, yy + 5)], rgb("fffbe6"), 1.2)
    # Stairs: every tread a little narrower and darker towards the bottom of the flight
    n = 9
    for i in range(n):
        t0, t1 = i / n, (i + 1) / n
        e = lambda t: t ** 0.86
        ya, yb = y1 + (iy1 - y1) * e(t0), y1 + (iy1 - y1) * e(t1)
        la, lb = x0 + (ix0 - x0) * e(t0), x0 + (ix0 - x0) * e(t1)
        ra, rb = x1 + (ix1 - x1) * e(t0), x1 + (ix1 - x1) * e(t1)
        shade = 0.86 - 0.36 * t0
        p.poly([(la, ya), (ra, ya), (rb, yb), (lb, yb)], (shade, shade * 0.98, shade * 0.94), 1.4)
        p.seg(la + 1, ya - 1.6, ra - 1, ya - 1.6, 1.8, rgb("f2c53d"))
    # Handrails, one in the middle
    for (ax, ay), (bx, by) in (((x0 + 6, y1 - 46), (ix0 + 2, iy1 - 24)), ((x1 - 6, y1 - 46), (ix1 - 2, iy1 - 24)), ((125, y1 - 40), (125, iy1 - 18))):
        p.seg(ax, ay, bx, by, 6.5)
        p.seg(ax, ay, bx, by, 3.4, rgb("d9e2e8"))
    p.seg(125, y1 - 40, 125, y1 - 4, 6)
    p.seg(125, y1 - 40, 125, y1 - 4, 3, rgb("d9e2e8"))

    # --- side walls -------------------------------------------------------
    for a, b in ((8, x0), (x1, 242)):
        p.rect(a, 118, b, 252, rgb("b9dbe6"))
        p.poly([(a + 6, 248), (a + 20, 122), (a + 28, 122), (a + 14, 248)], (1, 1, 1, 0.5), 0)
        p.seg(a, 186, b, 186, 2, steel_d)
        p.rect(a - 2, 244, b + 1, BASE - 6, concrete)
        p.rect(a - 4, 238, b + 3, 250, rgb("e2dccd"))
        p.poly([(a + 2, 290), (b - 3, 284), (b - 3, BASE - 9), (a + 2, BASE - 9)], (*concrete_d, 0.45), 0)
    for a in (6, 238, x0 - 5, x1 - 1):
        p.rect(a, 104, a + 6, 246, steel)

    # --- sign board -------------------------------------------------------
    p.rect(0 + 2, 100, W - 2, 132, rgb("20303f"), 2.6, 4)  # LED strip housing
    p.rect(9, 106, W - 9, 126, rgb("0b1118"), 1.4, 2)
    p.rect(2, 40, W - 2, 104, rgb("0f5fa8"), 3, 7)
    p.rect(7, 45, W - 7, 99, None, 0, 5)
    p.c.new_path()
    p.rect(8, 46, W - 8, 82, rgb("1470c4"), 0, 5)
    p.rect(8, 80, W - 8, 98, (1, 1, 1), 0, 3)
    p.rect(8, 80, 18, 98, rgb("f97316"), 0, 3)
    train_icon(p, 40, 63, 20)

    # --- threshold --------------------------------------------------------
    p.poly([(x0 - 2, y1), (x1 + 2, y1), (x1 + 14, BASE), (x0 - 14, BASE)], rgb("e6e0d2"))
    p.poly([(x0 + 2, y1 + 5), (x1 - 2, y1 + 5), (x1 + 4, y1 + 13), (x0 - 4, y1 + 13)], rgb("f2c53d"), 1.4)
    for i in range(16):
        p.circle(x0 + 5 + i * 9.9, y1 + 9, 1.6, rgb("c99a1c"), 0)
    p.save("prop_metro_entrance")


def shutter() -> None:
    x0, y0, x1, y1 = MOUTH
    w, h = x1 - x0, y1 - y0
    p = Art(w, h)
    p.rect(1, 1, w - 1, h - 1, rgb("8c98a4"))
    y = 3.0
    while y < h - 16:
        p.rect(2, y, w - 2, y + 8.6, p.grad(y, y + 8.6, rgb("b4bfc9"), rgb("7f8b97")), 1.1)
        y += 8.6
    # Hazard bar along the bottom edge
    c = p.c
    c.save()
    c.rectangle(2, h - 16, w - 4, 14)
    c.clip()
    p.rect(0, h - 16, w, h, rgb("f5c542"), 0)
    for i in range(-2, 14):
        p.poly([(i * 14, h), (i * 14 + 8, h), (i * 14 + 20, h - 16), (i * 14 + 12, h - 16)], rgb("2a2d33"), 0)
    c.restore()
    p.rect(2, h - 16, w - 2, h - 2, None, 2)
    p.rect(w / 2 - 13, h - 30, w / 2 + 13, h - 22, rgb("4b5560"), 1.6, 3)
    p.save("prop_metro_shutter")


def totem() -> None:
    p = Art(58, 176)
    p.rect(25, 54, 33, 166, rgb("8fa3b3"))
    p.rect(14, 162, 44, 173, rgb("6b7c8c"), 2.4, 2)
    p.rect(8, 50, 50, 124, rgb("0f5fa8"), 2.8, 5)
    p.rect(12, 54, 46, 120, None, 0)
    p.c.new_path()
    train_icon(p, 29, 27, 24)
    p.save("prop_metro_totem")


def cone() -> None:
    p = Art(40, 50)
    p.poly([(3, 41), (37, 41), (35, 48), (5, 48)], rgb("d9531e"))
    p.poly([(16, 4), (24, 4), (33, 41), (7, 41)], rgb("f97316"))
    p.poly([(13.4, 15), (26.6, 15), (28.8, 24), (11.2, 24)], (1, 1, 1), 1.4)
    p.poly([(9.6, 31), (30.4, 31), (31.8, 36.5), (8.2, 36.5)], (1, 1, 1), 1.4)
    p.save("prop_road_cone")


if __name__ == "__main__":
    entrance()
    shutter()
    totem()
    cone()
