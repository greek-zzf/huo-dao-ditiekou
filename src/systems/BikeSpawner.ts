import Phaser from 'phaser';
import type {
  BikeConfig,
  DeliveryBikeBehavior,
  LaneInfo,
  NormalBikeBehavior,
  RedLightBikeBehavior,
  TuningConfig,
} from '../types';
import { hexToNumber } from '../types';
import type { TrafficLight } from './TrafficLight';

export type BikeState =
  | 'driving'
  | 'stopped'
  | 'queuing'
  | 'waiting_surge'
  | 'surging'
  | 'telegraph'
  | 'swerving';

export interface BikeEntity {
  config: BikeConfig;
  container: Phaser.GameObjects.Container;
  bodyRect: Phaser.GameObjects.Rectangle;
  slowTag: Phaser.GameObjects.Text;
  warnTag?: Phaser.GameObjects.Text;
  x: number;
  y: number;
  vx: number;
  vy: number;
  direction: 1 | -1;
  laneIndex: number;
  state: BikeState;
  slowTimer: number;
  hasHitPlayer: boolean;
  inNearMissZone: boolean;
  nearMissAwarded: boolean;
  // red_light specific
  baseX: number;
  stopY: number;
  surgeCountdown: number;
  wobblePhase: number;
  // delivery specific
  popupTimer: number;
  telegraphTimer: number;
  swerveDir: 1 | -1;
  swerveElapsed: number;
  swerveStartY: number;
  swerveTargetY: number;
  hasSwerved: boolean;
}

export class BikeSpawner {
  public readonly bikes: BikeEntity[] = [];

  private readonly scene: Phaser.Scene;
  private readonly tuning: TuningConfig;
  private readonly bikeMap: Record<string, BikeConfig>;
  private readonly lanes: LaneInfo[];

  private normalTimerMs = 0;
  private deliveryTimerMs = 1400;
  private lastRedLightCycle = -1;

  constructor(
    scene: Phaser.Scene,
    tuning: TuningConfig,
    bikeConfigs: BikeConfig[],
    lanes: LaneInfo[],
  ) {
    this.scene = scene;
    this.tuning = tuning;
    this.lanes = lanes;
    this.bikeMap = {};
    for (const cfg of bikeConfigs) {
      this.bikeMap[cfg.id] = cfg;
    }
  }

  public update(
    dtSec: number,
    trafficLight: TrafficLight,
    camLeft: number,
    camRight: number,
    playerX: number,
    playerY: number,
  ): void {
    const dtMs = dtSec * 1000;
    const rateMul = Math.max(0.1, this.tuning.spawning.spawnRateMultiplier);

    // 1. Spawn normal bikes on visible vertical lanes
    const normalCfg = this.bikeMap['normal'];
    if (normalCfg && normalCfg.spawnIntervalMs > 0) {
      this.normalTimerMs -= dtMs;
      if (this.normalTimerMs <= 0) {
        this.normalTimerMs = normalCfg.spawnIntervalMs / rateMul;
        if (this.bikes.length < this.tuning.spawning.maxActiveBikes) {
          this.trySpawnNormal(normalCfg, camLeft, camRight);
        }
      }
    }

    // 2. Spawn red-light runner pack just before pedestrian green
    const redCfg = this.bikeMap['red_light'];
    if (redCfg) {
      const behavior = redCfg.behavior as RedLightBikeBehavior;
      if (
        trafficLight.shouldQueueRedLight(behavior.queueAheadSec) &&
        this.lastRedLightCycle !== trafficLight.cycleIndex
      ) {
        this.lastRedLightCycle = trafficLight.cycleIndex;
        this.spawnRedLightPack(redCfg, camLeft, camRight, playerX);
      }
    }

    // 3. Spawn horizontal delivery bikes
    const deliveryCfg = this.bikeMap['delivery'];
    if (deliveryCfg && deliveryCfg.spawnIntervalMs > 0) {
      this.deliveryTimerMs -= dtMs;
      if (this.deliveryTimerMs <= 0) {
        this.deliveryTimerMs = deliveryCfg.spawnIntervalMs / rateMul;
        if (this.bikes.length < this.tuning.spawning.maxActiveBikes) {
          this.spawnDelivery(deliveryCfg, camRight, playerY);
        }
      }
    }

    // 4. Update all active bikes
    const cullMargin = this.tuning.spawning.offscreenCullMargin;
    for (let i = this.bikes.length - 1; i >= 0; i--) {
      const bike = this.bikes[i];
      if (bike.slowTimer > 0) {
        bike.slowTimer = Math.max(0, bike.slowTimer - dtSec);
        bike.slowTag.setVisible(bike.slowTimer > 0);
        bike.bodyRect.setStrokeStyle(
          bike.slowTimer > 0 ? 3 : 1,
          bike.slowTimer > 0 ? 0xfef08a : 0x0f172a,
        );
      }

      const speedMul = bike.slowTimer > 0 ? this.tuning.shout.slowSpeedMultiplier : 1;

      if (bike.config.id === 'normal') {
        this.updateNormalBike(bike, dtSec, speedMul, trafficLight);
      } else if (bike.config.id === 'red_light') {
        this.updateRedLightBike(bike, dtSec, speedMul, trafficLight);
      } else {
        this.updateDeliveryBike(bike, dtSec, speedMul, playerX, playerY);
      }

      bike.container.setPosition(bike.x, bike.y);

      const outY =
        bike.y < -cullMargin || bike.y > this.tuning.world.height + cullMargin;
      const outX =
        bike.x < camLeft - cullMargin * 2 ||
        bike.x > Math.max(this.tuning.world.width + cullMargin, camRight + cullMargin * 2);

      if (outY || outX) {
        bike.container.destroy();
        this.bikes.splice(i, 1);
      }
    }
  }

