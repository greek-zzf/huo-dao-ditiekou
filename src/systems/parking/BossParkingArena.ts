import Phaser from 'phaser';
import type { SegmentRuntime, StaticObstacleEntity } from '../../types';
import { hasTexture, playSfx } from '../AssetManager';
import { addText } from '../TextStyle';
import type { WorldBuilder } from '../WorldBuilder';
import { PARKED_HIT_H, PARKED_HIT_OFFSET_Y, PARKED_HIT_W, ParkingRow, placeObstacle } from './ParkingRow';
import type { ParkedSlot } from './ParkingRow';

const ROW_PITCH = 62;
const ROW_GAP_CELLS = 2;
const WALL_CELLS = 7;
const WALL_GAP_CELLS = 2;
const CORRIDOR_CELLS = 3;
const TOPPLE_SEC = 0.24;
const RISE_SEC = 0.28;
const FALLEN_SPRITE = 'obstacle_ebike_fallen';

export interface LaneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DominoPlan {
  lane: number;
  /** -1 = the row falls up, 1 = the row falls down. */
  fallDir: 1 | -1;
  row: ParkingRow;
  safeZone: LaneRect;
  /** Slot indices in the order they go down. */
  order: number[];
  /** 1 = the wave runs left to right. */
  waveDir: 1 | -1;
}

interface Topple {
  obs: StaticObstacleEntity;
  row: ParkingRow;
  slot: ParkedSlot;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  elapsed: number;
  phase: 'falling' | 'down' | 'rising';
  tilt: number;
}

interface WallGap {
  from: number;
  to: number;
  startCell: number;
  open: boolean;
  bikes: StaticObstacleEntity[];
}

/**
 * Boss arena for 抢位王: two horizontal rows of parked e-bikes split the plaza into three lanes,
 * and a wall of bikes in front of the gate leaves two gaps. Rows can shuffle a gap open, topple
 * into a lane like dominoes, and during the final race the wall closes down to one last gap.
 */
export class BossParkingArena {
  public readonly laneCount = 3;
  public readonly left: number;
  public readonly wallX: number;
  /** Boss sweeps stop here so the bike never drives through the wall. */
  public readonly sweepRight: number;

  private readonly scene: Phaser.Scene;
  private readonly world: WorldBuilder;
  private readonly seg: SegmentRuntime;
  private readonly laneH: number;
  private rows: ParkingRow[] = [];
  private wallBikes: StaticObstacleEntity[] = [];
  private wallGaps: WallGap[] = [];
  private topples: Topple[] = [];
  private readonly graphics: Phaser.GameObjects.Graphics;
  private readonly gapLabel: Phaser.GameObjects.Text;

  private raceActive = false;
  private raceClosed = false;
  private closeTimer = 0;
  private closeWarnSec = 1;
  private closingGap: WallGap | null = null;
  private pushIn: Array<{ obs: StaticObstacleEntity; fromX: number; toX: number; t: number }> = [];
  private openHints: Array<{ row: ParkingRow; t: number }> = [];

  constructor(scene: Phaser.Scene, world: WorldBuilder, seg: SegmentRuntime) {
    this.scene = scene;
    this.world = world;
    this.seg = seg;
    this.left = world.bossArenaLeftX + 10;
    this.wallX = world.bossArenaRightX - 30;
    this.sweepRight = this.wallX - 62;
    this.laneH = (seg.playableBottom - seg.playableTop - PARKED_HIT_H * 2) / 3;
    this.graphics = scene.add.graphics().setDepth(4);
    this.gapLabel = addText(
      scene,
      0,
      0,
      '',
      { fontSize: '20px', color: '#1e293b', backgroundColor: '#facc15', padding: { x: 10, y: 4 } },
      { outline: false, shadow: false },
    )
      .setOrigin(1, 0.5)
      .setDepth(88)
      .setVisible(false);
    this.build();
  }

