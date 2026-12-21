import Phaser from 'phaser';
import type { StaticObstacleEntity } from '../../types';
import { depthFromFootY } from '../../types';
import type { WorldBuilder } from '../WorldBuilder';

/** Parked e-bike collision boxes are bottom-aligned: their centre sits this far below the sprite centre. */
export const PARKED_HIT_OFFSET_Y = 12;
export const PARKED_HIT_W = 47;
export const PARKED_HIT_H = 28;

export const PARKED_TINTS = [0xffffff, 0xffe8cf, 0xd6ecff, 0xe6ffdc, 0xffdfe6];

export interface ParkedSlot {
  obstacles: StaticObstacleEntity[];
  /** Current cell position along the row; fractional while the row shuffles. */
  cell: number;
  fromCell: number;
  toCell: number;
}

export interface ParkingRowOptions {
  axis: 'vertical' | 'horizontal';
  /** Coordinate (y for vertical rows, x for horizontal rows) where cell 0 starts. */
  start: number;
  /** Hit-box centre on the other axis. */
  cross: number;
  /** Extra lines of bikes parked next to each other across the row. */
  crossOffsets?: number[];
  pitch: number;
  cellCount: number;
  gapCells: number;
  gapStart: number;
  segmentId: number;
}

/**
 * A line of parked e-bikes with exactly one gap. Moving the gap shuffles the bikes between
 * the old and the new gap along the row, so the row can never end up fully closed.
 */
export class ParkingRow {
  public readonly axis: 'vertical' | 'horizontal';
  public readonly start: number;
  public readonly cross: number;
  public readonly pitch: number;
  public readonly gapCells: number;
  public cellCount: number;
  public gapStart: number;
  public readonly slots: ParkedSlot[] = [];

  private readonly world: WorldBuilder;
  private readonly crossOffsets: number[];
  private shiftElapsed = 0;
  private shiftDuration = 0;

  constructor(world: WorldBuilder, opts: ParkingRowOptions) {
    this.world = world;
    this.axis = opts.axis;
    this.start = opts.start;
    this.cross = opts.cross;
    this.crossOffsets = opts.crossOffsets ?? [0];
    this.pitch = opts.pitch;
    this.cellCount = opts.cellCount;
    this.gapCells = opts.gapCells;
    this.gapStart = opts.gapStart;

    for (let k = 0; k < this.cellCount - this.gapCells; k++) {
      const cell = this.cellForSlot(k, this.gapStart);
      const obstacles = this.crossOffsets.map((off, line) => {
        const pos = this.positionAt(cell, off);
        const obs = world.addObstacle('parked_ebike', pos.x, pos.y, opts.segmentId);
        obs.rowOwned = true;
        const img = obs.visual.list[0];
        if (img instanceof Phaser.GameObjects.Image) {
          img.setTint(PARKED_TINTS[(k * 2 + line * 3) % PARKED_TINTS.length]);
          img.setFlipX((k + line) % 3 === 0);
        }
        return obs;
      });
      this.slots.push({ obstacles, cell, fromCell: cell, toCell: cell });
    }
  }

  public cellForSlot(slotIndex: number, gapStart: number): number {
    return slotIndex < gapStart ? slotIndex : slotIndex + this.gapCells;
  }

  /** Sprite centre for a (possibly fractional) cell. */
  public positionAt(cell: number, crossOffset = 0): { x: number; y: number } {
    const along = this.start + (cell + 0.5) * this.pitch;
    return this.axis === 'vertical'
      ? { x: this.cross + crossOffset, y: along - PARKED_HIT_OFFSET_Y }
      : { x: along, y: this.cross + crossOffset - PARKED_HIT_OFFSET_Y };
  }

  /** Range along the row that a gap at `gapStart` keeps clear. */
  public gapRange(gapStart = this.gapStart): { from: number; to: number; center: number } {
    const from = this.start + gapStart * this.pitch;
    const to = from + this.gapCells * this.pitch;
    return { from, to, center: (from + to) / 2 };
  }

  public get maxGapStart(): number {
    return this.cellCount - this.gapCells;
  }

  public isShifting(): boolean {
    return this.shiftDuration > 0;
  }

  public shiftTo(nextGapStart: number, durationSec: number): void {
    const clamped = Phaser.Math.Clamp(Math.round(nextGapStart), 0, this.maxGapStart);
    this.gapStart = clamped;
    this.slots.forEach((slot, k) => {
      slot.fromCell = slot.cell;
      slot.toCell = this.cellForSlot(k, clamped);
    });
    this.shiftElapsed = 0;
    this.shiftDuration = Math.max(0.01, durationSec);
  }

  public update(dtSec: number): void {
    if (this.shiftDuration <= 0) return;
    this.shiftElapsed += dtSec;
    const t = Math.min(1, this.shiftElapsed / this.shiftDuration);
    const eased = Phaser.Math.Easing.Sine.InOut(t);
    for (const slot of this.slots) {
      slot.cell = Phaser.Math.Linear(slot.fromCell, slot.toCell, eased);
      this.syncSlot(slot);
    }
    if (t >= 1) this.shiftDuration = 0;
  }

  public syncSlot(slot: ParkedSlot): void {
    slot.obstacles.forEach((obs, line) => {
      if (obs.detached) return;
      const pos = this.positionAt(slot.cell, this.crossOffsets[line]);
      placeObstacle(obs, pos.x, pos.y);
    });
  }

  /** Drives the last `cells` cells' worth of bikes away for good and keeps the gap inside what is left. */
  public truncate(cells: number): void {
    const nextCount = Math.max(this.gapCells + 1, this.cellCount - cells);
    const keep = nextCount - this.gapCells;
    for (const slot of this.slots.splice(keep)) {
      for (const obs of slot.obstacles) this.world.fadeOutObstacle(obs, 260);
    }
    this.cellCount = nextCount;
    this.shiftTo(Math.min(this.gapStart, this.maxGapStart), 0.3);
  }

  public destroy(): void {
    for (const slot of this.slots) {
      for (const obs of slot.obstacles) this.world.removeObstacle(obs);
    }
    this.slots.length = 0;
  }
}

export function placeObstacle(obs: StaticObstacleEntity, x: number, y: number): void {
  obs.x = x;
  obs.y = y;
  obs.visual.setPosition(x, y).setDepth(depthFromFootY(y + obs.height / 2));
}
