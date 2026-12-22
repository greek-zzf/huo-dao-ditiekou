import Phaser from 'phaser';
import type { SegmentNightConfig, SegmentRuntime } from '../types';
import { depthFromFootY } from '../types';
import { hasTexture } from './AssetManager';

/** The darkness is painted small and scaled up: soft edges for free, and cheap on phones. */
const SCALE = 4;
// Above everything on the ground, below speech bubbles, floating text and warnings
const NIGHT_DEPTH = 44;
const SMOKE_DEPTH = 44.5;
const FLASH_DEPTH = 96;
const PLAYER_LIGHT = 220;
const PLAYER_LIGHT_LAMPS_OUT = 120;
const PLAYER_LIGHT_BLINDED = 90;
const LAMP_LIGHT = 210;
const DARK_COLOR = '7, 11, 32';

export interface NightLight {
  x: number;
  y: number;
  /** Soft circle around the source. */
  radius: number;
  /** Beam direction and length; leave out for a plain glow. */
  dirX?: number;
  dirY?: number;
  beam?: number;
  beamWidth?: number;
  strength?: number;
  /** Tint painted on top, as [r, g, b, alpha]. */
  color?: [number, number, number, number];
}

export interface NightView {
  camLeft: number;
  segment: SegmentRuntime;
  playerX: number;
  playerY: number;
  lights: readonly NightLight[];
  lampsOut: boolean;
}

interface Lamp {
  x: number;
  y: number;
  lit: boolean;
}

interface SmokePuff {
  image: Phaser.GameObjects.Image;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
}

/** 夜色: darkness with holes cut out for the player, headlights and lamps, plus smoke and flashes. */
export class Night {
  private readonly textureKey: string;
  private readonly texture: Phaser.Textures.CanvasTexture;
  private readonly image: Phaser.GameObjects.Image;
  private readonly lamps: Lamp[] = [];
  private readonly radial: HTMLCanvasElement;
  private readonly beam: HTMLCanvasElement;
  private readonly puffs: SmokePuff[] = [];
  private readonly flashFill: Phaser.GameObjects.Rectangle;
  private readonly flashEdges: Phaser.GameObjects.Graphics;
  private smokeTimerSec = 0;
  private smokeBurst = 0;
  private dark = 0;
  private topLight = 0;
  private playerRadius = PLAYER_LIGHT;
  private blindSec = 0;
  private flashWarnSec = 0;
  private flashWarnTotal = 1;
  private flashAlpha = 0;

  constructor(
    private readonly scene: Phaser.Scene,
    segments: readonly SegmentRuntime[],
    private readonly isReducedMotion: () => boolean,
  ) {
    const { width, height } = scene.scale;
    const w = Math.ceil(width / SCALE);
    const h = Math.ceil(height / SCALE);
    this.textureKey = 'night_mask';
    if (scene.textures.exists(this.textureKey)) scene.textures.remove(this.textureKey);
    this.texture = scene.textures.createCanvas(this.textureKey, w, h)!;
    this.image = scene.add
      .image(0, 0, this.textureKey)
      .setOrigin(0, 0)
      .setDisplaySize(w * SCALE, h * SCALE)
      .setScrollFactor(0)
      .setDepth(NIGHT_DEPTH);
    this.radial = Night.makeRadial();
    this.beam = Night.makeBeam();
    this.flashEdges = scene.add.graphics().setScrollFactor(0).setDepth(FLASH_DEPTH);
    this.flashFill = scene.add
      .rectangle(width / 2, height / 2, width, height, 0xffffff, 1)
      .setScrollFactor(0)
      .setDepth(FLASH_DEPTH)
      .setAlpha(0);
    for (const seg of segments) if (seg.night?.lampSpacing) this.addLamps(seg, seg.night.lampSpacing);
    const first = segments[0]?.night;
    this.dark = first?.dark ?? 0;
    this.topLight = first?.topLight ?? 0;
    this.makeSmokeTexture();
  }

  private static makeRadial(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.5, 'rgba(0,0,0,0.92)');
    grad.addColorStop(0.78, 'rgba(0,0,0,0.45)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return c;
  }

