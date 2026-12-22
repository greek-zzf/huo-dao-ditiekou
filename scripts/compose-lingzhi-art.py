#!/usr/bin/env python3
"""
Compose the 宝安灵芝站线 art from existing raw illustrations, so it keeps the same hand-drawn style.
Writes art-raw/{bike_parker,bike_boss_seat_king,obstacle_ebike_fallen,bg_lz_*}.png;
run `npm run assets` afterwards. Replace any of these PNGs with new art at any time.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RAW, OUT = ROOT / "art-raw", ROOT / "public/assets"
spec = importlib.util.spec_from_file_location("pa", ROOT / "scripts/process-assets.py")
pa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pa)
INK = (28, 26, 30, 255)


def cut(key: str, size: int = 1024, box: tuple[int, int, int, int] | None = None) -> Image.Image:
    im = Image.open(RAW / f"{key}.png").convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    zones = pa.INTERIOR_HOLE_ZONES.get(key)
    im = pa.remove_white_background(im, hole_zones=zones)
    return im.crop(box) if box else im


def rehue(im: Image.Image, lo: int, hi: int, hue: int, sat: float = 1.0, val: float = 1.0, min_sat: int = 90,
          keep: tuple[int, int, int, int] | None = None) -> Image.Image:
    """Moves OpenCV hues lo..hi (wraps past 180) to `hue`; skin tones stay out via min_sat."""
    a = np.array(im.convert("RGBA"))
    hsv = cv2.cvtColor(a[:, :, :3], cv2.COLOR_RGB2HSV).astype(np.float32)
    h, s = hsv[:, :, 0], hsv[:, :, 1]
    m = ((h >= lo) & (h <= hi)) if lo <= hi else ((h >= lo) | (h <= hi))
    m &= s >= min_sat
    if keep:
        m[keep[1]:keep[3], keep[0]:keep[2]] = False
    hsv[m, 0] = hue
    hsv[m, 1] = np.clip(hsv[m, 1] * sat, 0, 255)
    hsv[m, 2] = np.clip(hsv[m, 2] * val, 0, 255)
    a[:, :, :3] = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2RGB)
    return Image.fromarray(a)


def carton(width: int, angle: float = 0) -> Image.Image:
    """The top cardboard box of obstacle_dropped_cargo."""
    src = cut("obstacle_dropped_cargo")
    # Outline traced on a 3x zoom of the crop starting at (300, 220)
    traced = [(258, 128), (440, 108), (655, 86), (840, 212), (1072, 405), (1020, 555), (968, 640),
              (928, 790), (720, 838), (512, 888), (300, 722), (108, 548), (160, 405), (194, 345), (210, 262)]
    poly = [(x / 3 + 300, y / 3 + 220) for x, y in traced]
    mask = Image.new("L", src.size, 0)
    ImageDraw.Draw(mask).polygon(poly, fill=255)
    box = Image.new("RGBA", src.size, (0, 0, 0, 0))
    box.paste(src, (0, 0), Image.fromarray(np.minimum(np.array(mask), np.array(src)[:, :, 3])))
    box = box.crop(box.getbbox())
    box = box.resize((width, round(box.height * width / box.width)), Image.Resampling.LANCZOS)
    return box.rotate(angle, expand=True, resample=Image.Resampling.BICUBIC)


def cone(h: int) -> Image.Image:
    s = 4
    im = Image.new("RGBA", (h * s, h * s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    p = lambda x, y: (x * h * s, y * h * s)
    w = max(3, int(h * s * 0.035))
    d.polygon([p(.10, .84), p(.50, .74), p(.90, .84), p(.50, .97)], fill=(214, 84, 20, 255))
    d.line([p(.10, .84), p(.50, .74), p(.90, .84), p(.50, .97), p(.10, .84)], fill=INK, width=w, joint="curve")
    d.polygon([p(.43, .08), p(.57, .08), p(.76, .84), p(.50, .90), p(.24, .84)], fill=(246, 112, 32, 255))
    d.polygon([p(.375, .34), p(.625, .34), p(.675, .54), p(.325, .54)], fill=(250, 248, 240, 255))
    d.line([p(.43, .08), p(.57, .08), p(.76, .84), p(.50, .90), p(.24, .84), p(.43, .08)], fill=INK, width=w, joint="curve")
    return im.resize((h, h), Image.Resampling.LANCZOS)


def save_sprite(im: Image.Image, key: str) -> None:
    im = im.crop(im.getbbox())
    pad = 40
    bg = Image.new("RGB", (im.width + pad * 2, im.height + pad * 2), "white")
    bg.paste(im, (pad, pad), im)
    bg.save(RAW / f"{key}.png", optimize=False)


def make_parker() -> None:
    bike = rehue(cut("bike_normal"), 168, 11, 84, 0.85, 0.78, 112, keep=(390, 235, 665, 440))
    bike = rehue(bike, 98, 118, 9, 0.8, 1.25, 70)
    layer = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    layer.alpha_composite(carton(250, -4), (600, 385))
    layer.alpha_composite(carton(190, 7), (630, 265))
    layer.alpha_composite(bike)
    save_sprite(layer, "bike_parker")


def make_seat_king() -> None:
    k = 1024 / 490
    bike = cut("bike_delivery")
    # Drop the courier box and the speed lines behind the rider; cartons go there instead
    a = np.array(bike)
    m = Image.new("L", bike.size, 0)
    ImageDraw.Draw(m).polygon([(x * k, y * k) for x, y in [(303, 206), (330, 184), (489, 160), (489, 300), (372, 296), (318, 282)]], fill=255)
    a[np.array(m) > 0, 3] = 0
    bike = rehue(Image.fromarray(a), 125, 155, 175, 0.95, 0.92, 70)
    W, H, ox, oy = 1024, 1230, 0, 206
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    for w, ang, x, y in [(300, 2, 612, 590), (285, -5, 640, 440), (265, 5, 622, 300), (240, -4, 652, 176)]:
        layer.alpha_composite(carton(w, ang), (x, y))
    layer.alpha_composite(cone(190), (690, 14))
    # Ropes over the stack
    d = ImageDraw.Draw(layer)
    for pts in ([(700, 270), (868, 600)], [(850, 275), (690, 620)]):
        d.line(pts, fill=INK, width=15)
        d.line(pts, fill=(150, 110, 70, 255), width=8)
    layer.alpha_composite(bike, (ox, oy))
    d = ImageDraw.Draw(layer)
    # Hooks and bags hanging from the handlebar: he is moving in for good
    for x, y, c in [(300, 752, (232, 90, 100)), (372, 800, (240, 236, 226))]:
        d.line([(x, y - 60), (x, y)], fill=INK, width=8)
        d.polygon([(x - 34, y), (x + 34, y), (x + 44, y + 84), (x - 44, y + 84)], fill=c + (255,))
        d.line([(x - 34, y), (x + 34, y), (x + 44, y + 84), (x - 44, y + 84), (x - 34, y)], fill=INK, width=8, joint="curve")
    save_sprite(layer, "bike_boss_seat_king")


def make_fallen() -> None:
    im = cut("obstacle_parked_ebike")
    im = im.crop(im.getbbox()).rotate(-68, expand=True, resample=Image.Resampling.BICUBIC)
    im = im.crop(im.getbbox())
    save_sprite(im.resize((round(im.height * 76 / 56), im.height), Image.Resampling.LANCZOS), "obstacle_ebike_fallen")


def bg(key: str) -> np.ndarray:
    return np.array(Image.open(OUT / f"{key}.webp").convert("RGB").resize((1280, 720)))


def tint(a: np.ndarray, rgb: tuple[float, float, float]) -> np.ndarray:
    return np.clip(a.astype(np.float32) * np.array(rgb), 0, 255).astype(np.uint8)


def plain_floor(a: np.ndarray) -> np.ndarray:
    """Replaces the yellow tactile strip with the tile rows right below it."""
    a = a.copy()
    a[402:454] = a[454:506]
    return a


def bikes_row(im: Image.Image, foot_y: int, h: int, step: int, seed: int) -> None:
    src = cut("obstacle_parked_ebike")
    src = src.crop(src.getbbox())
    src = src.resize((round(src.width * h / src.height), h), Image.Resampling.LANCZOS)
    variants = [src, rehue(src, 172, 14, 100, .7, .9, 60), rehue(src, 172, 14, 70, .6, .85, 60), rehue(src, 172, 14, 20, .8, 1.1, 60)]
    rng = np.random.default_rng(seed)
    n = 1280 // step
    for i in range(n):
        v = variants[int(rng.integers(0, 4))]
        x, y = i * 1280 // n, foot_y - h + int(rng.integers(-3, 4))
        for dx in (0, -1280):  # wraps, because the background repeats
            if -v.width < x + dx < 1280:
                im.paste(v, (x + dx, y), v)


def make_backgrounds() -> None:
    # 早餐摊一条街: mirrored stalls in other colours over warm paving
    a = bg("bg_kjy_2_breakfast")
    top = a[:194, ::-1].copy()
    hsv = cv2.cvtColor(top, cv2.COLOR_RGB2HSV)
    m = hsv[:, :, 1] > 105
    hsv[m, 0] = (hsv[m, 0].astype(int) + 171) % 180
    a[:194] = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)
    a[194:578] = tint(a[194:578], (1.0, 0.93, 0.85))
    Image.fromarray(a).save(RAW / "bg_lz_2_breakfast.png")

    # 停车海: housing blocks and a hedge behind a paved lot with painted bays
    a = plain_floor(bg("bg_seg2_sidewalk"))
    a[194:578] = tint(a[194:578], (0.86, 0.90, 0.93))
    a[:112] = bg("bg_seg1_village")[146:258]
    im = Image.fromarray(a)
    d = ImageDraw.Draw(im)
    for x in range(0, 1280, 64):
        d.line([(x + 20, 232), (x + 20, 292)], fill=(250, 250, 246), width=5)
        d.line([(x + 20, 484), (x + 20, 540)], fill=(250, 250, 246), width=5)
    d.line([(0, 292), (1280, 292)], fill=(250, 250, 246), width=5)
    d.line([(0, 484), (1280, 484)], fill=(250, 250, 246), width=5)
    im.save(RAW / "bg_lz_4_parking.png")

    # 灵芝站口: green glass canopy, cooler paving, e-bikes packed along the kerb
    a = bg("bg_seg5_subway")
    a[:270] = tint(a[:270], (0.93, 1.01, 0.98))
    a[270:612] = tint(a[270:612], (0.95, 0.98, 1.0))
    a[634:] = (112, 118, 128)
    im = Image.fromarray(a)
    bikes_row(im, 690, 56, 80, 5)
    bikes_row(im, 738, 60, 80, 6)
    im.save(RAW / "bg_lz_5_station.png")


if __name__ == "__main__":
    make_parker()
    make_seat_king()
    make_fallen()
    make_backgrounds()