  private build(): void {
    const { seg, world } = this;
    const cellCount = Math.floor((this.wallX - PARKED_HIT_W / 2 - 10 - this.left) / ROW_PITCH);
    const gaps = [Math.round(cellCount * 0.3), Math.round(cellCount * 0.62)];
    this.rows = [0, 1].map(
      (i) =>
        new ParkingRow(world, {
          axis: 'horizontal',
          start: this.left,
          cross: this.rowCenterY(i),
          pitch: ROW_PITCH,
          cellCount,
          gapCells: ROW_GAP_CELLS,
          gapStart: gaps[i],
          segmentId: seg.id,
        }),
    );

    // Wall in front of the gate: two gaps with a solid block between them
    const pitch = this.wallPitch;
    this.wallGaps = [0, WALL_CELLS - WALL_GAP_CELLS].map((startCell) => ({
      startCell,
      from: seg.playableTop + startCell * pitch,
      to: seg.playableTop + (startCell + WALL_GAP_CELLS) * pitch,
      open: true,
      bikes: [],
    }));
    this.wallBikes = [];
    for (let c = WALL_GAP_CELLS; c < WALL_CELLS - WALL_GAP_CELLS; c++) {
      this.wallBikes.push(this.addWallBike(c));
    }
  }

  private get wallPitch(): number {
    return (this.seg.playableBottom - this.seg.playableTop) / WALL_CELLS;
  }

  private addWallBike(cell: number): StaticObstacleEntity {
    const y = this.seg.playableTop + (cell + 0.5) * this.wallPitch - PARKED_HIT_OFFSET_Y;
    const obs = this.world.addObstacle('parked_ebike', this.wallX, y, this.seg.id);
    obs.rowOwned = true;
    return obs;
  }

  /** Puts every bike back to its starting place (used by the dev phase jump). */
  public reset(): void {
    this.clearBikes();
    this.raceActive = false;
    this.raceClosed = false;
    this.closingGap = null;
    this.pushIn = [];
    this.openHints = [];
    this.gapLabel.setVisible(false);
    this.build();
  }

  private clearBikes(): void {
    this.topples = [];
    for (const row of this.rows) row.destroy();
    for (const obs of this.wallBikes) this.world.removeObstacle(obs);
    for (const gap of this.wallGaps) for (const obs of gap.bikes) this.world.removeObstacle(obs);
    this.rows = [];
    this.wallBikes = [];
    this.wallGaps = [];
  }

  // --- Lanes -------------------------------------------------------------

  private rowCenterY(rowIndex: number): number {
    return (
      this.seg.playableTop +
      this.laneH * (rowIndex + 1) +
      PARKED_HIT_H * rowIndex +
      PARKED_HIT_H / 2
    );
  }

  public laneCenterY(lane: number): number {
    return this.seg.playableTop + this.laneH / 2 + lane * (this.laneH + PARKED_HIT_H);
  }

  public laneAt(hitCenterY: number): number {
    let best = 0;
    for (let i = 1; i < this.laneCount; i++) {
      if (
        Math.abs(hitCenterY - this.laneCenterY(i)) < Math.abs(hitCenterY - this.laneCenterY(best))
      ) {
        best = i;
      }
    }
    return best;
  }

  public outerLaneAt(hitCenterY: number): number {
    return hitCenterY < this.laneCenterY(1) ? 0 : 2;
  }

  /** Row separating `lane` from the lane next to it; the middle lane alternates between both. */
  private rowBeside(lane: number, preferLower: boolean): number {
    if (lane === 0) return 0;
    if (lane === 2) return 1;
    return preferLower ? 1 : 0;
  }

  /** Gap position closest to the player that still makes them move at least `minDist`. */
  private pickReachableGap(
    row: ParkingRow,
    playerX: number,
    minDist: number,
    visibleLeft: number,
    visibleRight: number,
  ): number {
    let best = row.gapStart;
    let bestScore = Infinity;
    for (let g = 0; g <= row.maxGapStart; g++) {
      const range = row.gapRange(g);
      if (range.from < visibleLeft + 6 || range.to > visibleRight - 6) continue;
      const dist = Math.max(range.from - playerX, playerX - range.to, 0);
      // During the race a gap on the way to the gate is worth a slightly longer run
      const backtrack = this.raceActive && range.to < playerX ? 180 : 0;
      const score = (dist >= minDist ? dist : 2000 - dist) + backtrack;
      if (score < bestScore) {
        best = g;
        bestScore = score;
      }
    }
    return best;
  }

