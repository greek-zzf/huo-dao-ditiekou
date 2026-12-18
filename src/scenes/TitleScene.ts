import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import rawBikes from '../config/bikes.json';
import rawSegments from '../config/segments.json';
import type { BikeConfig, SegmentConfig, TuningConfig } from '../types';
import { formatGameClock, hexToNumber } from '../types';
import { getLoadingTip, linesConfig } from '../systems/LineManager';

const tuning = rawTuning as TuningConfig;
const bikes = rawBikes as BikeConfig[];
const segments = rawSegments as SegmentConfig[];

export class TitleScene extends Phaser.Scene {
  constructor() {
    super('TitleScene');
  }

  public create(): void {
    const { width, height } = this.scale;
    this.cameras.main.setBackgroundColor(tuning.display.backgroundColor);

    // Title header
    this.add
      .text(width / 2, 68, linesConfig.ui.gameTitle, {
        fontSize: '54px',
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
        120,
        `${linesConfig.ui.titleSubtitle}（${startClock} → ${endClock}）`,
        {
          fontSize: '18px',
          color: '#94a3b8',
        },
      )
      .setOrigin(0.5);

    // 5-segment route preview strip
    const routeY = 166;
    const chipW = 196;
    const gap = 16;
    const totalW = segments.length * chipW + (segments.length - 1) * gap;
    const startX = width / 2 - totalW / 2 + chipW / 2;

    segments.forEach((seg, idx) => {
      const cx = startX + idx * (chipW + gap);
      this.add
        .rectangle(cx, routeY, chipW, 38, 0x1e293b, 0.95)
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

    // Main info panel: Left = Controls & Items, Right = 9 Bikes + Boss roster
    const panelW = 1040;
    const panelH = 316;
    const panelX = width / 2;
    const panelY = 368;

    this.add
      .rectangle(panelX, panelY, panelW, panelH, 0x1e293b, 0.92)
      .setStrokeStyle(2, 0x475569);

    const leftX = panelX - panelW / 2 + 36;
    const topY = panelY - panelH / 2 + 22;

    // Controls
    this.add.text(leftX, topY, '操作与道具', {
      fontSize: '19px',
      fontStyle: 'bold',
      color: '#f8fafc',
    });

    const controls: Array<[string, string]> = [
      ['WASD / 方向键', '八方向移动（手机左半屏拖动）'],
      ['Shift', '冲刺（耗体力，松开回复）'],
      ['空格', `喊话“${tuning.shout.label}”减速附近电鸡`],
      ['R / H', '立刻重开 / 切换碰撞框调试'],
    ];
    controls.forEach(([key, desc], idx) => {
      const rowY = topY + 34 + idx * 30;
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
    const itemsY = topY + 168;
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
      const ry = itemsY + 28 + idx * 30;
      this.add
        .circle(leftX + 10, ry + 8, 9, hexToNumber(item.color))
        .setStrokeStyle(1.5, 0x0f172a);
      this.add.text(leftX + 28, ry, `${item.name}：${itemDescs[item.id] ?? ''}`, {
        fontSize: '14px',
        color: '#e2e8f0',
      });
    });

    // Divider
    this.add.rectangle(panelX - 60, panelY, 1.5, panelH - 36, 0x334155);

    // Right column: All 9 bikes + Boss
    const rightX = panelX - 30;
    this.add.text(rightX, topY, '电鸡图鉴（9 种 + Boss，方块占位）', {
      fontSize: '19px',
      fontStyle: 'bold',
      color: '#f8fafc',
    });

    const colW = 258;
    bikes.forEach((b, idx) => {
      const col = idx < 5 ? 0 : 1;
      const row = idx % 5;
      const rx = rightX + col * colW;
      const ry = topY + 42 + row * 48;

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

    // Start button
    const btnY = 588;
    const btnBg = this.add
      .rectangle(width / 2, btnY, 340, 58, 0x22c55e)
      .setStrokeStyle(2, 0x86efac)
      .setInteractive({ useHandCursor: true });

    this.add
      .text(width / 2, btnY, '开始通勤  (Space / Enter)', {
        fontSize: '20px',
        fontStyle: 'bold',
        color: '#052e16',
      })
      .setOrigin(0.5);

    const startGame = () => {
      this.scene.start('GameScene');
    };

    btnBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => {
      btnBg.setFillStyle(0x4ade80);
    });
    btnBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => {
      btnBg.setFillStyle(0x22c55e);
    });
    btnBg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, startGame);

    this.input.keyboard?.once(
      Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE',
      startGame,
    );
    this.input.keyboard?.once(
      Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER',
      startGame,
    );

    // Loading tip from lines.json right before starting
    this.add
      .text(width / 2, height - 38, getLoadingTip(), {
        fontSize: '16px',
        fontStyle: 'bold',
        color: '#fde047',
      })
      .setOrigin(0.5);
  }
}
