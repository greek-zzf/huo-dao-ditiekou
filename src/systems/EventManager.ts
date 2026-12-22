import Phaser from 'phaser';
import type { RandomEventId, SegmentRuntime, TuningConfig } from '../types';
import {
  hasTexture,
  playSfx,
  startLoopSfx,
  stopAndDestroySound,
} from './AssetManager';
import type { ManagedLoopSound } from './AssetManager';
import { linesConfig } from './LineManager';
import { addText } from './TextStyle';
import { planEventFromRng } from './DailyRouteManager';
import type { PlannedEvent } from './DailyRouteManager';
import { Puddles } from './Puddles';
import type { PuddleBike } from './Puddles';
import { Rng } from './SeededRandom';
import type { TrafficLight } from './TrafficLight';
import type { ConstructionZoneInfo, WorldBuilder } from './WorldBuilder';

export type { PlannedEvent };

interface RainDrop {
  x: number;
  y: number;
  speedY: number;
  length: number;
}

interface TyphoonBag {
  x: number;
  y: number;
  speedX: number;
  wobblePhase: number;
  scale: number;
}

interface WindStreak {
  x: number;
  y: number;
  speedX: number;
  length: number;
}

export interface EventCallbacks {
  onEventStart: (eventId: RandomEventId, title: string, banner: string) => void;
  onEventEnd: (eventId: RandomEventId) => void;
  onCheckpointTrigger: (telegraphSec: number, reverseSpeedMultiplier: number) => void;
}

export class EventManager {
  public activeEvent: RandomEventId | null = null;
  public activeRemainingSec = 0;
  public triggeredEvent: RandomEventId | null = null;
  public constructionZone: ConstructionZoneInfo | null = null;

  private static readonly DEV_EVENT_ORDER: RandomEventId[] = [
    'rainstorm',
    'checkpoint',
    'delivery_rush',
    'road_construction',
  ];

  private planned: PlannedEvent | null = null;
  private hasTriggered = false;
  private devEventCursor = 0;

  // Visual overlays
  private rainOverlay?: Phaser.GameObjects.Rectangle;
  private rainTile?: Phaser.GameObjects.TileSprite;
  private rainGraphics?: Phaser.GameObjects.Graphics;
  private rainDrops: RainDrop[] = [];
  private rainSound: ManagedLoopSound | null = null;

  private checkpointProp?: Phaser.GameObjects.Container;

  // Typhoon visuals & gust cycle
  private typhoonElapsedSec = 0;
  private typhoonGraphics?: Phaser.GameObjects.Graphics;
  private typhoonOverlay?: Phaser.GameObjects.Rectangle;
  private typhoonBags: TyphoonBag[] = [];
  private windStreaks: WindStreak[] = [];
  private typhoonWarnTag?: Phaser.GameObjects.Text;
  private currentWindPushX = 0;

  private readonly puddles: Puddles;
  private lastPlayerX = 0;

  private readonly scene: Phaser.Scene;
  private readonly tuning: TuningConfig;
  private readonly world: WorldBuilder;
  private readonly callbacks: EventCallbacks;
  private readonly rng: Rng;
  private readonly routePossibleEvents: Set<RandomEventId> | null;

  constructor(
    scene: Phaser.Scene,
    tuning: TuningConfig,
    world: WorldBuilder,
    callbacks: EventCallbacks,
    rng: Rng = Rng.unseeded(),
    routePossibleEvents?: RandomEventId[],
  ) {
    this.scene = scene;
    this.tuning = tuning;
    this.world = world;
    this.callbacks = callbacks;
    this.rng = rng;
    this.routePossibleEvents =
      routePossibleEvents && routePossibleEvents.length > 0
        ? new Set(routePossibleEvents)
        : null;
    this.puddles = new Puddles(scene, world, tuning.events.puddles);
    this.planRunEvent();
  }

  public getPlannedEvent(): Readonly<PlannedEvent> | null {
    return this.planned;
  }

  private planRunEvent(): void {
    this.planned = planEventFromRng(
      this.rng,
      this.tuning.events,
      this.world.segments,
      this.routePossibleEvents ? Array.from(this.routePossibleEvents) : null,
    );
  }

