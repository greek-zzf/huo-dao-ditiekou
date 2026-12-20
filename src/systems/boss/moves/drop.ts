import Phaser from 'phaser';
import { hasTexture, playSfx } from '../../AssetManager';
import type { BubbleAvoidRect } from '../../LineManager';
import {
  checkSafeZonePlayerDistance,
  checkSafeZoneWidth,
  checkTelegraphDuration,
  circleIntersectsRect,
  distancePointToRect,
  pickSafeZoneRect,
} from '../fairness';
import type {
  BossHitResult,
  BossMoveContext,
  BossMoveInstance,
  BossMoveState,
  BossSafeZone,
} from '../types';

export interface DropTarget {
  x: number;
  y: number;
  radius: number;
  spriteKey: string;
  landed: boolean;
  fallVisual?: Phaser.GameObjects.Image | Phaser.GameObjects.Rectangle;
}

export interface DropMoveOptions {
  id: number;
  phaseIndex: number;
  telegraphSec: number;
  obstacleDurationSec: number;
  radius: number;
  sprites: string[];
  fallbackSprite: string;
  targets: Array<{ x: number; y: number }>;
  safeZone: BossSafeZone;
  label?: string;
  /** Optional shared hit lock (used when linked to a parent sweep move) */
  isParentHit?: () => boolean;
  onParentHit?: (hit: BossHitResult) => void;
  /** Keeps drop move alive slightly longer after landing so player sees impact settle */
  settleAfterLandSec?: number;
  /** When true, bypasses phase 2/3 distance check (used for single linked sub-drops spawned behind sweep) */
  skipDistanceWarn?: boolean;
}

const FALL_DURATION_SEC = 0.14;
const ACTIVE_HIT_WINDOW_SEC = 0.08;
let spriteCycleIdx = 0;

export function resolveDropCargoSprite(
  scene: Phaser.Scene,
  sprites: string[],
  fallbackSprite: string,
): string {
  const available = sprites.filter((key) => hasTexture(scene, key));
  if (available.length > 0) {
    const picked = available[spriteCycleIdx % available.length];
    spriteCycleIdx += 1;
    return picked;
  }
  return fallbackSprite;
}

