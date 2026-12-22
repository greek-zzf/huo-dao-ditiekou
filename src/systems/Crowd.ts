import Phaser from 'phaser';
import type { SegmentRuntime } from '../types';
import { hasTexture } from './AssetManager';
import type { Rng } from './SeededRandom';
import { depthFromFootY } from '../types';

const WALKER_KEYS = ['npc_walker_a', 'npc_walker_b', 'npc_walker_c'] as const;
const WALKER_HEIGHT = 72;
/** Feet box used for bumping into people. */
const FOOT_HALF_W = 15;
const FOOT_HALF_H = 11;
/** Umbrellas make everyone one size wider. */
const RAIN_SCALE = 1.45;
const BUMP_COUNT_COOLDOWN_SEC = 1.2;

interface Walker {
  seg: SegmentRuntime;
  x: number;
  footY: number;
  homeY: number;
  dir: 1 | -1;
  speed: number;
  pauseSec: number;
  nextPauseSec: number;
  bobPhase: number;
  bumpCooldownSec: number;
  touchedSec: number;
  container: Phaser.GameObjects.Container;
  body: Phaser.GameObjects.Image | Phaser.GameObjects.Rectangle;
  umbrella: Phaser.GameObjects.Graphics;
}

export interface CrowdHazard {
  x: number;
  footY: number;
  vx: number;
}

/** 人流: people strolling in both directions. They only get in the way; nobody is ever hurt. */
export class Crowd {
  private readonly walkers: Walker[] = [];
  private raining = false;

  constructor(
    private readonly scene: Phaser.Scene,
    segments: readonly SegmentRuntime[],
    private readonly rng: Rng,
  ) {
    for (const seg of segments) {
      if (seg.crowd) this.fill(seg, seg.crowd.onScreen);
    }
  }

  private fill(seg: SegmentRuntime, onScreen: number): void {
    const margin = seg.id === 1 ? 420 : 90;
    const from = seg.startX + margin;
    const to = seg.endX - 90;
    const total = Math.round((onScreen * (to - from)) / this.scene.scale.width);
    let placed = 0;
    while (placed < total) {
      // About a third of the people walk in small groups, which is what clogs the street
      const group = this.rng.next() < 0.34 ? Math.min(total - placed, this.rng.between(2, 3)) : 1;
      const slot = (to - from) / total;
      const x = from + slot * (placed + this.rng.next());
      const footY = this.rng.floatBetween(seg.playableTop + 34, seg.playableBottom - 10);
      const dir: 1 | -1 = this.rng.next() < 0.62 ? -1 : 1;
      const cfg = seg.crowd!;
      const speed = this.rng.floatBetween(cfg.speedMin, cfg.speedMax);
      for (let i = 0; i < group; i++) {
        this.add(seg, x + i * 30 * dir, footY + (i % 2 === 0 ? 0 : 24), dir, speed);
      }
      placed += group;
    }
  }

  private add(seg: SegmentRuntime, x: number, footY: number, dir: 1 | -1, speed: number): void {
    const y = Phaser.Math.Clamp(footY, seg.playableTop + 30, seg.playableBottom - 6);
    const key = this.rng.pick(WALKER_KEYS) ?? WALKER_KEYS[0];
    const container = this.scene.add.container(x, y);
    const shadow = this.scene.add.ellipse(0, 0, 40, 13, 0x000000, 0.22);
    let body: Walker['body'];
    if (hasTexture(this.scene, key)) {
      const frame = this.scene.textures.getFrame(key);
      const w = frame && frame.height > 0 ? (WALKER_HEIGHT * frame.width) / frame.height : 32;
      body = this.scene.add.image(0, 3, key).setOrigin(0.5, 1).setDisplaySize(w, WALKER_HEIGHT).setFlipX(dir === 1);
    } else {
      body = this.scene.add.rectangle(0, 0, 26, 56, 0x94a3b8).setOrigin(0.5, 1).setStrokeStyle(2, 0x0f172a);
    }
    const umbrella = this.scene.add.graphics().setVisible(false);
    this.drawUmbrella(umbrella, this.rng.pick([0xef4444, 0x2563eb, 0xfacc15, 0x16a34a]) ?? 0x2563eb);
    container.add([shadow, body, umbrella]);
    this.walkers.push({
      seg,
      x,
      footY: y,
      homeY: y,
      dir,
      speed,
      pauseSec: 0,
      nextPauseSec: this.rng.floatBetween(2, 4),
      bobPhase: this.rng.next() * Math.PI * 2,
      bumpCooldownSec: 0,
      touchedSec: 0,
      container,
      body,
      umbrella,
    });
  }

