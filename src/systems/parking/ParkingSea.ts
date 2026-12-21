import Phaser from 'phaser';
import type { SegmentParkingConfig, SegmentRuntime } from '../../types';
import { hasTexture, playSfx } from '../AssetManager';
import type { Rng } from '../SeededRandom';
import { addText } from '../TextStyle';
import type { WorldBuilder } from '../WorldBuilder';
import { PARKED_HIT_W, PARKED_TINTS, ParkingRow } from './ParkingRow';

const LINE_GAP_PX = 58;
const SHIFT_SEC = 0.55;

type RowPhase = 'idle' | 'warn' | 'moving';

interface SeaRow {
  row: ParkingRow;
  x: number;
  phase: RowPhase;
  timer: number;
  nextGap: number;
  closingLabel: Phaser.GameObjects.Text;
  openingLabel: Phaser.GameObjects.Text;
}

export interface SteerResult {
  dy: number;
  hold: boolean;
}

/**
 * 电鸡停车海: a few double-parked rows across the whole road, each with a single gap that
 * keeps moving. The closing gap flashes yellow and the next one is marked green for `warnSec`.
 */
export class ParkingSea {
  public readonly segment: SegmentRuntime;
  private readonly cfg: SegmentParkingConfig;
  private readonly scene: Phaser.Scene;
  private readonly rng: Rng;
  private readonly rows: SeaRow[] = [];
  private readonly scenery: Phaser.GameObjects.Image[] = [];
  private readonly graphics: Phaser.GameObjects.Graphics;
  private readonly bandHalfW = LINE_GAP_PX / 2 + PARKED_HIT_W / 2;

  constructor(
    scene: Phaser.Scene,
    world: WorldBuilder,
    seg: SegmentRuntime,
    cfg: SegmentParkingConfig,
    rng: Rng,
  ) {
    this.scene = scene;
    this.segment = seg;
    this.cfg = cfg;
    this.rng = rng;
    this.graphics = scene.add.graphics().setDepth(4);

    this.parkAlongKerbs(world);
    const pitch = (seg.playableBottom - seg.playableTop) / cfg.cells;
    let prevGap = -99;
    for (let i = 0; i < cfg.rows; i++) {
      const x = seg.startX + cfg.firstRowOffset + i * cfg.rowSpacing;
      const gapStart = this.pickGap(cfg.cells - cfg.gapCells, prevGap);
      prevGap = gapStart;
      const row = new ParkingRow(world, {
        axis: 'vertical',
        start: seg.playableTop,
        cross: x,
        crossOffsets: [-LINE_GAP_PX / 2, LINE_GAP_PX / 2],
        pitch,
        cellCount: cfg.cells,
        gapCells: cfg.gapCells,
        gapStart,
        segmentId: seg.id,
      });
      this.rows.push({
        row,
        x,
        phase: 'idle',
        timer: rng.floatBetween(cfg.shiftMinSec, cfg.shiftMaxSec),
        nextGap: gapStart,
        closingLabel: this.makeLabel('要关了', '#1e293b', '#facc15'),
        openingLabel: this.makeLabel('这边让', '#052e16', '#4ade80'),
      });
    }
  }

  /** Scenery only: packed e-bikes along both kerbs, outside the walkable area. */
  private parkAlongKerbs(world: WorldBuilder): void {
    const spec = world.getObstacleSpec('parked_ebike');
    if (!hasTexture(this.scene, spec.sprite)) return;
    const { startX, endX, playableTop, playableBottom } = this.segment;
    const lines = [
      { footY: playableTop - 4, from: startX + 200 },
      { footY: playableBottom + 62, from: startX + 640 },
      { footY: playableBottom + 104, from: startX + 610 },
    ];
    for (const line of lines) {
      for (let x = line.from; x < endX - 190; x += 47) {
        if (this.rng.next() < 0.07) continue;
        const y = line.footY - spec.height / 2 + this.rng.floatBetween(-3, 3);
        this.scenery.push(
          this.scene.add
            .image(x + this.rng.floatBetween(-4, 4), y, spec.sprite)
            .setDisplaySize(spec.width, spec.height)
            .setTint(PARKED_TINTS[this.scenery.length % PARKED_TINTS.length])
            .setFlipX(this.rng.next() < 0.35)
            .setDepth(2 + (y / 1000)),
        );
      }
    }
  }

  private makeLabel(text: string, color: string, bg: string): Phaser.GameObjects.Text {
    return addText(
      this.scene,
      0,
      0,
      text,
      { fontSize: '18px', color, backgroundColor: bg, padding: { x: 8, y: 3 } },
      { outline: false, shadow: false },
    )
      .setOrigin(0.5)
      .setDepth(43)
      .setVisible(false);
  }

  private pickGap(maxStart: number, avoid: number): number {
    const options: number[] = [];
    for (let g = 0; g <= maxStart; g++) {
      if (Math.abs(g - avoid) >= this.cfg.gapCells) options.push(g);
    }
    return this.rng.pick(options) ?? this.rng.between(0, maxStart);
  }

  public contains(x: number): boolean {
    return x >= this.segment.startX && x < this.segment.endX;
  }