  public update(
    dtSec: number,
    playerX: number,
    playerY: number,
    camRight: number,
    currentSeg: SegmentRuntime,
  ): void {
    this.lastPlayerX = playerX;
    // Trigger check (max 1 event per run, from segment 2+)
    if (
      !this.hasTriggered &&
      this.planned &&
      currentSeg.id === this.planned.segmentId &&
      playerX >= this.planned.triggerX
    ) {
      this.startEvent(this.planned.eventId, playerX, playerY, camRight, currentSeg);
    }

    if (!this.activeEvent) return;

    this.activeRemainingSec = Math.max(0, this.activeRemainingSec - dtSec);

    if (this.activeEvent === 'rainstorm') {
      this.updateRainVisuals(dtSec);
    } else if (this.activeEvent === 'typhoon') {
      this.updateTyphoon(dtSec);
    }

    if (this.activeRemainingSec <= 0) {
      this.endActiveEvent();
    }
  }

  public forceTriggerNextEvent(
    playerX: number,
    playerY: number,
    camRight: number,
    seg: SegmentRuntime,
  ): RandomEventId {
    if (this.activeEvent) {
      this.endActiveEvent();
    }
    this.world.clearConstructionZone();
    this.constructionZone = null;

    const pool =
      this.routePossibleEvents && this.routePossibleEvents.size > 0
        ? Array.from(this.routePossibleEvents)
        : EventManager.DEV_EVENT_ORDER;
    const eventId = pool[this.devEventCursor % pool.length];
    this.devEventCursor = (this.devEventCursor + 1) % pool.length;
    this.startEvent(eventId, playerX, playerY, camRight, seg);
    return eventId;
  }

  public cancelActiveEvent(): void {
    if (this.activeEvent) {
      this.endActiveEvent();
    }
    this.world.clearConstructionZone();
    this.constructionZone = null;
    this.puddles.clear();
  }

  private startEvent(
    eventId: RandomEventId,
    playerX: number,
    playerY: number,
    camRight: number,
    seg: SegmentRuntime,
  ): void {
    this.hasTriggered = true;
    this.activeEvent = eventId;
    this.triggeredEvent = eventId;

    playSfx(this.scene, 'sfx_event_alert', { volume: 0.7 });
    const meta = linesConfig.events[eventId];

    if (eventId === 'rainstorm') {
      const cfg = this.tuning.events.rainstorm;
      this.activeRemainingSec = cfg.durationSec;
      this.createRainVisuals();
      this.rainSound = startLoopSfx(this.scene, 'sfx_rain_loop');
    } else if (eventId === 'checkpoint') {
      const cfg = this.tuning.events.checkpoint;
      this.activeRemainingSec = cfg.durationSec;
      this.createCheckpointBackdrop(camRight, seg);
      this.callbacks.onCheckpointTrigger(
        cfg.telegraphSec,
        cfg.reverseSpeedMultiplier,
      );
    } else if (eventId === 'delivery_rush') {
      const cfg = this.tuning.events.delivery_rush;
      this.activeRemainingSec = cfg.durationSec;
    } else if (eventId === 'road_construction') {
      const cfg = this.tuning.events.road_construction;
      this.activeRemainingSec = cfg.durationSec;
      const midY = (seg.playableTop + seg.playableBottom) / 2;
      // Block the half opposite the player so barriers never materialize on top of player
      const blockedSide: 'top' | 'bottom' = playerY >= midY ? 'top' : 'bottom';
      const zoneStartX = Math.max(
        seg.startX + 80,
        Math.min(seg.endX - 420, playerX + 200),
      );
      this.constructionZone = this.world.spawnRoadConstructionZone(
        zoneStartX,
        seg.id,
        blockedSide,
      );
    } else if (eventId === 'typhoon') {
      const cfg = this.tuning.events.typhoon;
      this.activeRemainingSec = cfg.durationSec;
      this.typhoonElapsedSec = 0;
      this.currentWindPushX = 0;
      this.createTyphoonVisuals();
    } else if (eventId === 'rush_green') {
      const cfg = this.tuning.events.rush_green;
      this.activeRemainingSec = cfg.durationSec;
    } else if (eventId === 'locker_full') {
      const cfg = this.tuning.events.locker_full;
      this.activeRemainingSec = cfg.durationSec;
    } else if (eventId === 'lamps_out') {
      this.activeRemainingSec = this.tuning.events.lamps_out.durationSec;
    } else if (eventId === 'puddles') {
      this.activeRemainingSec = this.tuning.events.puddles.durationSec;
      this.puddles.spawn(playerX + 420, this.rng.fork('puddles'));
    }

    this.callbacks.onEventStart(eventId, meta.title, meta.banner);
  }

