import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import type { TuningConfig } from '../types';
import { initMuteState, probeBootAssets, queueAvailableAssets, unlockAudioOnGesture } from '../systems/AssetManager';
import { createTodayDailyContext, getRouteById } from '../systems/DailyRouteManager';
import { getLoadingTip, linesConfig } from '../systems/LineManager';

const tuning = rawTuning as TuningConfig;

export class BootScene extends Phaser.Scene {
  private transitioned = false;

  constructor() {
    super('BootScene');
  }

  public create(): void {
    this.transitioned = false;
    initMuteState(this);
    const { width, height } = this.scale;
    this.cameras.main.setBackgroundColor(tuning.display.backgroundColor);

    this.add
      .text(width / 2, height * 0.32, linesConfig.ui.gameTitle, {
        fontSize: '54px',
        fontStyle: 'bold',
        color: '#f8fafc',
      })
      .setOrigin(0.5);

    const statusText = this.add
      .text(width / 2, height * 0.46, linesConfig.ui.loadingText, {
        fontSize: '18px',
        color: '#94a3b8',
      })
      .setOrigin(0.5);

    // Loading progress bar
    const barW = 420;
    const barH = 14;
    const barX = width / 2 - barW / 2;
    const barY = height * 0.53;
    this.add.rectangle(barX, barY, barW, barH, 0x334155).setOrigin(0, 0.5);
    const barFill = this.add
      .rectangle(barX, barY, 16, barH, 0x4ade80)
      .setOrigin(0, 0.5);

    // Prominent loading tip from lines.json shown before the game starts
    const tip = getLoadingTip();
    this.add
      .rectangle(width / 2, height * 0.69, 700, 62, 0x1e293b, 0.92)
      .setStrokeStyle(1.5, 0x475569);
    this.add
      .text(width / 2, height * 0.69, tip, {
        fontSize: '19px',
        fontStyle: 'bold',
        color: '#fde047',
        align: 'center',
        wordWrap: { width: 650 },
      })
      .setOrigin(0.5);

    const startTime = performance.now();

    const finishBoot = () => {
      if (this.transitioned) return;
      const elapsed = performance.now() - startTime;
      const waitMs = Math.max(0, tuning.dialogue.bootMinShowMs - elapsed);
      barFill.setDisplaySize(barW, barH);
      statusText.setText('准备就绪！');

      if (waitMs <= 16) {
        this.goTitle();
      } else {
        this.time.delayedCall(waitMs, () => this.goTitle());
      }
    };

    // Allow instant skip if player presses any key or clicks after assets ready
    let assetsReady = false;
    const trySkip = () => {
      unlockAudioOnGesture(this);
      if (assetsReady) this.goTitle();
    };
    this.input.once(Phaser.Input.Events.POINTER_DOWN, trySkip);
    this.input.keyboard?.once(Phaser.Input.Keyboard.Events.ANY_KEY_DOWN, trySkip);

    const todayContext = createTodayDailyContext();
    const todayRoute = getRouteById(todayContext.routeId);

    void probeBootAssets(todayRoute).then((available) => {
      if (!this.scene.isActive('BootScene')) return;
      const queued = queueAvailableAssets(this, available);
      if (queued === 0) {
        assetsReady = true;
        finishBoot();
        return;
      }

      this.load.on(Phaser.Loader.Events.PROGRESS, (value: number) => {
        barFill.setDisplaySize(Math.max(16, barW * value), barH);
      });
      this.load.on(Phaser.Loader.Events.FILE_LOAD_ERROR, () => {
        // Missing or broken optional asset: fall back cleanly to greybox / silent audio
      });
      this.load.once(Phaser.Loader.Events.COMPLETE, () => {
        assetsReady = true;
        finishBoot();
      });
      this.load.start();
    });
  }

  private goTitle(): void {
    if (this.transitioned || !this.scene.isActive('BootScene')) return;
    this.transitioned = true;
    this.scene.start('TitleScene');
  }
}
