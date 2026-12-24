import Phaser from 'phaser';
import { enterMobileFullscreen, isTouchDevice } from '../systems/TouchSupport';
import rawTuning from '../config/tuning.json';
import type { EndingType, RunContext, RunResult, TitleEntry, TuningConfig } from '../types';
import { formatGameClock } from '../types';
import { attachMuteToggleUI, playSfx, unlockAudioOnGesture } from '../systems/AssetManager';
import {
  buildChallengeUrl,
  copyTextWithFallback,
  formatBestSummary,
  saveBestIfImprovedFor,
  shareConfig,
  showManualCopyOverlay,
} from '../systems/ChallengeManager';
import {
  getRouteById,
  getRouteEndingMeta,
  recordDailyCommuteComplete,
} from '../systems/DailyRouteManager';
import { getSafetyFooter, linesConfig } from '../systems/LineManager';
import { addText } from '../systems/TextStyle';
import {
  formatResultRoast,
  getTotalItemsCollected,
  recordTitleUnlocked,
  resolveTitleForRun,
} from '../systems/TitleManager';
import { generateShareCardDataUrl, openShareVariantPicker } from '../systems/ShareCard';

const tuning = rawTuning as TuningConfig;

const PREVIEW_W = 240;
const PREVIEW_H = 320;
const CONFETTI_COLORS = [0xfde047, 0x4ade80, 0x38bdf8, 0xfb7185, 0xf97316, 0xc084fc];

function hasOpenResultOverlay(): boolean {
  return Boolean(
    document.getElementById('hdd-variant-picker') ||
      document.getElementById('hdd-share-overlay') ||
      document.getElementById('hdd-copy-overlay'),
  );
}

function getEndingStampPalette(ending: EndingType): {
  bg: number;
  border: number;
  text: string;
} {
  if (ending === 'on_time') {
    return { bg: 0x052e16, border: 0x4ade80, text: '#4ade80' };
  }
  if (ending === 'late') {
    return { bg: 0x431407, border: 0xfb923c, text: '#fb923c' };
  }
  return { bg: 0x450a0a, border: 0xf87171, text: '#f87171' };
}

function isPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface RollingRowBinding {
  container: Phaser.GameObjects.Container;
  valueText: Phaser.GameObjects.Text;
  format: (t: number) => string;
}

export class ResultScene extends Phaser.Scene {
  private result!: RunResult;
  private earnedTitle!: TitleEntry;
  private isNewTitle = false;
  private isNewBest = false;
  private roastText = '';
  private toastText?: Phaser.GameObjects.Text;
  private toastTimer?: Phaser.Time.TimerEvent;
  private cachedCardDataUrl: string | null = null;

  private reducedMotion = false;
  private revealFinished = false;
  private revealFinishedAt = 0;
  private skipTimers: Phaser.Time.TimerEvent[] = [];
  private confettiObjects: Phaser.GameObjects.GameObject[] = [];
  private activeTweens: Phaser.Tweens.Tween[] = [];

  private dimOverlay!: Phaser.GameObjects.Rectangle;
  private stampContainer!: Phaser.GameObjects.Container;
  private titleCardContainer!: Phaser.GameObjects.Container;
  private titleBackGroup!: Phaser.GameObjects.Container;
  private titleFrontGroup!: Phaser.GameObjects.Container;
  private newBadge?: Phaser.GameObjects.Container;
  private rollingRows: RollingRowBinding[] = [];
  private extraStatsRow!: Phaser.GameObjects.Container;
  private bestDivider!: Phaser.GameObjects.Rectangle;
  private bestRow!: Phaser.GameObjects.Container;
  private newBestFlashBanner?: Phaser.GameObjects.Container;
  private shareCardContainer!: Phaser.GameObjects.Container;
  private shareCardFinalX = 0;
  private shareCardOffscreenX = 0;
  private roastTextObj!: Phaser.GameObjects.Text;

  constructor() {
    super('ResultScene');
  }

  public init(data: RunResult): void {
    this.result = data;
    this.cachedCardDataUrl = null;
    this.revealFinished = false;
    this.revealFinishedAt = 0;
    this.skipTimers = [];
    this.confettiObjects = [];
    this.activeTweens = [];
    this.rollingRows = [];
    this.newBadge = undefined;
    this.newBestFlashBanner = undefined;
  }

