import Phaser from 'phaser';
import type {
  BikeConfig,
  BikeId,
  BrakeStopBikeBehavior,
  CargoBikeBehavior,
  DeliveryBikeBehavior,
  DjBikeBehavior,
  LaneInfo,
  NormalBikeBehavior,
  PassengerBikeBehavior,
  RaincoatBikeBehavior,
  RedLightBikeBehavior,
  SeatFinderBikeBehavior,
  ToutBikeBehavior,
  UnlitBikeBehavior,
  WeaverBikeBehavior,
  SegmentRuntime,
  SidewalkBikeBehavior,
  TuningConfig,
  WrongWayBikeBehavior,
} from '../types';
import { depthFromFootY, hexToNumber } from '../types';
import { addText } from './TextStyle';
import {
  hasTexture,
  playSfx,
  startLoopSfx,
  stopAndDestroySound,
} from './AssetManager';
import type { WreckParts } from './Wrecks';
import type { ManagedLoopSound } from './AssetManager';
import {
  buildSpeechBubble,
  getRiderLine,
  placeBubbleAvoiding,
} from './LineManager';
import type { BubbleAvoidRect } from './LineManager';
import type { EventManager } from './EventManager';
import { Rng } from './SeededRandom';
import type { TrafficLight } from './TrafficLight';
import type { WorldBuilder } from './WorldBuilder';

export type BikeOrientation = 'left' | 'right' | 'down' | 'up';

export type BikeState =
  | 'pre_warn'
  | 'driving'
  | 'stopped'
  | 'queuing'
  | 'waiting_surge'
  | 'surging'
  | 'telegraph'
  | 'swerving'
  | 'uturn_pause'
  | 'brake_warn'
  | 'brake_stopped'
  | 'brake_burst'
  | 'checkpoint_pause'
  | 'parking'
  | 'pull_out'
  | 'leaving'
  | 'boss_intro'
  | 'boss_telegraph'
  | 'boss_dash'
  | 'boss_recover'
  | 'boss_exit'
  | 'boss_out_of_power';

export interface BikeEntity {
  config: BikeConfig;
  container: Phaser.GameObjects.Container;
  shadow: Phaser.GameObjects.Ellipse;
  visualRoot: Phaser.GameObjects.Container;
  bobPhase: number;
  bodyRect?: Phaser.GameObjects.Rectangle;
  bodyImage?: Phaser.GameObjects.Image;
  slowTag: Phaser.GameObjects.Text;
  warnTag?: Phaser.GameObjects.Text;
  countdownTag?: Phaser.GameObjects.Text;
  edgeWarnContainer?: Phaser.GameObjects.Container;
  /** Dashed line on the ground showing where a 钻缝电鸡 will ride. */
  pathLine?: Phaser.GameObjects.Graphics;
  pathOriginX?: number;
  /** Tyre ripples left by a 不开灯电鸡. */
  ripples?: Array<{ x: number; y: number; age: number }>;
  rippleTimer?: number;
  /** Upright characters on the 清仓 banner (the sprite itself gets mirrored). */
  bannerText?: Phaser.GameObjects.Text;
  cargoVisual?: Phaser.GameObjects.Container;
  /** Glow around the raincoat: a silhouette of the rider, or a plain box when the art is missing. */
  capeVisual?: Phaser.GameObjects.Image | Phaser.GameObjects.Rectangle;
  brakeLightVisual?: Phaser.GameObjects.Arc;
  brakeGlowVisual?: Phaser.GameObjects.Arc;
  headlightVisual?: Phaser.GameObjects.Triangle;
  speechBubble?: Phaser.GameObjects.Container;
  speechTimer: number;
  loopSound?: ManagedLoopSound | null;

  axis: 'horizontal' | 'vertical';
  orientation: BikeOrientation;
  visualWidth: number;
  visualHeight: number;
  dynamicScaleX: number;
  dynamicScaleY: number;

  x: number;
  y: number;
  vx: number;
  vy: number;
  /** For vertical: 1=down,-1=up. For horizontal: 1=right,-1=left */
  direction: 1 | -1;
  laneIndex: number;
  segmentId: number;
  state: BikeState;
  slowTimer: number;
  hasHitPlayer: boolean;
  inNearMissZone: boolean;
  nearMissAwarded: boolean;
  passedPlayerCheck: boolean;

  // Pre-warn
  preWarnTimer: number;
  warnOffsetY: number;
  // Red light
  baseX: number;
  baseY?: number;
  stopY: number;
  surgeCountdown: number;
  wobblePhase: number;
  // Delivery
  popupTimer: number;
  telegraphTimer: number;
  swerveDir: 1 | -1;
  swerveElapsed: number;
  swerveStartY: number;
  swerveTargetY: number;
  willUTurn: boolean;
  hasSwerved: boolean;
  deliveryCountdownSec: number;
  // Brake-stop bike
  brakeDelayTimer: number;
  brakeStateTimer: number;
  hasBrakeStopped: boolean;
  // Seat-finder bike (找车位电鸡)
  parkTimer: number;
  // Boss knight countdown
  bossCountdownSec: number;
  // Cargo
  cargoType: string;
  cargoWobblePhase: number;
  cargoDropTimer: number;
  cargoDroppedCount: number;
  // DJ
  djWaveTimer: number;
  // Raincoat
  capeTimer: number;
  // Checkpoint U-turn
  checkpointPauseTimer: number;
  checkpointSpeedMul: number;
}

export interface SpawnerCallbacks {
  onBikeDebut: (cfg: BikeConfig) => void;
}

export class BikeSpawner {
  public readonly bikes: BikeEntity[] = [];

  private readonly scene: Phaser.Scene;
  private readonly tuning: TuningConfig;
  private readonly bikeMap: Record<BikeId, BikeConfig>;
  private readonly world: WorldBuilder;
  private readonly events: EventManager;
  private readonly callbacks: SpawnerCallbacks;
  private readonly baseRng: Rng;
  private trafficRng: Rng;
  private readonly enteredSegments = new Set<number>();

  private readonly introducedBikes = new Set<BikeId>();
  private readonly introQueue: BikeId[] = [];
  private introHoldTimer = 0;

  private spawnTimerMs = 800;
  private deliveryRushTimerMs = 900;
  private lockerFullTimerMs = 850;
  private pullOutTimerSec = 2.4;
  private lastRedLightCycle = -1;
  private globalBubbleCooldown = 0;
  private readonly routeId?: string;

  // Boss fight pause flag (BossDirector owns Boss state machine & visuals)
  private bossFightActive = false;
  private extraBubbleAvoidProvider?: () => BubbleAvoidRect[];

  constructor(
    scene: Phaser.Scene,
    tuning: TuningConfig,
    bikeConfigs: BikeConfig[],
    world: WorldBuilder,
    events: EventManager,
    callbacks: SpawnerCallbacks,
    baseRng: Rng = Rng.unseeded(),
    routeId?: string,
  ) {
    this.scene = scene;
    this.tuning = tuning;
    this.world = world;
    this.events = events;
    this.callbacks = callbacks;
    this.baseRng = baseRng;
    this.routeId = routeId;
    this.trafficRng = baseRng.fork('traffic:init');

    const map = {} as Record<BikeId, BikeConfig>;
    for (const cfg of bikeConfigs) {
      map[cfg.id] = cfg;
    }
    this.bikeMap = map;
  }

  public setBossFightActive(active: boolean): void {
    this.bossFightActive = active;
  }

  public setExtraBubbleAvoidProvider(provider: () => BubbleAvoidRect[]): void {
    this.extraBubbleAvoidProvider = provider;
  }

  public createBossEntity(
    cfg: BikeConfig,
    x: number,
    y: number,
    segmentId: number,
  ): BikeEntity {
    const entity = this.createEntity(
      cfg,
      x,
      y,
      'horizontal',
      'left',
      cfg.width,
      cfg.height,
      -1,
      -1,
      segmentId,
      'boss_intro',
    );
    this.bikes.push(entity);
    return entity;
  }

  public removeBikeEntity(target: BikeEntity): void {
    const idx = this.bikes.indexOf(target);
    if (idx >= 0) {
      this.bikes.splice(idx, 1);
    }
    this.destroyBike(target);
  }

  /** Takes a bike out of traffic but keeps its picture, so it can be sent flying (see Wrecks). */
  public detachForWreck(bike: BikeEntity): WreckParts {
    const idx = this.bikes.indexOf(bike);
    if (idx >= 0) this.bikes.splice(idx, 1);
    this.destroyBikeOverlays(bike);
    return { container: bike.container, root: bike.visualRoot, shadow: bike.shadow, height: bike.visualHeight };
  }

  /** Oncoming bikes close enough to be scared into falling over by a shout. */
  public findToppleTargets(originX: number, originY: number): BikeEntity[] {
    const radius = this.tuning.shout.toppleRadius;
    return this.bikes.filter((bike) => {
      if (bike.config.isBoss || bike.config.id === 'tout') return false;
      if (bike.state === 'pre_warn' || bike.state === 'pull_out' || bike.state === 'parking') return false;
      if (Math.hypot(bike.vx, bike.vy) < 30) return false;
      const rect = this.getHitbox(bike);
      const dx = originX - Phaser.Math.Clamp(originX, rect.left, rect.right);
      const dy = originY - Phaser.Math.Clamp(originY, rect.top, rect.bottom);
      if (Math.hypot(dx, dy) > radius) return false;
      // Bikes that have already gone past only slow down
      return (originX - bike.x) * bike.vx + (originY - bike.y) * bike.vy > 0;
    });
  }

  public flipBikeDirection(bike: BikeEntity): void {
    this.flipEntityDirection(bike);
  }

  public attachBossSpeechBubble(bike: BikeEntity, text: string): void {
    this.attachSpeechBubble(bike, text, true);
  }

  public onEnterSegment(seg: SegmentRuntime): void {
    if (!this.enteredSegments.has(seg.id)) {
      this.enteredSegments.add(seg.id);
      this.trafficRng = this.baseRng.fork(`traffic:seg-${seg.id}`);
      if (seg.id > 1) {
        this.spawnTimerMs = 500;
        this.deliveryRushTimerMs = 900;
        this.lockerFullTimerMs = 850;
        this.pullOutTimerSec = 2.4;
      }
    }
    // Queue any newly introduced bikes for solo debut (except Boss, which is triggered by BossDirector)
    for (const bikeId of seg.newBikes) {
      if (this.bikeMap[bikeId]?.isBoss) continue;
      if (!this.introducedBikes.has(bikeId) && !this.introQueue.includes(bikeId)) {
        this.introQueue.push(bikeId);
      }
    }
  }

  public onRainstormStart(): void {
    if (!this.introducedBikes.has('raincoat') && !this.introQueue.includes('raincoat')) {
      this.introQueue.unshift('raincoat');
      this.introHoldTimer = Math.min(this.introHoldTimer, 0.4);
    }
  }

  public triggerCheckpointChaos(
    telegraphSec: number,
    reverseSpeedMultiplier: number,
  ): void {
    for (const bike of this.bikes) {
      if (bike.config.isBoss) continue;
      if (bike.state === 'pre_warn') continue;

      bike.state = 'checkpoint_pause';
      bike.checkpointPauseTimer = telegraphSec;
      bike.checkpointSpeedMul = reverseSpeedMultiplier;
      bike.vx = 0;
      bike.vy = 0;

      if (bike.warnTag) {
        bike.warnTag.setText('查车！掉头!').setVisible(true);
      } else {
        bike.warnOffsetY = -bike.visualHeight / 2 - 20;
        const tag = addText(this.scene, bike.x, bike.y + bike.warnOffsetY, '查车！掉头!', {
          fontSize: '12px',
          color: '#ffffff',
          backgroundColor: '#dc2626',
          padding: { x: 5, y: 2 },
        })
          .setOrigin(0.5)
          .setDepth(89);
        bike.warnTag = tag;
      }
    }
  }

  public showRiderHitBubble(bike: BikeEntity): void {
    const line = getRiderLine(bike.config.id, Boolean(bike.config.isBoss), this.routeId);
    if (line) {
      this.attachSpeechBubble(bike, line, true);
    }
  }

