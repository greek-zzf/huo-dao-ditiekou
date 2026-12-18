import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import type { EndingType, RunResult, TuningConfig } from '../types';
import { formatGameClock } from '../types';

const tuning = rawTuning as TuningConfig;

const ENDING_META: Record<
  EndingType,
  { title: string; subtitle: string; color: string }
> = {
  on_time: {
    title: '准时打卡！',
    subtitle: '活着冲进了地铁口，今天保住了全勤奖。',
    color: '#4ade80',
  },
  sick_leave: {
    title: '今天请病假',
    subtitle: '被电鸡撞了 3 次，原地转圈冒星星。',
    color: '#f87171',
  },
  late: {
    title: '全勤奖没了',
    subtitle: '9:00 到了还没走到地铁口，这个月白干了。',
    color: '#facc15',
  },
};

export class ResultScene extends Phaser.Scene {
  private result!: RunResult;

  constructor() {
    super('ResultScene');
  }

  public init(data: RunResult): void {
    this.result = data;
  }

  public create(): void {
    const { width, height } = this.scale;
    this.cameras.main.setBackgroundColor(tuning.display.backgroundColor);

    const meta = ENDING_META[this.result.ending];

    this.add
      .text(width / 2, 110, meta.title, {
        fontSize: '56px',
        fontStyle: 'bold',
        color: meta.color,
      })
      .setOrigin(0.5);

    this.add
      .text(width / 2, 174, meta.subtitle, {
        fontSize: '20px',
        color: '#cbd5e1',
      })
      .setOrigin(0.5);

    // Stats card
    const cardW = 540;
    const cardH = 260;
    const cardY = 346;

    this.add
      .rectangle(width / 2, cardY, cardW, cardH, 0x1e293b, 0.95)
      .setStrokeStyle(2, 0x475569);

    const rows: Array<[string, string]> = [
      ['到达 / 结束时间', formatGameClock(this.result.finalGameSeconds)],
      ['现实耗时', `${this.result.elapsedRealSec.toFixed(1)} 秒`],
      ['擦肩而过', `${this.result.nearMissCount} 次  (+${this.result.score} 分)`],
      ['被撞次数', `${this.result.hitsTaken} 次（剩余 ${this.result.heartsLeft} 颗心）`],
      ['喊话次数', `${this.result.shoutCount} 次`],
    ];

    rows.forEach(([label, value], idx) => {
      const y = cardY - cardH / 2 + 34 + idx * 44;
      this.add.text(width / 2 - cardW / 2 + 40, y, label, {
        fontSize: '18px',
        color: '#94a3b8',
      });
      this.add
        .text(width / 2 + cardW / 2 - 40, y, value, {
          fontSize: '20px',
          fontStyle: 'bold',
          color: '#f8fafc',
        })
        .setOrigin(1, 0);
    });

    // Buttons
    const restartBtn = this.add
      .rectangle(width / 2 - 125, 548, 220, 56, 0x22c55e)
      .setStrokeStyle(2, 0x86efac)
      .setInteractive({ useHandCursor: true });
    this.add
      .text(width / 2 - 125, 548, '再来一局 (R)', {
        fontSize: '20px',
        fontStyle: 'bold',
        color: '#052e16',
      })
      .setOrigin(0.5);

    const titleBtn = this.add
      .rectangle(width / 2 + 125, 548, 220, 56, 0x334155)
      .setStrokeStyle(2, 0x64748b)
      .setInteractive({ useHandCursor: true });
    this.add
      .text(width / 2 + 125, 548, '返回标题页', {
        fontSize: '20px',
        fontStyle: 'bold',
        color: '#f8fafc',
      })
      .setOrigin(0.5);

    const restartGame = () => this.scene.start('GameScene');
    const goTitle = () => this.scene.start('TitleScene');

    restartBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () =>
      restartBtn.setFillStyle(0x4ade80),
    );
    restartBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () =>
      restartBtn.setFillStyle(0x22c55e),
    );
    restartBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, restartGame);

    titleBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () =>
      titleBtn.setFillStyle(0x475569),
    );
    titleBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () =>
      titleBtn.setFillStyle(0x334155),
    );
    titleBtn.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, goTitle);

    this.input.keyboard?.once(Phaser.Input.Keyboard.Events.KEY_DOWN + 'R', restartGame);
    this.input.keyboard?.once(Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE', restartGame);
    this.input.keyboard?.once(Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER', restartGame);

    this.add
      .text(width / 2, height - 34, '现实中过马路请左右看，骑电鸡请戴头盔。', {
        fontSize: '14px',
        color: '#64748b',
      })
      .setOrigin(0.5);
  }
}
