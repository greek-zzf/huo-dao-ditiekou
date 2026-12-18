import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import rawBikes from '../config/bikes.json';
import type { BikeConfig, TuningConfig } from '../types';
import { formatGameClock, hexToNumber } from '../types';

const tuning = rawTuning as TuningConfig;
const bikes = rawBikes as BikeConfig[];

export class TitleScene extends Phaser.Scene {
  constructor() {
    super('TitleScene');
  }

  public create(): void {
    const { width, height } = this.scale;
    this.cameras.main.setBackgroundColor(tuning.display.backgroundColor);

    // Title header
    this.add
      .text(width / 2, 108, '活到地铁口', {
        fontSize: '58px',
        fontStyle: 'bold',
        color: '#f8fafc',
      })
      .setOrigin(0.5);

    this.add
      .text(width / 2, 166, 'M1 灰盒原型 · 深南大道斑马线', {
        fontSize: '20px',
        color: '#94a3b8',
      })
      .setOrigin(0.5);

    const startClock = formatGameClock(
      tuning.clock.startHour * 3600 + tuning.clock.startMinute * 60,
    );
    const endClock = formatGameClock(
      tuning.clock.endHour * 3600 + tuning.clock.endMinute * 60,
    );

    this.add
      .text(
        width / 2,
        204,
        `目标：从左侧出发穿过斑马线，在 ${endClock.slice(0, 5)} 前到达右侧地铁口（${startClock.slice(0, 5)} 开局）`,
        {
          fontSize: '16px',
          color: '#cbd5e1',
        },
      )
      .setOrigin(0.5);

    // Info panel: Controls + Color block legend
    const panelW = 860;
    const panelH = 264;
    const panelX = width / 2;
    const panelY = 368;

    this.add
      .rectangle(panelX, panelY, panelW, panelH, 0x1e293b, 0.92)
      .setStrokeStyle(2, 0x475569);

    // Left column: Controls
    const leftX = panelX - panelW / 2 + 44;
    const topY = panelY - panelH / 2 + 28;

    this.add.text(leftX, topY, '操作说明', {
      fontSize: '20px',
      fontStyle: 'bold',
      color: '#f8fafc',
    });

    const controls: Array<[string, string]> = [
      ['WASD / 方向键', '八方向移动'],
      ['Shift', '冲刺（消耗体力，松开回满）'],
      ['空格', `喊话“${tuning.shout.label}”（减速附近电鸡）`],
      ['R', '立刻重开'],
      ['H', '显示 / 隐藏碰撞框调试'],
    ];
    controls.forEach(([key, desc], idx) => {
      const rowY = topY + 42 + idx * 36;
      this.add.text(leftX, rowY, key, {
        fontSize: '15px',
        fontStyle: 'bold',
        color: '#f8fafc',
      });
      this.add.text(leftX + 132, rowY, desc, {
        fontSize: '15px',
        color: '#cbd5e1',
      });
    });

    // Right column: Greybox color legend
    const rightX = panelX + 34;
    this.add.text(rightX, topY, '方块图例', {
      fontSize: '20px',
      fontStyle: 'bold',
      color: '#f8fafc',
    });

    const legendItems: Array<{ color: string; title: string; desc: string }> = [
      {
        color: tuning.player.color,
        title: '行人（你）',
        desc: `走 ${tuning.player.walkSpeed} / 冲 ${tuning.player.sprintSpeed} px/s`,
      },
      ...bikes.map((b) => ({
        color: b.color,
        title: b.name,
        desc:
          b.id === 'normal'
            ? `匀速直行 (${b.speed} px/s)`
            : b.id === 'red_light'
              ? `绿灯成群冲斑马线 (${b.speed} px/s)`
              : `弹“新订单！”后变道 (${b.speed} px/s)`,
      })),
    ];

    legendItems.forEach((item, idx) => {
      const rowY = topY + 48 + idx * 46;
      this.add
        .rectangle(rightX + 14, rowY + 8, 24, 24, hexToNumber(item.color))
        .setStrokeStyle(1, 0x0f172a);
      this.add.text(rightX + 38, rowY - 4, `${item.title}  ·  ${item.desc}`, {
        fontSize: '15px',
        color: '#e2e8f0',
      });
    });

    // Start button
    const btnY = 576;
    const btnBg = this.add
      .rectangle(width / 2, btnY, 340, 62, 0x22c55e)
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

    this.input.keyboard?.once(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', startGame);
    this.input.keyboard?.once(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', startGame);

    this.add
      .text(width / 2, height - 34, '小贴士：在深圳，绿灯只是一个建议。', {
        fontSize: '15px',
        color: '#94a3b8',
      })
      .setOrigin(0.5);
  }
}