  public create(): void {
    const { width, height } = this.scale;
    const rc = tuning.result;
    this.reducedMotion = isPrefersReducedMotion();
    this.cameras.main.setBackgroundColor(tuning.display.backgroundColor);

    // Background dim layer for ceremonial stamp reveal
    this.dimOverlay = this.add
      .rectangle(width / 2, height / 2, width, height, 0x020617, this.reducedMotion ? 0.28 : 0.62)
      .setDepth(1);

    const route = getRouteById(this.result.routeId);
    const meta = getRouteEndingMeta(route, this.result.ending, linesConfig.endings);
    const isArchive = this.result.mode === 'archive';
    this.earnedTitle = resolveTitleForRun(this.result);
    this.isNewTitle = recordTitleUnlocked(this.earnedTitle.id);
    this.roastText = formatResultRoast(this.result);
    const commuteStreak = recordDailyCommuteComplete(
      this.result.date,
      this.result.routeId,
      this.result.mode,
      this.result.startedDate,
    );
    this.result = { ...this.result, commuteStreak };
    const { best, isNewBest } = saveBestIfImprovedFor(this.result, this.earnedTitle.title);
    this.isNewBest = isNewBest && !isArchive;

    // Top bar: route/date pill + mute toggle
    const streakTag = ` · 🔥 连续通勤 ${commuteStreak} 天`;
    const routeTagText = isArchive
      ? `自选路线 · ${this.result.routeName}（不计入今日成绩）${streakTag}`
      : this.result.isChallenge
        ? `⚔ 朋友挑战 · ${this.result.date} · ${this.result.routeName}${streakTag}`
        : `${this.result.date} · ${this.result.routeName}${streakTag}`;
    const routePill = addText(this, 48, 28, routeTagText, {
      fontSize: '15px',
      color: isArchive ? '#fdba74' : '#93c5fd',
      backgroundColor: '#0f172acc',
      padding: { x: 10, y: 5 },
    })
      .setOrigin(0, 0.5)
      .setDepth(5);
    void routePill;
    attachMuteToggleUI(this, width - 82, 30, 110);

    // Layout geometry (left ceremonial reveal + right 240x320 share card)
    const leftCenterX = 447;
    const panelW = 736;
    const rightCenterX = 1072;

    // 1. Ending Stamp (准时打卡 绿 / 迟到 橙 / 请病假 红)
    const stampPalette = getEndingStampPalette(this.result.ending);
    const stampTextStr = meta.title;
    const stampW = Math.max(250, stampTextStr.length * 46 + 76);
    const stampH = 74;
    this.stampContainer = this.add.container(leftCenterX, 108).setDepth(20);
    const stampBg = this.add
      .rectangle(0, 0, stampW, stampH, stampPalette.bg, 0.94)
      .setStrokeStyle(5, stampPalette.border);
    const stampInner = this.add
      .rectangle(0, 0, stampW - 14, stampH - 14, stampPalette.bg, 0)
      .setStrokeStyle(2, stampPalette.border, 0.85);
    const stampLabel = addText(
      this,
      0,
      0,
      stampTextStr,
      {
        fontSize: '42px',
        color: stampPalette.text,
      },
      { outline: true, shadow: true },
    ).setOrigin(0.5);
    this.stampContainer.add([stampBg, stampInner, stampLabel]);
    this.stampContainer.setAngle(-4);

    // 2. Title Card (flips from back to front; NEW badge + confetti on first unlock)
    const titleCardW = 680;
    const titleCardH = 82;
    this.titleCardContainer = this.add.container(leftCenterX, 204).setDepth(12);

    this.titleBackGroup = this.add.container(0, 0);
    const backRect = this.add
      .rectangle(0, 0, titleCardW, titleCardH, 0x1e293b, 0.98)
      .setStrokeStyle(3, 0x64748b);
    const backText = addText(this, 0, 0, '★ 称号揭晓中...', {
      fontSize: '24px',
      color: '#94a3b8',
    }).setOrigin(0.5);
    this.titleBackGroup.add([backRect, backText]);

    this.titleFrontGroup = this.add.container(0, 0);
    const frontRect = this.add
      .rectangle(0, 0, titleCardW, titleCardH, 0xfde047, 1)
      .setStrokeStyle(3.5, 0x0f172a);
    const frontTitle = addText(
      this,
      0,
      -13,
      `称号：${this.earnedTitle.title}`,
      {
        fontSize: '28px',
        color: '#0f172a',
      },
      { outline: false, shadow: false },
    ).setOrigin(0.5);
    const frontSub = addText(
      this,
      0,
      19,
      this.earnedTitle.subtitle,
      {
        fontSize: '15px',
        color: '#334155',
      },
      { outline: false, shadow: false },
    ).setOrigin(0.5);
    this.titleFrontGroup.add([frontRect, frontTitle, frontSub]);

    if (this.isNewTitle) {
      const badge = this.add.container(titleCardW / 2 - 20, -titleCardH / 2 + 6);
      const badgeBg = this.add
        .rectangle(0, 0, 62, 26, 0xef4444, 1)
        .setStrokeStyle(2, 0xfef9c3);
      const badgeTxt = addText(
        this,
        0,
        0,
        'NEW',
        {
          fontSize: '14px',
          color: '#fef9c3',
        },
        { outline: false, shadow: false },
      ).setOrigin(0.5);
      badge.add([badgeBg, badgeTxt]);
      badge.setAngle(12);
      this.titleFrontGroup.add(badge);
      this.newBadge = badge;
    }

    this.titleCardContainer.add([this.titleBackGroup, this.titleFrontGroup]);

    // 3. Stats Panel (4 primary rolling rows + compact route/item line + local best)
    const statsPanelY = 382;
    const statsPanelH = 236;
    this.add
      .rectangle(leftCenterX, statsPanelY, panelW, statsPanelH, 0x1e293b, 0.94)
      .setStrokeStyle(2, 0x475569)
      .setDepth(4);

    const segName =
      route.segments.find((s) => s.id === this.result.reachedSegment)?.name ??
      `第 ${this.result.reachedSegment} 段`;
    const eventName = this.result.triggeredEvent
      ? linesConfig.events[this.result.triggeredEvent].title.replace('随机事件：', '')
      : '无';
    const itemTotal = getTotalItemsCollected(this.result);
    const itemDetail =
      itemTotal === 0
        ? '空腹'
        : `肠粉${this.result.itemsCollected.changfen} · 奶茶${this.result.itemsCollected.milktea} · 头盔${this.result.itemsCollected.helmet}`;

    const statsLeft = leftCenterX - panelW / 2 + 34;
    const statsRight = leftCenterX + panelW / 2 - 34;
    const rowStartY = statsPanelY - statsPanelH / 2 + 24;
    const rowGap = 35;

    const hitSuffix =
      this.result.helmetBlocks > 0
        ? `（头盔挡下 ${this.result.helmetBlocks} 次）`
        : `（剩余 ${this.result.heartsLeft} 颗心）`;
    const clockStr = formatGameClock(this.result.finalGameSeconds);

    const rollingDefs: Array<{ label: string; format: (t: number) => string }> = [
      {
        label: '用时',
        format: (t) =>
          t >= 1
            ? `${this.result.elapsedRealSec.toFixed(1)} 秒（${clockStr}）`
            : `${(this.result.elapsedRealSec * t).toFixed(1)} 秒`,
      },
      {
        label: '被撞',
        format: (t) => {
          const val = Math.round(this.result.hitsTaken * t);
          return t >= 1 ? `${this.result.hitsTaken} 次${hitSuffix}` : `${val} 次`;
        },
      },
      {
        label: '擦肩 / 撞飞',
        format: (t) => {
          const c = Math.round(this.result.nearMissCount * t);
          const s = Math.round(this.result.score * t);
          const smashed = Math.round((this.result.bikesSmashed + this.result.bikesToppled) * t);
          return `擦肩 ${c} 次 · 放倒 ${smashed} 辆（+${s} 分）`;
        },
      },
      {
        label: 'Boss',
        format: (t) => {
          if (!this.result.bossEncountered) return '未遭遇';
          const d = Math.round(this.result.bossMovesDodged * t);
          return `躲过 ${d}/${this.result.bossMovesTotal} 招`;
        },
      },
    ];

    rollingDefs.forEach((def, idx) => {
      const ry = rowStartY + idx * rowGap;
      const rowCont = this.add.container(0, 0).setDepth(6);
      const lbl = addText(this, statsLeft, ry, def.label, {
        fontSize: '18px',
        color: '#94a3b8',
      }).setOrigin(0, 0.5);
      const val = addText(this, statsRight, ry, def.format(0), {
        fontSize: '20px',
        color: '#f8fafc',
      }).setOrigin(1, 0.5);
      rowCont.add([lbl, val]);
      this.rollingRows.push({ container: rowCont, valueText: val, format: def.format });
    });

    // Extra compact context row (breakfast / reached segment / event)
    const extraY = rowStartY + 4 * rowGap - 4;
    this.extraStatsRow = this.add.container(0, 0).setDepth(6);
    this.extraStatsRow.add([
      addText(this, statsLeft, extraY, '早餐 / 路段', {
        fontSize: '15px',
        color: '#64748b',
      }).setOrigin(0, 0.5),
      addText(this, statsRight, extraY, `${itemDetail} · ${segName} · ${eventName}`, {
        fontSize: '15px',
        color: '#cbd5e1',
      }).setOrigin(1, 0.5),
    ]);

    // Divider + local best row
    const bestDividerY = statsPanelY + statsPanelH / 2 - 48;
    this.bestDivider = this.add
      .rectangle(leftCenterX, bestDividerY, panelW - 64, 1.5, 0x334155)
      .setDepth(6);

    const bestLabel = isArchive
      ? '自选路线（不计入今日成绩）'
      : this.isNewBest
        ? '当日最佳'
        : `当日最佳（${this.result.date}）`;
    const bestValueText = isArchive
      ? best
        ? `当日最佳：${formatBestSummary(best)}`
        : '当天尚无每日成绩'
      : best
        ? formatBestSummary(best)
        : '—';
    const bestY = statsPanelY + statsPanelH / 2 - 25;
    this.bestRow = this.add.container(0, 0).setDepth(6);
    const bestLblTxt = addText(this, statsLeft, bestY, bestLabel, {
      fontSize: '16px',
      color: isArchive ? '#fdba74' : this.isNewBest ? '#4ade80' : '#facc15',
    }).setOrigin(0, 0.5);
    const bestValTxt = addText(this, statsRight, bestY, bestValueText, {
      fontSize: '15px',
      color: isArchive ? '#cbd5e1' : this.isNewBest ? '#bbf7d0' : '#fde047',
    }).setOrigin(1, 0.5);
    this.bestRow.add([bestLblTxt, bestValTxt]);

    if (this.isNewBest) {
      const flash = this.add.container(statsLeft + 132, bestY).setDepth(8);
      const flashBg = this.add
        .rectangle(0, 0, 102, 28, 0xfacc15, 1)
        .setStrokeStyle(2, 0xfef9c3);
      const flashTxt = addText(
        this,
        0,
        0,
        '新纪录！',
        {
          fontSize: '15px',
          color: '#422006',
        },
        { outline: false, shadow: false },
      ).setOrigin(0.5);
      flash.add([flashBg, flashTxt]);
      this.newBestFlashBanner = flash;
    }

    // 4. Right column: enlarged 240x320 Share Card Preview + "保存图片" (Yellow Primary)
    this.shareCardFinalX = rightCenterX;
    this.shareCardOffscreenX = width + 220;
    this.shareCardContainer = this.add
      .container(this.shareCardOffscreenX, 270)
      .setDepth(14);

    const previewFrame = this.add
      .rectangle(0, 0, PREVIEW_W + 8, PREVIEW_H + 8, 0xfaf4e6, 1)
      .setStrokeStyle(3, 0xfde047)
      .setInteractive({ useHandCursor: true });
    const previewLoading = addText(
      this,
      0,
      0,
      '生成分享卡中...',
      {
        fontSize: '15px',
        color: '#475569',
      },
      { outline: false, shadow: false },
    ).setOrigin(0.5);
    const previewHint = addText(this, 0, PREVIEW_H / 2 + 22, '点击卡片切换版式 / 放大保存', {
      fontSize: '13px',
      color: '#cbd5e1',
    }).setOrigin(0.5);

    const handleSaveCard = () => {
      if (!this.canClickButton()) return;
      openShareVariantPicker(this, this.result, this.earnedTitle, this.roastText);
    };
    previewFrame.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, handleSaveCard);

