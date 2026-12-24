import Phaser from 'phaser';

const GRAVITY = 1750;
/** Above the night overlay (44), so things stay visible while they fly. */
const WRECK_DEPTH = 47;
const FADE_SEC = 0.35;

export interface WreckParts {
  container: Phaser.GameObjects.Container;
  /** The part that leaves the ground; the container itself when missing. */
  root?: Phaser.GameObjects.Container;
  shadow?: Phaser.GameObjects.Ellipse;
  height: number;
}

interface Wreck extends WreckParts {
  mode: 'fly' | 'topple';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  spin: number;
  angle: number;
  bounces: number;
  restSec: number;
  age: number;
}

/** Bikes that were knocked flying or fell over. Purely visual: they can no longer hit anyone. */
export class Wrecks {
  private readonly list: Wreck[] = [];

  constructor(private readonly scene: Phaser.Scene) {}

  /** Knocked through the air: spins, bounces once, then fades. */
  public fly(parts: WreckParts, vx: number, vy: number, vz: number): void {
    this.add(parts, { mode: 'fly', vx, vy, vz, spin: Math.sign(vx || 1) * (420 + vz * 0.35), restSec: 0.25 });
  }

  /** Scared into falling over: tips sideways and slides to a stop. */
  public topple(parts: WreckParts, vx: number, vy: number): void {
    this.add(parts, { mode: 'topple', vx, vy, vz: 170, spin: Math.sign(vx || 1) * 400, restSec: 1 });
  }

  private add(
    parts: WreckParts,
    motion: Pick<Wreck, 'mode' | 'vx' | 'vy' | 'vz' | 'spin' | 'restSec'>,
  ): void {
    const { container, root, shadow } = parts;
    container.setAlpha(1).setVisible(true).setDepth(WRECK_DEPTH);
    if (root) {
      // Only the bike flies; rings and other markers on the ground disappear
      for (const child of container.list) {
        if (child !== root && child !== shadow) (child as Phaser.GameObjects.Image).setVisible(false);
      }
      root.setVisible(true);
      shadow?.setVisible(true);
    }
    this.list.push({ ...parts, ...motion, x: container.x, y: container.y, z: 0, angle: 0, bounces: 0, age: 0 });
  }

  public update(dtSec: number): void {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const w = this.list[i];
      w.age += dtSec;
      const airborne = w.z > 0 || w.vz > 0;
      if (airborne) {
        w.vz -= GRAVITY * dtSec;
        w.z += w.vz * dtSec;
        if (w.mode === 'fly') w.angle += w.spin * dtSec;
        if (w.z <= 0) {
          w.z = 0;
          this.dust(w.x, w.y + w.height / 2);
          if (w.mode === 'fly' && w.bounces === 0) {
            w.bounces += 1;
            w.vz = Math.abs(w.vz) * 0.36;
            w.vx *= 0.55;
            w.vy *= 0.4;
            w.spin *= 0.5;
          } else {
            w.vz = 0;
          }
        }
      } else {
        const drag = Math.exp(-6 * dtSec);
        w.vx *= drag;
        w.vy *= drag;
        w.restSec -= dtSec;
      }
      if (w.mode === 'topple') w.angle = Phaser.Math.Clamp(w.angle + w.spin * dtSec, -84, 84);
      w.x += w.vx * dtSec;
      w.y += w.vy * dtSec;

      const alpha = w.restSec < 0 ? Math.max(0, 1 + w.restSec / FADE_SEC) : 1;
      // Lying on its side the bike is lower than it was standing up
      const lie = w.mode === 'topple' ? (Math.abs(w.angle) / 84) * w.height * 0.2 : 0;
      if (w.root) {
        w.container.setPosition(w.x, w.y);
        w.root.setPosition(0, lie - w.z).setAngle(w.angle);
        w.shadow?.setScale(Math.max(0.35, 1 - w.z / 420)).setAlpha(Math.max(0.25, 1 - w.z / 300));
      } else {
        w.container.setPosition(w.x, w.y + lie - w.z).setAngle(w.angle);
      }
      w.container.setAlpha(alpha);
      if (alpha <= 0) {
        w.container.destroy();
        this.list.splice(i, 1);
      }
    }
  }

  private dust(x: number, y: number): void {
    for (let i = 0; i < 4; i++) {
      const puff = this.scene.add.circle(x + (i - 1.5) * 14, y - 4, 7 + (i % 2) * 3, 0xe2e8f0, 0.7).setDepth(WRECK_DEPTH - 0.5);
      this.scene.tweens.add({
        targets: puff,
        x: puff.x + (i - 1.5) * 16,
        y: puff.y - 14,
        scale: 1.8,
        alpha: 0,
        duration: 340,
        ease: 'Quad.Out',
        onComplete: () => puff.destroy(),
      });
    }
  }

  public get count(): number {
    return this.list.length;
  }

  public clear(): void {
    for (const w of this.list) w.container.destroy();
    this.list.length = 0;
  }
}
