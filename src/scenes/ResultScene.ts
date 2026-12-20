import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import type { RunContext, RunResult, TitleEntry, TuningConfig } from '../types';
import { formatGameClock } from '../types';
import { attachMuteToggleUI, unlockAudioOnGesture } from '../systems/AssetManager';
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
import { formatResultRoast, getTotalItemsCollected, resolveTitleForRun } from '../systems/TitleManager';
import { generateShareCardDataUrl, openShareVariantPicker } from '../systems/ShareCard';

const tuning = rawTuning as TuningConfig;

function hasOpenResultOverlay(): boolean {
  return Boolean(
    document.getElementById('hdd-variant-picker') ||
      document.getElementById('hdd-share-overlay') ||
      document.getElementById('hdd-copy-overlay'),
  );
}

export class ResultScene extends Phaser.Scene {
  private result!: RunResult;
  private earnedTitle!: TitleEntry;
  private roastText = '';
  private toastText?: Phaser.GameObjects.Text;
  private toastTimer?: Phaser.Time.TimerEvent;
  private cachedCardDataUrl: string | null = null;

  constructor() {
    super('ResultScene');
  }

  public init(data: RunResult): void {
    this.result = data;
    this.cachedCardDataUrl = null;
  }

  public create(): void {
    const { width, height } = this.scale;
    this.cameras.main.setBackgroundColor(tuning.display.backgroundColor);
    attachMuteToggleUI(this, width - 82, 30);

    const route = getRouteById(this.result.routeId);
    const meta = getRouteEndingMeta(route, this.result.ending, linesConfig.endings);
    const isArchive = this.result.mode === 'archive';
    this.earnedTitle = resolveTitleForRun(this.result);
    this.roastText = formatResultRoast(this.result);
    const commuteStreak = recordDailyCommuteComplete(
      this.result.date,
      this.result.routeId,
      this.result.mode,
      this.result.startedDate,
    );
    this.result = { ...this.result, commuteStreak };
    const { best, isNewBest } = saveBestIfImprovedFor(this.result, this.earnedTitle.title);

    // 1. Ending Header + Route/Date Tag
    this.add
      .text(width / 2, 44, meta.title, {
        fontSize: '42px',
        fontStyle: 'bold',
        color: meta.color,
      })
      .setOrigin(0.5);

    const streakTag = ` · 🔥 连续通勤 ${commuteStreak} 天`;
    const routeTagText = isArchive
      ? `往期重玩 · ${this.result.routeName}（车流随机 · 不计入当天成绩）${streakTag}`
      : this.result.isChallenge
        ? `⚔ 朋友挑战 · ${this.result.date} · ${this.result.routeName}${streakTag}`
        : `${this.result.date} · ${this.result.routeName}${streakTag}`;
    this.add
      .text(width / 2, 82, routeTagText, {
        fontSize: '15px',
        fontStyle: 'bold',
        color: isArchive ? '#fdba74' : '#93c5fd',
      })
      .setOrigin(0.5);

    // Earned title badge (称号)
    const titleStr = `称号：${this.earnedTitle.title}`;
    const titlePill = this.add
      .rectangle(width / 2, 120, Math.max(320, titleStr.length * 26 + 56), 40, 0xfde047)
      .setStrokeStyle(3, 0x0f172a);
    this.add
      .text(width / 2, 120, titleStr, {
        fontSize: '22px',
        fontStyle: 'bold',
        color: '#0f172a',
      })
      .setOrigin(0.5);
    void titlePill;

    this.add
      .text(width / 2, 155, this.earnedTitle.subtitle, {
        fontSize: '14px',
        color: '#cbd5e1',
      })
      .setOrigin(0.5);

    // 2. Main Stats Card (left) + Live Share Card Thumbnail (right)
    const cardW = 860;
    const cardH = 294;
    const cardY = 330;
    const cardLeft = width / 2 - cardW / 2;

    this.add
      .rectangle(width / 2, cardY, cardW, cardH, 0x1e293b, 0.95)
      .setStrokeStyle(2, 0x475569);

    const segName =
      route.segments.find((s) => s.id === this.result.reachedSegment)?.name ??
      `第 ${this.result.reachedSegment} 段`;
    const eventName = this.result.triggeredEvent
      ? linesConfig.events[this.result.triggeredEvent].title.replace('随机事件：', '')
      : '无';
    const hitDetail =
      this.result.helmetBlocks > 0
        ? `${this.result.hitsTaken} 次（头盔挡下 ${this.result.helmetBlocks} 次）`
        : `${this.result.hitsTaken} 次（剩余 ${this.result.heartsLeft} 颗心）`;
    const itemTotal = getTotalItemsCollected(this.result);
    const itemDetail =
      itemTotal === 0
        ? '0 个（空腹）'
        : `肠粉${this.result.itemsCollected.changfen} · 奶茶${this.result.itemsCollected.milktea} · 头盔${this.result.itemsCollected.helmet}`;

    const bossDetail = this.result.bossEncountered
      ? `躲过 ${this.result.bossMovesDodged}/${this.result.bossMovesTotal} 招`
      : '未遭遇';

    const rows: Array<[string, string]> = [
      [
        '用时',
        `${this.result.elapsedRealSec.toFixed(1)} 秒（${formatGameClock(this.result.finalGameSeconds)}）`,
      ],
      ['被撞次数', hitDetail],
      ['擦肩而过', `${this.result.nearMissCount} 次（+${this.result.score} 分）`],
      ['捡到的早餐', itemDetail],
      ['路段 / 事件', `${segName} · ${eventName}`],
      ['Boss', bossDetail],
    ];

    const statsLeft = cardLeft + 34;
    const statsRight = cardLeft + 590;

    rows.forEach(([label, value], idx) => {
      const y = cardY - cardH / 2 + 18 + idx * 35;
      this.add.text(statsLeft, y, label, {
        fontSize: '15px',
        color: '#94a3b8',
      });
      this.add
        .text(statsRight, y, value, {
          fontSize: '16px',
          fontStyle: 'bold',
          color: '#f8fafc',
        })
        .setOrigin(1, 0);
    });

    // Divider above local best row
    this.add.rectangle(
      (statsLeft + statsRight) / 2,
      cardY + cardH / 2 - 58,
      statsRight - statsLeft,
      1.5,
      0x334155,
    );

    const bestLabel = isArchive
      ? '往期重玩（不计当天成绩）'
      : isNewBest
        ? `当日最佳（新纪录!）`
        : `当日最佳（${this.result.date}）`;
    const bestValueText = isArchive
      ? best
        ? `当日最佳：${formatBestSummary(best)}`
        : '当天尚无每日成绩'
      : best
        ? formatBestSummary(best)
        : '—';
    this.add.text(statsLeft, cardY + cardH / 2 - 44, bestLabel, {
      fontSize: '14px',
      fontStyle: 'bold',
      color: isArchive ? '#fdba74' : isNewBest ? '#4ade80' : '#facc15',
    });
    this.add
      .text(statsRight, cardY + cardH / 2 - 44, bestValueText, {
        fontSize: '13px',
        fontStyle: 'bold',
        color: isArchive ? '#cbd5e1' : isNewBest ? '#bbf7d0' : '#fde047',
      })
      .setOrigin(1, 0);

    // Divider between stats and share card preview
    const previewCenterX = cardLeft + cardW - 124;
    this.add.rectangle(cardLeft + 616, cardY, 1.5, cardH - 36, 0x334155);

    const previewFrame = this.add
      .rectangle(previewCenterX, cardY - 6, 174, 232, 0xfaf4e6, 1)
      .setStrokeStyle(2, 0xfde047)
      .setInteractive({ useHandCursor: true });
    this.add
      .text(previewCenterX, cardY + 125, '点击放大/保存分享卡', {
        fontSize: '12px',
        color: '#94a3b8',
      })
      .setOrigin(0.5);
    const previewLoading = this.add
      .text(previewCenterX, cardY - 6, '生成分享卡中...', {
        fontSize: '12px',
        color: '#475569',
      })
      .setOrigin(0.5);

    const handleSaveCard = () => {
      openShareVariantPicker(this, this.result, this.earnedTitle, this.roastText);
    };
    previewFrame.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => {
      handleSaveCard();
    });

