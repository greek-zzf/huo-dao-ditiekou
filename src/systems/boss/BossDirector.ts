import Phaser from 'phaser';
import type {
  BikeConfig,
  BossAimedDashMoveConfig,
  BossCloseInMoveConfig,
  BossDominoMoveConfig,
  BossEncircleMoveConfig,
  BossDropBehindConfig,
  BossDropMoveConfig,
  BossFormationMoveConfig,
  BossSoundWaveMoveConfig,
  BossSweepMoveConfig,
  BossWaveShape,
  RouteBossConfig,
  SegmentRuntime,
} from '../../types';
import { playSfx } from '../AssetManager';
import { addText } from '../TextStyle';
import type { BikeEntity, BikeSpawner } from '../BikeSpawner';
import type { BubbleAvoidRect } from '../LineManager';
import type { WorldBuilder } from '../WorldBuilder';
import {
  checkDuplicateMoveHit,
  MIN_SAFE_ZONE_PLAYER_DIST,
  checkSafeZonePlayerDistance,
  checkTelegraphDuration,
  distancePointToRect,
  pickSafeZoneRect,
} from './fairness';
import { AimedDashMove } from './moves/aimed_dash';
import { DominoMove } from './moves/domino';
import { CloseInMove, EncircleMove } from './moves/tout_moves';
import { DropMove, planDropWaveTargets } from './moves/drop';
import { FormationMove } from './moves/formation';
import { SoundWaveMove } from './moves/sound_wave';
import { SweepMove } from './moves/sweep';
import { applyBossShoutReaction } from './shoutReactions';
import type {
  BossDirectorCallbacks,
  BossDirectorState,
  BossHitResult,
  BossHudSnapshot,
  BossMoveContext,
  BossMoveInstance,
  BossRunStats,
  BossSafeZone,
  BossShoutReactionOutcome,
} from './types';

/** Player hit-box centre sits this far below the sprite centre. */
const PLAYER_HIT_OFFSET_Y = 16;

interface ActiveSweepTracker {
  move: BossMoveInstance;
  nextSpawned: boolean;
}

interface PendingLogicalMove {
  id: number;
  phaseIndex: number;
  hitPlayer: boolean;
  sweepDone: boolean;
  linkedDropIds: Set<number>;
  resolved: boolean;
}

export class BossDirector {
  private readonly scene: Phaser.Scene;
  private readonly bossConfig: RouteBossConfig;
  private readonly bossBikeConfig: BikeConfig;
  private readonly world: WorldBuilder;
  private readonly spawner: BikeSpawner;
  private readonly callbacks: BossDirectorCallbacks;

  private state: BossDirectorState = 'idle';
  private segment: SegmentRuntime | null = null;
  private bossBike: BikeEntity | null = null;
  private bodyOwnerMoveId: number | null = null;

  private currentPhaseIndex = 0;
  private stateTimerSec = 0;
  private phaseMoveEntryIndex = 0;
  private sweepSpawnedCount = 0;
  private sweepDirection: 1 | -1 = -1;
  private lastSweepTracker: ActiveSweepTracker | null = null;
  private dropWavesSpawned = 0;
  private dropWaveTimerSec = 0;
  private dropPhaseSettleTimerSec = 0;
  private waitingDropSettle = false;
  private formationSpawnedCount = 0;
  private lastFormationTracker: ActiveSweepTracker | null = null;
  private aimedDashSpawnedCount = 0;
  private aimedDashLaunchTimerSec = 0;
  private dominoSpawnedCount = 0;
  private toutSpawnedCount = 0;
  private waveSpawnedCount = 0;
  /** Seconds until the flash goes off; null when none is charging. */
  private flashTimerSec: number | null = null;
  private flashDone = false;
  private skipNextFlash = false;
  private waveTimerSec = 0;
  private lastWaveGapY: number | null = null;
  private phaseElapsedSec = 0;
  private lastGapEscape = false;

  private nextMoveId = 1;
  private activeMoves: BossMoveInstance[] = [];
  private logicalMoves = new Map<number, PendingLogicalMove>();
  private linkedDrops: DropMove[] = [];

  // Fairness / Stats
  private emergencyChangfenDropped = false;
  private pendingPhase3SafeZone: BossSafeZone | null = null;
  private encountered = false;
  private defeated = false;
  private movesDodged = 0;
  private readonly movesTotal: number;
  private bossHitsTaken = 0;
  private phase2Hits = 0;
  private phase3Hits = 0;
  private phase3Dodged = 0;

  // Dev timing metrics
  private fightElapsedSec = 0;
  private currentGapSec = 0;
  private maxGapSec = 0;
  private devMetricsReported = false;

  // Debug labels for safe zones
  private debugLabels: Phaser.GameObjects.Text[] = [];

  constructor(
    scene: Phaser.Scene,
    bossConfig: RouteBossConfig,
    bossBikeConfig: BikeConfig,
    world: WorldBuilder,
    spawner: BikeSpawner,
    callbacks: BossDirectorCallbacks,
  ) {
    this.scene = scene;
    this.bossConfig = bossConfig;
    this.bossBikeConfig = bossBikeConfig;
    this.world = world;
    this.spawner = spawner;
    this.callbacks = callbacks;

    this.movesTotal = this.computeTotalMoves(bossConfig);
    this.validateConfigFairness();
  }

  private computeTotalMoves(cfg: RouteBossConfig): number {
    let total = 0;
    for (const phase of cfg.phases) {
      for (const mv of phase.moves) {
        if (mv.type === 'sweep' || mv.type === 'aimed_dash' || mv.type === 'domino' || mv.type === 'encircle' || mv.type === 'sound_wave') {
          total += mv.count * (mv.type === 'sweep' && mv.wave ? 2 : 1);
        } else if (mv.type === 'close_in') {
          total += 1;
        } else if (mv.type === 'drop') {
          total += mv.waves;
        } else if (mv.type === 'formation') {
          total += mv.patterns.length;
        }
      }
    }
    return total;
  }

  private validateConfigFairness(): void {
    if (!import.meta.env.DEV) return;
    this.bossConfig.phases.forEach((phase, pIdx) => {
      for (const mv of phase.moves) {
        checkTelegraphDuration(`阶段${pIdx + 1}:${phase.name}:${mv.type}`, ("telegraphSec" in mv ? mv.telegraphSec : 1));
        if (mv.type === 'sweep' && mv.dropBehind) {
          checkTelegraphDuration(
            `阶段${pIdx + 1}:${phase.name}:dropBehind`,
            mv.dropBehind.telegraphSec,
          );
        }
      }
    });
  }

  public isStarted(): boolean {
    return this.state !== 'idle';
  }

  public isFightActive(): boolean {
    return this.state === 'intro' || this.state === 'phase' || this.state === 'transition';
  }

  public isTransitionInvulnerable(): boolean {
    return this.state === 'transition';
  }

  public isDefeated(): boolean {
    return this.defeated;
  }

  public getStats(): BossRunStats {
    return {
      bossEncountered: this.encountered,
      bossMovesDodged: this.movesDodged,
      bossMovesTotal: this.movesTotal,
      bossHitsTaken: this.bossHitsTaken,
      bossPhase2Hits: this.phase2Hits,
      bossPhase3Hits: this.phase3Hits,
      bossPhase3Dodged: this.phase3Dodged,
      bossDefeated: this.defeated,
      bossLastGapEscape: this.lastGapEscape,
    };
  }

