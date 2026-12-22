import Phaser from 'phaser';
import { playSfx } from '../../AssetManager';
import type { BubbleAvoidRect } from '../../LineManager';
import { addText } from '../../TextStyle';
import { checkSafeZoneWidth, checkTelegraphDuration } from '../fairness';
import type {
  BossHitResult,
  BossMoveContext,
  BossMoveInstance,
  BossMoveState,
  BossSafeZone,
} from '../types';
import { createKnightVisual } from './formation';
import type { KnightVisual } from './formation';

/** Player hit-box centre sits this far below the sprite centre. */
const HIT_OFFSET_Y = 16;
const TOUCH_DIST = 44;
const ELLIPSE_RATIO = 0.7;

interface ToutMoveOptions {
  id: number;
  phaseIndex: number;
  telegraphSec: number;
  blockSec: number;
  label: string;
}

/** Shared parts of the two harmless-but-annoying moves: they stop the player instead of costing a heart. */
abstract class ToutMove implements BossMoveInstance {
  public readonly id: number;
  public abstract readonly type: 'close_in' | 'encircle';
  public readonly phaseIndex: number;
  public safeZone: BossSafeZone;
  public state: BossMoveState = 'telegraph';
  public hasHitPlayer = false;

  protected readonly blockSec: number;
  protected telegraphSec: number;
  protected readonly riders: KnightVisual[] = [];
  protected readonly graphics: Phaser.GameObjects.Graphics;
  protected readonly banner: Phaser.GameObjects.Text;
  protected startedActive = false;
  protected caught = false;

  constructor(ctx: BossMoveContext, opts: ToutMoveOptions, bannerText: string) {
    this.id = opts.id;
    this.phaseIndex = opts.phaseIndex;
    this.telegraphSec = opts.telegraphSec;
    this.blockSec = opts.blockSec;
    this.safeZone = { x: ctx.visibleLeft + 24, y: ctx.playableTop + 8, width: 124, height: 100 };
    checkTelegraphDuration(opts.label, opts.telegraphSec);
    checkSafeZoneWidth(opts.label, this.safeZone);
    this.graphics = ctx.scene.add.graphics().setDepth(15);
    this.banner = addText(
      ctx.scene,
      (ctx.visibleLeft + ctx.visibleRight) / 2,
      ctx.playableTop + 26,
      bannerText,
      { fontSize: '18px', color: '#1e293b', backgroundColor: '#facc15', padding: { x: 10, y: 4 } },
      { outline: false, shadow: false },
    )
      .setOrigin(0.5)
      .setDepth(87);
  }

  protected addRider(ctx: BossMoveContext, x: number, y: number): KnightVisual {
    const rider = createKnightVisual(ctx.scene, ctx.bossBike.config, x, y, x < ctx.playerX ? 1 : -1, 0, false);
    this.riders.push(rider);
    return rider;
  }

  public abstract update(dtSec: number, ctx: BossMoveContext): void;

  protected begin(ctx: BossMoveContext): void {
    this.state = 'active';
    this.startedActive = true;
    this.banner.setVisible(false);
    playSfx(ctx.scene, ctx.bossBike.config.sfx, { volume: 0.5 });
  }

  public checkPlayerHit(_box: Phaser.Geom.Rectangle, ctx: BossMoveContext): BossHitResult | null {
    if (!this.caught || this.hasHitPlayer) return null;
    this.hasHitPlayer = true;
    return {
      hitX: ctx.playerX,
      hitY: ctx.playerY,
      moveId: this.id,
      phaseIndex: this.phaseIndex,
      source: this.type,
      blockSec: this.blockSec,
    };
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
    return this.state === 'done';
  }
  public extendTelegraph(extraSec: number): boolean {
    if (this.state !== 'telegraph') return false;
    this.telegraphSec += extraSec;
    return true;
  }
  public getAvoidRects(): BubbleAvoidRect[] {
    if (!this.banner.visible) return [];
    const b = this.banner.getBounds();
    return [{ x: b.x, y: b.y, w: b.width, h: b.height }];
  }
  public drawDebug(): void {}
  public destroy(): void {
    this.graphics.destroy();
    this.banner.destroy();
    for (const r of this.riders) r.destroy();
    this.riders.length = 0;
  }
}

export interface CloseInOptions extends ToutMoveOptions {
  durationSec: number;
  speed: number;
}

/** 围上来: three touts creep towards the player from different sides. */
export class CloseInMove extends ToutMove {
  public readonly type = 'close_in' as const;
  private readonly durationSec: number;
  private readonly speed: number;
  private elapsed = 0;
  private readonly spots: Array<{ x: number; y: number; backOffSec: number }> = [];

