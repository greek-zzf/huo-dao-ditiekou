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
  ToutBikeBehavior,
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
import { isTouchDevice, tryVibrate } from '../systems/TouchSupport';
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
import { Crowd } from '../systems/Crowd';
import { Rage } from '../systems/Rage';
import { Wrecks } from '../systems/Wrecks';
import type { WreckParts } from '../systems/Wrecks';
import { Night } from '../systems/Night';
import type { NightLight } from '../systems/Night';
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

/** On-screen touch control layout, in game pixels (1280×720 canvas). */
const TOUCH_UI = {
  stickHomeX: 200,
  stickHomeBottom: 170,
  stickRadius: 84,
  /** How far from the centre a thumb may land and still grab the stick. */
  stickGrabRadius: 165,
  knobRadius: 38,
  deadZonePx: 12,
  deadZoneRatio: 0.12,
  fullSpeedRatio: 0.7,
  buttonRadius: 64,
  sprintRight: 240,
  sprintBottom: 100,
  shoutRight: 92,
  shoutBottom: 158,
  pauseX: 1030,
  pauseY: 27,
  hintMaxSec: 6,
} as const;

const RAGE_HINT_KEY = 'huo_dao_ditiekou_rage_hint_v1';

function getComboPraise(count: number): string {
  if (count >= 8) return '电鸡都怕你';
  if (count >= 5) return '深圳身法';
  if (count >= 3) return '丝滑';
  return '连击';
}