  public getHudSnapshot(): BossHudSnapshot {
    const phaseCount = this.bossConfig.phases.length;
    const clampedIdx = Math.min(Math.max(0, this.currentPhaseIndex), Math.max(0, phaseCount - 1));
    const phase = this.bossConfig.phases[clampedIdx];
    return {
      visible: this.encountered,
      bossName: this.bossConfig.name,
      phaseCount,
      phaseIndex: this.defeated ? phaseCount : clampedIdx,
      phaseName: this.defeated ? '站口已开！' : phase?.name ?? '',
      inTransition: this.state === 'transition',
      inIntro: this.state === 'intro',
      defeated: this.defeated,
      movesDodged: this.movesDodged,
      movesTotal: this.movesTotal,
    };
  }

  public start(
    seg: SegmentRuntime,
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
  ): void {
    if (this.state !== 'idle') return;
    this.beginFight(seg, playerX, playerY, camLeft, camRight, -1);
  }

  /**
   * DEV jump helper:
   * - phaseIndex = -1 starts at intro (0-based phase 0 follows after 1.2s)
   * - phaseIndex = 0 | 1 | 2 jumps straight into that phase
   */
  public debugJumpToPhase(
    phaseIndex: number,
    seg: SegmentRuntime,
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
    playerHearts: number,
  ): void {
    this.reset();
    this.world.bossParking?.reset();
    this.beginFight(seg, playerX, playerY, camLeft, camRight, phaseIndex, playerHearts);
  }

  private beginFight(
    seg: SegmentRuntime,
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
    directPhaseIndex: number,
    playerHearts = 3,
  ): void {
    this.segment = seg;
    this.encountered = true;
    this.defeated = false;
    this.devMetricsReported = false;
    this.fightElapsedSec = 0;
    this.currentGapSec = 0;
    this.maxGapSec = 0;
    this.movesDodged = 0;
    this.bossHitsTaken = 0;
    this.phase2Hits = 0;
    this.phase3Hits = 0;
    this.phase3Dodged = 0;
    this.emergencyChangfenDropped = false;
    this.pendingPhase3SafeZone = null;
    this.lastGapEscape = false;

    this.spawner.setBossFightActive(true);
    this.callbacks.onCameraLockChange(true);
    this.callbacks.onFightStart(this.bossConfig.name, this.bossConfig.phases.length);

    const cfg = this.bossBikeConfig;
    const spawnX = this.world.bossArenaRightX + cfg.width / 2 + 90;
    const spawnY = Phaser.Math.Clamp(
      playerY,
      seg.playableTop + cfg.height / 2 + 8,
      Math.max(seg.playableTop + cfg.height / 2 + 12, seg.playableBottom - cfg.height / 2 - 8),
    );
    this.bossBike = this.spawner.createBossEntity(cfg, spawnX, spawnY, seg.id);
    this.bossBike.state = 'boss_intro';

    const firstPhase = this.bossConfig.phases[0];
    if (directPhaseIndex < 0) {
      this.state = 'intro';
      this.currentPhaseIndex = 0;
      this.stateTimerSec = this.bossConfig.introSec;
      if (firstPhase?.line) {
        this.spawner.attachBossSpeechBubble(this.bossBike, firstPhase.line);
      }
      playSfx(this.scene, cfg.sfx, { volume: 0.75 });
    } else {
      const clampedPhase = Phaser.Math.Clamp(directPhaseIndex, 0, this.bossConfig.phases.length - 1);
      this.bossBike.x = this.world.bossArenaRightX - cfg.width * 0.48;
      this.maybeDropEmergencyChangfen(clampedPhase, seg, playerX, playerY, camLeft, camRight, playerHearts);
      this.enterPhase(clampedPhase, playerX, playerY, camLeft, camRight);
    }
  }

  /** Lets a ring move hold the player's hit-box centre inside it. */
  public constrainPlayer(x: number, y: number): { x: number; y: number } {
    let out = { x, y };
    for (const m of this.activeMoves) out = m.constrainPlayer?.(out.x, out.y) ?? out;
    return out;
  }

  public onPlayerShout(playerX: number, playerY: number): BossShoutReactionOutcome {
    if (!this.isFightActive()) {
      return { triggered: false, label: '', affectedCount: 0 };
    }
    if (this.bossConfig.shoutReaction.type === 'cancel_flash' && this.cancelFlash()) {
      if (this.bossBike && this.bossConfig.shoutLine) {
        this.spawner.attachBossSpeechBubble(this.bossBike, this.bossConfig.shoutLine);
      }
      return { triggered: true, label: '扰民啦！不闪了', affectedCount: 1 };
    }
    const allTelegraphMoves: BossMoveInstance[] = [
      ...this.activeMoves,
      ...this.linkedDrops,
    ];
    if (this.bossConfig.shoutLine && this.bossBike) {
      this.spawner.attachBossSpeechBubble(this.bossBike, this.bossConfig.shoutLine);
    }
    return applyBossShoutReaction({
      moves: allTelegraphMoves,
      bossBike: this.bossBike,
      reaction: this.bossConfig.shoutReaction,
      arena: this.world.bossParking,
      playerX,
      playerY,
    });
  }

  public update(
    dtSec: number,
    playerX: number,
    playerY: number,
    playerBox: Phaser.Geom.Rectangle,
    playerHearts: number,
    camLeft: number,
    camRight: number,
  ): void {
    if (this.state === 'idle') return;

    if (this.state === 'done') {
      this.updateOutOfPower(dtSec, playerX, playerY);
      return;
    }

    if (!this.segment || !this.bossBike) return;

    this.fightElapsedSec += dtSec;
    const ctx = this.buildContext(playerX, playerY, camLeft, camRight);

    if (this.state === 'intro') {
      const targetX = this.world.bossArenaRightX - this.bossBike.visualWidth / 2 - 20;
      this.bossBike.x = Phaser.Math.Linear(this.bossBike.x, targetX, Math.min(1, dtSec * 5));
      this.stateTimerSec -= dtSec;
      if (this.stateTimerSec <= 0) {
        this.enterPhase(0, playerX, playerY, camLeft, camRight);
      }
      return;
    }

    if (this.state === 'transition') {
      this.stateTimerSec -= dtSec;
      // Park Boss visibly inside arena edge away from player during invulnerable transition
      const parkRight = playerX <= (ctx.visibleLeft + ctx.visibleRight) / 2;
      const targetDir: 1 | -1 = parkRight ? -1 : 1;
      if (this.bossBike.direction !== targetDir) {
        this.spawner.flipBikeDirection(this.bossBike);
      }
      const edgeX = parkRight
        ? ctx.visibleRight - this.bossBike.visualWidth * 0.55 - 12
        : ctx.visibleLeft + this.bossBike.visualWidth * 0.55 + 12;
      this.bossBike.x = Phaser.Math.Linear(this.bossBike.x, edgeX, Math.min(1, dtSec * 6));
      if (this.stateTimerSec <= 0) {
        this.enterPhase(this.currentPhaseIndex, playerX, playerY, camLeft, camRight);
      }
      return;
    }

    // state === 'phase'
    if (this.bossConfig.phases[this.currentPhaseIndex]?.gateRace && playerX > this.world.bossGateX) {
      this.completeByEscape();
      return;
    }
    this.updateActivePhase(dtSec, ctx, playerBox, playerHearts);
  }