  /** True when x is inside (or right next to) one of the rows, where nothing else may be placed. */
  public isNearRow(x: number, pad = 0): boolean {
    return this.rows.some((r) => Math.abs(x - r.x) < this.bandHalfW + pad);
  }

  public update(
    dtSec: number,
    camLeft: number,
    camRight: number,
    occupantXs: Array<{ x: number; halfW: number }>,
  ): void {
    this.graphics.clear();
    for (const r of this.rows) {
      const onScreen = r.x > camLeft - 160 && r.x < camRight + 160;
      if (!onScreen) {
        r.closingLabel.setVisible(false);
        r.openingLabel.setVisible(false);
        if (r.phase !== 'moving') continue;
      }

      r.row.update(dtSec);
      if (r.phase === 'idle') {
        r.timer -= dtSec;
        if (r.timer <= this.cfg.warnSec) {
          r.phase = 'warn';
          r.timer = this.cfg.warnSec;
          r.nextGap = this.pickGap(r.row.maxGapStart, r.row.gapStart);
        }
      } else if (r.phase === 'warn') {
        r.timer = Math.max(0, r.timer - dtSec);
        // Bikes wait for whoever is inside the row right now, so nobody gets crushed
        const occupied = occupantXs.some((o) => Math.abs(o.x - r.x) < this.bandHalfW + o.halfW - 4);
        if (r.timer <= 0 && !occupied) {
          r.phase = 'moving';
          r.row.shiftTo(r.nextGap, SHIFT_SEC);
          if (onScreen) playSfx(this.scene, 'sfx_kickstand');
        }
      } else if (!r.row.isShifting()) {
        r.phase = 'idle';
        r.timer = this.rng.floatBetween(this.cfg.shiftMinSec, this.cfg.shiftMaxSec);
      }

      if (onScreen) this.drawRow(r);
    }
  }

  private drawRow(r: SeaRow): void {
    const g = this.graphics;
    const left = r.x - this.bandHalfW - 6;
    const width = (this.bandHalfW + 6) * 2;
    const warn = r.phase === 'warn';
    const cur = r.row.gapRange();
    const pulse = 0.5 + 0.5 * Math.sin(this.scene.time.now * 0.018);

    if (warn) {
      g.fillStyle(0xfacc15, 0.28 + pulse * 0.4);
      g.fillRect(left, cur.from + 4, width, cur.to - cur.from - 8);
      const next = r.row.gapRange(r.nextGap);
      g.lineStyle(4, 0x4ade80, 0.95);
      g.fillStyle(0x4ade80, 0.22);
      g.fillRect(left, next.from + 4, width, next.to - next.from - 8);
      g.strokeRect(left, next.from + 4, width, next.to - next.from - 8);
      r.closingLabel.setPosition(r.x, cur.center).setVisible(true).setAlpha(0.6 + pulse * 0.4);
      r.openingLabel.setPosition(r.x, next.center).setVisible(true);
    } else {
      g.fillStyle(0x4ade80, 0.16);
      g.fillRect(left, cur.from + 4, width, cur.to - cur.from - 8);
      r.closingLabel.setVisible(false);
      r.openingLabel.setVisible(false);
    }
  }

  /**
   * Guides a horizontally moving bike through the gaps: slides it towards the gap of the next
   * row ahead and holds it short of the row until it lines up.
   */
  public steer(
    x: number,
    hitCenterY: number,
    dir: 1 | -1,
    halfW: number,
    dtSec: number,
  ): SteerResult | null {
    let best: SeaRow | null = null;
    let bestDist = Infinity;
    for (const r of this.rows) {
      const ahead = (r.x - x) * dir;
      if (ahead < -(this.bandHalfW + halfW + 8)) continue;
      if (ahead < bestDist) {
        best = r;
        bestDist = ahead;
      }
    }
    if (!best || bestDist > 620) return null;

    const inside = bestDist < this.bandHalfW + halfW;
    const range =
      best.phase === 'warn' && !inside
        ? best.row.gapRange(best.nextGap)
        : best.row.gapRange();
    const diff = range.center - hitCenterY;
    const maxStep = 190 * dtSec;
    const dy = Math.abs(diff) <= 6 ? 0 : Phaser.Math.Clamp(diff, -maxStep, maxStep);
    const atRow = bestDist < this.bandHalfW + halfW + 26;
    const aligned = Math.abs(diff) < 34 && (best.phase !== 'warn' || inside);
    return { dy, hold: atRow && !inside && (!aligned || best.phase === 'moving') };
  }

  /** Read-only view for tests and debug tools. */
  public debugRows(): Array<{ x: number; from: number; to: number; phase: string; nextFrom: number; nextTo: number }> {
    return this.rows.map((r) => {
      const cur = r.row.gapRange();
      const next = r.row.gapRange(r.nextGap);
      return { x: r.x, from: cur.from, to: cur.to, phase: r.phase, nextFrom: next.from, nextTo: next.to };
    });
  }

  public destroy(): void {
    this.graphics.destroy();
    for (const img of this.scenery) img.destroy();
    this.scenery.length = 0;
    for (const r of this.rows) {
      r.closingLabel.destroy();
      r.openingLabel.destroy();
      r.row.destroy();
    }
    this.rows.length = 0;
  }
}