  constructor(ctx: BossMoveContext, opts: CloseInOptions) {
    super(ctx, opts, '拉客的围上来了，往没车的那边走！');
    this.durationSec = opts.durationSec;
    this.speed = opts.speed;
    const midY = (ctx.playableTop + ctx.playableBottom) / 2;
    const farY = ctx.playerY + HIT_OFFSET_Y > midY ? ctx.playableTop + 24 : ctx.playableBottom - 56;
    const left = Math.max(ctx.visibleLeft + 50, ctx.playerX - 420);
    const right = Math.min(ctx.visibleRight - 50, ctx.playerX + 420);
    const roomier = ctx.playerX - ctx.visibleLeft > ctx.visibleRight - ctx.playerX ? -1 : 1;
    const thirdX = Phaser.Math.Clamp(ctx.playerX + roomier * 330, ctx.visibleLeft + 60, ctx.visibleRight - 60);
    for (const [x, y] of [[left, midY], [right, midY + 30], [thirdX, farY]]) {
      this.spots.push({ x, y, backOffSec: 0 });
      this.addRider(ctx, x, y);
    }
  }

  public update(dtSec: number, ctx: BossMoveContext): void {
    if (this.state === 'done') return;
    const pulse = 0.5 + 0.5 * Math.sin(ctx.scene.time.now * 0.018);
    this.graphics.clear();
    if (this.state === 'telegraph') {
      this.telegraphSec -= dtSec;
      if (this.telegraphSec <= 0) this.begin(ctx);
    } else {
      this.elapsed += dtSec;
    }
    this.spots.forEach((s, i) => {
      const dx = ctx.playerX - s.x;
      const dy = ctx.playerY - s.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      if (this.state === 'active') {
        const dir = s.backOffSec > 0 ? -1.4 : 1;
        s.backOffSec = Math.max(0, s.backOffSec - dtSec);
        s.x = Phaser.Math.Clamp(s.x + (dx / dist) * dir * this.speed * dtSec, ctx.visibleLeft + 30, ctx.visibleRight - 30);
        s.y = Phaser.Math.Clamp(s.y + (dy / dist) * dir * this.speed * dtSec, ctx.playableTop - 10, ctx.playableBottom - 44);
        if (dist < TOUCH_DIST && s.backOffSec <= 0) this.caught = true;
      }
      this.riders[i].setDirection(dx > 0 ? 1 : -1);
      this.riders[i].setPosition(s.x, s.y);
      this.graphics.fillStyle(0xfacc15, 0.16 + pulse * 0.16).fillEllipse(s.x, s.y + 38, 96, 40);
      this.graphics.lineStyle(3, 0xfacc15, 0.9).strokeEllipse(s.x, s.y + 38, 96, 40);
    });
    if (this.elapsed >= this.durationSec || (this.caught && this.hasHitPlayer)) this.state = 'done';
  }

  public repel(px: number, py: number, radius: number, sec: number): number {
    let n = 0;
    for (const s of this.spots) {
      if (Math.hypot(s.x - px, s.y - py) > radius) continue;
      s.backOffSec = sec;
      n += 1;
    }
    return n;
  }
}

export interface EncircleOptions extends ToutMoveOptions {
  riderCount: number;
  startRadius: number;
  endRadius: number;
  shrinkSec: number;
  gapPx: number;
  roundInPhase: number;
  totalInPhase: number;
}

/** 包围圈: a ring of touts tightens around the player; the only way out is the green gap. */
export class EncircleMove extends ToutMove {
  public readonly type = 'encircle' as const;
  private readonly opts: EncircleOptions;
  private readonly cx: number;
  private readonly cy: number;
  private readonly gapAngle: number;
  private gapPx: number;
  private radius: number;
  private elapsed = 0;
  private escaped = false;
  private holdSec = 0;

  constructor(ctx: BossMoveContext, opts: EncircleOptions) {
    super(ctx, opts, `包围圈！从绿色缺口冲出去 (${opts.roundInPhase}/${opts.totalInPhase})`);
    this.opts = opts;
    this.gapPx = opts.gapPx;
    this.radius = opts.startRadius;
    const midY = (ctx.playableTop + ctx.playableBottom) / 2;
    this.cx = Phaser.Math.Clamp(ctx.playerX, ctx.visibleLeft + 130, ctx.visibleRight - 130);
    this.cy = Phaser.Math.Clamp(ctx.playerY + HIT_OFFSET_Y, midY - 40, midY + 40);
    // The way out always points along the road, to the side with more room
    const side = ctx.visibleRight - this.cx > this.cx - ctx.visibleLeft ? 0 : Math.PI;
    this.gapAngle = side + (opts.roundInPhase % 2 === 0 ? 0.3 : -0.3) * (side === 0 ? 1 : -1);
    const out = this.pointAt(this.gapAngle, opts.startRadius + 110);
    this.safeZone = {
      x: Phaser.Math.Clamp(out.x - 62, ctx.visibleLeft, ctx.visibleRight - 124),
      y: Phaser.Math.Clamp(out.y - 50, ctx.playableTop, ctx.playableBottom - 100),
      width: 124,
      height: 100,
    };
    for (let i = 0; i < opts.riderCount; i++) {
      const p = this.riderPoint(i);
      this.addRider(ctx, p.x, p.y - HIT_OFFSET_Y);
    }
  }