  private enterPhase(
    phaseIndex: number,
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
  ): void {
    this.currentPhaseIndex = phaseIndex;
    this.state = 'phase';
    this.phaseElapsedSec = 0;
    this.phaseMoveEntryIndex = 0;
    this.sweepSpawnedCount = 0;
    this.sweepDirection = -1;
    this.lastSweepTracker = null;
    this.dropWavesSpawned = 0;
    this.dropWaveTimerSec = 0;
    this.dropPhaseSettleTimerSec = 0;
    this.waitingDropSettle = false;
    this.formationSpawnedCount = 0;
    this.lastFormationTracker = null;
    this.aimedDashSpawnedCount = 0;
    this.aimedDashLaunchTimerSec = 0;
    this.dominoSpawnedCount = 0;
    this.toutSpawnedCount = 0;
    this.flashTimerSec = null;
    this.flashDone = false;
    this.waveSpawnedCount = 0;
    this.waveTimerSec = 0;
    this.lastWaveGapY = null;
    this.currentGapSec = 0;

    if (!this.segment || !this.bossBike) return;
    const phase = this.bossConfig.phases[phaseIndex];
    if (!phase) {
      this.completeFight();
      return;
    }

    if (phase.gateRace) {
      this.world.unlockBossGate();
      this.world.bossParking?.startRace(phase.gateRace.closeAfterSec, phase.gateRace.warnSec);
    }

    const firstMoveType = phase.moves[0]?.type;
    const isSquadMove = ['formation', 'aimed_dash', 'close_in', 'encircle'].includes(firstMoveType ?? '');
    this.setBossBodyVisible(!isSquadMove);
    this.bossBike.countdownTag?.setVisible(!isSquadMove);
    this.callbacks.onSquadVisibilityChange?.(isSquadMove);

    const ctx = this.buildContext(playerX, playerY, camLeft, camRight);
    this.spawnCurrentMoveEntryIfNeeded(ctx);
  }

  private beginTransitionToPhase(
    nextPhaseIndex: number,
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
    playerHearts: number,
  ): void {
    const nextPhase = this.bossConfig.phases[nextPhaseIndex];
    if (!nextPhase || !this.segment || !this.bossBike) {
      this.completeFight();
      return;
    }

    this.clearActiveMoveVisuals();
    if (nextPhaseIndex >= 2) {
      // Clear leftover P2 temporary obstacles so P3 safe zone & emergency changfen stay unobstructed
      this.world.clearBossObstacles();
    }

    this.currentPhaseIndex = nextPhaseIndex;
    this.state = 'transition';
    this.stateTimerSec = this.bossConfig.transitionSec;
    this.currentGapSec = 0;

    // Show the lead Boss body cleanly during transition so phase line & reaction are visible
    this.setBossBodyVisible(true);
    this.bossBike.countdownTag?.setVisible(true);
    this.callbacks.onSquadVisibilityChange?.(false);

    this.spawner.attachBossSpeechBubble(this.bossBike, nextPhase.line);
    this.callbacks.onCameraShake(220, 0.008);
    this.callbacks.onPhaseTransition(nextPhaseIndex, nextPhase.name, nextPhase.line);

    this.maybeDropEmergencyChangfen(
      nextPhaseIndex,
      this.segment,
      playerX,
      playerY,
      camLeft,
      camRight,
      playerHearts,
    );
  }

  private maybeDropEmergencyChangfen(
    phaseIndex: number,
    seg: SegmentRuntime,
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
    playerHearts: number,
  ): void {
    if (phaseIndex !== 2 || this.emergencyChangfenDropped || playerHearts !== 1) return;
    this.emergencyChangfenDropped = true;

    const arena = this.world.bossParking;
    if (arena) {
      // Parked rows fill the arena, so drop it in the player's own lane on the way to the gate
      const laneY = arena.laneCenterY(arena.laneAt(playerY + PLAYER_HIT_OFFSET_Y));
      const dropX = Math.min(arena.sweepRight - 60, playerX + MIN_SAFE_ZONE_PLAYER_DIST + 40);
      this.callbacks.onEmergencyPickup(dropX, laneY);
      return;
    }

    const visLeft = Math.max(this.world.bossArenaLeftX, camLeft);
    const visRight = Math.min(this.world.bossArenaRightX, camRight);
    const approxBandHalf = (this.bossBikeConfig.height * 0.85 * this.bossBikeConfig.hitboxScale[1]) / 2 + 8;
    const zone = pickSafeZoneRect({
      visibleLeft: visLeft,
      visibleRight: visRight,
      playableTop: seg.playableTop,
      playableBottom: seg.playableBottom,
      playerX,
      playerY,
      phaseIndex: 2,
      zoneWidth: 124,
      zoneHeight: 100,
      forbiddenBand: {
        top: playerY - approxBandHalf,
        bottom: playerY + approxBandHalf,
      },
    });
    checkSafeZonePlayerDistance(2, '阶段3-紧急肠粉安全区', zone, playerX, playerY);
    this.pendingPhase3SafeZone = zone;
    this.callbacks.onEmergencyPickup(zone.x + zone.width / 2, zone.y + zone.height / 2);
  }

