import Phaser from 'phaser';
import type { BossDropBehindConfig } from '../../../types';
import { playSfx } from '../../AssetManager';
import { addText } from '../../TextStyle';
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

export interface SweepMoveOptions {
  id: number;
  phaseIndex: number;
  roundInPhase: number;
  totalInPhase: number;
  direction: 1 | -1;
  telegraphSec: number;
  speed: number;
  dropBehind?: BossDropBehindConfig;
  safeZoneOverride?: BossSafeZone;
  /** Centre of the lane to sweep; defaults to the player's height. */
  bandCenterY?: number;
  /** Right edge of the drivable part of the arena; defaults to the arena edge. */
  rightLimitX?: number;
  skipDistanceWarn?: boolean;
  label?: string;
}

export class SweepMove implements BossMoveInstance {
  public readonly id: number;
  public readonly type = 'sweep' as const;
  public readonly phaseIndex: number;
  public readonly safeZone: BossSafeZone;
  public state: BossMoveState = 'telegraph';
  public hasHitPlayer = false;

  private readonly roundInPhase: number;
  private readonly totalInPhase: number;
  private readonly direction: 1 | -1;
  private readonly speed: number;
  private readonly dropBehind?: BossDropBehindConfig;
  private readonly bossName: string;
  private readonly label: string;

  private telegraphRemainingSec: number;
  private extraPostClaimDelaySec = 0;
  private bodyClaimed = false;
  private bodyExited = false;
  private crossedMidline = false;
  private startedActive = false;

  private readonly sweepY: number;
  private readonly dashBandCenterY: number;
  private readonly dashBandHeight: number;
  private readonly startX: number;
  private readonly finishX: number;
  private readonly arenaLeft: number;
  private readonly arenaRight: number;
  private readonly dropThresholds: number[];
  private nextDropThresholdIdx = 0;

  private readonly dashGraphics: Phaser.GameObjects.Graphics;
  private readonly dashLabel: Phaser.GameObjects.Text;

