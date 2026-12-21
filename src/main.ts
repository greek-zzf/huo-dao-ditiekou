import Phaser from 'phaser';
import '@fontsource/zcool-kuaile';
import rawTuning from './config/tuning.json';
import type { TuningConfig } from './types';
import { BootScene } from './scenes/BootScene';
import { TitleScene } from './scenes/TitleScene';
import { GameScene } from './scenes/GameScene';
import { ResultScene } from './scenes/ResultScene';

const tuning = rawTuning as TuningConfig;

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  backgroundColor: tuning.display.backgroundColor,
  scale: {
    parent: 'game-container',
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: tuning.display.width,
    height: tuning.display.height,
    // Fullscreen the whole page (not just the canvas) so DOM overlays such as
    // the pause menu, how-to and share dialogs stay visible on phones.
    fullscreenTarget: document.documentElement,
  },
  input: {
    activePointers: 3,
  },
  scene: [BootScene, TitleScene, GameScene, ResultScene],
};

new Phaser.Game(config);
