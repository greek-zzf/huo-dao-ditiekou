import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import rawSegments from '../config/segments.json';
import type { RunResult, SegmentConfig, TuningConfig } from '../types';
import { formatGameClock } from '../types';
import { getResultRoast, getSafetyFooter, linesConfig } from '../systems/LineManager';

const tuning = rawTuning as TuningConfig;
const segments = rawSegments as SegmentConfig[];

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

    const meta = linesConfig.endings[this.result.ending];

    // Ending title & subtitle
    this.add
      .text(width / 2, 86, meta.title, {
        fontSize: '56px',
        fontStyle: 'bold',
        color: meta.color,
      })
      .setOrigin(0.5);

    this.add
      .text(width / 2, 146, meta.subtitle, {
        fontSize: '19px',
        color: '#cbd5e1',
      })
      .setOrigin(0.5);

    // Simple stats card (M2: ending name, time, hits, near-misses; titles & share card deferred to M3)
    const cardW = 620;
    const cardH = 276;
    const cardY = 328;

    this.add
      .rectangle(width / 2, cardY, cardW, cardH, 0x1e293b, 0.95)
      .setStrokeStyle(2, 0x475569);

    const segName =
      segments.find((s) => s.id === this.result.reachedSegment)?.name ??
      `第 ${this.result.reachedSegment} 段`;
    const eventName = this.result.triggeredEvent
      ? linesConfig.events[this.result.triggeredEvent].title.replace('随机事件：', '')
      : '无';
    const hitDetail =
      this.result.helmetBlocks > 0
        ? `${this.result.hitsTaken} 次（头盔挡下 ${this.result.helmetBlocks} 次）`
        : `${this.result.hitsTaken} 次（剩余 ${this.result.heartsLeft} 颗心）`;

    const rows: Array<[string, string]> = [
      [
        '用时',
        `${this.result.elapsedRealSec.toFixed(1)} 秒（时钟 ${formatGameClock(this.result.finalGameSeconds)}）`,
      ],
      ['被撞次数', hitDetail],
      ['擦肩而过', `${this.result.nearMissCount} 次（+${this.result.score} 分）`],
      ['到达路段', segName],
      ['本局随机事件', eventName],
    ];

    rows.forEach(([label, value], idx) => {
      const y = cardY - cardH / 2 + 28 + idx * 46;
      this.add.text(width / 2 - cardW / 2 + 36, y, label, {
        fontSize: '17px',
        color: '#94a3b8',
      });
      this.add
        .text(width / 2 + cardW / 2 - 36, y, value, {
          fontSize: '18px',
          fontStyle: 'bold',
          color: '#f8fafc',
        })
        .setOrigin(1, 0);
    });

    // Satire roast line from lines.json
    const roast = getResultRoast(this.result.nearMissCount);
    this.add
      .text(width / 2, 502, `“${roast}”`, {
        fontSize: '17px',
        fontStyle: 'bold',
        color: '#fde047',
        align: 'center',
        wordWrap: { width: 760 },
      })
      .setOrigin(0.5);

    // Buttons
    const btnY = 582;
    const restartBtn = this.add
      .rectangle(width / 2 - 128, btnY, 224, 54, 0x22c55e)
      .setStrokeStyle(2, 0x86efac)
      .setInteractive({ useHandCursor: true });
    this.add
      .text(width / 2 - 128, btnY, '再来一局 (R)', {
        fontSize: '20px',
        fontStyle: 'bold',
        color: '#052e16',
      })
      .setOrigin(0.5);

    const titleBtn = this.add
      .rectangle(width / 2 + 128, btnY, 224, 54, 0x334155)
      .setStrokeStyle(2, 0x64748b)
      .setInteractive({ useHandCursor: true });
    this.add
      .text(width / 2 + 128, btnY, '返回标题页', {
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

    this.input.keyboard?.once(
      Phaser.Input.Keyboard.Events.KEY_DOWN + 'R',
      restartGame,
    );
    this.input.keyboard?.once(
      Phaser.Input.Keyboard.Events.KEY_DOWN + 'SPACE',
      restartGame,
    );
    this.input.keyboard?.once(
      Phaser.Input.Keyboard.Events.KEY_DOWN + 'ENTER',
      restartGame,
    );

    // Safety footer from lines.json
    this.add
      .text(width / 2, height - 34, getSafetyFooter(), {
        fontSize: '14px',
        color: '#64748b',
      })
      .setOrigin(0.5);
  }
}