  private createTyphoonVisuals(): void {
    const { width, height } = this.scene.scale;
    this.typhoonOverlay = this.scene.add
      .rectangle(width / 2, height / 2, width, height, 0x1e293b, 0.16)
      .setScrollFactor(0)
      .setDepth(82);
    this.typhoonGraphics = this.scene.add
      .graphics()
      .setScrollFactor(0)
      .setDepth(83);
    this.typhoonWarnTag = addText(this.scene, width / 2, 184, '◀◀ 横风来袭！注意站稳 ◀◀', {
      fontSize: '15px',
      color: '#fef08a',
      backgroundColor: '#0f172add',
      padding: { x: 10, y: 4 },
    })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(84)
      .setVisible(false);

    this.typhoonBags = [];
    for (let i = 0; i < 6; i++) {
      this.typhoonBags.push({
        x: width + Math.random() * 240,
        y: 130 + Math.random() * (height - 200),
        speedX: Phaser.Math.FloatBetween(320, 480),
        wobblePhase: Math.random() * Phaser.Math.TAU,
        scale: Phaser.Math.FloatBetween(0.85, 1.35),
      });
    }
    this.windStreaks = [];
    for (let i = 0; i < 28; i++) {
      this.windStreaks.push({
        x: Math.random() * width,
        y: 90 + Math.random() * (height - 120),
        speedX: Phaser.Math.FloatBetween(620, 960),
        length: Phaser.Math.FloatBetween(42, 95),
      });
    }
  }

  private updateTyphoon(dtSec: number): void {
    const { width, height } = this.scene.scale;
    const cfg = this.tuning.events.typhoon;
    this.typhoonElapsedSec += dtSec;

    // Cycle: [0 .. warnStart] calm, [warnStart .. gustStart] plastic bags warn (0.8s), [gustStart .. interval] wind gust (1.2s)
    const interval = Math.max(cfg.gustDurationSec + cfg.warnLeadSec + 0.1, cfg.gustIntervalSec);
    const phaseT = this.typhoonElapsedSec % interval;
    const gustStart = interval - cfg.gustDurationSec;
    const warnStart = gustStart - cfg.warnLeadSec;

    const isWarning = phaseT >= warnStart && phaseT < gustStart;
    const isGusting = phaseT >= gustStart;

    this.currentWindPushX = isGusting ? -cfg.pushSpeedPx : 0;
    this.typhoonOverlay?.setAlpha(isGusting ? 0.24 : isWarning ? 0.16 : 0.08);
    this.typhoonWarnTag
      ?.setText(isGusting ? '◀◀ 强横风吹袭中！ ◀◀' : '塑料袋飘过！横风马上来 ◀')
      .setColor(isGusting ? '#f87171' : '#fef08a')
      .setVisible(isWarning || isGusting);

    const g = this.typhoonGraphics;
    if (!g) return;
    g.clear();

    // Drifting plastic bags during warning & gust
    if (isWarning || isGusting) {
      for (const bag of this.typhoonBags) {
        bag.x -= bag.speedX * dtSec * (isGusting ? 1.35 : 1.0);
        bag.wobblePhase += dtSec * 8;
        const by = bag.y + Math.sin(bag.wobblePhase) * 14;
        if (bag.x < -60) {
          bag.x = width + 40 + Math.random() * 140;
          bag.y = 120 + Math.random() * (height - 190);
        }
        const s = 14 * bag.scale;
        g.fillStyle(0xf8fafc, isGusting ? 0.65 : 0.55);
        g.lineStyle(1.5, 0x94a3b8, 0.8);
        g.fillRoundedRect(bag.x - s, by - s * 0.7, s * 2, s * 1.4, 5);
        g.strokeRoundedRect(bag.x - s, by - s * 0.7, s * 2, s * 1.4, 5);
        // Little bag handles
        g.lineBetween(bag.x + s * 0.7, by - s * 0.4, bag.x + s * 1.25, by - s * 0.7);
        g.lineBetween(bag.x + s * 0.7, by + s * 0.4, bag.x + s * 1.25, by + s * 0.7);
      }
    }

    // Wind streaks during gust
    if (isGusting) {
      g.lineStyle(2, 0xe2e8f0, 0.48);
      for (const st of this.windStreaks) {
        st.x -= st.speedX * dtSec;
        if (st.x < -st.length - 20) {
          st.x = width + 20 + Math.random() * 120;
          st.y = 95 + Math.random() * (height - 125);
        }
        g.lineBetween(st.x, st.y, st.x + st.length, st.y + 4);
      }
    }
  }

