import Phaser from 'phaser';
import { enterMobileFullscreen, isTouchDevice } from '../systems/TouchSupport';
import rawTuning from '../config/tuning.json';
import rawBikes from '../config/bikes.json';
import type { BikeConfig, RouteConfig, RunContext, TuningConfig } from '../types';
import { getRouteClockBounds } from '../types';
import {
  attachMuteToggleUI,
  ensureRouteAssetsLoaded,
  hasTexture,
  isRouteAssetsLoaded,
  unlockAudioOnGesture,
} from '../systems/AssetManager';
import {
  clearChallengeParamsFromUrl,
  formatBestSummary,
  formatChallengeMessage,
  loadBestRecordFor,
  loadBestRecordsForRoute,
  buildRouteUrl,
  copyTextWithFallback,
  parseChallengeFromUrl,
  parseRouteLinkFromUrl,
  showManualCopyOverlay,
  setWeChatBannerVisible,
} from '../systems/ChallengeManager';
import {
  clearDevDateOverride,
  createArchiveRunContext,
  createRunContext,
  createTodayDailyContext,
  formatDailyTrafficForecast,
  getCommuteStreak,
  getDailyScheduleInfo,
  getDevDateOverride,
  getEffectiveBeijingDateString,
  getPlayedRouteHistories,
  getReleasedRoutes,
  getRealBeijingDateString,
  getRouteById,
  getRouteGoalText,
  getWeekSchedule,
  setDevDateOverride,
  shiftDateString,
} from '../systems/DailyRouteManager';
import { getLoadingTip, linesConfig } from '../systems/LineManager';
import { addText } from '../systems/TextStyle';

const tuning = rawTuning as TuningConfig;
const bikes = rawBikes as BikeConfig[];

const ARCHIVE_OVERLAY_ID = 'hdd-archive-overlay';
const HOWTO_OVERLAY_ID = 'hdd-howto-overlay';
const DEV_DATE_OVERLAY_ID = 'hdd-dev-date-overlay';

const ROUTE_SHORT_LABELS: Record<string, string> = {
  huaqiangbei: '华强北',
  kejiyuan: '科技园',
  lingzhi: '灵芝站',
  beizhan: '深圳北',
  dongmen: '东门',
  yelu: '夜路',
};

let howtoEscListener: ((e: KeyboardEvent) => void) | null = null;

function detachHowtoEscListener(): void {
  if (howtoEscListener) {
    window.removeEventListener('keydown', howtoEscListener);
    howtoEscListener = null;
  }
}

function hasOpenTitleModal(): boolean {
  return Boolean(
    document.getElementById(ARCHIVE_OVERLAY_ID) ||
      document.getElementById(HOWTO_OVERLAY_ID) ||
      document.getElementById(DEV_DATE_OVERLAY_ID),
  );
}

function closeAllTitleModals(): void {
  detachHowtoEscListener();
  document.getElementById(ARCHIVE_OVERLAY_ID)?.remove();
  document.getElementById(HOWTO_OVERLAY_ID)?.remove();
  document.getElementById(DEV_DATE_OVERLAY_ID)?.remove();
}

function getShortRouteLabel(routeId: string | null, displayLabel: string, isWeeklyPick: boolean, isReleased: boolean, isToday: boolean): string {
  if (routeId && ROUTE_SHORT_LABELS[routeId]) {
    return ROUTE_SHORT_LABELS[routeId];
  }
  if (!isReleased && !isToday) {
    return isWeeklyPick ? '随机' : '？';
  }
  if (isWeeklyPick && !isToday) {
    return '随机';
  }
  const trimmed = displayLabel.replace(/线$/, '');
  return trimmed.length > 3 ? trimmed.slice(0, 3) : trimmed;
}

function drawRoundedBox(
  scene: Phaser.Scene,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  fill: number,
  fillAlpha: number,
  stroke?: number,
  strokeWidth = 2,
): Phaser.GameObjects.Graphics {
  const g = scene.add.graphics();
  g.fillStyle(fill, fillAlpha);
  g.fillRoundedRect(x - w / 2, y - h / 2, w, h, radius);
  if (stroke !== undefined && strokeWidth > 0) {
    g.lineStyle(strokeWidth, stroke, 1);
    g.strokeRoundedRect(x - w / 2, y - h / 2, w, h, radius);
  }
  return g;
}

export class TitleScene extends Phaser.Scene {
  private isLoadingRoute = false;

  constructor() {
    super('TitleScene');
  }

