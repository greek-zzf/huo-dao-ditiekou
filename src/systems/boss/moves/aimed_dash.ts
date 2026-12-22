import Phaser from 'phaser';
import { playSfx } from '../../AssetManager';
import type { BubbleAvoidRect } from '../../LineManager';
import {
  checkSafeZonePlayerDistance,
  checkSafeZoneWidth,
  checkTelegraphDuration,
  distancePointToRect,
} from '../fairness';
import type {
  BossHitResult,
  BossMoveContext,
  BossMoveInstance,
  BossMoveState,
  BossSafeZone,
} from '../types';
import { createKnightVisual } from './formation';
import type { KnightVisual } from './formation';

export interface AimedDashMoveOptions {
  id: number;
  phaseIndex: number;
  roundInPhase: number;
  totalInPhase: number;
  direction: 1 | -1;
  telegraphSec: number;
  speed: number;
  warnLineWidth: number;
  label?: string;
}

function distPointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-4) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / lenSq));
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}

export class AimedDashMove implements BossMoveInstance {
  public readonly id: number;
  public readonly type = 'aimed_dash' as const;
  public readonly phaseIndex: number;
  public readonly safeZone: BossSafeZone;
  public state: BossMoveState = 'telegraph';
  public hasHitPlayer = false;

  private readonly roundInPhase: number;
  private readonly totalInPhase: number;
  private readonly direction: 1 | -1;
  private readonly speed: number;
  private readonly warnLineWidth: number;
  private readonly label: string;

  private readonly startX: number;
  private readonly startY: number;
  private readonly endX: number;
  private readonly endY: number;
  private readonly dirX: number;
  private readonly dirY: number;
  private readonly totalDist: number;

  private telegraphRemainingSec: number;
  private travelled = 0;
  private startedActive = false;
  private countdownSec: number;

  private readonly riderVisual: KnightVisual;
  private readonly graphics: Phaser.GameObjects.Graphics;
  private readonly riderHitW: number;
  private readonly riderHitH: number;
  private readonly riderHeight: number;
  /** Lifts tall riders so that their wheels, which do the hitting, follow the red line. */
  private readonly bodyShiftY: number;
  private curX: number;
  private curY: number;

  constructor(ctx: BossMoveContext, opts: AimedDashMoveOptions) {
    this.id = opts.id;
    this.phaseIndex = opts.phaseIndex;
    this.roundInPhase = opts.roundInPhase;
    this.totalInPhase = opts.totalInPhase;
    this.direction = opts.direction;
    this.speed = opts.speed;
    this.warnLineWidth = opts.warnLineWidth;
    this.label = opts.label ?? `aimed_dash#${opts.id}`;
    this.telegraphRemainingSec = opts.telegraphSec;
    this.countdownSec = 30 - (opts.roundInPhase - 1) * 4;

    checkTelegraphDuration(this.label, opts.telegraphSec);

    const cfg = ctx.bossBike.config;
    this.riderHeight = cfg.height;
    this.riderHitW = cfg.width * 0.85 * cfg.hitboxScale[0];
    this.riderHitH = cfg.height * 0.85 * cfg.hitboxScale[1];

    this.bodyShiftY = Math.max(0, this.riderHeight / 2 - this.riderHitH / 2 - 24);

    // Spawn just inside opposite arena edge with slight vertical angle aimed squarely through player
    const edgePad = cfg.width * 0.45;
    this.startX = this.direction === -1 ? ctx.arenaRight - edgePad : ctx.arenaLeft + edgePad;
    const verticalOffsetPattern = [0, -68, 68, -42, 52];
    const vOff = verticalOffsetPattern[(opts.roundInPhase - 1) % verticalOffsetPattern.length];
    this.startY = Phaser.Math.Clamp(
      ctx.playerY + vOff,
      ctx.playableTop + cfg.height * 0.45,
      ctx.playableBottom - cfg.height * 0.45,
    );

    const rawDx = ctx.playerX - this.startX;
    const rawDy = ctx.playerY - this.startY;
    const rawLen = Math.max(1, Math.hypot(rawDx, rawDy));
    this.dirX = rawDx / rawLen;
    this.dirY = rawDy / rawLen;

    // Extend ray all the way past the opposite edge
    const targetExitX =
      this.direction === -1 ? ctx.arenaLeft - cfg.width : ctx.arenaRight + cfg.width;
    const scaleT = Math.abs(this.dirX) > 0.05 ? (targetExitX - this.startX) / this.dirX : 1500;
    this.endX = this.startX + this.dirX * Math.max(600, scaleT);
    this.endY = Phaser.Math.Clamp(
      this.startY + this.dirY * Math.max(600, scaleT),
      ctx.playableTop - 80,
      ctx.playableBottom + 80,
    );
    this.totalDist = Math.hypot(this.endX - this.startX, this.endY - this.startY);

    this.curX = this.startX;
    this.curY = this.startY;

    this.safeZone = this.pickLineSafeZone(ctx);
    checkSafeZoneWidth(this.label, this.safeZone);
    checkSafeZonePlayerDistance(
      opts.phaseIndex,
      this.label,
      this.safeZone,
      ctx.playerX,
      ctx.playerY,
    );

    this.riderVisual = createKnightVisual(
      ctx.scene,
      cfg,
      this.startX,
      this.startY - this.bodyShiftY,
      this.direction,
      this.countdownSec,
      true,
      36,
    );
    this.graphics = ctx.scene.add.graphics().setDepth(85);
    this.drawTelegraph(ctx.scene.time.now);
  }