    // Big yellow primary "保存图片" directly below the 240x320 share card
    const saveBtnY = PREVIEW_H / 2 + 76;
    const saveBtnRect = this.add
      .rectangle(0, saveBtnY, PREVIEW_W + 8, 58, 0xfacc15)
      .setStrokeStyle(3, 0xfef9c3)
      .setInteractive({ useHandCursor: true });
    const saveBtnText = addText(
      this,
      0,
      saveBtnY,
      '保存图片',
      {
        fontSize: '23px',
        color: '#1e293b',
      },
      { outline: false, shadow: false },
    ).setOrigin(0.5);
    saveBtnRect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => saveBtnRect.setFillStyle(0xfde047));
    saveBtnRect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => saveBtnRect.setFillStyle(0xfacc15));
    saveBtnRect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, handleSaveCard);

    this.shareCardContainer.add([
      previewFrame,
      previewLoading,
      previewHint,
      saveBtnRect,
      saveBtnText,
    ]);

    // Generate preview thumbnail asynchronously (exact 240x320 / 3:4 aspect ratio)
    void generateShareCardDataUrl(this, this.result, this.earnedTitle, this.roastText, 'wechat')
      .then(({ dataUrl }) => {
        if (!this.scene.isActive('ResultScene')) return;
        this.cachedCardDataUrl = dataUrl;
        const texKey = 'share_card_preview';
        if (this.textures.exists(texKey)) {
          this.textures.remove(texKey);
        }
        const img = new Image();
        img.onload = () => {
          if (!this.scene.isActive('ResultScene')) return;
          if (!this.textures.exists(texKey)) {
            this.textures.addImage(texKey, img);
          }
          previewLoading.setVisible(false);
          const previewImg = this.add
            .image(0, 0, texKey)
            .setDisplaySize(PREVIEW_W, PREVIEW_H)
            .setInteractive({ useHandCursor: true })
            .on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, handleSaveCard);
          // Insert directly above frame & below hint
          this.shareCardContainer.addAt(previewImg, 2);
        };
        img.src = dataUrl;
      })
      .catch(() => {
        if (this.scene.isActive('ResultScene')) {
          previewLoading.setText('点击下方保存');
        }
      });

    // 5. Satire roast quote (fades in after reveal completes)
    this.roastTextObj = addText(this, leftCenterX, 524, `“${this.roastText}”`, {
      fontSize: '18px',
      color: '#fde047',
      align: 'center',
      wordWrap: { width: panelW - 12 },
    })
      .setOrigin(0.5)
      .setDepth(6);

    // Feedback toast (copy success / error)
    this.toastText = addText(this, leftCenterX, 554, '', {
      fontSize: '14px',
      color: '#4ade80',
    })
      .setOrigin(0.5)
      .setDepth(10);

    // 6. Left-column Action Buttons: Big Green primary ("再来一局 (R)") + Compact secondary row
    const handleCopyLink = async () => {
      if (!this.canClickButton()) return;
      const url = buildChallengeUrl(this.result);
      const ok = await copyTextWithFallback(url);
      if (ok) {
        this.showToast('挑战链接已复制！发给朋友看看他能不能赢你', '#4ade80');
      } else {
        this.showToast('自动复制失败，已弹出手动复制窗口', '#fde047');
        showManualCopyOverlay(url);
      }
    };

    const handleFollowAuthor = () => {
      if (!this.canClickButton()) return;
      const url = shareConfig.authorUrl?.trim();
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    };

    const restartGame = () => {
      if (hasOpenResultOverlay()) return;
      unlockAudioOnGesture(this);
      const nextContext: RunContext = {
        date: this.result.date,
        routeId: this.result.routeId,
        routeName: this.result.routeName,
        bossId: route.boss.id,
        bossName: route.boss.name,
        mode: this.result.mode,
        isChallenge: this.result.isChallenge,
      };
      enterMobileFullscreen(this);
      this.scene.start('GameScene', nextContext);
    };

    const goTitle = () => {
      if (!this.canClickButton() || hasOpenResultOverlay()) return;
      this.scene.start('TitleScene');
    };

    // Primary Green Button: 再来一局 (R)
    const replayY = 596;
    const replayBtn = this.add
      .rectangle(leftCenterX, replayY, 320, 58, 0x22c55e)
      .setStrokeStyle(3, 0x86efac)
      .setDepth(12)
      .setInteractive({ useHandCursor: true });
    addText(
      this,
      leftCenterX,
      replayY,
      isTouchDevice() ? '再来一局' : '再来一局 (R)',
      {
        fontSize: '23px',
        color: '#052e16',
      },
      { outline: false, shadow: false },
    )
      .setOrigin(0.5)
      .setDepth(13);
    replayBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => replayBtn.setFillStyle(0x4ade80));
    replayBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => replayBtn.setFillStyle(0x22c55e));
    replayBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => {
      if (!this.canClickButton()) return;
      restartGame();
    });

    // Secondary compact buttons row (tall enough for mobile landscape touch targets)
    const secY = 656;
    const secW = 166;
    const secH = 42;
    const secGap = 18;
    // Secondary actions share one neutral grey outline style so only 保存图片 / 再来一局 carry color
    const SECONDARY_FILL = 0x1e293b;
    const SECONDARY_HOVER = 0x334155;
    const SECONDARY_STROKE = 0x64748b;
    const SECONDARY_TEXT = '#e2e8f0';
    const makeSecondaryBtn = (
      x: number,
      label: string,
      fill: number,
      hoverFill: number,
      stroke: number,
      textColor: string,
      onClick: () => void,
    ) => {
      const rect = this.add
        .rectangle(x, secY, secW, secH, fill)
        .setStrokeStyle(2, stroke)
        .setDepth(12)
        .setInteractive({ useHandCursor: true });
      const lightText = textColor === '#ffffff' || textColor === '#f8fafc';
      addText(
        this,
        x,
        secY,
        label,
        {
          fontSize: '16px',
          color: textColor,
        },
        { outline: lightText, shadow: lightText },
      )
        .setOrigin(0.5)
        .setDepth(13);
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => rect.setFillStyle(hoverFill));
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => rect.setFillStyle(fill));
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, onClick);
    };

    makeSecondaryBtn(
      leftCenterX - secW - secGap,
      '复制链接',
      SECONDARY_FILL,
      SECONDARY_HOVER,
      SECONDARY_STROKE,
      SECONDARY_TEXT,
      () => {
        void handleCopyLink();
      },
    );
    makeSecondaryBtn(
      leftCenterX,
      '关注作者',
      SECONDARY_FILL,
      SECONDARY_HOVER,
      SECONDARY_STROKE,
      SECONDARY_TEXT,
      handleFollowAuthor,
    );
    makeSecondaryBtn(
      leftCenterX + secW + secGap,
      '返回标题',
      SECONDARY_FILL,
      SECONDARY_HOVER,
      SECONDARY_STROKE,
      SECONDARY_TEXT,
      goTitle,
    );

    // Safety footer
    addText(this, width / 2, height - 18, getSafetyFooter(), {
      fontSize: '13px',
      color: '#94a3b8',
    })
      .setOrigin(0.5)
      .setDepth(6);

    // Input: R always restarts; Space skips reveal first, restarts once finished; pointer skips reveal
    const onPointerDown = () => {
      unlockAudioOnGesture(this);
      if (!this.revealFinished && !hasOpenResultOverlay()) {
        this.finishRevealImmediately(true);
      }
    };
    const onSpace = () => {
      if (hasOpenResultOverlay()) return;
      if (!this.revealFinished) {
        this.finishRevealImmediately(true);
        return;
      }
      if (performance.now() - this.revealFinishedAt < 180) return;
      restartGame();
    };
    const onEnter = () => {
      if (hasOpenResultOverlay()) return;
      if (!this.revealFinished) {
        this.finishRevealImmediately(true);
        return;
      }
      restartGame();
    };

    this.input.on(Phaser.Input.Events.POINTER_DOWN, onPointerDown);
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'R', restartGame);
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', onSpace);
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', onEnter);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.off(Phaser.Input.Events.POINTER_DOWN, onPointerDown);
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'R', restartGame);
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', onSpace);
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', onEnter);
      this.clearRevealTimersAndTweens(false);
    });

    // Run ceremonial reveal (or jump straight to final state under prefers-reduced-motion)
    if (this.reducedMotion) {
      this.finishRevealImmediately(false);
    } else {
      this.playRevealSequence(rc);
    }

    void this.cachedCardDataUrl;
  }

  private canClickButton(): boolean {
    if (!this.revealFinished) return false;
    // Prevent the same pointer-down tap that skipped the reveal from accidentally firing a button
    return performance.now() - this.revealFinishedAt >= 180;
  }

  private trackTween(tween: Phaser.Tweens.Tween): void {
    this.activeTweens.push(tween);
  }

  private scheduleAt(delaySec: number, fn: () => void): void {
    const timer = this.time.delayedCall(Math.max(0, Math.round(delaySec * 1000)), () => {
      if (!this.scene.isActive('ResultScene') || this.revealFinished) return;
      fn();
    });
    this.skipTimers.push(timer);
  }

  private playRevealSequence(rc: TuningConfig['result']): void {
    // Prepare initial hidden states
    this.stampContainer.setScale(rc.stampStartScale).setAlpha(0);
    this.titleBackGroup.setVisible(true);
    this.titleFrontGroup.setVisible(false);
    this.titleCardContainer.setAlpha(0).setScale(1, 1);
    if (this.newBadge) this.newBadge.setScale(0);
    for (const row of this.rollingRows) {
      row.container.setAlpha(0);
      row.valueText.setText(row.format(0));
    }
    this.extraStatsRow.setAlpha(0);
    this.bestDivider.setAlpha(0);
    this.bestRow.setAlpha(0);
    if (this.newBestFlashBanner) {
      this.newBestFlashBanner.setAlpha(0).setScale(0.6);
    }
    this.shareCardContainer.setX(this.shareCardOffscreenX).setAlpha(0.9);
    this.roastTextObj.setAlpha(0);

    // 0.0s: Ending stamp slams down from 2x, settles in 0.25s, plays sfx_stamp + light shake
    this.scheduleAt(rc.stampStartSec, () => {
      this.trackTween(
        this.tweens.add({
          targets: this.stampContainer,
          scaleX: 1,
          scaleY: 1,
          alpha: 1,
          duration: Math.round(rc.stampDurationSec * 1000),
          ease: 'Cubic.In',
          onComplete: () => {
            if (this.revealFinished) return;
            playSfx(this, 'sfx_stamp');
            this.cameras.main.shake(
              Math.round(rc.stampShakeDurationSec * 1000),
              rc.stampShakeIntensity,
            );
            this.trackTween(
              this.tweens.add({
                targets: this.dimOverlay,
                alpha: 0.28,
                duration: 280,
                ease: 'Sine.Out',
              }),
            );
          },
        }),
      );
    });

    // 0.4s: Stats roll in row by row from 0 to final value (0.5s each)
    this.rollingRows.forEach((row, idx) => {
      const startAt = rc.statsStartSec + idx * rc.statRowStaggerSec;
      this.scheduleAt(startAt, () => {
        row.container.setAlpha(1);
        const proxy = { t: 0 };
        this.trackTween(
          this.tweens.add({
            targets: proxy,
            t: 1,
            duration: Math.round(rc.statRollSec * 1000),
            ease: 'Cubic.Out',
            onUpdate: () => {
              if (!this.revealFinished) {
                row.valueText.setText(row.format(proxy.t));
              }
            },
            onComplete: () => {
              row.valueText.setText(row.format(1));
            },
          }),
        );
      });
    });

    this.scheduleAt(rc.statsStartSec + this.rollingRows.length * rc.statRowStaggerSec, () => {
      this.trackTween(
        this.tweens.add({
          targets: [this.extraStatsRow, this.bestDivider, this.bestRow],
          alpha: 1,
          duration: 220,
          ease: 'Sine.Out',
        }),
      );
    });

    // 1.2s: Title card flips from back to front (0.4s total); NEW badge + confetti if newly unlocked
    this.scheduleAt(rc.titleFlipStartSec, () => {
      const halfMs = Math.max(80, Math.round((rc.titleFlipDurationSec * 1000) / 2));
      this.titleCardContainer.setAlpha(1);
      this.trackTween(
        this.tweens.add({
          targets: this.titleCardContainer,
          scaleX: 0,
          duration: halfMs,
          ease: 'Cubic.In',
          onComplete: () => {
            if (this.revealFinished) return;
            this.titleBackGroup.setVisible(false);
            this.titleFrontGroup.setVisible(true);
            this.trackTween(
              this.tweens.add({
                targets: this.titleCardContainer,
                scaleX: 1,
                duration: halfMs,
                ease: 'Back.Out',
                onComplete: () => {
                  if (this.revealFinished) return;
                  if (this.isNewTitle && this.newBadge) {
                    this.trackTween(
                      this.tweens.add({
                        targets: this.newBadge,
                        scaleX: 1,
                        scaleY: 1,
                        duration: 180,
                        ease: 'Back.Out',
                      }),
                    );
                    this.spawnConfetti(
                      this.titleCardContainer.x,
                      this.titleCardContainer.y,
                      rc.confettiCount,
                    );
                  }
                },
              }),
            );
          },
        }),
      );
    });

    // 1.6s: New daily best gold flash
    if (this.isNewBest && this.newBestFlashBanner) {
      this.scheduleAt(rc.newBestFlashStartSec, () => {
        const banner = this.newBestFlashBanner;
        if (!banner) return;
        banner.setAlpha(1);
        this.trackTween(
          this.tweens.add({
            targets: banner,
            scaleX: 1.2,
            scaleY: 1.2,
            duration: Math.round((rc.newBestFlashDurationSec * 1000) * 0.45),
            ease: 'Back.Out',
            onComplete: () => {
              if (this.revealFinished) return;
              this.trackTween(
                this.tweens.add({
                  targets: banner,
                  scaleX: 1,
                  scaleY: 1,
                  duration: Math.round((rc.newBestFlashDurationSec * 1000) * 0.55),
                  ease: 'Sine.Out',
                }),
              );
            },
          }),
        );
      });
    }

    // 1.8s: Share card (240x320) + "保存图片" slides in from the right
    this.scheduleAt(rc.cardSlideStartSec, () => {
      this.shareCardContainer.setAlpha(1);
      this.trackTween(
        this.tweens.add({
          targets: this.shareCardContainer,
          x: this.shareCardFinalX,
          duration: Math.round(rc.cardSlideDurationSec * 1000),
          ease: 'Cubic.Out',
        }),
      );
    });

    // 2.15s: Roast quote fades in & marks reveal complete by <= 2.4s
    this.scheduleAt(rc.roastFadeStartSec, () => {
      this.trackTween(
        this.tweens.add({
          targets: this.roastTextObj,
          alpha: 1,
          duration: Math.round(rc.roastFadeDurationSec * 1000),
          ease: 'Sine.Out',
          onComplete: () => {
            if (!this.revealFinished) {
              this.revealFinished = true;
              this.revealFinishedAt = performance.now();
            }
          },
        }),
      );
    });
  }

  private finishRevealImmediately(fromSkip: boolean): void {
    this.revealFinished = true;
    // Allow immediate clicks when initialized via reduced motion; brief guard on tap-to-skip
    this.revealFinishedAt = fromSkip ? performance.now() : performance.now() - 1000;
    this.clearRevealTimersAndTweens();

    this.dimOverlay.setAlpha(0.28);
    this.stampContainer.setScale(1).setAlpha(1);
    this.titleBackGroup.setVisible(false);
    this.titleFrontGroup.setVisible(true);
    this.titleCardContainer.setAlpha(1).setScale(1, 1);
    if (this.newBadge) this.newBadge.setScale(1);

    for (const row of this.rollingRows) {
      row.container.setAlpha(1);
      row.valueText.setText(row.format(1));
    }
    this.extraStatsRow.setAlpha(1);
    this.bestDivider.setAlpha(1);
    this.bestRow.setAlpha(1);
    if (this.newBestFlashBanner) {
      this.newBestFlashBanner.setAlpha(1).setScale(1);
    }

    this.shareCardContainer.setX(this.shareCardFinalX).setAlpha(1);
    this.roastTextObj.setAlpha(1);

    // Clear any in-flight confetti particles on skip / reduced motion
    for (const c of this.confettiObjects) {
      c.destroy();
    }
    this.confettiObjects = [];
  }

  private clearRevealTimersAndTweens(resetCamera = true): void {
    for (const timer of this.skipTimers) {
      timer.remove(false);
    }
    this.skipTimers = [];
    for (const tw of this.activeTweens) {
      tw.stop();
    }
    this.activeTweens = [];
    if (resetCamera && this.cameras?.main) {
      this.cameras.main.resetFX();
    }
  }

  private spawnConfetti(originX: number, originY: number, count: number): void {
    if (this.reducedMotion || this.revealFinished) return;
    for (let i = 0; i < count; i++) {
      const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      const w = Phaser.Math.Between(6, 12);
      const h = Phaser.Math.Between(4, 8);
      const piece = this.add
        .rectangle(
          originX + Phaser.Math.Between(-240, 240),
          originY + Phaser.Math.Between(-16, 16),
          w,
          h,
          color,
        )
        .setDepth(30)
        .setAngle(Phaser.Math.Between(0, 360));
      this.confettiObjects.push(piece);

      const dx = Phaser.Math.Between(-110, 110);
      const dy = Phaser.Math.Between(-90, 190);
      const duration = Phaser.Math.Between(650, 1100);
      this.trackTween(
        this.tweens.add({
          targets: piece,
          x: piece.x + dx,
          y: piece.y + dy,
          angle: piece.angle + Phaser.Math.Between(-260, 260),
          alpha: 0,
          duration,
          ease: 'Cubic.Out',
          onComplete: () => piece.destroy(),
        }),
      );
    }
  }

  private showToast(msg: string, color: string): void {
    if (!this.toastText) return;
    this.toastText.setText(msg).setColor(color);
    this.toastTimer?.remove();
    this.toastTimer = this.time.delayedCall(3200, () => {
      this.toastText?.setText('');
    });
  }
}
