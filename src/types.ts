export type BikeId =
  | 'normal'
  | 'sidewalk'
  | 'wrong_way'
  | 'delivery'
  | 'brake_stop'
  | 'red_light'
  | 'passenger'
  | 'cargo'
  | 'dj'
  | 'raincoat'
  | 'boss'
  | 'knight_boss'
  | 'seat_finder'
  | 'seat_boss'
  | 'tout'
  | 'tout_boss'
  | 'weaver'
  | 'horn_boss'
  | 'unlit'
  | 'neon_boss';

export type ObstacleKind =
  | 'shared_bike'
  | 'construction_barrier'
  | 'courier_trike'
  | 'dropped_cargo'
  | 'parked_ebike'
  | 'ebike_fallen'
  | 'queue';

export type ItemKind = 'changfen' | 'milktea' | 'helmet';

export type RandomEventId =
  | 'rainstorm'
  | 'checkpoint'
  | 'delivery_rush'
  | 'road_construction'
  | 'typhoon'
  | 'rush_green'
  | 'locker_full'
  | 'puddles'
  | 'lamps_out';

export type SegmentMechanicType =
  | 'village_alley'
  | 'sidewalk'
  | 'crosswalk'
  | 'huaqiangbei'
  | 'lockers'
  | 'parking_sea'
  | 'plaza'
  | 'subway_boss';

export type TrafficLightPhase = 'pedestrian_green' | 'warning' | 'pedestrian_red';

export type EndingType = 'on_time' | 'sick_leave' | 'late';

export type LineLocation =
  | 'loading_tip'
  | 'player_monologue'
  | 'rider_line'
  | 'boss_line'
  | 'delivery_rider_line'
  | 'sign_crosswalk'
  | 'sign_bike_lane'
  | 'result_roast'
  | 'safety_footer';

export interface LineEntry {
  id: string;
  location: LineLocation;
  segment: number | 'all';
  trigger: string;
  tone: string;
  text: string;
  bikeIds?: BikeId[];
  routeIds?: string[];
}

export interface LinesConfig {
  entries: LineEntry[];
  endings: Record<
    EndingType,
    {
      title: string;
      subtitle: string;
      color: string;
    }
  >;
  events: Record<
    RandomEventId,
    {
      title: string;
      banner: string;
    }
  >;
  ui: {
    gameTitle: string;
    titleSubtitle: string;
    loadingText: string;
    shoutTutorial: string;
    shoutTutorialTouch: string;
    bossGateLocked: string;
    bossGateOpen: string;
  };
  /** Short cries for the 急眼 / 喊翻 moments. */
  rage: {
    start: string[];
    smashed: string[];
    toppled: string[];
    bossOutOfPower: string;
    hint: string;
  };
}

export interface ObstacleSpec {
  width: number;
  height: number;
  color: string;
  accentColor: string;
  label: string;
  sprite: string;
}

export interface ItemSpec {
  id: ItemKind;
  name: string;
  size: number;
  color: string;
  accentColor: string;
  sprite: string;
  pickupText: string;
}

export interface PuddlesEventConfig {
  durationSec: number;
  countMin: number;
  countMax: number;
  spacingMinPx: number;
  spacingMaxPx: number;
  speedMultiplier: number;
  splashSec: number;
  splashRangePx: number;
}