  private pickLineSafeZone(ctx: BossMoveContext): BossSafeZone {
    const zoneW = 124;
    const zoneH = 96;
    const minX = ctx.visibleLeft + 24;
    const maxX = Math.max(minX, ctx.visibleRight - 24 - zoneW);
    const minY = ctx.playableTop + 6;
    const maxY = Math.max(minY, ctx.playableBottom - 6 - zoneH);

    // Candidate corners far from both the aimed line and player (distance >= 120px)
    const xs = [minX, (minX + maxX) / 2, maxX];
    const ys = [minY, maxY];
    let best: BossSafeZone = { x: minX, y: minY, width: zoneW, height: zoneH };
    let bestScore = -Infinity;

    for (const cx of xs) {
      for (const cy of ys) {
        const rect: BossSafeZone = { x: cx, y: cy, width: zoneW, height: zoneH };
        const pDist = distancePointToRect(ctx.playerX, ctx.playerY, rect);
        const lineDist = distPointToSegment(
          cx + zoneW / 2,
          cy + zoneH / 2,
          this.startX,
          this.startY,
          this.endX,
          this.endY,
        );
        const valid = pDist >= 120 && lineDist >= Math.max(zoneW, zoneH) * 0.65;
        const score = (valid ? 1000 : 0) + lineDist * 2 + Math.min(240, pDist);
        if (score > bestScore) {
          bestScore = score;
          best = rect;
        }
      }
    }
    return best;
  }

  public getHeadlight(): { x: number; y: number; dir: 1 | -1 } | null {
    return this.state === 'done' ? null : { x: this.curX, y: this.curY, dir: this.direction };
  }

  public isTelegraphing(): boolean {
    return this.state === 'telegraph';
  }

  public isActive(): boolean {
    return this.state === 'active';
  }

  public isBodyBusy(): boolean {
    return false;
  }

  public hasStartedActive(): boolean {
    return this.startedActive;
  }

  public hasCrossedMidline(): boolean {
    return this.travelled >= this.totalDist * 0.5;
  }

  public extendTelegraph(extraSec: number): boolean {
    if (this.state !== 'telegraph') return false;
    this.telegraphRemainingSec += extraSec;
    return true;
  }