/** Time to walk down the station stairs. */
const ENTER_STAIRS_SEC = 0.75;
const CROWD_SLOW_SEC = 0.3;
const SHOVE_SEC = 0.35;
const WAVE_STAMINA_COST = 25;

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
  private toutsRepelled = 0;
  private timesBlocked = 0;
  private rage!: Rage;
  private wrecks!: Wrecks;
  private bikesSmashed = 0;
  private bikesToppled = 0;
  private maxCombo = 0;
  /** Being hit adds rage too, once the impact freeze is over. */
  private rageAfterHit = false;
  /** Bikes sent flying during the current 急眼, for the ×N counter. */
  private smashStreak = 0;
  /** Walking down into the station: seconds so far, or -1 while the run is still on. */
  private enteringSec = -1;
  private enterFrom = { x: 0, y: 0 };
  private bossComplained = false;
  private slowMoScale = 1;
  private crowd?: Crowd;
  private night?: Night;
  private unlitHitsTaken = 0;
  private crowdBumps = 0;
  private crowdSlowTimer = 0;
  private crowdTipTimer = 0;
  private wavesCancelled = 0;
  /** Shoved by a sound wave: speed left to apply. */
  private shoveTimer = 0;
  private shoveVx = 0;
  /** Held up by a tout: no moving, but the clock keeps running. */
  private blockedTimer = 0;
  private toutGraceTimer = 0;
  private lastMoveSignX = 0;
  private turnDelayTimer = 0;
  private luggage?: Phaser.GameObjects.Image | Phaser.GameObjects.Rectangle;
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
  private touchVecX = 0;
  private touchVecY = 0;
  private touchSprintHeld = false;
  private touchSprintPointerId: number | null = null;
  private touchStickBase?: Phaser.GameObjects.Arc;
  private touchStickKnob?: Phaser.GameObjects.Arc;
  private touchButtonsContainer?: Phaser.GameObjects.Container;
  private touchShoutBtn?: Phaser.GameObjects.Arc;
  private touchShoutLabel?: Phaser.GameObjects.Text;
  private touchSprintBtn?: Phaser.GameObjects.Arc;
  private touchStickHint?: Phaser.GameObjects.Text;
  private controlsHintText?: Phaser.GameObjects.Text;
  private tutorialText?: Phaser.GameObjects.Text;

  // Pause (button / Esc / P / leaving the tab or app)
  private isPaused = false;
  private pauseButton?: Phaser.GameObjects.Container;
  private pauseOverlayEl?: HTMLDivElement;
  private pauseKeyListener?: (e: KeyboardEvent) => void;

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
    if (this.world.segments.some((seg) => seg.crowd)) {
      this.crowd = new Crowd(this, this.world.segments, this.runRng.fork('crowd'));
    }

    if (this.world.segments.some((seg) => seg.night)) {
      this.night = new Night(this, this.world.segments, () => this.reducedMotion);
    }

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
          this.showDebutToast(`Boss：${bossName}！扛过 ${phaseCount} 个阶段冲进地铁站`);
        },
        onPhaseTransition: (phaseIndex, phaseName) => {
          this.showDebutToast(`第 ${phaseIndex + 1} 阶段：${phaseName}！`);
        },
        onMoveDodged: () => {
          this.score += 20;
          this.gainRage(tuning.rage.bossDodgeGain);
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
          this.startFinale();
        },
        onFlashWarn: (warnSec) => {
          this.night?.warnFlash(warnSec);
          playSfx(this, 'sfx_flash', { volume: 0.7 });
        },
        onFlash: (blindSec) => {
          this.night?.flash(blindSec);
          playSfx(this, 'sfx_bass_boom', { volume: 0.8 });
        },
        onFlashCancel: () => this.night?.cancelFlash(),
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
      this.removePauseOverlay();
      this.game.events.off(Phaser.Core.Events.HIDDEN, this.onGameHidden, this);
      this.game.events.off(Phaser.Core.Events.BLUR, this.onGameHidden, this);
    });
    this.game.events.on(Phaser.Core.Events.HIDDEN, this.onGameHidden, this);
    this.game.events.on(Phaser.Core.Events.BLUR, this.onGameHidden, this);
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
    this.toutsRepelled = 0;
    this.timesBlocked = 0;
    this.bikesSmashed = 0;
    this.bikesToppled = 0;
    this.maxCombo = 0;
    this.rageAfterHit = false;
    this.smashStreak = 0;
    this.enteringSec = -1;
    this.slowMoScale = tuning.juice.nearMissSlowScale;
    this.crowd = undefined;
    this.night = undefined;
    this.unlitHitsTaken = 0;
    this.crowdBumps = 0;
    this.crowdSlowTimer = 0;
    this.crowdTipTimer = 0;
    this.wavesCancelled = 0;
    this.shoveTimer = 0;
    this.shoveVx = 0;
    this.blockedTimer = 0;
    this.toutGraceTimer = 0;
    this.lastMoveSignX = 0;
    this.turnDelayTimer = 0;
    this.luggage = undefined;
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
    this.isPaused = false;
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
        ? `自选路线 · ${this.route.name}`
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

    // Rage meter
    this.rage = new Rage(this, tuning, hudDepth, () => this.reducedMotion);
    this.wrecks = new Wrecks(this);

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
    const progressEndLabel = addText(this, barX + barW + 8, barY, this.route.endpointName ?? '地铁口', { fontSize: '12px', color: '#86efac' })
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

    this.controlsHintText = addText(this, width - 20, 50, 'WASD 移动 · Shift 冲刺 · 空格 喊话 · Esc 暂停 · R 重开 · M 静音', {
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
    const tutText = addText(this, 0, 0, this.getTutorialText(false), {
      fontSize: '14px',
      color: '#fef08a',
    }).setOrigin(0.5);
    this.tutorialBanner.add([tutBg, tutText]);
    this.tutorialText = tutText;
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

    // While paused the scene's own keyboard is frozen; the overlay listens on window instead.
    kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ESC', () => this.pauseGame());
    kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'P', () => this.pauseGame());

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

    this.stopEntering();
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

    this.stopEntering();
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
    const t = TOUCH_UI;

    // Fixed stick: always in the same corner, the ring never follows the thumb
    const stickX = t.stickHomeX;
    const stickY = height - t.stickHomeBottom;
    this.touchStickBase = this.add
      .circle(stickX, stickY, t.stickRadius, 0x0f172a, 0.38)
      .setStrokeStyle(4, 0xe2e8f0, 0.7)
      .setScrollFactor(0)
      .setDepth(119)
      .setVisible(false);
    this.touchStickKnob = this.add
      .circle(stickX, stickY, t.knobRadius, 0x38bdf8, 0.85)
      .setStrokeStyle(3, 0xbae6fd, 0.9)
      .setScrollFactor(0)
      .setDepth(121)
      .setVisible(false);
    // Label for first-time players; goes away on the first drag
    this.touchStickHint = addText(this, stickX, stickY - t.stickRadius - 22, '按住拖动 · 移动', {
      fontSize: '22px',
      color: '#f8fafc',
    })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(119)
      .setVisible(false);

    const container = this.add.container(0, 0).setScrollFactor(0).setDepth(120);
    this.touchButtonsContainer = container;

    const sprintX = width - t.sprintRight;
    const sprintY = height - t.sprintBottom;
    const sprintBtn = this.add
      .circle(sprintX, sprintY, t.buttonRadius, 0x0ea5e9, 0.72)
      .setStrokeStyle(4, 0xbae6fd)
      .setInteractive();
    const sprintLabel = addText(this, sprintX, sprintY, '冲刺', {
      fontSize: '26px',
      color: '#ffffff',
    }).setOrigin(0.5);
    this.touchSprintBtn = sprintBtn;

    const shoutX = width - t.shoutRight;
    const shoutY = height - t.shoutBottom;
    const shoutBtn = this.add
      .circle(shoutX, shoutY, t.buttonRadius, 0xeab308, 0.82)
      .setStrokeStyle(4, 0xfef08a)
      .setInteractive();
    const shoutLabel = addText(
      this,
      shoutX,
      shoutY,
      '喊话',
      {
        fontSize: '26px',
        color: '#1e293b',
      },
      { outline: false, shadow: false },
    ).setOrigin(0.5);
    this.touchShoutBtn = shoutBtn;
    this.touchShoutLabel = shoutLabel;

    container.add([sprintBtn, sprintLabel, shoutBtn, shoutLabel]);
    // Children must also ignore the camera, or their tap areas drift away once the road scrolls
    container.list.forEach((child) => (child as Phaser.GameObjects.Arc).setScrollFactor(0));

    sprintBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_DOWN, (pointer: Phaser.Input.Pointer) => {
      this.touchSprintHeld = true;
      this.touchSprintPointerId = pointer.id;
      sprintBtn.setScale(0.92);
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
      shoutBtn.setScale(0.92);
      this.tryShout();
      this.time.delayedCall(120, () => shoutBtn.setScale(1));
    });

    const steer = (pointer: Phaser.Input.Pointer) => {
      const dx = pointer.x - stickX;
      const dy = pointer.y - stickY;
      const dist = Math.hypot(dx, dy);
      if (dist <= t.deadZonePx) {
        this.touchVecX = 0;
        this.touchVecY = 0;
        this.touchStickKnob?.setPosition(stickX, stickY);
        return;
      }
      const nx = dx / dist;
      const ny = dy / dist;
      // The knob stops at the rim, however far the thumb slides
      const reach = Math.min(dist, t.stickRadius);
      // Full speed from ~70% travel; small nudges still allow slow precise steps
      const strength = Phaser.Math.Clamp(
        (reach / t.stickRadius - t.deadZoneRatio) / (t.fullSpeedRatio - t.deadZoneRatio),
        0.25,
        1,
      );
      this.touchVecX = nx * strength;
      this.touchVecY = ny * strength;
      this.touchStickKnob?.setPosition(stickX + nx * reach, stickY + ny * reach);
    };

    this.input.on(Phaser.Input.Events.POINTER_DOWN, (pointer: Phaser.Input.Pointer) => {
      if (pointer.wasTouch && !this.touchActive) {
        this.setTouchMode(true);
      }
      if (!this.touchActive || this.isPaused) return;
      // A thumb landing a little outside the ring still grabs the stick
      if (
        this.touchMovePointerId === null &&
        Math.hypot(pointer.x - stickX, pointer.y - stickY) <= t.stickGrabRadius
      ) {
        this.touchMovePointerId = pointer.id;
        this.touchStickHint?.setVisible(false);
        steer(pointer);
      }
    });

    this.input.on(Phaser.Input.Events.POINTER_MOVE, (pointer: Phaser.Input.Pointer) => {
      if (pointer.id === this.touchMovePointerId) steer(pointer);
    });

    const releaseStick = (pointer: Phaser.Input.Pointer) => {
      if (pointer.id !== this.touchMovePointerId) return;
      this.releaseTouchStick();
    };

    this.input.on(Phaser.Input.Events.POINTER_UP, releaseStick);
    this.input.on(Phaser.Input.Events.POINTER_UP_OUTSIDE, releaseStick);

    this.createPauseButton();
    this.setTouchMode(isTouchDevice());
  }

  /** Switch HUD copy and on-screen controls between keyboard and touch layouts. */
  private setTouchMode(on: boolean): void {
    this.touchActive = on;
    this.touchButtonsContainer?.setVisible(on);
    this.touchStickBase?.setVisible(on);
    this.touchStickKnob?.setVisible(on);
    this.touchStickHint?.setVisible(on && !this.isFinished && this.elapsedRealSec < TOUCH_UI.hintMaxSec);
    this.controlsHintText?.setVisible(!on);
    this.tutorialText?.setText(this.getTutorialText(on));
    if (this.pauseButton) {
      this.pauseButton.setScale(on ? 1.25 : 1);
    }
  }

  private releaseTouchStick(): void {
    this.touchMovePointerId = null;
    this.touchVecX = 0;
    this.touchVecY = 0;
    if (this.touchStickBase) {
      this.touchStickKnob?.setPosition(this.touchStickBase.x, this.touchStickBase.y);
    }
  }

  /** Per-frame touch UI state: shout button dims during cooldown, the stick hint times out. */
  private updateTouchUi(): void {
    if (!this.touchActive) return;
    // 抢位王's lower gap sits right under the buttons, so let it show through during that fight
    const overGap = this.world.bossParking !== undefined && this.bossArenaCameraLock;
    this.touchButtonsContainer?.setAlpha(overGap ? 0.5 : 1);
    this.touchStickBase?.setAlpha(overGap ? 0.5 : 1);
    // Dimmer while nobody is holding it, since it always covers a bit of the road
    this.touchStickKnob?.setAlpha(this.touchMovePointerId === null || overGap ? 0.55 : 1);
    const ready = this.shoutCooldown <= 0;
    this.touchShoutBtn?.setAlpha(ready ? 1 : 0.4);
    this.touchShoutLabel?.setAlpha(ready ? 1 : 0.55);
    if (this.touchStickHint?.visible && this.elapsedRealSec >= TOUCH_UI.hintMaxSec) {
      this.touchStickHint.setVisible(false);
    }
  }

  private createPauseButton(): void {
    const x = TOUCH_UI.pauseX;
    const y = TOUCH_UI.pauseY;
    const btn = this.add.container(x, y).setScrollFactor(0).setDepth(112);
    const bg = this.add
      .rectangle(0, 0, 44, 30, 0x1e293b, 0.92)
      .setStrokeStyle(1.5, 0x94a3b8)
      .setInteractive({ useHandCursor: true });
    const barL = this.add.rectangle(-5, 0, 5, 14, 0xe2e8f0);
    const barR = this.add.rectangle(5, 0, 5, 14, 0xe2e8f0);
    btn.add([bg, barL, barR]);
    [bg, barL, barR].forEach((child) => child.setScrollFactor(0));
    bg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => bg.setFillStyle(0x334155, 0.95));
    bg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => bg.setFillStyle(0x1e293b, 0.92));
    bg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => this.pauseGame());
    this.pauseButton = btn;
  }

  private onGameHidden(): void {
    this.pauseGame();
  }

  private pauseGame(): void {
    if (this.isPaused || this.isFinished || !this.scene.isActive()) return;
    this.isPaused = true;
    this.releaseTouchStick();
    this.touchSprintHeld = false;
    this.touchSprintPointerId = null;
    this.touchSprintBtn?.setScale(1);
    this.input.keyboard?.resetKeys();
    this.sound.pauseAll();
    this.showPauseOverlay();
    this.scene.pause();
  }

  private resumeGame(): void {
    if (!this.isPaused) return;
    this.removePauseOverlay();
    this.isPaused = false;
    this.input.keyboard?.resetKeys();
    this.scene.resume();
    this.sound.resumeAll();
  }

  private leavePausedRun(target: 'restart' | 'title'): void {
    this.removePauseOverlay();
    this.isPaused = false;
    this.sound.resumeAll();
    if (target === 'restart') {
      this.scene.restart(this.runContext);
    } else {
      this.scene.start('TitleScene');
    }
  }

  private showPauseOverlay(): void {
    this.removePauseOverlay();
    const overlay = document.createElement('div');
    overlay.id = 'pause-overlay';
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:10010',
      'background:rgba(15,23,42,0.78)',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'padding:16px',
      'font-family:inherit',
      'touch-action:manipulation',
    ].join(';');

    const panel = document.createElement('div');
    panel.style.cssText = [
      'width:min(86vw,360px)',
      'background:#1e293b',
      'border:3px solid #fde047',
      'border-radius:18px',
      'padding:18px 20px 20px',
      'color:#f8fafc',
      'text-align:center',
      'box-shadow:0 18px 46px rgba(0,0,0,0.58)',
      'display:flex',
      'flex-direction:column',
      'gap:10px',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = '暂停中';
    title.style.cssText = 'font-size:28px;color:#fde047;';
    const sub = document.createElement('div');
    sub.textContent = `${formatGameClock(this.gameSeconds)} · 电鸡也在等红灯`;
    sub.style.cssText = 'font-size:14px;color:#94a3b8;margin-bottom:4px;';
    panel.append(title, sub);

    const makeBtn = (label: string, primary: boolean, onClick: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = [
        'width:100%',
        'min-height:48px',
        'border-radius:12px',
        'font-family:inherit',
        'font-size:20px',
        'cursor:pointer',
        primary
          ? 'background:#facc15;color:#1e293b;border:3px solid #fef08a'
          : 'background:#1e293b;color:#e2e8f0;border:2px solid #64748b',
      ].join(';');
      b.addEventListener('click', (e) => {
        e.preventDefault();
        onClick();
      });
      return b;
    };
    panel.append(
      makeBtn('继续通勤', true, () => this.resumeGame()),
      makeBtn('重新开始', false, () => this.leavePausedRun('restart')),
      makeBtn('回到标题', false, () => this.leavePausedRun('title')),
    );

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    this.pauseOverlayEl = overlay;

    this.pauseKeyListener = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'p' || e.key === 'P' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        this.resumeGame();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        this.leavePausedRun('restart');
      }
    };
    window.addEventListener('keydown', this.pauseKeyListener);
  }

  private removePauseOverlay(): void {
    if (this.pauseKeyListener) {
      window.removeEventListener('keydown', this.pauseKeyListener);
      this.pauseKeyListener = undefined;
    }
    this.pauseOverlayEl?.remove();
    this.pauseOverlayEl = undefined;
    document.getElementById('pause-overlay')?.remove();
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
        timeScale = this.slowMoScale;
      }
    }
    if (this.time.timeScale !== timeScale) {
      this.time.timeScale = timeScale;
      this.tweens.timeScale = timeScale;
    }

    const dtSec = rawDtSec * timeScale;
    const simDeltaMs = clampedDeltaMs * timeScale;
    if (this.enteringSec >= 0) {
      this.updateEntering(dtSec);
      return;
    }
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
    this.updateTouchUi();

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
    this.updateParkedRows(dtSec, camLeft, camRight);
    this.checkPickupCollisions();

    // 7. Trigger & update BossDirector + all bikes
    if (
      currentSeg.mechanicType === 'subway_boss' &&
      !this.bossDirector.isStarted() &&
      this.playerX >= this.world.bossTriggerX
    ) {
      this.rage.cap(1);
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

    this.updateRage(dtSec);
    this.updateNight(dtSec, currentSeg);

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

    // 9. Reached the metro entrance: the clock stops and the player walks down the stairs
    if (this.world.isBossGateUnlocked() && this.playerX >= this.world.finishX) {
      this.startEntering();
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

  private updateNight(dtSec: number, seg: SegmentRuntime): void {
    if (!this.night) return;
    const camLeft = this.cameras.main.scrollX;
    const lights: NightLight[] = [];
    for (const bike of this.spawner.bikes) {
      if (bike.config.isBoss || bike.config.id === 'unlit' || bike.state === 'pre_warn') continue;
      const vertical = bike.axis === 'vertical';
      lights.push({
        x: bike.x + (vertical ? 0 : bike.direction * bike.visualWidth * 0.2),
        y: bike.y + (vertical ? bike.direction * bike.visualHeight * 0.2 : 4),
        radius: Math.max(70, bike.visualHeight * 0.75),
        dirX: vertical ? 0 : bike.direction,
        dirY: vertical ? bike.direction : 0.12,
        beam: 270,
        beamWidth: 150,
      });
    }
    // The neon slowly changes colour (about 5 s a round), it never blinks
    const hue = (this.elapsedRealSec / 5) % 1;
    const c = Phaser.Display.Color.HSVToRGB(hue, 0.75, 1) as Phaser.Types.Display.ColorObject;
    for (const l of this.bossDirector.getHeadlights()) {
      lights.push({
        x: l.x,
        y: l.y,
        radius: 150,
        dirX: l.dir,
        dirY: 0,
        beam: l.aiming ? 1250 : 420,
        beamWidth: l.aiming ? 230 : 190,
        strength: 0.95,
        color: [c.r, c.g, c.b, 0.34],
      });
    }
    for (const p of this.world.pickups) if (!p.collected) lights.push({ x: p.x, y: p.y, radius: 58, strength: 0.7 });
    for (const lamp of this.world.signalLamps) lights.push({ x: lamp.pedLamp.x + 23, y: lamp.pedLamp.y, radius: 64 });
    if (seg.mechanicType === 'subway_boss') {
      lights.push(...(this.world.entrance?.getLights() ?? []));
    }
    this.night.update(dtSec, {
      camLeft,
      segment: seg,
      playerX: this.playerX,
      playerY: this.playerY,
      lights,
      lampsOut: this.eventManager.isLampsOut(),
    });
  }

  /** Moving parked rows (停车海 / 抢位王) and standing water, for the routes that have them. */
  private updateParkedRows(dtSec: number, camLeft: number, camRight: number): void {
    const playerBox = this.getPlayerHitbox();
    if (this.world.parkingSea) {
      const occupants = [{ x: playerBox.centerX, halfW: playerBox.width / 2 }];
      for (const bike of this.spawner.bikes) {
        if (bike.config.isBoss || bike.state === 'pre_warn') continue;
        occupants.push({ x: bike.x, halfW: this.spawner.getHitbox(bike).width / 2 });
      }
      this.world.parkingSea.update(dtSec, camLeft, camRight, occupants);
    }
    this.world.bossParking?.update(dtSec, playerBox);
    this.crowd?.update(
      dtSec,
      camLeft,
      camRight,
      this.spawner.bikes
        .filter((b) => b.axis === 'horizontal' && b.state !== 'pre_warn')
        .map((b) => ({ x: b.x, footY: b.y + b.visualHeight / 2, vx: b.vx })),
      this.eventManager.isRainstorm(),
    );
    this.eventManager.updatePuddles(
      dtSec,
      this.spawner.bikes.map((b) => ({
        footX: b.x,
        footY: b.y + b.visualHeight / 2,
        speed: Math.hypot(b.vx, b.vy),
      })),
      this.playerX,
      this.playerY,
      camLeft,
      camRight,
    );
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

    // Dragging a suitcase: turning round costs a beat
    const turnDelay = this.route.player?.turnDelaySec ?? 0;
    if (turnDelay > 0 && Math.abs(moveX) > 0.15) {
      const sign = Math.sign(moveX);
      if (this.lastMoveSignX !== 0 && sign !== this.lastMoveSignX) this.turnDelayTimer = turnDelay;
      this.lastMoveSignX = sign;
    }
    if (this.turnDelayTimer > 0) {
      this.turnDelayTimer = Math.max(0, this.turnDelayTimer - dtSec);
      moveX = 0;
    }
    this.toutGraceTimer = Math.max(0, this.toutGraceTimer - dtSec);
    if (this.blockedTimer > 0) {
      this.blockedTimer = Math.max(0, this.blockedTimer - dtSec);
      moveX = 0;
      moveY = 0;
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
    const raging = this.rage.isActive();
    if (raging) {
      // Too angry to get tired
      isSprinting = isMoving;
      this.stamina = p.staminaMax;
      this.sprintExhausted = false;
    } else if (shiftHeld && isMoving && (freeSprint || (!this.sprintExhausted && this.stamina > 0))) {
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

    const groundMul = this.eventManager.getGroundSpeedMultiplier(
      this.playerX,
      this.playerY + p.height / 2,
    );
    const speed = (isSprinting
        ? this.route.player?.sprintSpeed ?? p.sprintSpeed
        : this.route.player?.walkSpeed ?? p.walkSpeed) * groundMul * (this.crowdSlowTimer > 0 && !raging ? 0.45 : 1) *
      (raging ? tuning.rage.speedMultiplier : 1);
    this.isPlayerSprinting = isSprinting && this.knockbackTimer <= 0;

    this.crowdSlowTimer = Math.max(0, this.crowdSlowTimer - dtSec);
    this.crowdTipTimer = Math.max(0, this.crowdTipTimer - dtSec);
    if (this.shoveTimer > 0) {
      // Holding sprint means leaning into it: only half as far
      this.playerX += this.shoveVx * (this.isPlayerSprinting ? 0.5 : 1) * Math.min(dtSec, this.shoveTimer);
      this.shoveTimer = Math.max(0, this.shoveTimer - dtSec);
    }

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

    if (this.crowd && this.knockbackTimer <= 0) {
      const box = this.getPlayerHitbox();
      const out = this.crowd.resolvePlayer(box.centerX, box.centerY, box.width / 2, box.height / 2, dtSec);
      this.playerX = Phaser.Math.Clamp(this.playerX + out.x - box.centerX, minX, maxX);
      this.playerY = Phaser.Math.Clamp(this.playerY + out.y - box.centerY, minY, maxY);
      if (out.bumped > 0) {
        this.crowdBumps += out.bumped;
        if (!raging) this.crowdSlowTimer = CROWD_SLOW_SEC;
        if (this.crowdTipTimer <= 0) {
          this.crowdTipTimer = 1.6;
          this.spawnFloatingText(this.playerX, this.playerY - 46, '借过借过', '#e2e8f0', '16px');
        }
      }
    }

    const boxNow = this.getPlayerHitbox();
    const held = this.bossDirector.constrainPlayer(boxNow.centerX, boxNow.centerY);
    this.playerX += held.x - boxNow.centerX;
    this.playerY += held.y - boxNow.centerY;

    this.playerContainer
      .setPosition(this.playerX, this.playerY)
      .setDepth(depthFromFootY(this.playerY + p.height / 2));
    this.updateLuggage(dtSec, isMoving);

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

      if (raging) visualScale *= 1.2;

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
    if (this.playerMonologueTimer <= 0 && !raging) {
      this.playerMonologueTimer = tuning.dialogue.playerMonologueIntervalSec;
      const monologue = getPlayerMonologue(this.route.id);
      if (monologue) {
        this.showPlayerBubble(monologue);
      }
    }
  }

  /** The suitcase rolls along behind the player; it is scenery and never collides. */
  private updateLuggage(dtSec: number, isMoving: boolean): void {
    if (!this.route.player?.luggage) return;
    if (!this.luggage) {
      this.luggage = hasTexture(this, 'prop_luggage')
        ? this.add.image(this.playerX - 34, this.playerY, 'prop_luggage').setDisplaySize(30, 44)
        : this.add.rectangle(this.playerX - 34, this.playerY, 24, 32, 0xe11d48).setStrokeStyle(2, 0x0f172a);
    }
    const side = this.playerFacingRight ? -1 : 1;
    const follow = Math.min(1, dtSec * 11);
    const footY = this.playerY + tuning.player.height / 2;
    this.luggage.x = Phaser.Math.Linear(this.luggage.x, this.playerX + side * 32, follow);
    this.luggage.y = Phaser.Math.Linear(this.luggage.y, footY - 22, follow);
    this.luggage
      .setAngle(isMoving ? side * -14 + Math.sin(this.elapsedRealSec * 26) * 2.5 : 0)
      .setDepth(depthFromFootY(footY - 1));
    if (this.luggage instanceof Phaser.GameObjects.Image) this.luggage.setFlipX(side > 0);
  }

  private getTutorialText(touch: boolean): string {
    const text = touch ? linesConfig.ui.shoutTutorialTouch : linesConfig.ui.shoutTutorial;
    // Only the alley routes have corners to dart out of
    return this.route.segments[0].mechanicType === 'village_alley'
      ? text
      : text.replace('电鸡正从拐角窜出', '电鸡来了');
  }

  /** Stops the player for a moment. No heart lost, and nothing else can hit them meanwhile. */
  private blockPlayer(sec: number): void {
    if (this.rage.isActive()) return;
    if (this.isFinished || this.blockedTimer > 0) return;
    this.blockedTimer = sec;
    this.timesBlocked += 1;
    this.invincibleTimer = Math.max(this.invincibleTimer, sec + 0.3);
    this.blinkAccumulatorMs = 0;
    playSfx(this, 'sfx_kickstand');
    this.spawnFloatingText(this.playerX, this.playerY - 88, `被拦住 ${sec} 秒！`, '#facc15', '21px');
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
      const outcome = this.bossDirector.onPlayerShout(this.playerX, this.playerY);
      this.toutsRepelled += outcome.repelled ?? 0;
      this.wavesCancelled += outcome.wavesCancelled ?? 0;
      ringTargetRadius = 190;
      msg = outcome.label
        ? `${tuning.shout.label}（${outcome.label}）`
        : tuning.shout.label;
    } else {
      const toppled = this.toppleNearbyBikes();
      const repelled = this.spawner.repelTouts(this.playerX, this.playerY);
      this.toutsRepelled += repelled;
      const affected = this.spawner.applyShoutSlow(this.playerX, this.playerY);
      msg =
        repelled > 0
          ? `不用！（赶开 ${repelled} 个）`
          : toppled > 0
          ? `${tuning.shout.label}（喊翻 ×${toppled}）`
          : affected > 0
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

    // Copy: smashed bikes leave the list while we walk it
    for (const bike of [...this.spawner.bikes]) {
      if (
        bike.state === 'pre_warn' ||
        bike.state === 'boss_telegraph' ||
        bike.state === 'pull_out'
      ) {
        continue;
      }

      if (this.rage.isActive() && !bike.config.isBoss) {
        const reach = Phaser.Geom.Rectangle.Inflate(Phaser.Geom.Rectangle.Clone(playerBox), 12, 8);
        if (Phaser.Geom.Intersects.RectangleToRectangle(reach, this.spawner.getHitbox(bike))) {
          this.smashBike(bike);
        }
        continue;
      }

      if (bike.config.id === 'tout') {
        const beh = bike.config.behavior as ToutBikeBehavior;
        if (
          bike.state === 'driving' &&
          this.toutGraceTimer <= 0 &&
          this.blockedTimer <= 0 &&
          Math.hypot(bike.x - this.playerX, bike.y - this.playerY) < beh.touchDistPx
        ) {
          this.toutGraceTimer = beh.blockSec + beh.graceSec;
          this.blockPlayer(beh.blockSec);
          bike.parkTimer = beh.blockSec;
        }
        continue;
      }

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
      if (bike.config.id === 'unlit') this.unlitHitsTaken += 1;
      if (isDeliveryBike) {
        this.deliveryHitsTaken += 1;
      }
    });
  }

  private onPlayerHitByBoss(hit: BossHitResult): void {
    if (this.rage.isActive()) return;
    if (hit.blockSec) {
      this.blockPlayer(hit.blockSec);
      return;
    }
    if (hit.pushX) {
      if (this.bossDirector.isTransitionInvulnerable()) return;
      this.shoveTimer = SHOVE_SEC;
      this.shoveVx = hit.pushX / SHOVE_SEC;
      this.stamina = Math.max(0, this.stamina - WAVE_STAMINA_COST);
      this.spawnFloatingText(this.playerX, this.playerY - 46, '震得站不住！', '#facc15', '18px');
      return;
    }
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
      this.rage.isActive() ||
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

    // Boss fight: a full rage meter takes the blow
    if (this.bossDirector.isFightActive() && this.rage.spendGuard()) {
      playSfx(this, 'sfx_helmet_block', { volume: 0.75 });
      this.shakeCamera(120, 0.006);
      this.spawnFloatingText(this.playerX, this.playerY - 40, '一身火气，硬扛！', '#fb923c', '22px', 1);
      return;
    }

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
    if (this.hearts > 0) this.rageAfterHit = true;
    if (this.firstHitSegment === null) {
      this.firstHitSegment = this.currentSegmentId;
    }
    onHeartLost?.();
    playSfx(this, 'sfx_hit', { volume: 0.75 });
    tryVibrate(60);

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

    this.spawnStarBurst(this.playerX, this.playerY - tuning.player.height * 0.25, Math.max(3, j.hitStarCount), 48);
  }

  private spawnStarBurst(x: number, y: number, starCount: number, reach = 72): void {
    const useStarImg = hasTexture(this, 'fx_star');
    for (let i = 0; i < starCount; i++) {
      const angle = (Phaser.Math.TAU / starCount) * i - Math.PI / 2;
      const star = useStarImg
        ? this.add
            .image(x, y, 'fx_star')
            .setDisplaySize(22, 22)
            .setDepth(52)
        : addText(this, x, y, '★', {
            fontSize: '19px',
            color: '#fde047',
          })
            .setOrigin(0.5)
            .setDepth(52);

      this.tweens.add({
        targets: star,
        x: x + Math.cos(angle) * reach,
        y: y + Math.sin(angle) * reach * 0.83 - 10,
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
    this.maxCombo = Math.max(this.maxCombo, this.nearMissComboCount);
    this.shoutCooldown = Math.max(0, this.shoutCooldown - tuning.rage.nearMissShoutRefundSec);

    const bonus = (this.nearMissComboCount - 1) * j.nearMissComboBonusScore;
    const gain = tuning.hitbox.nearMissScore + bonus;
    this.score += gain;
    playSfx(this, 'sfx_near_miss', {
      volume: 0.45,
      rate: Math.min(1.7, 1 + (this.nearMissComboCount - 1) * 0.12),
    });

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
        `${getComboPraise(this.nearMissComboCount)} ×${this.nearMissComboCount}`,
        '#fb923c',
        '23px',
        j.nearMissFloatDurationSec + 0.1,
      );
    }

    if (!this.reducedMotion && this.slowMoCooldownTimer <= 0) {
      this.startSlowMo(j.nearMissSlowDurationSec, j.nearMissSlowScale);
      this.slowMoCooldownTimer = j.nearMissSlowCooldownSec;
    }
    this.showRageHintOnce();
    this.gainRage(tuning.rage.nearMissGain);
  }

  /** Explains the meter the first time this browser earns a 擦肩. */
  private showRageHintOnce(): void {
    try {
      if (localStorage.getItem(RAGE_HINT_KEY)) return;
      localStorage.setItem(RAGE_HINT_KEY, '1');
    } catch {
      return;
    }
    this.showDebutToast(linesConfig.rage.hint);
  }

  private startSlowMo(sec: number, scale: number): void {
    if (this.reducedMotion) return;
    this.slowMoTimer = sec;
    this.slowMoScale = scale;
    this.time.timeScale = scale;
    this.tweens.timeScale = scale;
  }

  // --- 火气 / 急眼 -----------------------------------------------------------

  private gainRage(amount: number): void {
    if (!this.rage.add(amount)) return;
    if (this.bossDirector.isFightActive()) {
      this.showDebutToast('火气满了！能硬扛 Boss 一下');
      return;
    }
    this.startRage();
  }

  private startRage(sec?: number): void {
    this.rage.start(sec);
    this.smashStreak = 0;
    // Nothing should cover the bikes flying off
    this.playerBubble?.destroy();
    this.playerBubble = undefined;
    this.invincibleTimer = 0;
    this.playerVisualRoot.setAlpha(1);
    this.blockedTimer = 0;
    this.playerShoutPopTimer = tuning.juice.playerShoutPopDurationSec;
    playSfx(this, 'sfx_rage', { volume: 0.7 });
    tryVibrate(80);
    this.shakeCamera(220, 0.007);
    this.rage.shoutOut(Phaser.Utils.Array.GetRandom(linesConfig.rage.start), '见谁撞飞谁');
  }

  private updateRage(dtSec: number): void {
    if (this.rageAfterHit && this.knockbackTimer <= 0) {
      this.rageAfterHit = false;
      this.gainRage(tuning.rage.hitGain);
    }
    this.wrecks.update(dtSec);
    const ended = this.rage.update(dtSec, {
      x: this.playerX,
      y: this.playerY,
      height: tuning.player.height,
      image: this.playerImage,
    });
    if (this.rage.isActive()) {
      this.playerImage?.setTint(0xffb3a0);
      this.knockLooseThings();
      this.smashStrandedBoss();
    } else if (ended) {
      this.playerImage?.clearTint();
      this.invincibleTimer = Math.max(this.invincibleTimer, tuning.rage.graceSec);
      if (!this.bossDirector.isFightActive()) this.showPlayerBubble('呼……冷静一下。');
    }
  }

  private smashBike(bike: BikeEntity): void {
    const forward = Math.abs(bike.x - this.playerX) < 6
      ? this.playerFacingRight ? 1 : -1
      : Math.sign(bike.x - this.playerX);
    this.bikesSmashed += 1;
    this.smashStreak += 1;
    if (bike.config.id === 'tout') this.toutsRepelled += 1;
    const gain = tuning.rage.smashScore + (this.smashStreak - 1) * 10;
    this.score += gain;
    this.sendFlying(this.spawner.detachForWreck(bike), forward, 640);
    playSfx(this, 'sfx_smash', { volume: 0.7, rate: Math.min(1.5, 0.95 + this.smashStreak * 0.07) });
    this.spawnFloatingText(this.playerX, this.playerY - 62, `撞飞 ×${this.smashStreak}  +${gain}`, '#fb923c', '26px');
    this.spawnFloatingText(
      bike.x + forward * 60,
      bike.y - bike.visualHeight * 0.7,
      Phaser.Utils.Array.GetRandom(linesConfig.rage.smashed),
      '#ffffff',
      '18px',
      1.1,
    );
    this.hitstopTimer = 0.045;
    this.shakeCamera(110, 0.006);
  }

  private sendFlying(parts: WreckParts, forward: number, lift: number): void {
    this.spawnStarBurst(parts.container.x, parts.container.y, 5);
    this.wrecks.fly(
      parts,
      forward * Phaser.Math.Between(430, 600),
      Phaser.Math.Between(-90, 50),
      Phaser.Math.Between(lift - 70, lift + 70),
    );
  }

  /** Shared bikes, trikes, dropped cargo and even parked rows get kicked out of the way too. */
  private knockLooseThings(): void {
    const box = Phaser.Geom.Rectangle.Inflate(this.getPlayerHitbox(), 9, 7);
    const kicked = this.world.takeKickableObstacles(box, !this.bossDirector.isFightActive());
    for (const thing of kicked) {
      const forward = Math.sign(thing.x - this.playerX) || 1;
      this.score += 10;
      this.sendFlying({ container: thing.visual, height: thing.height }, forward, 520);
    }
    if (kicked.length > 0) playSfx(this, 'sfx_smash', { volume: 0.5, rate: 1.2 });
  }

  /** The Boss is out of battery and in the way: the player gets to finish the job. */
  private startFinale(): void {
    this.bossComplained = false;
    this.startRage(12);
  }

  private startEntering(): void {
    this.enteringSec = 0;
    this.enterFrom = { x: this.playerX, y: this.playerY };
    this.playerBubble?.destroy();
    this.playerBubble = undefined;
    this.invincibleTimer = 0;
    this.playerContainer.setAlpha(1);
    this.playerImage?.clearTint();
    // Nobody gets past the stranded Boss without knocking him over
    this.smashStrandedBoss(true);
    this.rage.cap(0.3);
    playSfx(this, 'sfx_finish_subway', { volume: 0.75 });
  }

  /** Back to a normal run after a dev jump out of the station. */
  private stopEntering(): void {
    this.enteringSec = -1;
    this.playerContainer.setScale(1);
    this.playerVisualRoot.setPosition(0, 0).setAngle(0);
    this.luggage?.setAlpha(1).setDisplaySize(30, 44);
  }

  /** The last moment of a successful run: over to the stairs, then down and out of sight. */
  private updateEntering(dtSec: number): void {
    const door = this.world.entrance;
    this.enteringSec += dtSec;
    const half = tuning.player.height / 2;
    const cam = this.cameras.main;
    const maxScrollX = Math.max(0, this.world.totalWidth - this.scale.width);
    cam.scrollX = Phaser.Math.Linear(cam.scrollX, maxScrollX, Math.min(1, dtSec * 5));
    this.wrecks.update(dtSec);
    if (!door) {
      this.finishRun('on_time');
      return;
    }
    const front = { x: door.front.x, y: door.front.y - half };
    const walkSec = Phaser.Math.Clamp(
      Math.hypot(front.x - this.enterFrom.x, front.y - this.enterFrom.y) / 430,
      0.15,
      0.7,
    );
    const stairs = Phaser.Math.Clamp((this.enteringSec - walkSec) / ENTER_STAIRS_SEC, 0, 1);
    let scale = 1;
    if (stairs <= 0) {
      const t = Phaser.Math.Clamp(this.enteringSec / walkSec, 0, 1);
      this.playerX = Phaser.Math.Linear(this.enterFrom.x, front.x, t);
      this.playerY = Phaser.Math.Linear(this.enterFrom.y, front.y, t);
    } else {
      // Further down the stairs is further up the screen, and smaller
      scale = 1 - 0.5 * stairs;
      const footY = Phaser.Math.Linear(door.front.y, door.inside.y, stairs);
      this.playerX = Phaser.Math.Linear(door.front.x, door.inside.x, stairs);
      this.playerY = footY - half * scale;
    }
    const step = Math.abs(Math.sin(this.enteringSec * 15)) * 5;
    const fade = Phaser.Math.Clamp((1 - stairs) / 0.22, 0, 1);
    this.playerContainer
      .setPosition(this.playerX, this.playerY)
      .setScale(scale)
      .setAlpha(fade)
      .setDepth(stairs > 0 ? door.depth + 0.3 : Math.max(door.depth + 0.3, depthFromFootY(this.playerY + half)));
    this.playerVisualRoot.setPosition(0, -step).setAngle(Math.sin(this.enteringSec * 15) * 5);
    if (this.luggage) {
      this.luggage
        .setPosition(this.playerX - 26 * scale, this.playerY + (half - 20) * scale)
        .setAlpha(fade)
        .setDepth(this.playerContainer.depth - 0.05);
      if (stairs > 0) this.luggage.setDisplaySize(30 * scale, 44 * scale);
    }
    this.rage.update(dtSec, { x: this.playerX, y: this.playerY, height: tuning.player.height * scale });
    this.updateNight(dtSec, this.world.getSegmentAtX(this.world.bossGateX));
    if (stairs >= 1) this.finishRun('on_time');
  }

  private smashStrandedBoss(force = false): void {
    const boss = this.bossDirector.getStrandedBoss();
    if (!boss) return;
    const dx = boss.x - this.playerX;
    if (!this.bossComplained && dx < 460) {
      this.bossComplained = true;
      this.spawner.attachBossSpeechBubble(boss, linesConfig.rage.bossOutOfPower);
    }
    const footGap = boss.y + boss.visualHeight / 2 - (this.playerY + tuning.player.height / 2);
    const inReach = Math.abs(dx) <= boss.visualWidth * 0.4 + 24 && Math.abs(footGap) <= 64;
    if (!inReach && !(force && Math.abs(dx) < 300)) return;
    this.bossDirector.releaseBoss();
    this.score += tuning.rage.bossSmashScore;
    this.spawnStarBurst(boss.x, boss.y, 10);
    this.wrecks.fly(this.spawner.detachForWreck(boss), 560, -60, 860);
    playSfx(this, 'sfx_smash', { volume: 0.9, rate: 0.8 });
    tryVibrate(120);
    this.hitstopTimer = 0.12;
    this.shakeCamera(320, 0.012);
    this.startSlowMo(0.55, 0.35);
    this.rage.shoutOut(`${this.route.boss.name}，下班！`, `+${tuning.rage.bossSmashScore} 分`);
  }

  /** Scares every oncoming bike nearby into falling over. */
  private toppleNearbyBikes(): number {
    const targets = this.spawner.findToppleTargets(this.playerX, this.playerY);
    targets.forEach((bike, i) => {
      const { vx, vy } = bike;
      this.wrecks.topple(this.spawner.detachForWreck(bike), vx * 0.5 || bike.direction, vy * 0.5);
      this.bikesToppled += 1;
      this.score += 20;
      if (i === 0) {
        this.spawnFloatingText(
          bike.x,
          bike.y - bike.visualHeight * 0.6,
          Phaser.Utils.Array.GetRandom(linesConfig.rage.toppled),
          '#ffffff',
          '18px',
          1.1,
        );
      }
    });
    if (targets.length > 0) {
      playSfx(this, 'sfx_topple', { volume: 0.7 });
      this.shakeCamera(90, 0.004);
      this.gainRage(tuning.rage.toppleGain * targets.length);
    }
    return targets.length;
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
          ? '站口已开！'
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
      if (obs.ghost) continue;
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
      toutsRepelled: this.toutsRepelled,
      timesBlocked: this.timesBlocked,
      bikesSmashed: this.bikesSmashed,
      bikesToppled: this.bikesToppled,
      maxCombo: this.maxCombo,
      crowdBumps: this.crowdBumps,
      wavesCancelled: this.wavesCancelled,
      unlitHitsTaken: this.unlitHitsTaken,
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
