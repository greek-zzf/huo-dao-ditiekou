import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import rawBikes from '../config/bikes.json';
import type { BikeConfig, RouteConfig, RunContext, TuningConfig } from '../types';
import { formatGameClock, hexToNumber } from '../types';
import { attachMuteToggleUI, unlockAudioOnGesture } from '../systems/AssetManager';
import {
  clearChallengeParamsFromUrl,
  formatBestSummary,
  formatChallengeMessage,
  loadBestRecordFor,
  loadBestRecordsForRoute,
  parseChallengeFromUrl,
  setWeChatBannerVisible,
} from '../systems/ChallengeManager';
import {
  clearDevDateOverride,
  createArchiveRunContext,
  createRunContext,
  createTodayDailyContext,
  getDevDateOverride,
  getEffectiveBeijingDateString,
  getPlayedRouteHistories,
  getRealBeijingDateString,
  getRouteById,
  setDevDateOverride,
  shiftDateString,
} from '../systems/DailyRouteManager';
import { getLoadingTip, linesConfig } from '../systems/LineManager';

const tuning = rawTuning as TuningConfig;
const bikes = rawBikes as BikeConfig[];

const ARCHIVE_OVERLAY_ID = 'hdd-archive-overlay';
const DEV_DATE_OVERLAY_ID = 'hdd-dev-date-overlay';

function hasOpenTitleModal(): boolean {
  return Boolean(
    document.getElementById(ARCHIVE_OVERLAY_ID) ||
      document.getElementById(DEV_DATE_OVERLAY_ID),
  );
}

function closeAllTitleModals(): void {
  document.getElementById(ARCHIVE_OVERLAY_ID)?.remove();
  document.getElementById(DEV_DATE_OVERLAY_ID)?.remove();
}

export class TitleScene extends Phaser.Scene {
  constructor() {
    super('TitleScene');
  }

