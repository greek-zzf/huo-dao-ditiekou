import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import rawBikes from '../config/bikes.json';
import type {
  BikeConfig,
  EndingType,
  LaneInfo,
  RunResult,
  TrafficLightPhase,
  TuningConfig,
} from '../types';
import { formatGameClock, hexToNumber } from '../types';
import { TrafficLight } from '../systems/TrafficLight';
import { BikeSpawner } from '../systems/BikeSpawner';

const tuning = rawTuning as TuningConfig;
const bikeConfigs = rawBikes as BikeConfig[];

interface WasdKeys {
  W: Phaser.Input.Keyboard.Key;
  A: Phaser.Input.Keyboard.Key;
  S: Phaser.Input.Keyboard.Key;
  D: Phaser.Input.Keyboard.Key;
}

export class GameScene extends Phaser.Scene {
  private trafficLight!: TrafficLight;
  private spawner!: BikeSpawner;
  private lanes: LaneInfo[] = [];

  // Player state
  private playerContainer!: Phaser.GameObjects.Container;
  private playerRect!: Phaser.GameObjects.Rectangle;
  private playerVisor!: Phaser.GameObjects.Rectangle;
  private playerX = 0;
  private playerY = 0;
  private stamina = 0;
  private sprintExhausted = false;
  private recoverDelayTimer = 0;
  private hearts = 0;
  private hitsTaken = 0;
  private invincibleTimer = 0;
  private blinkAccumulatorMs = 0;
  private knockbackTimer = 0;
  private knockbackVx = 0;
  private knockbackVy = 0;

  // Shout state
  private shoutCooldown = 0;
  private shoutCount = 0;

  // Score & clock
  private nearMissCount = 0;
  private score = 0;
  private elapsedRealSec = 0;
  private gameSeconds = 0;
  private endGameSeconds = 0;
  private isFinished = false;

  // Input
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private wasd!: WasdKeys;
  private shiftKey!: Phaser.Input.Keyboard.Key;
  private spaceKey!: Phaser.Input.Keyboard.Key;

  // Minimal touch controls (auto-enabled on touch devices)
  private touchActive = false;
  private touchMovePointerId: number | null = null;
  private touchOriginX = 0;
  private touchOriginY = 0;
  private touchVecX = 0;
  private touchVecY = 0;
  private touchSprintHeld = false;
  private touchStickBase?: Phaser.GameObjects.Arc;
  private touchStickKnob?: Phaser.GameObjects.Arc;
  private touchButtonsContainer?: Phaser.GameObjects.Container;

  // World traffic light indicators
  private signalLamps: Array<{
    pedLamp: Phaser.GameObjects.Arc;
    vehLamp: Phaser.GameObjects.Arc;
  }> = [];

  // HUD
  private heartsText!: Phaser.GameObjects.Text;
  private staminaBarFill!: Phaser.GameObjects.Rectangle;
  private shoutBarFill!: Phaser.GameObjects.Rectangle;
  private shoutText!: Phaser.GameObjects.Text;
  private clockText!: Phaser.GameObjects.Text;
  private lightBadgeBg!: Phaser.GameObjects.Rectangle;
  private lightBadgeText!: Phaser.GameObjects.Text;
  private scoreText!: Phaser.GameObjects.Text;
  private progressFill!: Phaser.GameObjects.Rectangle;
  private progressDot!: Phaser.GameObjects.Arc;

  // Debug hitbox graphics
  private showDebugHitbox = false;
  private debugGraphics!: Phaser.GameObjects.Graphics;

  constructor() {
    super('GameScene');
  }