  /** A beam pointing right from the left edge. */
  private static makeBeam(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 80;
    const g = c.getContext('2d')!;
    for (let i = 0; i < 6; i++) {
      const spread = 40 - i * 5;
      const grad = g.createLinearGradient(0, 0, 160, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0.36)');
      grad.addColorStop(0.6, 'rgba(0,0,0,0.2)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(0, 36);
      g.lineTo(160, 40 - spread);
      g.lineTo(160, 40 + spread);
      g.lineTo(0, 44);
      g.closePath();
      g.fill();
    }
    return c;
  }

  private makeSmokeTexture(): void {
    if (this.scene.textures.exists('fx_smoke_puff')) return;
    const t = this.scene.textures.createCanvas('fx_smoke_puff', 128, 128)!;
    const g = t.getContext();
    for (const [x, y, r] of [[64, 66, 46], [40, 58, 34], [90, 56, 34], [54, 88, 32], [82, 88, 30]]) {
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, 'rgba(206,208,220,0.62)');
      grad.addColorStop(1, 'rgba(206,208,220,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
    }
    t.refresh();
  }

  /** One lamp works, the next one does not. */
  private addLamps(seg: SegmentRuntime, spacing: number): void {
    let lit = true;
    for (let x = seg.startX + 190; x < seg.endX - 120; x += spacing) {
      const footY = seg.playableTop + 4;
      if (hasTexture(this.scene, 'prop_lamp_post')) {
        const frame = this.scene.textures.getFrame('prop_lamp_post');
        const h = 180;
        const w = frame && frame.height > 0 ? (h * frame.width) / frame.height : 60;
        this.scene.add
          .image(x, footY, 'prop_lamp_post')
          .setOrigin(0.5, 1)
          .setDisplaySize(w, h)
          .setDepth(depthFromFootY(footY));
      }
      this.lamps.push({ x, y: footY + 92, lit });
      lit = !lit;
    }
  }

  public update(dtSec: number, view: NightView): void {
    const cfg: SegmentNightConfig = view.segment.night ?? { dark: 0, topLight: 0 };
    this.blindSec = Math.max(0, this.blindSec - dtSec);
    const blinded = this.blindSec > 0;
    const ease = Math.min(1, dtSec * (blinded ? 14 : 3.2));
    const darkTo = blinded ? 0.97 : view.lampsOut ? Math.max(0.94, cfg.dark) : cfg.dark;
    this.dark = Phaser.Math.Linear(this.dark, darkTo, ease);
    this.topLight = Phaser.Math.Linear(this.topLight, blinded || view.lampsOut ? 0 : cfg.topLight, ease);
    const radiusTo = blinded ? PLAYER_LIGHT_BLINDED : view.lampsOut ? PLAYER_LIGHT_LAMPS_OUT : PLAYER_LIGHT;
    this.playerRadius = Phaser.Math.Linear(this.playerRadius, radiusTo, ease);
    this.paint(view, blinded);
    this.updateSmoke(dtSec, view);
    this.updateFlash(dtSec);
  }

  private paint(view: NightView, blinded: boolean): void {
    const g = this.texture.getContext();
    const { width, height } = this.texture;
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.clearRect(0, 0, width, height);
    if (this.dark > 0.01) {
      g.fillStyle = `rgba(${DARK_COLOR}, ${this.dark.toFixed(3)})`;
      g.fillRect(0, 0, width, height);
      g.globalCompositeOperation = 'destination-out';
      if (this.topLight > 0.02) {
        // Light spilling out of the shops and lobbies onto the near side of the road
        const edge = view.segment.playableTop / SCALE;
        const grad = g.createLinearGradient(0, edge - 12, 0, edge + 26);
        grad.addColorStop(0, `rgba(0,0,0,${this.topLight.toFixed(3)})`);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, width, edge + 26);
      }
      this.punch(g, view.playerX - view.camLeft, view.playerY, this.playerRadius, 1);
      if (!view.lampsOut && !blinded) {
        for (const l of this.lamps) {
          const x = l.x - view.camLeft;
          if (!l.lit || x < -260 || x > width * SCALE + 260) continue;
          this.punch(g, x, l.y, LAMP_LIGHT, 0.88);
          this.punch(g, x, l.y - 230, 90, 0.8);
        }
      }
      for (const light of view.lights) this.punchLight(g, light, view.camLeft);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      if (!view.lampsOut && !blinded) {
        for (const l of this.lamps) {
          if (l.lit) this.tint(g, l.x - view.camLeft, l.y, LAMP_LIGHT, 'rgba(255, 196, 96, 0.17)');
        }
      }
      for (const light of view.lights) {
        if (!light.color) continue;
        const [r, gr, b, a] = light.color;
        this.tint(g, light.x - view.camLeft, light.y, light.radius, `rgba(${r}, ${gr}, ${b}, ${a})`);
      }
    }
    this.texture.refresh();
  }