export interface TuningConfig {
  display: {
    width: number;
    height: number;
    backgroundColor: string;
  };
  world: {
    height: number;
    cameraFollowLerp: number;
    cameraLeadX: number;
    boundaryTransitionWidth: number;
  };
  player: {
    width: number;
    height: number;
    hitboxScale?: [number, number];
    hitboxBottomAligned?: boolean;
    hitboxOffsetX?: number;
    color: string;
    sprintColor: string;
    helmetColor: string;
    sprite: string;
    sprintSprite: string;
    hitSprite: string;
    helmetSprite: string;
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
  /** 火气 meter and the 急眼 state it unlocks. */
  rage: {
    nearMissGain: number;
    hitGain: number;
    toppleGain: number;
    blockedGain: number;
    bossDodgeGain: number;
    nearMissShoutRefundSec: number;
    durationSec: number;
    speedMultiplier: number;
    /** Safe moment after it wears off. */
    graceSec: number;
    smashScore: number;
    bossSmashScore: number;
  };
  shout: {
    radius: number;
    /** Oncoming bikes this close fall over instead of slowing down. */
    toppleRadius: number;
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
    introSoloDurationSec: number;
    introGapSec: number;
  };
  items: {
    pickupRadiusPadding: number;
    changfenHeal: number;
    changfenOverflowScore: number;
    milkteaFreeSprintSec: number;
    helmetOverflowScore: number;
    specs: Record<ItemKind, ItemSpec>;
  };
  obstacles: {
    minPassableGap: number;
    specs: Record<ObstacleKind, ObstacleSpec>;
  };
  events: {
    triggerChance: number;
    minSegment: number;
    maxSegment: number;
    triggerProgressMin: number;
    triggerProgressMax: number;
    rainstorm: {
      durationSec: number;
      tintAlpha: number;
      rainDropCount: number;
    };
    checkpoint: {
      durationSec: number;
      telegraphSec: number;
      reverseSpeedMultiplier: number;
      spawnRateMultiplier: number;
    };
    delivery_rush: {
      durationSec: number;
      deliverySpawnMultiplier: number;
      countdownMinSec: number;
      countdownMaxSec: number;
    };
    road_construction: {
      durationSec: number;
      zoneLengthPx: number;
      blockedFraction: number;
      taperLengthPx: number;
    };
    typhoon: {
      durationSec: number;
      gustIntervalSec: number;
      gustDurationSec: number;
      warnLeadSec: number;
      pushSpeedPx: number;
      raincoatSpawnChance: number;
    };
    rush_green: {
      durationSec: number;
      finalGreenSec: number;
      speedMultiplier: number;
    };
    locker_full: {
      durationSec: number;
      brakeStopSpawnMultiplier: number;
    };
    puddles: PuddlesEventConfig;
    lamps_out: {
      durationSec: number;
    };
  };
  dialogue: {
    bubbleDurationSec: number;
    riderPassBubbleChance: number;
    playerMonologueIntervalSec: number;
    bootMinShowMs: number;
  };
  juice: {
    hitstopSec: number;
    hitShakeDurationSec: number;
    hitShakeIntensity: number;
    hitFlashDurationSec: number;
    hitSpinDurationSec: number;
    hitStarCount: number;
    heartBreakDurationSec: number;
    nearMissFloatDurationSec: number;
    nearMissSlowDurationSec: number;
    nearMissSlowScale: number;
    nearMissSlowCooldownSec: number;
    nearMissComboWindowSec: number;
    nearMissComboBonusScore: number;
    dodgeFloatDurationSec: number;
    pickupFlyDurationSec: number;
    clockUrgentThresholdSec: number;
    clockPulseScale: number;
    playerWalkBobPx: number;
    playerWalkStepSec: number;
    playerWalkSwayDeg: number;
    playerSprintLeanDeg: number;
    playerSprintStepSec: number;
    playerDustIntervalSec: number;
    playerIdleDelaySec: number;
    playerIdleScale: number;
    playerIdleCycleSec: number;
    playerShoutPopScale: number;
    playerShoutPopDurationSec: number;
    bikeBobPx: number;
    bossBobPx: number;
    bikeBobFreqHz: number;
    shadowAlpha: number;
  };
  result: {
    stampStartSec: number;
    stampDurationSec: number;
    stampStartScale: number;
    stampShakeDurationSec: number;
    stampShakeIntensity: number;
    statsStartSec: number;
    statRowStaggerSec: number;
    statRollSec: number;
    titleFlipStartSec: number;
    titleFlipDurationSec: number;
    confettiCount: number;
    newBestFlashStartSec: number;
    newBestFlashDurationSec: number;
    cardSlideStartSec: number;
    cardSlideDurationSec: number;
    roastFadeStartSec: number;
    roastFadeDurationSec: number;
  };
}

export interface NormalBikeBehavior {
  obeysRedLight: boolean;
  stopLineBuffer: number;
  alleyCornerChance: number;
}

export interface SidewalkBikeBehavior {
  preWarnSec: number;
  warnLabel: string;
}

export interface WrongWayBikeBehavior {
  preWarnSec: number;
  warnLabel: string;
  edgeOffset: number;
}

export interface DeliveryBikeBehavior {
  popupText: string;
  popupDelayMinSec: number;
  popupDelayMaxSec: number;
  telegraphSec: number;
  swerveDistance: number;
  swerveDurationSec: number;
  uTurnChance: number;
}

export interface BrakeStopBikeBehavior {
  brakeDelayMinSec: number;
  brakeDelayMaxSec: number;
  brakeWarnSec: number;
  stopDurationSec: number;
  burstSpeed: number;
}

export interface RedLightBikeBehavior {
  packMin: number;
  packMax: number;
  queueAheadSec: number;
  surgeDelaySec: number;
  surgeJitterMs: number;
  wobbleAmplitude: number;
}

export interface PassengerBikeBehavior {
  obeysRedLight: boolean;
  stopLineBuffer: number;
  passengerLabel: string;
}

export interface CargoBikeBehavior {
  wobbleSpeed: number;
  wobbleAmplitude: number;
  dropDelayMinSec: number;
  dropDelayMaxSec: number;
  dropSafeDistanceFromPlayer: number;
  maxDropsPerBike: number;
  cargoTypes: string[];
}

export interface DjBikeBehavior {
  spawnOffscreenPx: number;
  maxAudioRangePx: number;
  waveIntervalSec: number;
  musicSymbols: string[];
}

export interface RaincoatBikeBehavior {
  billowCycleSec: number;
  billowWarnSec: number;
  billowActiveSec: number;
  expandedScaleY: number;
  expandedScaleX: number;
}

export interface SeatFinderBikeBehavior {
  parkDelayMinSec: number;
  parkDelayMaxSec: number;
  parkSlowSec: number;
  parkedTtlSec: number;
  pullOutWarnSec: number;
  pullOutMinSec: number;
  pullOutMaxSec: number;
}

export interface ToutBikeBehavior {
  touchDistPx: number;
  blockSec: number;
  graceSec: number;
  followSec: number;
  maxAtOnce: number;
  shoutRadius: number;
  tagText: string;
}

/** 钻缝电鸡: rides an S-shaped line through the crowd, drawn on the ground beforehand. */
export interface WeaverBikeBehavior {
  preWarnSec: number;
  warnLabel: string;
  amplitudePx: number;
  wavelengthPx: number;
}

/** 不开灯电鸡: no lights at all; only ripples on the ground give it away. */
export interface UnlitBikeBehavior {
  preWarnSec: number;
  warnLabel: string;
  visibleDistPx: number;
}

export type BossShoutReactionType = 'extend_telegraph' | 'widen_gap' | 'hold_gap' | 'repel' | 'cancel_wave' | 'cancel_flash';

export interface BossExtendTelegraphReaction {
  type: 'extend_telegraph';
  extraSec: number;
}

export interface BossWidenGapReaction {
  type: 'widen_gap';
  widenedGapPx: number;
  fallbackExtraSec?: number;
}

export interface BossHoldGapReaction {
  type: 'hold_gap';
  holdSec: number;
  fallbackExtraSec: number;
}

export interface BossRepelReaction {
  type: 'repel';
  radius: number;
  backOffSec: number;
  widenedGapPx: number;
  fallbackExtraSec: number;
}

export interface BossCancelWaveReaction {
  type: 'cancel_wave';
  fallbackExtraSec: number;
}

export interface BossCancelFlashReaction {
  type: 'cancel_flash';
  fallbackExtraSec: number;
}

export type BossShoutReactionConfig =
  | BossCancelFlashReaction
  | BossCancelWaveReaction
  | BossExtendTelegraphReaction
  | BossWidenGapReaction
  | BossHoldGapReaction
  | BossRepelReaction;

export interface BossDropBehindConfig {
  count: number;
  radius: number;
  telegraphSec: number;
  obstacleDurationSec: number;
  sprites: string[];
  fallbackSprite: string;
}

export interface BossSweepMoveConfig {
  type: 'sweep';
  count: number;
  telegraphSec: number;
  speed: number;
  nextTelegraphAt: 'midline' | 'dash_start';
  dropBehind?: BossDropBehindConfig;
  /** Parked-bike arena only: which lanes the sweep may use. */
  lanes?: 'outer' | 'any';
  /** Also sends a sound wave from the side the Boss starts on. */
  wave?: BossWaveShape;
}

export interface BossDropMoveConfig {
  type: 'drop';
  waves: number;
  countPerWave: number;
  radius: number;
  aimedPerWave: number;
  telegraphSec: number;
  waveIntervalSec: number;
  obstacleDurationSec: number;
  settleAfterLastWaveSec?: number;
  sprites: string[];
  fallbackSprite: string;
}

export type FormationPattern = 'line' | 'v_shape' | 'double_column';

export interface BossFormationMoveConfig {
  type: 'formation';
  patterns: FormationPattern[];
  riderCount?: number;
  telegraphSec: number;
  speed: number;
  gapPx: number;
  widenedGapPx?: number;
  secondColumnDelaySec?: number;
  vOffsetPx?: number;
  nextTelegraphAt?: 'midline' | 'dash_start' | 'second_column';
}

export interface BossAimedDashMoveConfig {
  type: 'aimed_dash';
  count: number;
  telegraphSec: number;
  launchIntervalSec: number;
  /** Always start from the side farther from the player (night route: no point-blank launches). */
  fromFarSide?: boolean;
  speed: number;
  warnLineWidth?: number;
}

export interface BossDominoMoveConfig {
  type: 'domino';
  count: number;
  telegraphSec: number;
  fallIntervalSec: number;
}

/** 围上来: touts creep in and stop the player instead of hurting them. */
export interface BossCloseInMoveConfig {
  type: 'close_in';
  telegraphSec: number;
  durationSec: number;
  speed: number;
  blockSec: number;
}

/** 包围圈: a shrinking ring with one gap. */
export interface BossEncircleMoveConfig {
  type: 'encircle';
  count: number;
  telegraphSec: number;
  riderCount: number;
  startRadius: number;
  endRadius: number;
  shrinkSec: number;
  gapPx: number;
  blockSec: number;
}

export interface BossWaveShape {
  expandSpeed: number;
  pushPx: number;
  gapPx: number;
}

/** 喇叭声波: rings with one gap that shove the player back. */
export interface BossSoundWaveMoveConfig extends BossWaveShape {
  type: 'sound_wave';
  count: number;
  telegraphSec: number;
  intervalSec: number;
}

/** 闪光: the screen flashes once, then only lights and warnings stay visible for a moment. Harmless. */
export interface BossFlashMoveConfig {
  type: 'flash';
  warnSec: number;
  blindSec: number;
}

export type BossMoveConfig =
  | BossFlashMoveConfig
  | BossSoundWaveMoveConfig
  | BossSweepMoveConfig
  | BossDropMoveConfig
  | BossFormationMoveConfig
  | BossAimedDashMoveConfig
  | BossDominoMoveConfig
  | BossCloseInMoveConfig
  | BossEncircleMoveConfig;

/** Final race: the gate is already open while the Boss closes the gaps in front of it. */
export interface BossGateRaceConfig {
  closeAfterSec: number;
  warnSec: number;
  /** The race stays on at least this long, so there is time to beat the Boss to the last gap. */
  minDurationSec: number;
}

export interface BossPhaseConfig {
  name: string;
  line: string;
  gateRace?: BossGateRaceConfig;
  moves: BossMoveConfig[];
}

export type BikeBehavior =
  | UnlitBikeBehavior
  | WeaverBikeBehavior
  | NormalBikeBehavior
  | SidewalkBikeBehavior
  | WrongWayBikeBehavior
  | DeliveryBikeBehavior
  | BrakeStopBikeBehavior
  | RedLightBikeBehavior
  | PassengerBikeBehavior
  | CargoBikeBehavior
  | DjBikeBehavior
  | RaincoatBikeBehavior
  | SeatFinderBikeBehavior
  | ToutBikeBehavior;

export interface BikeConfig {
  id: BikeId;
  name: string;
  isBoss?: boolean;
  speed: number;
  width: number;
  height: number;
  hitboxScale: [number, number];
  hitboxBottomAligned?: boolean;
  hitboxOffsetX?: number;
  color: string;
  accentColor: string;
  warning: string;
  sprite: string;
  fallbackSprite?: string;
  fallbackTint?: string;
  verticalSprites?: {
    down: string;
    up: string;
  };
  sfx: string;
  firstSegment: number;
  spawnIntervalMs: number;
  behavior?: BikeBehavior;
}

export interface SegmentObstaclePlan {
  kind: ObstacleKind;
  count: number;
}

export interface SegmentCrosswalkConfig {
  leftCurbWidth: number;
  medianWidth: number;
  rightCurbWidth: number;
  lanesPerSide: number;
}

export interface SegmentAlleyConfig {
  cornerSpacing: number;
  cornerWidth: number;
}

export interface SegmentBossConfig {
  bottleneckWidth: number;
  triggerOffsetX: number;
  gateOffsetFromRight: number;
  finishOffsetFromRight: number;
  /** Fills the arena with rows of parked e-bikes (宝安灵芝站线). */
  parkedArena?: boolean;
}

export interface SegmentParkingConfig {
  rows: number;
  firstRowOffset: number;
  rowSpacing: number;
  cells: number;
  gapCells: number;
  shiftMinSec: number;
  shiftMaxSec: number;
  warnSec: number;
}

export interface SegmentConfig {
  id: number;
  name: string;
  shortName: string;
  sceneDesc: string;
  targetDurationSec: number;
  width: number;
  playableTop: number;
  playableBottom: number;
  bgSprite: string;
  /** Shown until the segment's own background is in public/assets. */
  bgFallbackSprite?: string;
  roadColor: string;
  sidewalkColor: string;
  accentColor: string;
  mechanicType: SegmentMechanicType;
  newBikes: BikeId[];
  bikePool: Array<{
    id: BikeId;
    weight: number;
  }>;
  spawnIntervalMs: number;
  spawnIntervalJitter: number;
  maxLocalBikes: number;
  obstacles: SegmentObstaclePlan[];
  items: {
    countMin: number;
    countMax: number;
    pool: ItemKind[];
  };
  allowedEvents: RandomEventId[];
  signLocation?: 'sign_crosswalk' | 'sign_bike_lane';
  signText?: string;
  startLabel?: string;
  crosswalkTitle?: string;
  /** Small line on the metro entrance, e.g. 灵芝站 · A口. */
  stationLabel?: string;
  /** Big lettering on the entrance; 地铁站 when missing. */
  stationTitle?: string;
  bossGateLockedText?: string;
  crosswalk?: SegmentCrosswalkConfig;
  alley?: SegmentAlleyConfig;
  bossArena?: SegmentBossConfig;
  crowd?: SegmentCrowdConfig;
  night?: SegmentNightConfig;
  parking?: SegmentParkingConfig;
}

export interface SegmentNightConfig {
  /** 0 = daylight, 1 = pitch black outside the lights. */
  dark: number;
  /** How much the buildings above the road light themselves up, 0..1. */
  topLight: number;
  /** Street lamps every so many px, every second one broken. */
  lampSpacing?: number;
  /** Barbecue smoke gusts. */
  smokeEverySec?: number;
}

export interface SegmentCrowdConfig {
  /** People visible at once on a 1280 px wide screen. */
  onScreen: number;
  speedMin: number;
  speedMax: number;
}

export interface RouteBossConfig {
  id: BikeId;
  name: string;
  introSec: number;
  transitionSec: number;
  shoutReaction: BossShoutReactionConfig;
  /** What the Boss says when shouted at. */
  shoutLine?: string;
  phases: BossPhaseConfig[];
}

export interface RouteClockConfig {
  start: string;
  end: string;
}

export interface RouteEndingMeta {
  title: string;
  subtitle: string;
  color?: string;
}

export interface RouteAssetsConfig {
  images: string[];
  audio: string[];
}

export interface ScheduleConfig {
  /**
   * Every route is playable from 全部路线 right away. `releaseDate` then only decides which route the
   * daily commute features at launch.
   */
  allRoutesOpen?: boolean;
  weekday: Record<string, string>;
  releaseDate: Record<string, string>;
  featuredDays: number;
}

export type DailySelectionReason = 'featured' | 'weekday' | 'weekly_pick' | 'fallback';

export interface DailyScheduleInfo {
  date: string;
  weekday: number;
  route: RouteConfig;
  reason: DailySelectionReason;
  scheduledSlot: string | null;
}

export interface WeekScheduleCell {
  date: string;
  weekday: number;
  weekdayLabel: string;
  slot: string;
  isToday: boolean;
  isWeeklyPick: boolean;
  isReleased: boolean;
  isFeatured: boolean;
  releaseDate: string | null;
  routeId: string | null;
  displayLabel: string;
}

export interface CommuteStreakState {
  count: number;
  lastDate: string;
}

/** Per-route changes to how the player walks (深圳北站线 drags a suitcase). */
export interface RoutePlayerConfig {
  walkSpeed: number;
  sprintSpeed: number;
  /** Pause before moving the other way, as if yanking the suitcase round. */
  turnDelaySec: number;
  luggage: boolean;
}

export interface RouteConfig {
  player?: RoutePlayerConfig;
  /** What the end of the route is called; defaults to 地铁口. */
  endpointName?: string;
  id: string;
  name: string;
  subtitle: string;
  clock?: RouteClockConfig;
  goalText?: string;
  endings?: Record<EndingType, RouteEndingMeta>;
  assets?: RouteAssetsConfig;
  boss: RouteBossConfig;
  possibleEvents: RandomEventId[];
  segments: SegmentConfig[];
}

export type RunMode = 'daily' | 'archive';

export interface RunContext {
  date: string;
  routeId: string;
  routeName: string;
  bossId: BikeId;
  bossName: string;
  mode: RunMode;
  isChallenge?: boolean;
}

export interface SegmentRuntime extends SegmentConfig {
  startX: number;
  endX: number;
  alleyCornerXs: number[];
}

export interface LaneInfo {
  index: number;
  centerX: number;
  width: number;
  /** 1 = top-to-bottom (southbound), -1 = bottom-to-top (northbound) */
  direction: 1 | -1;
  stopY: number;
  segmentId: number;
}

export interface StaticObstacleEntity {
  id: number;
  kind: ObstacleKind;
  x: number;
  y: number;
  width: number;
  height: number;
  segmentId: number;
  visual: Phaser.GameObjects.Container;
  temporary?: boolean;
  ttlSec?: number;
  maxTtlSec?: number;
  bossOwned?: boolean;
  /** Belongs to a parking row, so it never drives off on its own. */
  rowOwned?: boolean;
  /** Temporarily out of its row (toppled). */
  detached?: boolean;
  /** Visible but not solid. */
  ghost?: boolean;
  /** Sent flying by the raging player: neither visible nor solid any more. */
  kicked?: boolean;
  /** Lying on the ground: uses the fallen e-bike footprint. */
  fallen?: boolean;
}

export interface PickupEntity {
  id: number;
  kind: ItemKind;
  x: number;
  y: number;
  size: number;
  collected: boolean;
  visual: Phaser.GameObjects.Container;
  bobPhase: number;
}

export interface RunResult {
  ending: EndingType;
  elapsedRealSec: number;
  finalGameSeconds: number;
  heartsLeft: number;
  hitsTaken: number;
  helmetBlocks: number;
  nearMissCount: number;
  score: number;
  shoutCount: number;
  itemsCollected: Record<ItemKind, number>;
  triggeredEvent: RandomEventId | null;
  reachedSegment: number;
  firstHitSegment: number | null;
  bossEncountered: boolean;
  bossMovesDodged: number;
  bossMovesTotal: number;
  bossHitsTaken: number;
  bossPhase2Hits: number;
  bossPhase3Hits: number;
  bossPhase3Dodged: number;
  bossDefeated: boolean;
  bossLastGapEscape: boolean;
  toutsRepelled: number;
  timesBlocked: number;
  bikesSmashed: number;
  bikesToppled: number;
  maxCombo: number;
  crowdBumps: number;
  wavesCancelled: number;
  unlitHitsTaken: number;
  deliveryHitsTaken: number;
  date: string;
  startedDate?: string;
  routeId: string;
  routeName: string;
  mode: RunMode;
  isChallenge?: boolean;
  commuteStreak?: number;
}

export type TitleCondition =
  | 'zero_hit_fast'
  | 'no_items_on_time'
  | 'changfen_3_plus'
  | 'rainstorm_on_time'
  | 'near_miss_12_plus'
  | 'boss_phase2_zero_hit'
  | 'boss_phase3_all_dodged'
  | 'boss_last_gap'
  | 'touts_repelled_3'
  | 'never_blocked'
  | 'smashed_6'
  | 'toppled_3'
  | 'crowd_bumps_10'
  | 'waves_cancelled_2'
  | 'no_unlit_hit'
  | 'boss_zero_hit'
  | 'no_delivery_hit'
  | 'route_on_time'
  | 'boss_ko'
  | 'last_minute_on_time'
  | 'shout_over_10'
  | 'helmet_blocked'
  | 'saw_checkpoint'
  | 'first_hit_seg1'
  | 'ending_sick_leave'
  | 'ending_late'
  | 'fallback';

export interface TitleEntry {
  id: string;
  title: string;
  subtitle: string;
  priority: number;
  condition: TitleCondition;
  allowedEndings: EndingType[];
  routeIds?: string[];
  excludeRouteIds?: string[];
}

export interface RoastCondition {
  endings?: EndingType[];
  routeIds?: string[];
  excludeRouteIds?: string[];
  minNearMiss?: number;
  minSmashed?: number;
  maxNearMiss?: number;
  minHits?: number;
  maxHits?: number;
  minMinutesEarly?: number;
  maxMinutesEarly?: number;
  minChangfen?: number;
  minShout?: number;
  maxItems?: number;
  maxElapsedSec?: number;
}

export interface RoastTemplate {
  id: string;
  text: string;
  when?: RoastCondition;
}

export type ShareCardVariant = 'wechat' | 'xiaohongshu';

export interface TitlesConfig {
  fastTimeThresholdSec: number;
  lastMinuteThresholdSec: number;
  titles: TitleEntry[];
  roasts: RoastTemplate[];
}

export interface ShareConfig {
  authorName: string;
  authorUrl: string;
  gameUrl: string;
  displayUrl: string;
  cardFooterTip: string;
}

export interface ChallengeInfo {
  ending: EndingType;
  elapsedRealSec: number;
  hitsTaken: number;
  nearMissCount: number;
  date: string;
  routeId: string;
}

export interface BestRecord {
  ending: EndingType;
  elapsedRealSec: number;
  hitsTaken: number;
  nearMissCount: number;
  score: number;
  reachedSegment: number;
  title: string;
  savedAt: number;
  date?: string;
  routeId?: string;
  routeName?: string;
}

export interface PlayedRouteHistory {
  routeId: string;
  firstPlayedDate: string;
  lastPlayedDate: string;
  playedDates: string[];
  playCount: number;
}

export function hexToNumber(hex: string): number {
  return Number.parseInt(hex.replace('#', ''), 16);
}

/**
 * Maps ground-contact Y (foot/wheel bottom in world space) to a Phaser depth in [20, 40],
 * cleanly above road/landmarks (<=19) and below FX/weather/HUD (>=42).
 */
export function depthFromFootY(footY: number): number {
  return 20 + Math.max(0, Math.min(1000, footY)) * 0.02;
}

export function formatGameClock(totalGameSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalGameSeconds)) % 86400;
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

export function parseClockToSeconds(
  hhmm: string | undefined,
  fallbackSeconds: number,
): number {
  if (!hhmm) return fallbackSeconds;
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return fallbackSeconds;
  const h = Number.parseInt(match[1], 10);
  const m = Number.parseInt(match[2], 10);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallbackSeconds;
  return h * 3600 + m * 60;
}

export function getRouteClockBounds(
  route: Pick<RouteConfig, 'clock'>,
  fallbackClock: { startHour: number; startMinute: number; endHour: number; endMinute: number },
): { startSec: number; endSec: number; startLabel: string; endLabel: string } {
  const fallbackStart = fallbackClock.startHour * 3600 + fallbackClock.startMinute * 60;
  const fallbackEnd = fallbackClock.endHour * 3600 + fallbackClock.endMinute * 60;
  const startSec = parseClockToSeconds(route.clock?.start, fallbackStart);
  let endSec = parseClockToSeconds(route.clock?.end, fallbackEnd);
  if (endSec <= startSec) {
    endSec += 86400;
  }
  const startLabel = formatGameClock(startSec).slice(0, 5);
  const endLabel = formatGameClock(endSec).slice(0, 5);
  return { startSec, endSec, startLabel, endLabel };
}
