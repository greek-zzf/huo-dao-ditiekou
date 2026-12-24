#!/usr/bin/env python3
"""
Process all raw illustrations from art-raw/ into game-ready WebP assets in public/assets/.

Handles:
1. Backgrounds (bg_seg*): Resize to 1280x720 (no bg removal, no crop), apply perspective
   tile-straightening on sidewalk & subway plaza strips so horizontal TileSprite looping
   has no V-shaped seam, encode as compact WebP.
2. Rain FX (fx_rain): Convert dark charcoal background to transparent alpha via luminance
   keying so diagonal white rain streaks overlay cleanly without darkening the whole screen.
3. Shout Ring FX (fx_shout_ring): Global near-white removal so enclosed interior ring gaps
   are truly transparent.
4. All sprites (player, bikes, items, obstacles, props, fx_star): Edge-connected flood-fill
   white background removal + targeted interior hole punching (wheel spokes, frames, chin
   straps, barrier legs) + anti-fringe defringing + tight crop + proportional @2x WebP export.
5. Prints exact @1x game dimensions and total size against the 3 MB combined budget.
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path
import json
import numpy as np
from PIL import Image

BG_KEYS = {
    "bg_seg1_village",
    "bg_seg2_sidewalk",
    "bg_seg3_crosswalk",
    "bg_seg4_huaqiangbei",
    "bg_seg5_subway",
    "bg_kjy_1_apartment",
    "bg_kjy_2_breakfast",
    "bg_kjy_4_lockers",
    "bg_lz_2_breakfast",
    "bg_lz_4_parking",
    "bg_lz_5_station",
    "bg_bz_2_busstop",
    "bg_bz_3_plaza",
    "bg_bz_4_dropoff",
    "bg_bz_5_gate",
    "bg_dm_1_entrance",
    "bg_dm_2_oldstreet",
    "bg_dm_3_stalls",
    "bg_yl_1_office",
    "bg_yl_2_bbq",
    "bg_yl_3_darkwalk",
}

# Perspective tile straightening for backgrounds whose floor tiles slant outward from center.
# (y_top_720, y_bot_720, d_top_ref, d_bot_ref, y_ref_bot, n_tiles_out)
BG_TILE_UNWARP: dict[str, tuple[int, int, float, float, int, int]] = {
    "bg_seg2_sidewalk": (221, 577, 61.0, 69.0, 544, 18),
    "bg_seg5_subway": (272, 646, 59.0, 87.0, 611, 14),
}

GLOBAL_WHITE_KEYS = {"fx_shout_ring"}
DARK_LUMA_ALPHA_KEYS = {"fx_rain"}

# Drawn by script with real transparency: only resized, never cut out or cropped, because the game
# places lettering and moving parts on them by pixel position.
READY_ALPHA_KEYS = {"prop_metro_entrance", "prop_metro_shutter", "prop_metro_totem", "prop_road_cone"}

# Target in-game @1x heights (output WebP assets are rendered at @2x for crisp display).
# Scaled so human heads/bodies match consistently across player, bikes, and riders.
# Width is ALWAYS computed strictly from each image's cropped aspect ratio.
TARGET_GAME_HEIGHTS: dict[str, int] = {
    # Player
    "player": 62,
    "player_sprint": 62,
    "player_hit": 62,
    "player_helmet": 68,
    # Horizontal bikes
    "bike_normal": 86,
    "bike_delivery": 86,
    "bike_sidewalk": 86,
    "bike_wrong_way": 86,
    "bike_dj": 86,
    "bike_passenger": 86,
    "bike_raincoat": 86,
    "bike_cargo": 222,
    "bike_boss": 164,
    "bike_knight": 86,
    "bike_parker": 86,
    "bike_tout": 86,
    "bike_weaver": 92,
    "bike_boss_horn": 164,
    "bike_unlit": 86,
    "bike_boss_neon": 172,
    "npc_walker_a": 72,
    "npc_walker_b": 72,
    "npc_walker_c": 70,
    "bike_boss_seat_king": 164,
    # Vertical bikes (dedicated _down / _up sprites)
    "bike_normal_down": 86,
    "bike_normal_up": 86,
    "bike_red_light_down": 86,
    "bike_red_light_up": 86,
    "bike_passenger_down": 90,
    "bike_passenger_up": 90,
    "bike_raincoat_down": 86,
    "bike_raincoat_up": 86,
    # Items
    "item_changfen": 34,
    "item_milktea": 38,
    "item_helmet": 34,
    # Static obstacles
    "obstacle_shared_bike": 48,
    "obstacle_parked_ebike": 52,
    "obstacle_dropped_cargo": 46,
    "obstacle_barrier": 70,
    "obstacle_courier_trike": 88,
    "obstacle_queue": 70,
    "obstacle_ebike_fallen": 56,
    # World props
    "prop_checkpoint": 88,
    "prop_metro_entrance": 336,
    "prop_metro_shutter": 166,
    "prop_metro_totem": 176,
    "prop_road_cone": 50,
    "prop_traffic_light": 32,
    # Seam transition props (heights match TRANSITION_PROP_SPECS in WorldBuilder.ts)
    "prop_lamp_post": 180,
    "prop_street_tree": 150,
    "prop_fence": 80,
    "prop_luggage": 44,
    # FX
    "fx_star": 32,
    "fx_shout_ring": 128,
}

# Safe normalized zones (x0, y0, x1, y1) inside the cropped bbox where enclosed
# pure neutral white pockets (min RGB >= 247, chroma <= 6) are punched transparent.
INTERIOR_HOLE_ZONES: dict[str, list[tuple[float, float, float, float]]] = {
    "bike_normal": [(0.0, 0.44, 1.0, 1.0)],
    "bike_delivery": [(0.0, 0.44, 1.0, 1.0)],
    "bike_knight": [(0.0, 0.44, 1.0, 1.0)],
    "bike_parker": [(0.0, 0.44, 1.0, 1.0)],
    "bike_tout": [(0.0, 0.44, 1.0, 1.0)],
    "bike_weaver": [(0.0, 0.5, 1.0, 1.0)],
    "bike_boss_horn": [(0.0, 0.55, 1.0, 1.0)],
    "bike_unlit": [(0.0, 0.44, 1.0, 1.0)],
    "bike_boss_neon": [(0.0, 0.5, 1.0, 1.0)],
    "prop_luggage": [(0.0, 0.0, 1.0, 0.3)],
    "bike_boss_seat_king": [(0.0, 0.60, 1.0, 1.0)],
    "obstacle_ebike_fallen": [(0.0, 0.0, 1.0, 1.0)],
    "bike_sidewalk": [(0.0, 0.46, 1.0, 1.0)],
    "bike_wrong_way": [(0.0, 0.46, 1.0, 1.0)],
    "bike_dj": [(0.0, 0.48, 1.0, 1.0)],
    "bike_passenger": [(0.0, 0.56, 1.0, 1.0)],
    "bike_raincoat": [(0.0, 0.56, 1.0, 1.0)],
    "bike_normal_down": [(0.0, 0.56, 1.0, 1.0)],
    "bike_normal_up": [(0.0, 0.56, 1.0, 1.0)],
    "bike_red_light_down": [(0.0, 0.56, 1.0, 1.0)],
    "bike_red_light_up": [(0.0, 0.56, 1.0, 1.0)],
    "bike_passenger_down": [(0.0, 0.62, 1.0, 1.0)],
    "bike_passenger_up": [(0.0, 0.62, 1.0, 1.0)],
    "bike_raincoat_down": [(0.0, 0.62, 1.0, 1.0)],
    "bike_raincoat_up": [(0.0, 0.62, 1.0, 1.0)],
    "bike_cargo": [
        (0.0, 0.68, 1.0, 1.0),
        (0.0, 0.60, 0.32, 0.68),
        (0.56, 0.62, 1.0, 0.68),
    ],
    "bike_boss": [
        (0.0, 0.60, 1.0, 1.0),
    ],
    "obstacle_shared_bike": [(0.0, 0.0, 1.0, 1.0)],
    "obstacle_barrier": [(0.0, 0.32, 1.0, 1.0)],
    "obstacle_parked_ebike": [(0.0, 0.35, 1.0, 1.0)],
    "obstacle_courier_trike": [(0.0, 0.52, 1.0, 1.0)],
    "obstacle_queue": [(0.0, 0.50, 1.0, 1.0)],
    "item_helmet": [(0.15, 0.55, 0.85, 1.0)],
    "prop_checkpoint": [(0.0, 0.30, 1.0, 1.0)],
    "player": [(0.0, 0.55, 1.0, 1.0)],
    "player_sprint": [(0.0, 0.55, 1.0, 1.0)],
    "player_hit": [(0.0, 0.55, 1.0, 1.0)],
    "player_helmet": [(0.0, 0.55, 1.0, 1.0)],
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

        if len(pts) < 35:
            continue
        cy_mean = sum(p[0] for p in pts) / len(pts)
        cx_mean = sum(p[1] for p in pts) / len(pts)
        nx = (cx_mean - x0) / cw
        ny = (cy_mean - y0) / ch

        if not any(zx0 <= nx <= zx1 and zy0 <= ny <= zy1 for zx0, zy0, zx1, zy1 in zones):
            continue

        ys_arr = [p[0] for p in pts]
        xs_arr = [p[1] for p in pts]
        mean_rgb = rgb[ys_arr, xs_arr].mean(axis=0)
        mean_min = float(mean_rgb.min())
        mean_chroma = float(mean_rgb.max() - mean_rgb.min())
        if mean_min >= 246.0 and mean_chroma <= 7.0:
            out_bg[ys_arr, xs_arr] = True

    return out_bg


def remove_white_background(
    img: Image.Image,
    tol: int = 32,
    chroma_tol: int = 24,
    defringe_passes: int = 2,
    hole_zones: list[tuple[float, float, float, float]] | None = None,
    global_white: bool = False,
) -> Image.Image:
    rgb = np.array(img.convert("RGB"), dtype=np.int16)
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]

    max_c = np.maximum(np.maximum(r, g), b)
    min_c = np.minimum(np.minimum(r, g), b)
    chroma = max_c - min_c
    near_white = (min_c >= 255 - tol) & (chroma <= chroma_tol)

    if global_white:
        bg = near_white
    else:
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

    luma = 0.299 * out_rgb[:, :, 0] + 0.587 * out_rgb[:, :, 1] + 0.114 * out_rgb[:, :, 2]
    for _ in range(defringe_passes):
        transparent = alpha == 0
        adj = np.zeros((h, w), dtype=bool)
        adj[1:, :] |= transparent[:-1, :]
        adj[:-1, :] |= transparent[1:, :]
        adj[:, 1:] |= transparent[:, :-1]
        adj[:, :-1] |= transparent[:, 1:]

        edge = adj & (~transparent)
        fringe = edge & (chroma <= chroma_tol + 12) & (luma >= 140)
        if not np.any(fringe):
            break

        t = np.clip((255.0 - luma[fringe]) / (255.0 - 110.0), 0.0, 1.0)
        new_a = np.where(luma[fringe] >= 255 - tol - 14, 0, (t * 255.0)).astype(np.uint8)
        alpha[fringe] = np.minimum(alpha[fringe], new_a)

        semi = fringe & (alpha > 0) & (alpha < 240)
        out_rgb[semi] *= 0.45

    rgba = np.dstack([np.clip(out_rgb, 0, 255).astype(np.uint8), alpha])
    return Image.fromarray(rgba)


def convert_dark_rain_to_alpha(src_path: Path, dst_path: Path, size: int = 256, quality: int = 86) -> tuple[tuple[int, int], tuple[int, int], int]:
    raw = Image.open(src_path).convert("RGB")
    raw_size = raw.size
    resized = raw.resize((size, size), Image.Resampling.LANCZOS)
    arr = np.array(resized, dtype=np.float32)
    luma = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    # Background sits around luma 30..44; streaks are bright grey/white above ~65.
    bg_level = float(np.percentile(luma, 70)) + 14.0
    streak = np.clip((luma - bg_level) / max(1.0, 200.0 - bg_level), 0.0, 1.0)
    alpha = np.clip(streak * 235.0, 0, 255).astype(np.uint8)
    out = np.zeros((size, size, 4), dtype=np.uint8)
    out[:, :, 0] = 205
    out[:, :, 1] = 232
    out[:, :, 2] = 255
    out[:, :, 3] = alpha
    out_img = Image.fromarray(out)
    out_img.save(dst_path, format="WEBP", quality=quality, method=6)
    return raw_size, (size, size), dst_path.stat().st_size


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


def process_background(
    key: str,
    src_path: Path,
    dst_path: Path,
    out_w: int = 1280,
    out_h: int = 720,
    quality: int = 82,
) -> tuple[tuple[int, int], tuple[int, int], int]:
    raw = Image.open(src_path).convert("RGB")
    raw_size = raw.size
    resized = raw.resize((out_w, out_h), Image.Resampling.LANCZOS)

    unwarp = BG_TILE_UNWARP.get(key)
    if unwarp is not None:
        y_top, y_bot, d_top, d_bot, y_ref_bot, n_tiles_out = unwarp
        arr = np.array(resized, dtype=np.float32)
        straight = arr.copy()
        cx = out_w / 2.0
        span_top = n_tiles_out * d_top
        slope = (d_bot / d_top - 1.0) / max(1.0, float(y_ref_bot - y_top))
        for y in range(y_top, min(out_h, y_bot + 1)):
            m = 1.0 + (y - y_top) * slope
            xs = (np.arange(out_w, dtype=np.float32) / out_w - 0.5) * (span_top * m) + cx
            xs = np.clip(xs, 0.0, out_w - 1.001)
            x0 = np.floor(xs).astype(np.int32)
            x1 = np.minimum(out_w - 1, x0 + 1)
            frac = (xs - x0)[:, None]
            straight[y] = arr[y, x0] * (1.0 - frac) + arr[y, x1] * frac
        resized = Image.fromarray(np.clip(straight, 0, 255).astype(np.uint8))

    resized.save(dst_path, format="WEBP", quality=quality, method=6)
    return raw_size, (out_w, out_h), dst_path.stat().st_size


def process_sprite(
    key: str,
    src_path: Path,
    dst_path: Path,
    game_height: int,
    scale_factor: int = 2,
    tol: int = 32,
    quality: int = 88,
) -> tuple[tuple[int, int], tuple[int, int], tuple[int, int], int]:
    raw = Image.open(src_path)
    raw_size = raw.size
    if key in READY_ALPHA_KEYS:
        cropped = raw.convert("RGBA")
    else:
        cutout = remove_white_background(
            raw,
            tol=tol,
            hole_zones=INTERIOR_HOLE_ZONES.get(key),
            global_white=key in GLOBAL_WHITE_KEYS,
        )
        cropped = crop_to_content(cutout, pad=2)
    cw, ch = cropped.size

    game_w = max(1, round(game_height * cw / ch))
    game_size = (game_w, game_height)
    out_size = (game_w * scale_factor, game_height * scale_factor)

    resized = cropped.resize(out_size, Image.Resampling.LANCZOS)
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    resized.save(dst_path, format="WEBP", quality=quality, method=6)
    return raw_size, (cw, ch), game_size, dst_path.stat().st_size


def main() -> None:
    parser = argparse.ArgumentParser(description="Process art-raw images into optimized public/assets WebPs")
    parser.add_argument("--src", type=Path, default=Path("art-raw"))
    parser.add_argument("--dst", type=Path, default=Path("public/assets"))
    parser.add_argument("--tol", type=int, default=32, help="Near-white background tolerance (0-255)")
    parser.add_argument("--scale", type=int, default=2, help="Asset pixel density multiplier (default 2 = @2x)")
    parser.add_argument("--bg-quality", type=int, default=82, help="WebP quality for backgrounds")
    parser.add_argument("--sprite-quality", type=int, default=88, help="WebP quality for sprites")
    args = parser.parse_args()

    args.dst.mkdir(parents=True, exist_ok=True)

    # Remove old PNGs in public/assets that are replaced by WebP to avoid dead weight
    stale_pngs = sorted(p for p in args.dst.iterdir() if p.is_file() and p.suffix.lower() == ".png")
    for p in stale_pngs:
        p.unlink()

    files = sorted(p for p in args.src.iterdir() if p.is_file() and p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"})
    if not files:
        print(f"No images found in {args.src}")
        return

    print(f"{'Asset':<24} {'Kind':<7} {'Raw':<11} {'@1x Game':<10} {'Output':<11} {'Size':>9}")
    print("-" * 78)

    total_img_bytes = 0
    manifest: dict[str, dict[str, int]] = {}

    for src_path in files:
        key = src_path.stem
        dst_path = args.dst / f"{key}.webp"

        if key in BG_KEYS:
            raw_sz, out_sz, sz = process_background(key, src_path, dst_path, quality=args.bg_quality)
            kind = "BG"
            game_sz = out_sz
        elif key in DARK_LUMA_ALPHA_KEYS:
            raw_sz, out_sz, sz = convert_dark_rain_to_alpha(src_path, dst_path, size=256, quality=args.sprite_quality)
            kind = "FX"
            game_sz = out_sz
        else:
            game_h = TARGET_GAME_HEIGHTS.get(key, 86)
            raw_sz, _crop_sz, game_sz, sz = process_sprite(
                key,
                src_path,
                dst_path,
                game_height=game_h,
                scale_factor=args.scale,
                tol=args.tol,
                quality=args.sprite_quality,
            )
            out_sz = (game_sz[0] * args.scale, game_sz[1] * args.scale)
            kind = "SPRITE"

        total_img_bytes += sz
        manifest[key] = {"w": game_sz[0], "h": game_sz[1]}
        print(
            f"{key:<24} {kind:<7} {raw_sz[0]}x{raw_sz[1]:<6} "
            f"{game_sz[0]}x{game_sz[1]:<5} {out_sz[0]}x{out_sz[1]:<6} {sz/1024:7.1f} KB"
        )

    audio_bytes = sum(p.stat().st_size for p in args.dst.iterdir() if p.is_file() and p.suffix.lower() == ".mp3")
    combined_bytes = total_img_bytes + audio_bytes
    print("-" * 78)
    print(f"Images ({len(files)} webp): {total_img_bytes/1024:.1f} KB ({total_img_bytes/1024/1024:.3f} MB)")
    print(f"Audio  (mp3)     : {audio_bytes/1024:.1f} KB ({audio_bytes/1024/1024:.3f} MB)")
    print(f"Combined Total   : {combined_bytes/1024:.1f} KB ({combined_bytes/1024/1024:.3f} MB) / 3.000 MB budget ({combined_bytes/(3*1024*1024)*100:.1f}%)")

    # Save dimension manifest into scratch or stdout summary only when requested
    if args.dst.exists():
        summary_path = Path("art/processed-sizes.json")
        summary_path.parent.mkdir(parents=True, exist_ok=True)
        summary_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