  /**
   * Opens a gap near the player in the row beside `lane`, so there is always a way out of a
   * lane the Boss is about to sweep. Returns the area the player should run to.
   */
  public openEscape(
    lane: number,
    playerX: number,
    minDist: number,
    visibleLeft: number,
    visibleRight: number,
    preferLower: boolean,
  ): LaneRect {
    this.raiseAll();
    const rowIndex = this.rowBeside(lane, preferLower);
    const row = this.rows[rowIndex];
    row.shiftTo(this.pickReachableGap(row, playerX, minDist, visibleLeft, visibleRight), 0.4);
    this.hint(row);
    const range = row.gapRange();
    const otherLane = rowIndex === lane ? lane + 1 : lane - 1;
    return {
      x: range.from,
      y: this.laneCenterY(otherLane) - this.laneH / 2,
      width: range.to - range.from,
      height: this.laneH,
    };
  }

  private hint(row: ParkingRow): void {
    this.openHints = this.openHints.filter((h) => h.row !== row);
    this.openHints.push({ row, t: 1.6 });
  }

  // --- Dominoes ----------------------------------------------------------

  public planDomino(
    playerX: number,
    playerHitY: number,
    visibleLeft: number,
    visibleRight: number,
    preferLower: boolean,
    minDist: number,
  ): DominoPlan {
    this.raiseAll();
    const lane = this.laneAt(playerHitY);
    const rowIndex = this.rowBeside(lane, preferLower);
    const row = this.rows[rowIndex];
    row.shiftTo(this.pickReachableGap(row, playerX, minDist, visibleLeft, visibleRight), 0.4);
    this.hint(row);

    const range = row.gapRange();
    const rowMid = row.start + (row.cellCount * row.pitch) / 2;
    // The wave starts at the far end so the player always sees it coming
    const waveDir: 1 | -1 = playerX >= rowMid ? 1 : -1;
    const order = row.slots.map((_, i) => i);
    if (waveDir === -1) order.reverse();
    return {
      lane,
      fallDir: rowIndex === lane ? -1 : 1,
      row,
      order,
      waveDir,
      safeZone: {
        x: range.from,
        y: this.laneCenterY(lane) - this.laneH / 2,
        width: range.to - range.from,
        height: this.laneH,
      },
    };
  }

  public laneRect(lane: number, x: number, width: number): LaneRect {
    return { x, y: this.laneCenterY(lane) - this.laneH / 2, width, height: this.laneH };
  }

  /** Target centre x of a slot once the row has finished shuffling. */
  public slotTargetX(row: ParkingRow, slotIndex: number): number {
    return row.positionAt(row.slots[slotIndex].toCell).x;
  }

  public topple(plan: DominoPlan, slotIndex: number): void {
    const slot = plan.row.slots[slotIndex];
    const obs = slot?.obstacles[0];
    if (!obs || obs.detached) return;
    obs.detached = true;
    obs.ghost = true;
    this.topples.push({
      obs,
      row: plan.row,
      slot,
      fromX: obs.x,
      fromY: obs.y,
      toX: obs.x + plan.waveDir * 10,
      toY: this.laneCenterY(plan.lane) - 4,
      elapsed: 0,
      phase: 'falling',
      tilt: plan.waveDir * 78,
    });
  }