  public update(
    dtSec: number,
    trafficLight: TrafficLight,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
    currentSeg: SegmentRuntime,
  ): void {
    const dtMs = dtSec * 1000;
    this.globalBubbleCooldown = Math.max(0, this.globalBubbleCooldown - dtSec);

    // 1. First-appearance solo introduction queue
    if (this.introHoldTimer > 0) {
      this.introHoldTimer = Math.max(0, this.introHoldTimer - dtSec);
    }

    const inBossFight = this.bossFightActive;

    if (!inBossFight && this.introQueue.length > 0 && this.introHoldTimer <= 0) {
      const nextId = this.introQueue.shift()!;
      if (!this.introducedBikes.has(nextId)) {
        this.introducedBikes.add(nextId);
        const cfg = this.bikeMap[nextId];
        if (cfg) {
          this.spawnSoloDebut(cfg, currentSeg, camLeft, camRight, playerX, playerY);
          this.callbacks.onBikeDebut(cfg);
          this.introHoldTimer = this.tuning.spawning.introSoloDurationSec;
        }
      }
    }

    const introBlockingTraffic = this.introQueue.length > 0 || this.introHoldTimer > 0;

    // 3. Regular segment spawning (randomized timing & directions)
    if (!inBossFight && !introBlockingTraffic && currentSeg.bikePool.length > 0) {
      const rateMul =
        Math.max(0.1, this.tuning.spawning.spawnRateMultiplier) *
        (this.events.isCheckpoint()
          ? this.tuning.events.checkpoint.spawnRateMultiplier
          : 1);

      this.spawnTimerMs -= dtMs;
      if (this.spawnTimerMs <= 0) {
        const jitter = currentSeg.spawnIntervalJitter;
        const factor = this.trafficRng.floatBetween(1 - jitter, 1 + jitter);
        this.spawnTimerMs = (currentSeg.spawnIntervalMs * factor) / rateMul;

        const maxCap = Math.min(
          this.tuning.spawning.maxActiveBikes,
          currentSeg.maxLocalBikes,
        );
        if (this.bikes.length < maxCap) {
          this.spawnFromSegmentPool(currentSeg, camLeft, camRight, playerX, playerY);
        }
      }

      // Segment 3: red_light packs tied to traffic light cycle
      if (currentSeg.mechanicType === 'crosswalk') {
        const redCfg = this.bikeMap.red_light;
        const redBeh = redCfg.behavior as RedLightBikeBehavior;
        if (
          this.introducedBikes.has('red_light') &&
          trafficLight.shouldQueueRedLight(redBeh.queueAheadSec) &&
          this.lastRedLightCycle !== trafficLight.cycleIndex
        ) {
          this.lastRedLightCycle = trafficLight.cycleIndex;
          const packBikeCfg = this.events.isRainstorm()
            ? this.bikeMap.raincoat
            : redCfg;
          this.spawnRedLightPack(packBikeCfg, camLeft, camRight, playerX, currentSeg);
        }
      }

      // Delivery rush extra spawns (doubles delivery traffic!)
      if (this.events.isDeliveryRush()) {
        this.deliveryRushTimerMs -= dtMs;
        if (this.deliveryRushTimerMs <= 0) {
          const delCfg = this.bikeMap.delivery;
          const rushMul = this.tuning.events.delivery_rush.deliverySpawnMultiplier;
          this.deliveryRushTimerMs =
            (delCfg.spawnIntervalMs / rushMul) * this.trafficRng.floatBetween(0.7, 1.15);
          if (this.bikes.length < this.tuning.spawning.maxActiveBikes) {
            this.spawnHorizontalBike(delCfg, currentSeg, camLeft, camRight, playerY);
          }
        }
      }

      // Locker-full event extra spawns (doubles brake_stop traffic!)
      if (this.events.isLockerFull() && this.bikeMap.brake_stop) {
        this.lockerFullTimerMs -= dtMs;
        if (this.lockerFullTimerMs <= 0) {
          const brakeCfg = this.bikeMap.brake_stop;
          const mul = this.tuning.events.locker_full.brakeStopSpawnMultiplier;
          this.lockerFullTimerMs =
            (brakeCfg.spawnIntervalMs / mul) * this.trafficRng.floatBetween(0.7, 1.15);
          if (this.bikes.length < this.tuning.spawning.maxActiveBikes) {
            this.spawnHorizontalBike(brakeCfg, currentSeg, camLeft, camRight, playerY);
          }
        }
      }
    }

    // Parking sea: now and then a parked e-bike between the rows is ridden out (warned by its headlight)
    if (currentSeg.mechanicType === 'parking_sea' && !introBlockingTraffic && !inBossFight) {
      this.pullOutTimerSec -= dtSec;
      if (this.pullOutTimerSec <= 0) {
        const beh = this.bikeMap.seat_finder.behavior as SeatFinderBikeBehavior;
        this.pullOutTimerSec = this.trafficRng.floatBetween(beh.pullOutMinSec, beh.pullOutMaxSec);
        this.pullOutParkedBike(currentSeg, camRight, playerX);
      }
    }

    // 4. Update all active bikes
    const cullMargin = this.tuning.spawning.offscreenCullMargin;
    for (let i = this.bikes.length - 1; i >= 0; i--) {
      const bike = this.bikes[i];
      const prevX = bike.x;
      this.updateBikeEntity(
        bike,
        dtSec,
        trafficLight,
        camLeft,
        camRight,
        playerX,
        playerY,
      );

      this.steerThroughParkingSea(bike, prevX, dtSec);
      if (bike.state === 'parking' && bike.parkTimer <= 0) {
        this.leaveBikeParked(bike);
        this.destroyBike(bike);
        this.bikes.splice(i, 1);
        continue;
      }

      bike.container
        .setPosition(bike.x, bike.y)
        .setDepth(depthFromFootY(bike.y + (bike.visualHeight * bike.dynamicScaleY) / 2));

      // Drive-state body bobbing (visualRoot only; physics container & hitbox stay grounded)
      const isMoving =
        Math.hypot(bike.vx, bike.vy) > 5 ||
        bike.state === 'boss_dash' ||
        bike.state === 'swerving' ||
        bike.state === 'surging';
      if (isMoving && bike.state !== 'pre_warn' && bike.state !== 'checkpoint_pause') {
        bike.bobPhase += dtSec * Math.PI * this.tuning.juice.bikeBobFreqHz;
        const amp = bike.config.isBoss
          ? this.tuning.juice.bossBobPx
          : this.tuning.juice.bikeBobPx;
        bike.visualRoot.setY(-Math.abs(Math.sin(bike.bobPhase)) * amp);
      } else {
        bike.visualRoot.setY(0);
      }
      bike.shadow.setPosition(0, (bike.visualHeight * bike.dynamicScaleY) / 2 - 4);
      this.syncBikeOverlays(bike);

      // Update speech bubble timer & smart anti-overlap placement
      if (bike.speechTimer > 0) {
        bike.speechTimer -= dtSec;
        if (bike.speechTimer <= 0 && bike.speechBubble) {
          bike.speechBubble.destroy();
          bike.speechBubble = undefined;
        } else if (bike.speechBubble) {
          this.positionBikeBubble(bike, camLeft, camRight, playerX, playerY);
        }
      }

      // Occasional passing rider bubble
      if (
        !bike.passedPlayerCheck &&
        !bike.config.isBoss &&
        bike.state !== 'pre_warn' &&
        Math.hypot(bike.x - playerX, bike.y - playerY) < 170
      ) {
        bike.passedPlayerCheck = true;
        if (
          this.globalBubbleCooldown <= 0 &&
          Math.random() < this.tuning.dialogue.riderPassBubbleChance
        ) {
          const line = getRiderLine(bike.config.id, Boolean(bike.config.isBoss), this.routeId);
          if (line) {
            this.attachSpeechBubble(bike, line, false);
          }
        }
      }

      // Cull bikes offscreen (never cull Boss until boss_exit finishes, nor pre-warning bikes)
      if (bike.config.isBoss) {
        if (bike.state === 'boss_exit' && (bike.x < camLeft - 360 || bike.x > this.world.totalWidth + 360)) {
          this.destroyBike(bike);
          this.bikes.splice(i, 1);
        }
        continue;
      }

      if (bike.state === 'pre_warn') continue;

      const worldH = this.tuning.world.height;
      const outY = bike.y < -cullMargin || bike.y > worldH + cullMargin;
      const outX =
        bike.x < camLeft - cullMargin * 2.2 ||
        bike.x > Math.max(this.world.totalWidth + cullMargin, camRight + cullMargin * 2.2);

      if (outY || outX) {
        this.destroyBike(bike);
        this.bikes.splice(i, 1);
      }
    }
  }

  /** Slides horizontal traffic towards the gaps so nothing drives through a parked row. */
  private steerThroughParkingSea(bike: BikeEntity, prevX: number, dtSec: number): void {
    const sea = this.world.parkingSea;
    if (!sea || bike.axis !== 'horizontal' || bike.config.isBoss) return;
    if (bike.state === 'pre_warn' || bike.state === 'pull_out' || !sea.contains(bike.x)) return;
    const box = this.getHitbox(bike);
    const res = sea.steer(bike.x, box.centerY, bike.direction, box.width / 2, dtSec);
    if (!res) return;
    if (bike.state !== 'parking') bike.y += res.dy;
    if (res.hold) {
      bike.x = prevX;
      bike.vx = 0;
    }
  }

  /** 揽客电鸡: follows the player at walking pace; it stops them for a moment but never hurts. */
  private updateTout(bike: BikeEntity, dtSec: number, speedMul: number, playerX: number, playerY: number): void {
    const beh = bike.config.behavior as ToutBikeBehavior;
    bike.parkTimer -= dtSec;
    if (bike.state !== 'leaving' && bike.parkTimer <= 0) this.sendToutAway(bike, playerX);
    const speed = bike.config.speed * speedMul;
    if (bike.state === 'leaving') {
      bike.vx = bike.direction * speed * 2.2;
      bike.vy = 0;
    } else {
      const dx = playerX - bike.x;
      const dy = playerY - bike.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const near = dist < beh.touchDistPx * 0.8 ? 0 : 1;
      bike.vx = (dx / dist) * speed * near;
      bike.vy = (dy / dist) * speed * near;
      const want = dx > 0 ? 1 : -1;
      if (want !== bike.direction && Math.abs(dx) > 12) this.flipEntityDirection(bike);
    }
    bike.x += bike.vx * dtSec;
    bike.y += bike.vy * dtSec;
  }

  public sendToutAway(bike: BikeEntity, playerX: number): void {
    bike.state = 'leaving';
    const away = bike.x >= playerX ? 1 : -1;
    if (away !== bike.direction) this.flipEntityDirection(bike);
    bike.warnTag?.setVisible(false);
  }

  /** Shouting “不用！” sends nearby touts off. Returns how many left. */
  public repelTouts(playerX: number, playerY: number): number {
    let count = 0;
    for (const bike of this.bikes) {
      if (bike.config.id !== 'tout' || bike.state === 'leaving' || bike.state === 'pre_warn') continue;
      const beh = bike.config.behavior as ToutBikeBehavior;
      if (Math.hypot(bike.x - playerX, bike.y - playerY) > beh.shoutRadius) continue;
      this.sendToutAway(bike, playerX);
      this.showRiderHitBubble(bike);
      count += 1;
    }
    return count;
  }

  private pullOutParkedBike(seg: SegmentRuntime, camRight: number, playerX: number): void {
    const cfg = this.bikeMap.seat_finder;
    const candidates = this.world.obstacles.filter(
      (o) =>
        o.kind === 'parked_ebike' &&
        !o.rowOwned &&
        o.segmentId === seg.id &&
        o.x > playerX + 240 &&
        o.x < Math.min(camRight - 50, seg.endX - 80),
    );
    const picked = this.trafficRng.pick(candidates);
    if (!cfg || !picked) return;
    const beh = cfg.behavior as SeatFinderBikeBehavior;
    const footY = picked.y + picked.height / 2;
    const entity = this.createEntity(
      cfg,
      picked.x,
      footY - cfg.height / 2,
      'horizontal',
      'left',
      cfg.width,
      cfg.height,
      -1,
      -1,
      seg.id,
      'pull_out',
    );
    this.world.removeObstacle(picked);
    entity.preWarnTimer = beh.pullOutWarnSec;
    // Riding out for good: it does not look for a space again
    entity.parkTimer = 99;
    this.setupSeatFinder(entity, '要出来了!', true);
    this.bikes.push(entity);
    playSfx(this.scene, 'sfx_kickstand');
  }

  private weaverY(bike: BikeEntity, x: number): number {
    const beh = bike.config.behavior as WeaverBikeBehavior;
    const phase = ((x - (bike.pathOriginX ?? x)) / beh.wavelengthPx) * Math.PI * 2;
    return (bike.baseY ?? bike.y) + Math.sin(phase) * beh.amplitudePx;
  }

