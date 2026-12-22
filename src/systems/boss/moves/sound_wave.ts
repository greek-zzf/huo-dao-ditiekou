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

/** Player hit-box centre sits this far below the sprite centre. */
const HIT_OFFSET_Y = 16;
const START_RADIUS = 60;
const FADE_SEC = 0.35;

export interface SoundWaveOptions {
  id: number;
  phaseIndex: number;
  telegraphSec: number;
  expandSpeed: number;
  pushPx: number;
  gapPx: number;
  gapY: number;
  sourceX: number;
  sourceY: number;
  bannerText?: string;
  label: string;
}

/**
 * 喇叭声波: a ring spreads from the loudspeaker. It shoves the player back unless they stand in the
 * green gap when it arrives. No heart is lost.
 */
export class SoundWaveMove implements BossMoveInstance {
  public readonly id: number;
  public readonly type = 'sound_wave' as const;
  public readonly phaseIndex: number;
  public readonly safeZone: BossSafeZone;
  public state: BossMoveState = 'telegraph';
  public hasHitPlayer = false;
  /** Only the ring that arrives next shows its green lane. */
  public showLane = true;

  private readonly opts: SoundWaveOptions;
  private telegraphSec: number;
  private radius = START_RADIUS;
  private startedActive = false;
  private passed = false;
  private caught = false;
  private cancelled = false;
  private fadeSec = FADE_SEC;
  private readonly graphics: Phaser.GameObjects.Graphics;
  private readonly banner?: Phaser.GameObjects.Text;

  constructor(ctx: BossMoveContext, opts: SoundWaveOptions) {
    this.id = opts.id;
    this.phaseIndex = opts.phaseIndex;
    this.opts = opts;
    this.telegraphSec = opts.telegraphSec;
    this.safeZone = {
      x: Phaser.Math.Clamp(ctx.playerX - 62, ctx.visibleLeft, ctx.visibleRight - 124),
      y: opts.gapY - opts.gapPx / 2,
      width: 124,
      height: opts.gapPx,
    };
    checkTelegraphDuration(opts.label, opts.telegraphSec);
    checkSafeZoneWidth(opts.label, this.safeZone);
    this.graphics = ctx.scene.add.graphics().setDepth(16);
    if (opts.bannerText) {
      this.banner = addText(
        ctx.scene,
        (ctx.visibleLeft + ctx.visibleRight) / 2,
        ctx.playableTop + 26,
        opts.bannerText,
        { fontSize: '18px', color: '#1e293b', backgroundColor: '#facc15', padding: { x: 10, y: 4 } },
        { outline: false, shadow: false },
      )
        .setOrigin(0.5)
        .setDepth(87);
    }
  }

  public update(dtSec: number, ctx: BossMoveContext): void {
    if (this.state === 'done') return;
    if (this.state === 'telegraph') {
      this.telegraphSec -= dtSec;
      if (this.telegraphSec <= 0) {
        this.state = 'active';
        this.startedActive = true;
        this.banner?.setVisible(false);
        playSfx(ctx.scene, 'sfx_horn_wave', { volume: 0.7 });
      }
    } else if (this.passed || this.cancelled) {
      this.fadeSec -= dtSec;
      if (!this.cancelled) this.radius += this.opts.expandSpeed * dtSec;
      if (this.fadeSec <= 0) this.state = 'done';
    } else {
      this.radius += this.opts.expandSpeed * dtSec;
      const hitY = ctx.playerY + HIT_OFFSET_Y;
      if (Math.hypot(ctx.playerX - this.opts.sourceX, hitY - this.opts.sourceY) <= this.radius) {
        this.passed = true;
        this.caught = Math.abs(hitY - this.opts.gapY) > this.opts.gapPx / 2;
      }
    }
    this.draw(ctx);
  }

  public isIncoming(): boolean {
    return this.state !== 'done' && !this.passed && !this.cancelled;
  }

  /** Out-shouted by the player. */
  public cancelWave(): boolean {
    if (!this.isIncoming()) return false;
    this.cancelled = true;
    this.state = 'active';
    this.banner?.setVisible(false);
    return true;
  }

  public distanceToFront(px: number, py: number): number {
    return Math.hypot(px - this.opts.sourceX, py + HIT_OFFSET_Y - this.opts.sourceY) - this.radius;
  }

  public checkPlayerHit(_box: Phaser.Geom.Rectangle, ctx: BossMoveContext): BossHitResult | null {
    if (!this.caught || this.hasHitPlayer) return null;
    this.hasHitPlayer = true;
    const dir = ctx.playerX >= this.opts.sourceX ? 1 : -1;
    return {
      hitX: ctx.playerX,
      hitY: ctx.playerY,
      moveId: this.id,
      phaseIndex: this.phaseIndex,
      source: this.type,
      pushX: dir * this.opts.pushPx,
    };
  }

