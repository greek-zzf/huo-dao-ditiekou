import Phaser from 'phaser';

export class BootScene extends Phaser.Scene {
  constructor() {
    super('BootScene');
  }

  public create(): void {
    // M1 灰盒原型不使用外部美术和音效，直接进入标题页
    this.scene.start('TitleScene');
  }
}