  public create(): void {
    this.resetState();
    this.buildLanes();
    this.drawWorld();
    this.createPlayer();
    this.createHud();
    this.setupCamera();
    this.setupInput();
    this.setupTouchControls();

    this.spawner = new BikeSpawner(this, tuning, bikeConfigs, this.lanes);
    this.debugGraphics = this.add.graphics().setDepth(95);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.spawner.destroyAll();
    });
  }

  private resetState(): void {
    this.isFinished = false;
    this.playerX = tuning.player.startX;
    this.playerY = tuning.player.startY;
    this.stamina = tuning.player.staminaMax;
    this.sprintExhausted = false;
    this.recoverDelayTimer = 0;
    this.hearts = tuning.player.maxHearts;
    this.hitsTaken = 0;
    this.invincibleTimer = 0;
    this.blinkAccumulatorMs = 0;
    this.knockbackTimer = 0;
    this.knockbackVx = 0;
    this.knockbackVy = 0;

    this.shoutCooldown = 0;
    this.shoutCount = 0;
    this.nearMissCount = 0;
    this.score = 0;
    this.elapsedRealSec = 0;

    this.gameSeconds =
      tuning.clock.startHour * 3600 + tuning.clock.startMinute * 60;
    this.endGameSeconds =
      tuning.clock.endHour * 3600 + tuning.clock.endMinute * 60;

    this.showDebugHitbox = tuning.hitbox.showDebugDefault;
    this.trafficLight = new TrafficLight(tuning.trafficLight);
    this.signalLamps = [];
    this.lanes = [];

    this.touchMovePointerId = null;
    this.touchVecX = 0;
    this.touchVecY = 0;
    this.touchSprintHeld = false;
  }

  private buildLanes(): void {
    const w = tuning.world;
    const roadTotalWidth =
      w.width - w.leftSidewalkWidth - w.rightSidewalkWidth - w.medianWidth;
    const perSideWidth = roadTotalWidth / 2;
    const laneWidth = perSideWidth / w.laneCountPerSide;

    const westStart = w.leftSidewalkWidth;
    const eastStart = w.leftSidewalkWidth + perSideWidth + w.medianWidth;

    let idx = 0;
    for (let i = 0; i < w.laneCountPerSide; i++) {
      this.lanes.push({
        index: idx++,
        centerX: westStart + (i + 0.5) * laneWidth,
        width: laneWidth,
        direction: 1, // top -> bottom
        stopY: w.crosswalkTop,
      });
    }
    for (let i = 0; i < w.laneCountPerSide; i++) {
      this.lanes.push({
        index: idx++,
        centerX: eastStart + (i + 0.5) * laneWidth,
        width: laneWidth,
        direction: -1, // bottom -> top
        stopY: w.crosswalkBottom,
      });
    }
  }

  private drawWorld(): void {
    const w = tuning.world;
    const g = this.add.graphics().setDepth(0);

    // Asphalt base
    g.fillStyle(0x2b303a, 1);
    g.fillRect(0, 0, w.width, w.height);

    const roadTotalWidth =
      w.width - w.leftSidewalkWidth - w.rightSidewalkWidth - w.medianWidth;
    const perSideWidth = roadTotalWidth / 2;
    const westStart = w.leftSidewalkWidth;
    const medianStart = westStart + perSideWidth;
    const eastStart = medianStart + w.medianWidth;
    const rightSidewalkStart = eastStart + perSideWidth;

    // Left sidewalk (start)
    g.fillStyle(0x475569, 1);
    g.fillRect(0, 0, w.leftSidewalkWidth, w.height);
    g.fillStyle(0x64748b, 1);
    g.fillRect(w.leftSidewalkWidth - 8, 0, 8, w.height);

    // Central safety island (median)
    g.fillStyle(0x334155, 1);
    g.fillRect(medianStart, 0, w.medianWidth, w.height);
    g.lineStyle(3, 0xfacc15, 0.75);
    g.strokeRect(medianStart + 4, 4, w.medianWidth - 8, w.height - 8);

    // Right sidewalk (finish / subway entrance)
    g.fillStyle(0x475569, 1);
    g.fillRect(rightSidewalkStart, 0, w.rightSidewalkWidth, w.height);
    g.fillStyle(0x64748b, 1);
    g.fillRect(rightSidewalkStart, 0, 8, w.height);

    // Finish line zone (地铁口)
    const finishX = w.width - w.finishOffsetFromRight;
    g.fillStyle(0x16a34a, 0.35);
    g.fillRect(finishX, w.crosswalkTop, w.width - finishX, w.crosswalkBottom - w.crosswalkTop);
    g.lineStyle(4, 0x4ade80, 1);
    g.lineBetween(finishX, w.crosswalkTop, finishX, w.crosswalkBottom);

    // Checkered finish strip
    const tile = 20;
    for (let y = w.crosswalkTop; y < w.crosswalkBottom; y += tile) {
      const row = Math.floor((y - w.crosswalkTop) / tile);
      g.fillStyle(row % 2 === 0 ? 0x4ade80 : 0x052e16, 0.9);
      g.fillRect(finishX, y, 14, Math.min(tile, w.crosswalkBottom - y));
    }

    // Crosswalk corridor subtle shading + top/bottom boundary rails
    g.fillStyle(0x333945, 0.55);
    g.fillRect(westStart, w.crosswalkTop, perSideWidth, w.crosswalkBottom - w.crosswalkTop);
    g.fillRect(eastStart, w.crosswalkTop, perSideWidth, w.crosswalkBottom - w.crosswalkTop);

    // Zebra stripes across both carriageways
    const stripeHeight = 24;
    const stripeGap = 24;
    g.fillStyle(0xe2e8f0, 0.24);
    for (let y = w.crosswalkTop + 14; y < w.crosswalkBottom - 16; y += stripeHeight + stripeGap) {
      g.fillRect(westStart + 10, y, perSideWidth - 20, stripeHeight);
      g.fillRect(eastStart + 10, y, perSideWidth - 20, stripeHeight);
    }

    // Solid white stop lines above west carriageway & below east carriageway
    g.fillStyle(0xf8fafc, 0.9);
    g.fillRect(westStart, w.crosswalkTop - 6, perSideWidth, 6);
    g.fillRect(eastStart, w.crosswalkBottom, perSideWidth, 6);

    // Subtle crosswalk bounds on sidewalks
    g.lineStyle(2, 0x94a3b8, 0.45);
    g.lineBetween(0, w.crosswalkTop, w.width, w.crosswalkTop);
    g.lineBetween(0, w.crosswalkBottom, w.width, w.crosswalkBottom);

    // Vertical dashed lane dividers & lane direction arrows
    const laneWidth = perSideWidth / w.laneCountPerSide;
    g.lineStyle(2, 0xcbd5e1, 0.35);
    for (let side = 0; side < 2; side++) {
      const startX = side === 0 ? westStart : eastStart;
      for (let i = 1; i < w.laneCountPerSide; i++) {
        const lx = startX + i * laneWidth;
        for (let y = 10; y < w.height; y += 36) {
          g.lineBetween(lx, y, lx, Math.min(y + 18, w.height));
        }
      }
    }

    // Subtle lane chevrons
    for (const lane of this.lanes) {
      const arrow = lane.direction === 1 ? '▼' : '▲';
      const arrowY = lane.direction === 1 ? w.crosswalkTop - 36 : w.crosswalkBottom + 36;
      this.add
        .text(lane.centerX, arrowY, arrow, {
          fontSize: '18px',
          color: '#64748b',
        })
        .setOrigin(0.5)
        .setDepth(2);
    }

    // Landmarks & road sign satire from design doc
    this.add
      .text(w.leftSidewalkWidth / 2, w.crosswalkTop + 26, '出发点\n人行道', {
        fontSize: '16px',
        fontStyle: 'bold',
        color: '#e2e8f0',
        align: 'center',
      })
      .setOrigin(0.5, 0)
      .setDepth(3);

    this.add
      .text(medianStart + w.medianWidth / 2, w.crosswalkTop + 26, '深南大道\n安全岛', {
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#facc15',
        align: 'center',
      })
      .setOrigin(0.5, 0)
      .setDepth(3);

    this.add
      .text(medianStart + w.medianWidth / 2, w.crosswalkBottom - 36, '行人优先\n（仅供参考）', {
        fontSize: '14px',
        color: '#cbd5e1',
        align: 'center',
      })
      .setOrigin(0.5, 1)
      .setDepth(3);

    this.add
      .text(finishX + (w.width - finishX) / 2, w.height / 2, '地铁口\n终点', {
        fontSize: '28px',
        fontStyle: 'bold',
        color: '#86efac',
        align: 'center',
      })
      .setOrigin(0.5)
      .setDepth(3);

    // Physical traffic light poles at left curb, median, and right curb
    const poleXs = [
      w.leftSidewalkWidth - 28,
      medianStart + w.medianWidth / 2,
      rightSidewalkStart + 28,
    ];
    for (const px of poleXs) {
      this.createTrafficLightPole(px, w.crosswalkTop - 36);
      this.createTrafficLightPole(px, w.crosswalkBottom + 36);
    }
  }

  private createTrafficLightPole(x: number, y: number): void {
    this.add
      .rectangle(x, y, 56, 26, 0x0f172a)
      .setStrokeStyle(2, 0x64748b)
      .setDepth(15);

    const pedLamp = this.add.circle(x - 13, y, 8, 0x22c55e).setDepth(16);
    const vehLamp = this.add.circle(x + 13, y, 8, 0xef4444).setDepth(16);
    this.signalLamps.push({ pedLamp, vehLamp });
  }

  private createPlayer(): void {
    const p = tuning.player;
    this.playerContainer = this.add.container(this.playerX, this.playerY).setDepth(30);

    this.playerRect = this.add
      .rectangle(0, 0, p.width, p.height, hexToNumber(p.color))
      .setStrokeStyle(2, 0x0f172a);
    this.playerVisor = this.add.rectangle(p.width / 2 - 5, 0, 6, 18, 0x0f172a);

    this.playerContainer.add([this.playerRect, this.playerVisor]);
  }

  private createHud(): void {
    const { width } = this.scale;
    const hudDepth = 100;

    // Top HUD dark backdrop bar
    this.add
      .rectangle(width / 2, 42, width, 84, 0x0f172a, 0.88)
      .setScrollFactor(0)
      .setDepth(hudDepth);

    // Left: Hearts + Stamina + Shout cooldown
    this.heartsText = this.add
      .text(20, 12, '', {
        fontSize: '24px',
        color: '#f87171',
      })
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    // Stamina bar
    this.add
      .text(20, 46, '体力', { fontSize: '13px', color: '#94a3b8' })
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
    this.shoutText = this.add
      .text(216, 46, '喊话: 就绪', { fontSize: '13px', color: '#fde047' })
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

    // Center: Game clock + Traffic light badge + Progress bar
    this.clockText = this.add
      .text(width / 2 - 110, 10, '08:40:00', {
        fontSize: '30px',
        fontStyle: 'bold',
        color: '#f8fafc',
      })
      .setOrigin(0.5, 0)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    this.lightBadgeBg = this.add
      .rectangle(width / 2 + 86, 28, 176, 30, 0x166534)
      .setStrokeStyle(1, 0x86efac)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.lightBadgeText = this.add
      .text(width / 2 + 86, 28, '行人绿灯 7.5s', {
        fontSize: '15px',
        fontStyle: 'bold',
        color: '#ffffff',
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 2);

    // Progress bar to subway entrance
    const barW = 340;
    const barX = width / 2 - barW / 2;
    const barY = 64;
    this.add
      .rectangle(barX, barY, barW, 8, 0x334155)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.progressFill = this.add
      .rectangle(barX, barY, 0, 8, 0x4ade80)
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 2);
    this.progressDot = this.add
      .circle(barX, barY, 6, 0x38bdf8)
      .setScrollFactor(0)
      .setDepth(hudDepth + 3);
    this.add
      .text(barX - 8, barY, '起', { fontSize: '12px', color: '#94a3b8' })
      .setOrigin(1, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
    this.add
      .text(barX + barW + 8, barY, '地铁口', { fontSize: '12px', color: '#86efac' })
      .setOrigin(0, 0.5)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    // Right: Score + Near miss + Key hints
    this.scoreText = this.add
      .text(width - 20, 14, '擦肩: 0   分数: 0', {
        fontSize: '20px',
        fontStyle: 'bold',
        color: '#fde047',
      })
      .setOrigin(1, 0)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);

    this.add
      .text(width - 20, 50, 'WASD 移动 · Shift 冲刺 · 空格 喊话 · R 重开 · H 碰撞框', {
        fontSize: '13px',
        color: '#94a3b8',
      })
      .setOrigin(1, 0)
      .setScrollFactor(0)
      .setDepth(hudDepth + 1);
  }

  private setupCamera(): void {
    const cam = this.cameras.main;
    cam.setBounds(0, 0, tuning.world.width, tuning.world.height);
    const initScrollX = Phaser.Math.Clamp(
      this.playerX - this.scale.width / 2 + tuning.world.cameraLeadX,
      0,
      Math.max(0, tuning.world.width - this.scale.width),
    );
    cam.setScroll(initScrollX, 0);
  }

  private setupInput(): void {
    const kb = this.input.keyboard;
    if (!kb) return;

    this.cursors = kb.createCursorKeys();
    this.wasd = kb.addKeys('W,A,S,D') as WasdKeys;
    this.shiftKey = kb.addKey(Phaser.Input.Keyboard.KeyCodes.SHIFT);
    this.spaceKey = kb.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE);

    kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'R', () => {
      this.scene.restart();
    });

    kb.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'H', () => {
      this.showDebugHitbox = !this.showDebugHitbox;
      if (!this.showDebugHitbox) {
        this.debugGraphics.clear();
      }
    });
  }

  private setupTouchControls(): void {
    const { width, height } = this.scale;
    const isTouch = Boolean(this.sys.game.device.input.touch);
    this.touchActive = isTouch;

    // Virtual joystick graphics (shown while left-half touch drags)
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

    // Bottom-right Sprint & Shout buttons for touch screens
    const container = this.add.container(0, 0).setScrollFactor(0).setDepth(120);
    this.touchButtonsContainer = container;

    const sprintBtn = this.add
      .circle(width - 196, height - 96, 48, 0x0ea5e9, 0.65)
      .setStrokeStyle(2, 0xbae6fd)
      .setInteractive();
    const sprintLabel = this.add
      .text(width - 196, height - 96, '冲刺', {
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#ffffff',
      })
      .setOrigin(0.5);

    const shoutBtn = this.add
      .circle(width - 82, height - 122, 48, 0xeab308, 0.75)
      .setStrokeStyle(2, 0xfef08a)
      .setInteractive();
    const shoutLabel = this.add
      .text(width - 82, height - 122, '喊话', {
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#1e293b',
      })
      .setOrigin(0.5);

    container.add([sprintBtn, sprintLabel, shoutBtn, shoutLabel]);
    container.setVisible(isTouch);

    sprintBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_DOWN, () => {
      this.touchSprintHeld = true;
    });
    sprintBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => {
      this.touchSprintHeld = false;
    });
    sprintBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => {
      this.touchSprintHeld = false;
    });

    shoutBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_DOWN, () => {
      this.tryShout();
    });

    // Left-half drag joystick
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

    const dtSec = Math.min(deltaMs, 50) / 1000;
    this.elapsedRealSec += dtSec;

    // 1. Update game clock
    this.gameSeconds += dtSec * tuning.clock.gameSecondsPerRealSecond;
    if (this.gameSeconds >= this.endGameSeconds) {
      this.gameSeconds = this.endGameSeconds;
      this.finishRun('late');
      return;
    }

    // 2. Update traffic light
    this.trafficLight.update(dtSec);

    // 3. Handle shout input & cooldown
    if (this.shoutCooldown > 0) {
      this.shoutCooldown = Math.max(0, this.shoutCooldown - dtSec);
    }
    if (this.spaceKey && Phaser.Input.Keyboard.JustDown(this.spaceKey)) {
      this.tryShout();
    }

    // 4. Update player movement, sprint stamina, invincibility
    this.updatePlayer(dtSec, deltaMs);

    // 5. Update camera scroll (left -> right)
    const cam = this.cameras.main;
    const maxScrollX = Math.max(0, tuning.world.width - this.scale.width);
    const targetScrollX = Phaser.Math.Clamp(
      this.playerX - this.scale.width / 2 + tuning.world.cameraLeadX,
      0,
      maxScrollX,
    );
    const lerpFactor = 1 - Math.pow(1 - tuning.world.cameraFollowLerp, dtSec * 60);
    cam.scrollX = Phaser.Math.Linear(cam.scrollX, targetScrollX, lerpFactor);

    // 6. Update bikes
    const camLeft = cam.scrollX;
    const camRight = cam.scrollX + this.scale.width;
    this.spawner.update(dtSec, this.trafficLight, camLeft, camRight, this.playerX, this.playerY);

    // 7. Check collisions & near-misses
    this.checkBikeInteractions();
    if (this.isFinished) return;

    // 8. Check finish condition (reached right-side subway entrance)
    const finishX = tuning.world.width - tuning.world.finishOffsetFromRight;
    if (this.playerX >= finishX) {
      this.finishRun('on_time');
      return;
    }

    // 9. Update HUD, traffic signals & optional debug overlay
    this.updateSignals();
    this.updateHud();
    if (this.showDebugHitbox) {
      this.drawDebugHitboxes();
    }
  }

  private updatePlayer(dtSec: number, deltaMs: number): void {
    const p = tuning.player;

    // Movement vector (keyboard + touch)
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

    // Sprint & stamina
    const shiftHeld = Boolean(this.shiftKey?.isDown || this.touchSprintHeld);
    if (!shiftHeld) {
      this.sprintExhausted = false;
    }

    let isSprinting = false;
    if (shiftHeld && isMoving && !this.sprintExhausted && this.stamina > 0) {
      isSprinting = true;
      this.stamina = Math.max(0, this.stamina - p.staminaDrainPerSec * dtSec);
      this.recoverDelayTimer = p.staminaRecoverDelaySec;
      if (this.stamina <= 0) {
        this.sprintExhausted = true;
      }
    } else if (!shiftHeld) {
      if (this.recoverDelayTimer > 0) {
        this.recoverDelayTimer = Math.max(0, this.recoverDelayTimer - dtSec);
      } else if (this.stamina < p.staminaMax) {
        this.stamina = Math.min(p.staminaMax, this.stamina + p.staminaRecoverPerSec * dtSec);
      }
    }

    const speed = isSprinting ? p.sprintSpeed : p.walkSpeed;

    if (this.knockbackTimer > 0) {
      this.knockbackTimer = Math.max(0, this.knockbackTimer - dtSec);
      this.playerX += this.knockbackVx * dtSec;
      this.playerY += this.knockbackVy * dtSec;
    } else {
      this.playerX += moveX * speed * dtSec;
      this.playerY += moveY * speed * dtSec;
    }

    // Clamp to playable crosswalk corridor
    const minX = p.width / 2 + 8;
    const maxX = tuning.world.width - p.width / 2 - 8;
    const minY = tuning.world.crosswalkTop + p.height / 2 + 4;
    const maxY = tuning.world.crosswalkBottom - p.height / 2 - 4;
    this.playerX = Phaser.Math.Clamp(this.playerX, minX, maxX);
    this.playerY = Phaser.Math.Clamp(this.playerY, minY, maxY);

    this.playerContainer.setPosition(this.playerX, this.playerY);
    this.playerRect.setFillStyle(
      hexToNumber(isSprinting ? p.sprintColor : p.color),
    );

    // Update facing visor indicator
    if (isMoving) {
      if (Math.abs(moveX) >= Math.abs(moveY)) {
        this.playerVisor.setSize(6, 18);
        this.playerVisor.setPosition(moveX >= 0 ? p.width / 2 - 5 : -p.width / 2 + 5, 0);
      } else {
        this.playerVisor.setSize(18, 6);
        this.playerVisor.setPosition(0, moveY >= 0 ? p.height / 2 - 5 : -p.height / 2 + 5);
      }
    }

    // Invincibility blinking
    if (this.invincibleTimer > 0) {
      this.invincibleTimer = Math.max(0, this.invincibleTimer - dtSec);
      this.blinkAccumulatorMs += deltaMs;
      if (this.blinkAccumulatorMs >= p.blinkIntervalMs) {
        this.blinkAccumulatorMs = 0;
        this.playerContainer.setAlpha(this.playerContainer.alpha < 0.5 ? 1 : 0.25);
      }
      if (this.invincibleTimer <= 0) {
        this.playerContainer.setAlpha(1);
      }
    }
  }

  private tryShout(): void {
    if (this.shoutCooldown > 0 || this.isFinished) return;

    this.shoutCooldown = tuning.shout.cooldownSec;
    this.shoutCount += 1;

    const affected = this.spawner.applyShoutSlow(this.playerX, this.playerY);

    // Expanding shout wave ring matching true shout radius
    const ring = this.add
      .circle(this.playerX, this.playerY, 14, 0xfef08a, 0.14)
      .setStrokeStyle(3, 0xfef08a, 0.95)
      .setDepth(45);

    const targetScale = tuning.shout.radius / 14;
    this.tweens.add({
      targets: ring,
      scaleX: targetScale,
      scaleY: targetScale,
      alpha: 0,
      duration: 340,
      ease: 'Cubic.Out',
      onComplete: () => ring.destroy(),
    });

    const msg =
      affected > 0
        ? `${tuning.shout.label} (减速×${affected})`
        : tuning.shout.label;
    this.spawnFloatingText(this.playerX, this.playerY - 38, msg, '#fef08a', '18px');
  }

  private getPlayerHitbox(): Phaser.Geom.Rectangle {
    const ratio = tuning.hitbox.ratio;
    const w = tuning.player.width * ratio;
    const h = tuning.player.height * ratio;
    return new Phaser.Geom.Rectangle(this.playerX - w / 2, this.playerY - h / 2, w, h);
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
      const bikeBox = this.spawner.getHitbox(bike);

      // Direct collision check
      if (Phaser.Geom.Intersects.RectangleToRectangle(playerBox, bikeBox)) {
        if (this.invincibleTimer <= 0 && !bike.hasHitPlayer) {
          bike.hasHitPlayer = true;
          bike.nearMissAwarded = true;
          bike.inNearMissZone = false;
          this.onPlayerHit(bike.x, bike.y);
          if (this.isFinished) return;
        }
        continue;
      }

      // Near-miss check: enter outer 24px zone, award when cleanly exiting without collision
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

  private onPlayerHit(bikeX: number, bikeY: number): void {
    this.hearts -= 1;
    this.hitsTaken += 1;
    this.invincibleTimer = tuning.player.invincibleDurationSec;
    this.blinkAccumulatorMs = 0;

    // Knockback away from bike
    let dx = this.playerX - bikeX;
    let dy = this.playerY - bikeY;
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

    // Cartoon hit feedback (colored shapes/text only)
    this.cameras.main.shake(120, 0.007);
    this.spawnFloatingText(this.playerX, this.playerY - 34, '-1 ♥', '#f87171', '22px');
    this.tweens.add({
      targets: this.playerContainer,
      angle: 360,
      duration: 280,
      ease: 'Cubic.Out',
      onComplete: () => {
        this.playerContainer.setAngle(0);
      },
    });

    for (let i = 0; i < 4; i++) {
      const angle = (Phaser.Math.TAU / 4) * i + 0.4;
      const star = this.add
        .text(this.playerX, this.playerY, '★', {
          fontSize: '18px',
          color: '#fde047',
        })
        .setOrigin(0.5)
        .setDepth(50);
      this.tweens.add({
        targets: star,
        x: this.playerX + Math.cos(angle) * 44,
        y: this.playerY + Math.sin(angle) * 44,
        alpha: 0,
        duration: 420,
        ease: 'Quad.Out',
        onComplete: () => star.destroy(),
      });
    }

    if (this.hearts <= 0) {
      this.finishRun('sick_leave');
    }
  }

  private onNearMiss(): void {
    this.nearMissCount += 1;
    this.score += tuning.hitbox.nearMissScore;
    this.spawnFloatingText(
      this.playerX,
      this.playerY - 32,
      `好险！+${tuning.hitbox.nearMissScore}`,
      '#fde047',
      '20px',
    );
  }

  private spawnFloatingText(
    x: number,
    y: number,
    content: string,
    color: string,
    fontSize: string,
  ): void {
    const text = this.add
      .text(x, y, content, {
        fontSize,
        fontStyle: 'bold',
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
      duration: 750,
      ease: 'Cubic.Out',
      onComplete: () => text.destroy(),
    });
  }

  private updateSignals(): void {
    const phase: TrafficLightPhase = this.trafficLight.phase;
    const blinkOn = Math.floor(this.elapsedRealSec * 6) % 2 === 0;

    let pedColor = 0x22c55e;
    let vehColor = 0xef4444;
    let badgeBg = 0x166534;
    let badgeStroke = 0x86efac;
    let badgeLabel = `行人绿灯 ${this.trafficLight.remainingSec.toFixed(1)}s`;

    if (phase === 'warning') {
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

    for (const lamp of this.signalLamps) {
      lamp.pedLamp.setFillStyle(pedColor);
      lamp.vehLamp.setFillStyle(vehColor);
    }

    this.lightBadgeBg.setFillStyle(badgeBg).setStrokeStyle(1, badgeStroke);
    this.lightBadgeText.setText(badgeLabel);
  }

  private updateHud(): void {
    // Hearts
    const full = '♥ '.repeat(Math.max(0, this.hearts));
    const empty = '♡ '.repeat(Math.max(0, tuning.player.maxHearts - this.hearts));
    this.heartsText.setText((full + empty).trim());

    // Stamina bar
    const staminaPct = Phaser.Math.Clamp(this.stamina / tuning.player.staminaMax, 0, 1);
    this.staminaBarFill.setDisplaySize(140 * staminaPct, 12);
    this.staminaBarFill.setFillStyle(
      this.sprintExhausted ? 0xf87171 : staminaPct < 0.25 ? 0xfacc15 : 0x38bdf8,
    );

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

    // Game clock
    this.clockText.setText(formatGameClock(this.gameSeconds));
    const leftGameSec = this.endGameSeconds - this.gameSeconds;
    if (leftGameSec <= 120) {
      this.clockText.setColor('#f87171');
    } else if (leftGameSec <= 300) {
      this.clockText.setColor('#facc15');
    } else {
      this.clockText.setColor('#f8fafc');
    }

    // Score & near miss
    this.scoreText.setText(`擦肩: ${this.nearMissCount}   分数: ${this.score}`);

    // Progress bar
    const finishX = tuning.world.width - tuning.world.finishOffsetFromRight;
    const pct = Phaser.Math.Clamp(
      (this.playerX - tuning.player.startX) / (finishX - tuning.player.startX),
      0,
      1,
    );
    const barW = 340;
    const barX = this.scale.width / 2 - barW / 2;
    this.progressFill.setDisplaySize(barW * pct, 8);
    this.progressDot.setX(barX + barW * pct);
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

    // Bike hitboxes (85% * hitboxScale)
    g.lineStyle(2, 0xf87171, 1);
    for (const bike of this.spawner.bikes) {
      const bBox = this.spawner.getHitbox(bike);
      g.strokeRect(bBox.x, bBox.y, bBox.width, bBox.height);
    }
  }

  private finishRun(ending: EndingType): void {
    if (this.isFinished) return;
    this.isFinished = true;

    const result: RunResult = {
      ending,
      elapsedRealSec: this.elapsedRealSec,
      finalGameSeconds: this.gameSeconds,
      heartsLeft: Math.max(0, this.hearts),
      hitsTaken: this.hitsTaken,
      nearMissCount: this.nearMissCount,
      score: this.score,
      shoutCount: this.shoutCount,
    };

    this.scene.start('ResultScene', result);
  }
}