  constructor(ctx: BossMoveContext, opts: SweepMoveOptions) {
    this.id = opts.id;
    this.phaseIndex = opts.phaseIndex;
    this.roundInPhase = opts.roundInPhase;
    this.totalInPhase = opts.totalInPhase;
    this.direction = opts.direction;
    this.speed = opts.speed;
    this.dropBehind = opts.dropBehind;
    this.bossName = ctx.bossName;
    this.label = opts.label ?? `sweep#${opts.id}`;
    this.telegraphRemainingSec = opts.telegraphSec;

    checkTelegraphDuration(this.label, opts.telegraphSec);

    const bike = ctx.bossBike;
    const hb = ctx.getBikeHitbox(bike);
    const minY = bike.config.hitboxBottomAligned && bike.bodyImage
      ? ctx.playableTop + hb.height + 8 - bike.visualHeight / 2
      : ctx.playableTop + bike.visualHeight / 2 + 12;
    const maxY = Math.max(minY + 4, ctx.playableBottom - bike.visualHeight / 2 - 8);
    const hbHeight = Math.max(hb.height, bike.visualHeight * 0.44);
    this.dashBandHeight = hbHeight;
    // Align band center with the bottom-aligned hitbox when bike sprite exists
    const footOffset = bike.config.hitboxBottomAligned && bike.bodyImage
      ? bike.visualHeight / 2 - hb.height / 2
      : 0;
    this.sweepY =
      opts.bandCenterY !== undefined
        ? opts.bandCenterY - footOffset
        : Phaser.Math.Clamp(ctx.playerY, minY, maxY);
    this.dashBandCenterY = this.sweepY + footOffset;

    this.arenaLeft = ctx.arenaLeft;
    this.arenaRight = opts.rightLimitX ?? ctx.arenaRight;
    this.startX =
      this.direction === -1
        ? this.arenaRight - bike.visualWidth * 0.48
        : ctx.arenaLeft + bike.visualWidth * 0.48;
    this.finishX =
      this.direction === -1
        ? ctx.arenaLeft - bike.visualWidth * 0.55
        : opts.rightLimitX !== undefined
          ? opts.rightLimitX - bike.visualWidth * 0.48
          : ctx.arenaRight + bike.visualWidth * 0.55;

    this.safeZone =
      opts.safeZoneOverride ??
      pickSafeZoneRect({
        visibleLeft: ctx.visibleLeft,
        visibleRight: ctx.visibleRight,
        playableTop: ctx.playableTop,
        playableBottom: ctx.playableBottom,
        playerX: ctx.playerX,
        playerY: ctx.playerY,
        phaseIndex: opts.phaseIndex,
        zoneWidth: 124,
        zoneHeight: 100,
        forbiddenBand: {
          top: this.dashBandCenterY - this.dashBandHeight / 2 - 6,
          bottom: this.dashBandCenterY + this.dashBandHeight / 2 + 6,
        },
      });

    checkSafeZoneWidth(this.label, this.safeZone);
    if (!opts.skipDistanceWarn) {
      checkSafeZonePlayerDistance(
        opts.phaseIndex,
        this.label,
        this.safeZone,
        ctx.playerX,
        ctx.playerY,
      );
    }

    const dropCount = this.dropBehind?.count ?? 0;
    this.dropThresholds = [];
    for (let i = 0; i < dropCount; i++) {
      this.dropThresholds.push((i + 1) / (dropCount + 1));
    }

    this.dashGraphics = ctx.scene.add.graphics().setDepth(86);
    const arrow = this.direction === -1 ? '◀◀◀' : '▶▶▶';
    const labelStr = `${arrow} ${this.bossName}横扫预警 (${this.roundInPhase}/${this.totalInPhase}) ${arrow}`;
    this.dashLabel = addText(
      ctx.scene,
      (ctx.arenaLeft + ctx.arenaRight) / 2,
      this.dashBandCenterY,
      labelStr,
      {
        fontSize: '18px',
        color: '#fef08a',
        backgroundColor: '#7f1d1dcc',
        padding: { x: 10, y: 4 },
      },
    )
      .setOrigin(0.5)
      .setDepth(87);

    if (!ctx.isBodyBusy()) {
      this.claimBody(ctx);
    }
    this.drawDashLine(ctx);
  }

  public isTelegraphing(): boolean {
    return this.state === 'telegraph';
  }

  public isActive(): boolean {
    return this.state === 'active' && !this.bodyExited;
  }

  public isBodyBusy(): boolean {
    return this.state === 'active' && !this.bodyExited;
  }

  public hasStartedActive(): boolean {
    return this.startedActive;
  }

  public hasCrossedMidline(): boolean {
    return this.crossedMidline;
  }

  public extendTelegraph(extraSec: number): boolean {
    if (this.state !== 'telegraph') return false;
    this.telegraphRemainingSec += extraSec;
    if (!this.bodyClaimed) {
      // Ensure shout still buys real extra reaction time after previous sweep finishes exiting
      this.extraPostClaimDelaySec += extraSec;
    }
    return true;
  }

