import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import rawBikes from '../config/bikes.json';
import type {
  BikeConfig,
  EndingType,
  ItemKind,
  RouteConfig,
  RunContext,
  RunResult,
  SegmentRuntime,
  TrafficLightPhase,
  TuningConfig,
} from '../types';
import { depthFromFootY, formatGameClock, getRouteClockBounds, hexToNumber } from '../types';
import {
  attachMuteToggleUI,
  hasTexture,
  playSfx,
  unlockAudioOnGesture,
} from '../systems/AssetManager';
import { setWeChatBannerVisible } from '../systems/ChallengeManager';
import { addText } from '../systems/TextStyle';
import {
  createRunContext,
  createTodayDailyContext,
  getDailySeedString,
  getDevDateOverride,
  getEffectiveBeijingDateString,
  getRouteById,
  recordRoutePlayed,
} from '../systems/DailyRouteManager';
import {
  buildSpeechBubble,
  getPlayerMonologue,
  linesConfig,
  placeBubbleAvoiding,
} from '../systems/LineManager';
import { Rng } from '../systems/SeededRandom';
import { TrafficLight } from '../systems/TrafficLight';
import { WorldBuilder } from '../systems/WorldBuilder';
import { EventManager } from '../systems/EventManager';
import { BikeSpawner } from '../systems/BikeSpawner';
import type { BikeEntity } from '../systems/BikeSpawner';
import { BossDirector } from '../systems/boss/BossDirector';
import type { BossHitResult } from '../systems/boss/types';

const tuning = rawTuning as TuningConfig;
const bikeConfigs = rawBikes as BikeConfig[];

interface WasdKeys {
  W: Phaser.Input.Keyboard.Key;
  A: Phaser.Input.Keyboard.Key;
  S: Phaser.Input.Keyboard.Key;
  D: Phaser.Input.Keyboard.Key;
}

export class GameScene extends Phaser.Scene {
  private runContext!: RunContext;
  private runStartedDate = '';
  private route!: RouteConfig;
  private runRng!: Rng;

  private world!: WorldBuilder;
  private trafficLight!: TrafficLight;
  private eventManager!: EventManager;
  private spawner!: BikeSpawner;
  private bossDirector!: BossDirector;

  // Player visuals & state
  private playerContainer!: Phaser.GameObjects.Container;
  private playerShadow!: Phaser.GameObjects.Ellipse;
  private playerVisualRoot!: Phaser.GameObjects.Container;
  private playerRect?: Phaser.GameObjects.Rectangle;
  private playerVisor?: Phaser.GameObjects.Rectangle;
  private playerImage?: Phaser.GameObjects.Image;
  private playerHelmetVisual?: Phaser.GameObjects.Image | Phaser.GameObjects.Arc;
  private playerBubble?: Phaser.GameObjects.Container;
  private playerBubbleTimer = 0;
  private playerMonologueTimer = 0;
  private playerWalkPhase = 0;
  private playerIdleSec = 0;
  private playerDustTimer = 0;
  private playerShoutPopTimer = 0;
  private playerHitSpinTimer = 0;
  private isPlayerSprinting = false;

  private playerX = 0;
  private playerY = 0;
  private playerFacingRight = true;
  private stamina = 0;
  private sprintExhausted = false;
  private recoverDelayTimer = 0;
  private freeSprintTimer = 0;
  private hearts = 0;
  private hasHelmet = false;
  private hitsTaken = 0;
  private deliveryHitsTaken = 0;
  private helmetBlocks = 0;
  private firstHitSegment: number | null = null;
  private invincibleTimer = 0;
  private blinkAccumulatorMs = 0;
  private knockbackTimer = 0;
  private knockbackVx = 0;
  private knockbackVy = 0;
  private itemsCollected: Record<ItemKind, number> = {
    changfen: 0,
    milktea: 0,
    helmet: 0,
  };

  // Segment & Boss HUD state
  private currentSegmentId = 0;
  private reachedSegmentId = 1;
  private bossArenaCameraLock = false;
  private tutorialDismissed = false;

  // Shout state
  private shoutCooldown = 0;
  private shoutCount = 0;

  // Score & clock
  private nearMissCount = 0;
  private nearMissComboCount = 0;
  private nearMissComboTimer = 0;
  private score = 0;
  private elapsedRealSec = 0;
  private gameSeconds = 0;
  private endGameSeconds = 0;
  private isFinished = false;
  private pendingFailTimer = 0;
  private clockLastPulseSec = -1;
  private clockPulseTween?: Phaser.Tweens.Tween;

  // Game feel / juice state
  private reducedMotion = false;
  private reducedMotionQuery?: MediaQueryList;
  private reducedMotionListener?: (e: MediaQueryListEvent) => void;
  private hitstopTimer = 0;
  private pendingHitFx = false;
  private slowMoTimer = 0;
  private slowMoCooldownTimer = 0;
  private hitFlashGraphics!: Phaser.GameObjects.Graphics;
  private hitFlashTimer = 0;
  private sprintSpeedLinesGraphics!: Phaser.GameObjects.Graphics;
  private sprintLineAlpha = 0;
  private sprintLineOffset = 0;

  // Input
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private wasd!: WasdKeys;
  private shiftKey!: Phaser.Input.Keyboard.Key;

  // Touch controls
  private touchActive = false;
  private touchMovePointerId: number | null = null;
  private touchOriginX = 0;
  private touchOriginY = 0;
  private touchVecX = 0;
  private touchVecY = 0;
  private touchSprintHeld = false;
  private touchSprintPointerId: number | null = null;
  private touchStickBase?: Phaser.GameObjects.Arc;
  private touchStickKnob?: Phaser.GameObjects.Arc;
  private touchButtonsContainer?: Phaser.GameObjects.Container;

  // HUD elements
  private heartsText!: Phaser.GameObjects.Text;
  private helmetHudTag!: Phaser.GameObjects.Text;
  private staminaLabel!: Phaser.GameObjects.Text;
  private staminaBarFill!: Phaser.GameObjects.Rectangle;
  private shoutBarFill!: Phaser.GameObjects.Rectangle;
  private shoutText!: Phaser.GameObjects.Text;
  private clockText!: Phaser.GameObjects.Text;
  private contextBadgeBg!: Phaser.GameObjects.Rectangle;
  private contextBadgeText!: Phaser.GameObjects.Text;
  private scoreText!: Phaser.GameObjects.Text;
  private progressFill!: Phaser.GameObjects.Rectangle;
  private progressDot!: Phaser.GameObjects.Arc;
  private normalCenterHudItems: Phaser.GameObjects.GameObject[] = [];
  private bossHudContainer!: Phaser.GameObjects.Container;
  private bossHudNameText!: Phaser.GameObjects.Text;
  private bossHudPhaseBadgeBg!: Phaser.GameObjects.Rectangle;
  private bossHudPhaseBadgeText!: Phaser.GameObjects.Text;
  private bossHudPhaseBars: Phaser.GameObjects.Rectangle[] = [];
  private bossHudSubText!: Phaser.GameObjects.Text;

  // Banners / Toasts
  private eventBannerContainer!: Phaser.GameObjects.Container;
  private eventBannerText!: Phaser.GameObjects.Text;
  private debutToastContainer!: Phaser.GameObjects.Container;
  private debutToastText!: Phaser.GameObjects.Text;
  private debutToastTimer = 0;
  private tutorialBanner!: Phaser.GameObjects.Container;

  // Debug hitbox graphics
  private showDebugHitbox = false;
  private debugGraphics!: Phaser.GameObjects.Graphics;

  constructor() {
    super('GameScene');
  }

  public init(data?: Partial<RunContext>): void {
    this.runContext =
      data && (data.routeId || data.date || data.mode)
        ? createRunContext({
            date: data.date,
            routeId: data.routeId,
            mode: data.mode,
            isChallenge: data.isChallenge,
          })
        : createTodayDailyContext();
    this.route = getRouteById(this.runContext.routeId);
  }

