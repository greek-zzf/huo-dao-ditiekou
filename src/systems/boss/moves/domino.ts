import Phaser from 'phaser';
import { playSfx } from '../../AssetManager';
import type { BubbleAvoidRect } from '../../LineManager';
import type { BossParkingArena, DominoPlan } from '../../parking/BossParkingArena';
import { addText } from '../../TextStyle';
import {
  checkSafeZonePlayerDistance,
  checkSafeZoneWidth,
  checkTelegraphDuration,
  distancePointToRect,
  MIN_SAFE_ZONE_PLAYER_DIST,
} from '../fairness';
import type {
  BossHitResult,
  BossMoveContext,
  BossMoveInstance,
  BossMoveState,
  BossSafeZone,
} from '../types';

/** A falling bike only hurts during this window after it starts to tip over. */
const HIT_FROM_SEC = 0.1;
const HIT_TO_SEC = 0.3;
const NUMBER_EVERY = 3;

export interface DominoMoveOptions {
  id: number;
  phaseIndex: number;
  roundInPhase: number;
  totalInPhase: number;
  telegraphSec: number;
  fallIntervalSec: number;
  arena: BossParkingArena;
  playerHitY: number;
  label?: string;
}

/** The Boss rams one end of a parked row and the bikes topple one after another into the player's lane. */
export class DominoMove implements BossMoveInstance {
  public readonly id: number;
  public readonly type = 'domino' as const;
  public readonly phaseIndex: number;
  public readonly safeZone: BossSafeZone;
  public state: BossMoveState = 'telegraph';
  public hasHitPlayer = false;

  private readonly arena: BossParkingArena;
  private readonly plan: DominoPlan;
  private readonly fallIntervalSec: number;
  private readonly xs: number[];
  private readonly graphics: Phaser.GameObjects.Graphics;
  private readonly banner: Phaser.GameObjects.Text;
  private readonly numbers: Phaser.GameObjects.Text[] = [];
  private telegraphRemainingSec: number;
  private activeSec = 0;
  private toppled = 0;
  private startedActive = false;
  private ownsBody = false;

  constructor(ctx: BossMoveContext, opts: DominoMoveOptions) {
    this.id = opts.id;
    this.phaseIndex = opts.phaseIndex;
    this.arena = opts.arena;
    this.telegraphRemainingSec = opts.telegraphSec;
    this.fallIntervalSec = opts.fallIntervalSec;
    const label = opts.label ?? `domino#${opts.id}`;

    this.plan = this.arena.planDomino(
      ctx.playerX,
      opts.playerHitY,
      ctx.visibleLeft,
      ctx.visibleRight,
      opts.roundInPhase % 2 === 0,
      MIN_SAFE_ZONE_PLAYER_DIST + 12,
    );
    this.xs = this.plan.order.map((slot) => this.arena.slotTargetX(this.plan.row, slot));
    this.safeZone = { ...this.plan.safeZone };

    checkTelegraphDuration(label, opts.telegraphSec);
    checkSafeZoneWidth(label, this.safeZone);
    checkSafeZonePlayerDistance(opts.phaseIndex, label, this.safeZone, ctx.playerX, ctx.playerY);

    this.graphics = ctx.scene.add.graphics().setDepth(15);
    const arrow = this.plan.waveDir === 1 ? '▶▶▶' : '◀◀◀';
    const lane = this.arena.laneRect(this.plan.lane, 0, 0);
    this.banner = addText(
      ctx.scene,
      (ctx.visibleLeft + ctx.visibleRight) / 2,
      lane.y + lane.height / 2,
      `${arrow} 整排要倒了 (${opts.roundInPhase}/${opts.totalInPhase}) ${arrow}`,
      { fontSize: '18px', color: '#fef08a', backgroundColor: '#7f1d1dcc', padding: { x: 10, y: 4 } },
    )
      .setOrigin(0.5)
      .setDepth(87);
    for (let i = 0; i < this.xs.length; i += NUMBER_EVERY) {
      this.numbers.push(
        addText(ctx.scene, this.xs[i], this.plan.row.cross - 14, String(i + 1), {
          fontSize: '18px',
          color: '#ffffff',
          backgroundColor: '#dc2626',
          padding: { x: 6, y: 1 },
        })
          .setOrigin(0.5)
          .setDepth(86),
      );
    }
    this.takeBody(ctx);
    this.draw(ctx.scene.time.now);
  }

  private takeBody(ctx: BossMoveContext): void {
    if (this.ownsBody || ctx.isBodyBusy()) return;
    this.ownsBody = true;
    ctx.claimBossBody(this.id, this.plan.waveDir);
    ctx.bossBike.state = 'boss_telegraph';
  }

  /** Where the Boss waits: right behind the first bike that is going to fall. */
  private ramX(ctx: BossMoveContext): number {
    const back = ctx.bossBike.visualWidth * 0.5 + 26;
    return Phaser.Math.Clamp(
      this.xs[0] - this.plan.waveDir * back,
      ctx.visibleLeft + 40,
      ctx.visibleRight - 40,
    );
  }