  public update(dtSec: number, ctx: BossMoveContext): void {
    if (this.state === 'done') return;

    if (this.state === 'telegraph') {
      this.telegraphRemainingSec -= dtSec;

      if (!this.bodyClaimed && !ctx.isBodyBusy()) {
        this.claimBody(ctx);
        if (this.extraPostClaimDelaySec > 0) {
          this.telegraphRemainingSec = Math.max(
            this.telegraphRemainingSec,
            this.extraPostClaimDelaySec,
          );
          this.extraPostClaimDelaySec = 0;
        }
      }

      if (this.bodyClaimed) {
        const bike = ctx.bossBike;
        bike.x = this.startX + Math.sin(ctx.scene.time.now * 0.05) * 4;
        bike.y = Phaser.Math.Linear(bike.y, this.sweepY, Math.min(1, dtSec * 12));
        bike.vx = 0;
        bike.vy = 0;
      }

      this.drawDashLine(ctx);

      if (this.telegraphRemainingSec <= 0 && this.bodyClaimed) {
        this.clearDashLine();
        this.state = 'active';
        this.startedActive = true;
        const bike = ctx.bossBike;
        bike.x = this.startX;
        bike.y = this.sweepY;
        bike.vx = this.direction * this.speed;
        bike.vy = 0;
        bike.hasHitPlayer = false;
        bike.nearMissAwarded = false;
        bike.inNearMissZone = false;
        bike.state = 'boss_dash';
        playSfx(ctx.scene, bike.config.sfx, { volume: 0.8 });
      }
      return;
    }

    if (this.state === 'active') {
      const bike = ctx.bossBike;
      bike.vx = this.direction * this.speed;
      bike.x += bike.vx * dtSec;

      const midlineX = (ctx.arenaLeft + ctx.arenaRight) / 2;
      if (
        !this.crossedMidline &&
        ((this.direction === -1 && bike.x <= midlineX) ||
          (this.direction === 1 && bike.x >= midlineX))
      ) {
        this.crossedMidline = true;
      }

      // Drop behind cargo at configured travel fractions (Phase 3)
      if (this.dropBehind && this.nextDropThresholdIdx < this.dropThresholds.length) {
        const span = this.finishX - this.startX;
        const progress = span !== 0 ? (bike.x - this.startX) / span : 1;
        while (
          this.nextDropThresholdIdx < this.dropThresholds.length &&
          progress >= this.dropThresholds[this.nextDropThresholdIdx]
        ) {
          this.spawnBehindDrop(ctx, this.nextDropThresholdIdx);
          this.nextDropThresholdIdx += 1;
        }
      }

      const finishedSweep =
        (this.direction === -1 && bike.x <= this.finishX) ||
        (this.direction === 1 && bike.x >= this.finishX);
      if (finishedSweep) {
        this.bodyExited = true;
        this.state = 'done';
        bike.vx = 0;
        ctx.releaseBossBody(this.id);
      }
    }
  }

  private spawnBehindDrop(ctx: BossMoveContext, dropIdx: number): void {
    const cfg = this.dropBehind;
    if (!cfg) return;

    const bike = ctx.bossBike;
    const minX = ctx.visibleLeft + cfg.radius + 16;
    const maxX = Math.max(minX, ctx.visibleRight - cfg.radius - 16);
    const minY = ctx.playableTop + cfg.radius + 8;
    const maxY = Math.max(minY, ctx.playableBottom - cfg.radius - 8);

    const behindOffset = bike.visualWidth * 0.65;
    let dx = Phaser.Math.Clamp(bike.x - this.direction * behindOffset, minX, maxX);
    const verticalJitter = (dropIdx - 1) * 58;
    let dy = Phaser.Math.Clamp(this.dashBandCenterY + verticalJitter, minY, maxY);

    // Keep the guaranteed safe zone clear of behind-drops
    if (circleIntersectsRect(dx, dy, cfg.radius + 6, this.safeZone)) {
      const aboveY = this.safeZone.y - cfg.radius - 12;
      const belowY = this.safeZone.y + this.safeZone.height + cfg.radius + 12;
      if (aboveY >= minY) {
        dy = aboveY;
      } else if (belowY <= maxY) {
        dy = belowY;
      } else {
        const leftX = this.safeZone.x - cfg.radius - 14;
        const rightX = this.safeZone.x + this.safeZone.width + cfg.radius + 14;
        dx = leftX >= minX ? leftX : Math.min(maxX, rightX);
      }
    }

    ctx.spawnLinkedDrop(this.id, this.phaseIndex, dx, dy, cfg, this.safeZone);
  }

  private claimBody(ctx: BossMoveContext): void {
    this.bodyClaimed = true;
    ctx.claimBossBody(this.id, this.direction);
    ctx.bossBike.state = 'boss_telegraph';
    ctx.bossBike.y = this.sweepY;
  }

