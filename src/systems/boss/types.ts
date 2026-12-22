import type Phaser from 'phaser';
import type {
  BossDropBehindConfig,
  BossShoutReactionConfig,
  SegmentRuntime,
} from '../../types';
import type { BikeEntity } from '../BikeSpawner';
import type { BubbleAvoidRect } from '../LineManager';
import type { BossParkingArena } from '../parking/BossParkingArena';
import type { WorldBuilder } from '../WorldBuilder';

export type BossDirectorState = 'idle' | 'intro' | 'phase' | 'transition' | 'done';

export type BossMoveState = 'telegraph' | 'active' | 'done';

export interface BossSafeZone {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BossHitResult {
  hitX: number;
  hitY: number;
  moveId: number;
  phaseIndex: number;
  source: 'sweep' | 'drop' | 'formation' | 'aimed_dash' | 'domino' | 'close_in' | 'encircle' | 'sound_wave';
  /** Set when the move only holds the player up for a while instead of costing a heart. */
  blockSec?: number;
  /** Set when the move only shoves the player sideways instead of costing a heart. */
  pushX?: number;
}

export interface BossMoveContext {
  scene: Phaser.Scene;
  world: WorldBuilder;
  segment: SegmentRuntime;
  bossName: string;
  arenaLeft: number;
  arenaRight: number;
  visibleLeft: number;
  visibleRight: number;
  playableTop: number;
  playableBottom: number;
  playerX: number;
  playerY: number;
  bossBike: BikeEntity;
  isBodyBusy: () => boolean;
  claimBossBody: (ownerMoveId: number, direction: 1 | -1) => void;
  releaseBossBody: (ownerMoveId: number) => void;
  getBikeHitbox: (bike: BikeEntity) => Phaser.Geom.Rectangle;
  showBossLine: (text: string) => void;
  spawnLinkedDrop: (
    parentMoveId: number,
    phaseIndex: number,
    x: number,
    y: number,
    cfg: BossDropBehindConfig,
    avoidZone: BossSafeZone,
  ) => void;
  onMoveHit: (hit: BossHitResult) => void;
}

export interface BossMoveInstance {
  readonly id: number;
  readonly type: 'sweep' | 'drop' | 'formation' | 'aimed_dash' | 'domino' | 'close_in' | 'encircle' | 'sound_wave';
  readonly phaseIndex: number;
  readonly state: BossMoveState;
  readonly safeZone: BossSafeZone;
  hasHitPlayer: boolean;
  update(dtSec: number, ctx: BossMoveContext): void;
  isTelegraphing(): boolean;
  isActive(): boolean;
  isBodyBusy(): boolean;
  hasStartedActive(): boolean;
  hasCrossedMidline(): boolean;
  hasSecondColumnStarted?(): boolean;
  /** Riders that are not the Boss himself light the road ahead too. */
  getHeadlight?(): { x: number; y: number; dir: 1 | -1 } | null;
  /** Sound waves only: shouted down by the player. */
  cancelWave?(): boolean;
  distanceToFront?(px: number, py: number): number;
  widenGap?(widenedGapPx: number): boolean;
  /** Pushes nearby riders back; returns how many. */
  repel?(px: number, py: number, radius: number, sec: number): number;
  /** Limits where the player's hit-box centre may go. */
  constrainPlayer?(x: number, y: number): { x: number; y: number };
  extendTelegraph(extraSec: number): boolean;
  checkPlayerHit(playerBox: Phaser.Geom.Rectangle, ctx: BossMoveContext): BossHitResult | null;
  getAvoidRects(): BubbleAvoidRect[];
  drawDebug(g: Phaser.GameObjects.Graphics, playerX: number, playerY: number): void;
  destroy(): void;
}

export interface BossHudSnapshot {
  visible: boolean;
  bossName: string;
  phaseCount: number;
  /** 0-based index of active phase, or phaseCount when defeated */
  phaseIndex: number;
  phaseName: string;
  inTransition: boolean;
  inIntro: boolean;
  defeated: boolean;
  movesDodged: number;
  movesTotal: number;
}

export interface BossRunStats {
  bossEncountered: boolean;
  bossMovesDodged: number;
  bossMovesTotal: number;
  bossHitsTaken: number;
  bossPhase2Hits: number;
  bossPhase3Hits: number;
  bossPhase3Dodged: number;
  bossDefeated: boolean;
  /** Reached the gate during the final race with only one gap left. */
  bossLastGapEscape: boolean;
}

export interface BossDirectorCallbacks {
  onFlashWarn?: (warnSec: number) => void;
  onFlash?: (blindSec: number) => void;
  onFlashCancel?: () => void;
  onFightStart: (bossName: string, phaseCount: number) => void;
  onPhaseTransition: (phaseIndex: number, phaseName: string, line: string) => void;
  onMoveDodged: (moveId: number, dodged: number, total: number) => void;
  onPlayerHitByBoss: (hit: BossHitResult) => void;
  onEmergencyPickup: (x: number, y: number) => void;
  onFightComplete: (stats: BossRunStats, zeroHitBonus: boolean) => void;
  onCameraLockChange: (locked: boolean) => void;
  onCameraShake: (durationMs: number, intensity: number) => void;
  onSquadVisibilityChange?: (hideLeadBody: boolean) => void;
}

export interface BossShoutReactionContext {
  moves: BossMoveInstance[];
  bossBike: BikeEntity | null;
  reaction: BossShoutReactionConfig;
  arena?: BossParkingArena;
  playerX: number;
  playerY: number;
}

export interface BossShoutReactionOutcome {
  triggered: boolean;
  label: string;
  affectedCount: number;
  /** Riders pushed back by the shout. */
  repelled?: number;
  wavesCancelled?: number;
}