  public update(dtSec: number, ctx: BossMoveContext): void {
    if (this.state === 'done') return;
    const bike = ctx.bossBike;
    if (!this.ownsBody) this.takeBody(ctx);

    if (this.state === 'telegraph') {
      this.telegraphRemainingSec -= dtSec;
      if (this.ownsBody) {
        const footY = this.plan.row.cross + 14;
        bike.x = Phaser.Math.Linear(bike.x, this.ramX(ctx), Math.min(1, dtSec * 9));
        bike.y = Phaser.Math.Linear(bike.y, footY - bike.visualHeight / 2, Math.min(1, dtSec * 9));
        bike.vx = 0;
        bike.vy = 0;
      }
      this.draw(ctx.scene.time.now);
      if (this.telegraphRemainingSec <= 0) {
        this.state = 'active';
        this.startedActive = true;
        this.banner.setVisible(false);
        playSfx(ctx.scene, 'sfx_domino');
      }
      return;
    }

    this.activeSec += dtSec;
    if (this.ownsBody) {
      // Short shove into the row, then the Boss backs off
      const shove = Math.max(0, 1 - this.activeSec / 0.35) * 26;
      bike.x = this.ramX(ctx) + this.plan.waveDir * shove;
    }
    while (this.toppled < this.xs.length && this.activeSec >= this.toppled * this.fallIntervalSec) {
      this.arena.topple(this.plan, this.plan.order[this.toppled]);
      if (this.toppled % NUMBER_EVERY === 0) this.numbers[this.toppled / NUMBER_EVERY]?.setVisible(false);
      this.toppled += 1;
    }
    this.draw(ctx.scene.time.now);

    if (this.activeSec >= (this.xs.length - 1) * this.fallIntervalSec + HIT_TO_SEC) {
      this.state = 'done';
      if (this.ownsBody) ctx.releaseBossBody(this.id);
      this.graphics.clear();
    }
  }

  /** x-ranges that are still going to be hit, plus whether each is landing right now. */
  private hazards(): Array<{ x: number; live: boolean }> {
    const half: Array<{ x: number; live: boolean }> = [];
    for (let i = 0; i < this.xs.length; i++) {
      const since = this.startedActive ? this.activeSec - i * this.fallIntervalSec : -1;
      if (since > HIT_TO_SEC) continue;
      half.push({ x: this.xs[i], live: since >= HIT_FROM_SEC });
    }
    return half;
  }

  public checkPlayerHit(playerBox: Phaser.Geom.Rectangle): BossHitResult | null {
    if (this.state !== 'active' || this.hasHitPlayer) return null;
    const w = this.plan.row.pitch;
    for (const h of this.hazards()) {
      if (!h.live) continue;
      const lane = this.arena.laneRect(this.plan.lane, h.x - w / 2, w);
      const box = new Phaser.Geom.Rectangle(lane.x, lane.y + 2, lane.width, lane.height - 4);
      if (Phaser.Geom.Intersects.RectangleToRectangle(box, playerBox)) {
        this.hasHitPlayer = true;
        return {
          hitX: h.x,
          hitY: this.plan.row.cross,
          moveId: this.id,
          phaseIndex: this.phaseIndex,
          source: 'domino',
        };
      }
    }
    return null;
  }

  private draw(now: number): void {
    const g = this.graphics;
    g.clear();
    const pulse = 0.2 + Math.abs(Math.sin(now * 0.015)) * 0.25;
    const w = this.plan.row.pitch;
    for (const h of this.hazards()) {
      const r = this.arena.laneRect(this.plan.lane, h.x - w / 2, w);
      g.fillStyle(0xef4444, h.live ? 0.7 : pulse);
      g.fillRect(r.x, r.y, r.width, r.height);
      // Small chevrons show which way the bikes come down
      const cy = r.y + r.height / 2;
      const d = this.plan.fallDir;
      g.lineStyle(3, 0xfef08a, 0.85);
      g.lineBetween(h.x - 10, cy - 6 * d, h.x, cy + 6 * d);
      g.lineBetween(h.x, cy + 6 * d, h.x + 10, cy - 6 * d);
    }
    if (this.hazards().length > 0) {
      const s = this.safeZone;
      g.fillStyle(0x4ade80, 0.22);
      g.fillRect(s.x, s.y, s.width, s.height);
      g.lineStyle(4, 0x4ade80, 0.95);
      g.strokeRect(s.x + 2, s.y + 2, s.width - 4, s.height - 4);
    }
  }

  public isTelegraphing(): boolean {
    return this.state === 'telegraph';
  }

  public isActive(): boolean {
    return this.state === 'active';
  }

  public isBodyBusy(): boolean {
    return this.ownsBody && this.state !== 'done';
  }

  public hasStartedActive(): boolean {
    return this.startedActive;
  }

  public hasCrossedMidline(): boolean {
    return this.toppled >= this.xs.length;
  }

  public extendTelegraph(extraSec: number): boolean {
    if (this.state !== 'telegraph') return false;
    this.telegraphRemainingSec += extraSec;
    return true;
  }

  public getAvoidRects(): BubbleAvoidRect[] {
    if (!this.banner.visible) return [];
    const b = this.banner.getBounds();
    return [{ x: b.x, y: b.y, w: b.width, h: b.height }];
  }

  public drawDebug(g: Phaser.GameObjects.Graphics, playerX: number, playerY: number): void {
    const s = this.safeZone;
    g.lineStyle(2, 0x22d3ee, 0.95);
    g.strokeRect(s.x, s.y, s.width, s.height);
    const dist = distancePointToRect(playerX, playerY, s);
    g.lineStyle(1.5, dist >= MIN_SAFE_ZONE_PLAYER_DIST ? 0x4ade80 : 0xf87171, 0.9);
    g.lineBetween(
      playerX,
      playerY,
      Phaser.Math.Clamp(playerX, s.x, s.x + s.width),
      Phaser.Math.Clamp(playerY, s.y, s.y + s.height),
    );
  }

  public destroy(): void {
    this.graphics.destroy();
    this.banner.destroy();
    for (const n of this.numbers) n.destroy();
  }
}