  private punch(g: CanvasRenderingContext2D, x: number, y: number, r: number, strength: number): void {
    g.globalAlpha = strength;
    g.drawImage(this.radial, (x - r) / SCALE, (y - r) / SCALE, (r * 2) / SCALE, (r * 2) / SCALE);
    g.globalAlpha = 1;
  }

  private punchLight(g: CanvasRenderingContext2D, l: NightLight, camLeft: number): void {
    const x = l.x - camLeft;
    this.punch(g, x, l.y, l.radius, l.strength ?? 0.85);
    if (!l.beam) return;
    g.save();
    g.translate(x / SCALE, l.y / SCALE);
    g.rotate(Math.atan2(l.dirY ?? 0, l.dirX ?? 1));
    const w = (l.beamWidth ?? 120) / SCALE;
    g.drawImage(this.beam, 0, -w / 2, l.beam / SCALE, w);
    g.restore();
  }

  private tint(g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
    const cx = x / SCALE;
    const cy = y / SCALE;
    const rr = r / SCALE;
    if (cx < -rr || cx > this.texture.width + rr) return;
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, rr);
    grad.addColorStop(0, color);
    grad.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
    g.fillStyle = grad;
    g.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
  }

  /** 烧烤烟: gusts roll off the grills and hide part of the pavement for a moment. */
  private updateSmoke(dtSec: number, view: NightView): void {
    const seg = view.segment;
    const every = seg.night?.smokeEverySec;
    if (every) {
      this.smokeTimerSec -= dtSec;
      if (this.smokeTimerSec <= 0) {
        this.smokeBurst += 1;
        // Grills stand every 320 px; take turns so the smoke is never everywhere
        const grill = Math.floor((view.playerX - seg.startX) / 320) + 1 + (this.smokeBurst % 2);
        const x = seg.startX + grill * 320 + 160;
        if (x < seg.endX - 60) {
          for (let i = 0; i < 7; i++) this.addPuff(x, seg.playableTop - 12, i);
        }
        this.smokeTimerSec = every;
      }
    }
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.age += dtSec;
      if (p.age >= p.life) {
        p.image.destroy();
        this.puffs.splice(i, 1);
        continue;
      }
      if (p.age < 0) continue;
      const t = p.age / p.life;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      const size = p.size * (0.45 + t * 0.9);
      p.image
        .setPosition(p.x, p.y)
        .setDisplaySize(size, size)
        .setAlpha(0.85 * Math.min(1, t * 6) * Math.min(1, (1 - t) * 2.2));
    }
  }

  private addPuff(x: number, y: number, i: number): void {
    const spread = (i * 0.618) % 1;
    this.puffs.push({
      image: this.scene.add.image(x, y, 'fx_smoke_puff').setDepth(SMOKE_DEPTH).setAlpha(0).setAngle(i * 50),
      x: x + (spread - 0.5) * 70,
      y,
      vx: -26 - spread * 34,
      vy: 74 + ((i * 37) % 40),
      age: -i * 0.17,
      life: 2.9,
      size: 200 + ((i * 53) % 70),
    });
  }

  /** The screen edges turn white for a moment, so nobody is caught out by the flash. */
  public warnFlash(sec: number): void {
    this.flashWarnSec = sec;
    this.flashWarnTotal = sec;
  }

  public cancelFlash(): void {
    this.flashWarnSec = 0;
    this.flashEdges.clear();
  }

  public flash(blindSec: number): void {
    this.cancelFlash();
    this.flashAlpha = this.isReducedMotion() ? 0.3 : 0.78;
    this.blindSec = blindSec;
  }

  private updateFlash(dtSec: number): void {
    if (this.flashWarnSec > 0) {
      this.flashWarnSec = Math.max(0, this.flashWarnSec - dtSec);
      const t = 1 - this.flashWarnSec / this.flashWarnTotal;
      const { width, height } = this.scene.scale;
      const g = this.flashEdges.clear();
      for (let i = 0; i < 9; i++) {
        const inset = i * 13;
        g.lineStyle(13, 0xffffff, 0.62 * t * (1 - i / 9));
        g.strokeRect(inset + 6, inset + 6, width - inset * 2 - 12, height - inset * 2 - 12);
      }
    }
    // One soft fade, never a strobe
    this.flashAlpha = Math.max(0, this.flashAlpha - dtSec * 1.7);
    this.flashFill.setAlpha(this.flashAlpha);
  }

  public destroy(): void {
    for (const p of this.puffs) p.image.destroy();
    this.puffs.length = 0;
    this.image.destroy();
    this.flashFill.destroy();
    this.flashEdges.destroy();
    if (this.scene.textures.exists(this.textureKey)) this.scene.textures.remove(this.textureKey);
  }
}
