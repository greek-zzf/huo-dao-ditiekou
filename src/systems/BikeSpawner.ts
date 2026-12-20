import Phaser from 'phaser';
import type {
  BikeConfig,
  BikeId,
  BossBikeBehavior,
  CargoBikeBehavior,
  DeliveryBikeBehavior,
  DjBikeBehavior,
  LaneInfo,
  NormalBikeBehavior,
  PassengerBikeBehavior,
  RaincoatBikeBehavior,
  RedLightBikeBehavior,
  RouteBossConfig,
  SegmentRuntime,
  SidewalkBikeBehavior,
  TuningConfig,
  WrongWayBikeBehavior,
} from '../types';
import { depthFromFootY, hexToNumber } from '../types';
import {
  hasTexture,
  playSfx,
  startLoopSfx,
  stopAndDestroySound,
} from './AssetManager';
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
  | 'checkpoint_pause'
  | 'boss_intro'
  | 'boss_telegraph'
  | 'boss_dash'
  | 'boss_recover'
  | 'boss_exit';

export interface BikeEntity {
  config: BikeConfig;
  container: Phaser.GameObjects.Container;
  visualRoot: Phaser.GameObjects.Container;
  bodyRect?: Phaser.GameObjects.Rectangle;
  bodyImage?: Phaser.GameObjects.Image;
  slowTag: Phaser.GameObjects.Text;
  warnTag?: Phaser.GameObjects.Text;
  countdownTag?: Phaser.GameObjects.Text;
  edgeWarnContainer?: Phaser.GameObjects.Container;
  cargoVisual?: Phaser.GameObjects.Container;
  capeVisual?: Phaser.GameObjects.Rectangle;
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
  // Boss
  bossRound: number;
  bossMaxRounds: number;
  bossStateTimer: number;
  bossSweepY: number;
}

export interface SpawnerCallbacks {
  onBikeDebut: (cfg: BikeConfig) => void;
  onBossRoundChange: (round: number, total: number, phase: 'intro' | 'telegraph' | 'dash' | 'done') => void;
  onBossDefeated: () => void;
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
  private readonly bossConfig: RouteBossConfig;
  private trafficRng: Rng;
  private readonly enteredSegments = new Set<number>();

  private readonly introducedBikes = new Set<BikeId>();
  private readonly introQueue: BikeId[] = [];
  private introHoldTimer = 0;

  private spawnTimerMs = 800;
  private deliveryRushTimerMs = 900;
  private lastRedLightCycle = -1;
  private globalBubbleCooldown = 0;

  // Boss state
  private bossTriggered = false;
  private bossDefeated = false;
  private bossDashGraphics: Phaser.GameObjects.Graphics;
  private bossDashLabel?: Phaser.GameObjects.Text;

  constructor(
    scene: Phaser.Scene,
    tuning: TuningConfig,
    bikeConfigs: BikeConfig[],
    world: WorldBuilder,
    events: EventManager,
    callbacks: SpawnerCallbacks,
    baseRng: Rng = Rng.unseeded(),
    bossConfig: RouteBossConfig = { id: 'boss', name: '电鸡之王' },
  ) {
    this.scene = scene;
    this.tuning = tuning;
    this.world = world;
    this.events = events;
    this.callbacks = callbacks;
    this.baseRng = baseRng;
    this.bossConfig = bossConfig;
    this.trafficRng = baseRng.fork('traffic:init');

    const map = {} as Record<BikeId, BikeConfig>;
    for (const cfg of bikeConfigs) {
      map[cfg.id] = cfg;
    }
    this.bikeMap = map;

    this.bossDashGraphics = this.scene.add.graphics().setDepth(86);
  }