  private createRainVisuals(): void {
    const { width, height } = this.scene.scale;
    const cfg = this.tuning.events.rainstorm;

    this.rainOverlay = this.scene.add
      .rectangle(width / 2, height / 2, width, height, 0x0f172a, cfg.tintAlpha)
      .setScrollFactor(0)
      .setDepth(82);

    if (hasTexture(this.scene, 'fx_rain')) {
      this.rainTile = this.scene.add
        .tileSprite(0, 0, width, height, 'fx_rain')
        .setOrigin(0, 0)
        .setAlpha(0.55)
        .setScrollFactor(0)
        .setDepth(83);
    } else {
      this.rainGraphics = this.scene.add
        .graphics()
        .setScrollFactor(0)
        .setDepth(83);
      this.rainDrops = [];
      for (let i = 0; i < cfg.rainDropCount; i++) {
        this.rainDrops.push({
          x: Math.random() * width,
          y: Math.random() * height,
          speedY: Phaser.Math.FloatBetween(540, 820),
          length: Phaser.Math.FloatBetween(14, 24),
        });
      }
    }
  }

  private updateRainVisuals(dtSec: number): void {
    const { width, height } = this.scene.scale;
    if (this.rainTile) {
      this.rainTile.tilePositionX += dtSec * 140;
      this.rainTile.tilePositionY -= dtSec * 520;
      return;
    }

    if (!this.rainGraphics) return;
    const g = this.rainGraphics;
    g.clear();
    g.lineStyle(1.5, 0xbae6fd, 0.55);

    for (const d of this.rainDrops) {
      d.y += d.speedY * dtSec;
      d.x -= d.speedY * 0.24 * dtSec;
      if (d.y > height + 20) {
        d.y = -20;
        d.x = Math.random() * (width + 160);
      }
      if (d.x < -40) {
        d.x = width + 20;
      }
      g.lineBetween(d.x, d.y, d.x - d.length * 0.24, d.y + d.length);
    }
  }

  /**
   * Background-only checkpoint signage & cones (per design doc redline: no enforcement officer character).
   */
  private createCheckpointBackdrop(camRight: number, seg: SegmentRuntime): void {
    const propX = Math.min(seg.endX - 90, camRight - 72);
    const propY = seg.playableTop - 36;
    const container = this.scene.add.container(propX, propY).setDepth(17);

    if (hasTexture(this.scene, 'prop_checkpoint')) {
      const img = this.scene.add
        .image(0, 0, 'prop_checkpoint')
        .setDisplaySize(118, 88);
      container.add(img);
    } else {
      const board = this.scene.add
        .rectangle(0, 0, 128, 42, 0xfacc15)
        .setStrokeStyle(3, 0x0f172a);
      const text = addText(
        this.scene,
        0,
        0,
        '前方查车点',
        {
          fontSize: '15px',
          color: '#0f172a',
        },
        { outline: false, shadow: false },
      ).setOrigin(0.5);
      // Traffic cones below sign
      const c1 = this.scene.add.triangle(-36, 34, 0, -10, -8, 10, 8, 10, 0xf97316);
      const c2 = this.scene.add.triangle(0, 34, 0, -10, -8, 10, 8, 10, 0xf97316);
      const c3 = this.scene.add.triangle(36, 34, 0, -10, -8, 10, 8, 10, 0xf97316);
      container.add([board, text, c1, c2, c3]);
    }

    this.checkpointProp = container;
  }