  public create(): void {
    closeAllTitleModals();
    setWeChatBannerVisible(true);
    const { width, height } = this.scale;
    this.cameras.main.setBackgroundColor(tuning.display.backgroundColor);
    attachMuteToggleUI(this, width - 82, 30);

    const todayDate = getEffectiveBeijingDateString();
    const challenge = parseChallengeFromUrl();
    const activeContext: RunContext = challenge
      ? createRunContext({
          date: challenge.date,
          routeId: challenge.routeId,
          mode: 'daily',
          isChallenge: true,
        })
      : createTodayDailyContext();
    const activeRoute: RouteConfig = getRouteById(activeContext.routeId);
    const activeBest = loadBestRecordFor(activeContext.date, activeContext.routeId);
    const playedHistories = getPlayedRouteHistories();

    // DEV-only date override toolbar (completely stripped from production build)
    if (import.meta.env.DEV) {
      this.createDevDateToolbar(todayDate);
    }

    // 1. Title header
    this.add
      .text(width / 2, 38, linesConfig.ui.gameTitle, {
        fontSize: '44px',
        fontStyle: 'bold',
        color: '#f8fafc',
      })
      .setOrigin(0.5);

    const startClock = formatGameClock(
      tuning.clock.startHour * 3600 + tuning.clock.startMinute * 60,
    ).slice(0, 5);
    const endClock = formatGameClock(
      tuning.clock.endHour * 3600 + tuning.clock.endMinute * 60,
    ).slice(0, 5);

    this.add
      .text(
        width / 2,
        70,
        `${activeRoute.subtitle}（${startClock} → ${endClock} · 每日北京时间 0 点刷新 · 同日车流与事件固定）`,
        {
          fontSize: '14px',
          color: '#94a3b8',
        },
      )
      .setOrigin(0.5);

    // 2. Daily Route + Date + Today's Boss summary strip
    const stripW = 1040;
    const stripH = 50;
    const stripY = 108;
    const stripLeft = width / 2 - stripW / 2;

    this.add
      .rectangle(width / 2, stripY, stripW, stripH, 0x1e293b, 0.96)
      .setStrokeStyle(2, challenge ? 0xfacc15 : 0x38bdf8);

    const modeBadgeText = challenge ? '挑战路线' : '今日路线';
    const modeBadgeColor = challenge ? 0x854d0e : 0x0369a1;
    const modeBadgeStroke = challenge ? 0xfde047 : 0x7dd3fc;
    this.add
      .rectangle(stripLeft + 54, stripY, 84, 28, modeBadgeColor, 1)
      .setStrokeStyle(1.5, modeBadgeStroke);
    this.add
      .text(stripLeft + 54, stripY, modeBadgeText, {
        fontSize: '13px',
        fontStyle: 'bold',
        color: '#ffffff',
      })
      .setOrigin(0.5);

    const routeNameObj = this.add
      .text(stripLeft + 108, stripY, activeRoute.name, {
        fontSize: '22px',
        fontStyle: 'bold',
        color: '#fde047',
      })
      .setOrigin(0, 0.5);

    const dateX = routeNameObj.x + routeNameObj.width + 18;
    const dateLabel = `日期 ${activeContext.date}`;
    const dateTextObj = this.add
      .text(0, stripY, dateLabel, {
        fontSize: '14px',
        fontStyle: 'bold',
        color: '#e2e8f0',
      })
      .setOrigin(0.5);
    const datePillW = Math.max(138, Math.ceil(dateTextObj.width) + 24);
    const dateCenterX = dateX + datePillW / 2;
    this.add
      .rectangle(dateCenterX, stripY, datePillW, 28, 0x0f172a, 0.95)
      .setStrokeStyle(1.5, 0x64748b);
    dateTextObj.setX(dateCenterX).setDepth(1);

    const bossX = dateX + datePillW + 14;
    const bossPrefix = challenge && challenge.date !== todayDate ? '当日 Boss' : '今日 Boss';
    const bossLabel = `${bossPrefix}：${activeRoute.boss.name}`;
    const bossTextObj = this.add
      .text(0, stripY, bossLabel, {
        fontSize: '14px',
        fontStyle: 'bold',
        color: '#fef08a',
      })
      .setOrigin(0.5);
    const bossPillW = Math.max(150, Math.ceil(bossTextObj.width) + 24);
    const bossCenterX = bossX + bossPillW / 2;
    this.add
      .rectangle(bossCenterX, stripY, bossPillW, 28, 0x7f1d1d, 0.96)
      .setStrokeStyle(1.5, 0xf87171);
    bossTextObj.setX(bossCenterX).setDepth(1);

    // Right side of strip: Best record for this (date + route)
    const bestRightX = stripLeft + stripW - 18;
    if (activeBest) {
      this.add
        .text(bestRightX, stripY, `本机最佳：${formatBestSummary(activeBest)}`, {
          fontSize: '13px',
          fontStyle: 'bold',
          color: '#86efac',
        })
        .setOrigin(1, 0.5);
    } else {
      this.add
        .text(bestRightX, stripY, '当天尚无打卡记录', {
          fontSize: '13px',
          color: '#94a3b8',
        })
        .setOrigin(1, 0.5);
    }

    // 3. Optional Friend Challenge banner
    if (challenge) {
      const challengeY = 152;
      this.add
        .rectangle(width / 2, challengeY, stripW, 34, 0x713f12, 0.95)
        .setStrokeStyle(2, 0xfde047);

      const msgText = this.add
        .text(stripLeft + 18, challengeY, `⚔ 朋友挑战：${formatChallengeMessage(challenge)}`, {
          fontSize: '14px',
          fontStyle: 'bold',
          color: '#fef08a',
        })
        .setOrigin(0, 0.5);
      const maxMsgW = stripW - 170;
      if (msgText.width > maxMsgW) {
        msgText.setFontSize('12px');
      }

      const switchBtnX = stripLeft + stripW - 72;
      const switchBg = this.add
        .rectangle(switchBtnX, challengeY, 122, 24, 0x1e293b, 0.95)
        .setStrokeStyle(1.5, 0xfde047)
        .setInteractive({ useHandCursor: true });
      this.add
        .text(switchBtnX, challengeY, '切回今日路线', {
          fontSize: '12px',
          fontStyle: 'bold',
          color: '#fef08a',
        })
        .setOrigin(0.5);
      switchBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () =>
        switchBg.setFillStyle(0x334155),
      );
      switchBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () =>
        switchBg.setFillStyle(0x1e293b),
      );
      switchBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => {
        clearChallengeParamsFromUrl();
        this.scene.restart();
      });
    }

    // 4. 5-segment route preview strip (driven by activeRoute.segments)
    const segments = activeRoute.segments;
    const routeY = challenge ? 190 : 158;
    const chipW = 196;
    const gap = 16;
    const totalW = segments.length * chipW + (segments.length - 1) * gap;
    const startX = width / 2 - totalW / 2 + chipW / 2;

    segments.forEach((seg, idx) => {
      const cx = startX + idx * (chipW + gap);
      this.add
        .rectangle(cx, routeY, chipW, 34, 0x1e293b, 0.95)
        .setStrokeStyle(1.5, hexToNumber(seg.accentColor));
      this.add
        .text(cx, routeY, `${seg.name} (~${seg.targetDurationSec}s)`, {
          fontSize: '13px',
          fontStyle: 'bold',
          color: '#e2e8f0',
        })
        .setOrigin(0.5);
      if (idx < segments.length - 1) {
        this.add
          .text(cx + chipW / 2 + gap / 2, routeY, '→', {
            fontSize: '15px',
            color: '#64748b',
          })
          .setOrigin(0.5);
      }
    });

    // 5. Main info panel: Left = Controls & Items, Right = 9 Bikes + Boss roster
    const panelW = 1040;
    const panelH = challenge ? 286 : 306;
    const panelX = width / 2;
    const panelY = challenge ? 360 : 340;

    this.add
      .rectangle(panelX, panelY, panelW, panelH, 0x1e293b, 0.92)
      .setStrokeStyle(2, 0x475569);

    const leftX = panelX - panelW / 2 + 36;
    const topY = panelY - panelH / 2 + 18;
    const rowStep = challenge ? 27 : 29;

    // Controls
    this.add.text(leftX, topY, '操作与道具', {
      fontSize: '18px',
      fontStyle: 'bold',
      color: '#f8fafc',
    });

    const controls: Array<[string, string]> = [
      ['WASD / 方向键', '八方向移动（手机左半屏拖动）'],
      ['Shift', '冲刺（耗体力，松开回复）'],
      ['空格', `喊话“${tuning.shout.label}”减速附近电鸡`],
      ['R / H / M', '重开 / 碰撞框调试 / 静音开关'],
    ];
    controls.forEach(([key, desc], idx) => {
      const rowY = topY + 32 + idx * rowStep;
      this.add.text(leftX, rowY, key, {
        fontSize: '14px',
        fontStyle: 'bold',
        color: '#fde047',
      });
      this.add.text(leftX + 124, rowY, desc, {
        fontSize: '14px',
        color: '#cbd5e1',
      });
    });

    // Pickups summary
    const itemsY = topY + 32 + controls.length * rowStep + 14;
    this.add.text(leftX, itemsY, '路上随机道具', {
      fontSize: '16px',
      fontStyle: 'bold',
      color: '#86efac',
    });
    const itemList = Object.values(tuning.items.specs);
    const itemDescs: Record<string, string> = {
      changfen: '回 1 颗心',
      milktea: `体力回满 + ${tuning.items.milkteaFreeSprintSec}秒无限冲刺`,
      helmet: '挡住一次撞击',
    };
    itemList.forEach((item, idx) => {
      const ry = itemsY + 26 + idx * (challenge ? 26 : 28);
      this.add
        .circle(leftX + 10, ry + 8, 9, hexToNumber(item.color))
        .setStrokeStyle(1.5, 0x0f172a);
      this.add.text(leftX + 28, ry, `${item.name}：${itemDescs[item.id] ?? ''}`, {
        fontSize: '14px',
        color: '#e2e8f0',
      });
    });

    // Divider
    this.add.rectangle(panelX - 60, panelY, 1.5, panelH - 32, 0x334155);

    // Right column: All 9 bikes + Boss
    const rightX = panelX - 30;
    this.add.text(rightX, topY, '电鸡图鉴（9 种 + Boss）', {
      fontSize: '18px',
      fontStyle: 'bold',
      color: '#f8fafc',
    });

    const colW = 258;
    const bikeRowStep = challenge ? 44 : 47;
    bikes.forEach((b, idx) => {
      const col = idx < 5 ? 0 : 1;
      const row = idx % 5;
      const rx = rightX + col * colW;
      const ry = topY + 38 + row * bikeRowStep;

      this.add
        .rectangle(rx + 12, ry + 10, 22, 22, hexToNumber(b.color))
        .setStrokeStyle(1.5, 0x0f172a);
      this.add.text(rx + 32, ry - 2, b.name, {
        fontSize: '14px',
        fontStyle: 'bold',
        color: '#f8fafc',
      });
      const segLabel =
        b.firstSegment === 0 ? '暴雨事件' : `第 ${b.firstSegment} 段登场`;
      this.add.text(rx + 32, ry + 16, `${segLabel} · ${b.speed} px/s`, {
        fontSize: '12px',
        color: '#94a3b8',
      });
    });

    // 6. Action Buttons Row: Start Daily / Challenge + Past Routes (往期路线)
    const btnY = 584;
    const startBtnW = 350;
    const archiveBtnW = 220;
    const btnGap = 24;
    const groupW = startBtnW + btnGap + archiveBtnW;
    const startBtnX = width / 2 - groupW / 2 + startBtnW / 2;
    const archiveBtnX = width / 2 + groupW / 2 - archiveBtnW / 2;

    const btnBg = this.add
      .rectangle(startBtnX, btnY, startBtnW, 56, 0x22c55e)
      .setStrokeStyle(2, 0x86efac)
      .setInteractive({ useHandCursor: true });

    const startLabel = challenge
      ? '接受挑战开跑  (Space / Enter)'
      : '开始今日通勤  (Space / Enter)';
    this.add
      .text(startBtnX, btnY, startLabel, {
        fontSize: '19px',
        fontStyle: 'bold',
        color: '#052e16',
      })
      .setOrigin(0.5);

    const startGame = () => {
      if (hasOpenTitleModal()) return;
      unlockAudioOnGesture(this);
      this.scene.start('GameScene', activeContext);
    };

    btnBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => {
      btnBg.setFillStyle(0x4ade80);
    });
    btnBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => {
      btnBg.setFillStyle(0x22c55e);
    });
    btnBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, startGame);

    // Past Routes button
    const archiveBg = this.add
      .rectangle(archiveBtnX, btnY, archiveBtnW, 56, 0x334155)
      .setStrokeStyle(2, playedHistories.length > 0 ? 0xfacc15 : 0x64748b)
      .setInteractive({ useHandCursor: true });
    this.add
      .text(
        archiveBtnX,
        btnY,
        playedHistories.length > 0
          ? `往期路线 (${playedHistories.length})`
          : '往期路线',
        {
          fontSize: '18px',
          fontStyle: 'bold',
          color: playedHistories.length > 0 ? '#fde047' : '#cbd5e1',
        },
      )
      .setOrigin(0.5);

    archiveBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => {
      archiveBg.setFillStyle(0x475569);
    });
    archiveBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => {
      archiveBg.setFillStyle(0x334155);
    });
    archiveBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => {
      unlockAudioOnGesture(this);
      this.openArchiveRoutesModal();
    });

    const onKeyStart = () => startGame();
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', onKeyStart);
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', onKeyStart);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', onKeyStart);
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', onKeyStart);
      closeAllTitleModals();
      setWeChatBannerVisible(false);
    });

    // 7. Loading tip from lines.json right before starting
    this.add
      .text(width / 2, height - 36, getLoadingTip(), {
        fontSize: '16px',
        fontStyle: 'bold',
        color: '#fde047',
      })
      .setOrigin(0.5);
  }

  private openArchiveRoutesModal(): void {
    document.getElementById(ARCHIVE_OVERLAY_ID)?.remove();

    const histories = getPlayedRouteHistories();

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
    heading.textContent = '往期路线';
    heading.style.cssText = 'font-size:20px;font-weight:800;color:#fde047;margin:0 0 6px 0;';

    const sub = document.createElement('p');
    sub.textContent =
      '玩过的路线会收录在这里，随时可以重玩练习。重玩时车流与随机事件重新随机，不计入当天成绩。';
    sub.style.cssText = 'font-size:13px;line-height:1.5;color:#cbd5e1;margin:0 0 16px 0;';

    panel.append(heading, sub);

    if (histories.length === 0) {
      const empty = document.createElement('div');
      empty.textContent =
        '还没有玩过的路线。先开始一局“今日通勤”，玩过的路线就会出现在这里！';
      empty.style.cssText = [
        'padding:22px 16px',
        'border-radius:12px',
        'background:#0f172a',
        'border:1px dashed #475569',
        'color:#94a3b8',
        'font-size:14px',
        'text-align:center',
        'margin-bottom:16px',
      ].join(';');
      panel.appendChild(empty);
    } else {
      const list = document.createElement('div');
      list.style.cssText = 'display:flex;flex-direction:column;gap:12px;margin-bottom:16px;';

      for (const hist of histories) {
        const route = getRouteById(hist.routeId);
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
        nameEl.textContent = route.name;
        nameEl.style.cssText = 'font-size:17px;font-weight:800;color:#fde047;margin-right:10px;';

        const bossEl = document.createElement('span');
        bossEl.textContent = `Boss：${route.boss.name}`;
        bossEl.style.cssText = [
          'font-size:12px',
          'font-weight:700',
          'color:#fecaca',
          'background:#7f1d1d',
          'padding:2px 8px',
          'border-radius:999px',
        ].join(';');

        titleWrap.append(nameEl, bossEl);

        const replayBtn = document.createElement('button');
        replayBtn.textContent = '随机重玩（不计成绩）';
        replayBtn.style.cssText = [
          'padding:8px 14px',
          'border:none',
          'border-radius:8px',
          'background:#22c55e',
          'color:#052e16',
          'font-size:13px',
          'font-weight:800',
          'cursor:pointer',
          'flex-shrink:0',
        ].join(';');
        replayBtn.addEventListener('click', () => {
          overlay.remove();
          unlockAudioOnGesture(this);
          this.scene.start('GameScene', createArchiveRunContext(route.id));
        });

        topRow.append(titleWrap, replayBtn);

        const segLine = document.createElement('div');
        segLine.textContent = route.segments.map((s) => s.shortName).join(' → ');
        segLine.style.cssText = 'font-size:12px;color:#94a3b8;margin-bottom:6px;';

        const metaLine = document.createElement('div');
        metaLine.textContent = `最近游玩：${hist.lastPlayedDate} · 已玩 ${hist.playedDates.length} 天（${hist.playCount} 局）`;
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
    }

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
      'font-size:14px',
      'font-weight:700',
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
    const barY = 28;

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
      this.add
        .text(x, barY, label, {
          fontSize: '12px',
          fontStyle: 'bold',
          color: textColor,
        })
        .setOrigin(0.5);
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => rect.setFillStyle(hoverFill));
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => rect.setFillStyle(fill));
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, onClick);
    };

    const labelText = isOverridden
      ? `[DEV] 模拟 ${effectiveDate}`
      : `[DEV] 今日 ${effectiveDate}`;
    const labelW = isOverridden ? 168 : 162;

    this.add
      .rectangle(16 + labelW / 2, barY, labelW, 26, isOverridden ? 0x78350f : 0x0c4a6e, 0.94)
      .setStrokeStyle(1.5, isOverridden ? 0xfbbf24 : 0x38bdf8);
    this.add
      .text(16 + labelW / 2, barY, labelText, {
        fontSize: '12px',
        fontStyle: 'bold',
        color: isOverridden ? '#fef08a' : '#bae6fd',
      })
      .setOrigin(0.5);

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
    title.style.cssText = 'font-size:16px;font-weight:800;color:#38bdf8;margin:0 0 8px 0;';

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
        'font-weight:700',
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
