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
  SegmentRuntime,
  SidewalkBikeBehavior,
  TuningConfig,
  WrongWayBikeBehavior,
} from '../types';
import { hexToNumber } from '../types';
import {
  hasTexture,
  playSfx,
  startLoopSfx,
  stopAndDestroySound,
} from './AssetManager';
import { buildSpeechBubble, getRiderLine } from './LineManager';
import type { EventManager } from './EventManager';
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
  loopSound?: Phaser.Sound.BaseSound | null;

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
  ) {
    this.scene = scene;
    this.tuning = tuning;
    this.world = world;
    this.events = events;
    this.callbacks = callbacks;

    const map = {} as Record<BikeId, BikeConfig>;
    for (const cfg of bikeConfigs) {
      map[cfg.id] = cfg;
    }
    this.bikeMap = map;

    this.bossDashGraphics = this.scene.add.graphics().setDepth(12);
  }

  public onEnterSegment(seg: SegmentRuntime): void {
    // Queue any newly introduced bikes for solo debut (except Boss, which has its own arena trigger)
    for (const bikeId of seg.newBikes) {
      if (bikeId === 'boss') continue;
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
        const tag = this.scene.add
          .text(0, -bike.visualHeight / 2 - 20, '查车！掉头!', {
            fontSize: '12px',
            fontStyle: 'bold',
            color: '#ffffff',
            backgroundColor: '#dc2626',
            padding: { x: 5, y: 2 },
          })
          .setOrigin(0.5);
        bike.container.add(tag);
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
        const factor = Phaser.Math.FloatBetween(1 - jitter, 1 + jitter);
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
            (delCfg.spawnIntervalMs / rushMul) * Phaser.Math.FloatBetween(0.7, 1.15);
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

      bike.container.setPosition(bike.x, bike.y);

      // Update speech bubble timer
      if (bike.speechTimer > 0) {
        bike.speechTimer -= dtSec;
        if (bike.speechTimer <= 0 && bike.speechBubble) {
          bike.speechBubble.destroy();
          bike.speechBubble = undefined;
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
      const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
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
      if (seg.mechanicType === 'crosswalk' && Math.random() < 0.55) {
        this.trySpawnVerticalCrosswalkBike(rainCfg, camLeft, camRight, seg);
      } else {
        this.spawnHorizontalBike(rainCfg, seg, camLeft, camRight, playerY);
      }
      return;
    }

    // Weighted random pick from segment's bikePool
    const totalWeight = seg.bikePool.reduce((sum, e) => sum + e.weight, 0);
    let roll = Math.random() * totalWeight;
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
      if (Math.random() < beh.alleyCornerChance && seg.alleyCornerXs.length > 0) {
        const visibleCorners = seg.alleyCornerXs.filter(
          (cx) => cx >= camLeft + 40 && cx <= camRight + 160 && Math.abs(cx - playerX) > 90,
        );
        if (visibleCorners.length > 0) {
          const cx = visibleCorners[Math.floor(Math.random() * visibleCorners.length)];
          const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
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

  private getSpawnYRange(seg: SegmentRuntime, refX: number, halfH: number): [number, number] {
    const construction = this.events.getConstructionBandAtX(refX);
    const top = construction ? construction.openTop : seg.playableTop;
    const bottom = construction ? construction.openBottom : seg.playableBottom;
    const minY = top + halfH + 10;
    const maxY = Math.max(minY + 4, bottom - halfH - 10);
    return [minY, maxY];
  }

  private spawnAlleyNormal(
    cfg: BikeConfig,
    seg: SegmentRuntime,
    cornerX: number,
    dir: 1 | -1,
  ): void {
    const vW = cfg.height; // rotated vertical dims
    const vH = cfg.width;
    const spawnY =
      dir === 1
        ? seg.playableTop - vH / 2 - 42
        : seg.playableBottom + vH / 2 + 42;
    const orientation: BikeOrientation = dir === 1 ? 'down' : 'up';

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
    playSfx(this.scene, cfg.sfx, { volume: 0.35 });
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

    Phaser.Utils.Array.Shuffle(candidates);
    const vW = cfg.id === 'red_light' ? cfg.width : cfg.height;
    const vH = cfg.id === 'red_light' ? cfg.height : cfg.width;

    for (const lane of candidates) {
      const spawnY =
        lane.direction === 1
          ? -vH / 2 - 14
          : this.tuning.world.height + vH / 2 + 14;
      if (!this.hasLaneSpaceAtSpawn(lane, spawnY)) continue;

      const orientation: BikeOrientation = lane.direction === 1 ? 'down' : 'up';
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

    candidates.sort((a, b) => {
      const scoreA = Math.abs(a.centerX - (playerX + 260)) + Phaser.Math.Between(-160, 160);
      const scoreB = Math.abs(b.centerX - (playerX + 260)) + Phaser.Math.Between(-160, 160);
      return scoreA - scoreB;
    });

    const rateMul = Math.max(0.5, this.tuning.spawning.spawnRateMultiplier);
    const basePack =
      overrideCount ?? Phaser.Math.Between(redBeh.packMin, redBeh.packMax);
    const packCount = Math.min(
      candidates.length,
      Math.max(1, Math.round(basePack * rateMul)),
      Math.max(0, this.tuning.spawning.maxActiveBikes - this.bikes.length),
    );

    const vW = cfg.id === 'red_light' ? cfg.width : cfg.height;
    const vH = cfg.id === 'red_light' ? cfg.height : cfg.width;

    for (let i = 0; i < packCount; i++) {
      const lane = candidates[i];
      const spawnY =
        lane.direction === 1
          ? -vH / 2 - 12 - i * 14
          : this.tuning.world.height + vH / 2 + 12 + i * 14;
      const stopOffset = vH / 2 + 14;
      const stopY =
        lane.direction === 1 ? lane.stopY - stopOffset : lane.stopY + stopOffset;
      const orientation: BikeOrientation = lane.direction === 1 ? 'down' : 'up';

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
        redBeh.surgeDelaySec + Phaser.Math.Between(0, redBeh.surgeJitterMs) / 1000;
      entity.wobblePhase = Math.random() * Phaser.Math.TAU;
      entity.vy = lane.direction * cfg.speed;

      const warnY = lane.direction === 1 ? vH / 2 + 16 : -vH / 2 - 16;
      const warnTag = this.scene.add
        .text(0, warnY, '蓄势!', {
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#ffffff',
          backgroundColor: '#dc2626',
          padding: { x: 4, y: 1 },
        })
        .setOrigin(0.5);
      entity.container.add(warnTag);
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
      dir = Math.random() < 0.5 ? -1 : 1; // both directions equally
    } else if (cfg.id === 'wrong_way') {
      dir = Math.random() < 0.8 ? -1 : 1; // mostly oncoming edge-hugging
    } else if (cfg.id === 'dj' || cfg.id === 'cargo') {
      dir = Math.random() < 0.65 ? -1 : 1;
    } else {
      dir = Math.random() < 0.72 ? -1 : 1;
    }

    const [minY, maxY] = this.getSpawnYRange(
      seg,
      dir === -1 ? camRight - 80 : camLeft + 80,
      cfg.height / 2,
    );

    let spawnY: number;
    if (cfg.id === 'wrong_way') {
      const beh = cfg.behavior as WrongWayBikeBehavior;
      const hugTop = Math.random() < 0.5;
      spawnY = hugTop
        ? Phaser.Math.Clamp(minY + beh.edgeOffset * 0.4, minY, maxY)
        : Phaser.Math.Clamp(maxY - beh.edgeOffset * 0.4, minY, maxY);
    } else if (Math.random() < 0.55) {
      spawnY = Phaser.Math.Clamp(
        playerY + Phaser.Math.Between(-110, 110),
        minY,
        maxY,
      );
    } else {
      spawnY = Phaser.Math.FloatBetween(minY, maxY);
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
      playSfx(this.scene, cfg.sfx, { volume: 0.55 });
    } else if (cfg.id === 'dj') {
      entity.loopSound = startLoopSfx(this.scene, cfg.sfx, 0.06);
    } else if (cfg.id !== 'normal' && cfg.id !== 'passenger') {
      playSfx(this.scene, cfg.sfx, { volume: 0.35 });
    }

    // Delivery setup
    if (cfg.id === 'delivery') {
      const beh = cfg.behavior as DeliveryBikeBehavior;
      entity.popupTimer = Phaser.Math.FloatBetween(
        beh.popupDelayMinSec,
        beh.popupDelayMaxSec,
      );
      entity.telegraphTimer = beh.telegraphSec;
      entity.willUTurn = Math.random() < beh.uTurnChance;

      const warnTag = this.scene.add
        .text(0, -cfg.height / 2 - 20, beh.popupText, {
          fontSize: '13px',
          fontStyle: 'bold',
          color: '#1e1b4b',
          backgroundColor: '#fde047',
          padding: { x: 6, y: 2 },
        })
        .setOrigin(0.5)
        .setVisible(false);
      entity.container.add(warnTag);
      entity.warnTag = warnTag;

      // Red countdown timer above head during delivery_rush (or subtle timer normally)
      const rushCfg = this.tuning.events.delivery_rush;
      entity.deliveryCountdownSec = Phaser.Math.Between(
        rushCfg.countdownMinSec,
        rushCfg.countdownMaxSec,
      );
      const cdTag = this.scene.add
        .text(0, -cfg.height / 2 - 38, '', {
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#ffffff',
          backgroundColor: '#dc2626',
          padding: { x: 5, y: 1 },
        })
        .setOrigin(0.5)
        .setVisible(this.events.isDeliveryRush());
      entity.container.add(cdTag);
      entity.countdownTag = cdTag;
    }

    // Cargo setup
    if (cfg.id === 'cargo') {
      const beh = cfg.behavior as CargoBikeBehavior;
      entity.cargoDropTimer = Phaser.Math.FloatBetween(
        beh.dropDelayMinSec,
        beh.dropDelayMaxSec,
      );
    }

    this.bikes.push(entity);
  }

  private spawnBoss(seg: SegmentRuntime, playerY: number): void {
    const cfg = this.bikeMap.boss;
    const beh = cfg.behavior as BossBikeBehavior;
    const midY = Phaser.Math.Clamp(
      playerY,
      seg.playableTop + cfg.height / 2 + 12,
      seg.playableBottom - cfg.height / 2 - 12,
    );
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
    const container = this.scene.add.container(x, y).setDepth(cfg.id === 'boss' ? 28 : 20);
    const visualRoot = this.scene.add.container(0, 0);
    container.add(visualRoot);

    let bodyRect: Phaser.GameObjects.Rectangle | undefined;
    let bodyImage: Phaser.GameObjects.Image | undefined;
    let cargoVisual: Phaser.GameObjects.Container | undefined;
    let capeVisual: Phaser.GameObjects.Rectangle | undefined;
    let cargoType = '冰箱';

    if (cfg.id === 'cargo') {
      const cBeh = cfg.behavior as CargoBikeBehavior;
      cargoType =
        cBeh.cargoTypes[Math.floor(Math.random() * cBeh.cargoTypes.length)] ?? '冰箱';
    }

    // Raincoat billowing aura / cape layer (visible in both PNG and greybox mode)
    if (cfg.id === 'raincoat') {
      capeVisual = this.scene.add
        .rectangle(0, 0, visualWidth, visualHeight, 0x2dd4bf, 0.28)
        .setStrokeStyle(2, 0x99f6e4, 0.9);
      visualRoot.add(capeVisual);
    }

    if (hasTexture(this.scene, cfg.sprite)) {
      const img = this.scene.add.image(0, 0, cfg.sprite);
      // Apply canonical orientation transform:
      // red_light PNG faces DOWN; all other bike PNGs face LEFT
      if (cfg.id === 'red_light') {
        img.setDisplaySize(visualWidth, visualHeight);
        if (orientation === 'up') img.setFlipY(true);
      } else {
        img.setDisplaySize(cfg.width, cfg.height);
        this.applyImageOrientation(img, orientation);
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
      .text(0, -visualHeight / 2 - 14, '减速!', {
        fontSize: '13px',
        fontStyle: 'bold',
        color: '#fef08a',
        backgroundColor: '#1e293b',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(0.5)
      .setVisible(false);
    container.add(slowTag);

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
      cargoWobblePhase: Math.random() * Phaser.Math.TAU,
      cargoDropTimer: 2,
      cargoDroppedCount: 0,
      djWaveTimer: 0,
      capeTimer: Math.random() * 1.4,
      checkpointPauseTimer: 0,
      checkpointSpeedMul: 1,
      bossRound: 0,
      bossMaxRounds: 3,
      bossStateTimer: 0,
      bossSweepY: y,
    };
  }

  private applyImageOrientation(
    img: Phaser.GameObjects.Image,
    orientation: BikeOrientation,
  ): void {
    img.setAngle(0);
    img.setFlipX(false);
    img.setFlipY(false);
    if (orientation === 'right') {
      img.setFlipX(true);
    } else if (orientation === 'down') {
      img.setAngle(-90);
    } else if (orientation === 'up') {
      img.setAngle(90);
    }
  }

  private flipEntityDirection(bike: BikeEntity): void {
    bike.direction = (bike.direction * -1) as 1 | -1;
    if (bike.axis === 'horizontal') {
      bike.orientation = bike.direction === -1 ? 'left' : 'right';
    } else {
      bike.orientation = bike.direction === 1 ? 'down' : 'up';
    }

    if (bike.bodyImage) {
      if (bike.config.id === 'red_light') {
        bike.bodyImage.setFlipY(bike.orientation === 'up');
      } else {
        this.applyImageOrientation(bike.bodyImage, bike.orientation);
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

  private attachSpeechBubble(bike: BikeEntity, text: string, force: boolean): void {
    if (!force && bike.speechBubble) return;
    if (bike.speechBubble) {
      bike.speechBubble.destroy();
    }
    const offsetY = -(bike.visualHeight * bike.dynamicScaleY) / 2 - 42;
    const bubble = buildSpeechBubble(this.scene, text, {
      x: 0,
      y: offsetY,
      maxWidth: 210,
      bgColor: bike.config.id === 'boss' ? 0xfef08a : 0xffffff,
      strokeColor: bike.config.id === 'boss' ? 0x991b1b : 0x0f172a,
      textColor: '#0f172a',
      fontSize: bike.config.id === 'boss' ? '14px' : '12px',
    });
    bike.container.add(bubble);
    bike.speechBubble = bubble;
    bike.speechTimer = this.tuning.dialogue.bubbleDurationSec;
    this.globalBubbleCooldown = 2.4;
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
        const minY = (construction ? construction.openTop : bounds.top) + bike.visualHeight / 2 + 10;
        const maxY = (construction ? construction.openBottom : bounds.bottom) - bike.visualHeight / 2 - 10;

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
        const dropY = bike.y + Phaser.Math.Between(-16, 16);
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
    if (bike.loopSound && 'setVolume' in bike.loopSound) {
      (bike.loopSound as Phaser.Sound.WebAudioSound).setVolume(0.05 + proximity * 0.85);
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
      const baseScaleX = bike.config.width / bike.bodyImage.width;
      const baseScaleY = bike.config.height / bike.bodyImage.height;
      const localX = bike.axis === 'horizontal' ? bike.dynamicScaleX : bike.dynamicScaleY;
      const localY = bike.axis === 'horizontal' ? bike.dynamicScaleY : bike.dynamicScaleX;
      bike.bodyImage.setScale(
        baseScaleX * (1 + (localX - 1) * 0.65),
        baseScaleY * (1 + (localY - 1) * 0.65),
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
      // Lock Boss at arena edge vibrating along sweepY
      const edgeX =
        bike.direction === -1
          ? arenaRight + bike.visualWidth * 0.35
          : arenaLeft - bike.visualWidth * 0.35;
      bike.x = edgeX + Math.sin(this.scene.time.now * 0.05) * 4;
      bike.y = Phaser.Math.Linear(bike.y, bike.bossSweepY, Math.min(1, dtSec * 10));

      this.drawBossDashLine(
        arenaLeft,
        arenaRight,
        bike.bossSweepY,
        bike.visualHeight * 0.92,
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

    const minY = seg.playableTop + bike.visualHeight / 2 + 12;
    const maxY = seg.playableBottom - bike.visualHeight / 2 - 12;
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
    const labelStr = `${arrow} 电鸡之王横扫预警 (${round}/${maxRounds}) ${arrow}`;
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
        .setDepth(13);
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
    return new Phaser.Geom.Rectangle(bike.x - w / 2, bike.y - h / 2, w, h);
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
    bike.edgeWarnContainer?.destroy();
    bike.container.destroy();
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