  private endActiveEvent(): void {
    const finished = this.activeEvent;
    if (!finished) return;

    this.activeEvent = null;
    this.activeRemainingSec = 0;

    if (finished === 'rainstorm') {
      this.rainOverlay?.destroy();
      this.rainOverlay = undefined;
      this.rainTile?.destroy();
      this.rainTile = undefined;
      this.rainGraphics?.destroy();
      this.rainGraphics = undefined;
      this.rainDrops = [];
      stopAndDestroySound(this.rainSound);
      this.rainSound = null;
      // Routes with standing water keep it after the rain has stopped
      if (this.routePossibleEvents?.has('puddles')) {
        this.puddles.spawn(this.lastPlayerX + 560, this.rng.fork('puddles'));
      }
    } else if (finished === 'checkpoint') {
      this.checkpointProp?.destroy();
      this.checkpointProp = undefined;
    } else if (finished === 'typhoon') {
      this.typhoonOverlay?.destroy();
      this.typhoonOverlay = undefined;
      this.typhoonGraphics?.destroy();
      this.typhoonGraphics = undefined;
      this.typhoonWarnTag?.destroy();
      this.typhoonWarnTag = undefined;
      this.typhoonBags = [];
      this.windStreaks = [];
      this.currentWindPushX = 0;
    }

    this.callbacks.onEventEnd(finished);
  }

  public isRainstorm(): boolean {
    return this.activeEvent === 'rainstorm';
  }

  public isLampsOut(): boolean {
    return this.activeEvent === 'lamps_out';
  }

  public isCheckpoint(): boolean {
    return this.activeEvent === 'checkpoint';
  }

  public isDeliveryRush(): boolean {
    return this.activeEvent === 'delivery_rush';
  }

  public isTyphoon(): boolean {
    return this.activeEvent === 'typhoon';
  }

  public isLockerFull(): boolean {
    return this.activeEvent === 'locker_full';
  }

  public isRushGreen(): boolean {
    return this.activeEvent === 'rush_green';
  }

  public isRushGreenActive(trafficLight: TrafficLight): boolean {
    if (this.activeEvent !== 'rush_green') return false;
    const rem = trafficLight.getRemainingPedestrianGreenSec();
    return rem !== null && rem <= this.tuning.events.rush_green.finalGreenSec;
  }

  public updatePuddles(
    dtSec: number,
    bikes: PuddleBike[],
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
  ): void {
    this.puddles.update(dtSec, bikes, playerX, playerY, camLeft, camRight);
  }

  /** Walking speed factor for the ground under the player's feet. */
  public getGroundSpeedMultiplier(footX: number, footY: number): number {
    return this.puddles.getSpeedMultiplier(footX, footY);
  }

  public getWindPushX(): number {
    return this.activeEvent === 'typhoon' ? this.currentWindPushX : 0;
  }

  public getConstructionBandAtX(
    x: number,
  ): { openTop: number; openBottom: number } | null {
    if (!this.constructionZone) return null;
    if (x >= this.constructionZone.startX - 80 && x <= this.constructionZone.endX + 80) {
      return {
        openTop: this.constructionZone.openTop,
        openBottom: this.constructionZone.openBottom,
      };
    }
    return null;
  }

  public destroyAll(): void {
    this.rainOverlay?.destroy();
    this.rainTile?.destroy();
    this.rainGraphics?.destroy();
    stopAndDestroySound(this.rainSound);
    this.rainSound = null;
    this.checkpointProp?.destroy();
    this.typhoonOverlay?.destroy();
    this.typhoonGraphics?.destroy();
    this.typhoonWarnTag?.destroy();
    this.puddles.clear();
  }
}