  private pointAt(angle: number, radius: number): { x: number; y: number } {
    return {
      x: this.cx + Math.cos(angle) * radius,
      y: this.cy + Math.sin(angle) * radius * ELLIPSE_RATIO,
    };
  }

  private halfGapAngle(): number {
    return Math.min(1.25, Math.asin(Math.min(0.95, this.gapPx / 2 / (this.radius * ELLIPSE_RATIO))));
  }

  /** Riders share the ring evenly, leaving the gap open. */
  private riderPoint(i: number): { x: number; y: number } {
    const open = this.halfGapAngle() + 0.12;
    const span = Math.PI * 2 - open * 2;
    return this.pointAt(this.gapAngle + open + (span * i) / (this.opts.riderCount - 1), this.radius);
  }

  public update(dtSec: number, ctx: BossMoveContext): void {
    if (this.state === 'done') return;
    if (this.state === 'telegraph') {
      this.telegraphSec -= dtSec;
      if (this.telegraphSec <= 0) this.begin(ctx);
    } else if (this.caught) {
      this.holdSec += dtSec;
      if (this.holdSec >= this.blockSec) this.state = 'done';
    } else {
      this.elapsed += dtSec;
      const t = Math.min(1, this.elapsed / this.opts.shrinkSec);
      this.radius = Phaser.Math.Linear(this.opts.startRadius, this.opts.endRadius, t);
      if (this.escaped) this.state = 'done';
      else if (t >= 1) this.caught = true;
    }
    this.riders.forEach((r, i) => {
      const p = this.riderPoint(i);
      r.setDirection(p.x < this.cx ? 1 : -1);
      r.setPosition(p.x, p.y - HIT_OFFSET_Y);
    });
    this.draw(ctx.scene.time.now);
  }

  /** Keeps the player inside the ring unless they leave through the gap. */
  public constrainPlayer(x: number, y: number): { x: number; y: number } {
    if (this.state === 'done' || this.escaped) return { x, y };
    const dx = x - this.cx;
    const dy = (y - this.cy) / ELLIPSE_RATIO;
    const rho = Math.hypot(dx, dy);
    const limit = this.radius - 16;
    if (rho <= limit) return { x, y };
    const off = Math.abs(Phaser.Math.Angle.Wrap(Math.atan2(dy, dx) - this.gapAngle));
    if (off < this.halfGapAngle()) {
      if (rho > this.radius + 24) this.escaped = true;
      return { x, y };
    }
    if (rho > this.radius + 24) {
      // Already outside when the ring formed
      return { x, y };
    }
    return { x: this.cx + (dx / rho) * limit, y: this.cy + (dy / rho) * limit * ELLIPSE_RATIO };
  }

  public widenGap(widenedGapPx: number): boolean {
    if (this.state === 'done' || this.caught || this.gapPx >= widenedGapPx) return false;
    this.gapPx = widenedGapPx;
    return true;
  }

  private draw(now: number): void {
    const g = this.graphics;
    const pulse = 0.5 + 0.5 * Math.sin(now * 0.018);
    const open = this.halfGapAngle();
    const arc = (from: number, to: number) => {
      const pts: Phaser.Math.Vector2[] = [];
      for (let i = 0; i <= 40; i++) {
        const p = this.pointAt(from + ((to - from) * i) / 40, this.radius);
        pts.push(new Phaser.Math.Vector2(p.x, p.y));
      }
      return pts;
    };
    g.clear();
    g.fillStyle(0xfacc15, 0.1 + pulse * 0.1);
    g.fillEllipse(this.cx, this.cy, this.radius * 2, this.radius * 2 * ELLIPSE_RATIO);
    g.lineStyle(7, 0xfacc15, 0.9);
    g.strokePoints(arc(this.gapAngle + open, this.gapAngle + Math.PI * 2 - open));
    g.lineStyle(9, 0x4ade80, 0.65 + pulse * 0.35);
    g.strokePoints(arc(this.gapAngle - open, this.gapAngle + open));
    const a = this.pointAt(this.gapAngle, this.radius + 26);
    const b = this.pointAt(this.gapAngle, this.radius + 74);
    g.lineStyle(9, 0x4ade80, 1).lineBetween(a.x, a.y, b.x, b.y);
    const back = Math.atan2(a.y - b.y, a.x - b.x);
    for (const s of [-0.6, 0.6]) {
      g.lineBetween(b.x, b.y, b.x + Math.cos(back + s) * 24, b.y + Math.sin(back + s) * 24);
    }
  }
}