  private updateActivePhase(
    dtSec: number,
    ctx: BossMoveContext,
    playerBox: Phaser.Geom.Rectangle,
    playerHearts: number,
  ): void {
    const phase = this.bossConfig.phases[this.currentPhaseIndex];
    const moveEntry = phase?.moves[this.phaseMoveEntryIndex];
    if (!phase || !moveEntry) {
      this.advanceAfterPhase(ctx, playerHearts);
      return;
    }

    // 1. Schedule next sweep / drop / formation / aimed_dash according to phase rhythm
    if (moveEntry.type === 'sweep') {
      this.tickSweepScheduler(moveEntry, ctx);
    } else if (moveEntry.type === 'drop') {
      this.tickDropScheduler(moveEntry, dtSec, ctx);
    } else if (moveEntry.type === 'formation') {
      this.tickFormationScheduler(moveEntry, ctx);
    } else if (moveEntry.type === 'aimed_dash') {
      this.tickAimedDashScheduler(moveEntry, dtSec, ctx);
    } else if (moveEntry.type === 'domino') {
      this.tickDominoScheduler(moveEntry, ctx);
    } else if (moveEntry.type === 'close_in' || moveEntry.type === 'encircle') {
      this.tickToutScheduler(moveEntry, ctx);
    } else if (moveEntry.type === 'flash') {
      this.tickFlash(moveEntry.blindSec, dtSec);
    } else if (moveEntry.type === 'sound_wave') {
      this.waveTimerSec -= dtSec;
      this.tickWaveScheduler(moveEntry, ctx);
    }

    // Keep Boss visibly perched at the far arena edge during non-body phases (e.g. drop rain)
    if (this.bodyOwnerMoveId === null && moveEntry.type === 'drop' && this.bossBike) {
      const parkRight = ctx.playerX <= (ctx.visibleLeft + ctx.visibleRight) / 2;
      const targetDir: 1 | -1 = parkRight ? -1 : 1;
      if (this.bossBike.direction !== targetDir) {
        this.spawner.flipBikeDirection(this.bossBike);
      }
      const edgeX = parkRight
        ? ctx.visibleRight - this.bossBike.visualWidth * 0.55 - 12
        : ctx.visibleLeft + this.bossBike.visualWidth * 0.55 + 12;
      this.bossBike.x = Phaser.Math.Linear(this.bossBike.x, edgeX, Math.min(1, dtSec * 4));
    }

    // The loudspeaker stays parked in front of the gate while it blares
    if (moveEntry.type === 'sound_wave' && this.bossBike) {
      if (this.bossBike.direction !== -1) this.spawner.flipBikeDirection(this.bossBike);
      const k = Math.min(1, dtSec * 7);
      this.bossBike.x = Phaser.Math.Linear(this.bossBike.x, this.wavePerch(ctx).x, k);
      this.bossBike.y = Phaser.Math.Linear(this.bossBike.y, this.wavePerch(ctx).y, k);
      this.bossBike.vx = 0;
    }

    let nextWave: SoundWaveMove | null = null;
    let nextWaveDist = Infinity;
    for (const move of this.activeMoves) {
      if (!(move instanceof SoundWaveMove) || !move.isIncoming()) continue;
      move.showLane = false;
      const dist = move.distanceToFront(ctx.playerX, ctx.playerY);
      if (dist < nextWaveDist) {
        nextWave = move;
        nextWaveDist = dist;
      }
    }
    if (nextWave) nextWave.showLane = true;

    // 2. Update all active moves and linked sub-drops
    for (const move of this.activeMoves) {
      move.update(dtSec, ctx);
      const logical = this.logicalMoves.get(move.id);
      if (!logical?.hitPlayer) {
        const hit = move.checkPlayerHit(playerBox, ctx);
        if (hit) {
          this.recordMoveHit(hit);
        }
      }
    }
    for (const drop of this.linkedDrops) {
      drop.update(dtSec, ctx);
      const hit = drop.checkPlayerHit(playerBox, ctx);
      if (hit) {
        this.recordMoveHit(hit);
      }
    }

    // 3. Track DEV max gap ("既没有预警、也没有招在动的最长时间，开场和转阶段不算")
    const hasHazard =
      this.flashTimerSec !== null ||
      this.activeMoves.some((m) => m.isTelegraphing() || m.isActive()) ||
      this.linkedDrops.some((d) => d.isTelegraphing() || d.isActive());
    if (!hasHazard) {
      this.currentGapSec += dtSec;
      this.maxGapSec = Math.max(this.maxGapSec, this.currentGapSec);
    } else {
      this.currentGapSec = 0;
    }

    // 4. Clean up finished moves & resolve dodge scoring
    for (let i = this.activeMoves.length - 1; i >= 0; i--) {
      const m = this.activeMoves[i];
      if (m.state === 'done') {
        const logical = this.logicalMoves.get(m.id);
        if (logical) {
          logical.sweepDone = true;
          this.tryResolveLogicalMove(logical);
        }
        m.destroy();
        this.activeMoves.splice(i, 1);
      }
    }
    for (let i = this.linkedDrops.length - 1; i >= 0; i--) {
      const d = this.linkedDrops[i];
      if (d.state === 'done') {
        for (const logical of this.logicalMoves.values()) {
          if (logical.linkedDropIds.delete(d.id)) {
            this.tryResolveLogicalMove(logical);
            break;
          }
        }
        d.destroy();
        this.linkedDrops.splice(i, 1);
      }
    }

    this.phaseElapsedSec += dtSec;

    // 5. Check if current move entry finished
    let entryDone = false;
    if (moveEntry.type === 'sweep') {
      entryDone =
        this.sweepSpawnedCount >= moveEntry.count &&
        this.activeMoves.length === 0 &&
        this.linkedDrops.length === 0;
    } else if (moveEntry.type === 'drop') {
      entryDone =
        this.dropWavesSpawned >= moveEntry.waves &&
        this.activeMoves.length === 0 &&
        !this.waitingDropSettle;
    } else if (moveEntry.type === 'formation') {
      entryDone =
        this.formationSpawnedCount >= moveEntry.patterns.length &&
        this.activeMoves.length === 0;
    } else if (moveEntry.type === 'aimed_dash') {
      entryDone =
        this.aimedDashSpawnedCount >= moveEntry.count &&
        this.activeMoves.length === 0;
    } else if (moveEntry.type === 'domino') {
      entryDone =
        this.dominoSpawnedCount >= moveEntry.count &&
        this.activeMoves.length === 0;
    } else if (moveEntry.type === 'close_in' || moveEntry.type === 'encircle') {
      entryDone =
        this.toutSpawnedCount >= (moveEntry.type === 'encircle' ? moveEntry.count : 1) &&
        this.activeMoves.length === 0;
    } else if (moveEntry.type === 'flash') {
      entryDone = this.flashDone;
    } else if (moveEntry.type === 'sound_wave') {
      entryDone = this.waveSpawnedCount >= moveEntry.count && this.activeMoves.length === 0;
    }

    const raceStillOn =
      phase.gateRace !== undefined && this.phaseElapsedSec < phase.gateRace.minDurationSec;
    if (entryDone && raceStillOn && this.phaseMoveEntryIndex >= phase.moves.length - 1) {
      return;
    }

    if (entryDone) {
      this.phaseMoveEntryIndex += 1;
      this.sweepSpawnedCount = 0;
      this.lastSweepTracker = null;
      this.dropWavesSpawned = 0;
      this.dropWaveTimerSec = 0;
      this.waitingDropSettle = false;
      this.formationSpawnedCount = 0;
      this.lastFormationTracker = null;
      this.aimedDashSpawnedCount = 0;
      this.aimedDashLaunchTimerSec = 0;
      this.dominoSpawnedCount = 0;

      if (this.phaseMoveEntryIndex >= phase.moves.length) {
        this.advanceAfterPhase(ctx, playerHearts);
      } else {
        this.spawnCurrentMoveEntryIfNeeded(ctx);
      }
    }
  }

  private advanceAfterPhase(ctx: BossMoveContext, playerHearts: number): void {
    if (this.currentPhaseIndex + 1 < this.bossConfig.phases.length) {
      this.beginTransitionToPhase(
        this.currentPhaseIndex + 1,
        ctx.playerX,
        ctx.playerY,
        ctx.visibleLeft,
        ctx.visibleRight,
        playerHearts,
      );
    } else {
      this.completeFight();
    }
  }