    // Generate preview thumbnail asynchronously (defaults to WeChat edition)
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
          this.add
            .image(previewCenterX, cardY - 6, texKey)
            .setDisplaySize(172, 229)
            .setInteractive({ useHandCursor: true })
            .on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, () => {
              handleSaveCard();
            });
        };
        img.src = dataUrl;
      })
      .catch(() => {
        if (this.scene.isActive('ResultScene')) {
          previewLoading.setText('点击下方保存');
        }
      });

    // 3. Satire roast quote
    this.add
      .text(width / 2, 504, `“${this.roastText}”`, {
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#fde047',
        align: 'center',
        wordWrap: { width: 920 },
      })
      .setOrigin(0.5);

    // Feedback toast (copy success / error)
    this.toastText = this.add
      .text(width / 2, 540, '', {
        fontSize: '14px',
        fontStyle: 'bold',
        color: '#4ade80',
      })
      .setOrigin(0.5);

    // 4. Action Buttons Row
    const btnY = 594;
    const makeBtn = (
      x: number,
      w: number,
      label: string,
      fill: number,
      hoverFill: number,
      stroke: number,
      textColor: string,
      onClick: () => void,
    ) => {
      const rect = this.add
        .rectangle(x, btnY, w, 50, fill)
        .setStrokeStyle(2, stroke)
        .setInteractive({ useHandCursor: true });
      this.add
        .text(x, btnY, label, {
          fontSize: '17px',
          fontStyle: 'bold',
          color: textColor,
        })
        .setOrigin(0.5);
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => rect.setFillStyle(hoverFill));
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => rect.setFillStyle(fill));
      rect.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, onClick);
      return rect;
    };

    const handleCopyLink = async () => {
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
      this.scene.start('GameScene', nextContext);
    };
    const goTitle = () => {
      if (hasOpenResultOverlay()) return;
      this.scene.start('TitleScene');
    };

    makeBtn(width / 2 - 368, 174, '保存图片', 0xfacc15, 0xfde047, 0xfef9c3, '#1e293b', () => {
      handleSaveCard();
    });
    makeBtn(width / 2 - 178, 174, '复制链接', 0x0ea5e9, 0x38bdf8, 0xbae6fd, '#082f49', () => {
      void handleCopyLink();
    });
    makeBtn(width / 2 + 12, 174, '关注作者', 0xf43f5e, 0xfb7185, 0xfecdd3, '#ffffff', handleFollowAuthor);
    makeBtn(width / 2 + 202, 174, '再来一局 (R)', 0x22c55e, 0x4ade80, 0x86efac, '#052e16', restartGame);
    makeBtn(width / 2 + 382, 152, '返回标题', 0x334155, 0x475569, 0x64748b, '#f8fafc', goTitle);

    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'R', restartGame);
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', restartGame);
    this.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', restartGame);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'R', restartGame);
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', restartGame);
      this.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', restartGame);
    });

    // 5. Safety footer
    this.add
      .text(width / 2, height - 30, getSafetyFooter(), {
        fontSize: '14px',
        color: '#64748b',
      })
      .setOrigin(0.5);

    // Reference cachedCardDataUrl cleanly so no unused property lint
    void this.cachedCardDataUrl;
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