  public create(): void {
    this.isLoadingRoute = false;
    closeAllTitleModals();
    setWeChatBannerVisible(true);
    const { width, height } = this.scale;
    this.cameras.main.setBackgroundColor(tuning.display.backgroundColor);

    // Subtle halftone comic background pattern for visual polish
    this.drawBackdrop(width, height);

    attachMuteToggleUI(this, width - 78, 26);

    const todayDate = getEffectiveBeijingDateString();
    const todaySchedule = getDailyScheduleInfo(todayDate);
    const challenge = parseChallengeFromUrl();
    // `?r=dongmen`: the title screen opens on that route instead of today's
    const linkedRouteId = challenge ? null : parseRouteLinkFromUrl();
    const activeContext: RunContext = challenge
      ? createRunContext({
          date: challenge.date,
          routeId: challenge.routeId,
          mode: 'daily',
          isChallenge: true,
        })
      : linkedRouteId
        ? createArchiveRunContext(linkedRouteId)
        : createTodayDailyContext();
    const activeRoute: RouteConfig = getRouteById(activeContext.routeId);
    const activeBest = loadBestRecordFor(activeContext.date, activeContext.routeId);
    const commuteStreak = getCommuteStreak(todayDate);
    const weekCells = getWeekSchedule(todayDate);

    // DEV-only date override toolbar (completely stripped from production build)
    if (import.meta.env.DEV) {
      this.createDevDateToolbar(todayDate);
    }

    // =========================================================================
    // LEFT (~55%): Key Art (`title_keyart`, 4:3 matching 800x600) with bounce-in
    // =========================================================================
    const keyartW = 664;
    const keyartH = 498;
    const keyartX = 36 + keyartW / 2; // spans x: 36..700 (54.7% of 1280)
    const keyartTargetY = 356;

    const keyartContainer = this.add.container(keyartX, keyartTargetY + 110).setAlpha(0);
    this.buildKeyartPanel(keyartContainer, keyartW, keyartH);

    this.tweens.add({
      targets: keyartContainer,
      y: keyartTargetY,
      alpha: 1,
      duration: 560,
      ease: 'Back.Out',
    });

    // =========================================================================
    // RIGHT COLUMN (x: 722..1244, width: 522, center: 983)
    // =========================================================================
    const colLeft = 722;
    const colW = 522;
    const colCenterX = colLeft + colW / 2;

    // 1. Title + Goal subtitle
    const clockBounds = getRouteClockBounds(activeRoute, tuning.clock);
    const titleY = challenge ? 86 : 98;
    const subtitleY = challenge ? 132 : 152;
    addText(this, colCenterX, titleY, linesConfig.ui.gameTitle, {
      fontSize: challenge ? '62px' : '70px',
      color: '#fde047',
      stroke: '#0f172a',
      strokeThickness: 7,
    }).setOrigin(0.5);

    const goalLine = getRouteGoalText(activeRoute) || `${clockBounds.startLabel} 出门，${clockBounds.endLabel} 前到地铁口`;
    addText(this, colCenterX, subtitleY, goalLine, {
      fontSize: challenge ? '16px' : '18px',
      color: '#e2e8f0',
    }).setOrigin(0.5);

    // 2. Optional Friend Challenge banner above the route card
    if (challenge) {
      const chY = 175;
      const chH = 46;
      drawRoundedBox(this, colCenterX, chY, colW, chH, 10, 0x713f12, 0.96, 0xfde047, 2);

      const switchBtnW = 86;
      const switchBtnX = colLeft + colW - switchBtnW / 2 - 10;
      const maxMsgW = colW - switchBtnW - 34;
      addText(
        this,
        colLeft + 14,
        chY,
        `挑战：${formatChallengeMessage(challenge)}`,
        {
          fontSize: '13px',
          color: '#fef08a',
          lineSpacing: 2,
          wordWrap: { width: maxMsgW, useAdvancedWrap: true },
        },
      ).setOrigin(0, 0.5);

      const switchBg = drawRoundedBox(
        this,
        switchBtnX,
        chY,
        switchBtnW,
        28,
        6,
        0x1e293b,
        0.96,
        0xfde047,
        1.5,
      );
      const switchHit = this.add
        .rectangle(switchBtnX, chY, switchBtnW, 28, 0x000000, 0.001)
        .setInteractive({ useHandCursor: true });
      addText(this, switchBtnX, chY, '切回今日', {
        fontSize: '13px',
        color: '#fef08a',
      }).setOrigin(0.5);

      switchHit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => {
        switchBg.clear();
        switchBg.fillStyle(0x334155, 1);
        switchBg.fillRoundedRect(switchBtnX - switchBtnW / 2, chY - 14, switchBtnW, 28, 6);
        switchBg.lineStyle(1.5, 0xfde047, 1);
        switchBg.strokeRoundedRect(switchBtnX - switchBtnW / 2, chY - 14, switchBtnW, 28, 6);
      });
      switchHit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => {
        switchBg.clear();
        switchBg.fillStyle(0x1e293b, 0.96);
        switchBg.fillRoundedRect(switchBtnX - switchBtnW / 2, chY - 14, switchBtnW, 28, 6);
        switchBg.lineStyle(1.5, 0xfde047, 1);
        switchBg.strokeRoundedRect(switchBtnX - switchBtnW / 2, chY - 14, switchBtnW, 28, 6);
      });
      switchHit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => {
        clearChallengeParamsFromUrl();
        this.scene.restart();
      });
    }

    // 3. Today's Route Card (rounded comic card)
    const isFeaturedToday = !challenge && !linkedRouteId && todaySchedule.reason === 'featured';
    const cardTop = challenge ? 208 : 182;
    const cardH = challenge ? 184 : 204;
    const cardCenterY = cardTop + cardH / 2;
    const cardBorder = challenge ? 0xfacc15 : isFeaturedToday ? 0xf97316 : 0x38bdf8;

    // Comic offset shadow behind route card
    drawRoundedBox(this, colCenterX + 4, cardCenterY + 5, colW, cardH, 18, 0x0f172a, 0.65);
    drawRoundedBox(this, colCenterX, cardCenterY, colW, cardH, 18, 0x1e293b, 0.97, cardBorder, 3);

    const cardPadX = colLeft + 24;
    const modeBadgeText = challenge
      ? '挑战路线'
      : linkedRouteId
        ? '自选路线'
      : isFeaturedToday
        ? '新线首发'
        : todaySchedule.reason === 'weekly_pick'
          ? '周日精选'
          : '今日路线';
    const modeBadgeFill = challenge
      ? 0x854d0e
      : isFeaturedToday
        ? 0x9a3412
        : 0x0369a1;
    const modeBadgeStroke = challenge
      ? 0xfde047
      : isFeaturedToday
        ? 0xfdba74
        : 0x7dd3fc;

    const row1Y = cardTop + (challenge ? 24 : 28);
    drawRoundedBox(this, cardPadX + 42, row1Y, 84, 26, 8, modeBadgeFill, 1, modeBadgeStroke, 1.5);
    addText(this, cardPadX + 42, row1Y, modeBadgeText, {
      fontSize: '13px',
      color: '#ffffff',
    }).setOrigin(0.5);

    addText(this, cardPadX + 98, row1Y, linkedRouteId ? '车流每局随机，不计入今日成绩' : activeContext.date, {
      fontSize: '15px',
      color: '#cbd5e1',
    }).setOrigin(0, 0.5);

    // Route Name (big)
    const row2Y = cardTop + (challenge ? 64 : 74);
    addText(this, cardPadX, row2Y, activeRoute.name, {
      fontSize: challenge ? '34px' : '38px',
      color: '#fde047',
      stroke: '#0f172a',
      strokeThickness: 5,
    }).setOrigin(0, 0.5);

    // Today's Boss
    const row3Y = cardTop + (challenge ? 102 : 116);
    const bossPrefix = challenge && challenge.date !== todayDate ? '当日 Boss' : '今日 Boss';
    const bossText = `${linkedRouteId ? 'Boss' : bossPrefix}：${activeRoute.boss.name}`;
    const bossTag = addText(this, cardPadX, row3Y, bossText, {
      fontSize: '16px',
      color: '#fef08a',
      backgroundColor: '#7f1d1d',
      padding: { x: 10, y: 3 },
    }).setOrigin(0, 0.5);
    void bossTag;

    // Traffic forecast (1 sentence)
    const row4Y = cardTop + (challenge ? 134 : 150);
    const isForecastToday = !challenge || challenge.date === todayDate;
    const forecastText = linkedRouteId
      ? activeRoute.segments.map((s) => s.shortName).join(' → ')
      : formatDailyTrafficForecast(activeContext.date, activeRoute, isForecastToday);
    const forecastObj = addText(this, cardPadX, row4Y, forecastText, {
      fontSize: '14px',
      color: '#fde68a',
      wordWrap: { width: colW - 44 },
    }).setOrigin(0, 0.5);
    if (forecastObj.width > colW - 44) {
      forecastObj.setFontSize('13px');
    }

    // Local best
    const row5Y = cardTop + (challenge ? 162 : 180);
    if (linkedRouteId) {
      const back = addText(this, cardPadX, row5Y, '切回今日路线', {
        fontSize: '15px',
        color: '#fef08a',
        backgroundColor: '#334155',
        padding: { x: 12, y: 5 },
      })
        .setOrigin(0, 0.5)
        .setInteractive({ useHandCursor: true });
      back.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => {
        if (this.isLoadingRoute) return;
        clearChallengeParamsFromUrl();
        this.scene.restart();
      });
    } else if (activeBest) {
      addText(this, cardPadX, row5Y, `本机最佳：${formatBestSummary(activeBest)}`, {
        fontSize: '14px',
        color: '#86efac',
      }).setOrigin(0, 0.5);
    } else {
      addText(this, cardPadX, row5Y, '当天尚无打卡记录', {
        fontSize: '14px',
        color: '#94a3b8',
      }).setOrigin(0, 0.5);
    }

    // Streak corner badge — ONLY shown when commuteStreak >= 1
    if (commuteStreak >= 1) {
      const streakLabel = `连续通勤 ${commuteStreak} 天`;
      const badgeContainer = this.add.container(colLeft + colW - 76, cardTop + 4);
      const badgeText = addText(this, 0, 0, streakLabel, {
        fontSize: '14px',
        color: '#ffffff',
      }).setOrigin(0.5);
      const badgeW = Math.max(122, Math.ceil(badgeText.width) + 22);
      const badgeH = 28;
      const badgeBg = this.add.graphics();
      badgeBg.fillStyle(0x0f172a, 0.55);
      badgeBg.fillRoundedRect(-badgeW / 2 + 2, -badgeH / 2 + 3, badgeW, badgeH, 10);
      badgeBg.fillStyle(0xea580c, 1);
      badgeBg.fillRoundedRect(-badgeW / 2, -badgeH / 2, badgeW, badgeH, 10);
      badgeBg.lineStyle(2, 0xfdba74, 1);
      badgeBg.strokeRoundedRect(-badgeW / 2, -badgeH / 2, badgeW, badgeH, 10);
      badgeContainer.add([badgeBg, badgeText]);
      badgeContainer.setAngle(-3);
      badgeContainer.setX(colLeft + colW - badgeW / 2 - 4);
    }

    // 4. This Week's 7-day strip (weekday + short route name only; today highlighted)
    const weekH = challenge ? 64 : 70;
    const weekY = (challenge ? 408 : 404) + weekH / 2;
    const cellGap = 5;
    const cellW = Math.floor((colW - cellGap * (weekCells.length - 1)) / weekCells.length);
    const weekTotalW = cellW * weekCells.length + cellGap * (weekCells.length - 1);
    const weekStartX = colCenterX - weekTotalW / 2 + cellW / 2;

    weekCells.forEach((cell, idx) => {
      const cx = weekStartX + idx * (cellW + cellGap);
      const isHighlighted = cell.isToday;
      const bgColor = isHighlighted
        ? cell.isFeatured
          ? 0x9a3412
          : 0x0c4a6e
        : cell.isReleased
          ? 0x1e293b
          : 0x0f172a;
      const strokeColor = isHighlighted
        ? 0xfde047
        : cell.isReleased
          ? 0x38bdf8
          : 0x334155;

      drawRoundedBox(
        this,
        cx,
        weekY,
        cellW,
        weekH,
        10,
        bgColor,
        0.96,
        strokeColor,
        isHighlighted ? 3 : 1.5,
      );

      addText(this, cx, weekY - weekH * 0.21, cell.weekdayLabel, {
        fontSize: '13px',
        color: isHighlighted ? '#fde047' : '#94a3b8',
      }).setOrigin(0.5);

      const shortName = getShortRouteLabel(
        cell.routeId,
        cell.displayLabel,
        cell.isWeeklyPick,
        cell.isReleased,
        isHighlighted,
      );
      const nameObj = addText(this, cx, weekY + weekH * 0.17, shortName, {
        fontSize: shortName === '？' ? '22px' : '15px',
        color: isHighlighted ? '#ffffff' : cell.isReleased ? '#e2e8f0' : '#94a3b8',
      }).setOrigin(0.5);
      if (nameObj.width > cellW - 8) {
        nameObj.setFontSize('13px');
      }
    });

    // 5. Right-bottom Action Buttons: Big Yellow Breathing Primary + 2 Secondary
    const startBtnY = challenge ? 524 : 528;
    const startBtnH = challenge ? 64 : 68;
    const startBtnW = colW;
    const startLabel = challenge ? '接受挑战' : linkedRouteId ? '开始玩这条路线' : '开始今日通勤';

    const startContainer = this.add.container(colCenterX, startBtnY);
    const startShadow = this.add.graphics();
    startShadow.fillStyle(0x0f172a, 0.85);
    startShadow.fillRoundedRect(-startBtnW / 2 + 2, -startBtnH / 2 + 6, startBtnW, startBtnH, 16);

    const startBg = this.add.graphics();
    const paintStartBg = (fillColor: number) => {
      startBg.clear();
      startBg.fillStyle(fillColor, 1);
      startBg.fillRoundedRect(-startBtnW / 2, -startBtnH / 2, startBtnW, startBtnH, 16);
      startBg.lineStyle(3.5, 0x0f172a, 1);
      startBg.strokeRoundedRect(-startBtnW / 2, -startBtnH / 2, startBtnW, startBtnH, 16);
    };
    paintStartBg(0xfacc15);

    const startText = addText(
      this,
      0,
      0,
      startLabel,
      {
        fontSize: '30px',
        color: '#0f172a',
      },
      { outline: false, shadow: false },
    ).setOrigin(0.5);

    const startHit = this.add
      .rectangle(0, 0, startBtnW, startBtnH, 0x000000, 0.001)
      .setInteractive({ useHandCursor: true });

    startContainer.add([startShadow, startBg, startText, startHit]);

    // Gentle breathing animation on primary CTA button
    this.tweens.add({
      targets: startContainer,
      scaleX: 1.028,
      scaleY: 1.028,
      duration: 950,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });

    const startGame = () => {
      if (hasOpenTitleModal() || this.isLoadingRoute) return;
      unlockAudioOnGesture(this);
      this.launchRouteWithProgress(activeContext);
    };

    startHit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => paintStartBg(0xfde047));
    startHit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => paintStartBg(0xfacc15));
    startHit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, startGame);

    // Secondary buttons row: 全部路线 & 怎么玩
    const secY = challenge ? 598 : 604;
    const secH = 48;
    const secGap = 20;
    const secW = (colW - secGap) / 2;

    const buildSecondaryButton = (
      cx: number,
      label: string,
      strokeColor: number,
      labelColor: string,
      onClick: () => void,
    ) => {
      drawRoundedBox(this, cx + 2, secY + 3, secW, secH, 12, 0x0f172a, 0.55);
      const bg = this.add.graphics();
      const paint = (fillColor: number) => {
        bg.clear();
        bg.fillStyle(fillColor, 0.96);
        bg.fillRoundedRect(cx - secW / 2, secY - secH / 2, secW, secH, 12);
        bg.lineStyle(2, strokeColor, 1);
        bg.strokeRoundedRect(cx - secW / 2, secY - secH / 2, secW, secH, 12);
      };
      paint(0x334155);

      addText(this, cx, secY, label, {
        fontSize: '20px',
        color: labelColor,
      }).setOrigin(0.5);

      const hit = this.add
        .rectangle(cx, secY, secW, secH, 0x000000, 0.001)
        .setInteractive({ useHandCursor: true });
      hit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => paint(0x475569));
      hit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => paint(0x334155));
      hit.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, onClick);
    };

    buildSecondaryButton(
      colLeft + secW / 2,
      `全部路线 (${getReleasedRoutes(todayDate).length})`,
      0xfacc15,
      '#fde047',
      () => {
        if (this.isLoadingRoute) return;
        unlockAudioOnGesture(this);
        this.openArchiveRoutesModal(todayDate);
      },
    );

    buildSecondaryButton(
      colLeft + secW + secGap + secW / 2,
      '怎么玩',
      0x38bdf8,
      '#bae6fd',
      () => {
        if (this.isLoadingRoute) return;
        unlockAudioOnGesture(this);
        this.openHowToPlayModal(activeRoute);
      },
    );

    // Keyboard start shortcuts (Space / Enter) when no modal is open
    const onKeyStart = () => startGame();
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', onKeyStart);
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', onKeyStart);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', onKeyStart);
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', onKeyStart);
      closeAllTitleModals();
      setWeChatBannerVisible(false);
    });

    // 6. Bottom tip line
    addText(this, width / 2, height - 32, getLoadingTip(), {
      fontSize: '16px',
      color: '#fde047',
    }).setOrigin(0.5);
  }

  private drawBackdrop(width: number, height: number): void {
    const g = this.add.graphics();
    // Subtle angled comic road glow behind keyart area
    g.fillStyle(0x1e293b, 0.55);
    g.fillCircle(368, 356, 310);

    // Faint dot-matrix texture
    g.fillStyle(0xf8fafc, 0.035);
    for (let y = 24; y < height; y += 36) {
      for (let x = 24; x < width; x += 36) {
        g.fillCircle(x, y, 1.8);
      }
    }
  }

  private buildKeyartPanel(
    container: Phaser.GameObjects.Container,
    panelW: number,
    panelH: number,
  ): void {
    const radius = 24;

    if (hasTexture(this, 'title_keyart')) {
      const shadow = this.add.graphics();
      shadow.fillStyle(0x0f172a, 0.72);
      shadow.fillRoundedRect(-panelW / 2 + 6, -panelH / 2 + 8, panelW, panelH, radius);

      const frame = this.add.graphics();
      frame.fillStyle(0xfaf4e6, 1);
      frame.fillRoundedRect(-panelW / 2, -panelH / 2, panelW, panelH, radius);
      frame.lineStyle(5, 0x0f172a, 1);
      frame.strokeRoundedRect(-panelW / 2, -panelH / 2, panelW, panelH, radius);

      const img = this.add.image(0, 0, 'title_keyart');
      const texFrame = this.textures.getFrame('title_keyart');
      const srcW = texFrame?.width || 800;
      const srcH = texFrame?.height || 600;
      const innerPad = 12;
      const scale = Math.min((panelW - innerPad * 2) / srcW, (panelH - innerPad * 2) / srcH);
      img.setDisplaySize(srcW * scale, srcH * scale);

      container.add([shadow, frame, img]);
      return;
    }

    // Same-size placeholder box until `title_keyart.webp` is added
    const shadow = this.add.graphics();
    shadow.fillStyle(0x0f172a, 0.55);
    shadow.fillRoundedRect(-panelW / 2 + 5, -panelH / 2 + 7, panelW, panelH, radius);

    const bg = this.add.graphics();
    bg.fillStyle(0x1e293b, 0.94);
    bg.fillRoundedRect(-panelW / 2, -panelH / 2, panelW, panelH, radius);

    // Dashed outer border
    const dashG = this.add.graphics();
    dashG.lineStyle(3, 0x64748b, 0.9);
    const left = -panelW / 2 + 10;
    const right = panelW / 2 - 10;
    const top = -panelH / 2 + 10;
    const bottom = panelH / 2 - 10;
    const dashLen = 14;
    const gapLen = 9;
    const drawDashed = (x1: number, y1: number, x2: number, y2: number) => {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      const ux = dx / len;
      const uy = dy / len;
      for (let d = 0; d < len; d += dashLen + gapLen) {
        const end = Math.min(d + dashLen, len);
        dashG.lineBetween(x1 + ux * d, y1 + uy * d, x1 + ux * end, y1 + uy * end);
      }
    };
    drawDashed(left + 12, top, right - 12, top);
    drawDashed(right, top + 12, right, bottom - 12);
    drawDashed(right - 12, bottom, left + 12, bottom);
    drawDashed(left, bottom - 12, left, top + 12);

    const badge = addText(
      this,
      0,
      -54,
      'title_keyart · 800×600',
      {
        fontSize: '18px',
        color: '#0f172a',
        backgroundColor: '#fde047',
        padding: { x: 14, y: 5 },
      },
      { outline: false, shadow: false },
    ).setOrigin(0.5);

    const heading = addText(this, 0, 2, '主视觉占位框', {
      fontSize: '36px',
      color: '#f8fafc',
    }).setOrigin(0.5);

    const desc = addText(this, 0, 54, '主角被一群电鸡围着狂奔', {
      fontSize: '20px',
      color: '#94a3b8',
    }).setOrigin(0.5);

    const hint = addText(this, 0, panelH / 2 - 36, '放入 public/assets/title_keyart.webp 后自动显示', {
      fontSize: '14px',
      color: '#94a3b8',
    }).setOrigin(0.5);

    container.add([shadow, bg, dashG, badge, heading, desc, hint]);
  }

  private getRouteBikes(route: RouteConfig): BikeConfig[] {
    const routeBikeIdSet = new Set<string>();
    for (const seg of route.segments) {
      for (const bId of seg.newBikes) routeBikeIdSet.add(bId);
      for (const entry of seg.bikePool) routeBikeIdSet.add(entry.id);
    }
    if (
      route.possibleEvents.includes('rainstorm') ||
      route.possibleEvents.includes('typhoon')
    ) {
      routeBikeIdSet.add('raincoat');
    }
    routeBikeIdSet.add(route.boss.id);
    return bikes.filter((b) => routeBikeIdSet.has(b.id));
  }

  private openHowToPlayModal(activeRoute: RouteConfig): void {
    document.getElementById(HOWTO_OVERLAY_ID)?.remove();
    detachHowtoEscListener();

    const closeModal = () => {
      detachHowtoEscListener();
      document.getElementById(HOWTO_OVERLAY_ID)?.remove();
    };

    const overlay = document.createElement('div');
    overlay.id = HOWTO_OVERLAY_ID;
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:10009',
      'background:rgba(15,23,42,0.88)',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'padding:18px',
      'font-family:inherit',
    ].join(';');

    const panel = document.createElement('div');
    panel.style.cssText = [
      'width:min(94vw,760px)',
      'max-height:88vh',
      'overflow-y:auto',
      'background:#1e293b',
      'border:3px solid #fde047',
      'border-radius:18px',
      'padding:20px 22px 18px',
      'color:#f8fafc',
      'box-shadow:0 18px 46px rgba(0,0,0,0.58)',
    ].join(';');

    // Header row
    const headerRow = document.createElement('div');
    headerRow.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;';
    const heading = document.createElement('h3');
    heading.textContent = `怎么玩 · ${activeRoute.name}`;
    heading.style.cssText = 'font-size:24px;font-weight:400;color:#fde047;margin:0;';

    const topClose = document.createElement('button');
    topClose.type = 'button';
    topClose.textContent = '×';
    topClose.setAttribute('aria-label', '关闭怎么玩');
    topClose.style.cssText = [
      'width:34px',
      'height:34px',
      'border-radius:999px',
      'border:2px solid #64748b',
      'background:#0f172a',
      'color:#e2e8f0',
      'font-size:22px',
      'line-height:28px',
      'cursor:pointer',
      'flex-shrink:0',
    ].join(';');
    topClose.addEventListener('click', closeModal);
    headerRow.append(heading, topClose);
    panel.appendChild(headerRow);

    // 1. Controls section
    const ctrlTitle = document.createElement('h4');
    ctrlTitle.textContent = '操作说明';
    ctrlTitle.style.cssText = 'font-size:17px;font-weight:400;color:#bae6fd;margin:0 0 8px 0;';
    panel.appendChild(ctrlTitle);

    const ctrlGrid = document.createElement('div');
    ctrlGrid.style.cssText =
      'display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:8px;margin-bottom:16px;';
    const controls: Array<[string, string]> = isTouchDevice()
      ? [
          ['左下角摇杆', '八方向移动，推得越远走得越快'],
          ['按住「冲刺」', '冲刺（耗体力，松开自动回复）'],
          ['点「喊话」', `喊“${tuning.shout.label}”，贴近的电鸡直接吓翻`],
          ['贴身擦过', '攒火气，攒满就“急眼”：见谁撞飞谁'],
          ['右上角 ⏸', '暂停 / 重新开始 / 回到标题'],
        ]
      : [
          ['WASD / 方向键', '八方向移动（手机用左下角摇杆）'],
          ['Shift', '冲刺（耗体力，松开自动回复）'],
          ['空格', `喊话“${tuning.shout.label}”，贴近的电鸡直接吓翻`],
          ['贴身擦过', '攒火气，攒满就“急眼”：见谁撞飞谁'],
          ['Esc / P', '暂停'],
          ['R / M', '重开 / 静音开关'],
        ];
    for (const [key, desc] of controls) {
      const card = document.createElement('div');
      card.style.cssText =
        'background:#0f172a;border:1.5px solid #334155;border-radius:10px;padding:8px 12px;display:flex;align-items:center;gap:10px;';
      const keyEl = document.createElement('span');
      keyEl.textContent = key;
      keyEl.style.cssText =
        'color:#0f172a;background:#fde047;border-radius:6px;padding:2px 8px;font-size:13px;white-space:nowrap;flex-shrink:0;';
      const descEl = document.createElement('span');
      descEl.textContent = desc;
      descEl.style.cssText = 'color:#e2e8f0;font-size:13px;line-height:1.35;';
      card.append(keyEl, descEl);
      ctrlGrid.appendChild(card);
    }
    panel.appendChild(ctrlGrid);

    // 2. Pickups section
    const itemTitle = document.createElement('h4');
    itemTitle.textContent = '路上随机道具';
    itemTitle.style.cssText = 'font-size:17px;font-weight:400;color:#86efac;margin:0 0 8px 0;';
    panel.appendChild(itemTitle);

    const itemRow = document.createElement('div');
    itemRow.style.cssText =
      'display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;margin-bottom:16px;';
    const itemDescs: Record<string, string> = {
      changfen: '回 1 颗心',
      milktea: `体力回满 + ${tuning.items.milkteaFreeSprintSec}秒无限冲刺`,
      helmet: '挡住一次撞击',
    };
    for (const item of Object.values(tuning.items.specs)) {
      const card = document.createElement('div');
      card.style.cssText =
        'background:#0f172a;border:1.5px solid #334155;border-radius:10px;padding:8px 10px;display:flex;align-items:center;gap:10px;';

      const iconWrap = document.createElement('div');
      iconWrap.style.cssText = `width:36px;height:36px;border-radius:8px;background:${item.color};border:1.5px solid #0f172a;display:flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden;`;
      const img = document.createElement('img');
      img.src = `./assets/${item.sprite}.webp`;
      img.alt = item.name;
      img.style.cssText = 'width:32px;height:32px;object-fit:contain;';
      img.onerror = () => {
        img.remove();
      };
      iconWrap.appendChild(img);

      const textWrap = document.createElement('div');
      const nameEl = document.createElement('div');
      nameEl.textContent = item.name;
      nameEl.style.cssText = 'font-size:14px;color:#fde047;';
      const descEl = document.createElement('div');
      descEl.textContent = itemDescs[item.id] ?? '';
      descEl.style.cssText = 'font-size:12px;color:#cbd5e1;line-height:1.3;';
      textWrap.append(nameEl, descEl);

      card.append(iconWrap, textWrap);
      itemRow.appendChild(card);
    }
    panel.appendChild(itemRow);

    // 3. Active route bike roster (NO px/s!)
    const routeBikes = this.getRouteBikes(activeRoute);
    const regularCount = routeBikes.filter((b) => !b.isBoss).length;

    const bikeTitle = document.createElement('h4');
    bikeTitle.textContent = `本线电鸡图鉴（${regularCount} 种 + Boss）`;
    bikeTitle.style.cssText = 'font-size:17px;font-weight:400;color:#fca5a5;margin:0 0 8px 0;';
    panel.appendChild(bikeTitle);

    const bikeGrid = document.createElement('div');
    bikeGrid.style.cssText =
      'display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px;margin-bottom:16px;';

    for (const b of routeBikes) {
      const card = document.createElement('div');
      card.style.cssText = [
        'background:#0f172a',
        `border:1.5px solid ${b.isBoss ? '#f87171' : '#334155'}`,
        'border-radius:10px',
        'padding:8px 10px',
        'display:flex',
        'align-items:center',
        'gap:10px',
      ].join(';');

      const swatch = document.createElement('div');
      swatch.style.cssText = [
        'width:42px',
        'height:42px',
        'border-radius:8px',
        `background:${b.isBoss ? '#450a0a' : '#1e293b'}`,
        `border:1.5px solid ${b.color}`,
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'flex-shrink:0',
        'overflow:hidden',
      ].join(';');

      const img = document.createElement('img');
      img.src = `./assets/${b.sprite}.webp`;
      img.alt = b.name;
      img.style.cssText = 'width:38px;height:38px;object-fit:contain;';
      img.onerror = () => {
        if (b.fallbackSprite && !img.dataset.fallback) {
          img.dataset.fallback = '1';
          img.src = `./assets/${b.fallbackSprite}.webp`;
          return;
        }
        img.remove();
        swatch.style.background = b.color;
      };
      swatch.appendChild(img);

      const info = document.createElement('div');
      const nameEl = document.createElement('div');
      nameEl.textContent = b.name;
      nameEl.style.cssText = `font-size:14px;color:${b.isBoss ? '#fde047' : '#f8fafc'};`;
      const segLabel =
        b.firstSegment === 0 ? '暴雨/台风' : `第 ${b.firstSegment} 段登场`;
      const detailEl = document.createElement('div');
      detailEl.textContent = segLabel;
      detailEl.style.cssText = 'font-size:12px;color:#94a3b8;';
      info.append(nameEl, detailEl);

      card.append(swatch, info);
      bikeGrid.appendChild(card);
    }
    panel.appendChild(bikeGrid);

    // Footer close button
    const footer = document.createElement('div');
    footer.style.cssText = 'text-align:center;';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '知道了（Esc 关闭）';
    closeBtn.style.cssText = [
      'padding:9px 26px',
      'border:2px solid #0f172a',
      'border-radius:10px',
      'background:#facc15',
      'color:#0f172a',
      'font-size:16px',
      'font-weight:400',
      'cursor:pointer',
    ].join(';');
    closeBtn.addEventListener('click', closeModal);
    footer.appendChild(closeBtn);
    panel.appendChild(footer);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal();
    });

    howtoEscListener = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    };
    window.addEventListener('keydown', howtoEscListener);

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
  }

  private launchRouteWithProgress(targetContext: RunContext): void {
    enterMobileFullscreen(this);
    const targetRoute = getRouteById(targetContext.routeId);
    if (isRouteAssetsLoaded(this, targetRoute)) {
      this.scene.start('GameScene', targetContext);
      return;
    }

    this.isLoadingRoute = true;
    const { width, height } = this.scale;
    const overlay = this.add.container(0, 0).setDepth(200);
    const dim = this.add
      .rectangle(width / 2, height / 2, width, height, 0x0f172a, 0.78)
      .setInteractive();
    const box = this.add
      .rectangle(width / 2, height / 2, 420, 118, 0x1e293b, 0.98)
      .setStrokeStyle(2, 0x38bdf8);
    const label = addText(this, width / 2, height / 2 - 22, `正在加载「${targetRoute.name}」资源...`, {
      fontSize: '17px',
      color: '#f8fafc',
    }).setOrigin(0.5);
    const barW = 340;
    const barH = 14;
    const barX = width / 2 - barW / 2;
    const barY = height / 2 + 16;
    const barBg = this.add.rectangle(barX, barY, barW, barH, 0x334155).setOrigin(0, 0.5);
    const barFill = this.add
      .rectangle(barX, barY, 12, barH, 0x4ade80)
      .setOrigin(0, 0.5);
    const pctText = addText(this, width / 2, height / 2 + 40, '0%', {
      fontSize: '13px',
      color: '#94a3b8',
    }).setOrigin(0.5);

    overlay.add([dim, box, label, barBg, barFill, pctText]);

    void ensureRouteAssetsLoaded(this, targetRoute, (progress) => {
      if (!this.scene.isActive('TitleScene')) return;
      const clamped = Math.max(0, Math.min(1, progress));
      barFill.setDisplaySize(Math.max(12, barW * clamped), barH);
      pctText.setText(`${Math.round(clamped * 100)}%`);
    })
      .catch(() => {
        // Proceed with graceful greybox / silent fallback if optional asset load fails
      })
      .finally(() => {
        overlay.destroy();
        this.isLoadingRoute = false;
        if (this.scene.isActive('TitleScene')) {
          this.scene.start('GameScene', targetContext);
        }
      });
  }

  private openArchiveRoutesModal(todayDate: string): void {
    document.getElementById(ARCHIVE_OVERLAY_ID)?.remove();

    const histories = new Map(getPlayedRouteHistories(todayDate).map((h) => [h.routeId, h]));
    const todayRouteId = getDailyScheduleInfo(todayDate).route.id;

    const overlay = document.createElement('div');
    overlay.id = ARCHIVE_OVERLAY_ID;
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:10008',
      'background:rgba(15,23,42,0.88)',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'padding:20px',
      'font-family:inherit',
    ].join(';');

    const panel = document.createElement('div');
    panel.style.cssText = [
      'width:min(94vw,640px)',
      'max-height:84vh',
      'overflow-y:auto',
      'background:#1e293b',
      'border:2px solid #facc15',
      'border-radius:16px',
      'padding:22px 22px 18px',
      'color:#f8fafc',
      'box-shadow:0 18px 46px rgba(0,0,0,0.55)',
    ].join(';');

    const heading = document.createElement('h3');
    heading.textContent = '全部路线';
    heading.style.cssText = 'font-size:22px;font-weight:400;color:#fde047;margin:0 0 6px 0;';

    const sub = document.createElement('p');
    sub.textContent = '想玩哪条就玩哪条。这里的车流每局随机，不计入今日成绩和连续通勤。';
    sub.style.cssText = 'font-size:13px;line-height:1.5;color:#cbd5e1;margin:0 0 16px 0;';

    panel.append(heading, sub);

    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:12px;margin-bottom:16px;';

    for (const route of getReleasedRoutes(todayDate)) {
      const hist = histories.get(route.id);
      const dailyBests = loadBestRecordsForRoute(route.id).slice(0, 5);

      const card = document.createElement('div');
      card.style.cssText = [
        'background:#0f172a',
        'border:1.5px solid #475569',
        'border-radius:12px',
        'padding:14px 16px',
      ].join(';');

      const topRow = document.createElement('div');
      topRow.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:6px;';

      const titleWrap = document.createElement('div');
      const nameEl = document.createElement('span');
      nameEl.textContent = route.id === todayRouteId ? `${route.name}（今日）` : route.name;
      nameEl.style.cssText = 'font-size:18px;font-weight:400;color:#fde047;margin-right:10px;';

      const bossEl = document.createElement('span');
      bossEl.textContent = `Boss：${route.boss.name}`;
      bossEl.style.cssText = [
        'font-size:12px',
        'font-weight:400',
        'color:#fecaca',
        'background:#7f1d1d',
        'padding:2px 8px',
        'border-radius:999px',
      ].join(';');

      titleWrap.append(nameEl, bossEl);

      const replayBtn = document.createElement('button');
      replayBtn.textContent = '开始玩';
      replayBtn.style.cssText = [
        'padding:10px 22px',
        'min-height:42px',
        'border:none',
        'border-radius:8px',
        'background:#22c55e',
        'color:#052e16',
        'font-size:16px',
        'font-weight:400',
        'cursor:pointer',
      ].join(';');
      replayBtn.addEventListener('click', () => {
        overlay.remove();
        unlockAudioOnGesture(this);
        this.launchRouteWithProgress(createArchiveRunContext(route.id));
      });

      const linkBtn = document.createElement('button');
      linkBtn.textContent = '复制链接';
      linkBtn.style.cssText = [
        'padding:10px 14px',
        'min-height:42px',
        'border:1px solid #64748b',
        'border-radius:8px',
        'background:#334155',
        'color:#e2e8f0',
        'font-size:14px',
        'font-weight:400',
        'cursor:pointer',
      ].join(';');
      linkBtn.addEventListener('click', async () => {
        const url = buildRouteUrl(route.id);
        if (await copyTextWithFallback(url)) {
          linkBtn.textContent = '已复制';
          window.setTimeout(() => (linkBtn.textContent = '复制链接'), 1600);
        } else {
          showManualCopyOverlay(url);
        }
      });

      const buttons = document.createElement('div');
      buttons.style.cssText = 'display:flex;gap:8px;flex-shrink:0;';
      buttons.append(linkBtn, replayBtn);
      topRow.append(titleWrap, buttons);

      const segLine = document.createElement('div');
      segLine.textContent = route.segments.map((s) => s.shortName).join(' → ');
      segLine.style.cssText = 'font-size:12px;color:#94a3b8;margin-bottom:6px;';

      const metaLine = document.createElement('div');
      metaLine.textContent = hist
        ? `已玩 ${hist.playCount} 局 · 最近 ${hist.lastPlayedDate}`
        : getRouteGoalText(route);
      metaLine.style.cssText = 'font-size:12px;color:#cbd5e1;';

      card.append(topRow, segLine, metaLine);

      if (dailyBests.length > 0) {
        const recList = document.createElement('div');
        recList.style.cssText =
          'margin-top:8px;padding-top:8px;border-top:1px solid #1e293b;display:flex;flex-direction:column;gap:4px;';
        for (const rec of dailyBests) {
          const row = document.createElement('div');
          row.style.cssText =
            'display:flex;justify-content:space-between;gap:8px;font-size:12px;color:#86efac;';
          const dSpan = document.createElement('span');
          dSpan.textContent = `${rec.date ?? ''} 最佳`;
          dSpan.style.color = '#94a3b8';
          const sSpan = document.createElement('span');
          sSpan.textContent = formatBestSummary(rec);
          row.append(dSpan, sSpan);
          recList.appendChild(row);
        }
        card.appendChild(recList);
      }

      list.appendChild(card);
    }

    panel.appendChild(list);

    const footer = document.createElement('div');
    footer.style.cssText = 'text-align:center;';
    const closeBtn = document.createElement('button');
    closeBtn.textContent = '关闭';
    closeBtn.style.cssText = [
      'padding:9px 28px',
      'border:1px solid #64748b',
      'border-radius:8px',
      'background:#334155',
      'color:#f8fafc',
      'font-size:15px',
      'font-weight:400',
      'cursor:pointer',
    ].join(';');
    closeBtn.addEventListener('click', () => overlay.remove());
    footer.appendChild(closeBtn);
    panel.appendChild(footer);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
  }

  private createDevDateToolbar(effectiveDate: string): void {
    if (!import.meta.env.DEV) return;
    const override = getDevDateOverride();
    const isOverridden = Boolean(override);
    const barY = 26;

    const makeSmallBtn = (
      x: number,
      w: number,
      label: string,
      fill: number,
      hoverFill: number,
      textColor: string,
      onClick: () => void,
    ) => {
      const rect = this.add
        .rectangle(x, barY, w, 26, fill, 0.96)
        .setStrokeStyle(1, isOverridden ? 0xfbbf24 : 0x38bdf8)
        .setInteractive({ useHandCursor: true });
      addText(this, x, barY, label, {
        fontSize: '12px',
        color: textColor,
      }).setOrigin(0.5);
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => rect.setFillStyle(hoverFill));
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => rect.setFillStyle(fill));
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, onClick);
    };

    const labelText = isOverridden
      ? `[DEV] 模拟 ${effectiveDate}`
      : `[DEV] 今日 ${effectiveDate}`;
    const labelW = isOverridden ? 176 : 168;

    this.add
      .rectangle(16 + labelW / 2, barY, labelW, 26, isOverridden ? 0x78350f : 0x0c4a6e, 0.94)
      .setStrokeStyle(1.5, isOverridden ? 0xfbbf24 : 0x38bdf8);
    addText(this, 16 + labelW / 2, barY, labelText, {
      fontSize: '12px',
      color: isOverridden ? '#fef08a' : '#bae6fd',
    }).setOrigin(0.5);

    let cursorX = 16 + labelW + 6;
    makeSmallBtn(cursorX + 15, 30, '◀', 0x1e293b, 0x334155, '#e2e8f0', () => {
      setDevDateOverride(shiftDateString(effectiveDate, -1));
      this.scene.restart();
    });
    cursorX += 34;

    makeSmallBtn(cursorX + 15, 30, '▶', 0x1e293b, 0x334155, '#e2e8f0', () => {
      setDevDateOverride(shiftDateString(effectiveDate, 1));
      this.scene.restart();
    });
    cursorX += 34;

    makeSmallBtn(cursorX + 30, 60, '改日期', 0x1e293b, 0x334155, '#38bdf8', () => {
      this.openDevDateModal(effectiveDate);
    });
    cursorX += 64;

    if (isOverridden) {
      makeSmallBtn(cursorX + 26, 52, '恢复', 0x7f1d1d, 0x991b1b, '#fecaca', () => {
        clearDevDateOverride();
        this.scene.restart();
      });
    }
  }

  private openDevDateModal(currentDate: string): void {
    if (!import.meta.env.DEV) return;
    document.getElementById(DEV_DATE_OVERLAY_ID)?.remove();

    const overlay = document.createElement('div');
    overlay.id = DEV_DATE_OVERLAY_ID;
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:10012',
      'background:rgba(15,23,42,0.85)',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'padding:20px',
      'font-family:inherit',
    ].join(';');

    const box = document.createElement('div');
    box.style.cssText = [
      'width:min(92vw,380px)',
      'background:#1e293b',
      'border:2px solid #38bdf8',
      'border-radius:14px',
      'padding:20px',
      'color:#f8fafc',
      'box-shadow:0 16px 40px rgba(0,0,0,0.55)',
    ].join(';');

    const title = document.createElement('h3');
    title.textContent = '[DEV] 切换模拟日期（北京时间）';
    title.style.cssText = 'font-size:17px;font-weight:400;color:#38bdf8;margin:0 0 8px 0;';

    const info = document.createElement('p');
    info.textContent = `真实北京时间今天：${getRealBeijingDateString()}（仅开发模式可用）`;
    info.style.cssText = 'font-size:12px;color:#94a3b8;margin:0 0 14px 0;';

    const input = document.createElement('input');
    input.type = 'date';
    input.value = currentDate;
    input.style.cssText = [
      'width:100%',
      'padding:10px 12px',
      'border-radius:8px',
      'border:1.5px solid #475569',
      'background:#0f172a',
      'color:#f8fafc',
      'font-size:15px',
      'margin-bottom:14px',
    ].join(';');

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;';

    const makeBtn = (text: string, bg: string, fg: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.style.cssText = [
        'padding:8px 14px',
        'border:none',
        'border-radius:8px',
        `background:${bg}`,
        `color:${fg}`,
        'font-size:13px',
        'font-weight:400',
        'cursor:pointer',
      ].join(';');
      b.addEventListener('click', onClick);
      return b;
    };

    const resetBtn = makeBtn('恢复真实今天', '#7f1d1d', '#fecaca', () => {
      clearDevDateOverride();
      overlay.remove();
      this.scene.restart();
    });
    const cancelBtn = makeBtn('取消', '#334155', '#e2e8f0', () => overlay.remove());
    const applyBtn = makeBtn('应用日期', '#22c55e', '#052e16', () => {
      if (setDevDateOverride(input.value)) {
        overlay.remove();
        this.scene.restart();
      }
    });

    btnRow.append(resetBtn, cancelBtn, applyBtn);
    box.append(title, info, input, btnRow);
    overlay.appendChild(box);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
  }
}