export function planDropWaveTargets(params: {
  countPerWave: number;
  aimedPerWave: number;
  radius: number;
  phaseIndex: number;
  playerX: number;
  playerY: number;
  visibleLeft: number;
  visibleRight: number;
  playableTop: number;
  playableBottom: number;
}): { targets: Array<{ x: number; y: number }>; safeZone: BossSafeZone } {
  const {
    countPerWave,
    aimedPerWave,
    radius,
    phaseIndex,
    playerX,
    playerY,
    visibleLeft,
    visibleRight,
    playableTop,
    playableBottom,
  } = params;

  const minX = visibleLeft + radius + 16;
  const maxX = Math.max(minX, visibleRight - radius - 16);
  const minY = playableTop + radius + 8;
  const maxY = Math.max(minY, playableBottom - radius - 8);

  const safeZone = pickSafeZoneRect({
    visibleLeft,
    visibleRight,
    playableTop,
    playableBottom,
    playerX,
    playerY,
    phaseIndex,
    zoneWidth: 124,
    zoneHeight: 112,
  });

  const targets: Array<{ x: number; y: number }> = [];

  // 1. Place aimed shadows on player's current position first (keep safe zone guaranteed clear)
  const aimedCount = Math.min(aimedPerWave, countPerWave);
  for (let i = 0; i < aimedCount; i++) {
    let ax = Phaser.Math.Clamp(playerX + i * 28, minX, maxX);
    let ay = Phaser.Math.Clamp(playerY, minY, maxY);
    if (circleIntersectsRect(ax, ay, radius + 4, safeZone)) {
      ax = Phaser.Math.Clamp(
        playerX < safeZone.x ? safeZone.x - radius - 10 : safeZone.x + safeZone.width + radius + 10,
        minX,
        maxX,
      );
    }
    targets.push({ x: ax, y: ay });
  }

  // 2. Scatter remaining shadows across visible arena, avoiding safeZone strictly
  const remaining = Math.max(0, countPerWave - targets.length);
  for (let i = 0; i < remaining; i++) {
    let placed = false;
    const minSpacing = radius * 1.85;
    for (let attempt = 0; attempt < 40; attempt++) {
      // Spread across arena horizontal thirds so the whole screen feels pressured
      const bandLeft = minX + ((maxX - minX) * i) / Math.max(1, remaining);
      const bandRight = minX + ((maxX - minX) * (i + 1)) / Math.max(1, remaining);
      const useBand = attempt < 18;
      const cx = useBand
        ? bandLeft + Math.random() * Math.max(10, bandRight - bandLeft)
        : minX + Math.random() * Math.max(10, maxX - minX);
      const cy = minY + Math.random() * Math.max(10, maxY - minY);

      if (circleIntersectsRect(cx, cy, radius + 6, safeZone)) continue;

      const relax = attempt > 24 ? radius * 1.15 : minSpacing;
      const overlapsOther = targets.some(
        (t) => Math.hypot(t.x - cx, t.y - cy) < relax,
      );
      if (!overlapsOther) {
        targets.push({ x: cx, y: cy });
        placed = true;
        break;
      }
    }

    if (!placed) {
      // Deterministic fallback outside safeZone
      const farLeftX = safeZone.x - radius - 26;
      const farRightX = safeZone.x + safeZone.width + radius + 26;
      const fx =
        farLeftX >= minX && (i % 2 === 0 || farRightX > maxX)
          ? farLeftX
          : Phaser.Math.Clamp(farRightX, minX, maxX);
      const fy = Phaser.Math.Clamp(minY + ((maxY - minY) * ((i + 1) / (remaining + 1))), minY, maxY);
      targets.push({ x: fx, y: fy });
    }
  }

  return { targets, safeZone };
}

export class DropMove implements BossMoveInstance {
  public readonly id: number;
  public readonly type = 'drop' as const;
  public readonly phaseIndex: number;
  public readonly safeZone: BossSafeZone;
  public state: BossMoveState = 'telegraph';
  public hasHitPlayer = false;

  private readonly scene: Phaser.Scene;
  private readonly telegraphTotalSec: number;
  private telegraphRemainingSec: number;
  private fallElapsedSec = 0;
  private impactElapsedSec = 0;
  private landedAll = false;
  private readonly obstacleDurationSec: number;
  private readonly settleAfterLandSec: number;
  private readonly label: string;
  private readonly isParentHit?: () => boolean;
  private readonly onParentHit?: (hit: BossHitResult) => void;

  private readonly targets: DropTarget[];
  private readonly graphics: Phaser.GameObjects.Graphics;
  private readonly labelTexts: Phaser.GameObjects.Text[] = [];

  constructor(ctx: BossMoveContext, opts: DropMoveOptions) {
    this.id = opts.id;
    this.phaseIndex = opts.phaseIndex;
    this.scene = ctx.scene;
    this.safeZone = opts.safeZone;
    this.telegraphTotalSec = opts.telegraphSec;
    this.telegraphRemainingSec = opts.telegraphSec;
    this.obstacleDurationSec = opts.obstacleDurationSec;
    this.settleAfterLandSec = opts.settleAfterLandSec ?? 0;
    this.label = opts.label ?? `drop#${opts.id}`;
    this.isParentHit = opts.isParentHit;
    this.onParentHit = opts.onParentHit;

    checkTelegraphDuration(this.label, opts.telegraphSec);
    checkSafeZoneWidth(this.label, opts.safeZone);
    if (!opts.skipDistanceWarn) {
      checkSafeZonePlayerDistance(
        opts.phaseIndex,
        this.label,
        opts.safeZone,
        ctx.playerX,
        ctx.playerY,
      );
    }

    this.targets = opts.targets.map((pt) => ({
      x: pt.x,
      y: pt.y,
      radius: opts.radius,
      spriteKey: resolveDropCargoSprite(ctx.scene, opts.sprites, opts.fallbackSprite),
      landed: false,
    }));

    this.graphics = ctx.scene.add.graphics().setDepth(84);

    for (const t of this.targets) {
      const txt = ctx.scene.add
        .text(t.x, t.y - 2, '落货!', {
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#fef08a',
          stroke: '#7f1d1d',
          strokeThickness: 3,
        })
        .setOrigin(0.5)
        .setDepth(85);
      this.labelTexts.push(txt);
    }

    this.drawTelegraph();
  }