  private updateTopples(dtSec: number, playerBox: Phaser.Geom.Rectangle): void {
    for (let i = this.topples.length - 1; i >= 0; i--) {
      const t = this.topples[i];
      t.elapsed += dtSec;
      const img = t.obs.visual.list[0] as Phaser.GameObjects.Image | undefined;
      if (t.phase === 'falling') {
        const k = Math.min(1, t.elapsed / TOPPLE_SEC);
        const eased = k * k;
        placeObstacle(
          t.obs,
          Phaser.Math.Linear(t.fromX, t.toX, eased),
          Phaser.Math.Linear(t.fromY, t.toY, eased),
        );
        t.obs.visual.setAngle(t.tilt * eased);
        if (k >= 1) {
          t.phase = 'down';
          if (hasTexture(this.scene, FALLEN_SPRITE) && img instanceof Phaser.GameObjects.Image) {
            t.obs.visual.setAngle(0);
            img.setTexture(FALLEN_SPRITE).setDisplaySize(76, 56);
          } else {
            t.obs.visual.setScale(1.25);
          }
          // Never turn solid on top of the player, otherwise they could get wedged in
          const box = new Phaser.Geom.Rectangle(t.toX - 34, t.toY - 28, 68, 60);
          t.obs.fallen = true;
          t.obs.ghost = Phaser.Geom.Intersects.RectangleToRectangle(box, playerBox);
        }
      } else if (t.phase === 'rising') {
        const k = Math.min(1, t.elapsed / RISE_SEC);
        // The row may already be shuffling, so head for the bike's current spot in it
        const home = t.row.positionAt(t.slot.cell);
        placeObstacle(
          t.obs,
          Phaser.Math.Linear(t.toX, home.x, k),
          Phaser.Math.Linear(t.toY, home.y, k),
        );
        t.obs.visual.setAngle(t.tilt * (1 - k)).setScale(Phaser.Math.Linear(1.25, 1, k));
        if (k >= 1) {
          t.obs.visual.setAngle(0).setScale(1);
          t.obs.detached = false;
          t.obs.ghost = false;
          this.topples.splice(i, 1);
          t.row.syncSlot(t.slot);
        }
      }
    }
  }

  /** Passers-by stand the fallen bikes back up. */
  public raiseAll(): void {
    for (const t of this.topples) {
      if (t.phase === 'rising') continue;
      t.phase = 'rising';
      t.elapsed = 0;
      t.obs.fallen = false;
      t.obs.ghost = true;
      const img = t.obs.visual.list[0];
      if (img instanceof Phaser.GameObjects.Image) {
        const spec = this.world.getObstacleSpec('parked_ebike');
        if (hasTexture(this.scene, spec.sprite)) {
          img.setTexture(spec.sprite).setDisplaySize(spec.width, spec.height);
        }
      }
    }
  }

  // --- Final race --------------------------------------------------------

  public startRace(closeAfterSec: number, warnSec: number): void {
    this.raiseAll();
    for (const row of this.rows) row.truncate(CORRIDOR_CELLS);
    this.raceActive = true;
    this.raceClosed = false;
    this.closeTimer = closeAfterSec;
    this.closeWarnSec = warnSec;
    this.closingGap = null;
  }

  public isLastGapOnly(): boolean {
    return this.raceClosed;
  }

  /** Shout reaction: buys time while a wall gap has not shut yet. */
  public delayClosing(extraSec: number): boolean {
    if (!this.raceActive || this.raceClosed) return false;
    this.closeTimer += extraSec;
    return true;
  }

