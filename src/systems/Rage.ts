import Phaser from 'phaser';
import type { TuningConfig } from '../types';
import { hasTexture } from './AssetManager';
import { addText } from './TextStyle';

const BAR_X = 58;
const BAR_Y = 71;
const BAR_W = 140;

export interface RageView {
  x: number;
  y: number;
  height: number;
  image?: Phaser.GameObjects.Image;
}

/**
 * 火气: narrow escapes fill the meter, a full meter makes the commuter snap (急眼了) and for a few
 * seconds everything he touches goes flying. During a Boss fight a full meter waits and soaks up
 * one hit instead.
 */
export class Rage {
  private shouts: Phaser.GameObjects.Text[] = [];
  private meter = 0;
  private activeSec = 0;
  private activeTotalSec = 1;
  private ghostTimerSec = 0;
  private edgeAlpha = 0;
  private readonly cfg: TuningConfig['rage'];
  private readonly barFill: Phaser.GameObjects.Rectangle;
  private readonly label: Phaser.GameObjects.Text;
  private readonly flames: Phaser.GameObjects.Graphics;
  private readonly mark: Phaser.GameObjects.Graphics;
  private readonly edges: Phaser.GameObjects.Graphics;

  constructor(
    private readonly scene: Phaser.Scene,
    tuning: TuningConfig,
    hudDepth: number,
    private readonly isReducedMotion: () => boolean,
  ) {
    this.cfg = tuning.rage;
    this.label = addText(scene, 20, BAR_Y - 7, '火气', { fontSize: '13px', color: '#94a3b8' })
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    scene.add
      .rectangle(BAR_X, BAR_Y, BAR_W, 9, 0x334155)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.barFill = scene.add
      .rectangle(BAR_X, BAR_Y, 1, 9, 0xf97316)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 2);
    this.flames = scene.add.graphics();
    this.mark = scene.add.graphics().setDepth(61).setVisible(false);
    this.drawMark();
    this.edges = scene.add.graphics().setScrollFactor(0).setDepth(91).setAlpha(0);
    const { width, height } = scene.scale;
    for (let i = 0; i < 6; i++) {
      this.edges.lineStyle(12, 0xf97316, 0.34 * (1 - i / 6));
      this.edges.strokeRect(6 + i * 12, 90 + i * 12, width - 12 - i * 24, height - 96 - i * 24);
    }
  }

  public isActive(): boolean {
    return this.activeSec > 0;
  }

  public isFull(): boolean {
    return this.meter >= 100;
  }

  /** Returns true when this filled the meter up. */
  public add(amount: number): boolean {
    if (this.isActive() || this.isFull()) return false;
    this.meter = Math.min(100, this.meter + amount);
    return this.isFull();
  }

  /** Spends a full meter to soak up one Boss hit. */
  public spendGuard(): boolean {
    if (this.isActive() || !this.isFull()) return false;
    this.meter = 0;
    return true;
  }

  public start(sec = this.cfg.durationSec): void {
    this.meter = 0;
    this.activeSec = sec;
    this.activeTotalSec = sec;
  }

  /** Lets it run out quickly, e.g. when a Boss fight begins. */
  public cap(sec: number): void {
    this.activeSec = Math.min(this.activeSec, sec);
  }

  /** Returns true on the frame it runs out. */
  public update(dtSec: number, view: RageView): boolean {
    const was = this.isActive();
    if (was) this.activeSec = Math.max(0, this.activeSec - dtSec);
    const on = this.isActive();
    this.updateHud(on);
    this.flames.clear();
    this.mark.setVisible(on);
    this.edgeAlpha = Phaser.Math.Linear(this.edgeAlpha, on ? 1 : 0, Math.min(1, dtSec * 7));
    this.edges.setAlpha(this.edgeAlpha < 0.02 ? 0 : this.edgeAlpha);
    if (on) {
      this.drawFlames(view);
      const t = this.scene.time.now / 1000;
      this.mark
        .setPosition(view.x + 19, view.y - view.height * 0.62)
        .setScale(1 + 0.16 * Math.sin(t * 9));
      this.ghostTimerSec -= dtSec;
      if (this.ghostTimerSec <= 0 && !this.isReducedMotion()) {
        this.ghostTimerSec = 0.07;
        this.dropGhost(view);
      }
    }
    return was && !on;
  }

  private updateHud(on: boolean): void {
    if (on) {
      const hot = Math.sin(this.scene.time.now * 0.012) > 0;
      this.barFill.setSize(BAR_W * (this.activeSec / this.activeTotalSec), 9).setFillStyle(hot ? 0xef4444 : 0xf97316);
      this.label.setText('急眼').setColor('#f87171');
      return;
    }
    this.barFill.setSize(Math.max(1, (BAR_W * this.meter) / 100), 9);
    this.barFill.setFillStyle(this.isFull() ? 0xef4444 : 0xf97316);
    this.label.setText(this.isFull() ? '护体' : '火气').setColor(this.isFull() ? '#fca5a5' : '#94a3b8');
  }

  /** Cartoon flames licking up around the player. */
  private drawFlames(view: RageView): void {
    const g = this.flames;
    const footY = view.y + view.height / 2;
    g.setDepth(footY / 1000 + 45);
    const t = this.scene.time.now / 1000;
    const fade = Math.min(1, this.activeSec / 0.5);
    for (const [color, scale, alpha] of [
      [0xf97316, 1, 0.55],
      [0xfde047, 0.62, 0.7],
    ] as const) {
      g.fillStyle(color, alpha * fade);
      for (let i = 0; i < 7; i++) {
        const u = (i - 3) / 3;
        const x = view.x + u * 31;
        const h = (52 - Math.abs(u) * 22 + 13 * Math.sin(t * 13 + i * 1.9)) * scale;
        const w = 11 * scale;
        const lean = 5 * Math.sin(t * 9 + i);
        g.beginPath();
        g.moveTo(x - w, footY + 3);
        g.lineTo(x - w * 0.7, footY - h * 0.45);
        g.lineTo(x + lean, footY - h);
        g.lineTo(x + w * 0.7, footY - h * 0.45);
        g.lineTo(x + w, footY + 3);
        g.closePath();
        g.fillPath();
      }
    }
  }

  /** The little red vein mark comics put on angry people. */
  private drawMark(): void {
    const g = this.mark;
    for (const [w, c] of [
      [8, 0x0f172a],
      [4.5, 0xef4444],
    ] as const) {
      g.lineStyle(w, c, 1);
      for (const [sx, sy] of [
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ]) {
        g.beginPath();
        g.moveTo(sx * 4, sy * 12);
        g.lineTo(sx * 5, sy * 5);
        g.lineTo(sx * 12, sy * 4);
        g.strokePath();
      }
    }
  }

  private dropGhost(view: RageView): void {
    const src = view.image;
    if (!src || !hasTexture(this.scene, src.texture.key)) return;
    const ghost = this.scene.add
      .image(view.x, view.y, src.texture.key)
      .setDisplaySize(src.displayWidth * 1.2, src.displayHeight * 1.2)
      .setFlipX(src.flipX)
      .setTint(0xfb923c)
      .setAlpha(0.45)
      .setDepth(44.9);
    this.scene.tweens.add({ targets: ghost, alpha: 0, duration: 260, onComplete: () => ghost.destroy() });
  }

  /** Big comic lettering slapped across the screen. A new one replaces the last one. */
  public shoutOut(text: string, sub?: string): void {
    const { width } = this.scene.scale;
    this.scene.tweens.killTweensOf(this.shouts);
    this.shouts.forEach((p) => p.destroy());
    const big = addText(this.scene, width / 2, 220, text, {
      fontSize: '84px',
      color: '#fde047',
      stroke: '#7f1d1d',
      strokeThickness: 12,
    })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(97)
      .setAngle(-5);
    const parts: Phaser.GameObjects.Text[] = [big];
    if (sub) {
      parts.push(
        addText(this.scene, width / 2, 286, sub, {
          fontSize: '24px',
          color: '#ffffff',
          stroke: '#7f1d1d',
          strokeThickness: 6,
        })
          .setOrigin(0.5)
          .setScrollFactor(0)
          .setDepth(97)
          .setAngle(-3),
      );
    }
    this.shouts = parts;
    if (!this.isReducedMotion()) {
      big.setScale(2.1);
      this.scene.tweens.add({ targets: big, scale: 1, duration: 170, ease: 'Back.Out' });
    }
    this.scene.tweens.add({
      targets: parts,
      alpha: 0,
      delay: 620,
      duration: 260,
      onComplete: () => {
        parts.forEach((p) => p.destroy());
        if (this.shouts === parts) this.shouts = [];
      },
    });
  }
}
