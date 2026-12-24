import Phaser from 'phaser';
import { depthFromFootY } from '../types';
import { hasTexture, playSfx } from './AssetManager';
import { addText } from './TextStyle';

/** Picture geometry, shared with scripts/compose-metro-art.py (game px, origin top-left). */
const ART_W = 250;
const ART_H = 336;
const ART_BASE_Y = 318;
const MOUTH = { x: 46, y: 134, w: 158, h: 166 };
/** The threshold sits this far below the top edge of the road. */
const BASE_BELOW_ROAD_TOP = 150;
const CONE_STEP = 54;

export interface MetroEntranceOptions {
  gateX: number;
  endX: number;
  playableTop: number;
  playableBottom: number;
  /** Big lettering on the board, e.g. 地铁站. */
  title: string;
  /** Small line under it, e.g. 灵芝站 · A口. */
  name: string;
  lockedText: string;
  openText: string;
}

/**
 * The metro entrance at the end of every route. Shut behind a rolling shutter and a line of cones
 * until the Boss is beaten; then the shutter rolls up, the light comes on and the player walks down.
 */
export class MetroEntrance {
  /** Where the player lines up in front of the stairs, and where they vanish (feet). */
  public readonly front: { x: number; y: number };
  public readonly inside: { x: number; y: number };
  public readonly depth: number;
  private readonly left: number;
  private readonly top: number;
  private readonly shutter?: Phaser.GameObjects.Image;
  private readonly led: Phaser.GameObjects.Text;
  private readonly status: Phaser.GameObjects.Text;
  private readonly glow: Phaser.GameObjects.Graphics;
  private readonly tape: Phaser.GameObjects.Graphics;
  private readonly arrows: Phaser.GameObjects.Container;
  private readonly cones: Array<{ obj: Phaser.GameObjects.Image | Phaser.GameObjects.Triangle; x: number; y: number }> = [];
  private readonly roll = { t: 0 };
  private opened = false;

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly opts: MetroEntranceOptions,
  ) {
    const { gateX, endX, playableTop, playableBottom } = opts;
    this.left = endX - ART_W - 14;
    const baseY = playableTop + BASE_BELOW_ROAD_TOP;
    this.top = baseY - ART_BASE_Y;
    this.depth = depthFromFootY(baseY - 6);
    // Right-hand side of the stairs, clear of the middle rail
    this.front = { x: this.left + 163, y: baseY + 20 };
    this.inside = { x: this.left + 143, y: this.top + 246 };

    this.glow = scene.add.graphics().setDepth(4).setAlpha(0);
    const mx = this.left + MOUTH.x;
    this.glow.fillStyle(0xfff0b3, 0.55);
    this.glow.fillPoints(
      [
        new Phaser.Math.Vector2(mx - 10, baseY),
        new Phaser.Math.Vector2(mx + MOUTH.w + 10, baseY),
        new Phaser.Math.Vector2(mx + MOUTH.w + 34, baseY + 84),
        new Phaser.Math.Vector2(mx - 46, baseY + 84),
      ],
      true,
    );

    if (hasTexture(scene, 'prop_metro_entrance')) {
      scene.add
        .image(this.left, this.top, 'prop_metro_entrance')
        .setOrigin(0)
        .setDisplaySize(ART_W, ART_H)
        .setDepth(this.depth);
    } else {
      scene.add
        .rectangle(this.left, this.top + 40, ART_W, ART_H - 60, 0x0f5fa8)
        .setOrigin(0)
        .setStrokeStyle(3, 0x1f2329)
        .setDepth(this.depth);
    }
    if (hasTexture(scene, 'prop_metro_shutter')) {
      this.shutter = scene.add
        .image(mx, this.top + MOUTH.y, 'prop_metro_shutter')
        .setOrigin(0)
        .setDisplaySize(MOUTH.w, MOUTH.h)
        .setDepth(this.depth + 0.1);
    }

    addText(scene, this.left + 152, this.top + 61, opts.title, {
      fontSize: '32px',
      color: '#ffffff',
    })
      .setOrigin(0.5)
      .setDepth(this.depth + 0.2);
    addText(
      scene,
      this.left + 134,
      this.top + 90,
      opts.name,
      { fontSize: '14px', color: '#0b3a6b' },
      { outline: false, shadow: false },
    )
      .setOrigin(0.5)
      .setDepth(this.depth + 0.2);
    this.led = addText(
      scene,
      this.left + ART_W / 2,
      this.top + 116,
      '',
      { fontSize: '14px', color: '#f87171' },
      { outline: false, shadow: false },
    )
      .setOrigin(0.5)
      .setDepth(this.depth + 0.2);

    this.addTotem(gateX - 84, playableTop + 4, opts.title.slice(0, 2));

    // The building closes off the upper half of the road; a taped line of cones does the rest
    const coneX = gateX - 8;
    this.tape = scene.add.graphics();
    for (let y = baseY + 16; y <= playableBottom - 2; y += CONE_STEP) {
      const depth = depthFromFootY(y);
      const obj = hasTexture(scene, 'prop_road_cone')
        ? scene.add.image(coneX, y, 'prop_road_cone').setDisplaySize(36, 45).setOrigin(0.5, 1)
        : scene.add.triangle(coneX, y, 0, 40, 30, 40, 15, 0, 0xf97316).setOrigin(0.5, 1);
      obj.setDepth(depth);
      this.cones.push({ obj, x: coneX, y });
    }
    this.tape.setDepth(depthFromFootY(baseY + 10));

    this.status = addText(scene, gateX - 24, playableTop + 26, '', {
      fontSize: '14px',
      color: '#fef08a',
      backgroundColor: '#7f1d1dee',
      padding: { x: 8, y: 4 },
    })
      .setOrigin(1, 0.5)
      .setDepth(38);

    this.arrows = this.createArrows(gateX, baseY);
    this.reset();
  }

  private addTotem(x: number, footY: number, letters: string): void {
    if (!hasTexture(this.scene, 'prop_metro_totem')) return;
    const depth = depthFromFootY(footY);
    this.scene.add
      .image(x, footY, 'prop_metro_totem')
      .setOrigin(0.5, 1)
      .setDisplaySize(50, 152)
      .setDepth(depth);
    addText(this.scene, x, footY - 77, letters.split('').join('\n'), {
      fontSize: '23px',
      color: '#ffffff',
      align: 'center',
    })
      .setOrigin(0.5)
      .setDepth(depth + 0.1);
  }

  /** Green arrows on the ground leading to the stairs, shown once the way is free. */
  private createArrows(gateX: number, baseY: number): Phaser.GameObjects.Container {
    const box = this.scene.add.container(0, 0).setDepth(6);
    const y = baseY + 52;
    const add = (x: number, ay: number, angle: number, i: number) => {
      const g = this.scene.add.graphics({ x, y: ay });
      g.fillStyle(0x16a34a, 0.95).lineStyle(3, 0xf0fdf4, 1);
      g.beginPath();
      g.moveTo(-15, -17);
      g.lineTo(3, -17);
      g.lineTo(19, 0);
      g.lineTo(3, 17);
      g.lineTo(-15, 17);
      g.lineTo(1, 0);
      g.closePath();
      g.fillPath();
      g.strokePath();
      g.setAngle(angle);
      box.add(g);
      this.scene.tweens.add({
        targets: g,
        alpha: { from: 0.35, to: 1 },
        duration: 420,
        delay: i * 130,
        yoyo: true,
        repeat: -1,
      });
    };
    for (let i = 0; i < 5; i++) add(gateX - 170 + i * 56, y, 0, i);
    add(this.front.x, baseY + 46, -90, 5);
    return box;
  }

  private drawTape(): void {
    const g = this.tape;
    g.clear();
    if (this.cones.length < 2) return;
    const x = this.cones[0].x;
    const y0 = this.cones[0].y - 32;
    const y1 = this.cones[this.cones.length - 1].y - 32;
    for (let y = y0, i = 0; y < y1; y += 13, i++) {
      g.lineStyle(5, i % 2 === 0 ? 0xef4444 : 0xffffff, 0.95);
      g.lineBetween(x, y, x, Math.min(y + 13, y1));
    }
  }

  private setShutter(t: number): void {
    const s = this.shutter;
    if (!s) return;
    // Rolls up into the sign: only the part that has not reached the top yet is drawn
    const { width, height } = s.frame;
    s.setVisible(t < 0.985);
    s.setCrop(0, height * t, width, height * (1 - t));
    s.setY(this.top + MOUTH.y - MOUTH.h * t);
  }

  public open(): void {
    if (this.opened) return;
    this.opened = true;
    this.led.setText('正常运营 · 请进站').setColor('#4ade80');
    this.status.setText(this.opts.openText).setStyle({ color: '#f0fdf4', backgroundColor: '#15803dee' });
    this.tape.clear();
    this.arrows.setVisible(true);
    playSfx(this.scene, 'sfx_shutter', { volume: 0.7 });
    this.scene.tweens.add({
      targets: this.roll,
      t: 1,
      duration: 620,
      ease: 'Quad.In',
      onUpdate: () => this.setShutter(this.roll.t),
      onComplete: () => this.setShutter(1),
    });
    this.scene.tweens.add({ targets: this.glow, alpha: 1, duration: 700 });
    this.cones.forEach((c, i) => {
      const side = i % 2 === 0 ? 1 : -1;
      this.scene.tweens.add({
        targets: c.obj,
        x: c.x + side * (50 + (i % 3) * 22),
        y: c.y - 70,
        angle: side * 200,
        alpha: 0,
        duration: 480,
        delay: i * 45,
        ease: 'Quad.Out',
      });
    });
  }

  public reset(): void {
    this.opened = false;
    this.scene.tweens.killTweensOf([this.roll, this.glow, ...this.cones.map((c) => c.obj)]);
    this.roll.t = 0;
    this.setShutter(0);
    this.glow.setAlpha(0);
    this.arrows.setVisible(false);
    this.led.setText('暂停进站 · Boss 堵门中').setColor('#f87171');
    this.status.setText(this.opts.lockedText).setStyle({ color: '#fef08a', backgroundColor: '#7f1d1dee' });
    for (const c of this.cones) c.obj.setPosition(c.x, c.y).setAngle(0).setAlpha(1);
    this.drawTape();
  }

  /** Lamps for the night route: the lit board, and the stairs once they are open. */
  public getLights(): Array<{ x: number; y: number; radius: number; strength: number }> {
    const cx = this.left + ART_W / 2;
    const lights = [
      { x: cx, y: this.top + 78, radius: 170, strength: 0.95 },
      { x: this.opts.gateX - 84, y: this.opts.playableTop - 80, radius: 90, strength: 0.85 },
    ];
    if (this.opened) lights.push({ x: cx, y: this.top + 250, radius: 210, strength: 0.95 });
    return lights;
  }
}