  private updateRace(dtSec: number, playerBox: Phaser.Geom.Rectangle): void {
    for (const p of this.pushIn) {
      if (p.t >= 1) continue;
      p.t = Math.min(1, p.t + dtSec / 0.3);
      placeObstacle(p.obs, Phaser.Math.Linear(p.fromX, p.toX, p.t), p.obs.y);
      p.obs.visual.setAlpha(Math.min(1, 0.3 + p.t));
      if (p.t >= 1) p.obs.ghost = false;
    }
    if (!this.raceActive || this.raceClosed) return;

    this.closeTimer -= dtSec;
    if (!this.closingGap && this.closeTimer <= this.closeWarnSec) {
      const py = playerBox.centerY;
      // Shuts the gap the player is heading for, so the last one is a real detour
      this.closingGap = [...this.wallGaps].sort(
        (a, b) => Math.abs((a.from + a.to) / 2 - py) - Math.abs((b.from + b.to) / 2 - py),
      )[0];
    }
    const passing = Math.abs(playerBox.centerX - this.wallX) < PARKED_HIT_W / 2 + playerBox.width;
    if (this.closingGap && this.closeTimer <= 0 && !passing) {
      const gap = this.closingGap;
      gap.open = false;
      for (let c = gap.startCell; c < gap.startCell + WALL_GAP_CELLS; c++) {
        const obs = this.addWallBike(c);
        obs.ghost = true;
        gap.bikes.push(obs);
        this.pushIn.push({ obs, fromX: this.wallX + 70, toX: this.wallX, t: 0 });
        placeObstacle(obs, this.wallX + 70, obs.y);
      }
      this.closingGap = null;
      this.raceClosed = true;
      playSfx(this.scene, 'sfx_kickstand');
    }
  }

  // --- Frame update ------------------------------------------------------

  public update(dtSec: number, playerBox: Phaser.Geom.Rectangle): void {
    for (const row of this.rows) row.update(dtSec);
    this.updateTopples(dtSec, playerBox);
    this.updateRace(dtSec, playerBox);
    this.draw(dtSec);
  }

  private draw(dtSec: number): void {
    const g = this.graphics;
    g.clear();
    const pulse = 0.5 + 0.5 * Math.sin(this.scene.time.now * 0.018);

    for (const h of this.openHints) {
      h.t -= dtSec;
      const range = h.row.gapRange();
      const y = h.row.cross - PARKED_HIT_H / 2 - 12;
      g.fillStyle(0x4ade80, 0.2 + pulse * 0.25);
      g.fillRect(range.from, y, range.to - range.from, PARKED_HIT_H + 24);
      g.lineStyle(4, 0x4ade80, 0.95);
      g.strokeRect(range.from, y, range.to - range.from, PARKED_HIT_H + 24);
    }
    this.openHints = this.openHints.filter((h) => h.t > 0);

    const open = this.wallGaps.filter((w) => w.open);
    for (const gap of open) {
      const closing = gap === this.closingGap;
      if (!this.raceActive) continue;
      g.fillStyle(closing ? 0xfacc15 : 0x4ade80, closing ? 0.3 + pulse * 0.45 : 0.3);
      g.fillRect(this.wallX - 42, gap.from + 4, 84, gap.to - gap.from - 8);
    }
    const labelled = this.closingGap ?? (this.raceClosed ? open[0] : null);
    if (this.raceActive && labelled) {
      this.gapLabel
        .setText(this.closingGap ? '这条缝要关了！' : '最后一条缝！')
        .setBackgroundColor(this.closingGap ? '#facc15' : '#4ade80')
        .setPosition(this.wallX - 48, labelled.to - 22)
        .setVisible(true);
    } else {
      this.gapLabel.setVisible(false);
    }
  }

  /** Read-only view for tests and debug tools. */
  public debugState(): {
    lanes: Array<{ top: number; bottom: number }>;
    rows: Array<{ y: number; from: number; to: number; left: number; right: number }>;
    wall: { x: number; gaps: Array<{ from: number; to: number; open: boolean; closing: boolean }> };
    race: boolean;
  } {
    return {
      lanes: [0, 1, 2].map((i) => ({
        top: this.laneCenterY(i) - this.laneH / 2,
        bottom: this.laneCenterY(i) + this.laneH / 2,
      })),
      rows: this.rows.map((r) => {
        const gap = r.gapRange();
        return { y: r.cross, from: gap.from, to: gap.to, left: r.start, right: r.start + r.cellCount * r.pitch };
      }),
      wall: {
        x: this.wallX,
        gaps: this.wallGaps.map((w) => ({ from: w.from, to: w.to, open: w.open, closing: w === this.closingGap })),
      },
      race: this.raceActive,
    };
  }

  public destroy(): void {
    this.clearBikes();
    this.graphics.destroy();
    this.gapLabel.destroy();
  }
}
