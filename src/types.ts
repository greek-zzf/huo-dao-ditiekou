export type BikeId = 'normal' | 'red_light' | 'delivery';

export type TrafficLightPhase = 'pedestrian_green' | 'warning' | 'pedestrian_red';

export type EndingType = 'on_time' | 'sick_leave' | 'late';

export interface TuningConfig {
  display: {
    width: number;
    height: number;
    backgroundColor: string;
  };
  world: {
    width: number;
    height: number;
    leftSidewalkWidth: number;
    rightSidewalkWidth: number;
    medianWidth: number;
    crosswalkTop: number;
    crosswalkBottom: number;
    finishOffsetFromRight: number;
    laneCountPerSide: number;
    cameraFollowLerp: number;
    cameraLeadX: number;
  };
  player: {
    width: number;
    height: number;
    color: string;
    sprintColor: string;
    walkSpeed: number;
    sprintSpeed: number;
    staminaMax: number;
    staminaDrainPerSec: number;
    staminaRecoverPerSec: number;
    staminaRecoverDelaySec: number;
    maxHearts: number;
    invincibleDurationSec: number;
    blinkIntervalMs: number;
    knockbackSpeed: number;
    knockbackDurationSec: number;
    startX: number;
    startY: number;
  };
  hitbox: {
    ratio: number;
    nearMissMargin: number;
    nearMissScore: number;
    showDebugDefault: boolean;
  };
  shout: {
    radius: number;
    slowSpeedMultiplier: number;
    slowDurationSec: number;
    cooldownSec: number;
    label: string;
  };
  clock: {
    startHour: number;
    startMinute: number;
    endHour: number;
    endMinute: number;
    gameSecondsPerRealSecond: number;
  };
  trafficLight: {
    initialPhase: TrafficLightPhase;
    initialElapsedSec: number;
    pedestrianGreenSec: number;
    warningSec: number;
    pedestrianRedSec: number;
  };
  spawning: {
    spawnRateMultiplier: number;
    maxActiveBikes: number;
    cameraLaneBufferLeft: number;
    cameraLaneBufferRight: number;
    minSameLaneGap: number;
    offscreenCullMargin: number;
  };
}

export interface NormalBikeBehavior {
  obeysRedLight: boolean;
  stopLineBuffer: number;
}

export interface RedLightBikeBehavior {
  packMin: number;
  packMax: number;
  queueAheadSec: number;
  surgeDelaySec: number;
  surgeJitterMs: number;
  wobbleAmplitude: number;
}

export interface DeliveryBikeBehavior {
  popupText: string;
  popupDelayMinSec: number;
  popupDelayMaxSec: number;
  telegraphSec: number;
  swerveDistance: number;
  swerveDurationSec: number;
}

export interface BikeConfig {
  id: BikeId;
  name: string;
  speed: number;
  width: number;
  height: number;
  hitboxScale: [number, number];
  color: string;
  accentColor: string;
  warning: string;
  sprite: string;
  firstSegment: number;
  spawnIntervalMs: number;
  behavior: NormalBikeBehavior | RedLightBikeBehavior | DeliveryBikeBehavior;
}

export interface LaneInfo {
  index: number;
  centerX: number;
  width: number;
  /** 1 = top-to-bottom (southbound), -1 = bottom-to-top (northbound) */
  direction: 1 | -1;
  stopY: number;
}

export interface RunResult {
  ending: EndingType;
  elapsedRealSec: number;
  finalGameSeconds: number;
  heartsLeft: number;
  hitsTaken: number;
  nearMissCount: number;
  score: number;
  shoutCount: number;
}

export function hexToNumber(hex: string): number {
  return Number.parseInt(hex.replace('#', ''), 16);
}

export function formatGameClock(totalGameSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalGameSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}
