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
import { Rng } from './SeededRandom';
import type { ConstructionZoneInfo, WorldBuilder } from './WorldBuilder';

export interface PlannedEvent {
  eventId: RandomEventId;
  segmentId: number;
  triggerX: number;
}

interface RainDrop {
  x: number;
  y: number;
  speedY: number;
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
    this.planRunEvent();
  }

  public getPlannedEvent(): Readonly<PlannedEvent> | null {
    return this.planned;
  }

  private planRunEvent(): void {
    const cfg = this.tuning.events;
    if (this.rng.next() > cfg.triggerChance) {
      this.planned = null;
      return;
    }

    const eligible = this.world.segments
      .filter((s) => s.id >= cfg.minSegment && s.id <= cfg.maxSegment)
      .map((s) => ({
        seg: s,
        events: this.routePossibleEvents
          ? s.allowedEvents.filter((ev) => this.routePossibleEvents!.has(ev))
          : s.allowedEvents,
      }))
      .filter((entry) => entry.events.length > 0);
    if (eligible.length === 0) return;

    const chosen = this.rng.pick(eligible);
    if (!chosen) return;
    const chosenEvent = this.rng.pick(chosen.events);
    if (!chosenEvent) return;
    const progress = this.rng.floatBetween(
      cfg.triggerProgressMin,
      cfg.triggerProgressMax,
    );

    this.planned = {
      eventId: chosenEvent,
      segmentId: chosen.seg.id,
      triggerX: chosen.seg.startX + chosen.seg.width * progress,
    };
  }

  public update(
    dtSec: number,
    playerX: number,
    playerY: number,
    camRight: number,
    currentSeg: SegmentRuntime,
  ): void {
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

    const eventId = EventManager.DEV_EVENT_ORDER[this.devEventCursor];
    this.devEventCursor =
      (this.devEventCursor + 1) % EventManager.DEV_EVENT_ORDER.length;
    this.startEvent(eventId, playerX, playerY, camRight, seg);
    return eventId;
  }

  public cancelActiveEvent(): void {
    if (this.activeEvent) {
      this.endActiveEvent();
    }
    this.world.clearConstructionZone();
    this.constructionZone = null;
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
    }

    this.callbacks.onEventStart(eventId, meta.title, meta.banner);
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
      const text = this.scene.add
        .text(0, 0, '前方查车点', {
          fontSize: '15px',
          fontStyle: 'bold',
          color: '#0f172a',
        })
        .setOrigin(0.5);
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
    } else if (finished === 'checkpoint') {
      this.checkpointProp?.destroy();
      this.checkpointProp = undefined;
    }

    this.callbacks.onEventEnd(finished);
  }

  public isRainstorm(): boolean {
    return this.activeEvent === 'rainstorm';
  }

  public isCheckpoint(): boolean {
    return this.activeEvent === 'checkpoint';
  }

  public isDeliveryRush(): boolean {
    return this.activeEvent === 'delivery_rush';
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
  }
}