  private spawnCurrentMoveEntryIfNeeded(ctx: BossMoveContext): void {
    const phase = this.bossConfig.phases[this.currentPhaseIndex];
    const entry = phase?.moves[this.phaseMoveEntryIndex];
    if (!entry) return;

    // Phases that mix flashes and dashes: the Boss himself hides while his dash is on screen
    if (phase.moves.some((m) => m.type === 'flash')) {
      const dashing = entry.type === 'aimed_dash';
      this.setBossBodyVisible(!dashing);
      this.callbacks.onSquadVisibilityChange?.(dashing);
    }

    if (entry.type === 'sweep') {
      this.spawnSweep(entry, ctx);
    } else if (entry.type === 'drop') {
      this.spawnDropWave(entry, ctx);
      this.dropWaveTimerSec = entry.waveIntervalSec;
    } else if (entry.type === 'formation') {
      this.spawnFormation(entry, ctx);
    } else if (entry.type === 'aimed_dash') {
      this.spawnAimedDash(entry, ctx);
      this.aimedDashLaunchTimerSec = entry.launchIntervalSec;
    } else if (entry.type === 'domino') {
      this.tickDominoScheduler(entry, ctx);
    } else if (entry.type === 'close_in' || entry.type === 'encircle') {
      this.tickToutScheduler(entry, ctx);
    } else if (entry.type === 'flash') {
      this.startFlash(entry.warnSec);
    } else if (entry.type === 'sound_wave') {
      this.tickWaveScheduler(entry, ctx);
    }
  }

  private tickSweepScheduler(entry: BossSweepMoveConfig, ctx: BossMoveContext): void {
    if (this.sweepSpawnedCount >= entry.count) return;
    const prev = this.lastSweepTracker;
    if (!prev) {
      this.spawnSweep(entry, ctx);
      return;
    }
    if (prev.nextSpawned) return;

    const shouldTelegraphNext =
      entry.nextTelegraphAt === 'dash_start'
        ? prev.move.hasStartedActive()
        : prev.move.hasCrossedMidline();

    if (shouldTelegraphNext) {
      prev.nextSpawned = true;
      this.spawnSweep(entry, ctx);
    }
  }

  private spawnSweep(entry: BossSweepMoveConfig, ctx: BossMoveContext): void {
    const moveId = this.nextMoveId++;
    this.sweepSpawnedCount += 1;

    const dir = this.sweepDirection;
    this.sweepDirection = (dir * -1) as 1 | -1;

    let safeOverride = this.pendingPhase3SafeZone ?? undefined;
    this.pendingPhase3SafeZone = null;

    // Parked-bike arena: sweep a whole lane and make sure a gap next to it is open
    const arena = entry.lanes ? this.world.bossParking : undefined;
    let bandCenterY: number | undefined;
    if (arena) {
      const hitY = ctx.playerY + PLAYER_HIT_OFFSET_Y;
      const lane = entry.lanes === 'outer' ? arena.outerLaneAt(hitY) : arena.laneAt(hitY);
      bandCenterY = arena.laneCenterY(lane);
      if (lane === arena.laneAt(hitY)) {
        safeOverride = arena.openEscape(
          lane,
          ctx.playerX,
          this.currentPhaseIndex >= 1 ? MIN_SAFE_ZONE_PLAYER_DIST : 60,
          ctx.visibleLeft,
          Math.min(ctx.visibleRight, arena.sweepRight),
          this.sweepSpawnedCount % 2 === 0,
        );
      } else {
        safeOverride = arena.laneRect(arena.laneAt(hitY), ctx.playerX - 62, 124);
      }
    }

    const move = new SweepMove(ctx, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      roundInPhase: this.sweepSpawnedCount,
      totalInPhase: entry.count,
      direction: dir,
      telegraphSec: entry.telegraphSec,
      speed: entry.speed,
      dropBehind: entry.dropBehind,
      safeZoneOverride: safeOverride,
      bandCenterY,
      rightLimitX: arena?.sweepRight,
      skipDistanceWarn: Boolean(safeOverride),
      label: `阶段${this.currentPhaseIndex + 1}-横扫${this.sweepSpawnedCount}`,
    });