  private draw(ctx: BossMoveContext): void {
    const g = this.graphics;
    g.clear();
    const { sourceX, sourceY, gapY, gapPx } = this.opts;
    const top = ctx.playableTop;
    const bottom = ctx.playableBottom;
    const pulse = 0.5 + 0.5 * Math.sin(ctx.scene.time.now * 0.02);
    const dir = ctx.playerX >= sourceX ? 1 : -1;
    const alpha = this.passed || this.cancelled ? Math.max(0, this.fadeSec / FADE_SEC) : 1;

    if (this.state === 'telegraph') {
      for (let i = 0; i < 3; i++) {
        g.lineStyle(5, 0xfacc15, 0.35 + pulse * 0.5);
        g.beginPath();
        const mid = dir === 1 ? 0 : Math.PI;
        g.arc(sourceX, sourceY, 34 + i * 20 + pulse * 8, mid - 0.7, mid + 0.7);
        g.strokePath();
      }
      if (this.showLane) this.drawGapLane(g, ctx, sourceX, gapY, gapPx, dir, 0.16 + pulse * 0.14);
      return;
    }
    if (this.showLane && !this.passed && !this.cancelled) {
      this.drawGapLane(g, ctx, sourceX + dir * this.radius, gapY, gapPx, dir, 0.13);
    }
    for (let k = 0; k < 3; k++) {
      const r = this.radius - k * 15;
      if (r < 24) continue;
      const pts: Phaser.Math.Vector2[][] = [[], []];
      for (let y = top; y <= bottom; y += 6) {
        const inGap = Math.abs(y - gapY) < gapPx / 2;
        const dy = y - sourceY;
        if (inGap || Math.abs(dy) >= r) continue;
        pts[y < gapY ? 0 : 1].push(new Phaser.Math.Vector2(sourceX + dir * Math.sqrt(r * r - dy * dy), y));
      }
      g.lineStyle(k === 0 ? 9 : 5, k === 0 ? 0xf97316 : 0xfacc15, (k === 0 ? 0.95 : 0.6 - k * 0.12) * alpha);
      for (const line of pts) if (line.length > 1) g.strokePoints(line);
    }
    // Posts on both sides of the gap
    g.fillStyle(0x4ade80, alpha);
    for (const y of [gapY - gapPx / 2, gapY + gapPx / 2]) {
      const dy = y - sourceY;
      if (Math.abs(dy) < this.radius) {
        g.fillCircle(sourceX + dir * Math.sqrt(this.radius ** 2 - dy * dy), y, 8);
      }
    }
  }

  private drawGapLane(
    g: Phaser.GameObjects.Graphics,
    ctx: BossMoveContext,
    fromX: number,
    gapY: number,
    gapPx: number,
    dir: 1 | -1,
    alpha: number,
  ): void {
    const endX = dir === 1 ? ctx.visibleRight : ctx.visibleLeft;
    const near = ctx.playerX - dir * 330;
    const start = dir === 1 ? Math.max(fromX, near) : Math.min(fromX, near);
    const far = dir === 1 ? Math.min(endX, ctx.playerX + 130) : Math.max(endX, ctx.playerX - 130);
    const x = Math.min(start, far);
    const w = Math.abs(far - start);
    if ((far - start) * dir <= 0) return;
    g.fillStyle(0x4ade80, alpha).fillRect(x, gapY - gapPx / 2, w, gapPx);
    g.lineStyle(3, 0x4ade80, 0.75);
    for (let sx = x; sx < x + w; sx += 30) {
      const ex = Math.min(sx + 18, x + w);
      g.lineBetween(sx, gapY - gapPx / 2, ex, gapY - gapPx / 2);
      g.lineBetween(sx, gapY + gapPx / 2, ex, gapY + gapPx / 2);
    }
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
    return this.passed;
  }
  public extendTelegraph(extraSec: number): boolean {
    if (this.state !== 'telegraph') return false;
    this.telegraphSec += extraSec;
    return true;
  }
  public getAvoidRects(): BubbleAvoidRect[] {
    if (!this.banner?.visible) return [];
    const b = this.banner.getBounds();
    return [{ x: b.x, y: b.y, w: b.width, h: b.height }];
  }
  public drawDebug(): void {}
  public destroy(): void {
    this.graphics.destroy();
    this.banner?.destroy();
  }
}