  public getHitbox(bike: BikeEntity): Phaser.Geom.Rectangle {
    const ratio = this.tuning.hitbox.ratio;
    const w = bike.config.width * ratio * bike.config.hitboxScale[0];
    const h = bike.config.height * ratio * bike.config.hitboxScale[1];
    return new Phaser.Geom.Rectangle(bike.x - w / 2, bike.y - h / 2, w, h);
  }

  public applyShoutSlow(originX: number, originY: number): number {
    const radius = this.tuning.shout.radius;
    const radiusSq = radius * radius;
    let affected = 0;

    for (const bike of this.bikes) {
      const rect = this.getHitbox(bike);
      const nearestX = Phaser.Math.Clamp(originX, rect.left, rect.right);
      const nearestY = Phaser.Math.Clamp(originY, rect.top, rect.bottom);
      const dx = originX - nearestX;
      const dy = originY - nearestY;

      if (dx * dx + dy * dy <= radiusSq) {
        bike.slowTimer = this.tuning.shout.slowDurationSec;
        bike.slowTag.setVisible(true);
        bike.bodyRect.setStrokeStyle(3, 0xfef08a);
        affected += 1;
      }
    }
    return affected;
  }

  public destroyAll(): void {
    for (const bike of this.bikes) {
      bike.container.destroy();
    }
    this.bikes.length = 0;
  }