  private drawUmbrella(g: Phaser.GameObjects.Graphics, color: number): void {
    const top = -WALKER_HEIGHT - 2;
    g.lineStyle(3, 0x1f2937, 1).lineBetween(0, top - 20, 0, top + 34);
    g.fillStyle(color, 1).lineStyle(2.5, 0x1f2937, 1);
    g.beginPath();
    g.arc(0, top + 2, 36, Math.PI, 0);
    g.closePath();
    g.fillPath();
    g.strokePath();
    g.lineBetween(-12, top + 2, -6, top - 32);
    g.lineBetween(12, top + 2, 6, top - 32);
  }

  public update(
    dtSec: number,
    camLeft: number,
    camRight: number,
    hazards: readonly CrowdHazard[],
    raining: boolean,
  ): void {
    if (raining !== this.raining) {
      this.raining = raining;
      for (const w of this.walkers) w.umbrella.setVisible(raining);
    }
    for (const w of this.walkers) {
      w.bumpCooldownSec = Math.max(0, w.bumpCooldownSec - dtSec);
      const visible = w.x > camLeft - 160 && w.x < camRight + 160;
      w.container.setVisible(visible);

      w.nextPauseSec -= dtSec;
      if (w.pauseSec > 0) {
        w.pauseSec -= dtSec;
      } else {
        if (w.nextPauseSec <= 0) {
          w.pauseSec = 1;
          w.nextPauseSec = 1 + this.rng.floatBetween(2, 4);
        }
        w.x += w.dir * w.speed * dtSec;
        w.bobPhase += dtSec * (5 + w.speed * 0.06);
      }
      if (w.x < w.seg.startX + 40) this.turn(w, 1);
      else if (w.x > w.seg.endX - 40) this.turn(w, -1);

      // Step aside for bikes, then drift back to where they were walking
      let targetY = w.homeY;
      for (const h of hazards) {
        const ahead = (w.x - h.x) * Math.sign(h.vx || 1);
        if (ahead < -30 || ahead > 170 || Math.abs(h.footY - w.footY) > 40) continue;
        targetY = w.footY + (w.footY >= h.footY ? 60 : -60);
      }
      const maxStep = (targetY === w.homeY ? 30 : 150) * dtSec;
      w.footY = Phaser.Math.Clamp(
        w.footY + Phaser.Math.Clamp(targetY - w.footY, -maxStep, maxStep),
        w.seg.playableTop + 30,
        w.seg.playableBottom - 6,
      );
      if (!visible) continue;
      const step = w.pauseSec > 0 ? 0 : Math.abs(Math.sin(w.bobPhase)) * 3;
      w.body.setY(3 - step).setAngle(w.pauseSec > 0 ? 0 : Math.sin(w.bobPhase) * 2.5);
      w.container.setPosition(w.x, w.footY).setDepth(depthFromFootY(w.footY));
    }
  }

  private turn(w: Walker, dir: 1 | -1): void {
    if (w.dir === dir) return;
    w.dir = dir;
    if (w.body instanceof Phaser.GameObjects.Image) w.body.setFlipX(dir === 1);
  }

  /** Pushes the player's feet box out of people. `bumped` counts newly met people. */
  public resolvePlayer(
    x: number,
    y: number,
    halfW: number,
    halfH: number,
    dtSec: number,
  ): { x: number; y: number; bumped: number } {
    let outX = x;
    let outY = y;
    let bumped = 0;
    const scale = this.raining ? RAIN_SCALE : 1;
    const hw = FOOT_HALF_W * scale;
    const hh = FOOT_HALF_H * scale;
    for (const w of this.walkers) {
      const dx = outX - w.x;
      // Compare feet with feet, so walking behind someone is fine
      const dy = outY + halfH - 6 - w.footY;
      const overX = halfW + hw - Math.abs(dx);
      const overY = 8 + hh - Math.abs(dy);
      if (overX <= 0 || overY <= 0) {
        w.touchedSec = Math.max(0, w.touchedSec - dtSec);
        continue;
      }
      if (w.bumpCooldownSec <= 0) bumped += 1;
      w.bumpCooldownSec = BUMP_COUNT_COOLDOWN_SEC;
      w.touchedSec += dtSec;
      w.pauseSec = Math.max(w.pauseSec, 0.25);
      if (w.touchedSec > 0.35) {
        // Nobody blocks the way for long: they shuffle aside
        w.homeY = Phaser.Math.Clamp(
          w.homeY + (dy >= 0 ? -1 : 1) * 90 * dtSec,
          w.seg.playableTop + 30,
          w.seg.playableBottom - 6,
        );
        w.footY = w.homeY;
      }
      if (overX < overY) outX += dx >= 0 ? overX : -overX;
      else outY += dy >= 0 ? overY : -overY;
    }
    return { x: outX, y: outY, bumped };
  }

  public countVisible(camLeft: number, camRight: number): number {
    return this.walkers.filter((w) => w.x > camLeft && w.x < camRight).length;
  }
}