  private updateWeaver(bike: BikeEntity, dtSec: number, speedMul: number): void {
    const prevY = bike.y;
    bike.vx = bike.direction * bike.config.speed * speedMul;
    bike.x += bike.vx * dtSec;
    bike.y = this.weaverY(bike, bike.x);
    bike.vy = dtSec > 0 ? (bike.y - prevY) / dtSec : 0;
  }

  private updateRipples(
    bike: BikeEntity,
    dtSec: number,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
  ): void {
    const g = bike.pathLine;
    const ripples = bike.ripples;
    if (!g || !ripples) return;
    const beh = bike.config.behavior as UnlitBikeBehavior;
    const dist = Math.hypot(bike.x - playerX, bike.y - playerY);
    bike.container.setAlpha(Phaser.Math.Clamp((beh.visibleDistPx + 30 - dist) / 50, 0, 1));
    const footY = bike.y + bike.visualHeight / 2 - 4;
    bike.rippleTimer = (bike.rippleTimer ?? 0) - dtSec;
    if (bike.rippleTimer <= 0) {
      bike.rippleTimer = 0.15;
      // While it is still off screen the ripples show up at the edge where it will come in
      const x = bike.state === 'pre_warn' ? Phaser.Math.Clamp(bike.x, camLeft + 34, camRight - 34) : bike.x;
      ripples.push({ x, y: footY, age: 0 });
    }
    g.clear();
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i];
      r.age += dtSec;
      if (r.age > 0.6) {
        ripples.splice(i, 1);
        continue;
      }
      const t = r.age / 0.6;
      g.lineStyle(3, 0xbfdbfe, 0.85 * (1 - t));
      g.strokeEllipse(r.x, r.y, 24 + t * 62, 10 + t * 24);
    }
  }

  /** Dashes along the ground from the bike to the far side of the screen. */
  private drawWeaverPath(bike: BikeEntity, camLeft: number, camRight: number): void {
    const g = bike.pathLine;
    if (!g) return;
    g.clear();
    const foot = bike.visualHeight / 2 - 4;
    const end = bike.direction === -1 ? camLeft : camRight;
    const reach = Math.min(780, (end - bike.x) * bike.direction);
    const point = (d: number) => {
      const x = bike.x + d * bike.direction;
      return { x, y: this.weaverY(bike, x) + foot };
    };
    for (let d = 26; d < reach; d += 30) {
      const a = point(d);
      const b = point(d + 17);
      g.lineStyle(6, 0xf97316, 0.85 * (1 - (d / 780) * 0.55));
      g.lineBetween(a.x, a.y, b.x, b.y);
    }
  }

  private setupSeatFinder(bike: BikeEntity, label: string, headlight: boolean): void {
    bike.warnOffsetY = -bike.visualHeight / 2 - 16;
    bike.warnTag = addText(this.scene, bike.x, bike.y + bike.warnOffsetY, label, {
      fontSize: '14px',
      color: '#1e293b',
      backgroundColor: '#fde047',
      padding: { x: 5, y: 2 },
    }, { outline: false, shadow: false })
      .setOrigin(0.5)
      .setDepth(89);
    if (headlight) {
      const beam = this.scene.add
        .triangle(-bike.visualWidth * 0.42, bike.visualHeight * 0.1, 0, 0, -78, -24, -78, 24, 0xfef08a, 0.65)
        .setOrigin(0, 0);
      bike.headlightVisual = beam;
      bike.visualRoot.addAt(beam, 0);
    }
  }

  /** Turns a seat-finder that found a spot into a parked obstacle for a while. */
  private leaveBikeParked(bike: BikeEntity): void {
    const beh = bike.config.behavior as SeatFinderBikeBehavior;
    const spec = this.world.getObstacleSpec('parked_ebike');
    const obs = this.world.addObstacle(
      'parked_ebike',
      bike.x,
      bike.y + bike.visualHeight / 2 - spec.height / 2,
      bike.segmentId,
      undefined,
      true,
    );
    obs.ttlSec = beh.parkedTtlSec;
    obs.rowOwned = true;
  }

  private updateSeatFinder(bike: BikeEntity, dtSec: number, speedMul: number, playerX: number): void {
    const beh = bike.config.behavior as SeatFinderBikeBehavior;
    if (bike.state === 'pull_out') {
      bike.preWarnTimer -= dtSec;
      bike.vx = 0;
      bike.headlightVisual?.setAlpha(Math.floor(bike.preWarnTimer * 12) % 2 === 0 ? 1 : 0.35);
      if (bike.preWarnTimer <= 0) {
        bike.state = 'driving';
        bike.warnTag?.setVisible(false);
      }
      return;
    }

    const speed = bike.config.speed * speedMul;
    if (bike.state === 'parking') {
      bike.parkTimer = Math.max(0, bike.parkTimer - dtSec);
      bike.vx = bike.direction * speed * (bike.parkTimer / beh.parkSlowSec);
      bike.x += bike.vx * dtSec;
      return;
    }

    bike.vx = bike.direction * speed;
    bike.x += bike.vx * dtSec;
    bike.parkTimer -= dtSec;
    const sea = this.world.parkingSea;
    if (bike.parkTimer > 0 || !sea) return;

    const spec = this.world.getObstacleSpec('parked_ebike');
    const stopX = bike.x + bike.direction * speed * beh.parkSlowSec * 0.5;
    const seg = sea.segment;
    if (
      stopX > seg.startX + 120 &&
      stopX < seg.endX - 120 &&
      Math.abs(stopX - playerX) > 120 &&
      !sea.isNearRow(stopX, 110) &&
      this.world.canPlaceObstacle(
        stopX,
        bike.y + bike.visualHeight / 2 - spec.height / 2,
        spec.width,
        spec.height,
        seg,
      )
    ) {
      bike.state = 'parking';
      bike.parkTimer = beh.parkSlowSec;
      bike.warnTag?.setText('就停这儿!');
    }
  }

  private spawnSoloDebut(
    cfg: BikeConfig,
    seg: SegmentRuntime,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
  ): void {
    if (cfg.id === 'red_light' && seg.mechanicType === 'crosswalk') {
      this.spawnRedLightPack(cfg, camLeft, camRight, playerX, seg, 3);
      return;
    }

    if (cfg.id === 'normal' && seg.mechanicType === 'village_alley') {
      // Dart out from the nearest alley corner ahead of player
      const cornerX =
        seg.alleyCornerXs.find((cx) => cx > playerX + 180) ?? playerX + 340;
      const dir: 1 | -1 = this.trafficRng.next() < 0.5 ? 1 : -1;
      this.spawnAlleyNormal(cfg, seg, cornerX, dir);
      return;
    }

    if (cfg.id === 'passenger' && seg.mechanicType === 'crosswalk') {
      const spawned = this.trySpawnVerticalCrosswalkBike(cfg, camLeft, camRight, seg);
      if (spawned) return;
    }

    // Default solo debut: oncoming from right so player clearly sees the new bike & warning
    this.spawnHorizontalBike(cfg, seg, camLeft, camRight, playerY, -1);
  }

  private spawnFromSegmentPool(
    seg: SegmentRuntime,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
  ): void {
    // Nobody looks for a space from inside the Boss arena behind the parking sea
    if (seg.mechanicType === 'parking_sea' && camRight > seg.endX - 60) return;

    // During rainstorm, replace all non-boss spawns with raincoat bikes!
    if (this.events.isRainstorm() && seg.mechanicType !== 'parking_sea') {
      const rainCfg = this.bikeMap.raincoat;
      if (seg.mechanicType === 'crosswalk' && this.trafficRng.next() < 0.55) {
        this.trySpawnVerticalCrosswalkBike(rainCfg, camLeft, camRight, seg);
      } else {
        this.spawnHorizontalBike(rainCfg, seg, camLeft, camRight, playerY);
      }
      return;
    }

    // During typhoon, raincoat bikes appear much more frequently
    if (
      this.events.isTyphoon() &&
      this.trafficRng.next() < this.tuning.events.typhoon.raincoatSpawnChance
    ) {
      const rainCfg = this.bikeMap.raincoat;
      if (seg.mechanicType === 'crosswalk' && this.trafficRng.next() < 0.5) {
        this.trySpawnVerticalCrosswalkBike(rainCfg, camLeft, camRight, seg);
      } else {
        this.spawnHorizontalBike(rainCfg, seg, camLeft, camRight, playerY);
      }
      return;
    }

    // Weighted random pick from segment's bikePool
    const totalWeight = seg.bikePool.reduce((sum, e) => sum + e.weight, 0);
    let roll = this.trafficRng.next() * totalWeight;
    let chosenId: BikeId = seg.bikePool[0].id;
    for (const entry of seg.bikePool) {
      roll -= entry.weight;
      if (roll <= 0) {
        chosenId = entry.id;
        break;
      }
    }

    const cfg = this.bikeMap[chosenId];
    if (!cfg) return;
    if (chosenId === 'tout') {
      const beh = cfg.behavior as ToutBikeBehavior;
      const following = this.bikes.filter((b) => b.config.id === 'tout' && b.state !== 'leaving');
      if (following.length >= beh.maxAtOnce) return;
      this.spawnHorizontalBike(cfg, seg, camLeft, camRight, playerY, this.trafficRng.next() < 0.6 ? -1 : 1);
      return;
    }

    // Segment 1: normal bikes dart out of alley corners or drive down alley
    if (seg.mechanicType === 'village_alley' && chosenId === 'normal') {
      const beh = cfg.behavior as NormalBikeBehavior;
      if (this.trafficRng.next() < beh.alleyCornerChance && seg.alleyCornerXs.length > 0) {
        const visibleCorners = seg.alleyCornerXs.filter(
          (cx) => cx >= camLeft + 40 && cx <= camRight + 160 && Math.abs(cx - playerX) > 90,
        );
        if (visibleCorners.length > 0) {
          const cx = this.trafficRng.pick(visibleCorners) ?? visibleCorners[0];
          const dir: 1 | -1 = this.trafficRng.next() < 0.5 ? 1 : -1;
          this.spawnAlleyNormal(cfg, seg, cx, dir);
          return;
        }
      }
      this.spawnHorizontalBike(cfg, seg, camLeft, camRight, playerY);
      return;
    }

    // Segment 3: vertical crosswalk lanes for normal & passenger; horizontal for delivery
    if (
      seg.mechanicType === 'crosswalk' &&
      (chosenId === 'normal' || chosenId === 'passenger')
    ) {
      this.trySpawnVerticalCrosswalkBike(cfg, camLeft, camRight, seg);
      return;
    }

    this.spawnHorizontalBike(cfg, seg, camLeft, camRight, playerY);
  }

  private getSpawnYRange(
    seg: SegmentRuntime,
    refX: number,
    cfg: BikeConfig,
  ): [number, number] {
    const construction = this.events.getConstructionBandAtX(refX);
    const top = construction ? construction.openTop : seg.playableTop;
    const bottom = construction ? construction.openBottom : seg.playableBottom;
    const halfH = cfg.height / 2;
    if (cfg.hitboxBottomAligned && hasTexture(this.scene, cfg.sprite)) {
      const hbH = cfg.height * this.tuning.hitbox.ratio * cfg.hitboxScale[1];
      const minY = top + hbH + 6 - halfH;
      const maxY = Math.max(minY + 4, bottom - 6 - halfH);
      return [minY, maxY];
    }
    const minY = top + halfH + 10;
    const maxY = Math.max(minY + 4, bottom - halfH - 10);
    return [minY, maxY];
  }

  private getVerticalDimensions(
    cfg: BikeConfig,
    orientation: 'down' | 'up' = 'down',
  ): [number, number] {
    const key = this.resolveSpriteKey(cfg, orientation);
    const targetH = cfg.id === 'passenger' ? 90 : 86;
    if (key && hasTexture(this.scene, key)) {
      const frame = this.scene.textures.getFrame(key);
      if (frame && frame.height > 0) {
        return [Math.round((targetH * frame.width) / frame.height), targetH];
      }
    }
    if (cfg.id === 'red_light') {
      return [cfg.width, cfg.height];
    }
    return [Math.min(cfg.width, cfg.height), Math.max(cfg.width, cfg.height)];
  }

  private spawnAlleyNormal(
    cfg: BikeConfig,
    seg: SegmentRuntime,
    cornerX: number,
    dir: 1 | -1,
  ): void {
    const orientation: BikeOrientation = dir === 1 ? 'down' : 'up';
    const [vW, vH] = this.getVerticalDimensions(cfg, orientation);
    const spawnY =
      dir === 1
        ? seg.playableTop - vH / 2 - 42
        : seg.playableBottom + vH / 2 + 42;

    const entity = this.createEntity(
      cfg,
      cornerX,
      spawnY,
      'vertical',
      orientation,
      vW,
      vH,
      dir,
      -1,
      seg.id,
      'driving',
    );
    entity.vy = dir * cfg.speed * 0.92;
    playSfx(this.scene, cfg.sfx);
    this.bikes.push(entity);
  }

  private trySpawnVerticalCrosswalkBike(
    cfg: BikeConfig,
    camLeft: number,
    camRight: number,
    seg: SegmentRuntime,
  ): boolean {
    const candidates = this.getVisibleLanes(camLeft, camRight, seg.id);
    if (candidates.length === 0) return false;

    this.trafficRng.shuffle(candidates);

    for (const lane of candidates) {
      const orientation: BikeOrientation = lane.direction === 1 ? 'down' : 'up';
      const [vW, vH] = this.getVerticalDimensions(cfg, orientation);
      const spawnY =
        lane.direction === 1
          ? -vH / 2 - 14
          : this.tuning.world.height + vH / 2 + 14;
      if (!this.hasLaneSpaceAtSpawn(lane, spawnY)) continue;
      const entity = this.createEntity(
        cfg,
        lane.centerX,
        spawnY,
        'vertical',
        orientation,
        vW,
        vH,
        lane.direction,
        lane.index,
        seg.id,
        'driving',
      );
      entity.vy = lane.direction * cfg.speed;
      entity.stopY = lane.stopY;
      this.bikes.push(entity);
      return true;
    }
    return false;
  }

  private spawnRedLightPack(
    cfg: BikeConfig,
    camLeft: number,
    camRight: number,
    playerX: number,
    seg: SegmentRuntime,
    overrideCount?: number,
  ): void {
    const redBeh = this.bikeMap.red_light.behavior as RedLightBikeBehavior;
    const candidates = this.getVisibleLanes(camLeft, camRight, seg.id);
    if (candidates.length === 0) return;

    const scored = candidates.map((lane) => ({
      lane,
      score: Math.abs(lane.centerX - (playerX + 260)) + this.trafficRng.between(-160, 160),
    }));
    scored.sort((a, b) => a.score - b.score);
    const orderedCandidates = scored.map((entry) => entry.lane);

    const rateMul = Math.max(0.5, this.tuning.spawning.spawnRateMultiplier);
    const basePack =
      overrideCount ?? this.trafficRng.between(redBeh.packMin, redBeh.packMax);
    const packCount = Math.min(
      orderedCandidates.length,
      Math.max(1, Math.round(basePack * rateMul)),
      Math.max(0, this.tuning.spawning.maxActiveBikes - this.bikes.length),
    );

    for (let i = 0; i < packCount; i++) {
      const lane = orderedCandidates[i];
      const orientation: BikeOrientation = lane.direction === 1 ? 'down' : 'up';
      const [vW, vH] = this.getVerticalDimensions(cfg, orientation);
      const spawnY =
        lane.direction === 1
          ? -vH / 2 - 12 - i * 14
          : this.tuning.world.height + vH / 2 + 12 + i * 14;
      const stopOffset = vH / 2 + 14;
      const stopY =
        lane.direction === 1 ? lane.stopY - stopOffset : lane.stopY + stopOffset;

      const entity = this.createEntity(
        cfg,
        lane.centerX,
        spawnY,
        'vertical',
        orientation,
        vW,
        vH,
        lane.direction,
        lane.index,
        seg.id,
        'queuing',
      );
      entity.stopY = stopY;
      entity.baseX = lane.centerX;
      entity.surgeCountdown =
        redBeh.surgeDelaySec + this.trafficRng.between(0, redBeh.surgeJitterMs) / 1000;
      entity.wobblePhase = this.trafficRng.next() * Phaser.Math.TAU;
      entity.vy = lane.direction * cfg.speed;

      const warnY = lane.direction === 1 ? vH / 2 + 16 : -vH / 2 - 16;
      entity.warnOffsetY = warnY;
      const warnTag = addText(this.scene, lane.centerX, spawnY + warnY, '蓄势!', {
        fontSize: '12px',
        color: '#ffffff',
        backgroundColor: '#dc2626',
        padding: { x: 4, y: 1 },
      })
        .setOrigin(0.5)
        .setDepth(89);
      entity.warnTag = warnTag;

      this.bikes.push(entity);
    }

    playSfx(this.scene, cfg.sfx, { volume: 0.45 });
  }

  private spawnHorizontalBike(
    cfg: BikeConfig,
    seg: SegmentRuntime,
    camLeft: number,
    camRight: number,
    playerY: number,
    forcedDir?: 1 | -1,
  ): void {
    // Randomize travel direction: -1 (right->left oncoming) or 1 (left->right)
    let dir: 1 | -1;
    if (forcedDir !== undefined) {
      dir = forcedDir;
    } else if (cfg.id === 'seat_finder') {
      dir = -1; // always oncoming, so none of them follows the player into the Boss arena
    } else if (cfg.id === 'sidewalk') {
      dir = this.trafficRng.next() < 0.5 ? -1 : 1; // both directions equally
    } else if (cfg.id === 'wrong_way') {
      dir = this.trafficRng.next() < 0.8 ? -1 : 1; // mostly oncoming edge-hugging
    } else if (cfg.id === 'dj' || cfg.id === 'cargo') {
      dir = this.trafficRng.next() < 0.65 ? -1 : 1;
    } else {
      dir = this.trafficRng.next() < 0.72 ? -1 : 1;
    }

    const [minY, maxY] = this.getSpawnYRange(
      seg,
      dir === -1 ? camRight - 80 : camLeft + 80,
      cfg,
    );

    let spawnY: number;
    if (cfg.id === 'wrong_way') {
      const beh = cfg.behavior as WrongWayBikeBehavior;
      const hugTop = this.trafficRng.next() < 0.5;
      spawnY = hugTop
        ? Phaser.Math.Clamp(minY + beh.edgeOffset * 0.4, minY, maxY)
        : Phaser.Math.Clamp(maxY - beh.edgeOffset * 0.4, minY, maxY);
    } else if (!this.trafficRng.isSeeded && this.trafficRng.next() < 0.55) {
      spawnY = Phaser.Math.Clamp(
        playerY + this.trafficRng.between(-110, 110),
        minY,
        maxY,
      );
    } else {
      // Seeded daily runs sample Y purely from the daily PRNG so lanes stay identical every run
      spawnY = this.trafficRng.floatBetween(minY, maxY);
    }

    const orientation: BikeOrientation = dir === -1 ? 'left' : 'right';

    // Determine offscreen spawn X & pre-warning behavior
    let spawnX: number;
    let initialState: BikeState = 'driving';
    let preWarnSec = 0;

    if (cfg.id === 'sidewalk') {
      const beh = cfg.behavior as SidewalkBikeBehavior;
      preWarnSec = beh.preWarnSec;
      initialState = 'pre_warn';
      spawnX = dir === -1 ? camRight + cfg.width / 2 + 24 : camLeft - cfg.width / 2 - 24;
    } else if (cfg.id === 'wrong_way') {
      const beh = cfg.behavior as WrongWayBikeBehavior;
      preWarnSec = beh.preWarnSec;
      initialState = 'pre_warn';
      spawnX = dir === -1 ? camRight + cfg.width / 2 + 24 : camLeft - cfg.width / 2 - 24;
    } else if (cfg.id === 'unlit') {
      preWarnSec = (cfg.behavior as UnlitBikeBehavior).preWarnSec;
      initialState = 'pre_warn';
      spawnX = dir === -1 ? camRight + cfg.width / 2 + 24 : camLeft - cfg.width / 2 - 24;
    } else if (cfg.id === 'weaver') {
      const beh = cfg.behavior as WeaverBikeBehavior;
      preWarnSec = beh.preWarnSec;
      initialState = 'pre_warn';
      spawnX = dir === -1 ? camRight + cfg.width / 2 + 24 : camLeft - cfg.width / 2 - 24;
      spawnY = Phaser.Math.Clamp(spawnY, minY + beh.amplitudePx, maxY - beh.amplitudePx);
    } else if (cfg.id === 'dj') {
      const beh = cfg.behavior as DjBikeBehavior;
      // Spawns far offscreen; music getting closer is its ONLY warning (no arrow!)
      spawnX =
        dir === -1
          ? camRight + beh.spawnOffscreenPx
          : camLeft - beh.spawnOffscreenPx;
    } else if (dir === 1) {
      // Any non-DJ bike coming from behind the player (left->right) gives a quick fair edge warning
      preWarnSec = 0.42;
      initialState = 'pre_warn';
      spawnX = camLeft - cfg.width / 2 - 24;
    } else {
      spawnX = camRight + cfg.width / 2 + 34;
    }

    const entity = this.createEntity(
      cfg,
      spawnX,
      spawnY,
      'horizontal',
      orientation,
      cfg.width,
      cfg.height,
      dir,
      -1,
      seg.id,
      initialState,
    );
    entity.preWarnTimer = preWarnSec;
    entity.vx = initialState === 'pre_warn' ? 0 : dir * cfg.speed;

    // Setup edge pre-warning indicator (NOT used for DJ bike, whose only warning is music!)
    if (initialState === 'pre_warn') {
      const isRed = cfg.id === 'wrong_way';
      const label =
        cfg.id === 'sidewalk'
          ? (cfg.behavior as SidewalkBikeBehavior).warnLabel
          : cfg.id === 'wrong_way'
            ? (cfg.behavior as WrongWayBikeBehavior).warnLabel
            : cfg.id === 'unlit'
              ? (cfg.behavior as UnlitBikeBehavior).warnLabel
            : cfg.id === 'weaver'
              ? (cfg.behavior as WeaverBikeBehavior).warnLabel
              : '后方来车!';
      entity.edgeWarnContainer = this.createEdgeWarningBadge(
        dir,
        spawnY,
        label,
        isRed ? 0xdc2626 : cfg.id === 'unlit' ? 0x475569 : 0xf59e0b,
      );
      playSfx(this.scene, cfg.sfx);
    } else if (cfg.id === 'dj') {
      entity.loopSound = startLoopSfx(this.scene, cfg.sfx, 0.0);
    } else if (cfg.id !== 'normal' && cfg.id !== 'passenger') {
      playSfx(this.scene, cfg.sfx);
    }

    // Delivery setup
    if (cfg.id === 'delivery') {
      const beh = cfg.behavior as DeliveryBikeBehavior;
      entity.popupTimer = this.trafficRng.floatBetween(
        beh.popupDelayMinSec,
        beh.popupDelayMaxSec,
      );
      entity.telegraphTimer = beh.telegraphSec;
      entity.willUTurn = this.trafficRng.next() < beh.uTurnChance;

      entity.warnOffsetY = -cfg.height / 2 - 20;
      const warnTag = addText(
        this.scene,
        spawnX,
        spawnY + entity.warnOffsetY,
        beh.popupText,
        {
          fontSize: '13px',
          color: '#1e1b4b',
          backgroundColor: '#fde047',
          padding: { x: 6, y: 2 },
        },
        { outline: false, shadow: false },
      )
        .setOrigin(0.5)
        .setDepth(89)
        .setVisible(false);
      entity.warnTag = warnTag;

      // Red countdown timer above head during delivery_rush (or subtle timer normally)
      const rushCfg = this.tuning.events.delivery_rush;
      entity.deliveryCountdownSec = this.trafficRng.between(
        rushCfg.countdownMinSec,
        rushCfg.countdownMaxSec,
      );
      const cdTag = addText(this.scene, spawnX, spawnY - cfg.height / 2 - 40, '', {
        fontSize: '12px',
        color: '#ffffff',
        backgroundColor: '#dc2626',
        padding: { x: 5, y: 1 },
      })
        .setOrigin(0.5)
        .setDepth(90)
        .setVisible(this.events.isDeliveryRush());
      entity.countdownTag = cdTag;
    }

    // Brake-stop bike setup (急停车)
    if (cfg.id === 'brake_stop') {
      const beh = cfg.behavior as BrakeStopBikeBehavior;
      entity.brakeDelayTimer = this.trafficRng.floatBetween(
        beh.brakeDelayMinSec,
        beh.brakeDelayMaxSec,
      );
      entity.warnOffsetY = -cfg.height / 2 - 18;
      entity.warnTag = addText(this.scene, spawnX, spawnY + entity.warnOffsetY, '刹车!', {
        fontSize: '12px',
        color: '#fef08a',
        backgroundColor: '#dc2626',
        padding: { x: 5, y: 2 },
      })
        .setOrigin(0.5)
        .setDepth(89)
        .setVisible(false);
    }

    if (cfg.id === 'tout') {
      const beh = cfg.behavior as ToutBikeBehavior;
      entity.parkTimer = beh.followSec;
      this.setupSeatFinder(entity, beh.tagText, false);
      const ring = this.scene.add
        .ellipse(0, cfg.height / 2 - 4, 92, 36, 0xfacc15, 0.25)
        .setStrokeStyle(3, 0xfacc15, 0.9);
      entity.container.addAt(ring, 0);
    }

    if (cfg.id === 'unlit') {
      entity.ripples = [];
      entity.rippleTimer = 0;
      // Above the darkness, otherwise there would be no warning at all
      entity.pathLine = this.scene.add.graphics().setDepth(84);
    }

    if (cfg.id === 'weaver') {
      entity.baseY = spawnY;
      entity.pathOriginX = spawnX;
      entity.pathLine = this.scene.add.graphics().setDepth(14);
    }

    // Seat-finder setup (找车位电鸡)
    if (cfg.id === 'seat_finder') {
      const beh = cfg.behavior as SeatFinderBikeBehavior;
      entity.parkTimer = this.trafficRng.floatBetween(beh.parkDelayMinSec, beh.parkDelayMaxSec);
      this.setupSeatFinder(entity, '找车位…', false);
    }

    // Cargo setup
    if (cfg.id === 'cargo') {
      const beh = cfg.behavior as CargoBikeBehavior;
      entity.cargoDropTimer = this.trafficRng.floatBetween(
        beh.dropDelayMinSec,
        beh.dropDelayMaxSec,
      );
    }

    this.bikes.push(entity);
  }

  private createEntity(
    cfg: BikeConfig,
    x: number,
    y: number,
    axis: 'horizontal' | 'vertical',
    orientation: BikeOrientation,
    visualWidth: number,
    visualHeight: number,
    direction: 1 | -1,
    laneIndex: number,
    segmentId: number,
    state: BikeState,
  ): BikeEntity {
    const container = this.scene.add
      .container(x, y)
      .setDepth(depthFromFootY(y + visualHeight / 2));
    const shadowW = Math.max(36, Math.round(visualWidth * (cfg.isBoss ? 0.78 : 0.72)));
    const shadowH = Math.max(12, Math.round(visualHeight * (cfg.isBoss ? 0.14 : 0.16)));
    const shadow = this.scene.add.ellipse(
      0,
      visualHeight / 2 - 4,
      shadowW,
      shadowH,
      0x0f172a,
      this.tuning.juice.shadowAlpha,
    );
    const visualRoot = this.scene.add.container(0, 0);
    container.add([shadow, visualRoot]);

    let bodyRect: Phaser.GameObjects.Rectangle | undefined;
    let bodyImage: Phaser.GameObjects.Image | undefined;
    let cargoVisual: Phaser.GameObjects.Container | undefined;
    let capeVisual: Phaser.GameObjects.Image | Phaser.GameObjects.Rectangle | undefined;
    let brakeLightVisual: Phaser.GameObjects.Arc | undefined;
    let brakeGlowVisual: Phaser.GameObjects.Arc | undefined;
    let countdownTag: Phaser.GameObjects.Text | undefined;
    let cargoType = '冰箱';

    if (cfg.id === 'cargo') {
      const cBeh = cfg.behavior as CargoBikeBehavior;
      cargoType = this.trafficRng.pick(cBeh.cargoTypes) ?? '冰箱';
    }

    const spriteKey = this.resolveSpriteKey(cfg, orientation);
    const useFallback =
      (!spriteKey || !hasTexture(this.scene, spriteKey)) &&
      Boolean(cfg.fallbackSprite && hasTexture(this.scene, cfg.fallbackSprite));
    const finalSpriteKey = useFallback ? cfg.fallbackSprite! : spriteKey;

    const hasBodyArt = Boolean(finalSpriteKey && hasTexture(this.scene, finalSpriteKey));

    // Raincoat glow, behind the rider: lights up when the coat is about to billow and while it is wide
    if (cfg.id === 'raincoat') {
      capeVisual = hasBodyArt
        ? this.scene.add
            .image(0, 0, finalSpriteKey!)
            .setDisplaySize(visualWidth, visualHeight)
            .setTintMode(Phaser.TintModes.FILL)
            .setAlpha(0)
        : this.scene.add
            .rectangle(0, 0, visualWidth, visualHeight, 0x2dd4bf, 0.28)
            .setStrokeStyle(2, 0x99f6e4, 0.9);
      visualRoot.add(capeVisual);
    }

    if (finalSpriteKey && hasBodyArt) {
      const img = this.scene.add
        .image(0, 0, finalSpriteKey)
        .setDisplaySize(visualWidth, visualHeight);
      if (useFallback && cfg.fallbackTint) {
        img.setTint(hexToNumber(cfg.fallbackTint));
      }
      // Oblique top-down: only horizontal right uses flipX; up/down use dedicated PNGs (no rotation, no flipY)
      if (orientation === 'right') {
        img.setFlipX(true);
      }
      visualRoot.add(img);
      bodyImage = img;
    } else {
      bodyRect = this.scene.add
        .rectangle(0, 0, visualWidth, visualHeight, hexToNumber(cfg.color))
        .setStrokeStyle(cfg.isBoss ? 3 : 1.5, cfg.isBoss ? 0xfde047 : 0x0f172a);
      visualRoot.add(bodyRect);

      const accent = hexToNumber(cfg.accentColor);
      // Directional headlight stripe
      if (orientation === 'down') {
        visualRoot.add(
          this.scene.add.rectangle(0, visualHeight / 2 - 5, visualWidth - 8, 7, accent),
        );
      } else if (orientation === 'up') {
        visualRoot.add(
          this.scene.add.rectangle(0, -visualHeight / 2 + 5, visualWidth - 8, 7, accent),
        );
      } else if (orientation === 'left') {
        visualRoot.add(
          this.scene.add.rectangle(-visualWidth / 2 + 6, 0, 7, visualHeight - 8, accent),
        );
      } else {
        visualRoot.add(
          this.scene.add.rectangle(visualWidth / 2 - 6, 0, 7, visualHeight - 8, accent),
        );
      }

      // Distinctive greybox details per bike type
      if (cfg.id === 'delivery' || cfg.id === 'brake_stop') {
        const boxX = orientation === 'left' ? visualWidth / 2 - 11 : -visualWidth / 2 + 11;
        visualRoot.add(
          this.scene.add.rectangle(boxX, 0, 16, visualHeight - 8, 0x7e22ce),
        );
        visualRoot.add(
          addText(this.scene, 0, 0, cfg.id === 'brake_stop' ? '急停' : '急急送', {
            fontSize: '10px',
            color: '#ffffff',
          }).setOrigin(0.5),
        );
      } else if (cfg.id === 'passenger') {
        // 3 adults + 2 kids head dots so player recognizes it at a glance
        const dots = [
          [-16, -12, 6],
          [0, -14, 6],
          [16, -10, 6],
          [-8, 12, 4.5],
          [10, 12, 4.5],
        ];
        for (const [dx, dy, r] of dots) {
          visualRoot.add(
            this.scene.add
              .circle(dx, dy, r, 0xfef3c7)
              .setStrokeStyle(1, 0x0f172a),
          );
        }
        const pBeh = cfg.behavior as PassengerBikeBehavior;
        visualRoot.add(
          addText(this.scene, 0, 1, pBeh.passengerLabel, {
            fontSize: '10px',
            color: '#ffffff',
            stroke: '#0f172a',
            strokeThickness: 2,
          }).setOrigin(0.5),
        );
      } else if (cfg.id === 'cargo') {
        cargoVisual = this.scene.add.container(0, 0);
        const crate = this.scene.add
          .rectangle(4, 0, visualWidth - 22, visualHeight - 12, 0xfef3c7, 0.94)
          .setStrokeStyle(2, 0x92400e);
        const label = addText(
          this.scene,
          4,
          0,
          `晃!\n${cargoType}`,
          {
            fontSize: '13px',
            color: '#78350f',
            align: 'center',
          },
          { outline: false, shadow: false },
        ).setOrigin(0.5);
        cargoVisual.add([crate, label]);
        visualRoot.add(cargoVisual);
      } else if (cfg.id === 'dj') {
        const spkX = orientation === 'left' ? -visualWidth / 2 + 12 : visualWidth / 2 - 12;
        visualRoot.add(
          this.scene.add
            .circle(spkX, 0, 8, 0x0f172a)
            .setStrokeStyle(2, 0x22d3ee),
        );
        visualRoot.add(
          addText(
            this.scene,
            2,
            0,
            'DJ ♪',
            { fontSize: '11px', color: '#083344' },
            { outline: false, shadow: false },
          ).setOrigin(0.5),
        );
      } else if (cfg.id === 'raincoat') {
        visualRoot.add(
          addText(
            this.scene,
            0,
            0,
            '雨衣披风',
            {
              fontSize: '10px',
              color: '#042f2e',
            },
            { outline: false, shadow: false },
          ).setOrigin(0.5),
        );
      } else if (cfg.isBoss && cfg.id === 'knight_boss') {
        visualRoot.add(
          this.scene.add
            .rectangle(orientation === 'left' ? visualWidth / 2 - 11 : -visualWidth / 2 + 11, 0, 16, visualHeight - 10, 0x581c87),
        );
        visualRoot.add(
          addText(this.scene, 0, 0, '急急送\n骑士团', {
            fontSize: '10px',
            color: '#f3e8ff',
            stroke: '#0f172a',
            strokeThickness: 3,
            align: 'center',
          }).setOrigin(0.5),
        );
      } else if (cfg.isBoss) {
        // Fridge + 3 kids + dog + phone visual callout
        visualRoot.add(
          this.scene.add
            .rectangle(26, 0, 62, visualHeight - 20, 0xe2e8f0)
            .setStrokeStyle(2, 0x1e293b),
        );
        visualRoot.add(
          addText(this.scene, 0, 0, '电鸡之王\n冰箱·3娃·1狗·打电话', {
            fontSize: '13px',
            color: '#fef08a',
            stroke: '#0f172a',
            strokeThickness: 4,
            align: 'center',
          }).setOrigin(0.5),
        );
      }
    }

    // Code-drawn brake light for brake_stop bike (急停车)
    if (cfg.id === 'brake_stop') {
      const rearX = orientation === 'left' ? visualWidth * 0.44 : -visualWidth * 0.44;
      const rearY = visualHeight * 0.08;
      brakeGlowVisual = this.scene.add
        .circle(rearX, rearY, 16, 0xef4444, 0.45)
        .setVisible(false);
      brakeLightVisual = this.scene.add
        .circle(rearX, rearY, 6.5, 0xff2222, 1)
        .setStrokeStyle(1.5, 0xfef08a)
        .setVisible(false);
      visualRoot.add([brakeGlowVisual, brakeLightVisual]);
    }

    // Code-drawn overhead countdown timer for 外卖骑士团 lead entity
    if (cfg.isBoss && cfg.id === 'knight_boss') {
      countdownTag = addText(this.scene, x, y - visualHeight / 2 - 18, '00:55', {
        fontSize: '12px',
        color: '#f3e8ff',
        backgroundColor: '#581c87',
        padding: { x: 6, y: 2 },
      })
        .setOrigin(0.5)
        .setDepth(90);
    }

    const slowTag = addText(this.scene, x, y - visualHeight / 2 - 14, '减速!', {
      fontSize: '13px',
      color: '#fef08a',
      backgroundColor: '#1e293b',
      padding: { x: 4, y: 1 },
    })
      .setOrigin(0.5)
      .setDepth(85)
      .setVisible(false);

    return {
      config: cfg,
      container,
      shadow,
      visualRoot,
      bobPhase: this.trafficRng.next() * Phaser.Math.TAU,
      bodyRect,
      bodyImage,
      slowTag,
      countdownTag,
      cargoVisual,
      capeVisual,
      brakeLightVisual,
      brakeGlowVisual,
      speechTimer: 0,
      axis,
      orientation,
      visualWidth,
      visualHeight,
      dynamicScaleX: 1,
      dynamicScaleY: 1,
      x,
      y,
      vx: 0,
      vy: 0,
      direction,
      laneIndex,
      segmentId,
      state,
      slowTimer: 0,
      hasHitPlayer: false,
      inNearMissZone: false,
      nearMissAwarded: false,
      passedPlayerCheck: false,
      preWarnTimer: 0,
      warnOffsetY: -visualHeight / 2 - 20,
      baseX: x,
      stopY: 0,
      surgeCountdown: 0,
      wobblePhase: 0,
      popupTimer: 0,
      telegraphTimer: 0,
      swerveDir: 1,
      swerveElapsed: 0,
      swerveStartY: y,
      swerveTargetY: y,
      willUTurn: false,
      hasSwerved: false,
      deliveryCountdownSec: 90,
      brakeDelayTimer: 0.9,
      brakeStateTimer: 0,
      hasBrakeStopped: false,
      parkTimer: 0,
      bossCountdownSec: 55,
      cargoType,
      cargoWobblePhase: this.trafficRng.next() * Phaser.Math.TAU,
      cargoDropTimer: 2,
      cargoDroppedCount: 0,
      djWaveTimer: 0,
      capeTimer: this.trafficRng.next() * 1.4,
      checkpointPauseTimer: 0,
      checkpointSpeedMul: 1,
    };
  }

  private resolveSpriteKey(
    cfg: BikeConfig,
    orientation: BikeOrientation,
  ): string {
    if (orientation === 'down') {
      return cfg.verticalSprites?.down ?? '';
    }
    if (orientation === 'up') {
      return cfg.verticalSprites?.up ?? '';
    }
    return cfg.sprite;
  }

  private flipEntityDirection(bike: BikeEntity): void {
    bike.direction = (bike.direction * -1) as 1 | -1;
    if (bike.axis === 'horizontal') {
      bike.orientation = bike.direction === -1 ? 'left' : 'right';
    } else {
      bike.orientation = bike.direction === 1 ? 'down' : 'up';
    }

    if (bike.bodyImage) {
      if (bike.axis === 'horizontal') {
        bike.bodyImage.setFlipX(bike.orientation === 'right');
      } else {
        const nextKey = this.resolveSpriteKey(bike.config, bike.orientation);
        if (nextKey && hasTexture(this.scene, nextKey)) {
          const frame = this.scene.textures.getFrame(nextKey);
          if (frame && frame.height > 0) {
            bike.visualWidth = Math.round((bike.visualHeight * frame.width) / frame.height);
          }
          bike.bodyImage
            .setTexture(nextKey)
            .setDisplaySize(bike.visualWidth, bike.visualHeight);
        }
      }
    } else {
      if (bike.axis === 'horizontal') {
        bike.visualRoot.setScale(-bike.visualRoot.scaleX, bike.visualRoot.scaleY);
      } else {
        bike.visualRoot.setScale(bike.visualRoot.scaleX, -bike.visualRoot.scaleY);
      }
      // Keep greybox text labels readable (never mirrored)
      for (const child of bike.visualRoot.list) {
        if (child instanceof Phaser.GameObjects.Text) {
          child.setScale(
            bike.visualRoot.scaleX < 0 ? -1 : 1,
            bike.visualRoot.scaleY < 0 ? -1 : 1,
          );
        } else if (child instanceof Phaser.GameObjects.Container) {
          for (const sub of child.list) {
            if (sub instanceof Phaser.GameObjects.Text) {
              sub.setScale(
                bike.visualRoot.scaleX < 0 ? -1 : 1,
                bike.visualRoot.scaleY < 0 ? -1 : 1,
              );
            }
          }
        }
      }
    }
  }

  private createEdgeWarningBadge(
    dir: 1 | -1,
    worldY: number,
    label: string,
    bgColor: number,
  ): Phaser.GameObjects.Container {
    const { width } = this.scene.scale;
    const screenX = dir === -1 ? width - 58 : 58;
    const arrow = dir === -1 ? '◀◀' : '▶▶';
    const textStr = dir === -1 ? `${label} ${arrow}` : `${arrow} ${label}`;

    const c = this.scene.add
      .container(screenX, worldY)
      .setScrollFactor(0)
      .setDepth(88);
    const bg = this.scene.add
      .rectangle(0, 0, 102, 32, bgColor, 0.94)
      .setStrokeStyle(2, 0xffffff);
    const txt = addText(this.scene, 0, 0, textStr, {
      fontSize: '13px',
      color: '#ffffff',
    }).setOrigin(0.5);
    c.add([bg, txt]);
    return c;
  }

  private syncBikeOverlays(bike: BikeEntity): void {
    const topY = bike.y - (bike.visualHeight * bike.dynamicScaleY) / 2;
    bike.slowTag.setPosition(bike.x, topY - 14);
    if (bike.config.id === 'horn_boss' && bike.bodyImage) {
      if (!bike.bannerText) {
        bike.bannerText = addText(this.scene, 0, 0, '清\n仓', { fontSize: '19px', color: '#fef08a', align: 'center' });
        bike.bannerText.setOrigin(0.5).setLineSpacing(-4);
        bike.visualRoot.add(bike.bannerText);
      }
      const side = bike.orientation === 'left' ? 1 : -1;
      bike.bannerText.setPosition(side * bike.visualWidth * 0.387, -bike.visualHeight * 0.312);
    }
    if (bike.warnTag) {
      const wy = Math.max(96, bike.y + bike.warnOffsetY);
      bike.warnTag.setPosition(bike.x, wy);
    }
    if (bike.countdownTag) {
      const cy = bike.config.id === 'knight_boss' ? Math.max(96, topY - 14) : Math.max(96, topY - 40);
      bike.countdownTag.setPosition(bike.x, cy);
    }
    if (bike.brakeLightVisual && bike.brakeGlowVisual) {
      const rearX = bike.orientation === 'left' ? bike.visualWidth * 0.44 : -bike.visualWidth * 0.44;
      bike.brakeLightVisual.setX(rearX);
      bike.brakeGlowVisual.setX(rearX);
    }
  }

  public getBubbleAvoidRects(
    camLeft: number,
    playerX: number,
    playerY: number,
    excludeBike?: BikeEntity,
  ): BubbleAvoidRect[] {
    const rects: BubbleAvoidRect[] = [];

    // 1. Boss telegraph bands & drop warnings from BossDirector
    if (this.extraBubbleAvoidProvider) {
      rects.push(...this.extraBubbleAvoidProvider());
    }

    for (const bike of this.bikes) {
      // 2. All active warning badges (never let a bubble cover warnings)
      if (bike.warnTag?.visible) {
        const b = bike.warnTag.getBounds();
        rects.push({ x: b.x - 4, y: b.y - 4, w: b.width + 8, h: b.height + 8 });
      }
      if (bike.countdownTag?.visible) {
        const b = bike.countdownTag.getBounds();
        rects.push({ x: b.x - 4, y: b.y - 4, w: b.width + 8, h: b.height + 8 });
      }
      if (bike.edgeWarnContainer?.visible) {
        const wx = camLeft + bike.edgeWarnContainer.x;
        const wy = bike.edgeWarnContainer.y;
        rects.push({ x: wx - 56, y: wy - 20, w: 112, h: 40 });
      }

      if (bike === excludeBike || bike.state === 'pre_warn') continue;

      // 3. Approaching bikes (moving toward the player) must never be hidden by a speech bubble
      const approachingX =
        (bike.vx < -1 && bike.x > playerX - 60) ||
        (bike.vx > 1 && bike.x < playerX + 60);
      const approachingY =
        (bike.vy < -1 && bike.y > playerY - 60) ||
        (bike.vy > 1 && bike.y < playerY + 60);
      if (approachingX || approachingY) {
        const vw = bike.visualWidth * bike.dynamicScaleX;
        const vh = bike.visualHeight * bike.dynamicScaleY;
        rects.push({
          x: bike.x - vw / 2 - 6,
          y: bike.y - vh / 2 - 6,
          w: vw + 12,
          h: vh + 12,
        });
      }
    }

    return rects;
  }

  private positionBikeBubble(
    bike: BikeEntity,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
  ): void {
    if (!bike.speechBubble) return;
    const avoid = this.getBubbleAvoidRects(camLeft, playerX, playerY, bike);
    // Prefer placing bubble away from travel direction (trailing side) if shifting sideways
    const preferSide: -1 | 1 = bike.direction === -1 ? 1 : -1;
    placeBubbleAvoiding(
      bike.speechBubble,
      bike.x,
      bike.y,
      (bike.visualWidth * bike.dynamicScaleX) / 2,
      (bike.visualHeight * bike.dynamicScaleY) / 2,
      camLeft,
      camRight,
      avoid,
      preferSide,
    );
  }

  private attachSpeechBubble(bike: BikeEntity, text: string, force: boolean): void {
    if (!force && bike.speechBubble) return;
    if (bike.speechBubble) {
      bike.speechBubble.destroy();
    }
    const cam = this.scene.cameras.main;
    const offsetY = -(bike.visualHeight * bike.dynamicScaleY) / 2 - 42;
    const bubble = buildSpeechBubble(this.scene, text, {
      x: bike.x,
      y: bike.y + offsetY,
      maxCharsPerLine: bike.config.isBoss ? 14 : 12,
      bgColor: bike.config.isBoss ? 0xfef08a : 0xffffff,
      strokeColor: bike.config.isBoss ? 0x991b1b : 0x0f172a,
      textColor: '#0f172a',
      fontSize: bike.config.isBoss ? '14px' : '12px',
      depth: 70,
    });
    bike.speechBubble = bubble;
    bike.speechTimer = this.tuning.dialogue.bubbleDurationSec;
    this.globalBubbleCooldown = 2.4;
    this.positionBikeBubble(
      bike,
      cam.scrollX,
      cam.scrollX + this.scene.scale.width,
      bike.x,
      bike.y,
    );
  }

  private updateBikeEntity(
    bike: BikeEntity,
    dtSec: number,
    trafficLight: TrafficLight,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
  ): void {
    // Shout slow visual & timer
    if (bike.slowTimer > 0) {
      bike.slowTimer = Math.max(0, bike.slowTimer - dtSec);
      bike.slowTag.setVisible(bike.slowTimer > 0);
      if (bike.bodyRect) {
        bike.bodyRect.setStrokeStyle(
          bike.slowTimer > 0 ? 3 : 1.5,
          bike.slowTimer > 0 ? 0xfef08a : 0x0f172a,
        );
      }
    }

    const rushMul = this.events.isRushGreenActive(trafficLight)
      ? this.tuning.events.rush_green.speedMultiplier
      : 1;
    const speedMul =
      (bike.slowTimer > 0 ? this.tuning.shout.slowSpeedMultiplier : 1) *
      bike.checkpointSpeedMul *
      rushMul;

    // 1. Handle Checkpoint collective U-turn pause
    if (bike.state === 'checkpoint_pause') {
      bike.checkpointPauseTimer -= dtSec;
      bike.x += Math.sin(this.scene.time.now * 0.05) * 1.1;
      if (bike.checkpointPauseTimer <= 0) {
        this.flipEntityDirection(bike);
        bike.state = 'driving';
        if (bike.axis === 'horizontal') {
          bike.vx = bike.direction * bike.config.speed * speedMul;
          bike.vy = 0;
        } else {
          bike.vx = 0;
          bike.vy = bike.direction * bike.config.speed * speedMul;
        }
        if (bike.warnTag) {
          bike.warnTag.setText('逆行撤退!');
        }
      }
      return;
    }

    if (bike.config.id === 'unlit') this.updateRipples(bike, dtSec, camLeft, camRight, playerX, playerY);
    else if (bike.pathLine) this.drawWeaverPath(bike, camLeft, camRight);

    // 2. Handle pre-warning edge phase
    if (bike.state === 'pre_warn') {
      bike.preWarnTimer -= dtSec;
      // Keep anchored right outside scrolling camera edge while flashing
      bike.x =
        bike.direction === -1
          ? camRight + bike.visualWidth / 2 + 14
          : camLeft - bike.visualWidth / 2 - 14;
      if (bike.edgeWarnContainer) {
        bike.edgeWarnContainer.setAlpha(
          Math.floor(bike.preWarnTimer * 14) % 2 === 0 ? 1 : 0.35,
        );
      }
      if (bike.preWarnTimer <= 0) {
        bike.state = 'driving';
        bike.vx = bike.direction * bike.config.speed;
        bike.edgeWarnContainer?.destroy();
        bike.edgeWarnContainer = undefined;
      }
      return;
    }

    // 3. Per-type specialized behavior
    const id = bike.config.id;

    // Boss movement & attacks are orchestrated by BossDirector
    if (bike.config.isBoss) {
      if (bike.config.id === 'knight_boss' && bike.countdownTag && bike.countdownTag.visible) {
        bike.bossCountdownSec = Math.max(0, bike.bossCountdownSec - dtSec);
        const s = Math.ceil(bike.bossCountdownSec);
        bike.countdownTag.setText(`00:${String(s).padStart(2, '0')}`);
      }
      return;
    }

    if (id === 'raincoat') {
      this.updateRaincoatCape(bike, dtSec);
    }

    if (id === 'weaver') {
      this.updateWeaver(bike, dtSec, speedMul);
      return;
    }

    if (id === 'tout') {
      this.updateTout(bike, dtSec, speedMul, playerX, playerY);
      return;
    }

    if (id === 'seat_finder') {
      this.updateSeatFinder(bike, dtSec, speedMul, playerX);
      return;
    }

    if (id === 'brake_stop') {
      this.updateBrakeStopBike(bike, dtSec, speedMul);
      return;
    }

    if (id === 'red_light' || bike.state === 'queuing' || bike.state === 'waiting_surge' || bike.state === 'surging') {
      this.updateRedLightBike(bike, dtSec, speedMul, trafficLight);
      return;
    }

    if (id === 'delivery') {
      this.updateDeliveryBike(bike, dtSec, speedMul, playerX, playerY);
      return;
    }

    if (id === 'cargo') {
      this.updateCargoBike(bike, dtSec, speedMul, camLeft, camRight, playerX, playerY);
      return;
    }

    if (id === 'dj') {
      this.updateDjBike(bike, dtSec, speedMul, camLeft, camRight, playerX, playerY);
      return;
    }

    // Vertical crosswalk bikes (normal, passenger, raincoat) obeying red light
    if (bike.axis === 'vertical' && bike.laneIndex >= 0) {
      this.updateVerticalLaneBike(bike, dtSec, speedMul, trafficLight);
      return;
    }

    // Standard straight movement (normal alley/horizontal, sidewalk, wrong_way, passenger horizontal, raincoat horizontal)
    if (bike.axis === 'vertical') {
      bike.vy = bike.direction * bike.config.speed * speedMul;
      bike.y += bike.vy * dtSec;
    } else {
      bike.vx = bike.direction * bike.config.speed * speedMul;
      bike.x += bike.vx * dtSec;
    }
  }

  private updateVerticalLaneBike(
    bike: BikeEntity,
    dtSec: number,
    speedMul: number,
    trafficLight: TrafficLight,
  ): void {
    const speed = bike.config.speed * speedMul;
    const halfH = bike.visualHeight / 2;
    const obeys =
      bike.config.id === 'normal'
        ? (bike.config.behavior as NormalBikeBehavior).obeysRedLight
        : bike.config.id === 'passenger'
          ? (bike.config.behavior as PassengerBikeBehavior).obeysRedLight
          : true;
    const buffer =
      bike.config.id === 'normal'
        ? (bike.config.behavior as NormalBikeBehavior).stopLineBuffer
        : 16;

    const rushActive = this.events.isRushGreenActive(trafficLight);
    if (obeys && trafficLight.isVehicleRed() && !this.events.isCheckpoint() && !rushActive) {
      if (bike.direction === 1) {
        const stopFrontY = bike.stopY - buffer;
        const myFront = bike.y + halfH;
        if (myFront <= stopFrontY + 10) {
          const blockerY = this.findNearestStoppedAhead(bike);
          const limitCenter =
            blockerY !== null
              ? Math.min(stopFrontY - halfH, blockerY)
              : stopFrontY - halfH;
          if (myFront + speed * dtSec >= stopFrontY || bike.y + speed * dtSec >= limitCenter) {
            bike.y = Math.min(bike.y + speed * dtSec, limitCenter);
            bike.vy = 0;
            bike.state = 'stopped';
            return;
          }
        }
      } else {
        const stopFrontY = bike.stopY + buffer;
        const myFront = bike.y - halfH;
        if (myFront >= stopFrontY - 10) {
          const blockerY = this.findNearestStoppedAhead(bike);
          const limitCenter =
            blockerY !== null
              ? Math.max(stopFrontY + halfH, blockerY)
              : stopFrontY + halfH;
          if (myFront - speed * dtSec <= stopFrontY || bike.y - speed * dtSec <= limitCenter) {
            bike.y = Math.max(bike.y - speed * dtSec, limitCenter);
            bike.vy = 0;
            bike.state = 'stopped';
            return;
          }
        }
      }
    }

    bike.state = 'driving';
    bike.vy = bike.direction * speed;
    bike.y += bike.vy * dtSec;
  }

  private findNearestStoppedAhead(bike: BikeEntity): number | null {
    const gap = bike.visualHeight + 14;
    let limit: number | null = null;
    for (const other of this.bikes) {
      if (other === bike || other.laneIndex !== bike.laneIndex) continue;
      if (other.state !== 'stopped' && other.state !== 'waiting_surge') continue;
      if (bike.direction === 1 && other.y > bike.y) {
        const candidate = other.y - gap;
        limit = limit === null ? candidate : Math.min(limit, candidate);
      } else if (bike.direction === -1 && other.y < bike.y) {
        const candidate = other.y + gap;
        limit = limit === null ? candidate : Math.max(limit, candidate);
      }
    }
    return limit;
  }

  private updateRedLightBike(
    bike: BikeEntity,
    dtSec: number,
    speedMul: number,
    trafficLight: TrafficLight,
  ): void {
    const beh = this.bikeMap.red_light.behavior as RedLightBikeBehavior;
    const speed = bike.config.speed * speedMul;

    const rushActive = this.events.isRushGreenActive(trafficLight);
    if (rushActive && (bike.state === 'queuing' || bike.state === 'waiting_surge')) {
      bike.x = bike.baseX;
      bike.state = 'surging';
      bike.warnTag?.setText('抢绿灯!').setVisible(true);
    }

    if (bike.state === 'queuing') {
      bike.y += bike.direction * speed * 0.85 * dtSec;
      const reached =
        (bike.direction === 1 && bike.y >= bike.stopY) ||
        (bike.direction === -1 && bike.y <= bike.stopY);
      if (reached) {
        bike.y = bike.stopY;
        bike.state = 'waiting_surge';
      }
      return;
    }

    if (bike.state === 'waiting_surge') {
      bike.wobblePhase += dtSec * 24;
      bike.x = bike.baseX + Math.sin(bike.wobblePhase) * beh.wobbleAmplitude;
      if (bike.warnTag) {
        bike.warnTag.setVisible(Math.floor(bike.wobblePhase / 3) % 2 === 0);
      }
      if (trafficLight.phase === 'pedestrian_green') {
        bike.surgeCountdown -= dtSec;
        if (bike.surgeCountdown <= 0) {
          bike.x = bike.baseX;
          bike.state = 'surging';
          if (bike.warnTag) {
            bike.warnTag.setText('冲!').setVisible(true);
          }
        }
      } else if (trafficLight.phase === 'warning') {
        bike.x = bike.baseX;
        bike.state = 'surging';
      }
      return;
    }

    bike.vy = bike.direction * speed;
    bike.y += bike.vy * dtSec;
  }

  private updateBrakeStopBike(
    bike: BikeEntity,
    dtSec: number,
    speedMul: number,
  ): void {
    const beh = bike.config.behavior as BrakeStopBikeBehavior;
    const baseSpeed = bike.config.speed * speedMul;
    const setBrakeLight = (on: boolean, pulse = false) => {
      bike.brakeLightVisual?.setVisible(on);
      bike.brakeGlowVisual?.setVisible(on);
      if (on && bike.brakeGlowVisual) {
        const s = pulse ? 1.0 + Math.abs(Math.sin(this.scene.time.now * 0.025)) * 0.45 : 1.15;
        bike.brakeGlowVisual.setScale(s);
      }
    };

    if (bike.state === 'driving') {
      setBrakeLight(false);
      bike.vx = bike.direction * baseSpeed;
      bike.x += bike.vx * dtSec;

      if (!bike.hasBrakeStopped) {
        bike.brakeDelayTimer -= dtSec;
        if (bike.brakeDelayTimer <= 0) {
          bike.state = 'brake_warn';
          bike.brakeStateTimer = beh.brakeWarnSec;
          bike.warnTag?.setText('刹车灯亮!').setVisible(true);
        }
      }
      return;
    }

    if (bike.state === 'brake_warn') {
      // Brake light turns on 0.5s BEFORE full stop
      setBrakeLight(true, true);
      bike.vx = bike.direction * baseSpeed;
      bike.x += bike.vx * dtSec;
      bike.brakeStateTimer -= dtSec;
      if (bike.brakeStateTimer <= 0) {
        bike.state = 'brake_stopped';
        bike.brakeStateTimer = beh.stopDurationSec;
        bike.vx = 0;
        bike.warnTag?.setText('急停!').setVisible(true);
        if (Math.random() < 0.45 && this.globalBubbleCooldown <= 0) {
          const line = getRiderLine('brake_stop', false, this.routeId);
          if (line) this.attachSpeechBubble(bike, line, false);
        }
      }
      return;
    }

    if (bike.state === 'brake_stopped') {
      setBrakeLight(true, false);
      bike.vx = 0;
      bike.brakeStateTimer -= dtSec;
      if (bike.brakeStateTimer <= 0) {
        bike.state = 'brake_burst';
        bike.hasBrakeStopped = true;
        setBrakeLight(false);
        bike.warnTag?.setText('猛冲!').setVisible(true);
        playSfx(this.scene, bike.config.sfx, { volume: 0.42 });
      }
      return;
    }

    // brake_burst: zooms out at burstSpeed (380 px/s)
    setBrakeLight(false);
    bike.vx = bike.direction * beh.burstSpeed * speedMul;
    bike.x += bike.vx * dtSec;
  }

  private updateDeliveryBike(
    bike: BikeEntity,
    dtSec: number,
    speedMul: number,
    playerX: number,
    playerY: number,
  ): void {
    const beh = bike.config.behavior as DeliveryBikeBehavior;
    const speed = bike.config.speed * speedMul;

    // Update red countdown timer during delivery_rush
    if (bike.countdownTag) {
      if (this.events.isDeliveryRush()) {
        bike.deliveryCountdownSec = Math.max(0, bike.deliveryCountdownSec - dtSec * 4);
        const mins = Math.floor(bike.deliveryCountdownSec / 60);
        const secs = Math.floor(bike.deliveryCountdownSec % 60);
        bike.countdownTag
          .setText(`剩 ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}!`)
          .setVisible(true);
      } else {
        bike.countdownTag.setVisible(false);
      }
    }

    if (bike.state === 'uturn_pause') {
      bike.telegraphTimer -= dtSec;
      bike.x += bike.direction * speed * 0.25 * dtSec;
      if (bike.telegraphTimer <= 0) {
        this.flipEntityDirection(bike);
        bike.state = 'driving';
        bike.hasSwerved = true;
        bike.warnTag?.setVisible(false);
      }
      return;
    }

    bike.vx = bike.direction * speed;
    bike.x += bike.vx * dtSec;

    if (bike.state === 'driving' && !bike.hasSwerved) {
      bike.popupTimer -= dtSec;
      const aheadOfPlayer =
        bike.direction === -1 ? bike.x > playerX + 90 : bike.x < playerX - 90;
      if (bike.popupTimer <= 0 && aheadOfPlayer) {
        playSfx(this.scene, bike.config.sfx, { volume: 0.45 });

        if (Math.random() < 0.4 && this.globalBubbleCooldown <= 0) {
          const line = getRiderLine('delivery', false, this.routeId);
          if (line) this.attachSpeechBubble(bike, line, false);
        }

        if (bike.willUTurn) {
          bike.state = 'uturn_pause';
          bike.telegraphTimer = beh.telegraphSec;
          bike.warnTag?.setText(`${beh.popupText} ↩ 掉头`).setVisible(true);
          return;
        }

        const bounds = this.world.getPlayableBoundsAtX(bike.x);
        const construction = this.events.getConstructionBandAtX(bike.x);
        const openTop = construction ? construction.openTop : bounds.top;
        const openBottom = construction ? construction.openBottom : bounds.bottom;
        const hb = this.getHitbox(bike);
        const minY =
          bike.config.hitboxBottomAligned && bike.bodyImage
            ? openTop + hb.height + 6 - bike.visualHeight / 2
            : openTop + bike.visualHeight / 2 + 10;
        const maxY = openBottom - bike.visualHeight / 2 - 10;

        let dir: 1 | -1;
        if (Math.abs(playerY - bike.y) > 26) {
          dir = playerY > bike.y ? 1 : -1;
        } else {
          dir = bike.y - minY > maxY - bike.y ? -1 : 1;
        }
        const tentative = bike.y + dir * beh.swerveDistance;
        if (tentative < minY || tentative > maxY) {
          dir = (dir * -1) as 1 | -1;
        }

        bike.swerveDir = dir;
        bike.swerveStartY = bike.y;
        bike.swerveTargetY = Phaser.Math.Clamp(
          bike.y + dir * beh.swerveDistance,
          minY,
          maxY,
        );
        bike.state = 'telegraph';
        bike.telegraphTimer = beh.telegraphSec;
        const arrow = dir === -1 ? '↑' : '↓';
        bike.warnTag?.setText(`${beh.popupText} ${arrow}`).setVisible(true);
      }
      return;
    }

    if (bike.state === 'telegraph') {
      bike.telegraphTimer -= dtSec;
      if (bike.telegraphTimer <= 0) {
        bike.state = 'swerving';
        bike.swerveElapsed = 0;
        bike.swerveStartY = bike.y;
      }
      return;
    }

    if (bike.state === 'swerving') {
      bike.swerveElapsed += dtSec * speedMul;
      const t = Phaser.Math.Clamp(bike.swerveElapsed / beh.swerveDurationSec, 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      bike.y = Phaser.Math.Linear(bike.swerveStartY, bike.swerveTargetY, eased);
      if (t >= 1) {
        bike.state = 'driving';
        bike.hasSwerved = true;
        bike.warnTag?.setVisible(false);
      }
    }
  }

  private updateCargoBike(
    bike: BikeEntity,
    dtSec: number,
    speedMul: number,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
  ): void {
    const beh = bike.config.behavior as CargoBikeBehavior;
    const speed = bike.config.speed * speedMul;
    bike.vx = bike.direction * speed;
    bike.x += bike.vx * dtSec;

    // Swaying cargo warning animation
    bike.cargoWobblePhase += dtSec * beh.wobbleSpeed;
    const wobbleOffset = Math.sin(bike.cargoWobblePhase) * beh.wobbleAmplitude;
    if (bike.cargoVisual) {
      bike.cargoVisual.setY(wobbleOffset);
      bike.cargoVisual.setAngle(Math.sin(bike.cargoWobblePhase) * 6);
    } else if (bike.bodyImage) {
      bike.bodyImage.setAngle(Math.sin(bike.cargoWobblePhase) * 4);
    }

    // Drop cargo onto the road as a static obstacle!
    if (bike.cargoDroppedCount < beh.maxDropsPerBike) {
      bike.cargoDropTimer -= dtSec;
      const onScreen = bike.x > camLeft + 90 && bike.x < camRight - 90;
      const safeFromPlayer =
        Math.hypot(bike.x - playerX, bike.y - playerY) >= beh.dropSafeDistanceFromPlayer;
      if (bike.cargoDropTimer <= 0 && onScreen && safeFromPlayer) {
        const dropX = bike.x - bike.direction * (bike.visualWidth * 0.45);
        const dropY = bike.y + this.trafficRng.between(-16, 16);
        const dropped = this.world.spawnDroppedCargo(
          dropX,
          dropY,
          bike.segmentId,
          `掉:${bike.cargoType}`,
        );
        if (dropped) {
          bike.cargoDroppedCount += 1;
          const line = getRiderLine('cargo', false, this.routeId);
          if (line) this.attachSpeechBubble(bike, line, true);
        } else {
          // Retry shortly if spot was blocked
          bike.cargoDropTimer = 0.6;
        }
      }
    }
  }

  private updateDjBike(
    bike: BikeEntity,
    dtSec: number,
    speedMul: number,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
  ): void {
    const beh = bike.config.behavior as DjBikeBehavior;
    const speed = bike.config.speed * speedMul;
    bike.vx = bike.direction * speed;
    bike.x += bike.vx * dtSec;

    // Proximity audio volume attenuation ("音乐由远到近，是唯一预警")
    const dist = Math.hypot(bike.x - playerX, bike.y - playerY);
    const proximity = Phaser.Math.Clamp(1 - dist / beh.maxAudioRangePx, 0, 1);
    if (bike.loopSound) {
      bike.loopSound.setVolume(Math.pow(proximity, 1.8) * 0.5);
    }

    // Visual sound-wave & music notes scaling up with proximity (NO arrow icon!)
    bike.djWaveTimer -= dtSec;
    if (bike.djWaveTimer <= 0) {
      bike.djWaveTimer = beh.waveIntervalSec * (1.2 - proximity * 0.5);
      const isOffRight = bike.x > camRight;
      const isOffLeft = bike.x < camLeft;
      const emitX = isOffRight ? camRight - 14 : isOffLeft ? camLeft + 14 : bike.x;
      const emitY = bike.y;
      const waveRadius = 12 + proximity * 26;

      const wave = this.scene.add
        .circle(emitX, emitY, waveRadius * 0.45, 0x06b6d4, 0.14 + proximity * 0.18)
        .setStrokeStyle(2, 0x22d3ee, 0.45 + proximity * 0.5)
        .setDepth(42);
      this.scene.tweens.add({
        targets: wave,
        scaleX: 2.3,
        scaleY: 2.3,
        alpha: 0,
        duration: 380,
        onComplete: () => wave.destroy(),
      });

      const sym =
        beh.musicSymbols[Math.floor(Math.random() * beh.musicSymbols.length)] ?? '♪';
      const fontSize = `${Math.round(13 + proximity * 14)}px`;
      const note = addText(this.scene, emitX + Phaser.Math.Between(-8, 8), emitY - 8, sym, {
        fontSize,
        color: '#67e8f9',
        stroke: '#083344',
        strokeThickness: 3,
      })
        .setOrigin(0.5)
        .setDepth(43);
      this.scene.tweens.add({
        targets: note,
        x: emitX + bike.direction * (22 + proximity * 24),
        y: emitY - 26 - proximity * 18,
        alpha: 0,
        duration: 460,
        onComplete: () => note.destroy(),
      });
    }
  }

  private updateRaincoatCape(bike: BikeEntity, dtSec: number): void {
    const beh = bike.config.behavior as RaincoatBikeBehavior;
    bike.capeTimer = (bike.capeTimer + dtSec) % beh.billowCycleSec;

    const warnStart = beh.billowCycleSec - beh.billowActiveSec - beh.billowWarnSec;
    const activeStart = beh.billowCycleSec - beh.billowActiveSec;

    let targetScaleX = 1;
    let targetScaleY = 1;
    let capeAlpha = 0.25;
    let capeColor = 0x2dd4bf;
    let glowAlpha = 0;

    if (bike.capeTimer >= activeStart) {
      // Cape fully billowed wide!
      const isHorizontal = bike.axis === 'horizontal';
      targetScaleX = isHorizontal ? beh.expandedScaleX : beh.expandedScaleY;
      targetScaleY = isHorizontal ? beh.expandedScaleY : beh.expandedScaleX;
      capeAlpha = 0.52;
      capeColor = 0x14b8a6;
      glowAlpha = 0.85;
    } else if (bike.capeTimer >= warnStart) {
      // Fluttering wind warning right before expanding
      const flutter = Math.sin(bike.capeTimer * 40) * 0.08;
      targetScaleX = 1.08 + flutter;
      targetScaleY = 1.12 - flutter;
      capeAlpha = 0.45;
      capeColor = 0xfef08a;
      glowAlpha = 0.75 + 0.25 * Math.sin(bike.capeTimer * 26);
    }

    bike.dynamicScaleX = Phaser.Math.Linear(bike.dynamicScaleX, targetScaleX, Math.min(1, dtSec * 12));
    bike.dynamicScaleY = Phaser.Math.Linear(bike.dynamicScaleY, targetScaleY, Math.min(1, dtSec * 12));

    if (bike.capeVisual instanceof Phaser.GameObjects.Rectangle) {
      bike.capeVisual.setScale(bike.dynamicScaleX, bike.dynamicScaleY);
      bike.capeVisual.setFillStyle(capeColor, capeAlpha);
    }
    if (bike.bodyImage) {
      const baseScaleX = bike.visualWidth / bike.bodyImage.width;
      const baseScaleY = bike.visualHeight / bike.bodyImage.height;
      bike.bodyImage.setScale(
        baseScaleX * (1 + (bike.dynamicScaleX - 1) * 0.65),
        baseScaleY * (1 + (bike.dynamicScaleY - 1) * 0.65),
      );
      if (bike.capeVisual instanceof Phaser.GameObjects.Image) {
        // Same picture, a few pixels bigger all round, filled with one colour
        const body = bike.bodyImage;
        bike.capeVisual
          .setTexture(body.texture.key)
          .setFlipX(body.flipX)
          .setDisplaySize(body.displayWidth + 10, body.displayHeight + 10)
          .setTint(capeColor === 0xfef08a ? 0xfacc15 : 0x2dd4bf)
          .setAlpha(glowAlpha);
      }
    }
  }

  public getHitbox(bike: BikeEntity): Phaser.Geom.Rectangle {
    const ratio = this.tuning.hitbox.ratio;
    const w =
      bike.visualWidth *
      ratio *
      bike.config.hitboxScale[0] *
      bike.dynamicScaleX;
    const h =
      bike.visualHeight *
      ratio *
      bike.config.hitboxScale[1] *
      bike.dynamicScaleY;
    const offsetX =
      (bike.config.hitboxOffsetX ?? 0) *
      (bike.orientation === 'right' ? -1 : 1) *
      bike.dynamicScaleX;
    if (bike.config.hitboxBottomAligned && bike.bodyImage) {
      const footY = bike.y + (bike.visualHeight * bike.dynamicScaleY) / 2;
      return new Phaser.Geom.Rectangle(bike.x + offsetX - w / 2, footY - h, w, h);
    }
    return new Phaser.Geom.Rectangle(bike.x + offsetX - w / 2, bike.y - h / 2, w, h);
  }

  public applyShoutSlow(originX: number, originY: number): number {
    const radius = this.tuning.shout.radius;
    const radiusSq = radius * radius;
    let affected = 0;

    for (const bike of this.bikes) {
      if (bike.state === 'pre_warn') continue;
      const rect = this.getHitbox(bike);
      const nearestX = Phaser.Math.Clamp(originX, rect.left, rect.right);
      const nearestY = Phaser.Math.Clamp(originY, rect.top, rect.bottom);
      const dx = originX - nearestX;
      const dy = originY - nearestY;

      if (dx * dx + dy * dy <= radiusSq) {
        bike.slowTimer = this.tuning.shout.slowDurationSec;
        bike.slowTag.setVisible(true);
        if (bike.bodyRect) {
          bike.bodyRect.setStrokeStyle(3, 0xfef08a);
        }
        affected += 1;
      }
    }
    return affected;
  }

  private getVisibleLanes(
    camLeft: number,
    camRight: number,
    segmentId: number,
  ): LaneInfo[] {
    const minX = camLeft - this.tuning.spawning.cameraLaneBufferLeft;
    const maxX = camRight + this.tuning.spawning.cameraLaneBufferRight;
    return this.world.lanes.filter(
      (lane) =>
        lane.segmentId === segmentId &&
        lane.centerX >= minX &&
        lane.centerX <= maxX,
    );
  }

  private hasLaneSpaceAtSpawn(lane: LaneInfo, spawnY: number): boolean {
    const minGap = this.tuning.spawning.minSameLaneGap;
    for (const bike of this.bikes) {
      if (bike.laneIndex === lane.index && Math.abs(bike.y - spawnY) < minGap) {
        return false;
      }
    }
    return true;
  }

  private destroyBike(bike: BikeEntity): void {
    this.destroyBikeOverlays(bike);
    bike.container.destroy();
  }

  private destroyBikeOverlays(bike: BikeEntity): void {
    stopAndDestroySound(bike.loopSound);
    bike.loopSound = null;
    bike.slowTag.destroy();
    bike.warnTag?.destroy();
    bike.countdownTag?.destroy();
    bike.speechBubble?.destroy();
    bike.edgeWarnContainer?.destroy();
    bike.pathLine?.destroy();
  }

  public resetForSegmentJump(): void {
    for (const bike of this.bikes) {
      this.destroyBike(bike);
    }
    this.bikes.length = 0;
    this.enteredSegments.clear();
    this.introQueue.length = 0;
    this.introHoldTimer = 0;
    this.spawnTimerMs = 500;
    this.bossFightActive = false;
  }

  public destroyAll(): void {
    for (const bike of this.bikes) {
      this.destroyBike(bike);
    }
    this.bikes.length = 0;
  }
}