  public isTelegraphing(): boolean {
    return this.state === 'telegraph';
  }

  public isActive(): boolean {
    return this.state === 'active' && !this.landedAll;
  }

  public isBodyBusy(): boolean {
    return false;
  }

  public hasStartedActive(): boolean {
    return this.state !== 'telegraph';
  }

  public hasCrossedMidline(): boolean {
    return this.state !== 'telegraph';
  }

  public extendTelegraph(extraSec: number): boolean {
    if (this.state !== 'telegraph') return false;
    this.telegraphRemainingSec += extraSec;
    return true;
  }

  public update(dtSec: number, ctx: BossMoveContext): void {
    if (this.state === 'done') return;

    if (this.state === 'telegraph') {
      this.telegraphRemainingSec -= dtSec;
      this.drawTelegraph();
      if (this.telegraphRemainingSec <= 0) {
        this.state = 'active';
        this.fallElapsedSec = 0;
        this.spawnFallingSprites();
        for (const txt of this.labelTexts) {
          txt.setVisible(false);
        }
      }
      return;
    }

    if (this.state === 'active') {
      if (!this.landedAll) {
        this.fallElapsedSec += dtSec;
        const progress = Phaser.Math.Clamp(this.fallElapsedSec / FALL_DURATION_SEC, 0, 1);
        this.drawTelegraph(1);

        for (const t of this.targets) {
          if (t.fallVisual) {
            const startY = t.y - 190;
            const eased = progress * progress;
            t.fallVisual.setY(Phaser.Math.Linear(startY, t.y, eased));
            t.fallVisual.setScale(Phaser.Math.Linear(0.75, 1.0, eased));
          }
        }

        if (progress >= 1) {
          this.landedAll = true;
          this.impactElapsedSec = 0;
          this.graphics.clear();
          for (const t of this.targets) {
            t.landed = true;
            t.fallVisual?.destroy();
            t.fallVisual = undefined;
            ctx.world.addTemporaryCargoObstacle(
              t.x,
              t.y,
              ctx.segment.id,
              t.spriteKey,
              this.obstacleDurationSec,
            );
          }
          playSfx(this.scene, 'sfx_cargo_drop', { volume: 0.72 });
        }
      } else {
        this.impactElapsedSec += dtSec;
        if (this.impactElapsedSec >= Math.max(ACTIVE_HIT_WINDOW_SEC, this.settleAfterLandSec)) {
          this.state = 'done';
          this.destroyVisuals();
        }
      }
    }
  }

  public checkPlayerHit(
    playerBox: Phaser.Geom.Rectangle,
    _ctx: BossMoveContext,
  ): BossHitResult | null {
    if (this.state !== 'active' || !this.landedAll) return null;
    if (this.impactElapsedSec > ACTIVE_HIT_WINDOW_SEC) return null;
    if (this.hasHitPlayer || this.isParentHit?.()) return null;

    const pRect: BossSafeZone = {
      x: playerBox.x,
      y: playerBox.y,
      width: playerBox.width,
      height: playerBox.height,
    };

    for (const t of this.targets) {
      if (circleIntersectsRect(t.x, t.y, t.radius * 0.9, pRect)) {
        this.hasHitPlayer = true;
        const hit: BossHitResult = {
          hitX: t.x,
          hitY: t.y,
          moveId: this.id,
          phaseIndex: this.phaseIndex,
          source: 'drop',
        };
        this.onParentHit?.(hit);
        return hit;
      }
    }
    return null;
  }