  private getVisibleLanes(camLeft: number, camRight: number): LaneInfo[] {
    const minX = camLeft - this.tuning.spawning.cameraLaneBufferLeft;
    const maxX = camRight + this.tuning.spawning.cameraLaneBufferRight;
    return this.lanes.filter((lane) => lane.centerX >= minX && lane.centerX <= maxX);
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

  private createBikeVisual(
    cfg: BikeConfig,
    x: number,
    y: number,
    orientation: 'down' | 'up' | 'left',
  ): {
    container: Phaser.GameObjects.Container;
    bodyRect: Phaser.GameObjects.Rectangle;
    slowTag: Phaser.GameObjects.Text;
  } {
    const container = this.scene.add.container(x, y);
    container.setDepth(20);

    const bodyRect = this.scene.add
      .rectangle(0, 0, cfg.width, cfg.height, hexToNumber(cfg.color))
      .setStrokeStyle(1, 0x0f172a);
    container.add(bodyRect);

    // Front indicator stripe so travel direction is instantly readable in greybox
    const accent = hexToNumber(cfg.accentColor);
    let indicator: Phaser.GameObjects.Rectangle;
    if (orientation === 'down') {
      indicator = this.scene.add.rectangle(0, cfg.height / 2 - 5, cfg.width - 8, 7, accent);
    } else if (orientation === 'up') {
      indicator = this.scene.add.rectangle(0, -cfg.height / 2 + 5, cfg.width - 8, 7, accent);
    } else {
      // Delivery bike moving left: headlight on left + rear box strip on right
      indicator = this.scene.add.rectangle(-cfg.width / 2 + 6, 0, 7, cfg.height - 8, accent);
      const rearBox = this.scene.add.rectangle(
        cfg.width / 2 - 11,
        0,
        16,
        cfg.height - 8,
        0x7e22ce,
      );
      container.add(rearBox);
    }
    container.add(indicator);

    const slowTag = this.scene.add
      .text(0, -cfg.height / 2 - 14, '减速!', {
        fontSize: '13px',
        fontStyle: 'bold',
        color: '#fef08a',
        backgroundColor: '#1e293b',
        padding: { x: 4, y: 1 },
      })
      .setOrigin(0.5)
      .setVisible(false);
    container.add(slowTag);

    return { container, bodyRect, slowTag };
  }

  private trySpawnNormal(cfg: BikeConfig, camLeft: number, camRight: number): void {
    const candidates = this.getVisibleLanes(camLeft, camRight);
    if (candidates.length === 0) return;

    Phaser.Utils.Array.Shuffle(candidates);
    for (const lane of candidates) {
      const spawnY =
        lane.direction === 1
          ? -cfg.height / 2 - 12
          : this.tuning.world.height + cfg.height / 2 + 12;

      if (!this.hasLaneSpaceAtSpawn(lane, spawnY)) continue;

      const { container, bodyRect, slowTag } = this.createBikeVisual(
        cfg,
        lane.centerX,
        spawnY,
        lane.direction === 1 ? 'down' : 'up',
      );

      this.bikes.push({
        config: cfg,
        container,
        bodyRect,
        slowTag,
        x: lane.centerX,
        y: spawnY,
        vx: 0,
        vy: lane.direction * cfg.speed,
        direction: lane.direction,
        laneIndex: lane.index,
        state: 'driving',
        slowTimer: 0,
        hasHitPlayer: false,
        inNearMissZone: false,
        nearMissAwarded: false,
        baseX: lane.centerX,
        stopY: lane.stopY,
        surgeCountdown: 0,
        wobblePhase: 0,
        popupTimer: 0,
        telegraphTimer: 0,
        swerveDir: 1,
        swerveElapsed: 0,
        swerveStartY: spawnY,
        swerveTargetY: spawnY,
        hasSwerved: false,
      });
      return;
    }
  }

  private spawnRedLightPack(
    cfg: BikeConfig,
    camLeft: number,
    camRight: number,
    playerX: number,
  ): void {
    const behavior = cfg.behavior as RedLightBikeBehavior;
    const candidates = this.getVisibleLanes(camLeft, camRight);
    if (candidates.length === 0) return;

    // Sort slightly preferring lanes ahead of player so the pack always feels relevant
    candidates.sort((a, b) => {
      const scoreA = Math.abs(a.centerX - (playerX + 260)) + Phaser.Math.Between(-160, 160);
      const scoreB = Math.abs(b.centerX - (playerX + 260)) + Phaser.Math.Between(-160, 160);
      return scoreA - scoreB;
    });

    const rateMul = Math.max(0.5, this.tuning.spawning.spawnRateMultiplier);
    const basePack = Phaser.Math.Between(behavior.packMin, behavior.packMax);
    const packCount = Math.min(
      candidates.length,
      Math.max(1, Math.round(basePack * rateMul)),
      Math.max(0, this.tuning.spawning.maxActiveBikes - this.bikes.length),
    );

    for (let i = 0; i < packCount; i++) {
      const lane = candidates[i];
      const spawnY =
        lane.direction === 1
          ? -cfg.height / 2 - 10 - i * 14
          : this.tuning.world.height + cfg.height / 2 + 10 + i * 14;

      const stopOffset = cfg.height / 2 + 14;
      const stopY = lane.direction === 1 ? lane.stopY - stopOffset : lane.stopY + stopOffset;

      const { container, bodyRect, slowTag } = this.createBikeVisual(
        cfg,
        lane.centerX,
        spawnY,
        lane.direction === 1 ? 'down' : 'up',
      );

      const warnY = lane.direction === 1 ? cfg.height / 2 + 16 : -cfg.height / 2 - 16;
      const warnTag = this.scene.add
        .text(0, warnY, '蓄势!', {
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#ffffff',
          backgroundColor: '#dc2626',
          padding: { x: 4, y: 1 },
        })
        .setOrigin(0.5);
      container.add(warnTag);

      const jitterSec = Phaser.Math.Between(0, behavior.surgeJitterMs) / 1000;

      this.bikes.push({
        config: cfg,
        container,
        bodyRect,
        slowTag,
        warnTag,
        x: lane.centerX,
        y: spawnY,
        vx: 0,
        vy: lane.direction * cfg.speed,
        direction: lane.direction,
        laneIndex: lane.index,
        state: 'queuing',
        slowTimer: 0,
        hasHitPlayer: false,
        inNearMissZone: false,
        nearMissAwarded: false,
        baseX: lane.centerX,
        stopY,
        surgeCountdown: behavior.surgeDelaySec + jitterSec,
        wobblePhase: Math.random() * Phaser.Math.TAU,
        popupTimer: 0,
        telegraphTimer: 0,
        swerveDir: 1,
        swerveElapsed: 0,
        swerveStartY: spawnY,
        swerveTargetY: spawnY,
        hasSwerved: false,
      });
    }
  }

  private spawnDelivery(cfg: BikeConfig, camRight: number, playerY: number): void {
    const behavior = cfg.behavior as DeliveryBikeBehavior;
    const minY = this.tuning.world.crosswalkTop + cfg.height / 2 + 14;
    const maxY = this.tuning.world.crosswalkBottom - cfg.height / 2 - 14;

    let spawnY: number;
    if (Math.random() < 0.65) {
      spawnY = Phaser.Math.Clamp(playerY + Phaser.Math.Between(-95, 95), minY, maxY);
    } else {
      spawnY = Phaser.Math.Between(Math.floor(minY), Math.floor(maxY));
    }

    const spawnX = Math.min(this.tuning.world.width + 60, camRight + 70);
    const { container, bodyRect, slowTag } = this.createBikeVisual(cfg, spawnX, spawnY, 'left');

    const warnTag = this.scene.add
      .text(0, -cfg.height / 2 - 20, behavior.popupText, {
        fontSize: '14px',
        fontStyle: 'bold',
        color: '#1e1b4b',
        backgroundColor: '#fde047',
        padding: { x: 6, y: 2 },
      })
      .setOrigin(0.5)
      .setVisible(false);
    container.add(warnTag);

    const popupDelay = Phaser.Math.FloatBetween(
      behavior.popupDelayMinSec,
      behavior.popupDelayMaxSec,
    );

    this.bikes.push({
      config: cfg,
      container,
      bodyRect,
      slowTag,
      warnTag,
      x: spawnX,
      y: spawnY,
      vx: -cfg.speed,
      vy: 0,
      direction: -1,
      laneIndex: -1,
      state: 'driving',
      slowTimer: 0,
      hasHitPlayer: false,
      inNearMissZone: false,
      nearMissAwarded: false,
      baseX: spawnX,
      stopY: 0,
      surgeCountdown: 0,
      wobblePhase: 0,
      popupTimer: popupDelay,
      telegraphTimer: behavior.telegraphSec,
      swerveDir: 1,
      swerveElapsed: 0,
      swerveStartY: spawnY,
      swerveTargetY: spawnY,
      hasSwerved: false,
    });
  }

  private updateNormalBike(
    bike: BikeEntity,
    dtSec: number,
    speedMul: number,
    trafficLight: TrafficLight,
  ): void {
    const behavior = bike.config.behavior as NormalBikeBehavior;
    const speed = bike.config.speed * speedMul;
    const halfH = bike.config.height / 2;

    if (behavior.obeysRedLight && trafficLight.isVehicleRed()) {
      // Stop behind stop line if not yet entered the crosswalk
      if (bike.direction === 1) {
        const stopFrontY = bike.stopY - behavior.stopLineBuffer;
        const myFront = bike.y + halfH;
        if (myFront <= stopFrontY + 10) {
          const nextFront = myFront + speed * dtSec;
          const blockerY = this.findNearestStoppedAhead(bike);
          const limitCenter =
            blockerY !== null
              ? Math.min(stopFrontY - halfH, blockerY)
              : stopFrontY - halfH;
          if (nextFront >= stopFrontY || bike.y + speed * dtSec >= limitCenter) {
            bike.y = Math.min(bike.y + speed * dtSec, limitCenter);
            bike.vy = 0;
            bike.state = 'stopped';
            return;
          }
        }
      } else {
        const stopFrontY = bike.stopY + behavior.stopLineBuffer;
        const myFront = bike.y - halfH;
        if (myFront >= stopFrontY - 10) {
          const nextFront = myFront - speed * dtSec;
          const blockerY = this.findNearestStoppedAhead(bike);
          const limitCenter =
            blockerY !== null
              ? Math.max(stopFrontY + halfH, blockerY)
              : stopFrontY + halfH;
          if (nextFront <= stopFrontY || bike.y - speed * dtSec <= limitCenter) {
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
    const gap = bike.config.height + 14;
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
    const behavior = bike.config.behavior as RedLightBikeBehavior;
    const speed = bike.config.speed * speedMul;

    if (bike.state === 'queuing') {
      const approachSpeed = speed * 0.85;
      bike.y += bike.direction * approachSpeed * dtSec;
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
      // Visually tremble behind stop line to telegraph the upcoming red-light surge
      bike.wobblePhase += dtSec * 24;
      bike.x = bike.baseX + Math.sin(bike.wobblePhase) * behavior.wobbleAmplitude;
      if (bike.warnTag) {
        bike.warnTag.setVisible(Math.floor(bike.wobblePhase / 3) % 2 === 0);
      }

      if (trafficLight.phase === 'pedestrian_green') {
        bike.surgeCountdown -= dtSec;
        if (bike.surgeCountdown <= 0) {
          bike.x = bike.baseX;
          bike.state = 'surging';
          if (bike.warnTag) {
            bike.warnTag.setText('冲!');
            bike.warnTag.setVisible(true);
          }
        }
      } else if (trafficLight.phase === 'warning') {
        // Failsafe: release so no bike stays stuck across cycles
        bike.x = bike.baseX;
        bike.state = 'surging';
      }
      return;
    }

    // Surging straight through the crosswalk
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
    const behavior = bike.config.behavior as DeliveryBikeBehavior;
    const speed = bike.config.speed * speedMul;
    bike.vx = -speed;
    bike.x += bike.vx * dtSec;

    if (bike.state === 'driving' && !bike.hasSwerved) {
      bike.popupTimer -= dtSec;
      if (bike.popupTimer <= 0 && bike.x > playerX + 100) {
        // Choose swerve direction inside crosswalk bounds
        const minY = this.tuning.world.crosswalkTop + bike.config.height / 2 + 12;
        const maxY = this.tuning.world.crosswalkBottom - bike.config.height / 2 - 12;

        let dir: 1 | -1;
        if (Math.abs(playerY - bike.y) > 26) {
          dir = playerY > bike.y ? 1 : -1;
        } else {
          dir = bike.y - minY > maxY - bike.y ? -1 : 1;
        }

        const tentative = bike.y + dir * behavior.swerveDistance;
        if (tentative < minY || tentative > maxY) {
          dir = (dir * -1) as 1 | -1;
        }

        bike.swerveDir = dir;
        bike.swerveStartY = bike.y;
        bike.swerveTargetY = Phaser.Math.Clamp(
          bike.y + dir * behavior.swerveDistance,
          minY,
          maxY,
        );
        bike.state = 'telegraph';
        bike.telegraphTimer = behavior.telegraphSec;
        if (bike.warnTag) {
          const arrow = dir === -1 ? '↑' : '↓';
          bike.warnTag.setText(`${behavior.popupText} ${arrow}`);
          bike.warnTag.setVisible(true);
        }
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
      const t = Phaser.Math.Clamp(bike.swerveElapsed / behavior.swerveDurationSec, 0, 1);
      // Ease-out cubic for snappy lane change
      const eased = 1 - Math.pow(1 - t, 3);
      bike.y = Phaser.Math.Linear(bike.swerveStartY, bike.swerveTargetY, eased);
      if (t >= 1) {
        bike.state = 'driving';
        bike.hasSwerved = true;
        if (bike.warnTag) {
          bike.warnTag.setVisible(false);
        }
      }
    }
  }
}