  public create(): void {
    setWeChatBannerVisible(false);
    if (!this.runContext || !this.route) {
      this.runContext = createTodayDailyContext();
      this.route = getRouteById(this.runContext.routeId);
    }

    this.runStartedDate = getEffectiveBeijingDateString();

    if (this.runContext.mode === 'daily') {
      recordRoutePlayed(this.runContext.date, this.runContext.routeId);
    }

    const dailySeed =
      this.runContext.mode === 'daily'
        ? getDailySeedString(this.runContext.date, this.runContext.routeId)
        : null;
    this.runRng = dailySeed ? Rng.fromSeed(dailySeed) : Rng.unseeded();

    this.initReducedMotion();
    this.resetState();

    this.world = new WorldBuilder(
      this,
      tuning,
      this.route.segments,
      this.runRng.fork('world'),
    );
    this.world.buildWorld();

    this.eventManager = new EventManager(
      this,
      tuning,
      this.world,
      {
        onEventStart: (eventId, title, banner) => {
          this.showEventBanner(`${title} · ${banner}`);
          if (eventId === 'rainstorm') {
            this.spawner.onRainstormStart();
          }
        },
        onEventEnd: () => {
          this.eventBannerContainer.setVisible(false);
        },
        onCheckpointTrigger: (telegraphSec, reverseSpeedMul) => {
          this.spawner.triggerCheckpointChaos(telegraphSec, reverseSpeedMul);
        },
      },
      this.runRng.fork('event'),
      this.route.possibleEvents,
    );

    if (import.meta.env.DEV) {
      const planned = this.eventManager.getPlannedEvent();
      console.info(
        `[DEV] Run: mode=${this.runContext.mode} date=${this.runContext.date} route=${this.route.id}(${this.route.name}) seed=${dailySeed ?? 'random'} plannedEvent=${planned ? `${planned.eventId}@seg${planned.segmentId}:x=${Math.round(planned.triggerX)}` : 'none'}`,
      );
    }

    this.spawner = new BikeSpawner(
      this,
      tuning,
      bikeConfigs,
      this.world,
      this.eventManager,
      {
        onBikeDebut: (cfg) => {
          this.showDebutToast(`新登场：${cfg.name}`);
        },
      },
      this.runRng,
      this.route.id,
    );

    const bossBikeCfg =
      bikeConfigs.find((b) => b.id === this.route.boss.id) ??
      bikeConfigs.find((b) => b.isBoss);
    if (!bossBikeCfg) {
      throw new Error(`Missing boss bike config for route ${this.route.id}`);
    }

    this.bossDirector = new BossDirector(
      this,
      this.route.boss,
      bossBikeCfg,
      this.world,
      this.spawner,
      {
        onFightStart: (bossName, phaseCount) => {
          this.showDebutToast(`Boss：${bossName}！扛过 ${phaseCount} 个阶段冲进闸机`);
        },
        onPhaseTransition: (phaseIndex, phaseName) => {
          this.showDebutToast(`第 ${phaseIndex + 1} 阶段：${phaseName}！`);
        },
        onMoveDodged: () => {
          this.score += 20;
          this.spawnFloatingText(
            this.playerX,
            this.playerY - 40,
            '躲过！+20',
            '#4ade80',
            '21px',
            tuning.juice.dodgeFloatDurationSec,
          );
        },
        onPlayerHitByBoss: (hit) => {
          this.onPlayerHitByBoss(hit);
        },
        onEmergencyPickup: (x, y) => {
          this.world.spawnBonusPickup('changfen', x, y);
          this.spawnFloatingText(x, y - 36, '紧急肠粉！+1 ♥', '#4ade80', '19px');
          this.showDebutToast('只剩 1 颗心！安全区掉了份肠粉');
        },
        onFightComplete: (_stats, zeroHitBonus) => {
          if (zeroHitBonus) {
            this.score += 100;
            this.spawnFloatingText(this.playerX, this.playerY - 52, 'Boss 零伤！+100', '#fde047', '24px');
            this.showDebutToast(`Boss 零伤通关！+100 分 · ${linesConfig.ui.bossGateOpen}`);
          } else {
            this.showDebutToast(linesConfig.ui.bossGateOpen);
          }
        },
        onCameraLockChange: (locked) => {
          this.bossArenaCameraLock = locked;
        },
        onCameraShake: (durationMs, intensity) => {
          this.shakeCamera(durationMs, intensity);
        },
      },
    );
    this.spawner.setExtraBubbleAvoidProvider(() => this.bossDirector.getAvoidRects());

    this.createPlayer();
    this.createHud();
    this.createJuiceOverlays();
    this.setupCamera();
    this.setupInput();
    this.setupTouchControls();

    this.debugGraphics = this.add.graphics().setDepth(95);

    // Trigger initial segment entry
    const startSeg = this.world.getSegmentAtX(this.playerX);
    this.enterSegment(startSeg);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.resetTimeScale();
      this.cleanupReducedMotion();
      this.clockPulseTween?.stop();
      this.clockPulseTween = undefined;
      this.playerBubble?.destroy();
      this.playerBubble = undefined;
      this.bossDirector.destroy();
      this.spawner.destroyAll();
      this.eventManager.destroyAll();
      this.world.destroyAll();
    });
  }

  private initReducedMotion(): void {
    this.cleanupReducedMotion();
    if (typeof window === 'undefined' || !window.matchMedia) {
      this.reducedMotion = false;
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.reducedMotionQuery = mq;
    this.reducedMotion = mq.matches;
    const listener = (e: MediaQueryListEvent) => {
      this.reducedMotion = e.matches;
      if (this.reducedMotion) {
        this.slowMoTimer = 0;
        this.hitFlashTimer = 0;
        this.hitFlashGraphics?.setAlpha(0);
        this.resetTimeScale();
      }
    };
    this.reducedMotionListener = listener;
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', listener);
    }
  }

  private cleanupReducedMotion(): void {
    if (this.reducedMotionQuery && this.reducedMotionListener) {
      if (typeof this.reducedMotionQuery.removeEventListener === 'function') {
        this.reducedMotionQuery.removeEventListener('change', this.reducedMotionListener);
      }
    }
    this.reducedMotionQuery = undefined;
    this.reducedMotionListener = undefined;
  }

  private resetTimeScale(): void {
    this.time.timeScale = 1;
    this.tweens.timeScale = 1;
  }

  private shakeCamera(durationMs: number, intensity: number): void {
    if (this.reducedMotion) return;
    this.cameras.main.shake(durationMs, intensity);
  }

  private createJuiceOverlays(): void {
    const { width, height } = this.scale;

    // Pre-drawn edge red flash vignette (reused on hit, zero per-frame redraw)
    this.hitFlashGraphics = this.add
      .graphics()
      .setScrollFactor(0)
      .setDepth(99)
      .setAlpha(0);
    const layers: Array<[number, number]> = [
      [34, 0.36],
      [20, 0.34],
      [10, 0.32],
    ];
    for (const [thickness, alpha] of layers) {
      this.hitFlashGraphics.fillStyle(0xef4444, alpha);
      this.hitFlashGraphics.fillRect(0, 0, width, thickness);
      this.hitFlashGraphics.fillRect(0, height - thickness, width, thickness);
      this.hitFlashGraphics.fillRect(0, 0, thickness, height);
      this.hitFlashGraphics.fillRect(width - thickness, 0, thickness, height);
    }

    // Screen-edge speed lines shown while sprinting
    this.sprintSpeedLinesGraphics = this.add
      .graphics()
      .setScrollFactor(0)
      .setDepth(92)
      .setAlpha(0);
  }

  private resetState(): void {
    this.isFinished = false;
    this.pendingFailTimer = 0;
    this.resetTimeScale();
    this.hitstopTimer = 0;
    this.pendingHitFx = false;
    this.slowMoTimer = 0;
    this.slowMoCooldownTimer = 0;
    this.hitFlashTimer = 0;
    this.sprintLineAlpha = 0;
    this.sprintLineOffset = 0;
    this.clockLastPulseSec = -1;
    this.clockPulseTween = undefined;

    this.playerX = tuning.player.startX;
    this.playerY = tuning.player.startY;
    this.playerFacingRight = true;
    this.playerWalkPhase = 0;
    this.playerIdleSec = 0;
    this.playerDustTimer = 0;
    this.playerShoutPopTimer = 0;
    this.playerHitSpinTimer = 0;
    this.isPlayerSprinting = false;
    this.stamina = tuning.player.staminaMax;
    this.sprintExhausted = false;
    this.recoverDelayTimer = 0;
    this.freeSprintTimer = 0;
    this.hearts = tuning.player.maxHearts;
    this.hasHelmet = false;
    this.hitsTaken = 0;
    this.deliveryHitsTaken = 0;
    this.helmetBlocks = 0;
    this.firstHitSegment = null;
    this.invincibleTimer = 0;
    this.blinkAccumulatorMs = 0;
    this.knockbackTimer = 0;
    this.knockbackVx = 0;
    this.knockbackVy = 0;
    this.itemsCollected = { changfen: 0, milktea: 0, helmet: 0 };

    this.playerBubble = undefined;
    this.playerBubbleTimer = 0;
    this.playerMonologueTimer = 2.4;

    this.currentSegmentId = 0;
    this.reachedSegmentId = 1;
    this.bossArenaCameraLock = false;
    this.tutorialDismissed = false;
    this.normalCenterHudItems = [];
    this.bossHudPhaseBars = [];
    this.debutToastTimer = 0;

    this.shoutCooldown = 0;
    this.shoutCount = 0;
    this.nearMissCount = 0;
    this.nearMissComboCount = 0;
    this.nearMissComboTimer = 0;
    this.score = 0;
    this.elapsedRealSec = 0;

    const clockBounds = getRouteClockBounds(this.route, tuning.clock);
    this.gameSeconds = clockBounds.startSec;
    this.endGameSeconds = clockBounds.endSec;

    this.showDebugHitbox = tuning.hitbox.showDebugDefault;
    this.trafficLight = new TrafficLight(tuning.trafficLight);

    this.touchMovePointerId = null;
    this.touchVecX = 0;
    this.touchVecY = 0;
    this.touchSprintHeld = false;
    this.touchSprintPointerId = null;
  }

  private createPlayer(): void {
    const p = tuning.player;
    this.playerContainer = this.add
      .container(this.playerX, this.playerY)
      .setDepth(depthFromFootY(this.playerY + p.height / 2));

    // Grounded elliptical shadow stays flat & centered at physics position (never spins or bobs)
    this.playerShadow = this.add.ellipse(
      0,
      p.height / 2 - 4,
      Math.round(p.width * 0.78),
      14,
      0x0f172a,
      tuning.juice.shadowAlpha,
    );

    // Separate visual root receives all bob / sway / lean / breathe / shout / hit-spin transforms
    this.playerVisualRoot = this.add.container(0, 0);
    this.playerContainer.add([this.playerShadow, this.playerVisualRoot]);

    if (hasTexture(this, p.sprite)) {
      this.playerImage = this.add
        .image(0, 0, p.sprite)
        .setDisplaySize(p.width, p.height);
      this.playerVisualRoot.add(this.playerImage);
    } else {
      this.playerRect = this.add
        .rectangle(0, 0, p.width, p.height, hexToNumber(p.color))
        .setStrokeStyle(2, 0x0f172a);
      this.playerVisor = this.add.rectangle(p.width / 2 - 5, 0, 6, 18, 0x0f172a);
      this.playerVisualRoot.add([this.playerRect, this.playerVisor]);
    }

    // Helmet overlay (only used in greybox mode when player_helmet sprite is unavailable;
    // when the full-character player_helmet texture exists, updatePlayer swaps texture cleanly).
    if (!hasTexture(this, p.helmetSprite)) {
      const cap = this.add
        .arc(0, -p.height / 2 + 2, p.width * 0.45, 180, 360, false, hexToNumber(p.helmetColor))
        .setStrokeStyle(2, 0x052e16)
        .setVisible(false);
      this.playerVisualRoot.add(cap);
      this.playerHelmetVisual = cap;
    }
  }

  private createHud(): void {
    const { width } = this.scale;
    const hudDepth = 100;

    // Top HUD bar
    this.add
      .rectangle(width / 2, 42, width, 84, 0x0f172a, 0.9)
      .setScrollFactor(0)
      .setDepth(hudDepth);

    // Left: Hearts + Helmet badge + Stamina + Shout cooldown
    this.heartsText = addText(this, 20, 10, '', {
      fontSize: '24px',
      color: '#f87171',
    })
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    this.helmetHudTag = addText(
      this,
      124,
      15,
      '头盔护盾',
      {
        fontSize: '12px',
        color: '#052e16',
        backgroundColor: '#4ade80',
        padding: { x: 6, y: 2 },
      },
      { outline: false, shadow: false },
    )
      .setScrollFactor(0)
      .setDepth(hudDepth + 1)
      .setVisible(false);

    // Route & Date / Mode indicator pill in top HUD
    const routeHudLabel =
      this.runContext.mode === 'archive'
        ? `往期重玩 · ${this.route.name}（不计成绩）`
        : this.runContext.isChallenge
          ? `⚔ ${this.runContext.date} · ${this.route.name}`
          : `${this.runContext.date} · ${this.route.name}`;
    addText(this, 216, 15, routeHudLabel, {
      fontSize: '12px',
      color:
        this.runContext.mode === 'archive'
          ? '#fdba74'
          : this.runContext.isChallenge
            ? '#fde047'
            : '#93c5fd',
      backgroundColor: '#1e293bcc',
      padding: { x: 6, y: 2 },
    })
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    // Stamina bar
    this.staminaLabel = addText(this, 20, 46, '体力', { fontSize: '13px', color: '#94a3b8' })
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.add
      .rectangle(58, 53, 140, 12, 0x334155)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.staminaBarFill = this.add
      .rectangle(58, 53, 140, 12, 0x38bdf8)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 2);

    // Shout cooldown bar
    this.shoutText = addText(this, 216, 46, '喊话: 就绪', { fontSize: '13px', color: '#fde047' })
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.add
      .rectangle(216, 67, 130, 7, 0x334155)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.shoutBarFill = this.add
      .rectangle(216, 67, 130, 7, 0xfacc15)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 2);

    // Center: Game clock + Contextual Badge (Traffic light / Segment) + 5-segment progress bar
    const initClockText = formatGameClock(
      getRouteClockBounds(this.route, tuning.clock).startSec,
    );
    this.clockText = addText(this, width / 2 - 122, 9, initClockText, {
      fontSize: '32px',
      color: '#f8fafc',
    })
      .setOrigin(0.5, 0)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    this.contextBadgeBg = this.add
      .rectangle(width / 2 + 88, 27, 200, 30, 0x1e293b)
      .setStrokeStyle(1.5, 0x64748b)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.contextBadgeText = addText(this, width / 2 + 88, 27, '1 城中村', {
      fontSize: '14px',
      color: '#ffffff',
    })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 2);

    // 5-segment progress bar
    const barW = 390;
    const barX = width / 2 - barW / 2;
    const barY = 64;
    const progressBg = this.add
      .rectangle(barX, barY, barW, 8, 0x334155)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.progressFill = this.add
      .rectangle(barX, barY, 0, 8, 0x4ade80)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 2);

    const progressTicks: Phaser.GameObjects.Rectangle[] = [];
    // Draw segment boundary tick marks on progress bar
    for (let i = 1; i < this.world.segments.length; i++) {
      const seg = this.world.segments[i];
      const pct = Phaser.Math.Clamp(
        (seg.startX - tuning.player.startX) / (this.world.finishX - tuning.player.startX),
        0,
        1,
      );
      progressTicks.push(
        this.add
          .rectangle(barX + barW * pct, barY, 2, 12, 0x94a3b8)
          .setScrollFactor(0)
          .setDepth(hudDepth + 2),
      );
    }

    this.progressDot = this.add
      .circle(barX, barY, 6, 0x38bdf8)
      .setScrollFactor(0)
      .setDepth(hudDepth + 3);
    const progressStartLabel = addText(this, barX - 8, barY, '起', { fontSize: '12px', color: '#94a3b8' })
      .setOrigin(1, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    const progressEndLabel = addText(this, barX + barW + 8, barY, '地铁口', { fontSize: '12px', color: '#86efac' })
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    this.normalCenterHudItems = [
      this.contextBadgeBg,
      this.contextBadgeText,
      progressBg,
      this.progressFill,
      ...progressTicks,
      this.progressDot,
      progressStartLabel,
      progressEndLabel,
    ];

    // Boss center HUD (keeps large clock visible at left; shows Boss name below clock,
    // and phase badge + 3-cell phase bar + move counter beside it):
    this.bossHudContainer = this.add
      .container(width / 2, 0)
      .setScrollFactor(0)
      .setDepth(hudDepth + 2)
      .setVisible(false);

    this.bossHudNameText = addText(this, -122, 60, this.route.boss.name, {
      fontSize: '18px',
      color: '#fde047',
    }).setOrigin(0.5);

    const bossPanelCenterX = 86;
    const totalPhaseBarW = 224;
    this.bossHudPhaseBadgeBg = this.add
      .rectangle(bossPanelCenterX, 22, totalPhaseBarW, 26, 0x7f1d1d)
      .setStrokeStyle(1.5, 0xfde047);
    this.bossHudPhaseBadgeText = addText(this, bossPanelCenterX, 22, '', {
      fontSize: '13px',
      color: '#ffffff',
    }).setOrigin(0.5);

    this.bossHudContainer.add([
      this.bossHudNameText,
      this.bossHudPhaseBadgeBg,
      this.bossHudPhaseBadgeText,
    ]);

    const phaseCount = Math.max(1, this.route.boss.phases.length);
    const phaseGap = 8;
    const cellW = (totalPhaseBarW - phaseGap * (phaseCount - 1)) / phaseCount;
    for (let i = 0; i < phaseCount; i++) {
      const cx =
        bossPanelCenterX - totalPhaseBarW / 2 + cellW / 2 + i * (cellW + phaseGap);
      const cell = this.add
        .rectangle(cx, 46, cellW, 13, 0x334155)
        .setStrokeStyle(1.5, 0x475569);
      this.bossHudPhaseBars.push(cell);
      this.bossHudContainer.add(cell);
    }

    this.bossHudSubText = addText(this, bossPanelCenterX, 68, '', {
      fontSize: '12px',
      color: '#e2e8f0',
    }).setOrigin(0.5);
    this.bossHudContainer.add(this.bossHudSubText);

    // Right: Score + Near miss + Key hints + Mute toggle
    attachMuteToggleUI(this, 926, 27, hudDepth + 2);

    this.scoreText = addText(this, width - 20, 14, '擦肩: 0   分数: 0', {
      fontSize: '20px',
      color: '#fde047',
    })
      .setOrigin(1, 0)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    addText(this, width - 20, 50, 'WASD 移动 · Shift 冲刺 · 空格 喊话 · R 重开 · H 框 · M 静音', {
      fontSize: '12px',
      color: '#94a3b8',
    })
      .setOrigin(1, 0)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    if (import.meta.env.DEV) {
      const devOverride = getDevDateOverride();
      const devDateSuffix = devOverride ? ` · 模拟日期 ${devOverride}` : '';
      addText(
        this,
        width - 20,
        68,
        `[DEV] 1-5 路段 · B Boss · 6/7/8 阶段 · E 事件${devDateSuffix}`,
        {
          fontSize: '11px',
          color: '#38bdf8',
        },
      )
        .setOrigin(1, 0)
        .setScrollFactor(0)
        .setDepth(hudDepth + 1);
    }

    // Random Event banner (top center below HUD)
    this.eventBannerContainer = this.add
      .container(width / 2, 106)
      .setScrollFactor(0)
      .setDepth(hudDepth + 4)
      .setVisible(false);
    const evBg = this.add
      .rectangle(0, 0, 620, 32, 0x7c2d12, 0.92)
      .setStrokeStyle(1.5, 0xfbbf24);
    this.eventBannerText = addText(this, 0, 0, '', {
      fontSize: '14px',
      color: '#fef08a',
    }).setOrigin(0.5);
    this.eventBannerContainer.add([evBg, this.eventBannerText]);

    // Bike debut / Boss notice toast
    this.debutToastContainer = this.add
      .container(width / 2, 144)
      .setScrollFactor(0)
      .setDepth(hudDepth + 4)
      .setVisible(false);
    const toastBg = this.add
      .rectangle(0, 0, 440, 32, 0x1e293b, 0.96)
      .setStrokeStyle(2, 0x38bdf8);
    this.debutToastText = addText(this, 0, 0, '', {
      fontSize: '14px',
      color: '#e0f2fe',
    }).setOrigin(0.5);
    this.debutToastContainer.add([toastBg, this.debutToastText]);

    // Segment 1 shout tutorial strip at bottom
    this.tutorialBanner = this.add
      .container(width / 2, this.scale.height - 34)
      .setScrollFactor(0)
      .setDepth(hudDepth + 4)
      .setVisible(false);
    const tutBg = this.add
      .rectangle(0, 0, 680, 34, 0x1e293b, 0.94)
      .setStrokeStyle(1.5, 0xfde047);
    const tutText = addText(this, 0, 0, linesConfig.ui.shoutTutorial, {
      fontSize: '14px',
      color: '#fef08a',
    }).setOrigin(0.5);
    this.tutorialBanner.add([tutBg, tutText]);
  }

  private showEventBanner(text: string): void {
    this.eventBannerText.setText(text);
    this.eventBannerContainer.setVisible(true);
  }

  private showDebutToast(text: string): void {
    this.debutToastText.setText(text);
    this.debutToastContainer.setVisible(true).setAlpha(1);
    this.debutToastTimer = 2.6;
  }

  private enterSegment(seg: SegmentRuntime): void {
    if (this.currentSegmentId === seg.id) return;
    this.currentSegmentId = seg.id;
    this.reachedSegmentId = Math.max(this.reachedSegmentId, seg.id);

    this.spawner.onEnterSegment(seg);

    if (seg.id === 1 && !this.tutorialDismissed) {
      this.tutorialBanner.setVisible(true);
    } else {
      this.tutorialBanner.setVisible(false);
    }

    // Segment names are shown on the road sign at each junction (WorldBuilder),
    // so no floating "进入 …" toast here; the toast stays free for 新登场 / Boss messages.
  }

  private setupCamera(): void {
    const cam = this.cameras.main;
    cam.setBounds(0, 0, this.world.totalWidth, tuning.world.height);
    const initScrollX = Phaser.Math.Clamp(
      this.playerX - this.scale.width / 2 + tuning.world.cameraLeadX,
      0,
      Math.max(0, this.world.totalWidth - this.scale.width),
    );
    cam.setScroll(initScrollX, 0);
  }

  private setupInput(): void {
    const kb = this.input.keyboard;
    if (!kb) return;

    this.input.once(Phaser.Input.Events.POINTER_DOWN, () => unlockAudioOnGesture(this));
    kb.once(Phaser.Input.Keyboard.Events.ANY_KEY_DOWN, () => unlockAudioOnGesture(this));

    this.cursors = kb.createCursorKeys();
    this.wasd = kb.addKeys('W,A,S,D') as WasdKeys;
    this.shiftKey = kb.addKey(Phaser.Input.Keyboard.KeyCodes.SHIFT);

    kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', () => {
      this.tryShout();
    });

    kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'R', () => {
      this.scene.restart(this.runContext);
    });

    kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'H', () => {
      this.showDebugHitbox = !this.showDebugHitbox;
      if (!this.showDebugHitbox) {
        this.debugGraphics.clear();
        this.bossDirector.clearDebugLabels();
      }
    });

    if (import.meta.env.DEV) {
      const numKeys: Array<[string, number]> = [
        ['ONE', 1],
        ['TWO', 2],
        ['THREE', 3],
        ['FOUR', 4],
        ['FIVE', 5],
        ['NUMPAD_ONE', 1],
        ['NUMPAD_TWO', 2],
        ['NUMPAD_THREE', 3],
        ['NUMPAD_FOUR', 4],
        ['NUMPAD_FIVE', 5],
      ];
      for (const [code, segId] of numKeys) {
        kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + code, () => {
          this.debugJumpToSegment(segId);
        });
      }

      kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'B', () => {
        this.debugJumpToBoss(-1);
      });

      const phaseKeys: Array<[string, number]> = [
        ['SIX', 0],
        ['SEVEN', 1],
        ['EIGHT', 2],
        ['NUMPAD_SIX', 0],
        ['NUMPAD_SEVEN', 1],
        ['NUMPAD_EIGHT', 2],
      ];
      for (const [code, pIdx] of phaseKeys) {
        kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + code, () => {
          this.debugJumpToBoss(pIdx);
        });
      }

      kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'E', () => {
        this.debugTriggerNextEvent();
      });
    }
  }

  private debugJumpToSegment(segmentId: number): void {
    if (!import.meta.env.DEV || this.isFinished) return;
    const seg = this.world.getSegmentById(segmentId);
    if (!seg) return;

    this.eventManager.cancelActiveEvent();
    this.bossDirector.reset();
    this.spawner.resetForSegmentJump();
    this.world.resetBossGate();
    this.bossArenaCameraLock = false;
    this.knockbackTimer = 0;

    // Place player cleanly at the start of the target segment
    const startOffsetX = seg.id === 1 ? tuning.player.startX : 120;
    this.playerX = seg.startX + startOffsetX;
    this.playerY = (seg.playableTop + seg.playableBottom) / 2;
    this.playerContainer.setPosition(this.playerX, this.playerY);

    // Snap camera immediately to target segment
    const cam = this.cameras.main;
    const maxScrollX = Math.max(0, this.world.totalWidth - this.scale.width);
    const snapScrollX = Phaser.Math.Clamp(
      this.playerX - this.scale.width / 2 + tuning.world.cameraLeadX,
      0,
      maxScrollX,
    );
    cam.setScroll(snapScrollX, 0);

    // Force enterSegment even if re-jumping to the same segment
    this.currentSegmentId = 0;
    this.enterSegment(seg);
    this.showDebutToast(`[DEV] 跳转至 ${seg.name}`);
  }

  private debugJumpToBoss(phaseIndex: number): void {
    if (!import.meta.env.DEV || this.isFinished) return;
    const seg = this.world.segments.find((s) => s.mechanicType === 'subway_boss');
    if (!seg) return;

    this.eventManager.cancelActiveEvent();
    this.bossDirector.reset();
    this.spawner.resetForSegmentJump();
    this.world.resetBossGate();
    this.knockbackTimer = 0;
    this.invincibleTimer = 0;
    this.playerContainer.setAlpha(1);

    this.playerX = this.world.bossArenaLeftX + 180;
    this.playerY = (seg.playableTop + seg.playableBottom) / 2;
    this.playerContainer.setPosition(this.playerX, this.playerY);

    const cam = this.cameras.main;
    const maxScrollX = Math.max(0, this.world.totalWidth - this.scale.width);
    const arenaCenter = (this.world.bossArenaLeftX + this.world.bossArenaRightX) / 2;
    const snapScrollX = Phaser.Math.Clamp(
      arenaCenter - this.scale.width / 2 + 40,
      0,
      maxScrollX,
    );
    cam.setScroll(snapScrollX, 0);

    this.currentSegmentId = 0;
    this.enterSegment(seg);
    this.bossDirector.debugJumpToPhase(
      phaseIndex,
      seg,
      this.playerX,
      this.playerY,
      cam.scrollX,
      cam.scrollX + this.scale.width,
      this.hearts,
    );
    const phaseName =
      phaseIndex < 0
        ? '开场'
        : `第 ${phaseIndex + 1} 阶段「${this.route.boss.phases[phaseIndex]?.name ?? ''}」`;
    this.showDebutToast(`[DEV] 跳转 Boss：${phaseName}`);
  }

  private debugTriggerNextEvent(): void {
    if (!import.meta.env.DEV || this.isFinished) return;
    const cam = this.cameras.main;
    const camRight = cam.scrollX + this.scale.width;
    const currentSeg = this.world.getSegmentAtX(this.playerX);
    this.eventManager.forceTriggerNextEvent(
      this.playerX,
      this.playerY,
      camRight,
      currentSeg,
    );
  }

  private setupTouchControls(): void {
    const { width, height } = this.scale;
    const isTouch = Boolean(this.sys.game.device.input.touch);
    this.touchActive = isTouch;

    this.touchStickBase = this.add
      .circle(160, height - 140, 56, 0x0f172a, 0.45)
      .setStrokeStyle(2, 0x94a3b8, 0.7)
      .setScrollFactor(0)
      .setDepth(120)
      .setVisible(false);
    this.touchStickKnob = this.add
      .circle(160, height - 140, 24, 0x38bdf8, 0.75)
      .setScrollFactor(0)
      .setDepth(121)
      .setVisible(false);

    const container = this.add.container(0, 0).setScrollFactor(0).setDepth(120);
    this.touchButtonsContainer = container;

    const sprintBtn = this.add
      .circle(width - 216, height - 98, 54, 0x0ea5e9, 0.72)
      .setStrokeStyle(3, 0xbae6fd)
      .setInteractive();
    const sprintLabel = addText(this, width - 216, height - 98, '冲刺', {
      fontSize: '21px',
      color: '#ffffff',
    }).setOrigin(0.5);

    const shoutBtn = this.add
      .circle(width - 86, height - 126, 54, 0xeab308, 0.80)
      .setStrokeStyle(3, 0xfef08a)
      .setInteractive();
    const shoutLabel = addText(
      this,
      width - 86,
      height - 126,
      '喊话',
      {
        fontSize: '21px',
        color: '#1e293b',
      },
      { outline: false, shadow: false },
    ).setOrigin(0.5);

    container.add([sprintBtn, sprintLabel, shoutBtn, shoutLabel]);
    container.setVisible(isTouch);

    sprintBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_DOWN, (pointer: Phaser.Input.Pointer) => {
      this.touchSprintHeld = true;
      this.touchSprintPointerId = pointer.id;
      sprintBtn.setScale(0.94);
    });
    const releaseSprint = (pointer: Phaser.Input.Pointer) => {
      if (this.touchSprintPointerId !== null && pointer.id !== this.touchSprintPointerId) return;
      this.touchSprintHeld = false;
      this.touchSprintPointerId = null;
      sprintBtn.setScale(1);
    };
    sprintBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, releaseSprint);
    this.input.on(Phaser.Input.Events.POINTER_UP, releaseSprint);
    this.input.on(Phaser.Input.Events.POINTER_UP_OUTSIDE, releaseSprint);
    shoutBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_DOWN, () => {
      shoutBtn.setScale(0.94);
      this.tryShout();
      this.time.delayedCall(120, () => shoutBtn.setScale(1));
    });

    this.input.on(Phaser.Input.Events.POINTER_DOWN, (pointer: Phaser.Input.Pointer) => {
      if (pointer.wasTouch && !this.touchActive) {
        this.touchActive = true;
        this.touchButtonsContainer?.setVisible(true);
      }
      if (!this.touchActive) return;
      if (pointer.x < width * 0.55 && this.touchMovePointerId === null) {
        this.touchMovePointerId = pointer.id;
        this.touchOriginX = pointer.x;
        this.touchOriginY = pointer.y;
        this.touchVecX = 0;
        this.touchVecY = 0;
        this.touchStickBase?.setPosition(pointer.x, pointer.y).setVisible(true);
        this.touchStickKnob?.setPosition(pointer.x, pointer.y).setVisible(true);
      }
    });

    this.input.on(Phaser.Input.Events.POINTER_MOVE, (pointer: Phaser.Input.Pointer) => {
      if (pointer.id !== this.touchMovePointerId) return;
      const maxDist = 56;
      const dx = pointer.x - this.touchOriginX;
      const dy = pointer.y - this.touchOriginY;
      const dist = Math.hypot(dx, dy);
      if (dist > 4) {
        const clamped = Math.min(dist, maxDist);
        const nx = dx / dist;
        const ny = dy / dist;
        this.touchVecX = nx * (clamped / maxDist);
        this.touchVecY = ny * (clamped / maxDist);
        this.touchStickKnob?.setPosition(
          this.touchOriginX + nx * clamped,
          this.touchOriginY + ny * clamped,
        );
      } else {
        this.touchVecX = 0;
        this.touchVecY = 0;
      }
    });

    const releaseStick = (pointer: Phaser.Input.Pointer) => {
      if (pointer.id !== this.touchMovePointerId) return;
      this.touchMovePointerId = null;
      this.touchVecX = 0;
      this.touchVecY = 0;
      this.touchStickBase?.setVisible(false);
      this.touchStickKnob?.setVisible(false);
    };

    this.input.on(Phaser.Input.Events.POINTER_UP, releaseStick);
    this.input.on(Phaser.Input.Events.POINTER_UP_OUTSIDE, releaseStick);
  }

  public update(_time: number, deltaMs: number): void {
    if (this.isFinished) return;

    const clampedDeltaMs = Math.min(deltaMs, 50);
    const rawDtSec = clampedDeltaMs / 1000;
    const j = tuning.juice;

    // Real-time cooldown for slow-motion & edge flash decay
    if (this.slowMoCooldownTimer > 0) {
      this.slowMoCooldownTimer = Math.max(0, this.slowMoCooldownTimer - rawDtSec);
    }
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - rawDtSec);
      const flashAlpha =
        !this.reducedMotion && j.hitFlashDurationSec > 0
          ? (this.hitFlashTimer / j.hitFlashDurationSec) * 0.85
          : 0;
      this.hitFlashGraphics.setAlpha(flashAlpha);
    }

    // 0. Hitstop impact freeze (0.08s) before shake / spin / stars / red flash burst
    if (this.hitstopTimer > 0) {
      this.time.timeScale = 0;
      this.tweens.timeScale = 0;
      this.hitstopTimer = Math.max(0, this.hitstopTimer - rawDtSec);
      if (this.hitstopTimer <= 0) {
        this.resetTimeScale();
        if (this.pendingHitFx) {
          this.pendingHitFx = false;
          this.triggerHitImpactFx();
        }
      }
      return;
    }

    // Pending fatal transition lets the 3rd-hit spin / flash / heart-break play briefly
    if (this.pendingFailTimer > 0) {
      this.resetTimeScale();
      this.pendingFailTimer = Math.max(0, this.pendingFailTimer - rawDtSec);
      this.updatePlayerHitSpin(rawDtSec);
      if (this.pendingFailTimer <= 0) {
        playSfx(this, 'sfx_fail', { volume: 0.7 });
        this.finishRun('sick_leave');
      }
      return;
    }

    // Global slow-motion time scale (slows gameplay, tweens, timers, and game clock together)
    let timeScale = 1;
    if (this.slowMoTimer > 0) {
      this.slowMoTimer = Math.max(0, this.slowMoTimer - rawDtSec);
      if (!this.reducedMotion && this.slowMoTimer > 0) {
        timeScale = j.nearMissSlowScale;
      }
    }
    if (this.time.timeScale !== timeScale) {
      this.time.timeScale = timeScale;
      this.tweens.timeScale = timeScale;
    }

    const dtSec = rawDtSec * timeScale;
    const simDeltaMs = clampedDeltaMs * timeScale;
    this.elapsedRealSec += dtSec;

    if (this.nearMissComboTimer > 0) {
      this.nearMissComboTimer = Math.max(0, this.nearMissComboTimer - dtSec);
      if (this.nearMissComboTimer <= 0) {
        this.nearMissComboCount = 0;
      }
    }

    // 1. Update game clock (8:40 -> 9:00; slows down during slow-mo)
    this.gameSeconds += dtSec * tuning.clock.gameSecondsPerRealSecond;
    if (this.gameSeconds >= this.endGameSeconds) {
      this.gameSeconds = this.endGameSeconds;
      playSfx(this, 'sfx_fail', { volume: 0.7 });
      this.finishRun('late');
      return;
    }

    // 2. Update traffic light (for Seg 3)
    this.trafficLight.update(dtSec);

    // 3. Shout cooldown (input handled cleanly on KEY_DOWN_SPACE)
    if (this.shoutCooldown > 0) {
      this.shoutCooldown = Math.max(0, this.shoutCooldown - dtSec);
    }

    // 4. Update player movement, buffs, obstacles, monologues
    this.updatePlayer(dtSec, simDeltaMs);

    // Detect segment transitions
    const currentSeg = this.world.getSegmentAtX(this.playerX);
    if (currentSeg.id !== this.currentSegmentId) {
      this.enterSegment(currentSeg);
    }

    // 5. Update camera scroll (left -> right, framing Boss arena cleanly during Boss fight)
    const cam = this.cameras.main;
    const maxScrollX = Math.max(0, this.world.totalWidth - this.scale.width);
    let targetScrollX = Phaser.Math.Clamp(
      this.playerX - this.scale.width / 2 + tuning.world.cameraLeadX,
      0,
      maxScrollX,
    );
    if (this.bossArenaCameraLock) {
      const arenaCenter = (this.world.bossArenaLeftX + this.world.bossArenaRightX) / 2;
      targetScrollX = Phaser.Math.Clamp(
        arenaCenter - this.scale.width / 2 + 40,
        0,
        maxScrollX,
      );
    }
    const lerpFactor = 1 - Math.pow(1 - tuning.world.cameraFollowLerp, dtSec * 60);
    cam.scrollX = Phaser.Math.Linear(cam.scrollX, targetScrollX, lerpFactor);

    const camLeft = cam.scrollX;
    const camRight = cam.scrollX + this.scale.width;

    // 6. Update random event manager, pickups & temporary Boss cargo obstacles
    this.eventManager.update(dtSec, this.playerX, this.playerY, camRight, currentSeg);
    this.world.updatePickups(dtSec);
    this.world.updateTemporaryObstacles(dtSec);
    this.checkPickupCollisions();

    // 7. Trigger & update BossDirector + all bikes
    if (
      currentSeg.mechanicType === 'subway_boss' &&
      !this.bossDirector.isStarted() &&
      this.playerX >= this.world.bossTriggerX
    ) {
      this.bossDirector.start(currentSeg, this.playerX, this.playerY, camLeft, camRight);
    }

    const playerBoxForBoss = this.getPlayerHitbox();
    this.bossDirector.update(
      dtSec,
      this.playerX,
      this.playerY,
      playerBoxForBoss,
      this.hearts,
      camLeft,
      camRight,
    );
    if (this.isFinished) return;

    this.spawner.update(
      dtSec,
      this.trafficLight,
      camLeft,
      camRight,
      this.playerX,
      this.playerY,
      currentSeg,
    );

    // Keep player speech bubble clear of warnings & approaching bikes
    if (this.playerBubble) {
      const avoid = this.spawner.getBubbleAvoidRects(camLeft, this.playerX, this.playerY);
      placeBubbleAvoiding(
        this.playerBubble,
        this.playerX,
        this.playerY,
        tuning.player.width / 2,
        tuning.player.height / 2,
        camLeft,
        camRight,
        avoid,
        -1,
      );
    }

    // 8. Check bike collisions & near-misses
    this.checkBikeInteractions();
    if (this.isFinished) return;

    // 9. Check finish condition (reached subway turnstile in Segment 5)
    if (this.world.isBossGateUnlocked() && this.playerX >= this.world.finishX) {
      playSfx(this, 'sfx_finish_subway', { volume: 0.75 });
      this.finishRun('on_time');
      return;
    }

    // 10. Update sprint screen-edge speed lines, HUD, signals, banners & optional debug hitboxes
    this.updateSprintSpeedLines(dtSec);
    this.updateSignals(currentSeg);
    this.updateHud(dtSec, currentSeg);
    if (this.showDebugHitbox) {
      this.drawDebugHitboxes();
    }
  }

  private updatePlayer(dtSec: number, deltaMs: number): void {
    const p = tuning.player;

    if (this.freeSprintTimer > 0) {
      this.freeSprintTimer = Math.max(0, this.freeSprintTimer - dtSec);
    }

    let moveX = 0;
    let moveY = 0;
    if (this.cursors?.left.isDown || this.wasd?.A.isDown) moveX -= 1;
    if (this.cursors?.right.isDown || this.wasd?.D.isDown) moveX += 1;
    if (this.cursors?.up.isDown || this.wasd?.W.isDown) moveY -= 1;
    if (this.cursors?.down.isDown || this.wasd?.S.isDown) moveY += 1;

    if (moveX === 0 && moveY === 0 && (this.touchVecX !== 0 || this.touchVecY !== 0)) {
      moveX = this.touchVecX;
      moveY = this.touchVecY;
    }

    const len = Math.hypot(moveX, moveY);
    if (len > 1) {
      moveX /= len;
      moveY /= len;
    }
    const isMoving = len > 0.05;

    // Sprint & stamina (milk tea buff makes sprint free!)
    const shiftHeld = Boolean(this.shiftKey?.isDown || this.touchSprintHeld);
    if (!shiftHeld) {
      this.sprintExhausted = false;
    }

    const freeSprint = this.freeSprintTimer > 0;
    let isSprinting = false;
    if (shiftHeld && isMoving && (freeSprint || (!this.sprintExhausted && this.stamina > 0))) {
      isSprinting = true;
      if (!freeSprint) {
        this.stamina = Math.max(0, this.stamina - p.staminaDrainPerSec * dtSec);
        this.recoverDelayTimer = p.staminaRecoverDelaySec;
        if (this.stamina <= 0) {
          this.sprintExhausted = true;
        }
      } else {
        this.stamina = p.staminaMax;
      }
    } else if (!shiftHeld || freeSprint) {
      if (this.recoverDelayTimer > 0 && !freeSprint) {
        this.recoverDelayTimer = Math.max(0, this.recoverDelayTimer - dtSec);
      } else if (this.stamina < p.staminaMax) {
        this.stamina = Math.min(p.staminaMax, this.stamina + p.staminaRecoverPerSec * dtSec);
      }
    }

    const speed = isSprinting ? p.sprintSpeed : p.walkSpeed;
    this.isPlayerSprinting = isSprinting && this.knockbackTimer <= 0;

    if (this.knockbackTimer > 0) {
      this.knockbackTimer = Math.max(0, this.knockbackTimer - dtSec);
      this.playerX += this.knockbackVx * dtSec;
      this.playerY += this.knockbackVy * dtSec;
    } else {
      const windPushX = this.eventManager.getWindPushX();
      this.playerX += (moveX * speed + windPushX) * dtSec;
      this.playerY += moveY * speed * dtSec;
    }

    // Clamp to smooth segment playable corridor (keep player visibly inside Boss arena while Boss is active)
    const minX = this.bossArenaCameraLock
      ? Math.max(
          p.width / 2 + 8,
          Math.max(this.world.bossArenaLeftX, this.cameras.main.scrollX) + p.width / 2 + 10,
        )
      : p.width / 2 + 8;
    const maxX = this.world.totalWidth - p.width / 2 - 8;
    this.playerX = Phaser.Math.Clamp(this.playerX, minX, maxX);

    const bounds = this.world.getPlayableBoundsAtX(this.playerX);
    const pBoxBefore = this.getPlayerHitbox();
    const minY =
      p.hitboxBottomAligned && this.playerImage
        ? bounds.top + pBoxBefore.height + 4 - p.height / 2
        : bounds.top + p.height / 2 + 4;
    const maxY = bounds.bottom - p.height / 2 - 4;
    this.playerY = Phaser.Math.Clamp(this.playerY, minY, maxY);

    // Resolve static obstacle & Boss gate collisions using grounded hitbox
    const pBox = this.getPlayerHitbox();
    const resolved = this.world.resolvePlayerCollisions(
      pBox.centerX,
      pBox.centerY,
      pBox.width / 2,
      pBox.height / 2,
    );
    this.playerX = Phaser.Math.Clamp(this.playerX + (resolved.x - pBox.centerX), minX, maxX);
    this.playerY = Phaser.Math.Clamp(this.playerY + (resolved.y - pBox.centerY), minY, maxY);

    this.playerContainer
      .setPosition(this.playerX, this.playerY)
      .setDepth(depthFromFootY(this.playerY + p.height / 2));

    // Update facing & sprite/color state
    if (isMoving && Math.abs(moveX) > 0.08) {
      this.playerFacingRight = moveX >= 0;
    }

    if (this.playerImage) {
      const targetTex =
        (this.knockbackTimer > 0 || this.playerHitSpinTimer > 0 || this.pendingFailTimer > 0) &&
        hasTexture(this, p.hitSprite)
          ? p.hitSprite
          : this.hasHelmet && hasTexture(this, p.helmetSprite)
            ? p.helmetSprite
            : isSprinting && hasTexture(this, p.sprintSprite)
              ? p.sprintSprite
              : p.sprite;
      if (this.playerImage.texture.key !== targetTex) {
        const frame = this.textures.getFrame(targetTex);
        const targetH = targetTex === p.helmetSprite ? 68 : p.height;
        const targetW =
          frame && frame.height > 0
            ? Math.round((targetH * frame.width) / frame.height)
            : p.width;
        this.playerImage
          .setTexture(targetTex)
          .setDisplaySize(targetW, targetH)
          .setY((p.height - targetH) / 2);
      }
      this.playerImage.setFlipX(!this.playerFacingRight);
    } else if (this.playerRect && this.playerVisor) {
      const fillHex = freeSprint
        ? '#f59e0b'
        : isSprinting
          ? p.sprintColor
          : p.color;
      this.playerRect.setFillStyle(hexToNumber(fillHex));
      if (isMoving) {
        if (Math.abs(moveX) >= Math.abs(moveY)) {
          this.playerVisor.setSize(6, 18);
          this.playerVisor.setPosition(
            moveX >= 0 ? p.width / 2 - 5 : -p.width / 2 + 5,
            0,
          );
        } else {
          this.playerVisor.setSize(18, 6);
          this.playerVisor.setPosition(
            0,
            moveY >= 0 ? p.height / 2 - 5 : -p.height / 2 + 5,
          );
        }
      }
    }

    if (this.playerHelmetVisual) {
      this.playerHelmetVisual.setVisible(this.hasHelmet);
    }

    // Visual-only animation on playerVisualRoot (never modifies playerContainer or hitbox!)
    const j = tuning.juice;
    let visualBobY = 0;
    let visualAngle = 0;
    let visualScale = 1;

    if (this.playerHitSpinTimer > 0) {
      this.updatePlayerHitSpin(dtSec);
    } else {
      if (isMoving && this.knockbackTimer <= 0) {
        this.playerIdleSec = 0;
        const stepSec = isSprinting ? j.playerSprintStepSec : j.playerWalkStepSec;
        this.playerWalkPhase += (dtSec / Math.max(0.05, stepSec)) * Math.PI;
        visualBobY = -Math.abs(Math.sin(this.playerWalkPhase)) * j.playerWalkBobPx;
        if (isSprinting) {
          const facingSign = this.playerFacingRight ? 1 : -1;
          visualAngle =
            facingSign * j.playerSprintLeanDeg + Math.sin(this.playerWalkPhase) * 1.5;
          this.playerDustTimer -= dtSec;
          if (this.playerDustTimer <= 0) {
            this.playerDustTimer = j.playerDustIntervalSec;
            this.spawnSprintDustPuff();
          }
        } else {
          visualAngle = Math.sin(this.playerWalkPhase) * j.playerWalkSwayDeg;
          this.playerDustTimer = 0;
        }
      } else {
        this.playerWalkPhase = 0;
        this.playerDustTimer = 0;
        this.playerIdleSec += dtSec;
        if (this.playerIdleSec > j.playerIdleDelaySec) {
          const breathT =
            (this.playerIdleSec - j.playerIdleDelaySec) /
            Math.max(0.1, j.playerIdleCycleSec);
          visualScale =
            1 +
            (j.playerIdleScale - 1) * (0.5 - 0.5 * Math.cos(breathT * Phaser.Math.TAU));
        }
      }

      if (this.playerShoutPopTimer > 0) {
        this.playerShoutPopTimer = Math.max(0, this.playerShoutPopTimer - dtSec);
        const norm = 1 - this.playerShoutPopTimer / Math.max(0.05, j.playerShoutPopDurationSec);
        const popCurve = Math.sin(norm * Math.PI);
        visualScale *= 1 + (j.playerShoutPopScale - 1) * popCurve;
      }

      this.playerVisualRoot
        .setPosition(0, visualBobY)
        .setAngle(visualAngle)
        .setScale(visualScale);
    }

    // Invincibility blinking (visualRoot only so ground shadow stays stable)
    if (this.invincibleTimer > 0) {
      this.invincibleTimer = Math.max(0, this.invincibleTimer - dtSec);
      this.blinkAccumulatorMs += deltaMs;
      if (this.blinkAccumulatorMs >= p.blinkIntervalMs) {
        this.blinkAccumulatorMs = 0;
        const nextAlpha = this.playerVisualRoot.alpha < 0.5 ? 1 : 0.28;
        this.playerVisualRoot.setAlpha(nextAlpha);
      }
      if (this.invincibleTimer <= 0) {
        this.playerVisualRoot.setAlpha(1);
      }
    }

    // Player overhead monologue speech bubble
    if (this.playerBubbleTimer > 0) {
      this.playerBubbleTimer -= dtSec;
      if (this.playerBubbleTimer <= 0 && this.playerBubble) {
        this.playerBubble.destroy();
        this.playerBubble = undefined;
      }
    }
    this.playerMonologueTimer -= dtSec;
    if (this.playerMonologueTimer <= 0) {
      this.playerMonologueTimer = tuning.dialogue.playerMonologueIntervalSec;
      const monologue = getPlayerMonologue(this.route.id);
      if (monologue) {
        this.showPlayerBubble(monologue);
      }
    }
  }

  private showPlayerBubble(text: string): void {
    if (this.playerBubble) {
      this.playerBubble.destroy();
    }
    const cam = this.cameras.main;
    this.playerBubble = buildSpeechBubble(this, text, {
      x: this.playerX,
      y: this.playerY - tuning.player.height / 2 - 42,
      maxCharsPerLine: 12,
      bgColor: 0xe0f2fe,
      strokeColor: 0x0369a1,
      textColor: '#0c4a6e',
      fontSize: '12px',
      depth: 70,
    });
    this.playerBubbleTimer = tuning.dialogue.bubbleDurationSec;
    const avoid = this.spawner.getBubbleAvoidRects(cam.scrollX, this.playerX, this.playerY);
    placeBubbleAvoiding(
      this.playerBubble,
      this.playerX,
      this.playerY,
      tuning.player.width / 2,
      tuning.player.height / 2,
      cam.scrollX,
      cam.scrollX + this.scale.width,
      avoid,
      -1,
    );
  }

  private tryShout(): void {
    if (this.shoutCooldown > 0 || this.isFinished) return;

    this.shoutCooldown = tuning.shout.cooldownSec;
    this.shoutCount += 1;

    if (!this.tutorialDismissed) {
      this.tutorialDismissed = true;
      this.tutorialBanner.setVisible(false);
    }

    playSfx(this, 'sfx_shout', { volume: 0.7 });
    this.playerShoutPopTimer = tuning.juice.playerShoutPopDurationSec;

    const inBossFight = this.bossDirector.isFightActive();
    let msg: string;
    let ringTargetRadius = tuning.shout.radius;
    if (inBossFight) {
      const outcome = this.bossDirector.onPlayerShout();
      ringTargetRadius = 190;
      msg = outcome.label
        ? `${tuning.shout.label}（${outcome.label}）`
        : tuning.shout.label;
    } else {
      const affected = this.spawner.applyShoutSlow(this.playerX, this.playerY);
      msg =
        affected > 0
          ? `${tuning.shout.label} (减速×${affected})`
          : tuning.shout.label;
    }

    if (hasTexture(this, 'fx_shout_ring')) {
      const ringImg = this.add
        .image(this.playerX, this.playerY, 'fx_shout_ring')
        .setDisplaySize(28, 28)
        .setAlpha(0.85)
        .setDepth(45);
      this.tweens.add({
        targets: ringImg,
        displayWidth: ringTargetRadius * 2,
        displayHeight: ringTargetRadius * 2,
        alpha: 0,
        duration: 340,
        ease: 'Cubic.Out',
        onComplete: () => ringImg.destroy(),
      });
    } else {
      const ring = this.add
        .circle(this.playerX, this.playerY, 14, 0xfef08a, 0.14)
        .setStrokeStyle(3, 0xfef08a, 0.95)
        .setDepth(45);

      const targetScale = ringTargetRadius / 14;
      this.tweens.add({
        targets: ring,
        scaleX: targetScale,
        scaleY: targetScale,
        alpha: 0,
        duration: 340,
        ease: 'Cubic.Out',
        onComplete: () => ring.destroy(),
      });
    }

    this.spawnFloatingText(this.playerX, this.playerY - 38, msg, '#fef08a', '18px');
  }

  private checkPickupCollisions(): void {
    const pBox = this.getPlayerHitbox();
    const pRadius = Math.max(pBox.width, pBox.height) * 0.5;
    const pad = tuning.items.pickupRadiusPadding;
    const cam = this.cameras.main;

    for (const item of this.world.pickups) {
      if (item.collected) continue;
      const dist = Math.hypot(pBox.centerX - item.x, pBox.centerY - item.y);
      if (dist <= pRadius + item.size * 0.5 + pad) {
        item.collected = true;
        const screenX = item.x - cam.scrollX;
        const screenY = item.y - cam.scrollY;
        item.visual.destroy();
        this.spawnPickupFlyToHud(item.kind, screenX, screenY);
        this.applyPickup(item.kind);
      }
    }
  }

  private applyPickup(kind: ItemKind): void {
    this.itemsCollected[kind] += 1;
    playSfx(this, 'sfx_pickup', { volume: 0.7 });

    if (kind === 'changfen') {
      if (this.hearts < tuning.player.maxHearts) {
        this.hearts = Math.min(
          tuning.player.maxHearts,
          this.hearts + tuning.items.changfenHeal,
        );
        this.spawnFloatingText(this.playerX, this.playerY - 34, '回 1 颗心', '#4ade80', '20px', 0.65);
      } else {
        this.score += tuning.items.changfenOverflowScore;
        this.spawnFloatingText(
          this.playerX,
          this.playerY - 34,
          `满血 +${tuning.items.changfenOverflowScore}分`,
          '#fde047',
          '19px',
          0.65,
        );
      }
    } else if (kind === 'milktea') {
      this.stamina = tuning.player.staminaMax;
      this.sprintExhausted = false;
      this.freeSprintTimer = tuning.items.milkteaFreeSprintSec;
      this.spawnFloatingText(
        this.playerX,
        this.playerY - 34,
        `无限冲刺 ${tuning.items.milkteaFreeSprintSec}秒`,
        '#fbbf24',
        '20px',
        0.65,
      );
    } else if (kind === 'helmet') {
      if (!this.hasHelmet) {
        this.hasHelmet = true;
        this.spawnFloatingText(this.playerX, this.playerY - 34, '挡住 1 次撞击', '#4ade80', '20px', 0.65);
      } else {
        this.score += tuning.items.helmetOverflowScore;
        this.spawnFloatingText(
          this.playerX,
          this.playerY - 34,
          `已有头盔 +${tuning.items.helmetOverflowScore}分`,
          '#86efac',
          '19px',
          0.65,
        );
      }
    }
  }

  private getPlayerHitbox(): Phaser.Geom.Rectangle {
    const p = tuning.player;
    const ratio = tuning.hitbox.ratio;
    const [sx, sy] = p.hitboxScale ?? [1, 1];
    const w = p.width * ratio * sx;
    const h = p.height * ratio * sy;
    const offsetX = (p.hitboxOffsetX ?? 0) * (this.playerFacingRight ? 1 : -1);
    if (p.hitboxBottomAligned && this.playerImage) {
      const footY = this.playerY + p.height / 2;
      return new Phaser.Geom.Rectangle(this.playerX + offsetX - w / 2, footY - h, w, h);
    }
    return new Phaser.Geom.Rectangle(this.playerX + offsetX - w / 2, this.playerY - h / 2, w, h);
  }

  private checkBikeInteractions(): void {
    const playerBox = this.getPlayerHitbox();
    const margin = tuning.hitbox.nearMissMargin;
    const nearMissBox = new Phaser.Geom.Rectangle(
      playerBox.x - margin,
      playerBox.y - margin,
      playerBox.width + margin * 2,
      playerBox.height + margin * 2,
    );

    for (const bike of this.spawner.bikes) {
      if (bike.state === 'pre_warn' || bike.state === 'boss_telegraph') continue;

      const bikeBox = this.spawner.getHitbox(bike);

      if (Phaser.Geom.Intersects.RectangleToRectangle(playerBox, bikeBox)) {
        // Boss damage is handled exclusively by BossDirector (enforcing 1-heart-per-move & transition immunity)
        if (!bike.config.isBoss && this.invincibleTimer <= 0 && !bike.hasHitPlayer) {
          bike.hasHitPlayer = true;
          bike.nearMissAwarded = true;
          bike.inNearMissZone = false;
          this.onPlayerHit(bike);
          if (this.isFinished) return;
        }
        continue;
      }

      if (bike.hasHitPlayer || bike.nearMissAwarded) continue;

      const inNearZone = Phaser.Geom.Intersects.RectangleToRectangle(nearMissBox, bikeBox);
      if (inNearZone) {
        if (this.invincibleTimer <= 0) {
          bike.inNearMissZone = true;
        }
      } else if (bike.inNearMissZone) {
        bike.inNearMissZone = false;
        bike.nearMissAwarded = true;
        this.onNearMiss();
      }
    }
  }

  private onPlayerHit(bike: BikeEntity): void {
    // Rider never stops: drops a speech bubble and zooms off
    this.spawner.showRiderHitBubble(bike);
    const isDeliveryBike = bike.config.id === 'delivery' || bike.config.id === 'brake_stop';
    this.applyPlayerDamage(bike.x, bike.y, () => {
      if (isDeliveryBike) {
        this.deliveryHitsTaken += 1;
      }
    });
  }

  private onPlayerHitByBoss(hit: BossHitResult): void {
    const isDeliveryBoss = this.route.boss.id === 'knight_boss';
    this.applyPlayerDamage(hit.hitX, hit.hitY, () => {
      this.bossDirector.notifyHeartLost(hit.phaseIndex);
      if (isDeliveryBoss) {
        this.deliveryHitsTaken += 1;
      }
    });
  }

  private applyPlayerDamage(
    sourceX: number,
    sourceY: number,
    onHeartLost?: () => void,
  ): void {
    if (
      this.isFinished ||
      this.pendingFailTimer > 0 ||
      this.invincibleTimer > 0 ||
      this.bossDirector.isTransitionInvulnerable()
    ) {
      return;
    }

    this.invincibleTimer = tuning.player.invincibleDurationSec;
    this.blinkAccumulatorMs = 0;

    // Knockback away from hazard
    let dx = this.playerX - sourceX;
    let dy = this.playerY - sourceY;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) {
      dx = -1;
      dy = 0;
    } else {
      dx /= dist;
      dy /= dist;
    }
    this.knockbackVx = dx * tuning.player.knockbackSpeed;
    this.knockbackVy = dy * tuning.player.knockbackSpeed;
    this.knockbackTimer = tuning.player.knockbackDurationSec;

    // Helmet blocks 1 hit cleanly!
    if (this.hasHelmet) {
      this.hasHelmet = false;
      this.helmetBlocks += 1;
      playSfx(this, 'sfx_helmet_block', { volume: 0.75 });
      this.shakeCamera(90, 0.005);
      this.playerShoutPopTimer = tuning.juice.playerShoutPopDurationSec;
      this.spawnFloatingText(
        this.playerX,
        this.playerY - 36,
        '头盔挡住一撞！',
        '#4ade80',
        '21px',
      );
      return;
    }

    this.hearts -= 1;
    const lostHeartIndex = Math.max(0, this.hearts);
    this.hitsTaken += 1;
    if (this.firstHitSegment === null) {
      this.firstHitSegment = this.currentSegmentId;
    }
    onHeartLost?.();
    playSfx(this, 'sfx_hit', { volume: 0.75 });

    // Immediately swap to hit expression so the hitstop freeze frame shows impact clearly
    if (this.playerImage && hasTexture(this, tuning.player.hitSprite)) {
      const p = tuning.player;
      const frame = this.textures.getFrame(p.hitSprite);
      const targetW =
        frame && frame.height > 0
          ? Math.round((p.height * frame.width) / frame.height)
          : p.width;
      this.playerImage
        .setTexture(p.hitSprite)
        .setDisplaySize(targetW, p.height)
        .setY(0);
    }

    this.spawnFloatingText(this.playerX, this.playerY - 34, '-1 ♥', '#f87171', '22px', 0.65);
    this.spawnHeartBreak(lostHeartIndex);

    // Hitstop -> then shake, red edge flash, spin + star burst
    if (tuning.juice.hitstopSec > 0) {
      this.hitstopTimer = tuning.juice.hitstopSec;
      this.pendingHitFx = true;
    } else {
      this.triggerHitImpactFx();
    }

    if (this.hearts <= 0) {
      this.pendingFailTimer = 0.42;
    }
  }

  private triggerHitImpactFx(): void {
    const j = tuning.juice;
    this.shakeCamera(j.hitShakeDurationSec * 1000, j.hitShakeIntensity);
    if (!this.reducedMotion && j.hitFlashDurationSec > 0) {
      this.hitFlashTimer = j.hitFlashDurationSec;
      this.hitFlashGraphics.setAlpha(0.85);
    }
    this.playerHitSpinTimer = j.hitSpinDurationSec;

    const useStarImg = hasTexture(this, 'fx_star');
    const starCount = Math.max(3, j.hitStarCount);
    const headY = this.playerY - tuning.player.height * 0.25;
    for (let i = 0; i < starCount; i++) {
      const angle = (Phaser.Math.TAU / starCount) * i - Math.PI / 2;
      const star = useStarImg
        ? this.add
            .image(this.playerX, headY, 'fx_star')
            .setDisplaySize(22, 22)
            .setDepth(52)
        : addText(this, this.playerX, headY, '★', {
            fontSize: '19px',
            color: '#fde047',
          })
            .setOrigin(0.5)
            .setDepth(52);

      this.tweens.add({
        targets: star,
        x: this.playerX + Math.cos(angle) * 48,
        y: headY + Math.sin(angle) * 40 - 10,
        angle: (i % 2 === 0 ? 1 : -1) * 140,
        alpha: 0,
        duration: 440,
        ease: 'Quad.Out',
        onComplete: () => star.destroy(),
      });
    }
  }

  private updatePlayerHitSpin(dtSec: number): void {
    if (this.playerHitSpinTimer <= 0) return;
    const total = Math.max(0.05, tuning.juice.hitSpinDurationSec);
    this.playerHitSpinTimer = Math.max(0, this.playerHitSpinTimer - dtSec);
    const progress = 1 - this.playerHitSpinTimer / total;
    const eased = 1 - Math.pow(1 - progress, 3);
    this.playerVisualRoot
      .setPosition(0, 0)
      .setScale(1)
      .setAngle(this.playerHitSpinTimer <= 0 ? 0 : eased * 360);
  }

  private spawnHeartBreak(heartIndex: number): void {
    const startX = this.heartsText.x + heartIndex * 28 + 12;
    const startY = this.heartsText.y + 15;
    const durationMs = tuning.juice.heartBreakDurationSec * 1000;

    // Two crisp vector half-hearts expanding, splitting apart, and fading out
    const makeHalf = (side: -1 | 1) => {
      const g = this.add.graphics().setPosition(startX, startY).setScrollFactor(0).setDepth(108);
      g.fillStyle(0xf87171, 1);
      g.lineStyle(2, 0x0f172a, 1);
      g.beginPath();
      if (side === -1) {
        g.moveTo(0, 10);
        g.lineTo(-10, -1);
        g.arc(-5, -4, 5.5, Math.PI, 0, false);
        g.lineTo(0, -1);
        g.lineTo(-2, 4);
        g.closePath();
      } else {
        g.moveTo(0, 10);
        g.lineTo(-2, 4);
        g.lineTo(0, -1);
        g.arc(5, -4, 5.5, Math.PI, 0, false);
        g.lineTo(10, -1);
        g.closePath();
      }
      g.fillPath();
      g.strokePath();
      return g;
    };

    const leftHalf = makeHalf(-1);
    const rightHalf = makeHalf(1);

    this.tweens.add({
      targets: leftHalf,
      x: startX - 20,
      y: startY + 26,
      scaleX: 1.55,
      scaleY: 1.55,
      angle: -38,
      alpha: 0,
      duration: durationMs,
      ease: 'Cubic.Out',
      onComplete: () => leftHalf.destroy(),
    });
    this.tweens.add({
      targets: rightHalf,
      x: startX + 20,
      y: startY + 28,
      scaleX: 1.55,
      scaleY: 1.55,
      angle: 42,
      alpha: 0,
      duration: durationMs,
      ease: 'Cubic.Out',
      onComplete: () => rightHalf.destroy(),
    });
  }

  private spawnPickupFlyToHud(kind: ItemKind, startScreenX: number, startScreenY: number): void {
    const spec = tuning.items.specs[kind];
    const targetX = kind === 'changfen' ? 62 : kind === 'milktea' ? 128 : 158;
    const targetY = kind === 'milktea' ? 53 : 24;
    const totalMs = tuning.juice.pickupFlyDurationSec * 1000;

    let icon: Phaser.GameObjects.Image | Phaser.GameObjects.Arc;
    if (hasTexture(this, spec.sprite)) {
      icon = this.add
        .image(startScreenX, startScreenY, spec.sprite)
        .setDisplaySize(spec.size, spec.size)
        .setScrollFactor(0)
        .setDepth(108);
    } else {
      icon = this.add
        .circle(startScreenX, startScreenY, spec.size * 0.45, hexToNumber(spec.color))
        .setStrokeStyle(2, 0x0f172a)
        .setScrollFactor(0)
        .setDepth(108);
    }

    const baseScaleX = icon.scaleX;
    const baseScaleY = icon.scaleY;

    // Step 1: pop bigger, Step 2: fly into matching HUD widget
    this.tweens.add({
      targets: icon,
      scaleX: baseScaleX * 1.48,
      scaleY: baseScaleY * 1.48,
      duration: totalMs * 0.25,
      ease: 'Back.Out',
      onComplete: () => {
        this.tweens.add({
          targets: icon,
          x: targetX,
          y: targetY,
          scaleX: baseScaleX * 0.65,
          scaleY: baseScaleY * 0.65,
          alpha: 0.25,
          duration: totalMs * 0.75,
          ease: 'Cubic.In',
          onComplete: () => icon.destroy(),
        });
      },
    });
  }

  private spawnSprintDustPuff(): void {
    const facingSign = this.playerFacingRight ? 1 : -1;
    const footX = this.playerX - facingSign * 10 + Phaser.Math.Between(-4, 4);
    const footY = this.playerY + tuning.player.height / 2 - 4 + Phaser.Math.Between(-2, 2);
    const puff = this.add
      .circle(footX, footY, Phaser.Math.Between(5, 8), 0xe2e8f0, 0.65)
      .setDepth(19);

    this.tweens.add({
      targets: puff,
      x: footX - facingSign * Phaser.Math.Between(14, 24),
      y: footY - Phaser.Math.Between(8, 16),
      scaleX: 1.6,
      scaleY: 1.6,
      alpha: 0,
      duration: 320,
      ease: 'Quad.Out',
      onComplete: () => puff.destroy(),
    });
  }

  private updateSprintSpeedLines(dtSec: number): void {
    const targetAlpha = this.isPlayerSprinting ? 0.62 : 0;
    this.sprintLineAlpha = Phaser.Math.Linear(
      this.sprintLineAlpha,
      targetAlpha,
      Math.min(1, dtSec * 12),
    );
    const g = this.sprintSpeedLinesGraphics;
    if (this.sprintLineAlpha <= 0.02) {
      if (g.alpha !== 0) g.setAlpha(0);
      return;
    }

    const { width, height } = this.scale;
    this.sprintLineOffset = (this.sprintLineOffset + dtSec * 920) % 160;
    g.clear();
    g.setAlpha(this.sprintLineAlpha);
    g.lineStyle(2.5, 0xf8fafc, 0.65);

    const rowCount = 8;
    const topPad = 104;
    const usableH = height - topPad - 24;
    for (let i = 0; i < rowCount; i++) {
      const y = topPad + (usableH / (rowCount - 1)) * i;
      const shift = ((this.sprintLineOffset + i * 53) % 140) - 40;
      const len = 46 + (i % 3) * 20;
      // Left edge streak
      g.lineBetween(Math.max(0, 14 + shift * 0.35), y, Math.min(140, 14 + shift * 0.35 + len), y);
      // Right edge streak
      g.lineBetween(
        Math.min(width, width - 14 - shift * 0.35),
        y + 12,
        Math.max(width - 140, width - 14 - shift * 0.35 - len),
        y + 12,
      );
    }
  }

  private onNearMiss(): void {
    const j = tuning.juice;
    this.nearMissCount += 1;
    if (this.nearMissComboTimer > 0) {
      this.nearMissComboCount += 1;
    } else {
      this.nearMissComboCount = 1;
    }
    this.nearMissComboTimer = j.nearMissComboWindowSec;

    const bonus = (this.nearMissComboCount - 1) * j.nearMissComboBonusScore;
    const gain = tuning.hitbox.nearMissScore + bonus;
    this.score += gain;
    playSfx(this, 'sfx_near_miss', { volume: 0.45 });

    this.spawnFloatingText(
      this.playerX,
      this.playerY - 32,
      `擦肩 +${gain}`,
      '#fde047',
      '20px',
      j.nearMissFloatDurationSec,
    );
    if (this.nearMissComboCount >= 2) {
      this.spawnFloatingText(
        this.playerX,
        this.playerY - 60,
        `连击 ×${this.nearMissComboCount}`,
        '#fb923c',
        '23px',
        j.nearMissFloatDurationSec + 0.1,
      );
    }

    if (!this.reducedMotion && this.slowMoCooldownTimer <= 0) {
      this.slowMoTimer = j.nearMissSlowDurationSec;
      this.slowMoCooldownTimer = j.nearMissSlowCooldownSec;
      this.time.timeScale = j.nearMissSlowScale;
      this.tweens.timeScale = j.nearMissSlowScale;
    }
  }

  private spawnFloatingText(
    x: number,
    y: number,
    content: string,
    color: string,
    fontSize: string,
    durationSec = 0.72,
  ): void {
    const text = addText(this, x, y, content, {
      fontSize,
      color,
      stroke: '#0f172a',
      strokeThickness: 4,
    })
      .setOrigin(0.5)
      .setDepth(60);

    this.tweens.add({
      targets: text,
      y: y - 48,
      alpha: 0,
      duration: durationSec * 1000,
      ease: 'Cubic.Out',
      onComplete: () => text.destroy(),
    });
  }

  private updateSignals(currentSeg: SegmentRuntime): void {
    const phase: TrafficLightPhase = this.trafficLight.phase;
    const blinkOn = Math.floor(this.elapsedRealSec * 6) % 2 === 0;

    let pedColor = 0x22c55e;
    let vehColor = 0xef4444;
    let badgeBg = 0x166534;
    let badgeStroke = 0x86efac;
    let badgeLabel = `行人绿灯 ${this.trafficLight.remainingSec.toFixed(1)}s`;

    const rushGreenNow = this.eventManager.isRushGreenActive(this.trafficLight);
    if (rushGreenNow) {
      pedColor = blinkOn ? 0xef4444 : 0x7f1d1d;
      vehColor = 0x22c55e;
      badgeBg = 0x991b1b;
      badgeStroke = 0xfef08a;
      badgeLabel = `抢绿灯! ${this.trafficLight.remainingSec.toFixed(1)}s`;
    } else if (phase === 'warning') {
      pedColor = blinkOn ? 0xfacc15 : 0x422006;
      vehColor = 0xf59e0b;
      badgeBg = 0x854d0e;
      badgeStroke = 0xfde047;
      badgeLabel = `即将变红 ${this.trafficLight.remainingSec.toFixed(1)}s`;
    } else if (phase === 'pedestrian_red') {
      pedColor = 0xef4444;
      vehColor = 0x22c55e;
      badgeBg = 0x991b1b;
      badgeStroke = 0xfca5a5;
      badgeLabel = `行人红灯 ${this.trafficLight.remainingSec.toFixed(1)}s`;
    }

    for (const lamp of this.world.signalLamps) {
      lamp.pedLamp.setFillStyle(pedColor);
      lamp.vehLamp.setFillStyle(vehColor);
    }

    // Center context badge adapts to segment (Traffic light in Seg 3, Segment badge elsewhere)
    if (currentSeg.mechanicType === 'crosswalk') {
      this.contextBadgeBg.setFillStyle(badgeBg).setStrokeStyle(1.5, badgeStroke);
      this.contextBadgeText.setText(badgeLabel);
    } else {
      this.contextBadgeBg
        .setFillStyle(0x1e293b)
        .setStrokeStyle(1.5, hexToNumber(currentSeg.accentColor));
      this.contextBadgeText.setText(currentSeg.name);
    }
  }

  private updateHud(dtSec: number, currentSeg: SegmentRuntime): void {
    // Hearts + Helmet
    const full = '♥ '.repeat(Math.max(0, this.hearts));
    const empty = '♡ '.repeat(Math.max(0, tuning.player.maxHearts - this.hearts));
    this.heartsText.setText((full + empty).trim());
    this.helmetHudTag.setVisible(this.hasHelmet);

    // Stamina bar (+ Milk Tea free-sprint indicator)
    const staminaPct = Phaser.Math.Clamp(this.stamina / tuning.player.staminaMax, 0, 1);
    this.staminaBarFill.setDisplaySize(140 * staminaPct, 12);
    if (this.freeSprintTimer > 0) {
      this.staminaBarFill.setFillStyle(0xf59e0b);
      this.staminaLabel.setText(`奶茶${this.freeSprintTimer.toFixed(0)}s`).setColor('#fde047');
    } else {
      this.staminaLabel.setText('体力').setColor('#94a3b8');
      this.staminaBarFill.setFillStyle(
        this.sprintExhausted ? 0xf87171 : staminaPct < 0.25 ? 0xfacc15 : 0x38bdf8,
      );
    }

    // Shout cooldown bar
    const shoutReady = this.shoutCooldown <= 0;
    const shoutPct = shoutReady
      ? 1
      : 1 - this.shoutCooldown / tuning.shout.cooldownSec;
    this.shoutBarFill.setDisplaySize(130 * Phaser.Math.Clamp(shoutPct, 0, 1), 7);
    this.shoutBarFill.setFillStyle(shoutReady ? 0xfacc15 : 0x64748b);
    this.shoutText.setText(
      shoutReady ? '喊话: 就绪' : `喊话冷却 ${this.shoutCooldown.toFixed(1)}s`,
    );
    this.shoutText.setColor(shoutReady ? '#fde047' : '#94a3b8');

    // Game clock (red + pulse every second when < 1 minute left)
    this.clockText.setText(formatGameClock(this.gameSeconds));
    const leftGameSec = this.endGameSeconds - this.gameSeconds;
    if (leftGameSec < tuning.juice.clockUrgentThresholdSec) {
      this.clockText.setColor('#f87171');
      const pulseKey = Math.floor(this.elapsedRealSec);
      if (pulseKey !== this.clockLastPulseSec) {
        this.clockLastPulseSec = pulseKey;
        this.clockPulseTween?.stop();
        this.clockText.setScale(tuning.juice.clockPulseScale);
        this.clockPulseTween = this.tweens.add({
          targets: this.clockText,
          scaleX: 1,
          scaleY: 1,
          duration: 240,
          ease: 'Quad.Out',
        });
      }
    } else if (leftGameSec <= 300) {
      this.clockLastPulseSec = -1;
      if (this.clockText.scaleX !== 1) this.clockText.setScale(1);
      this.clockText.setColor('#facc15');
    } else {
      this.clockLastPulseSec = -1;
      if (this.clockText.scaleX !== 1) this.clockText.setScale(1);
      this.clockText.setColor('#f8fafc');
    }

    // Score & near miss
    this.scoreText.setText(`擦肩: ${this.nearMissCount}   分数: ${this.score}`);

    // Progress bar across all 5 segments
    const pct = Phaser.Math.Clamp(
      (this.playerX - tuning.player.startX) /
        (this.world.finishX - tuning.player.startX),
      0,
      1,
    );
    const barW = 390;
    const barX = this.scale.width / 2 - barW / 2;
    this.progressFill.setDisplaySize(barW * pct, 8);
    this.progressDot.setX(barX + barW * pct);

    // Switch top-center HUD to Boss HUD ("Boss 名 + 3 格阶段条 + 当前阶段名") during Boss fight
    const bossSnap = this.bossDirector.getHudSnapshot();
    const showBossHud = bossSnap.visible && currentSeg.mechanicType === 'subway_boss';
    for (const item of this.normalCenterHudItems) {
      if ('setVisible' in item && typeof item.setVisible === 'function') {
        item.setVisible(!showBossHud);
      }
    }
    this.bossHudContainer.setVisible(showBossHud);
    if (showBossHud) {
      this.bossHudNameText.setText(bossSnap.bossName);
      this.bossHudPhaseBadgeBg
        .setFillStyle(bossSnap.defeated ? 0x166534 : bossSnap.inTransition ? 0x92400e : 0x7f1d1d)
        .setStrokeStyle(1.5, bossSnap.defeated ? 0x4ade80 : 0xfde047);
      this.bossHudPhaseBadgeText.setText(
        bossSnap.defeated
          ? '闸机已开！'
          : bossSnap.inIntro
            ? `开场 · ${bossSnap.phaseName}`
            : bossSnap.inTransition
              ? `转阶段 · ${bossSnap.phaseName}`
              : bossSnap.phaseName,
      );
      this.bossHudPhaseBars.forEach((cell, idx) => {
        if (idx < bossSnap.phaseIndex) {
          cell.setFillStyle(0x4ade80).setStrokeStyle(1.5, 0x86efac);
        } else if (idx === bossSnap.phaseIndex && !bossSnap.defeated) {
          cell
            .setFillStyle(bossSnap.inTransition ? 0xf59e0b : 0xef4444)
            .setStrokeStyle(2, 0xfde047);
        } else {
          cell.setFillStyle(0x334155).setStrokeStyle(1.5, 0x475569);
        }
      });
      const stepLabel = bossSnap.defeated
        ? '已击败'
        : `阶段 ${Math.min(bossSnap.phaseIndex + 1, bossSnap.phaseCount)}/${bossSnap.phaseCount}`;
      this.bossHudSubText.setText(
        `${stepLabel} · 躲过 ${bossSnap.movesDodged}/${bossSnap.movesTotal} 招`,
      );
    }

    // Event countdown banner
    if (this.eventManager.activeEvent) {
      const meta = linesConfig.events[this.eventManager.activeEvent];
      this.eventBannerText.setText(
        `${meta.title} (${this.eventManager.activeRemainingSec.toFixed(1)}s) · ${meta.banner}`,
      );
      this.eventBannerContainer.setVisible(true);
    }

    // Debut toast fade
    if (this.debutToastTimer > 0) {
      this.debutToastTimer -= dtSec;
      if (this.debutToastTimer <= 0.4) {
        this.debutToastContainer.setAlpha(Math.max(0, this.debutToastTimer / 0.4));
      }
      if (this.debutToastTimer <= 0) {
        this.debutToastContainer.setVisible(false);
      }
    }

    void currentSeg;
  }

  private drawDebugHitboxes(): void {
    const g = this.debugGraphics;
    g.clear();

    const pBox = this.getPlayerHitbox();
    const margin = tuning.hitbox.nearMissMargin;

    // Shout radius
    g.lineStyle(1.5, 0x38bdf8, 0.7);
    g.strokeCircle(this.playerX, this.playerY, tuning.shout.radius);

    // Near-miss box
    g.lineStyle(1.5, 0xfacc15, 0.85);
    g.strokeRect(
      pBox.x - margin,
      pBox.y - margin,
      pBox.width + margin * 2,
      pBox.height + margin * 2,
    );

    // Player hitbox (85%)
    g.lineStyle(2, 0x4ade80, 1);
    g.strokeRect(pBox.x, pBox.y, pBox.width, pBox.height);

    // Static obstacles (grounded bottom-aligned footprint)
    g.lineStyle(1.5, 0xf59e0b, 0.85);
    for (const obs of this.world.obstacles) {
      const box = this.world.getObstacleHitbox(obs);
      g.strokeRect(box.x, box.y, box.width, box.height);
    }

    // Bike hitboxes (including dynamic raincoat expansion & Boss)
    g.lineStyle(2, 0xf87171, 1);
    for (const bike of this.spawner.bikes) {
      if (bike.state === 'pre_warn' || !bike.visualRoot.visible) continue;
      const bBox = this.spawner.getHitbox(bike);
      g.strokeRect(bBox.x, bBox.y, bBox.width, bBox.height);
    }

    // Boss safe zones & drop hazard circles (H key)
    this.bossDirector.drawDebug(g, this.playerX, this.playerY);
  }

  private finishRun(ending: EndingType): void {
    if (this.isFinished) return;
    this.isFinished = true;
    this.resetTimeScale();
    this.bossDirector.reportDevMetricsIfNeeded();
    const bossStats = this.bossDirector.getStats();

    const result: RunResult = {
      ending,
      elapsedRealSec: this.elapsedRealSec,
      finalGameSeconds: this.gameSeconds,
      heartsLeft: Math.max(0, this.hearts),
      hitsTaken: this.hitsTaken,
      helmetBlocks: this.helmetBlocks,
      nearMissCount: this.nearMissCount,
      score: this.score,
      shoutCount: this.shoutCount,
      itemsCollected: { ...this.itemsCollected },
      triggeredEvent: this.eventManager.triggeredEvent,
      reachedSegment: this.reachedSegmentId,
      firstHitSegment: this.firstHitSegment,
      ...bossStats,
      deliveryHitsTaken: this.deliveryHitsTaken,
      date: this.runContext.date,
      startedDate: this.runStartedDate,
      routeId: this.runContext.routeId,
      routeName: this.runContext.routeName,
      mode: this.runContext.mode,
      isChallenge: this.runContext.isChallenge,
    };

    this.scene.start('ResultScene', result);
  }
}