  public update(dtSec: number, ctx: BossMoveContext): void {
    if (this.state === 'done') return;

    this.countdownSec = Math.max(0, this.countdownSec - dtSec);
    this.riderVisual.setCountdown(this.countdownSec, true);

    if (this.state === 'telegraph') {
      this.telegraphRemainingSec -= dtSec;
      const shake = Math.sin(ctx.scene.time.now * 0.06) * 3;
      this.riderVisual.setPosition(this.startX + shake, this.startY - this.bodyShiftY);
      this.drawTelegraph(ctx.scene.time.now);

      if (this.telegraphRemainingSec <= 0) {
        this.state = 'active';
        this.startedActive = true;
        this.travelled = 0;
        this.graphics.clear();
        playSfx(ctx.scene, ctx.bossBike.config.sfx, { volume: 0.68 });
      }
      return;
    }

    this.travelled += this.speed * dtSec;
    this.curX = this.startX + this.dirX * this.travelled;
    this.curY = this.startY + this.dirY * this.travelled;
    this.riderVisual.setPosition(this.curX, this.curY - this.bodyShiftY);

    if (this.travelled >= this.totalDist) {
      this.state = 'done';
      this.riderVisual.destroy();
    }
  }

  public checkPlayerHit(
    playerBox: Phaser.Geom.Rectangle,
    _ctx: BossMoveContext,
  ): BossHitResult | null {
    if (this.state !== 'active' || this.hasHitPlayer) return null;

    const footY = this.curY - this.bodyShiftY + this.riderHeight / 2;
    const rBox = new Phaser.Geom.Rectangle(
      this.curX - this.riderHitW / 2,
      footY - this.riderHitH,
      this.riderHitW,
      this.riderHitH,
    );
    if (Phaser.Geom.Intersects.RectangleToRectangle(playerBox, rBox)) {
      this.hasHitPlayer = true;
      return {
        hitX: this.curX,
        hitY: rBox.centerY,
        moveId: this.id,
        phaseIndex: this.phaseIndex,
        source: 'aimed_dash',
      };
    }
    return null;
  }

  private drawTelegraph(nowMs: number): void {
    const g = this.graphics;
    g.clear();
    const urgent = this.telegraphRemainingSec <= 0.3;
    const pulse = urgent
      ? 0.78 + Math.abs(Math.sin(nowMs * 0.032)) * 0.22
      : 0.62 + Math.abs(Math.sin(nowMs * 0.018)) * 0.3;

    // Soft outer halo so thin red line stays unmistakable on dark & busy backgrounds
    g.lineStyle(this.warnLineWidth + 6, 0x991b1b, pulse * 0.35);
    g.lineBetween(this.startX, this.startY, this.endX, this.endY);

    // Core thin red laser line
    g.lineStyle(this.warnLineWidth, urgent ? 0xfef08a : 0xef4444, pulse);
    g.lineBetween(this.startX, this.startY, this.endX, this.endY);

    // Small numbered origin indicator near edge
    g.fillStyle(0xdc2626, 0.95);
    g.fillCircle(this.startX, this.startY, 9);
    g.lineStyle(2, 0xfef08a, 1);
    g.strokeCircle(this.startX, this.startY, 9);

    void this.roundInPhase;
    void this.totalInPhase;
  }

  public getAvoidRects(): BubbleAvoidRect[] {
    return [];
  }

  public drawDebug(
    g: Phaser.GameObjects.Graphics,
    playerX: number,
    playerY: number,
  ): void {
    g.fillStyle(0x22d3ee, 0.14);
    g.fillRect(this.safeZone.x, this.safeZone.y, this.safeZone.width, this.safeZone.height);
    g.lineStyle(2, 0x22d3ee, 0.95);
    g.strokeRect(this.safeZone.x, this.safeZone.y, this.safeZone.width, this.safeZone.height);

    const nx = Phaser.Math.Clamp(playerX, this.safeZone.x, this.safeZone.x + this.safeZone.width);
    const ny = Phaser.Math.Clamp(playerY, this.safeZone.y, this.safeZone.y + this.safeZone.height);
    const dist = distancePointToRect(playerX, playerY, this.safeZone);
    g.lineStyle(1.5, dist >= 120 ? 0x4ade80 : 0xf87171, 0.9);
    g.lineBetween(playerX, playerY, nx, ny);
  }

  public destroy(): void {
    this.graphics.destroy();
    this.riderVisual.destroy();
  }
}
