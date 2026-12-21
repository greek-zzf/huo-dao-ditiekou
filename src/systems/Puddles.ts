import Phaser from 'phaser';
import type { PuddlesEventConfig, SegmentRuntime } from '../types';
import { playSfx } from './AssetManager';
import type { Rng } from './SeededRandom';
import type { WorldBuilder } from './WorldBuilder';

interface Puddle {
  x: number;
  y: number;
  rx: number;
  ry: number;
  graphics: Phaser.GameObjects.Graphics;
  cooldown: number;
}

export interface PuddleBike {
  footX: number;
  footY: number;
  speed: number;
}

/** 路面积水: patches of water that slow the player down and splash when a bike rides through. */
export class Puddles {
  private readonly scene: Phaser.Scene;
  private readonly world: WorldBuilder;
  private readonly cfg: PuddlesEventConfig;
  private readonly patches: Puddle[] = [];
  private splashOverlay?: Phaser.GameObjects.Graphics;
  private splashSec = 0;
  private splashCooldown = 0;

  constructor(scene: Phaser.Scene, world: WorldBuilder, cfg: PuddlesEventConfig) {
    this.scene = scene;
    this.world = world;
    this.cfg = cfg;
  }

  /** Lays a run of puddles ahead of `fromX`; positions come from the daily RNG. */
  public spawn(fromX: number, rng: Rng): void {
    const count = rng.between(this.cfg.countMin, this.cfg.countMax);
    let x = fromX;
    for (let i = 0; i < count; i++) {
      x += rng.floatBetween(this.cfg.spacingMinPx, this.cfg.spacingMaxPx);
      const rx = rng.floatBetween(74, 104);
      const ry = rng.floatBetween(26, 36);
      const t = rng.next();
      const seg = this.world.getSegmentAtX(x);
      if (!this.canPlace(x, seg)) continue;
      const y = Phaser.Math.Linear(seg.playableTop + ry + 16, seg.playableBottom - ry - 12, t);
      this.patches.push({ x, y, rx, ry, graphics: this.drawPatch(x, y, rx, ry), cooldown: 0 });
    }
  }

  private canPlace(x: number, seg: SegmentRuntime): boolean {
    if (seg.mechanicType === 'subway_boss' || x > seg.endX - 90) return false;
    return !this.world.parkingSea?.isNearRow(x, 110);
  }

  private drawPatch(x: number, y: number, rx: number, ry: number): Phaser.GameObjects.Graphics {
    const g = this.scene.add.graphics({ x, y }).setDepth(3);
    g.fillStyle(0x1e3a5f, 0.35);
    g.fillEllipse(0, 3, rx * 2 + 10, ry * 2 + 8);
    g.fillStyle(0x7fb4d6, 0.85);
    g.fillEllipse(0, 0, rx * 2, ry * 2);
    g.fillEllipse(rx * 0.62, ry * 0.45, rx * 0.9, ry * 1.1);
    g.fillStyle(0xd7eefb, 0.75);
    g.fillEllipse(-rx * 0.32, -ry * 0.34, rx * 0.8, ry * 0.42);
    g.lineStyle(2.5, 0x33566f, 0.8);
    g.strokeEllipse(0, 0, rx * 2, ry * 2);
    g.setAlpha(0);
    this.scene.tweens.add({ targets: g, alpha: 1, duration: 500 });
    return g;
  }

  private contains(p: Puddle, x: number, y: number): boolean {
    const dx = (x - p.x) / p.rx;
    const dy = (y - p.y) / p.ry;
    return dx * dx + dy * dy <= 1;
  }

  public getSpeedMultiplier(footX: number, footY: number): number {
    return this.patches.some((p) => this.contains(p, footX, footY - 6))
      ? this.cfg.speedMultiplier
      : 1;
  }

  public update(
    dtSec: number,
    bikes: PuddleBike[],
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
  ): void {
    this.splashCooldown = Math.max(0, this.splashCooldown - dtSec);
    if (this.splashSec > 0) {
      this.splashSec = Math.max(0, this.splashSec - dtSec);
      this.splashOverlay?.setAlpha(Math.min(1, (this.splashSec / this.cfg.splashSec) * 1.6));
      if (this.splashSec <= 0) this.splashOverlay?.setVisible(false);
    }
    for (let i = this.patches.length - 1; i >= 0; i--) {
      const p = this.patches[i];
      if (p.x < camLeft - 400) {
        p.graphics.destroy();
        this.patches.splice(i, 1);
        continue;
      }
      p.cooldown = Math.max(0, p.cooldown - dtSec);
      if (p.cooldown > 0 || p.x > camRight + 120) continue;
      const hit = bikes.find((b) => b.speed > 60 && this.contains(p, b.footX, b.footY - 6));
      if (!hit) continue;
      p.cooldown = 1;
      this.burst(hit.footX, hit.footY);
      if (Math.hypot(hit.footX - playerX, hit.footY - playerY) < this.cfg.splashRangePx) {
        this.splashScreen();
      }
    }
  }

  private burst(x: number, y: number): void {
    playSfx(this.scene, 'sfx_splash');
    for (let i = 0; i < 9; i++) {
      const drop = this.scene.add
        .circle(x, y - 6, Phaser.Math.Between(3, 7), 0xbfe3f7, 0.95)
        .setStrokeStyle(1.5, 0x33566f)
        .setDepth(42);
      this.scene.tweens.add({
        targets: drop,
        x: x + Phaser.Math.Between(-90, 90),
        y: y - Phaser.Math.Between(24, 92),
        alpha: 0,
        duration: Phaser.Math.Between(300, 480),
        ease: 'Quad.Out',
        onComplete: () => drop.destroy(),
      });
    }
  }

  /** Water on the "lens" for half a second. Never more often than every 2.5 s. */
  private splashScreen(): void {
    if (this.splashCooldown > 0) return;
    this.splashCooldown = 2.5;
    this.splashSec = this.cfg.splashSec;
    if (!this.splashOverlay) {
      this.splashOverlay = this.scene.add.graphics().setScrollFactor(0).setDepth(91);
    }
    const g = this.splashOverlay;
    const { width, height } = this.scene.scale;
    g.clear().setVisible(true).setAlpha(1);
    for (let i = 0; i < 15; i++) {
      const r = Phaser.Math.Between(26, 78);
      const x = Phaser.Math.Between(60, width - 60);
      const y = Phaser.Math.Between(130, height - 40);
      g.fillStyle(0x9fcbe3, 0.72);
      g.fillCircle(x, y, r);
      g.fillEllipse(x + r * 0.2, y + r * 0.9, r * 0.5, r * 1.3);
      g.fillStyle(0xf0f9ff, 0.6);
      g.fillCircle(x - r * 0.3, y - r * 0.3, r * 0.24);
    }
  }

  public clear(): void {
    for (const p of this.patches) p.graphics.destroy();
    this.patches.length = 0;
    this.splashSec = 0;
    this.splashOverlay?.destroy();
    this.splashOverlay = undefined;
  }
}
