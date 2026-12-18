#!/usr/bin/env python3
"""
Process raw illustrations from art-raw/ into game-ready transparent @2x PNGs in public/assets/.

Features:
1. Handles JPEG-saved-as-PNG white backgrounds with configurable near-white tolerance.
2. Edge-connected flood-fill background removal (preserves white shirts, eyes, helmets, fridge).
3. Anti-fringe defringing along outer edges to avoid white halos on dark road backgrounds.
4. Tight crop to visible content + proportional scaling (no transparent padding to force aspect ratio).
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path
import numpy as np
from PIL import Image

# Target in-game @1x heights (output PNGs are rendered at @2x for crisp display).
# Scaled so every character's head/face width is unified (~29px @1x).
# Width is computed strictly from each image's cropped aspect ratio.
TARGET_GAME_HEIGHTS: dict[str, int] = {
    "player": 62,
    "bike_normal": 86,
    "bike_delivery": 86,
    "bike_cargo": 222,
}

# Optional safe zones (normalized x0, y0, x1, y1 within the cropped sprite bbox)
# where enclosed pure-white (mean RGB >= 247, chroma <= 6) pockets are punched as
# transparent background holes (e.g., wheel spokes, scooter frame/leg gaps, rear racks).
# Keeps eyes, teeth, white shirts, headlights, fridge, and mattress completely intact.
INTERIOR_HOLE_ZONES: dict[str, list[tuple[float, float, float, float]]] = {
    "bike_normal": [(0.0, 0.44, 1.0, 1.0)],
    "bike_delivery": [(0.0, 0.44, 1.0, 1.0)],
    "bike_cargo": [
        (0.0, 0.68, 1.0, 1.0),    # front/rear wheels, spokes, lower bike frame
        (0.0, 0.60, 0.32, 0.68),  # gap between handlebar, arms, and front fork
        (0.56, 0.62, 1.0, 0.68),  # rear rack bars below cargo
    ],
}


def flood_fill_mask(near_white: np.ndarray, seeds: list[tuple[int, int]]) -> np.ndarray:
    h, w = near_white.shape
    visited = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()
    for sy, sx in seeds:
        if 0 <= sy < h and 0 <= sx < w and near_white[sy, sx] and not visited[sy, sx]:
            visited[sy, sx] = True
            q.append((sy, sx))

    while q:
        y, x = q.popleft()
        if y > 0 and not visited[y - 1, x] and near_white[y - 1, x]:
            visited[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < h and not visited[y + 1, x] and near_white[y + 1, x]:
            visited[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and not visited[y, x - 1] and near_white[y, x - 1]:
            visited[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < w and not visited[y, x + 1] and near_white[y, x + 1]:
            visited[y, x + 1] = True
            q.append((y, x + 1))

    return visited


def punch_interior_holes(
    rgb: np.ndarray,
    bg: np.ndarray,
    near_white: np.ndarray,
    zones: list[tuple[float, float, float, float]],
) -> np.ndarray:
    if not zones:
        return bg
    fg = ~bg
    ys, xs = np.where(fg)
    if len(ys) == 0:
        return bg
    y0, y1 = int(ys.min()), int(ys.max())
    x0, x1 = int(xs.min()), int(xs.max())
    cw = max(1, x1 - x0 + 1)
    ch = max(1, y1 - y0 + 1)

    h, w = bg.shape
    rem = near_white & (~bg)
    visited = np.zeros((h, w), dtype=bool)
    out_bg = bg.copy()

    ry, rx = np.where(rem)
    for sy, sx in zip(ry, rx):
        if visited[sy, sx]:
            continue
        q: deque[tuple[int, int]] = deque([(int(sy), int(sx))])
        visited[sy, sx] = True
        pts: list[tuple[int, int]] = []
        while q:
            cy, cx = q.popleft()
            pts.append((cy, cx))
            if cy > 0 and not visited[cy - 1, cx] and rem[cy - 1, cx]:
                visited[cy - 1, cx] = True
                q.append((cy - 1, cx))
            if cy + 1 < h and not visited[cy + 1, cx] and rem[cy + 1, cx]:
                visited[cy + 1, cx] = True
                q.append((cy + 1, cx))
            if cx > 0 and not visited[cy, cx - 1] and rem[cy, cx - 1]:
                visited[cy, cx - 1] = True
                q.append((cy, cx - 1))
            if cx + 1 < w and not visited[cy, cx + 1] and rem[cy, cx + 1]:
                visited[cy, cx + 1] = True
                q.append((cy, cx + 1))

        if len(pts) < 40:
            continue
        cy_mean = sum(p[0] for p in pts) / len(pts)
        cx_mean = sum(p[1] for p in pts) / len(pts)
        nx = (cx_mean - x0) / cw
        ny = (cy_mean - y0) / ch

        in_zone = any(zx0 <= nx <= zx1 and zy0 <= ny <= zy1 for zx0, zy0, zx1, zy1 in zones)
        if not in_zone:
            continue

        ys_arr = [p[0] for p in pts]
        xs_arr = [p[1] for p in pts]
        mean_rgb = rgb[ys_arr, xs_arr].mean(axis=0)
        mean_min = float(mean_rgb.min())
        mean_chroma = float(mean_rgb.max() - mean_rgb.min())
        # Pure neutral white interior background pocket (excludes shaded headlights / shirts / cargo)
        if mean_min >= 247.0 and mean_chroma <= 6.0:
            out_bg[ys_arr, xs_arr] = True

    return out_bg


def remove_white_background(
    img: Image.Image,
    tol: int = 32,
    chroma_tol: int = 24,
    defringe_passes: int = 2,
    hole_zones: list[tuple[float, float, float, float]] | None = None,
) -> Image.Image:
    rgb = np.array(img.convert("RGB"), dtype=np.int16)
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]

    max_c = np.maximum(np.maximum(r, g), b)
    min_c = np.minimum(np.minimum(r, g), b)
    chroma = max_c - min_c

    # Near-white predicate with tolerance for JPEG compression artifacts
    near_white = (min_c >= 255 - tol) & (chroma <= chroma_tol)

    # Seed flood-fill from all 4 outer borders
    border_seeds: list[tuple[int, int]] = []
    for x in range(w):
        if near_white[0, x]:
            border_seeds.append((0, x))
        if near_white[h - 1, x]:
            border_seeds.append((h - 1, x))
    for y in range(h):
        if near_white[y, 0]:
            border_seeds.append((y, 0))
        if near_white[y, w - 1]:
            border_seeds.append((y, w - 1))

    bg = flood_fill_mask(near_white, border_seeds)
    if hole_zones:
        bg = punch_interior_holes(rgb, bg, near_white, hole_zones)

    alpha = np.where(bg, 0, 255).astype(np.uint8)
    out_rgb = rgb.astype(np.float32)

    # Soft defringing on 1-2px outer anti-aliased halo pixels adjacent to removed background.
    # For thick dark outlines blended with white, un-premultiply white contribution so edges stay crisp.
    luma = 0.299 * out_rgb[:, :, 0] + 0.587 * out_rgb[:, :, 1] + 0.114 * out_rgb[:, :, 2]
    for _ in range(defringe_passes):
        transparent = alpha == 0
        # 4-connected neighbor of any transparent pixel
        adj = np.zeros((h, w), dtype=bool)
        adj[1:, :] |= transparent[:-1, :]
        adj[:-1, :] |= transparent[1:, :]
        adj[:, 1:] |= transparent[:, :-1]
        adj[:, :-1] |= transparent[:, 1:]

        edge = adj & (~transparent)
        # Light achromatic fringe pixels along the boundary
        fringe = edge & (chroma <= chroma_tol + 12) & (luma >= 140)
        if not np.any(fringe):
            break

        # Map luma [140..255] -> alpha [220..0] smoothly, and darken residual white spill
        t = np.clip((255.0 - luma[fringe]) / (255.0 - 110.0), 0.0, 1.0)
        new_a = np.where(luma[fringe] >= 255 - tol - 14, 0, (t * 255.0)).astype(np.uint8)
        alpha[fringe] = np.minimum(alpha[fringe], new_a)

        # Darken remaining semi-transparent fringe pixels to suppress white halo on dark roads
        semi = fringe & (alpha > 0) & (alpha < 240)
        out_rgb[semi] *= 0.45

    rgba = np.dstack([np.clip(out_rgb, 0, 255).astype(np.uint8), alpha])
    return Image.fromarray(rgba)


def crop_to_content(img: Image.Image, pad: int = 2) -> Image.Image:
    arr = np.array(img)
    alpha = arr[:, :, 3]
    ys, xs = np.where(alpha > 12)
    if len(ys) == 0:
        return img
    h, w = alpha.shape
    y0 = max(0, int(ys.min()) - pad)
    y1 = min(h, int(ys.max()) + 1 + pad)
    x0 = max(0, int(xs.min()) - pad)
    x1 = min(w, int(xs.max()) + 1 + pad)
    return img.crop((x0, y0, x1, y1))


def process_one(
    src_path: Path,
    dst_path: Path,
    game_height: int,
    scale_factor: int = 2,
    tol: int = 32,
    hole_zones: list[tuple[float, float, float, float]] | None = None,
) -> tuple[tuple[int, int], tuple[int, int], tuple[int, int]]:
    raw = Image.open(src_path)
    raw_size = raw.size
    cutout = remove_white_background(raw, tol=tol, hole_zones=hole_zones)
    cropped = crop_to_content(cutout, pad=2)
    cw, ch = cropped.size

    game_w = max(1, round(game_height * cw / ch))
    game_size = (game_w, game_height)
    out_size = (game_w * scale_factor, game_height * scale_factor)

    resized = cropped.resize(out_size, Image.Resampling.LANCZOS)
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    resized.save(dst_path, format="PNG", optimize=True)
    return raw_size, (cw, ch), game_size


def main() -> None:
    parser = argparse.ArgumentParser(description="Process art-raw images into public/assets PNGs")
    parser.add_argument("--src", type=Path, default=Path("art-raw"))
    parser.add_argument("--dst", type=Path, default=Path("public/assets"))
    parser.add_argument("--tol", type=int, default=32, help="Near-white background tolerance (0-255)")
    parser.add_argument("--scale", type=int, default=2, help="Asset pixel density multiplier (default 2 = @2x)")
    args = parser.parse_args()

    files = sorted(p for p in args.src.iterdir() if p.is_file() and p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"})
    if not files:
        print(f"No images found in {args.src}")
        return

    print(f"{'Asset':<18} {'Raw':<12} {'Cropped':<12} {'@1x Game':<12} {'@2x PNG':<12}")
    print("-" * 70)
    for src_path in files:
        key = src_path.stem
        game_h = TARGET_GAME_HEIGHTS.get(key, 96)
        dst_path = args.dst / f"{key}.png"
        raw_sz, crop_sz, game_sz = process_one(
            src_path,
            dst_path,
            game_height=game_h,
            scale_factor=args.scale,
            tol=args.tol,
            hole_zones=INTERIOR_HOLE_ZONES.get(key),
        )
        out_sz = (game_sz[0] * args.scale, game_sz[1] * args.scale)
        print(
            f"{key:<18} {raw_sz[0]}x{raw_sz[1]:<7} {crop_sz[0]}x{crop_sz[1]:<7} "
            f"{game_sz[0]}x{game_sz[1]:<7} {out_sz[0]}x{out_sz[1]}"
        )


if __name__ == "__main__":
    main()