  public checkPlayerHit(
    playerBox: Phaser.Geom.Rectangle,
    ctx: BossMoveContext,
  ): BossHitResult | null {
    if (this.state !== 'active' || this.bodyExited || this.hasHitPlayer) return null;
    const bikeBox = ctx.getBikeHitbox(ctx.bossBike);
    if (Phaser.Geom.Intersects.RectangleToRectangle(playerBox, bikeBox)) {
      this.hasHitPlayer = true;
      ctx.bossBike.hasHitPlayer = true;
      ctx.bossBike.nearMissAwarded = true;
      ctx.bossBike.inNearMissZone = false;
      return {
        hitX: ctx.bossBike.x,
        hitY: ctx.bossBike.y,
        moveId: this.id,
        phaseIndex: this.phaseIndex,
        source: 'sweep',
      };
    }
    return null;
  }

  public getAvoidRects(): BubbleAvoidRect[] {
    if (!this.dashLabel.visible) return [];
    const b = this.dashLabel.getBounds();
    return [{ x: b.x, y: b.y, w: b.width, h: b.height }];
  }

  public drawDebug(
    g: Phaser.GameObjects.Graphics,
    playerX: number,
    playerY: number,
  ): void {
    g.fillStyle(0x22d3ee, 0.16);
    g.fillRect(this.safeZone.x, this.safeZone.y, this.safeZone.width, this.safeZone.height);
    g.lineStyle(2, 0x22d3ee, 0.95);
    g.strokeRect(this.safeZone.x, this.safeZone.y, this.safeZone.width, this.safeZone.height);

    if (this.phaseIndex >= 1) {
      const nx = Phaser.Math.Clamp(playerX, this.safeZone.x, this.safeZone.x + this.safeZone.width);
      const ny = Phaser.Math.Clamp(playerY, this.safeZone.y, this.safeZone.y + this.safeZone.height);
      const dist = distancePointToRect(playerX, playerY, this.safeZone);
      g.lineStyle(1.5, dist >= 120 ? 0x4ade80 : 0xf87171, 0.9);
      g.lineBetween(playerX, playerY, nx, ny);
    }

    // Sweep hazard band outline
    if (this.state === 'telegraph' || this.state === 'active') {
      g.lineStyle(1.5, 0xf87171, 0.75);
      g.strokeRect(
        this.arenaLeft,
        this.dashBandCenterY - this.dashBandHeight / 2,
        this.arenaRight - this.arenaLeft,
        this.dashBandHeight,
      );
    }
  }

  private drawDashLine(ctx: BossMoveContext): void {
    const g = this.dashGraphics;
    g.clear();
    const pulse = 0.2 + Math.abs(Math.sin(ctx.scene.time.now * 0.015)) * 0.25;
    const bandTop = this.dashBandCenterY - this.dashBandHeight / 2;
    const bandBottom = this.dashBandCenterY + this.dashBandHeight / 2;
    const bandRight = this.arenaRight;
    const bandW = bandRight - ctx.arenaLeft;

    g.fillStyle(0xef4444, pulse);
    g.fillRect(ctx.arenaLeft, bandTop, bandW, this.dashBandHeight);

    g.lineStyle(3, 0xfef08a, 0.95);
    for (let sx = ctx.arenaLeft; sx < bandRight; sx += 44) {
      const ex = Math.min(sx + 26, bandRight);
      g.lineBetween(sx, bandTop, ex, bandTop);
      g.lineBetween(sx, bandBottom, ex, bandBottom);
    }

    // Visual wait indicator when queued behind a previous sweep
    const queuedPrefix = this.bodyClaimed ? '' : '下一招 ';
    const arrow = this.direction === -1 ? '◀◀◀' : '▶▶▶';
    this.dashLabel
      .setPosition((ctx.arenaLeft + ctx.arenaRight) / 2, this.dashBandCenterY)
      .setText(`${arrow} ${queuedPrefix}${this.bossName}横扫预警 (${this.roundInPhase}/${this.totalInPhase}) ${arrow}`)
      .setVisible(true);
  }

  private clearDashLine(): void {
    this.dashGraphics.clear();
    this.dashLabel.setVisible(false);
  }

  public destroy(): void {
    this.dashGraphics.destroy();
    this.dashLabel.destroy();
  }
}
