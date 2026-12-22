import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import type { TuningConfig } from '../types';
import { initMuteState, probeBootAssets, queueAvailableAssets, unlockAudioOnGesture } from '../systems/AssetManager';
import {
  createTodayDailyContext,
  formatDailyTrafficForecast,
  getAllRoutes,
  getRouteById,
  getRouteGoalText,
  getWeekSchedule,
} from '../systems/DailyRouteManager';
import { getLoadingTip, linesConfig } from '../systems/LineManager';
import { addText, GAME_FONT_FAMILY, waitForGameFont } from '../systems/TextStyle';

const tuning = rawTuning as TuningConfig;
const FONT_LOAD_TIMEOUT_MS = 3000;

function buildTitleFontSample(tip: string, todayDate: string): string {
  const todayRoute = getRouteById(createTodayDailyContext().routeId);
  const weekLabels = getWeekSchedule(todayDate)
    .map((c) => `${c.weekdayLabel}${c.displayLabel}`)
    .join('');

  return [
    linesConfig.ui.gameTitle,
    linesConfig.ui.loadingText,
    '准备就绪！正在加载字体...',
    tip,
    getRouteGoalText(todayRoute),
    todayRoute.name,
    todayRoute.boss.name,
    formatDailyTrafficForecast(todayDate, todayRoute, true),
    weekLabels,
    '今日路线新线首发周日精选挑战路线当日今日Boss',
    '本机最佳当天尚无打卡记录连续通勤天',
    '开始今日通勤接受挑战切回今日全部路线怎么玩',
    '自选路线车流每局随机不计入今日成绩开始玩这条→',
    ...getAllRoutes().map((r) => `${r.name}${r.boss.name}${getRouteGoalText(r)}${r.segments.map((s) => s.shortName).join('')}`),
    '音效开已静音主视觉占位框主角被一群电鸡围着狂奔放入后自动显示',
    '华强北科技园灵芝站深圳北东门夜路随机',
    '0123456789BDEMSVabceiklpqrtuwxy_',
    '[]()（）:：,，.。!！?？-/:·×~',
  ].join('');
}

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

    const titleText = addText(this, width / 2, height * 0.32, linesConfig.ui.gameTitle, {
      fontSize: '58px',
      color: '#fde047',
    }).setOrigin(0.5);

    const statusText = addText(this, width / 2, height * 0.46, linesConfig.ui.loadingText, {
      fontSize: '20px',
      color: '#94a3b8',
    }).setOrigin(0.5);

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
    const tipText = addText(this, width / 2, height * 0.69, tip, {
      fontSize: '20px',
      color: '#fde047',
      align: 'center',
      wordWrap: { width: 650 },
    }).setOrigin(0.5);

    const startTime = performance.now();
    const todayContext = createTodayDailyContext();
    const todayRoute = getRouteById(todayContext.routeId);

    let assetsReady = false;
    let fontsSettled = false;

    const refreshBootFonts = () => {
      if (!this.scene.isActive('BootScene')) return;
      titleText.setFontFamily(GAME_FONT_FAMILY);
      statusText.setFontFamily(GAME_FONT_FAMILY);
      tipText.setFontFamily(GAME_FONT_FAMILY);
    };

    const finishBoot = () => {
      if (this.transitioned || !assetsReady || !fontsSettled) return;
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

    // Wait for ZCOOL KuaiLe font (at most 3s, then fall back to system font)
    const sampleText = buildTitleFontSample(tip, todayContext.date);
    void waitForGameFont(sampleText, FONT_LOAD_TIMEOUT_MS).then((loaded) => {
      fontsSettled = true;
      if (loaded) {
        refreshBootFonts();
      }
      if (assetsReady && this.scene.isActive('BootScene')) {
        finishBoot();
      } else if (this.scene.isActive('BootScene')) {
        statusText.setText(linesConfig.ui.loadingText);
      }
    });

    // Allow instant skip if player presses any key or clicks after assets & font check settle
    const trySkip = () => {
      unlockAudioOnGesture(this);
      if (assetsReady && fontsSettled) this.goTitle();
    };
    this.input.once(Phaser.Input.Events.POINTER_DOWN, trySkip);
    this.input.keyboard?.once(Phaser.Input.Keyboard.Events.ANY_KEY_DOWN, trySkip);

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
        if (!fontsSettled) {
          barFill.setDisplaySize(barW, barH);
          statusText.setText('正在加载字体...');
        }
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