  public getAvoidRects(): BubbleAvoidRect[] {
    if (this.state === 'done' || this.landedAll) return [];
    return this.targets.map((t) => ({
      x: t.x - t.radius - 4,
      y: t.y - t.radius - 4,
      w: t.radius * 2 + 8,
      h: t.radius * 2 + 8,
    }));
  }

  public drawDebug(
    g: Phaser.GameObjects.Graphics,
    playerX: number,
    playerY: number,
  ): void {
    // Guaranteed safe zone (cyan)
    g.fillStyle(0x22d3ee, 0.16);
    g.fillRect(this.safeZone.x, this.safeZone.y, this.safeZone.width, this.safeZone.height);
    g.lineStyle(2, 0x22d3ee, 0.95);
    g.strokeRect(this.safeZone.x, this.safeZone.y, this.safeZone.width, this.safeZone.height);

    // Distance line in Phase 2/3
    if (this.phaseIndex >= 1) {
      const nx = Phaser.Math.Clamp(playerX, this.safeZone.x, this.safeZone.x + this.safeZone.width);
      const ny = Phaser.Math.Clamp(playerY, this.safeZone.y, this.safeZone.y + this.safeZone.height);
      const dist = distancePointToRect(playerX, playerY, this.safeZone);
      g.lineStyle(1.5, dist >= 120 ? 0x4ade80 : 0xf87171, 0.9);
      g.lineBetween(playerX, playerY, nx, ny);
    }

    // Drop hazard circles
    g.lineStyle(2, 0xf87171, 0.9);
    for (const t of this.targets) {
      if (!t.landed) {
        g.strokeCircle(t.x, t.y, t.radius * 0.9);
      }
    }
  }

  private drawTelegraph(forceProgress?: number): void {
    const g = this.graphics;
    g.clear();
    const denom = Math.max(0.01, this.telegraphTotalSec);
    const progress =
      forceProgress ?? Phaser.Math.Clamp(1 - this.telegraphRemainingSec / denom, 0, 1);
    const pulse = 0.22 + Math.abs(Math.sin(this.scene.time.now * 0.016)) * 0.2;

    for (const t of this.targets) {
      // Base red shadow circle
      g.fillStyle(0x991b1b, pulse);
      g.fillCircle(t.x, t.y, t.radius);

      // Outer border
      g.lineStyle(2.5, 0xfef08a, 0.95);
      g.strokeCircle(t.x, t.y, t.radius);

      // Expanding inner fill showing exact impact moment
      const fillR = Math.max(4, t.radius * progress);
      g.fillStyle(0xef4444, 0.35 + progress * 0.28);
      g.fillCircle(t.x, t.y, fillR);

      // Falling target cross
      g.lineStyle(1.5, 0xfef08a, 0.65);
      g.lineBetween(t.x - 8, t.y, t.x + 8, t.y);
      g.lineBetween(t.x, t.y - 8, t.x, t.y + 8);
    }
  }

  private spawnFallingSprites(): void {
    for (const t of this.targets) {
      const size = t.radius * 1.45;
      if (hasTexture(this.scene, t.spriteKey)) {
        const img = this.scene.add
          .image(t.x, t.y - 190, t.spriteKey)
          .setDisplaySize(size, size)
          .setDepth(86);
        t.fallVisual = img;
      } else {
        const box = this.scene.add
          .rectangle(t.x, t.y - 190, size * 0.85, size * 0.72, 0xf97316)
          .setStrokeStyle(2, 0x0f172a)
          .setDepth(86);
        t.fallVisual = box;
      }
    }
  }

  private destroyVisuals(): void {
    this.graphics.clear();
    for (const txt of this.labelTexts) {
      txt.setVisible(false);
    }
    for (const t of this.targets) {
      t.fallVisual?.destroy();
      t.fallVisual = undefined;
    }
  }

  public destroy(): void {
    this.graphics.destroy();
    for (const txt of this.labelTexts) {
      txt.destroy();
    }
    this.labelTexts.length = 0;
    for (const t of this.targets) {
      t.fallVisual?.destroy();
      t.fallVisual = undefined;
    }
  }
}