  public onEnterSegment(seg: SegmentRuntime): void {
    if (!this.enteredSegments.has(seg.id)) {
      this.enteredSegments.add(seg.id);
      this.trafficRng = this.baseRng.fork(`traffic:seg-${seg.id}`);
      if (seg.id > 1) {
        this.spawnTimerMs = 500;
        this.deliveryRushTimerMs = 900;
      }
    }
    // Queue any newly introduced bikes for solo debut (except Boss, which has its own arena trigger)
    for (const bikeId of seg.newBikes) {
      if (bikeId === this.bossConfig.id || bikeId === 'boss') continue;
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
      if (bike.config.id === 'boss') continue;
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
        const tag = this.scene.add
          .text(bike.x, bike.y + bike.warnOffsetY, '查车！掉头!', {
            fontSize: '12px',
            fontStyle: 'bold',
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
    const line = getRiderLine(bike.config.id);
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

    // 1. Boss trigger in Segment 5
    if (
      currentSeg.mechanicType === 'subway_boss' &&
      !this.bossTriggered &&
      playerX >= this.world.bossTriggerX
    ) {
      this.bossTriggered = true;
      this.spawnBoss(currentSeg, playerY);
    }

    // 2. First-appearance solo introduction queue
    if (this.introHoldTimer > 0) {
      this.introHoldTimer = Math.max(0, this.introHoldTimer - dtSec);
    }

    const inBossFight = this.bossTriggered && !this.bossDefeated;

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
    }

    // 4. Update all active bikes
    const cullMargin = this.tuning.spawning.offscreenCullMargin;
    for (let i = this.bikes.length - 1; i >= 0; i--) {
      const bike = this.bikes[i];
      this.updateBikeEntity(
        bike,
        dtSec,
        trafficLight,
        camLeft,
        camRight,
        playerX,
        playerY,
        currentSeg,
      );

      bike.container
        .setPosition(bike.x, bike.y)
        .setDepth(depthFromFootY(bike.y + (bike.visualHeight * bike.dynamicScaleY) / 2));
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
        bike.config.id !== 'boss' &&
        bike.state !== 'pre_warn' &&
        Math.hypot(bike.x - playerX, bike.y - playerY) < 170
      ) {
        bike.passedPlayerCheck = true;
        if (
          this.globalBubbleCooldown <= 0 &&
          Math.random() < this.tuning.dialogue.riderPassBubbleChance
        ) {
          const line = getRiderLine(bike.config.id);
          if (line) {
            this.attachSpeechBubble(bike, line, false);
          }
        }
      }

      // Cull bikes offscreen (never cull Boss until boss_exit finishes, nor pre-warning bikes)
      if (bike.config.id === 'boss') {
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
    // During rainstorm, replace all non-boss spawns with raincoat bikes!
    if (this.events.isRainstorm()) {
      const rainCfg = this.bikeMap.raincoat;
      if (seg.mechanicType === 'crosswalk' && this.trafficRng.next() < 0.55) {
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
      const warnTag = this.scene.add
        .text(lane.centerX, spawnY + warnY, '蓄势!', {
          fontSize: '12px',
          fontStyle: 'bold',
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
            : '后方来车!';
      entity.edgeWarnContainer = this.createEdgeWarningBadge(
        dir,
        spawnY,
        label,
        isRed ? 0xdc2626 : 0xf59e0b,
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
      const warnTag = this.scene.add
        .text(spawnX, spawnY + entity.warnOffsetY, beh.popupText, {
          fontSize: '13px',
          fontStyle: 'bold',
          color: '#1e1b4b',
          backgroundColor: '#fde047',
          padding: { x: 6, y: 2 },
        })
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
      const cdTag = this.scene.add
        .text(spawnX, spawnY - cfg.height / 2 - 40, '', {
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#ffffff',
          backgroundColor: '#dc2626',
          padding: { x: 5, y: 1 },
        })
        .setOrigin(0.5)
        .setDepth(90)
        .setVisible(this.events.isDeliveryRush());
      entity.countdownTag = cdTag;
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

  private spawnBoss(seg: SegmentRuntime, playerY: number): void {
    const cfg = this.bikeMap[this.bossConfig.id] ?? this.bikeMap.boss;
    const beh = cfg.behavior as BossBikeBehavior;
    const hbH = cfg.hitboxBottomAligned
      ? cfg.height * this.tuning.hitbox.ratio * cfg.hitboxScale[1]
      : cfg.height;
    const minBossY = cfg.hitboxBottomAligned
      ? seg.playableTop + hbH + 8 - cfg.height / 2
      : seg.playableTop + cfg.height / 2 + 12;
    const maxBossY = seg.playableBottom - cfg.height / 2 - 8;
    const midY = Phaser.Math.Clamp(playerY, minBossY, Math.max(minBossY + 4, maxBossY));
    const spawnX = this.world.bossArenaRightX + cfg.width / 2 + 90;

    const entity = this.createEntity(
      cfg,
      spawnX,
      midY,
      'horizontal',
      'left',
      cfg.width,
      cfg.height,
      -1,
      -1,
      seg.id,
      'boss_intro',
    );
    entity.bossRound = 0;
    entity.bossMaxRounds = beh.rounds;
    entity.bossStateTimer = beh.introHoldSec;
    entity.bossSweepY = midY;

    const bossLine = getRiderLine('boss');
    if (bossLine) {
      this.attachSpeechBubble(entity, bossLine, true);
    }
    playSfx(this.scene, cfg.sfx, { volume: 0.75 });
    this.callbacks.onBossRoundChange(0, beh.rounds, 'intro');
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
    const visualRoot = this.scene.add.container(0, 0);
    container.add(visualRoot);

    let bodyRect: Phaser.GameObjects.Rectangle | undefined;
    let bodyImage: Phaser.GameObjects.Image | undefined;
    let cargoVisual: Phaser.GameObjects.Container | undefined;
    let capeVisual: Phaser.GameObjects.Rectangle | undefined;
    let cargoType = '冰箱';

    if (cfg.id === 'cargo') {
      const cBeh = cfg.behavior as CargoBikeBehavior;
      cargoType = this.trafficRng.pick(cBeh.cargoTypes) ?? '冰箱';
    }

    // Raincoat billowing aura / cape layer (visible in both PNG and greybox mode)
    if (cfg.id === 'raincoat') {
      capeVisual = this.scene.add
        .rectangle(0, 0, visualWidth, visualHeight, 0x2dd4bf, 0.28)
        .setStrokeStyle(2, 0x99f6e4, 0.9);
      visualRoot.add(capeVisual);
    }

    const spriteKey = this.resolveSpriteKey(cfg, orientation);
    if (spriteKey && hasTexture(this.scene, spriteKey)) {
      const img = this.scene.add
        .image(0, 0, spriteKey)
        .setDisplaySize(visualWidth, visualHeight);
      // Oblique top-down: only horizontal right uses flipX; up/down use dedicated PNGs (no rotation, no flipY)
      if (orientation === 'right') {
        img.setFlipX(true);
      }
      visualRoot.add(img);
      bodyImage = img;
    } else {
      bodyRect = this.scene.add
        .rectangle(0, 0, visualWidth, visualHeight, hexToNumber(cfg.color))
        .setStrokeStyle(cfg.id === 'boss' ? 3 : 1.5, cfg.id === 'boss' ? 0xfde047 : 0x0f172a);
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
      if (cfg.id === 'delivery') {
        const boxX = orientation === 'left' ? visualWidth / 2 - 11 : -visualWidth / 2 + 11;
        visualRoot.add(
          this.scene.add.rectangle(boxX, 0, 16, visualHeight - 8, 0x7e22ce),
        );
        visualRoot.add(
          this.scene.add
            .text(0, 0, '急急送', { fontSize: '10px', fontStyle: 'bold', color: '#ffffff' })
            .setOrigin(0.5),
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
          this.scene.add
            .text(0, 1, pBeh.passengerLabel, {
              fontSize: '10px',
              fontStyle: 'bold',
              color: '#ffffff',
              stroke: '#0f172a',
              strokeThickness: 2,
            })
            .setOrigin(0.5),
        );
      } else if (cfg.id === 'cargo') {
        cargoVisual = this.scene.add.container(0, 0);
        const crate = this.scene.add
          .rectangle(4, 0, visualWidth - 22, visualHeight - 12, 0xfef3c7, 0.94)
          .setStrokeStyle(2, 0x92400e);
        const label = this.scene.add
          .text(4, 0, `晃!\n${cargoType}`, {
            fontSize: '13px',
            fontStyle: 'bold',
            color: '#78350f',
            align: 'center',
          })
          .setOrigin(0.5);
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
          this.scene.add
            .text(2, 0, 'DJ ♪', { fontSize: '11px', fontStyle: 'bold', color: '#083344' })
            .setOrigin(0.5),
        );
      } else if (cfg.id === 'raincoat') {
        visualRoot.add(
          this.scene.add
            .text(0, 0, '雨衣披风', {
              fontSize: '10px',
              fontStyle: 'bold',
              color: '#042f2e',
            })
            .setOrigin(0.5),
        );
      } else if (cfg.id === 'boss') {
        // Fridge + 3 kids + dog + phone visual callout
        visualRoot.add(
          this.scene.add
            .rectangle(26, 0, 62, visualHeight - 20, 0xe2e8f0)
            .setStrokeStyle(2, 0x1e293b),
        );
        visualRoot.add(
          this.scene.add
            .text(0, 0, '电鸡之王\n冰箱·3娃·1狗·打电话', {
              fontSize: '13px',
              fontStyle: 'bold',
              color: '#fef08a',
              stroke: '#0f172a',
              strokeThickness: 4,
              align: 'center',
            })
            .setOrigin(0.5),
        );
      }
    }

    const slowTag = this.scene.add
      .text(x, y - visualHeight / 2 - 14, '减速!', {
        fontSize: '13px',
        fontStyle: 'bold',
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
      visualRoot,
      bodyRect,
      bodyImage,
      slowTag,
      cargoVisual,
      capeVisual,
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
      cargoType,
      cargoWobblePhase: this.trafficRng.next() * Phaser.Math.TAU,
      cargoDropTimer: 2,
      cargoDroppedCount: 0,
      djWaveTimer: 0,
      capeTimer: this.trafficRng.next() * 1.4,
      checkpointPauseTimer: 0,
      checkpointSpeedMul: 1,
      bossRound: 0,
      bossMaxRounds: 3,
      bossStateTimer: 0,
      bossSweepY: y,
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
    const txt = this.scene.add
      .text(0, 0, textStr, {
        fontSize: '13px',
        fontStyle: 'bold',
        color: '#ffffff',
      })
      .setOrigin(0.5);
    c.add([bg, txt]);
    return c;
  }

  private syncBikeOverlays(bike: BikeEntity): void {
    const topY = bike.y - (bike.visualHeight * bike.dynamicScaleY) / 2;
    bike.slowTag.setPosition(bike.x, topY - 14);
    if (bike.warnTag) {
      const wy = Math.max(96, bike.y + bike.warnOffsetY);
      bike.warnTag.setPosition(bike.x, wy);
    }
    if (bike.countdownTag) {
      const cy = Math.max(96, topY - 40);
      bike.countdownTag.setPosition(bike.x, cy);
    }
  }

  public getBubbleAvoidRects(
    camLeft: number,
    playerX: number,
    playerY: number,
    excludeBike?: BikeEntity,
  ): BubbleAvoidRect[] {
    const rects: BubbleAvoidRect[] = [];

    // 1. Boss dash warning band & label
    if (this.bossDashLabel?.visible) {
      const b = this.bossDashLabel.getBounds();
      rects.push({ x: b.x, y: b.y, w: b.width, h: b.height });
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
      maxCharsPerLine: bike.config.id === 'boss' ? 14 : 12,
      bgColor: bike.config.id === 'boss' ? 0xfef08a : 0xffffff,
      strokeColor: bike.config.id === 'boss' ? 0x991b1b : 0x0f172a,
      textColor: '#0f172a',
      fontSize: bike.config.id === 'boss' ? '14px' : '12px',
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
    currentSeg: SegmentRuntime,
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

    const speedMul =
      (bike.slowTimer > 0 ? this.tuning.shout.slowSpeedMultiplier : 1) *
      bike.checkpointSpeedMul;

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

    if (id === 'boss') {
      this.updateBossBike(bike, dtSec, speedMul, playerY, currentSeg);
      return;
    }

    if (id === 'raincoat') {
      this.updateRaincoatCape(bike, dtSec);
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

    if (obeys && trafficLight.isVehicleRed() && !this.events.isCheckpoint()) {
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
          const line = getRiderLine('delivery');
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
          const line = getRiderLine('cargo');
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
      const note = this.scene.add
        .text(emitX + Phaser.Math.Between(-8, 8), emitY - 8, sym, {
          fontSize,
          fontStyle: 'bold',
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

    if (bike.capeTimer >= activeStart) {
      // Cape fully billowed wide!
      const isHorizontal = bike.axis === 'horizontal';
      targetScaleX = isHorizontal ? beh.expandedScaleX : beh.expandedScaleY;
      targetScaleY = isHorizontal ? beh.expandedScaleY : beh.expandedScaleX;
      capeAlpha = 0.52;
      capeColor = 0x14b8a6;
    } else if (bike.capeTimer >= warnStart) {
      // Fluttering wind warning right before expanding
      const flutter = Math.sin(bike.capeTimer * 40) * 0.08;
      targetScaleX = 1.08 + flutter;
      targetScaleY = 1.12 - flutter;
      capeAlpha = 0.45;
      capeColor = 0xfef08a;
    }

    bike.dynamicScaleX = Phaser.Math.Linear(bike.dynamicScaleX, targetScaleX, Math.min(1, dtSec * 12));
    bike.dynamicScaleY = Phaser.Math.Linear(bike.dynamicScaleY, targetScaleY, Math.min(1, dtSec * 12));

    if (bike.capeVisual) {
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
    }
  }

  private updateBossBike(
    bike: BikeEntity,
    dtSec: number,
    speedMul: number,
    playerY: number,
    seg: SegmentRuntime,
  ): void {
    const beh = bike.config.behavior as BossBikeBehavior;
    const arenaLeft = this.world.bossArenaLeftX;
    const arenaRight = this.world.bossArenaRightX;

    if (bike.state === 'boss_intro') {
      const targetX = arenaRight - bike.visualWidth / 2 - 20;
      bike.x = Phaser.Math.Linear(bike.x, targetX, Math.min(1, dtSec * 5));
      bike.bossStateTimer -= dtSec;
      if (bike.bossStateTimer <= 0) {
        this.startNextBossRound(bike, playerY, seg);
      }
      return;
    }

    if (bike.state === 'boss_telegraph') {
      bike.bossStateTimer -= dtSec;
      // Lock Boss visibly inside arena edge vibrating along sweepY
      const edgeX =
        bike.direction === -1
          ? arenaRight - bike.visualWidth * 0.48
          : arenaLeft + bike.visualWidth * 0.48;
      bike.x = edgeX + Math.sin(this.scene.time.now * 0.05) * 4;
      bike.y = Phaser.Math.Linear(bike.y, bike.bossSweepY, Math.min(1, dtSec * 10));

      const hb = this.getHitbox(bike);
      this.drawBossDashLine(
        arenaLeft,
        arenaRight,
        hb.centerY,
        Math.max(hb.height, bike.visualHeight * 0.44),
        bike.bossRound,
        bike.bossMaxRounds,
        bike.direction,
      );

      if (bike.bossStateTimer <= 0) {
        this.clearBossDashLine();
        bike.state = 'boss_dash';
        bike.y = bike.bossSweepY;
        bike.hasHitPlayer = false;
        bike.nearMissAwarded = false;
        bike.inNearMissZone = false;
        const roundSpeed =
          beh.dashSpeedBase + (bike.bossRound - 1) * beh.dashSpeedStepAdd;
        bike.vx = bike.direction * roundSpeed;
        playSfx(this.scene, bike.config.sfx, { volume: 0.8 });
        this.callbacks.onBossRoundChange(bike.bossRound, bike.bossMaxRounds, 'dash');
      }
      return;
    }

    if (bike.state === 'boss_dash') {
      const roundSpeed =
        (beh.dashSpeedBase + (bike.bossRound - 1) * beh.dashSpeedStepAdd) * speedMul;
      bike.vx = bike.direction * roundSpeed;
      bike.x += bike.vx * dtSec;

      const finishedSweep =
        (bike.direction === -1 && bike.x < arenaLeft - bike.visualWidth * 0.55) ||
        (bike.direction === 1 && bike.x > arenaRight + bike.visualWidth * 0.55);
      if (finishedSweep) {
        if (bike.bossRound >= bike.bossMaxRounds) {
          // Survived all 3 rounds!
          bike.state = 'boss_exit';
          this.bossDefeated = true;
          this.clearBossDashLine();
          this.callbacks.onBossRoundChange(bike.bossMaxRounds, bike.bossMaxRounds, 'done');
          this.callbacks.onBossDefeated();
        } else {
          bike.state = 'boss_recover';
          bike.bossStateTimer = beh.recoverySec;
        }
      }
      return;
    }

    if (bike.state === 'boss_recover') {
      bike.bossStateTimer -= dtSec;
      if (bike.bossStateTimer <= 0) {
        this.flipEntityDirection(bike);
        this.startNextBossRound(bike, playerY, seg);
      }
      return;
    }

    if (bike.state === 'boss_exit') {
      bike.x += bike.direction * 380 * dtSec;
    }
  }

  private startNextBossRound(
    bike: BikeEntity,
    playerY: number,
    seg: SegmentRuntime,
  ): void {
    const beh = bike.config.behavior as BossBikeBehavior;
    bike.bossRound += 1;
    bike.state = 'boss_telegraph';
    bike.bossStateTimer = Math.max(
      0.85,
      beh.telegraphBaseSec - (bike.bossRound - 1) * beh.telegraphStepReductionSec,
    );

    const hb = this.getHitbox(bike);
    const minY = bike.config.hitboxBottomAligned && bike.bodyImage
      ? seg.playableTop + hb.height + 8 - bike.visualHeight / 2
      : seg.playableTop + bike.visualHeight / 2 + 12;
    const maxY = Math.max(minY + 4, seg.playableBottom - bike.visualHeight / 2 - 8);
    bike.bossSweepY = Phaser.Math.Clamp(playerY, minY, maxY);

    const line = getRiderLine('boss');
    if (line) {
      this.attachSpeechBubble(bike, line, true);
    }
    this.callbacks.onBossRoundChange(bike.bossRound, bike.bossMaxRounds, 'telegraph');
  }

  private drawBossDashLine(
    leftX: number,
    rightX: number,
    y: number,
    bandH: number,
    round: number,
    maxRounds: number,
    dir: 1 | -1,
  ): void {
    const g = this.bossDashGraphics;
    g.clear();
    const pulse = 0.2 + Math.abs(Math.sin(this.scene.time.now * 0.015)) * 0.25;
    g.fillStyle(0xef4444, pulse);
    g.fillRect(leftX, y - bandH / 2, rightX - leftX, bandH);

    g.lineStyle(3, 0xfef08a, 0.95);
    for (let sx = leftX; sx < rightX; sx += 44) {
      g.lineBetween(sx, y - bandH / 2, Math.min(sx + 26, rightX), y - bandH / 2);
      g.lineBetween(sx, y + bandH / 2, Math.min(sx + 26, rightX), y + bandH / 2);
    }

    const arrow = dir === -1 ? '◀◀◀' : '▶▶▶';
    const labelStr = `${arrow} ${this.bossConfig.name}横扫预警 (${round}/${maxRounds}) ${arrow}`;
    if (!this.bossDashLabel) {
      this.bossDashLabel = this.scene.add
        .text((leftX + rightX) / 2, y, labelStr, {
          fontSize: '18px',
          fontStyle: 'bold',
          color: '#fef08a',
          backgroundColor: '#7f1d1dcc',
          padding: { x: 10, y: 4 },
        })
        .setOrigin(0.5)
        .setDepth(87);
    } else {
      this.bossDashLabel.setPosition((leftX + rightX) / 2, y).setText(labelStr).setVisible(true);
    }
  }

  private clearBossDashLine(): void {
    this.bossDashGraphics.clear();
    this.bossDashLabel?.setVisible(false);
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
    stopAndDestroySound(bike.loopSound);
    bike.loopSound = null;
    bike.slowTag.destroy();
    bike.warnTag?.destroy();
    bike.countdownTag?.destroy();
    bike.speechBubble?.destroy();
    bike.edgeWarnContainer?.destroy();
    bike.container.destroy();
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
    this.bossTriggered = false;
    this.bossDefeated = false;
    this.clearBossDashLine();
  }

  public destroyAll(): void {
    for (const bike of this.bikes) {
      this.destroyBike(bike);
    }
    this.bikes.length = 0;
    this.bossDashGraphics.destroy();
    this.bossDashLabel?.destroy();
  }
}
