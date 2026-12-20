import type { BossSafeZone } from './types';

export const MIN_TELEGRAPH_SEC = 0.8;
export const MIN_SAFE_ZONE_WIDTH = 90;
export const MIN_SAFE_ZONE_PLAYER_DIST = 120;

export function distancePointToRect(px: number, py: number, rect: BossSafeZone): number {
  const nearestX = Math.max(rect.x, Math.min(px, rect.x + rect.width));
  const nearestY = Math.max(rect.y, Math.min(py, rect.y + rect.height));
  return Math.hypot(px - nearestX, py - nearestY);
}

export function checkTelegraphDuration(label: string, telegraphSec: number): void {
  if (!import.meta.env.DEV) return;
  if (telegraphSec < MIN_TELEGRAPH_SEC - 1e-4) {
    console.warn(
      `[DEV][BossFairness] ${label} 预警时长 ${telegraphSec.toFixed(2)}s < ${MIN_TELEGRAPH_SEC}s`,
    );
  }
}

export function checkSafeZoneWidth(label: string, zone: BossSafeZone): void {
  if (!import.meta.env.DEV) return;
  if (zone.width < MIN_SAFE_ZONE_WIDTH - 1e-4) {
    console.warn(
      `[DEV][BossFairness] ${label} 安全区宽度 ${zone.width.toFixed(1)}px < ${MIN_SAFE_ZONE_WIDTH}px`,
    );
  }
}

export function checkSafeZonePlayerDistance(
  phaseIndex: number,
  label: string,
  zone: BossSafeZone,
  playerX: number,
  playerY: number,
): void {
  if (!import.meta.env.DEV) return;
  if (phaseIndex < 1) return;
  const dist = distancePointToRect(playerX, playerY, zone);
  if (dist < MIN_SAFE_ZONE_PLAYER_DIST - 1e-4) {
    console.warn(
      `[DEV][BossFairness] 第 ${phaseIndex + 1} 阶段 ${label} 安全区距玩家 ${dist.toFixed(1)}px < ${MIN_SAFE_ZONE_PLAYER_DIST}px`,
    );
  }
}

export function checkDuplicateMoveHit(moveId: number, label: string): void {
  if (!import.meta.env.DEV) return;
  console.warn(
    `[DEV][BossFairness] 招式 #${moveId} (${label}) 试图再次扣血，已被单招最多扣 1 心规则拦截`,
  );
}

export interface PickSafeZoneOptions {
  visibleLeft: number;
  visibleRight: number;
  playableTop: number;
  playableBottom: number;
  playerX: number;
  playerY: number;
  phaseIndex: number;
  zoneWidth?: number;
  zoneHeight?: number;
  /** Optional Y band to keep clear (e.g. sweep hitbox band) */
  forbiddenBand?: { top: number; bottom: number };
}

/**
 * Picks a guaranteed safe rectangle inside the visible Boss arena:
 * - width >= 90px (defaults to 124px)
 * - avoids forbiddenBand if supplied (falling back to largest available vertical band)
 * - in phase 2 & 3, nearest edge distance from player is >= 120px
 */
export function pickSafeZoneRect(opts: PickSafeZoneOptions): BossSafeZone {
  const width = Math.max(MIN_SAFE_ZONE_WIDTH, opts.zoneWidth ?? 124);
  const fullHeight = Math.max(60, opts.playableBottom - opts.playableTop);
  const targetHeight = Math.min(fullHeight - 8, opts.zoneHeight ?? 104);

  const minX = opts.visibleLeft + 24;
  const maxX = Math.max(minX, opts.visibleRight - 24 - width);

  // Determine vertical candidate bands outside forbiddenBand
  const bands: Array<{ top: number; bottom: number }> = [];
  if (opts.forbiddenBand) {
    const upperH = opts.forbiddenBand.top - opts.playableTop;
    const lowerH = opts.playableBottom - opts.forbiddenBand.bottom;
    if (upperH >= Math.min(targetHeight, 76)) {
      bands.push({ top: opts.playableTop + 4, bottom: opts.forbiddenBand.top - 4 });
    }
    if (lowerH >= Math.min(targetHeight, 76)) {
      bands.push({ top: opts.forbiddenBand.bottom + 4, bottom: opts.playableBottom - 4 });
    }
  }
  if (bands.length === 0) {
    bands.push({ top: opts.playableTop + 4, bottom: opts.playableBottom - 4 });
  }

  // Prefer the band further from playerY
  bands.sort((a, b) => {
    const ca = (a.top + a.bottom) / 2;
    const cb = (b.top + b.bottom) / 2;
    return Math.abs(cb - opts.playerY) - Math.abs(ca - opts.playerY);
  });
  const chosenBand = bands[0];
  const height = Math.max(48, Math.min(targetHeight, chosenBand.bottom - chosenBand.top));
  const y =
    Math.abs(chosenBand.top - opts.playerY) > Math.abs(chosenBand.bottom - opts.playerY)
      ? chosenBand.top
      : Math.max(chosenBand.top, chosenBand.bottom - height);

  // Choose X on the roomier side relative to playerX, ensuring distance >= 120px in P2/P3
  const requiredDist = opts.phaseIndex >= 1 ? MIN_SAFE_ZONE_PLAYER_DIST + 16 : 0;
  const leftSpace = opts.playerX - minX;
  const rightSpace = maxX + width - opts.playerX;

  const candidates: number[] = [];
  // Right side candidate
  const rightMinX = opts.playerX + requiredDist;
  if (rightMinX <= maxX) {
    const rx = Math.min(maxX, rightMinX + Math.max(0, (maxX - rightMinX) * 0.28));
    candidates.push(rx);
  }
  // Left side candidate
  const leftMaxX = opts.playerX - requiredDist - width;
  if (leftMaxX >= minX) {
    const lx = Math.max(minX, leftMaxX - Math.max(0, (leftMaxX - minX) * 0.28));
    candidates.push(lx);
  }

  let x: number;
  if (candidates.length > 0) {
    // Pick the roomier side with a deterministic-feel slight bias away from player
    if (candidates.length === 2) {
      x = rightSpace >= leftSpace ? candidates[0] : candidates[1];
    } else {
      x = candidates[0];
    }
  } else {
    // Fallback to whichever edge is furthest from playerX
    x = Math.abs(minX - opts.playerX) > Math.abs(maxX + width - opts.playerX) ? minX : maxX;
  }

  return { x, y, width, height };
}

export function circleIntersectsRect(
  cx: number,
  cy: number,
  radius: number,
  rect: BossSafeZone,
): boolean {
  const nearestX = Math.max(rect.x, Math.min(cx, rect.x + rect.width));
  const nearestY = Math.max(rect.y, Math.min(cy, rect.y + rect.height));
  const dx = cx - nearestX;
  const dy = cy - nearestY;
  return dx * dx + dy * dy < radius * radius;
}