    this.logicalMoves.set(moveId, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      hitPlayer: false,
      sweepDone: false,
      linkedDropIds: new Set<number>(),
      resolved: false,
    });
    this.activeMoves.push(move);
    if (entry.wave) {
      // The gap opens on the side of the red lane where the safe zone is
      const zone = move.safeZone;
      const half = entry.wave.gapPx / 2;
      this.pushWave(ctx, entry.wave, {
        telegraphSec: entry.telegraphSec,
        gapY: Phaser.Math.Clamp(
          zone.y + zone.height / 2,
          ctx.playableTop + half + 8,
          ctx.playableBottom - half - 4,
        ),
        sourceX: dir === -1 ? ctx.arenaRight - 60 : ctx.arenaLeft + 60,
        sourceY: this.bossBike?.y ?? ctx.playerY,
      });
    }
    this.lastSweepTracker = { move, nextSpawned: false };
  }

  private setBossBodyVisible(visible: boolean): void {
    this.bossBike?.visualRoot.setVisible(visible);
    this.bossBike?.shadow.setVisible(visible);
  }

  private startFlash(warnSec: number): void {
    this.flashDone = false;
    if (this.skipNextFlash) {
      this.skipNextFlash = false;
      this.flashDone = true;
      return;
    }
    this.flashTimerSec = warnSec;
    this.callbacks.onFlashWarn?.(warnSec);
  }

  private tickFlash(blindSec: number, dtSec: number): void {
    if (this.flashTimerSec === null) return;
    this.flashTimerSec -= dtSec;
    if (this.flashTimerSec > 0) return;
    this.flashTimerSec = null;
    this.flashDone = true;
    this.callbacks.onFlash?.(blindSec);
  }

  /** Shouting “扰民啦”: stops the flash that is charging, or else the next one. */
  private cancelFlash(): boolean {
    if (this.flashTimerSec !== null) {
      this.flashTimerSec = null;
      this.flashDone = true;
      this.callbacks.onFlashCancel?.();
      return true;
    }
    if (this.skipNextFlash) return false;
    const left = this.bossConfig.phases.some((phase, i) =>
      phase.moves.some(
        (m, k) =>
          m.type === 'flash' &&
          (i > this.currentPhaseIndex || (i === this.currentPhaseIndex && k > this.phaseMoveEntryIndex)),
      ),
    );
    this.skipNextFlash = left;
    return left;
  }

  /** Headlights of the Boss and his dashes, for routes at night. */
  public getHeadlights(): Array<{ x: number; y: number; dir: 1 | -1; aiming: boolean }> {
    const out: Array<{ x: number; y: number; dir: 1 | -1; aiming: boolean }> = [];
    if (this.bossBike?.visualRoot.visible) {
      out.push({
        x: this.bossBike.x,
        y: this.bossBike.y + this.bossBike.visualHeight * 0.28,
        dir: this.bossBike.direction,
        aiming: this.bossBike.state === 'boss_telegraph',
      });
    }
    for (const move of this.activeMoves) {
      const light = move.getHeadlight?.();
      if (light) out.push({ ...light, aiming: move.isTelegraphing() });
    }
    return out;
  }

  private wavePerch(ctx: BossMoveContext): { x: number; y: number } {
    const bike = this.bossBike!;
    return {
      x: ctx.visibleRight - bike.visualWidth * 0.55 - 12,
      y: (ctx.playableTop + ctx.playableBottom) / 2 - bike.visualHeight * 0.2,
    };
  }

  private tickWaveScheduler(entry: BossSoundWaveMoveConfig, ctx: BossMoveContext): void {
    if (this.waveSpawnedCount >= entry.count || this.waveTimerSec > 0) return;
    this.waveTimerSec = entry.intervalSec;
    this.waveSpawnedCount += 1;
    const lo = ctx.playableTop + entry.gapPx / 2 + 12;
    const hi = ctx.playableBottom - entry.gapPx / 2 - 6;
    // Each gap sits well away from the previous one; the first is on the far side of the player
    const from = this.lastWaveGapY ?? ctx.playerY + PLAYER_HIT_OFFSET_Y;
    const far = from > (lo + hi) / 2 ? lo : hi;
    const gapY = this.waveSpawnedCount % 3 === 0 ? Phaser.Math.Linear(from, far, 0.7) : far;
    this.lastWaveGapY = gapY;
    const perch = this.wavePerch(ctx);
    const first = this.waveSpawnedCount === 1;
    this.pushWave(ctx, entry, {
      telegraphSec: first ? entry.telegraphSec : Math.min(entry.telegraphSec, entry.intervalSec),
      gapY,
      sourceX: perch.x - this.bossBike!.visualWidth * 0.42,
      sourceY: perch.y,
      bannerText: first ? '喇叭声波！站进绿色缺口' : undefined,
    });
  }

  private pushWave(
    ctx: BossMoveContext,
    shape: BossWaveShape,
    at: { telegraphSec: number; gapY: number; sourceX: number; sourceY: number; bannerText?: string },
  ): void {
    const moveId = this.nextMoveId++;
    this.activeMoves.push(
      new SoundWaveMove(ctx, {
        id: moveId,
        phaseIndex: this.currentPhaseIndex,
        expandSpeed: shape.expandSpeed,
        pushPx: shape.pushPx,
        gapPx: shape.gapPx,
        ...at,
        label: `阶段${this.currentPhaseIndex + 1}-声波${moveId}`,
      }),
    );
    this.logicalMoves.set(moveId, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      hitPlayer: false,
      sweepDone: false,
      linkedDropIds: new Set<number>(),
      resolved: false,
    });
  }

  private tickToutScheduler(
    entry: BossCloseInMoveConfig | BossEncircleMoveConfig,
    ctx: BossMoveContext,
  ): void {
    const total = entry.type === 'encircle' ? entry.count : 1;
    if (this.toutSpawnedCount >= total || this.activeMoves.length > 0) return;
    const moveId = this.nextMoveId++;
    this.toutSpawnedCount += 1;
    const base = {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      telegraphSec: entry.telegraphSec,
      blockSec: entry.blockSec,
      label: `阶段${this.currentPhaseIndex + 1}-${entry.type}${this.toutSpawnedCount}`,
    };
    const move =
      entry.type === 'close_in'
        ? new CloseInMove(ctx, { ...base, durationSec: entry.durationSec, speed: entry.speed })
        : new EncircleMove(ctx, {
            ...entry,
            ...base,
            roundInPhase: this.toutSpawnedCount,
            totalInPhase: total,
          });
    this.logicalMoves.set(moveId, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      hitPlayer: false,
      sweepDone: false,
      linkedDropIds: new Set<number>(),
      resolved: false,
    });
    this.activeMoves.push(move);
  }

  private tickDominoScheduler(entry: BossDominoMoveConfig, ctx: BossMoveContext): void {
    const arena = this.world.bossParking;
    if (!arena || this.dominoSpawnedCount >= entry.count) return;
    // One row at a time: the next one starts once the last bike of the previous one is down
    if (this.activeMoves.some((m) => m.type === 'domino' && m.state !== 'done')) return;

    const moveId = this.nextMoveId++;
    this.dominoSpawnedCount += 1;
    const move = new DominoMove(ctx, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      roundInPhase: this.dominoSpawnedCount,
      totalInPhase: entry.count,
      telegraphSec: entry.telegraphSec,
      fallIntervalSec: entry.fallIntervalSec,
      arena,
      playerHitY: ctx.playerY + PLAYER_HIT_OFFSET_Y,
      label: `阶段${this.currentPhaseIndex + 1}-多米诺${this.dominoSpawnedCount}`,
    });
    this.logicalMoves.set(moveId, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      hitPlayer: false,
      sweepDone: false,
      linkedDropIds: new Set<number>(),
      resolved: false,
    });
    this.activeMoves.push(move);
  }

  private tickFormationScheduler(
    entry: BossFormationMoveConfig,
    ctx: BossMoveContext,
  ): void {
    if (this.formationSpawnedCount >= entry.patterns.length) return;
    const prev = this.lastFormationTracker;
    if (!prev) {
      this.spawnFormation(entry, ctx);
      return;
    }
    if (prev.nextSpawned) return;

    const trigger = entry.nextTelegraphAt ?? 'midline';
    const shouldTelegraphNext =
      trigger === 'dash_start'
        ? prev.move.hasStartedActive()
        : trigger === 'second_column'
          ? Boolean(prev.move.hasSecondColumnStarted?.() ?? prev.move.hasCrossedMidline())
          : prev.move.hasCrossedMidline();

    if (shouldTelegraphNext) {
      prev.nextSpawned = true;
      this.spawnFormation(entry, ctx);
    }
  }

  private spawnFormation(entry: BossFormationMoveConfig, ctx: BossMoveContext): void {
    const pattern = entry.patterns[this.formationSpawnedCount];
    if (!pattern) return;

    const moveId = this.nextMoveId++;
    this.formationSpawnedCount += 1;

    const move = new FormationMove(ctx, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      roundInPhase: this.formationSpawnedCount,
      totalInPhase: entry.patterns.length,
      pattern,
      riderCount: entry.riderCount ?? 5,
      telegraphSec: entry.telegraphSec,
      speed: entry.speed,
      gapPx: entry.gapPx,
      widenedGapPx: entry.widenedGapPx ?? Math.max(entry.gapPx, 160),
      secondColumnDelaySec: entry.secondColumnDelaySec ?? 0.7,
      vOffsetPx: entry.vOffsetPx ?? 54,
      label: `阶段${this.currentPhaseIndex + 1}-阵型${this.formationSpawnedCount}(${pattern})`,
    });

    this.logicalMoves.set(moveId, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      hitPlayer: false,
      sweepDone: false,
      linkedDropIds: new Set<number>(),
      resolved: false,
    });
    this.activeMoves.push(move);
    this.lastFormationTracker = { move, nextSpawned: false };
  }

  private tickAimedDashScheduler(
    entry: BossAimedDashMoveConfig,
    dtSec: number,
    ctx: BossMoveContext,
  ): void {
    if (this.aimedDashSpawnedCount >= entry.count) return;
    this.aimedDashLaunchTimerSec -= dtSec;
    if (this.aimedDashLaunchTimerSec <= 0) {
      this.spawnAimedDash(entry, ctx);
      this.aimedDashLaunchTimerSec += entry.launchIntervalSec;
    }
  }

  private spawnAimedDash(entry: BossAimedDashMoveConfig, ctx: BossMoveContext): void {
    const moveId = this.nextMoveId++;
    this.aimedDashSpawnedCount += 1;
    const playerOnLeft = ctx.playerX <= (ctx.visibleLeft + ctx.visibleRight) / 2;
    const fromRight = entry.fromFarSide ? playerOnLeft : this.aimedDashSpawnedCount % 2 === 1;
    const dir: 1 | -1 = fromRight ? -1 : 1;

    const move = new AimedDashMove(ctx, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      roundInPhase: this.aimedDashSpawnedCount,
      totalInPhase: entry.count,
      direction: dir,
      telegraphSec: entry.telegraphSec,
      speed: entry.speed,
      warnLineWidth: entry.warnLineWidth ?? 3,
      label: `阶段${this.currentPhaseIndex + 1}-点名冲刺${this.aimedDashSpawnedCount}`,
    });

    this.logicalMoves.set(moveId, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      hitPlayer: false,
      sweepDone: false,
      linkedDropIds: new Set<number>(),
      resolved: false,
    });
    this.activeMoves.push(move);
  }

  private tickDropScheduler(
    entry: BossDropMoveConfig,
    dtSec: number,
    ctx: BossMoveContext,
  ): void {
    if (this.dropWavesSpawned < entry.waves) {
      this.dropWaveTimerSec -= dtSec;
      if (this.dropWaveTimerSec <= 0) {
        this.spawnDropWave(entry, ctx);
        this.dropWaveTimerSec += entry.waveIntervalSec;
      }
      return;
    }

    // After final wave lands, hold brief settle window (keeps gap <= 1.5s)
    if (this.activeMoves.length === 0 && !this.waitingDropSettle) {
      const settleSec = entry.settleAfterLastWaveSec ?? 0;
      if (settleSec > 0) {
        this.waitingDropSettle = true;
        this.dropPhaseSettleTimerSec = settleSec;
      }
    } else if (this.waitingDropSettle) {
      this.dropPhaseSettleTimerSec -= dtSec;
      if (this.dropPhaseSettleTimerSec <= 0) {
        this.waitingDropSettle = false;
      }
    }
  }

  private spawnDropWave(entry: BossDropMoveConfig, ctx: BossMoveContext): void {
    const moveId = this.nextMoveId++;
    this.dropWavesSpawned += 1;

    const { targets, safeZone } = planDropWaveTargets({
      countPerWave: entry.countPerWave,
      aimedPerWave: entry.aimedPerWave,
      radius: entry.radius,
      phaseIndex: this.currentPhaseIndex,
      playerX: ctx.playerX,
      playerY: ctx.playerY,
      visibleLeft: ctx.visibleLeft,
      visibleRight: ctx.visibleRight,
      playableTop: ctx.playableTop,
      playableBottom: ctx.playableBottom,
    });

    const move = new DropMove(ctx, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      telegraphSec: entry.telegraphSec,
      obstacleDurationSec: entry.obstacleDurationSec,
      radius: entry.radius,
      sprites: entry.sprites,
      fallbackSprite: entry.fallbackSprite,
      targets,
      safeZone,
      label: `阶段${this.currentPhaseIndex + 1}-掉货波${this.dropWavesSpawned}`,
    });

    this.logicalMoves.set(moveId, {
      id: moveId,
      phaseIndex: this.currentPhaseIndex,
      hitPlayer: false,
      sweepDone: false,
      linkedDropIds: new Set<number>(),
      resolved: false,
    });
    this.activeMoves.push(move);
  }

  private spawnLinkedDrop(
    parentMoveId: number,
    phaseIndex: number,
    x: number,
    y: number,
    cfg: BossDropBehindConfig,
    avoidZone: BossSafeZone,
    ctx: BossMoveContext,
  ): void {
    const dropId = this.nextMoveId++;
    const logical = this.logicalMoves.get(parentMoveId);
    if (logical) {
      logical.linkedDropIds.add(dropId);
    }

    const drop = new DropMove(ctx, {
      id: dropId,
      phaseIndex,
      telegraphSec: cfg.telegraphSec,
      obstacleDurationSec: cfg.obstacleDurationSec,
      radius: cfg.radius,
      sprites: cfg.sprites,
      fallbackSprite: cfg.fallbackSprite,
      targets: [{ x, y }],
      safeZone: avoidZone,
      label: `阶段${phaseIndex + 1}-尾随掉落`,
      skipDistanceWarn: true,
      isParentHit: () => Boolean(logical?.hitPlayer),
      onParentHit: (hit) => {
        if (logical) {
          this.recordMoveHit({ ...hit, moveId: parentMoveId });
        }
      },
    });
    this.linkedDrops.push(drop);
  }

  private recordMoveHit(hit: BossHitResult): void {
    const logical = this.logicalMoves.get(hit.moveId);
    if (logical) {
      if (logical.hitPlayer) {
        checkDuplicateMoveHit(hit.moveId, hit.source);
        return;
      }
      logical.hitPlayer = true;
    }

    if (this.isTransitionInvulnerable()) return;

    this.callbacks.onPlayerHitByBoss(hit);
  }

  /**
   * Called by GameScene only when a Boss hit actually cost a heart (helmet blocks do not count as hitsTaken).
   */
  public notifyHeartLost(phaseIndex: number): void {
    this.bossHitsTaken += 1;
    if (phaseIndex === 1) {
      this.phase2Hits += 1;
    } else if (phaseIndex === 2) {
      this.phase3Hits += 1;
    }
  }

  private tryResolveLogicalMove(logical: PendingLogicalMove): void {
    if (logical.resolved) return;
    if (!logical.sweepDone || logical.linkedDropIds.size > 0) return;

    logical.resolved = true;
    if (!logical.hitPlayer) {
      this.movesDodged += 1;
      if (logical.phaseIndex === 2) {
        this.phase3Dodged += 1;
      }
      this.callbacks.onMoveDodged(logical.id, this.movesDodged, this.movesTotal);
    }
    this.logicalMoves.delete(logical.id);
  }

  /** Final race won: the player made it to the gate, so whatever was still coming counts as dodged. */
  private completeByEscape(): void {
    const entry = this.bossConfig.phases[this.currentPhaseIndex]?.moves[this.phaseMoveEntryIndex];
    this.lastGapEscape = this.world.bossParking?.isLastGapOnly() ?? false;
    for (const logical of [...this.logicalMoves.values()]) {
      logical.sweepDone = true;
      logical.linkedDropIds.clear();
      this.tryResolveLogicalMove(logical);
    }
    if (entry?.type === 'sweep') {
      const skipped = Math.max(0, entry.count - this.sweepSpawnedCount);
      this.movesDodged += skipped;
      this.phase3Dodged += skipped;
    }
    this.completeFight();
  }

  private completeFight(): void {
    if (this.defeated) return;
    this.defeated = true;
    this.state = 'done';
    this.clearActiveMoveVisuals();
    this.bodyOwnerMoveId = null;

    if (this.bossBike) {
      this.setBossBodyVisible(true);
      this.bossBike.countdownTag?.setVisible(false);
      this.bossBike.state = 'boss_out_of_power';
      this.bossBike.vx = 0;
      this.bossBike.vy = 0;
    }
    this.callbacks.onSquadVisibilityChange?.(false);

    this.world.unlockBossGate();
    this.callbacks.onCameraLockChange(false);

    const zeroHitBonus = this.bossHitsTaken === 0;
    this.callbacks.onFightComplete(this.getStats(), zeroHitBonus);
    this.reportDevMetricsIfNeeded();
  }

  public reportDevMetricsIfNeeded(): void {
    if (!import.meta.env.DEV || !this.encountered || this.devMetricsReported) return;
    this.devMetricsReported = true;
    const msg =
      `[DEV][Boss] 用时=${this.fightElapsedSec.toFixed(2)}s ` +
      `最长空档=${this.maxGapSec.toFixed(2)}s ` +
      `躲过=${this.movesDodged}/${this.movesTotal} ` +
      `受伤=${this.bossHitsTaken} 二阶段被砸=${this.phase2Hits}`;
    if (this.maxGapSec > 1.5) {
      console.warn(`${msg} (超过 1.5s 阈值!)`);
    } else {
      console.info(`${msg} (达标 ≤1.5s)`);
    }
  }

  public getAvoidRects(): BubbleAvoidRect[] {
    const rects: BubbleAvoidRect[] = [];
    for (const m of this.activeMoves) {
      rects.push(...m.getAvoidRects());
    }
    for (const d of this.linkedDrops) {
      rects.push(...d.getAvoidRects());
    }
    return rects;
  }

  public drawDebug(
    g: Phaser.GameObjects.Graphics,
    playerX: number,
    playerY: number,
  ): void {
    this.clearDebugLabels();
    if (!this.isFightActive()) return;

    const allMoves: BossMoveInstance[] = [...this.activeMoves, ...this.linkedDrops];
    const drawnZones: BossSafeZone[] = [];

    for (const m of allMoves) {
      m.drawDebug(g, playerX, playerY);

      const dup = drawnZones.some(
        (z) =>
          Math.abs(z.x - m.safeZone.x) < 2 &&
          Math.abs(z.y - m.safeZone.y) < 2 &&
          Math.abs(z.width - m.safeZone.width) < 2,
      );
      if (dup) continue;
      drawnZones.push(m.safeZone);

      const dist = distancePointToRect(playerX, playerY, m.safeZone);
      const distSuffix = m.phaseIndex >= 1 ? ` ${Math.round(dist)}px` : '';
      const txt = addText(
        this.scene,
        m.safeZone.x + m.safeZone.width / 2,
        m.safeZone.y + m.safeZone.height / 2,
        `安全区${Math.round(m.safeZone.width)}px${distSuffix}`,
        {
          fontSize: '12px',
          color: '#ecfeff',
          backgroundColor: '#0e7490cc',
          padding: { x: 4, y: 2 },
        },
      )
        .setOrigin(0.5)
        .setDepth(96);
      this.debugLabels.push(txt);
    }
  }

  public clearDebugLabels(): void {
    for (const lbl of this.debugLabels) {
      lbl.destroy();
    }
    this.debugLabels.length = 0;
  }

  private buildContext(
    playerX: number,
    playerY: number,
    camLeft: number,
    camRight: number,
  ): BossMoveContext {
    const seg = this.segment!;
    const bossBike = this.bossBike!;
    const arenaLeft = this.world.bossArenaLeftX;
    const arenaRight = this.world.bossArenaRightX;

    const ctx: BossMoveContext = {
      scene: this.scene,
      world: this.world,
      segment: seg,
      bossName: this.bossConfig.name,
      arenaLeft,
      arenaRight,
      visibleLeft: Math.max(arenaLeft, camLeft),
      visibleRight: Math.min(arenaRight, camRight),
      playableTop: seg.playableTop,
      playableBottom: seg.playableBottom,
      playerX,
      playerY,
      bossBike,
      isBodyBusy: () => this.bodyOwnerMoveId !== null,
      claimBossBody: (ownerMoveId, direction) => {
        this.bodyOwnerMoveId = ownerMoveId;
        if (bossBike.direction !== direction) {
          this.spawner.flipBikeDirection(bossBike);
        }
      },
      releaseBossBody: (ownerMoveId) => {
        if (this.bodyOwnerMoveId === ownerMoveId) {
          this.bodyOwnerMoveId = null;
        }
      },
      getBikeHitbox: (bike) => this.spawner.getHitbox(bike),
      showBossLine: (text) => this.spawner.attachBossSpeechBubble(bossBike, text),
      spawnLinkedDrop: (parentId, pIdx, x, y, cfg, avoidZone) =>
        this.spawnLinkedDrop(parentId, pIdx, x, y, cfg, avoidZone, ctx),
      onMoveHit: (hit) => this.recordMoveHit(hit),
    };
    return ctx;
  }

  private clearActiveMoveVisuals(): void {
    for (const m of this.activeMoves) {
      m.destroy();
    }
    this.activeMoves.length = 0;
    for (const d of this.linkedDrops) {
      d.destroy();
    }
    this.linkedDrops.length = 0;
    this.logicalMoves.clear();
    this.bodyOwnerMoveId = null;
    this.clearDebugLabels();
  }

  /** After the last phase the battery is flat: the Boss rolls to a stop in front of the gate. */
  private updateOutOfPower(dtSec: number, playerX: number, playerY: number): void {
    const bike = this.bossBike;
    if (!bike || bike.state !== 'boss_out_of_power') return;
    if (bike.direction !== -1) this.spawner.flipBikeDirection(bike);
    const gateX = this.world.bossGateX;
    const targetX = Phaser.Math.Clamp(playerX + 210, gateX - 90, gateX + 10);
    const k = Math.min(1, dtSec * 4.5);
    // Settles in the player's lane while they are still coming, then stays put
    if (Math.abs(bike.x - targetX) > 30 || bike.x - playerX > 260) {
      bike.x = Phaser.Math.Linear(bike.x, targetX, k);
      const lift = bike.visualHeight / 2 - 31;
      bike.y = Phaser.Math.Linear(bike.y, playerY - Math.max(0, lift), k);
    }
    bike.vx = 0;
    bike.vy = 0;
  }

  public getStrandedBoss(): BikeEntity | null {
    return this.bossBike?.state === 'boss_out_of_power' ? this.bossBike : null;
  }

  /** The scene has sent the Boss flying; stop tracking him. */
  public releaseBoss(): void {
    this.bossBike = null;
  }

  public reset(): void {
    this.clearActiveMoveVisuals();
    this.world.clearBossObstacles();
    if (this.bossBike) {
      this.spawner.removeBikeEntity(this.bossBike);
      this.bossBike = null;
    }
    this.spawner.setBossFightActive(false);
    this.state = 'idle';
    this.segment = null;
    this.currentPhaseIndex = 0;
    this.stateTimerSec = 0;
    this.skipNextFlash = false;
    this.encountered = false;
    this.defeated = false;
    this.movesDodged = 0;
    this.bossHitsTaken = 0;
    this.phase2Hits = 0;
    this.phase3Hits = 0;
    this.phase3Dodged = 0;
    this.formationSpawnedCount = 0;
    this.lastFormationTracker = null;
    this.aimedDashSpawnedCount = 0;
    this.aimedDashLaunchTimerSec = 0;
    this.dominoSpawnedCount = 0;
    this.lastGapEscape = false;
    this.emergencyChangfenDropped = false;
    this.pendingPhase3SafeZone = null;
    this.fightElapsedSec = 0;
    this.currentGapSec = 0;
    this.maxGapSec = 0;
    this.devMetricsReported = false;
  }

  public destroy(): void {
    this.clearActiveMoveVisuals();
    this.bossBike = null;
  }
}
