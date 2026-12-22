import Phaser from 'phaser';
import type { BikeConfig, FormationPattern } from '../../../types';
import { depthFromFootY, hexToNumber } from '../../../types';
import { hasTexture, playSfx } from '../../AssetManager';
import { addText } from '../../TextStyle';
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

export interface KnightVisual {
  container: Phaser.GameObjects.Container;
  bodyImage?: Phaser.GameObjects.Image;
  bodyRect?: Phaser.GameObjects.Rectangle;
  countdownBg: Phaser.GameObjects.Rectangle;
  countdownText: Phaser.GameObjects.Text;
  width: number;
  height: number;
  setDirection: (dir: 1 | -1) => void;
  setCountdown: (sec: number, urgent: boolean) => void;
  setPosition: (x: number, y: number) => void;
  destroy: () => void;
}

export function formatCountdownMMSS(sec: number): string {
  const clamped = Math.max(0, Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Shared visual builder for 外卖骑士团 riders:
 * - uses `bike_knight` if present
 * - falls back to `bike_delivery` tinted purple (`#b066ff`)
 * - falls back to purple block labeled "急急送"
 * - draws overhead delivery countdown badge in code
 */
export function createKnightVisual(
  scene: Phaser.Scene,
  cfg: BikeConfig,
  x: number,
  y: number,
  direction: 1 | -1,
  initialCountdownSec: number,
  urgent: boolean,
  depth = 34,
): KnightVisual {
  const width = cfg.width;
  const height = cfg.height;
  const container = scene.add.container(x, y).setDepth(depth);
  const shadow = scene.add.ellipse(
    0,
    height / 2 - 4,
    Math.max(36, Math.round(width * 0.72)),
    Math.max(12, Math.round(height * 0.16)),
    0x0f172a,
    0.28,
  );
  const visualRoot = scene.add.container(0, 0);
  container.add([shadow, visualRoot]);
  let bobPhase = Math.random() * Math.PI * 2;
  let lastPx = x;
  let lastPy = y;

  let bodyImage: Phaser.GameObjects.Image | undefined;
  let bodyRect: Phaser.GameObjects.Rectangle | undefined;

  if (hasTexture(scene, cfg.sprite)) {
    bodyImage = scene.add.image(0, 0, cfg.sprite).setDisplaySize(width, height);
    if (direction === 1) bodyImage.setFlipX(true);
    visualRoot.add(bodyImage);
  } else if (cfg.fallbackSprite && hasTexture(scene, cfg.fallbackSprite)) {
    bodyImage = scene.add.image(0, 0, cfg.fallbackSprite).setDisplaySize(width, height);
    const tintNum = cfg.fallbackTint ? hexToNumber(cfg.fallbackTint) : 0xb066ff;
    bodyImage.setTint(tintNum);
    if (direction === 1) bodyImage.setFlipX(true);
    visualRoot.add(bodyImage);
  } else {
    bodyRect = scene.add
      .rectangle(0, 0, width, height, hexToNumber(cfg.color))
      .setStrokeStyle(2, 0xf3e8ff);
    const box = scene.add.rectangle(direction === -1 ? width / 2 - 11 : -width / 2 + 11, 0, 16, height - 10, 0x581c87);
    const lbl = addText(scene, 0, 0, '急急送', {
      fontSize: '10px',
      color: '#ffffff',
    }).setOrigin(0.5);
    visualRoot.add([bodyRect, box, lbl]);
  }

  const badgeY = -height / 2 - 10;
  const countdownBg = scene.add
    .rectangle(0, badgeY, 46, 15, urgent ? 0xdc2626 : 0x581c87, 0.96)
    .setStrokeStyle(1.2, urgent ? 0xfef08a : 0xe9d5ff);
  const countdownText = addText(scene, 0, badgeY, formatCountdownMMSS(initialCountdownSec), {
    fontSize: '10px',
    color: urgent ? '#fef08a' : '#f3e8ff',
  }).setOrigin(0.5);
  container.add([countdownBg, countdownText]);
  if (cfg.id !== 'knight_boss') {
    // Only the delivery squad carries order countdowns
    countdownBg.setVisible(false);
    countdownText.setVisible(false);
  }

  const setCountdown = (sec: number, isUrgent: boolean) => {
    countdownBg.setFillStyle(isUrgent ? 0xdc2626 : 0x581c87, 0.96);
    countdownBg.setStrokeStyle(1.5, isUrgent ? 0xfef08a : 0xe9d5ff);
    countdownText
      .setText(formatCountdownMMSS(sec))
      .setColor(isUrgent ? '#fef08a' : '#f3e8ff');
  };

  return {
    container,
    bodyImage,
    bodyRect,
    countdownBg,
    countdownText,
    width,
    height,
    setDirection: (dir: 1 | -1) => {
      if (bodyImage) {
        bodyImage.setFlipX(dir === 1);
      }
    },
    setCountdown,
    setPosition: (px: number, py: number) => {
      const moved = Math.hypot(px - lastPx, py - lastPy);
      lastPx = px;
      lastPy = py;
      if (moved > 0.5) {
        bobPhase += moved * 0.035;
        visualRoot.setY(-Math.abs(Math.sin(bobPhase)) * 2.5);
      } else {
        visualRoot.setY(0);
      }
      container.setPosition(px, py).setDepth(depthFromFootY(py + height / 2));
    },
    destroy: () => container.destroy(),
  };
}

interface FormationRider {
  visual: KnightVisual;
  xOffset: number;
  y: number;
  hitboxHeight: number;
  slotIndex: number;
  aboveGap: boolean;
  countdownSec: number;
}

interface FormationColumn {
  index: number;
  splitIndex: number;
  gapHeight: number;
  gapTop: number;
  gapBottom: number;
  widened: boolean;
  launchDelaySec: number;
  launched: boolean;
  exited: boolean;
  leadX: number;
  riders: FormationRider[];
  crossedMidline: boolean;
}

export interface FormationMoveOptions {
  id: number;
  phaseIndex: number;
  roundInPhase: number;
  totalInPhase: number;
  pattern: FormationPattern;
  riderCount: number;
  telegraphSec: number;
  speed: number;
  gapPx: number;
  widenedGapPx: number;
  secondColumnDelaySec: number;
  vOffsetPx: number;
  label?: string;
}

export class FormationMove implements BossMoveInstance {
  public readonly id: number;
  public readonly type = 'formation' as const;
  public readonly phaseIndex: number;
  public safeZone: BossSafeZone;
  public state: BossMoveState = 'telegraph';
  public hasHitPlayer = false;

  private readonly pattern: FormationPattern;
  private readonly roundInPhase: number;
  private readonly totalInPhase: number;
  private readonly riderCount: number;
  private readonly speed: number;
  private readonly baseGapPx: number;
  private readonly secondColumnDelaySec: number;
  private readonly vOffsetPx: number;
  private readonly label: string;
  private readonly playableTop: number;
  private readonly playableBottom: number;
  private readonly arenaLeft: number;
  private readonly arenaRight: number;
  private readonly visibleLeft: number;
  private readonly visibleRight: number;
  private readonly initialPlayerX: number;
  private readonly riderHitW: number;
  private readonly riderBaseHitH: number;

  private telegraphRemainingSec: number;
  private activeElapsedSec = 0;
  private startedActive = false;
  private readonly columns: FormationColumn[] = [];

  private readonly graphics: Phaser.GameObjects.Graphics;
  private readonly labels: Phaser.GameObjects.Text[] = [];
  private readonly riderVisualCfg: BikeConfig;

  constructor(ctx: BossMoveContext, opts: FormationMoveOptions) {
    this.id = opts.id;
    this.phaseIndex = opts.phaseIndex;
    this.pattern = opts.pattern;
    this.roundInPhase = opts.roundInPhase;
    this.totalInPhase = opts.totalInPhase;
    this.riderCount = Math.max(3, opts.riderCount);
    this.speed = opts.speed;
    this.baseGapPx = opts.gapPx;
    this.secondColumnDelaySec = opts.secondColumnDelaySec;
    this.vOffsetPx = opts.vOffsetPx;
    this.label = opts.label ?? `formation#${opts.id}`;
    this.telegraphRemainingSec = opts.telegraphSec;

    this.playableTop = ctx.playableTop;
    this.playableBottom = ctx.playableBottom;
    this.arenaLeft = ctx.arenaLeft;
    this.arenaRight = ctx.arenaRight;
    this.visibleLeft = ctx.visibleLeft;
    this.visibleRight = ctx.visibleRight;
    this.initialPlayerX = ctx.playerX;

    this.riderVisualCfg = ctx.bossBike.config;
    this.riderHitW = this.riderVisualCfg.width * 0.85 * this.riderVisualCfg.hitboxScale[0];
    this.riderBaseHitH = Math.round(
      this.riderVisualCfg.height * 0.85 * this.riderVisualCfg.hitboxScale[1],
    );

    checkTelegraphDuration(this.label, opts.telegraphSec);

    const colCount = this.pattern === 'double_column' ? 2 : 1;
    // Use grounded hitbox center (~visual center + 14px) so standing still never lands inside the gap
    const playerHitCenterY = ctx.playerY + 14;
    const firstSplit = this.chooseSplitIndex(playerHitCenterY, null);
    const splits = [firstSplit];
    if (colCount === 2) {
      splits.push(this.chooseSplitIndex(playerHitCenterY, firstSplit));
    }

    const maxVOffset =
      this.pattern === 'v_shape' ? Math.ceil((this.riderCount - 1) / 2) * this.vOffsetPx : 0;
    const startLeadX = this.arenaRight + this.riderVisualCfg.width * 0.5 + 16;
    const centerIdx = (this.riderCount - 1) / 2;
    void maxVOffset;

    for (let c = 0; c < colCount; c++) {
      const splitIndex = splits[c];
      const { gapTop, gapBottom } = this.computeGapBounds(splitIndex, this.baseGapPx);
      const riders: FormationRider[] = [];
      for (let i = 0; i < this.riderCount; i++) {
        const aboveGap = i < splitIndex;
        const xOffset =
          this.pattern === 'v_shape'
            ? Math.round(Math.abs(i - centerIdx) * this.vOffsetPx)
            : 0;
        const countdownSec = 55 - opts.phaseIndex * 12 + c * 6 + i * 3;
        const visual = createKnightVisual(
          ctx.scene,
          this.riderVisualCfg,
          startLeadX + xOffset,
          (this.playableTop + this.playableBottom) / 2,
          -1,
          countdownSec,
          opts.phaseIndex >= 2,
        );
        riders.push({
          visual,
          xOffset,
          y: (this.playableTop + this.playableBottom) / 2,
          hitboxHeight: this.riderBaseHitH,
          slotIndex: i,
          aboveGap,
          countdownSec,
        });
      }

      const col: FormationColumn = {
        index: c,
        splitIndex,
        gapHeight: this.baseGapPx,
        gapTop,
        gapBottom,
        widened: false,
        launchDelaySec: c === 0 ? 0 : this.secondColumnDelaySec,
        launched: false,
        exited: false,
        leadX: startLeadX,
        riders,
        crossedMidline: false,
      };
      this.layoutColumnRiders(col);
      this.columns.push(col);
    }

    this.safeZone = this.buildSafeZoneFromColumn(this.columns[0]);
    checkSafeZoneWidth(this.label, this.safeZone);
    checkSafeZonePlayerDistance(
      opts.phaseIndex,
      this.label,
      this.safeZone,
      ctx.playerX,
      ctx.playerY,
    );

    this.graphics = ctx.scene.add.graphics().setDepth(15);
    for (let c = 0; c < this.columns.length; c++) {
      const txt = addText(ctx.scene, 0, 0, '', {
        fontSize: '15px',
        color: '#ecfdf5',
        backgroundColor: '#14532dee',
        padding: { x: 8, y: 3 },
      })
        .setOrigin(0.5)
        .setDepth(87);
      this.labels.push(txt);
    }

    this.drawTelegraph(ctx.scene.time.now);
  }

  /**
   * Picks splitIndex (number of riders above the gap, 1..riderCount-1):
   * - Away from playerY so standing still gets hit (enforces movement)
   * - When picking Column 2 of a double_column, forces a clearly different height from Column 1
   */
  private chooseSplitIndex(playerY: number, avoidSplit: number | null): number {
    const candidates: number[] = [];
    for (let k = 1; k <= this.riderCount - 1; k++) {
      candidates.push(k);
    }

    const scored = candidates
      .filter((k) => (avoidSplit === null ? true : Math.abs(k - avoidSplit) >= 2))
      .map((k) => {
        const { gapTop, gapBottom } = this.computeGapBounds(k, this.baseGapPx);
        const gapCenter = (gapTop + gapBottom) / 2;
        const playerClear =
          playerY < gapTop
            ? gapTop - playerY
            : playerY > gapBottom
              ? playerY - gapBottom
              : -Math.min(playerY - gapTop, gapBottom - playerY);
        const avoidDist =
          avoidSplit === null ? 0 : Math.abs(k - avoidSplit) * 28;
        return {
          k,
          score: playerClear * 1.6 + Math.abs(gapCenter - playerY) * 0.5 + avoidDist,
        };
      });

    if (scored.length === 0) {
      return avoidSplit === 1 ? this.riderCount - 1 : 1;
    }
    scored.sort((a, b) => b.score - a.score);
    return scored[0].k;
  }

  private computeGapBounds(
    splitIndex: number,
    gapHeight: number,
  ): { gapTop: number; gapBottom: number } {
    const totalH = Math.max(gapHeight + 40, this.playableBottom - this.playableTop);
    const remaining = Math.max(40, totalH - gapHeight);
    const aboveRatio = splitIndex / this.riderCount;
    const rawGapTop = this.playableTop + remaining * aboveRatio;
    const minAbove = Math.max(20, splitIndex * 24);
    const minBelow = Math.max(20, (this.riderCount - splitIndex) * 24);
    const maxGapTop = Math.max(this.playableTop + minAbove, this.playableBottom - gapHeight - minBelow);
    const gapTop = Phaser.Math.Clamp(rawGapTop, this.playableTop + minAbove, maxGapTop);
    return {
      gapTop,
      gapBottom: gapTop + gapHeight,
    };
  }

  private layoutColumnRiders(col: FormationColumn): void {
    const aboveCount = col.splitIndex;
    const belowCount = this.riderCount - aboveCount;
    const aboveSpan = Math.max(20, col.gapTop - this.playableTop);
    const belowSpan = Math.max(20, this.playableBottom - col.gapBottom);
    const aboveSlotH = aboveSpan / Math.max(1, aboveCount);
    const belowSlotH = belowSpan / Math.max(1, belowCount);

    let aboveIdx = 0;
    let belowIdx = 0;
    for (const r of col.riders) {
      if (r.aboveGap) {
        const hitBottom = this.playableTop + (aboveIdx + 1) * aboveSlotH;
        const clampedHitH = Math.min(this.riderBaseHitH, Math.max(24, aboveSlotH - 2));
        r.hitboxHeight = clampedHitH;
        // Bottom-aligned visual center corresponds to hitbox bottom
        r.y = hitBottom - this.riderVisualCfg.height / 2;
        aboveIdx += 1;
      } else {
        const hitBottom = col.gapBottom + (belowIdx + 1) * belowSlotH;
        const clampedHitH = Math.min(this.riderBaseHitH, Math.max(24, belowSlotH - 2));
        r.hitboxHeight = clampedHitH;
        r.y = hitBottom - this.riderVisualCfg.height / 2;
        belowIdx += 1;
      }
      r.visual.setPosition(col.leadX + r.xOffset, r.y);
    }
  }

  private buildSafeZoneFromColumn(col: FormationColumn): BossSafeZone {
    const width = 124;
    const minX = this.visibleLeft + 24;
    const maxX = Math.max(minX, this.visibleRight - 24 - width);
    const requiredDist = this.phaseIndex >= 1 ? 136 : 0;

    let x = maxX;
    const rightCand = this.initialPlayerX + requiredDist;
    const leftCand = this.initialPlayerX - requiredDist - width;
    if (rightCand <= maxX) {
      x = Math.min(maxX, rightCand + Math.max(0, (maxX - rightCand) * 0.25));
    } else if (leftCand >= minX) {
      x = Math.max(minX, leftCand - Math.max(0, (leftCand - minX) * 0.25));
    } else {
      x = Math.abs(minX - this.initialPlayerX) > Math.abs(maxX + width - this.initialPlayerX)
        ? minX
        : maxX;
    }

    return {
      x,
      y: col.gapTop,
      width,
      height: col.gapHeight,
    };
  }

  public isTelegraphing(): boolean {
    return this.state === 'telegraph';
  }

  public isActive(): boolean {
    return this.state === 'active' && this.columns.some((c) => !c.exited);
  }

  public isBodyBusy(): boolean {
    return this.isActive();
  }

  public hasStartedActive(): boolean {
    return this.startedActive;
  }

  public hasCrossedMidline(): boolean {
    return this.columns[0]?.crossedMidline ?? false;
  }

  public hasSecondColumnStarted(): boolean {
    if (this.columns.length < 2) {
      return this.columns[0]?.crossedMidline ?? false;
    }
    return this.columns[1].launched;
  }

  public widenGap(widenedGapPx: number): boolean {
    if (this.state === 'done') return false;
    // Pick the leading unfinished column that hasn't been widened yet
    const targetCol = this.columns.find((c) => !c.exited && !c.widened);
    if (!targetCol) return false;

    targetCol.widened = true;
    targetCol.gapHeight = Math.max(targetCol.gapHeight, widenedGapPx);
    const bounds = this.computeGapBounds(targetCol.splitIndex, targetCol.gapHeight);
    targetCol.gapTop = bounds.gapTop;
    targetCol.gapBottom = bounds.gapBottom;
    this.layoutColumnRiders(targetCol);

    if (targetCol.index === 0) {
      this.safeZone = this.buildSafeZoneFromColumn(targetCol);
    }
    this.drawTelegraph(0);
    return true;
  }

  public extendTelegraph(extraSec: number): boolean {
    if (this.state !== 'telegraph') return false;
    this.telegraphRemainingSec += extraSec;
    return true;
  }

  public update(dtSec: number, ctx: BossMoveContext): void {
    if (this.state === 'done') return;

    // Tick overhead delivery countdown on every rider
    for (const col of this.columns) {
      if (col.exited) continue;
      for (const r of col.riders) {
        r.countdownSec = Math.max(0, r.countdownSec - dtSec);
        r.visual.setCountdown(r.countdownSec, this.phaseIndex >= 2);
      }
    }

    if (this.state === 'telegraph') {
      this.telegraphRemainingSec -= dtSec;
      const jitter = Math.sin(ctx.scene.time.now * 0.045) * 3;
      const maxVOffset =
        this.pattern === 'v_shape' ? Math.ceil((this.riderCount - 1) / 2) * this.vOffsetPx : 0;
      const extraColSpread = this.pattern === 'double_column' ? 92 : 0;
      const perchBaseX =
        this.arenaRight - this.riderVisualCfg.width * 0.52 - maxVOffset - extraColSpread;
      for (const col of this.columns) {
        const colShift = col.index * 92;
        col.leadX = perchBaseX + colShift + jitter;
        for (const r of col.riders) {
          r.visual.setPosition(col.leadX + r.xOffset, r.y);
        }
      }
      this.drawTelegraph(ctx.scene.time.now);

      if (this.telegraphRemainingSec <= 0) {
        this.state = 'active';
        this.startedActive = true;
        this.activeElapsedSec = 0;
        const startX = this.arenaRight + this.riderVisualCfg.width * 0.45;
        for (const col of this.columns) {
          col.leadX = startX;
          for (const r of col.riders) {
            r.visual.setPosition(col.leadX + r.xOffset, r.y);
          }
        }
        playSfx(ctx.scene, this.riderVisualCfg.sfx, { volume: 0.72 });
      }
      return;
    }

    // Active sweeping phase
    this.activeElapsedSec += dtSec;
    const midlineX = (this.arenaLeft + this.arenaRight) / 2;
    const maxVOffset =
      this.pattern === 'v_shape' ? Math.ceil((this.riderCount - 1) / 2) * this.vOffsetPx : 0;
    const exitX = this.arenaLeft - this.riderVisualCfg.width * 0.6 - maxVOffset;

    for (const col of this.columns) {
      if (col.exited) continue;
      if (!col.launched && this.activeElapsedSec >= col.launchDelaySec) {
        col.launched = true;
        if (col.index > 0) {
          playSfx(ctx.scene, this.riderVisualCfg.sfx, { volume: 0.65 });
        }
      }
      if (!col.launched) continue;

      col.leadX -= this.speed * dtSec;
      if (!col.crossedMidline && col.leadX <= midlineX) {
        col.crossedMidline = true;
      }
      for (const r of col.riders) {
        r.visual.setPosition(col.leadX + r.xOffset, r.y);
      }
      if (col.leadX <= exitX) {
        col.exited = true;
        for (const r of col.riders) {
          r.visual.destroy();
        }
      }
    }

    // Keep second column guide visible briefly while it's still crossing
    this.drawTelegraph(ctx.scene.time.now);

    if (this.columns.every((c) => c.exited)) {
      this.state = 'done';
      this.graphics.clear();
      for (const lbl of this.labels) lbl.setVisible(false);
    }
  }

  public checkPlayerHit(
    playerBox: Phaser.Geom.Rectangle,
    _ctx: BossMoveContext,
  ): BossHitResult | null {
    if (this.state !== 'active' || this.hasHitPlayer) return null;

    for (const col of this.columns) {
      if (!col.launched || col.exited) continue;
      for (const r of col.riders) {
        const footY = r.y + this.riderVisualCfg.height / 2;
        const rx = col.leadX + r.xOffset - this.riderHitW / 2;
        const ry = footY - r.hitboxHeight;
        // Strictly clamp rider hitbox outside the declared green safe gap!
        const topClamp = r.aboveGap ? ry : Math.max(ry, col.gapBottom + 2);
        const botClamp = r.aboveGap
          ? Math.min(footY, col.gapTop - 2)
          : footY;
        const clampedH = botClamp - topClamp;
        if (clampedH <= 0) continue;

        const rBox = new Phaser.Geom.Rectangle(rx, topClamp, this.riderHitW, clampedH);
        if (Phaser.Geom.Intersects.RectangleToRectangle(playerBox, rBox)) {
          this.hasHitPlayer = true;
          return {
            hitX: col.leadX + r.xOffset,
            hitY: topClamp + clampedH / 2,
            moveId: this.id,
            phaseIndex: this.phaseIndex,
            source: 'formation',
          };
        }
      }
    }
    return null;
  }

  private drawTelegraph(nowMs: number): void {
    const g = this.graphics;
    g.clear();
    const width = this.arenaRight - this.arenaLeft;
    const pulse = 0.2 + Math.abs(Math.sin(nowMs * 0.014)) * 0.18;

    // During telegraph show all columns; during active show only the leading un-exited column's gap guide
    const showCol =
      this.state === 'telegraph'
        ? this.columns
        : this.columns.filter((c) => !c.exited).slice(0, 1);

    this.labels.forEach((lbl) => lbl.setVisible(false));

    showCol.forEach((col, visualIdx) => {
      const isPrimary = visualIdx === 0;
      const alphaMul = isPrimary ? 1 : 0.6;

      if (this.state === 'telegraph' && isPrimary) {
        // Red hazard zones above and below the gap
        g.fillStyle(0xef4444, pulse);
        if (col.gapTop > this.playableTop) {
          g.fillRect(this.arenaLeft, this.playableTop, width, col.gapTop - this.playableTop);
        }
        if (this.playableBottom > col.gapBottom) {
          g.fillRect(this.arenaLeft, col.gapBottom, width, this.playableBottom - col.gapBottom);
        }
      }

      // Highlighted GREEN safe gap corridor (per fairness rule: red = hurt, green = safe gap)
      g.fillStyle(col.widened ? 0x4ade80 : 0x22c55e, (isPrimary ? 0.28 : 0.14) * alphaMul);
      g.fillRect(this.arenaLeft, col.gapTop, width, col.gapHeight);
      g.lineStyle(
        col.widened ? 4 : 3,
        col.widened ? 0xbbf7d0 : 0x4ade80,
        isPrimary ? 0.96 : 0.72,
      );
      g.lineBetween(this.arenaLeft, col.gapTop, this.arenaRight, col.gapTop);
      g.lineBetween(this.arenaLeft, col.gapBottom, this.arenaRight, col.gapBottom);

      const lbl = this.labels[col.index];
      if (!lbl) return;
      const patternTag =
        this.pattern === 'v_shape'
          ? 'V字阵'
          : this.pattern === 'double_column'
            ? `第${col.index + 1}列`
            : `横排(${this.roundInPhase}/${this.totalInPhase})`;
      const gapText = col.widened
        ? `已让路 缺口 ${Math.round(col.gapHeight)}px`
        : `${patternTag} 缺口 ${Math.round(col.gapHeight)}px`;
      const lblX =
        this.pattern === 'double_column'
          ? col.index === 0
            ? this.arenaLeft + width * 0.34
            : this.arenaLeft + width * 0.68
          : this.arenaLeft + width * 0.5;
      lbl
        .setPosition(lblX, col.gapTop + col.gapHeight / 2)
        .setText(gapText)
        .setStyle({
          color: col.widened ? '#052e16' : '#ecfdf5',
          backgroundColor: col.widened ? '#4ade80ee' : isPrimary ? '#14532dee' : '#0f766ecc',
        })
        .setVisible(true);
    });
  }

  public getAvoidRects(): BubbleAvoidRect[] {
    const rects: BubbleAvoidRect[] = [];
    for (const lbl of this.labels) {
      if (!lbl.visible) continue;
      const b = lbl.getBounds();
      rects.push({ x: b.x, y: b.y, w: b.width, h: b.height });
    }
    return rects;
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

    // Rider hitboxes
    g.lineStyle(1.5, 0xf87171, 0.9);
    for (const col of this.columns) {
      if (col.exited) continue;
      for (const r of col.riders) {
        const footY = r.y + this.riderVisualCfg.height / 2;
        const rx = col.leadX + r.xOffset - this.riderHitW / 2;
        const ry = footY - r.hitboxHeight;
        g.strokeRect(rx, ry, this.riderHitW, r.hitboxHeight);
      }
    }
  }

  public destroy(): void {
    this.graphics.destroy();
    for (const lbl of this.labels) lbl.destroy();
    this.labels.length = 0;
    for (const col of this.columns) {
      for (const r of col.riders) {
        r.visual.destroy();
      }
    }
    this.columns.length = 0;
  }
}
