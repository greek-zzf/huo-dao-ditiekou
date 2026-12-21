import Phaser from 'phaser';
import type {
  ItemKind,
  LaneInfo,
  ObstacleKind,
  PickupEntity,
  SegmentConfig,
  SegmentRuntime,
  StaticObstacleEntity,
  TuningConfig,
} from '../types';
import { depthFromFootY, hexToNumber } from '../types';
import { hasTexture, playSfx } from './AssetManager';
import { getSignText, linesConfig } from './LineManager';
import { Rng } from './SeededRandom';

export interface SignalLampPair {
  pedLamp: Phaser.GameObjects.Arc;
  vehLamp: Phaser.GameObjects.Arc;
}

export interface ConstructionZoneInfo {
  startX: number;
  endX: number;
  openTop: number;
  openBottom: number;
  blockedSide: 'top' | 'bottom';
}

export class WorldBuilder {
  public readonly segments: SegmentRuntime[] = [];
  public readonly lanes: LaneInfo[] = [];
  public readonly signalLamps: SignalLampPair[] = [];
  public readonly obstacles: StaticObstacleEntity[] = [];
  public readonly pickups: PickupEntity[] = [];

  public totalWidth = 0;
  public finishX = 0;
  public bossGateX = 0;
  public bossTriggerX = 0;
  public bossArenaLeftX = 0;
  public bossArenaRightX = 0;

  private bossGateBarrier?: Phaser.GameObjects.Container;
  private bossGateBarRect?: Phaser.GameObjects.Rectangle;
  private bossGateStatusText?: Phaser.GameObjects.Text;
  private bossGateLockedText = linesConfig.ui.bossGateLocked;
  private bossGateUnlocked = false;
  private constructionOverlay?: Phaser.GameObjects.Graphics;

  private nextObstacleId = 1;
  private nextPickupId = 1;

  private readonly scene: Phaser.Scene;
  private readonly tuning: TuningConfig;
  private readonly rng: Rng;

  constructor(
    scene: Phaser.Scene,
    tuning: TuningConfig,
    segmentConfigs: SegmentConfig[],
    rng: Rng = Rng.unseeded(),
  ) {
    this.scene = scene;
    this.tuning = tuning;
    this.rng = rng;
    this.computeLayout(segmentConfigs);
  }

  private computeLayout(segmentConfigs: SegmentConfig[]): void {
    let cursorX = 0;
    let laneIdx = 0;

    for (const cfg of segmentConfigs) {
      const startX = cursorX;
      const endX = cursorX + cfg.width;
      const alleyCornerXs: number[] = [];

      if (cfg.mechanicType === 'village_alley' && cfg.alley) {
        const spacing = cfg.alley.cornerSpacing;
        for (let cx = startX + 420; cx < endX - 240; cx += spacing) {
          alleyCornerXs.push(cx);
        }
      }

      const runtime: SegmentRuntime = {
        ...cfg,
        startX,
        endX,
        alleyCornerXs,
      };
      this.segments.push(runtime);

      if (cfg.mechanicType === 'crosswalk' && cfg.crosswalk) {
        const cw = cfg.crosswalk;
        const roadTotalW =
          cfg.width - cw.leftCurbWidth - cw.rightCurbWidth - cw.medianWidth;
        const perSideW = roadTotalW / 2;
        const laneW = perSideW / cw.lanesPerSide;
        const westStart = startX + cw.leftCurbWidth;
        const eastStart = westStart + perSideW + cw.medianWidth;

        for (let i = 0; i < cw.lanesPerSide; i++) {
          this.lanes.push({
            index: laneIdx++,
            centerX: westStart + (i + 0.5) * laneW,
            width: laneW,
            direction: 1,
            stopY: cfg.playableTop,
            segmentId: cfg.id,
          });
        }
        for (let i = 0; i < cw.lanesPerSide; i++) {
          this.lanes.push({
            index: laneIdx++,
            centerX: eastStart + (i + 0.5) * laneW,
            width: laneW,
            direction: -1,
            stopY: cfg.playableBottom,
            segmentId: cfg.id,
          });
        }
      }

      if (cfg.mechanicType === 'subway_boss' && cfg.bossArena) {
        const ba = cfg.bossArena;
        this.bossArenaLeftX = startX + ba.bottleneckWidth;
        this.bossTriggerX = startX + ba.triggerOffsetX;
        this.bossGateX = endX - ba.gateOffsetFromRight;
        this.bossArenaRightX = this.bossGateX - 18;
        this.finishX = endX - ba.finishOffsetFromRight;
      }

      cursorX = endX;
    }

    this.totalWidth = cursorX;
    if (this.finishX === 0) {
      this.finishX = this.totalWidth - 180;
    }
  }

  public buildWorld(): void {
    const worldH = this.tuning.world.height;

    for (const seg of this.segments) {
      if (hasTexture(this.scene, seg.bgSprite)) {
        this.scene.add
          .tileSprite(seg.startX, 0, seg.width, worldH, seg.bgSprite)
          .setOrigin(0, 0)
          .setDepth(0);
      } else {
        this.drawSegmentGreybox(seg, worldH);
      }

      // Always render interactive / structural markers (traffic lights, road signs, segment banners, subway gate)
      this.drawSegmentLandmarks(seg, worldH);
    }

    // Generate static obstacles & random pickups across all segments
    for (const seg of this.segments) {
      this.populateSegmentObstacles(seg);
      this.populateSegmentPickups(seg);
    }
  }

  private drawSegmentGreybox(seg: SegmentRuntime, worldH: number): void {
    const g = this.scene.add.graphics().setDepth(0);
    const roadColor = hexToNumber(seg.roadColor);
    const sideColor = hexToNumber(seg.sidewalkColor);
    const accentColor = hexToNumber(seg.accentColor);

    // Base fill
    g.fillStyle(sideColor, 1);
    g.fillRect(seg.startX, 0, seg.width, worldH);

    // Main playable corridor
    g.fillStyle(roadColor, 1);
    g.fillRect(seg.startX, seg.playableTop, seg.width, seg.playableBottom - seg.playableTop);

    // Curb lines
    g.lineStyle(3, accentColor, 0.55);
    g.lineBetween(seg.startX, seg.playableTop, seg.endX, seg.playableTop);
    g.lineBetween(seg.startX, seg.playableBottom, seg.endX, seg.playableBottom);

    if (seg.mechanicType === 'village_alley') {
      // Handshake buildings along top & bottom with side-alley openings ("拐角")
      const cornerHalf = (seg.alley?.cornerWidth ?? 108) / 2;
      const drawBuildingStrip = (yStart: number, height: number) => {
        let bx = seg.startX + 14;
        const corners = [...seg.alleyCornerXs, seg.endX + 200];
        let cIdx = 0;
        while (bx < seg.endX - 24) {
          const nextCornerLeft = corners[cIdx] - cornerHalf;
          if (bx >= nextCornerLeft - 12) {
            // Leave dark side-alley gap
            g.fillStyle(0x1e293b, 0.9);
            g.fillRect(
              corners[cIdx] - cornerHalf,
              yStart,
              cornerHalf * 2,
              height,
            );
            bx = corners[cIdx] + cornerHalf + 10;
            cIdx += 1;
            continue;
          }
          const maxW = Math.min(160, nextCornerLeft - bx - 8);
          if (maxW < 42) {
            bx = nextCornerLeft;
            continue;
          }
          g.fillStyle(0x1f2937, 1);
          g.fillRect(bx, yStart + 6, maxW, height - 12);
          g.lineStyle(2, 0x64748b, 0.7);
          g.strokeRect(bx, yStart + 6, maxW, height - 12);
          // Warm apartment windows
          g.fillStyle(0xfef08a, 0.35);
          for (let wx = bx + 14; wx < bx + maxW - 18; wx += 26) {
            g.fillRect(wx, yStart + 24, 14, 18);
            if (height > 88) {
              g.fillRect(wx, yStart + 58, 14, 18);
            }
          }
          if (seg.bgSprite === 'bg_kjy_1_apartment' && maxW >= 80 && yStart < 200) {
            const aptLabels = ['公寓楼', '快递柜', '充电桩'];
            const lbl = aptLabels[Math.floor(bx / 170) % aptLabels.length];
            this.scene.add
              .text(bx + maxW / 2, yStart + height - 22, lbl, {
                fontSize: '12px',
                fontStyle: 'bold',
                color: '#e9d5ff',
                backgroundColor: '#581c87cc',
                padding: { x: 6, y: 2 },
              })
              .setOrigin(0.5)
              .setDepth(2);
          }
          bx += maxW + 10;
        }
      };

      drawBuildingStrip(86, seg.playableTop - 92);
      drawBuildingStrip(seg.playableBottom + 6, worldH - seg.playableBottom - 16);

      // Alley corner chevrons
      for (const cx of seg.alleyCornerXs) {
        this.scene.add
          .text(cx, seg.playableTop - 16, '▼ 拐角', {
            fontSize: '12px',
            color: '#94a3b8',
          })
          .setOrigin(0.5)
          .setDepth(2);
        this.scene.add
          .text(cx, seg.playableBottom + 16, '▲ 拐角', {
            fontSize: '12px',
            color: '#94a3b8',
          })
          .setOrigin(0.5)
          .setDepth(2);
      }

      // Subtle dashed center drain line
      g.lineStyle(2, 0x64748b, 0.4);
      const midY = (seg.playableTop + seg.playableBottom) / 2;
      for (let x = seg.startX + 40; x < seg.endX - 40; x += 56) {
        g.lineBetween(x, midY, x + 28, midY);
      }
    } else if (seg.mechanicType === 'sidewalk') {
      // Sidewalk tiles
      g.lineStyle(1, 0x64748b, 0.25);
      for (let x = seg.startX; x < seg.endX; x += 64) {
        g.lineBetween(x, seg.playableTop, x, seg.playableBottom);
      }
      for (let y = seg.playableTop; y < seg.playableBottom; y += 64) {
        g.lineBetween(seg.startX, y, seg.endX, y);
      }
      // Yellow tactile paving strip (盲道)
      const blindY = seg.playableTop + 48;
      g.fillStyle(0xfacc15, 0.32);
      g.fillRect(seg.startX, blindY, seg.width, 16);
      // Lower bike lane strip
      g.fillStyle(0x1e3a5f, 0.45);
      g.fillRect(seg.startX, seg.playableBottom - 76, seg.width, 72);
      g.lineStyle(2, 0x93c5fd, 0.5);
      g.lineBetween(seg.startX, seg.playableBottom - 76, seg.endX, seg.playableBottom - 76);

      if (seg.bgSprite === 'bg_kjy_2_breakfast') {
        const stalls = ['肠粉摊', '包子铺', '豆浆油条', '手抓饼', '粉面馆'];
        const colors = [0x9a3412, 0x854d0e, 0x166534, 0x7c2d12, 0x581c87];
        let sIdx = 0;
        for (let sx = seg.startX + 40; sx < seg.endX - 180; sx += 260) {
          g.fillStyle(colors[sIdx % colors.length], 0.82);
          g.fillRect(sx, 96, 180, seg.playableTop - 104);
          g.lineStyle(2, 0xfbbf24, 0.7);
          g.strokeRect(sx, 96, 180, seg.playableTop - 104);
          this.scene.add
            .text(sx + 90, 96 + (seg.playableTop - 104) / 2, stalls[sIdx % stalls.length], {
              fontSize: '15px',
              fontStyle: 'bold',
              color: '#fef3c7',
            })
            .setOrigin(0.5)
            .setDepth(2);
          sIdx += 1;
        }
      }
    } else if (seg.mechanicType === 'crosswalk' && seg.crosswalk) {
      const cw = seg.crosswalk;
      const roadTotalW =
        seg.width - cw.leftCurbWidth - cw.rightCurbWidth - cw.medianWidth;
      const perSideW = roadTotalW / 2;
      const westStart = seg.startX + cw.leftCurbWidth;
      const medianStart = westStart + perSideW;
      const eastStart = medianStart + cw.medianWidth;
      const rightStart = eastStart + perSideW;

      // Full-height asphalt for vertical carriageways
      g.fillStyle(roadColor, 1);
      g.fillRect(westStart, 0, perSideW, worldH);
      g.fillRect(eastStart, 0, perSideW, worldH);

      // Left curb, central safety island, right curb
      g.fillStyle(sideColor, 1);
      g.fillRect(seg.startX, 0, cw.leftCurbWidth, worldH);
      g.fillRect(rightStart, 0, cw.rightCurbWidth, worldH);

      g.fillStyle(0x334155, 1);
      g.fillRect(medianStart, 0, cw.medianWidth, worldH);
      g.lineStyle(3, 0xfacc15, 0.75);
      g.strokeRect(medianStart + 4, 88, cw.medianWidth - 8, worldH - 96);

      // Crosswalk shading & zebra stripes
      g.fillStyle(0x333945, 0.55);
      g.fillRect(westStart, seg.playableTop, perSideW, seg.playableBottom - seg.playableTop);
      g.fillRect(eastStart, seg.playableTop, perSideW, seg.playableBottom - seg.playableTop);

      g.fillStyle(0xe2e8f0, 0.24);
      for (let y = seg.playableTop + 14; y < seg.playableBottom - 16; y += 48) {
        g.fillRect(westStart + 10, y, perSideW - 20, 24);
        g.fillRect(eastStart + 10, y, perSideW - 20, 24);
      }

      // White stop lines
      g.fillStyle(0xf8fafc, 0.9);
      g.fillRect(westStart, seg.playableTop - 6, perSideW, 6);
      g.fillRect(eastStart, seg.playableBottom, perSideW, 6);

      // Vertical lane dividers
      const laneW = perSideW / cw.lanesPerSide;
      g.lineStyle(2, 0xcbd5e1, 0.32);
      for (let side = 0; side < 2; side++) {
        const sx = side === 0 ? westStart : eastStart;
        for (let i = 1; i < cw.lanesPerSide; i++) {
          const lx = sx + i * laneW;
          for (let y = 90; y < worldH; y += 36) {
            g.lineBetween(lx, y, lx, Math.min(y + 18, worldH));
          }
        }
      }
    } else if (seg.mechanicType === 'huaqiangbei') {
      // Electronics market stall awnings at top & bottom
      const boothColors = [0x1e3a8a, 0x7c2d12, 0x14532d, 0x581c87];
      const boothLabels = ['电子世界', '手机配件', '批发档口', '物流收货', '华强广场'];
      let idx = 0;
      for (let bx = seg.startX + 30; bx < seg.endX - 180; bx += 220) {
        const col = boothColors[idx % boothColors.length];
        g.fillStyle(col, 0.78);
        g.fillRect(bx, 90, 190, seg.playableTop - 98);
        g.lineStyle(2, 0xf59e0b, 0.55);
        g.strokeRect(bx, 90, 190, seg.playableTop - 98);
        this.scene.add
          .text(bx + 95, 90 + (seg.playableTop - 98) / 2, boothLabels[idx % boothLabels.length], {
            fontSize: '14px',
            fontStyle: 'bold',
            color: '#fef3c7',
          })
          .setOrigin(0.5)
          .setDepth(2);

        g.fillStyle(0x27272a, 0.85);
        g.fillRect(bx, seg.playableBottom + 8, 190, worldH - seg.playableBottom - 18);
        idx += 1;
      }

      // Road lane stripes
      g.lineStyle(2, 0xf59e0b, 0.35);
      const midY = (seg.playableTop + seg.playableBottom) / 2;
      for (let x = seg.startX + 20; x < seg.endX - 20; x += 64) {
        g.lineBetween(x, midY, x + 36, midY);
      }
    } else if (seg.mechanicType === 'lockers') {
      // Takeout locker banks along the top curb for 南山科技园线第 4 段 placeholder
      const lockerNames = ['外卖柜 A', '外卖柜 B', '外卖柜 C', '急急送暂存'];
      let idx = 0;
      for (let bx = seg.startX + 36; bx < seg.endX - 180; bx += 230) {
        g.fillStyle(0x581c87, 0.86);
        g.fillRect(bx, 98, 196, seg.playableTop - 110);
        g.lineStyle(2, 0xc084fc, 0.85);
        g.strokeRect(bx, 98, 196, seg.playableTop - 110);
        // Locker compartment grid
        g.lineStyle(1, 0xe9d5ff, 0.35);
        for (let cx = bx + 28; cx < bx + 190; cx += 28) {
          g.lineBetween(cx, 126, cx, seg.playableTop - 18);
        }
        g.lineBetween(bx + 8, 126, bx + 188, 126);
        g.lineBetween(bx + 8, seg.playableTop - 52, bx + 188, seg.playableTop - 52);

        this.scene.add
          .text(bx + 98, 112, lockerNames[idx % lockerNames.length], {
            fontSize: '13px',
            fontStyle: 'bold',
            color: '#f3e8ff',
          })
          .setOrigin(0.5)
          .setDepth(2);

        // Lower tech-park curb planter blocks
        g.fillStyle(0x1f2937, 0.9);
        g.fillRect(bx, seg.playableBottom + 8, 196, worldH - seg.playableBottom - 18);
        idx += 1;
      }

      // Purple/white dashed lane lines
      g.lineStyle(2, 0xc084fc, 0.4);
      const midY = (seg.playableTop + seg.playableBottom) / 2;
      for (let x = seg.startX + 20; x < seg.endX - 20; x += 64) {
        g.lineBetween(x, midY, x + 36, midY);
      }
    } else if (seg.mechanicType === 'subway_boss' && seg.bossArena) {
      // Plaza tiles
      g.lineStyle(1, 0x475569, 0.35);
      for (let x = seg.startX; x < seg.endX; x += 80) {
        g.lineBetween(x, seg.playableTop, x, seg.playableBottom);
      }
      for (let y = seg.playableTop; y < seg.playableBottom; y += 80) {
        g.lineBetween(seg.startX, y, seg.endX, y);
      }

      // Subway finish zone shading
      g.fillStyle(0x16a34a, 0.28);
      g.fillRect(
        this.finishX,
        seg.playableTop,
        seg.endX - this.finishX,
        seg.playableBottom - seg.playableTop,
      );

      // Checkered finish strip
      const tile = 20;
      for (let y = seg.playableTop; y < seg.playableBottom; y += tile) {
        const row = Math.floor((y - seg.playableTop) / tile);
        g.fillStyle(row % 2 === 0 ? 0x4ade80 : 0x052e16, 0.9);
        g.fillRect(this.finishX, y, 14, Math.min(tile, seg.playableBottom - y));
      }
    }

    // Segment transition marker on road
    if (seg.id > 1) {
      g.lineStyle(4, 0xf8fafc, 0.35);
      g.lineBetween(seg.startX, seg.playableTop, seg.startX, seg.playableBottom);
    }
  }

  private drawSegmentLandmarks(seg: SegmentRuntime, worldH: number): void {
    // Ground segment milestone header at start of each segment
    const headerY =
      seg.mechanicType === 'subway_boss' ? seg.playableTop - 32 : seg.playableTop + 12;
    this.scene.add
      .text(seg.startX + 24, headerY, `${seg.name}  ·  ${seg.sceneDesc}`, {
        fontSize: '14px',
        fontStyle: 'bold',
        color: '#e2e8f0',
        backgroundColor: '#0f172acc',
        padding: { x: 8, y: 4 },
      })
      .setDepth(19);

    if (seg.signLocation === 'sign_bike_lane') {
      const signX = seg.startX + 440;
      const signY = seg.playableBottom + 26;
      const signText = seg.signText ?? getSignText('sign_bike_lane');
      this.scene.add
        .rectangle(signX, signY, Math.max(214, signText.length * 16 + 32), 34, 0x1d4ed8, 0.95)
        .setStrokeStyle(2, 0xffffff)
        .setDepth(4);
      this.scene.add
        .text(signX, signY, signText, {
          fontSize: '14px',
          fontStyle: 'bold',
          color: '#ffffff',
        })
        .setOrigin(0.5)
        .setDepth(5);
    }

    if (seg.mechanicType === 'crosswalk' && seg.crosswalk) {
      const cw = seg.crosswalk;
      const roadTotalW =
        seg.width - cw.leftCurbWidth - cw.rightCurbWidth - cw.medianWidth;
      const perSideW = roadTotalW / 2;
      const westStart = seg.startX + cw.leftCurbWidth;
      const medianStart = westStart + perSideW;
      const eastStart = medianStart + cw.medianWidth;
      const rightStart = eastStart + perSideW;

      // Lane direction chevrons
      for (const lane of this.lanes) {
        if (lane.segmentId !== seg.id) continue;
        const arrow = lane.direction === 1 ? '▼' : '▲';
        const arrowY =
          lane.direction === 1 ? seg.playableTop - 32 : seg.playableBottom + 32;
        this.scene.add
          .text(lane.centerX, arrowY, arrow, {
            fontSize: '18px',
            color: '#64748b',
          })
          .setOrigin(0.5)
          .setDepth(2);
      }

      // Safety island sign from segment override or lines.json
      const signText = getSignText('sign_crosswalk');
      this.scene.add
        .text(
          medianStart + cw.medianWidth / 2,
          seg.playableTop + 26,
          seg.crosswalkTitle ?? '深南大道\n安全岛',
          {
            fontSize: '18px',
            fontStyle: 'bold',
            color: '#facc15',
            align: 'center',
            backgroundColor: '#0f172abb',
            padding: { x: 8, y: 4 },
          },
        )
        .setOrigin(0.5, 0)
        .setDepth(4);

      this.scene.add
        .text(medianStart + cw.medianWidth / 2, seg.playableBottom - 34, signText, {
          fontSize: '14px',
          fontStyle: 'bold',
          color: '#f8fafc',
          backgroundColor: '#1e293bcc',
          padding: { x: 6, y: 4 },
          align: 'center',
        })
        .setOrigin(0.5, 1)
        .setDepth(4);

      // Traffic light poles
      const poleXs = [
        westStart - 28,
        medianStart + cw.medianWidth / 2,
        rightStart + 28,
      ];
      for (const px of poleXs) {
        this.createTrafficLightPole(px, seg.playableTop - 36);
        this.createTrafficLightPole(px, seg.playableBottom + 36);
      }
    }

    if (seg.mechanicType === 'subway_boss' && seg.bossArena) {
      const midY = (seg.playableTop + seg.playableBottom) / 2;
      // Subway gate / turnstile visual
      if (hasTexture(this.scene, 'prop_subway_gate')) {
        this.scene.add
          .image(this.finishX + 75, midY, 'prop_subway_gate')
          .setDisplaySize(133, 180)
          .setDepth(6);
      } else {
        // Stylized subway turnstiles in greybox
        const g = this.scene.add.graphics().setDepth(5);
        g.fillStyle(0x166534, 0.9);
        g.fillRoundedRect(this.finishX + 26, seg.playableTop + 30, 124, seg.playableBottom - seg.playableTop - 60, 10);
        g.lineStyle(3, 0x4ade80, 1);
        g.strokeRoundedRect(this.finishX + 26, seg.playableTop + 30, 124, seg.playableBottom - seg.playableTop - 60, 10);

        // Turnstile lanes
        for (let ty = seg.playableTop + 72; ty < seg.playableBottom - 70; ty += 76) {
          g.fillStyle(0x0f172a, 0.95);
          g.fillRect(this.finishX + 18, ty, 52, 16);
          g.fillStyle(0x4ade80, 1);
          g.fillCircle(this.finishX + 26, ty + 8, 4);
        }

        this.scene.add
          .text(this.finishX + 96, midY, '地铁口\n闸机', {
            fontSize: '26px',
            fontStyle: 'bold',
            color: '#bbf7d0',
            align: 'center',
          })
          .setOrigin(0.5)
          .setDepth(6);
      }

      // Code-drawn metro station sign visible inside the Boss arena (e.g. 科技园站)
      if (seg.stationLabel) {
        const signX = this.bossGateX - 18;
        const signY = seg.playableTop - 56;
        const badgeText = `🚇 ${seg.stationLabel} · A口`;
        const badgeW = Math.max(156, badgeText.length * 16 + 24);
        this.scene.add
          .rectangle(signX, signY, badgeW, 34, 0x15803d, 0.96)
          .setStrokeStyle(2.5, 0xf8fafc)
          .setOrigin(1, 0.5)
          .setDepth(19);
        this.scene.add
          .text(signX - badgeW / 2, signY, badgeText, {
            fontSize: '15px',
            fontStyle: 'bold',
            color: '#ffffff',
          })
          .setOrigin(0.5)
          .setDepth(20);
      }

      // Boss lock gate barrier (blocks entering gate until all Boss phases are cleared)
      this.bossGateLockedText = seg.bossGateLockedText ?? linesConfig.ui.bossGateLocked;
      const gateH = seg.playableBottom - seg.playableTop;
      const barrier = this.scene.add.container(this.bossGateX, midY).setDepth(18);
      const barRect = this.scene.add
        .rectangle(0, 0, 16, gateH, 0xef4444, 0.72)
        .setStrokeStyle(2, 0xfef08a);
      const statusText = this.scene.add
        .text(-16, -gateH / 2 + 26, this.bossGateLockedText, {
          fontSize: '14px',
          fontStyle: 'bold',
          color: '#fef08a',
          backgroundColor: '#7f1d1dee',
          padding: { x: 8, y: 4 },
        })
        .setOrigin(1, 0.5);
      barrier.add([barRect, statusText]);
      this.bossGateBarrier = barrier;
      this.bossGateBarRect = barRect;
      this.bossGateStatusText = statusText;
      this.bossGateUnlocked = false;
    }

    // Subtle top/bottom world frame note on Seg 1 start
    if (seg.id === 1) {
      this.scene.add
        .text(84, (seg.playableTop + seg.playableBottom) / 2, seg.startLabel ?? '出租屋\n出发', {
          fontSize: '15px',
          fontStyle: 'bold',
          color: '#cbd5e1',
          align: 'center',
        })
        .setOrigin(0.5)
        .setDepth(3);
    }

    void worldH;
  }

  private createTrafficLightPole(x: number, y: number): void {
    if (hasTexture(this.scene, 'prop_traffic_light')) {
      this.scene.add
        .image(x, y, 'prop_traffic_light')
        .setDisplaySize(75, 32)
        .setDepth(15);
      const pedLamp = this.scene.add.circle(x - 23, y, 8.5, 0x22c55e).setDepth(16);
      const vehLamp = this.scene.add.circle(x + 23, y, 8.5, 0xef4444).setDepth(16);
      this.signalLamps.push({ pedLamp, vehLamp });
      return;
    }
    this.scene.add
      .rectangle(x, y, 56, 26, 0x0f172a)
      .setStrokeStyle(2, 0x64748b)
      .setDepth(15);
    const pedLamp = this.scene.add.circle(x - 13, y, 8, 0x22c55e).setDepth(16);
    const vehLamp = this.scene.add.circle(x + 13, y, 8, 0xef4444).setDepth(16);
    this.signalLamps.push({ pedLamp, vehLamp });
  }

  private populateSegmentObstacles(seg: SegmentRuntime): void {
    // Segment 5 bottleneck: parked e-bikes lining top & bottom leaving a narrow center seam
    if (seg.mechanicType === 'subway_boss' && seg.bossArena) {
      const spec = this.tuning.obstacles.specs.parked_ebike;
      const bw = seg.bossArena.bottleneckWidth;
      const midY = (seg.playableTop + seg.playableBottom) / 2;
      const seamHalf = 74; // ~148px clear center seam ("只留一条缝")

      for (let x = seg.startX + 46; x < seg.startX + bw - 26; x += spec.width + 6) {
        // Upper parked cluster (respecting ground footprint)
        const topEdge = seg.playableTop + spec.height / 2 + 4;
        const topInner = midY - seamHalf - spec.height / 2;
        this.addObstacle('parked_ebike', x + this.rng.between(-3, 3), topEdge, seg.id);
        if (topInner - topEdge >= 32) {
          this.addObstacle('parked_ebike', x + this.rng.between(-3, 3), topInner, seg.id);
        }
        // Lower parked cluster
        const botInner = midY + seamHalf + spec.height / 2;
        const botEdge = seg.playableBottom - spec.height / 2 - 4;
        this.addObstacle('parked_ebike', x + this.rng.between(-3, 3), botInner, seg.id);
        if (botEdge - botInner >= 32) {
          this.addObstacle('parked_ebike', x + this.rng.between(-3, 3), botEdge, seg.id);
        }
      }
      return;
    }

    const flatList: ObstacleKind[] = [];
    for (const plan of seg.obstacles) {
      for (let i = 0; i < plan.count; i++) {
        flatList.push(plan.kind);
      }
    }
    if (flatList.length === 0) return;

    this.rng.shuffle(flatList);

    // Safe X intervals for obstacles inside this segment
    let minX = seg.startX + 260;
    let maxX = seg.endX - 240;

    // On Seg 3 crosswalk, keep static obstacles only on left curb / median / right curb
    const crosswalkZones: Array<[number, number]> = [];
    if (seg.mechanicType === 'crosswalk' && seg.crosswalk) {
      const cw = seg.crosswalk;
      const roadTotalW =
        seg.width - cw.leftCurbWidth - cw.rightCurbWidth - cw.medianWidth;
      const perSideW = roadTotalW / 2;
      const medianStart = seg.startX + cw.leftCurbWidth + perSideW;
      crosswalkZones.push([medianStart + 44, medianStart + cw.medianWidth - 44]);
      crosswalkZones.push([seg.startX + 60, seg.startX + cw.leftCurbWidth - 48]);
    }

    const slotStep = (maxX - minX) / Math.max(1, flatList.length);
    for (let i = 0; i < flatList.length; i++) {
      const kind = flatList[i];
      const spec = this.tuning.obstacles.specs[kind];

      let placed = false;
      for (let attempt = 0; attempt < 16; attempt++) {
        let x: number;
        if (crosswalkZones.length > 0) {
          const z = crosswalkZones[i % crosswalkZones.length];
          x = this.rng.floatBetween(z[0], z[1]);
        } else {
          const slotStart = minX + i * slotStep;
          const slotEnd = Math.min(maxX, slotStart + slotStep - 30);
          x = this.rng.floatBetween(slotStart, Math.max(slotStart + 10, slotEnd));
        }

        const marginY = spec.height / 2 + 12;
        // Barriers & parked bikes tend to hug edges or mid-lanes to squeeze the path
        let y: number;
        if (kind === 'construction_barrier') {
          y =
            this.rng.next() < 0.5
              ? seg.playableTop + marginY + this.rng.floatBetween(0, 32)
              : seg.playableBottom - marginY - this.rng.floatBetween(0, 32);
        } else {
          y = this.rng.floatBetween(
            seg.playableTop + marginY,
            seg.playableBottom - marginY,
          );
        }

        if (this.canPlaceObstacle(x, y, spec.width, spec.height, seg)) {
          this.addObstacle(kind, x, y, seg.id);
          placed = true;
          break;
        }
      }
      void placed;
    }
  }

  private canPlaceObstacle(
    x: number,
    y: number,
    w: number,
    h: number,
    seg: SegmentRuntime,
  ): boolean {
    const padX = 24;
    const padY = 18;
    const newLeft = x - w / 2 - padX;
    const newRight = x + w / 2 + padX;
    const newTop = y - h / 2 - padY;
    const newBottom = y + h / 2 + padY;

    // Must not overlap existing obstacles
    const nearby: Array<{ top: number; bottom: number }> = [];
    for (const obs of this.obstacles) {
      const oLeft = obs.x - obs.width / 2;
      const oRight = obs.x + obs.width / 2;
      const oTop = obs.y - obs.height / 2;
      const oBottom = obs.y + obs.height / 2;

      if (newRight > oLeft && newLeft < oRight && newBottom > oTop && newTop < oBottom) {
        return false;
      }

      // Track obstacles in overlapping X corridor to verify passable vertical gap
      if (x + w / 2 + 56 > oLeft && x - w / 2 - 56 < oRight) {
        nearby.push({ top: oTop, bottom: oBottom });
      }
    }

    nearby.push({ top: y - h / 2, bottom: y + h / 2 });
    nearby.sort((a, b) => a.top - b.top);

    // Find largest vertical passable gap inside [seg.playableTop, seg.playableBottom]
    let cursor = seg.playableTop;
    let maxGap = 0;
    for (const interval of nearby) {
      if (interval.top > cursor) {
        maxGap = Math.max(maxGap, interval.top - cursor);
      }
      cursor = Math.max(cursor, interval.bottom);
    }
    maxGap = Math.max(maxGap, seg.playableBottom - cursor);

    return maxGap >= this.tuning.obstacles.minPassableGap;
  }

  public addObstacle(
    kind: ObstacleKind,
    x: number,
    y: number,
    segmentId: number,
    labelOverride?: string,
    temporary = false,
  ): StaticObstacleEntity {
    const spec = this.tuning.obstacles.specs[kind];
    const container = this.scene.add
      .container(x, y)
      .setDepth(depthFromFootY(y + spec.height / 2));

    if (hasTexture(this.scene, spec.sprite)) {
      const img = this.scene.add
        .image(0, 0, spec.sprite)
        .setDisplaySize(spec.width, spec.height);
      container.add(img);
    } else {
      const body = this.scene.add
        .rectangle(0, 0, spec.width, spec.height, hexToNumber(spec.color))
        .setStrokeStyle(2, 0x0f172a);
      container.add(body);

      if (kind === 'construction_barrier') {
        // Hazard stripes on greybox barrier
        const stripes = this.scene.add.graphics();
        stripes.fillStyle(hexToNumber(spec.accentColor), 0.9);
        for (let sx = -spec.width / 2 + 8; sx < spec.width / 2 - 12; sx += 24) {
          stripes.fillRect(sx, -spec.height / 2 + 4, 10, spec.height - 8);
        }
        container.add(stripes);
      } else if (kind === 'courier_trike') {
        const cargoBox = this.scene.add
          .rectangle(10, 0, spec.width * 0.56, spec.height - 8, hexToNumber(spec.accentColor))
          .setStrokeStyle(1, 0x0f172a);
        container.add(cargoBox);
      } else if (kind === 'shared_bike' || kind === 'parked_ebike') {
        const bar = this.scene.add.rectangle(
          0,
          0,
          spec.width - 12,
          5,
          hexToNumber(spec.accentColor),
        );
        container.add(bar);
      } else if (kind === 'dropped_cargo') {
        const strap = this.scene.add
          .rectangle(0, 0, spec.width - 8, 8, hexToNumber(spec.accentColor));
        container.add(strap);
      } else if (kind === 'queue') {
        // Code-drawn placeholder: neat row of 5 stylized people queuing for breakfast
        body.setFillStyle(0x1e293b, 0.35).setStrokeStyle(1.5, 0x94a3b8);
        const shirtColors = [0x3b82f6, 0xec4899, 0xf59e0b, 0x10b981, 0x8b5cf6];
        const count = 5;
        const stepX = (spec.width - 28) / (count - 1);
        for (let i = 0; i < count; i++) {
          const px = -spec.width / 2 + 14 + i * stepX;
          const torso = this.scene.add
            .rectangle(px, 6, 16, 28, shirtColors[i % shirtColors.length])
            .setStrokeStyle(1.5, 0x0f172a);
          const head = this.scene.add
            .circle(px, -13, 8, 0xfde68a)
            .setStrokeStyle(1.5, 0x0f172a);
          container.add([torso, head]);
        }
      }

      const tag = this.scene.add
        .text(0, kind === 'queue' ? spec.height / 2 - 11 : 0, labelOverride ?? spec.label, {
          fontSize: kind === 'shared_bike' || kind === 'parked_ebike' ? '10px' : '11px',
          fontStyle: 'bold',
          color: '#ffffff',
          stroke: '#0f172a',
          strokeThickness: 3,
        })
        .setOrigin(0.5);
      container.add(tag);
    }

    const entity: StaticObstacleEntity = {
      id: this.nextObstacleId++,
      kind,
      x,
      y,
      width: spec.width,
      height: spec.height,
      segmentId,
      visual: container,
      temporary,
    };
    this.obstacles.push(entity);
    return entity;
  }

  public spawnDroppedCargo(
    x: number,
    y: number,
    segmentId: number,
    cargoLabel: string,
  ): StaticObstacleEntity | null {
    const seg = this.getSegmentById(segmentId);
    if (!seg) return null;
    const spec = this.tuning.obstacles.specs.dropped_cargo;
    const clampedY = Phaser.Math.Clamp(
      y,
      seg.playableTop + spec.height / 2 + 8,
      seg.playableBottom - spec.height / 2 - 8,
    );
    if (!this.canPlaceObstacle(x, clampedY, spec.width, spec.height, seg)) {
      return null;
    }

    const entity = this.addObstacle('dropped_cargo', x, clampedY, segmentId, cargoLabel, true);
    entity.visual.setScale(0.3);
    this.scene.tweens.add({
      targets: entity.visual,
      scaleX: 1,
      scaleY: 1,
      duration: 240,
      ease: 'Back.Out',
    });
    playSfx(this.scene, 'sfx_cargo_drop', { volume: 0.7 });
    return entity;
  }

  /**
   * Spawns a Boss-dropped cargo obstacle directly at (x, y) using the requested sprite key
   * (falling back to obstacle_dropped_cargo spec sprite if missing) and auto-expires after ttlSec.
   */
  public addTemporaryCargoObstacle(
    x: number,
    y: number,
    segmentId: number,
    spriteKey: string,
    ttlSec: number,
  ): StaticObstacleEntity {
    const spec = this.tuning.obstacles.specs.dropped_cargo;
    const container = this.scene.add
      .container(x, y)
      .setDepth(depthFromFootY(y + spec.height / 2));

    const texKey = hasTexture(this.scene, spriteKey) ? spriteKey : spec.sprite;
    if (hasTexture(this.scene, texKey)) {
      const img = this.scene.add
        .image(0, 0, texKey)
        .setDisplaySize(spec.width, spec.height);
      container.add(img);
    } else {
      const body = this.scene.add
        .rectangle(0, 0, spec.width, spec.height, hexToNumber(spec.color))
        .setStrokeStyle(2, 0x0f172a);
      const strap = this.scene.add.rectangle(
        0,
        0,
        spec.width - 8,
        8,
        hexToNumber(spec.accentColor),
      );
      const tag = this.scene.add
        .text(0, 0, spec.label, {
          fontSize: '11px',
          fontStyle: 'bold',
          color: '#ffffff',
          stroke: '#0f172a',
          strokeThickness: 3,
        })
        .setOrigin(0.5);
      container.add([body, strap, tag]);
    }

    container.setScale(0.35);
    this.scene.tweens.add({
      targets: container,
      scaleX: 1,
      scaleY: 1,
      duration: 180,
      ease: 'Back.Out',
    });

    const entity: StaticObstacleEntity = {
      id: this.nextObstacleId++,
      kind: 'dropped_cargo',
      x,
      y,
      width: spec.width,
      height: spec.height,
      segmentId,
      visual: container,
      temporary: true,
      ttlSec,
      maxTtlSec: ttlSec,
      bossOwned: true,
    };
    this.obstacles.push(entity);
    return entity;
  }

  public updateTemporaryObstacles(dtSec: number): void {
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const obs = this.obstacles[i];
      if (obs.ttlSec === undefined) continue;
      obs.ttlSec -= dtSec;
      if (obs.ttlSec <= 0.4 && obs.ttlSec > 0) {
        obs.visual.setAlpha(Math.max(0, obs.ttlSec / 0.4));
      }
      if (obs.ttlSec <= 0) {
        obs.visual.destroy();
        this.obstacles.splice(i, 1);
      }
    }
  }

  public clearBossObstacles(): void {
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const obs = this.obstacles[i];
      if (obs.bossOwned) {
        obs.visual.destroy();
        this.obstacles.splice(i, 1);
      }
    }
  }

  public spawnBonusPickup(kind: ItemKind, x: number, y: number): PickupEntity {
    const entity = this.addPickup(kind, x, y);
    entity.visual.setData('dropping', true);
    entity.visual.setY(y - 70).setScale(0.5);
    this.scene.tweens.add({
      targets: entity.visual,
      y,
      scaleX: 1.12,
      scaleY: 1.12,
      duration: 380,
      ease: 'Bounce.Out',
      onComplete: () => {
        entity.visual.setScale(1);
        entity.visual.setData('dropping', false);
      },
    });
    return entity;
  }

  /**
   * Used by the `road_construction` random event: seals top or bottom half of the road ahead
   * with construction barriers, leaving a clear merge taper and shared single corridor.
   */
  public spawnRoadConstructionZone(
    startX: number,
    segmentId: number,
    blockedSide: 'top' | 'bottom',
  ): ConstructionZoneInfo | null {
    const seg = this.getSegmentById(segmentId);
    if (!seg) return null;

    const evCfg = this.tuning.events.road_construction;
    const endX = Math.min(seg.endX - 100, startX + evCfg.zoneLengthPx);
    if (endX - startX < 360) return null;

    const totalH = seg.playableBottom - seg.playableTop;
    const blockedH = Math.min(
      totalH * evCfg.blockedFraction,
      totalH - this.tuning.obstacles.minPassableGap - 46,
    );
    const barrierSpec = this.tuning.obstacles.specs.construction_barrier;

    const openTop =
      blockedSide === 'top' ? seg.playableTop + blockedH : seg.playableTop;
    const openBottom =
      blockedSide === 'top' ? seg.playableBottom : seg.playableBottom - blockedH;

    // Boundary line of barriers sealing the blocked half
    const wallY =
      blockedSide === 'top'
        ? openTop - barrierSpec.height / 2
        : openBottom + barrierSpec.height / 2;

    // Clear existing pre-placed obstacles inside the newly-narrowed open lane so it stays fair
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const obs = this.obstacles[i];
      if (obs.x >= startX - 40 && obs.x <= endX + 40) {
        obs.visual.destroy();
        this.obstacles.splice(i, 1);
      }
    }

    // Taper barriers leading smoothly from road edge to wallY
    const taperSteps = 3;
    const taperStart = startX;
    for (let s = 0; s < taperSteps; s++) {
      const t = (s + 0.5) / taperSteps;
      const tx = taperStart + t * evCfg.taperLengthPx;
      const edgeY =
        blockedSide === 'top'
          ? seg.playableTop + barrierSpec.height / 2
          : seg.playableBottom - barrierSpec.height / 2;
      const ty = Phaser.Math.Linear(edgeY, wallY, t);
      this.addObstacle('construction_barrier', tx, ty, segmentId, '封路施工', true);
    }

    // Continuous wall of barriers
    for (
      let bx = startX + evCfg.taperLengthPx + barrierSpec.width / 2;
      bx <= endX - barrierSpec.width / 2;
      bx += barrierSpec.width + 6
    ) {
      this.addObstacle('construction_barrier', bx, wallY, segmentId, '封路施工', true);
    }

    // Visual shaded construction overlay over the sealed zone
    this.constructionOverlay?.destroy();
    const g = this.scene.add.graphics().setDepth(3);
    g.fillStyle(0xf59e0b, 0.14);
    if (blockedSide === 'top') {
      g.fillRect(startX + evCfg.taperLengthPx, seg.playableTop, endX - startX - evCfg.taperLengthPx, blockedH);
    } else {
      g.fillRect(startX + evCfg.taperLengthPx, openBottom, endX - startX - evCfg.taperLengthPx, blockedH);
    }
    this.constructionOverlay = g;

    return {
      startX,
      endX,
      openTop,
      openBottom,
      blockedSide,
    };
  }

  public clearConstructionZone(): void {
    this.constructionOverlay?.destroy();
    this.constructionOverlay = undefined;
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const obs = this.obstacles[i];
      if (obs.temporary && obs.kind === 'construction_barrier') {
        obs.visual.destroy();
        this.obstacles.splice(i, 1);
      }
    }
  }

  private populateSegmentPickups(seg: SegmentRuntime): void {
    const count = this.rng.between(seg.items.countMin, seg.items.countMax);
    if (count <= 0 || seg.items.pool.length === 0) return;

    const minX =
      seg.mechanicType === 'subway_boss' && seg.bossArena
        ? seg.startX + seg.bossArena.bottleneckWidth + 80
        : seg.startX + 320;
    const maxX =
      seg.mechanicType === 'subway_boss'
        ? this.bossGateX - 180
        : seg.endX - 280;

    const step = (maxX - minX) / Math.max(1, count);
    for (let i = 0; i < count; i++) {
      const kind: ItemKind =
        this.rng.pick(seg.items.pool) ?? seg.items.pool[0];
      const spec = this.tuning.items.specs[kind];

      for (let attempt = 0; attempt < 20; attempt++) {
        const x = this.rng.floatBetween(minX + i * step, minX + (i + 1) * step);
        const y = this.rng.floatBetween(
          seg.playableTop + 42,
          seg.playableBottom - 42,
        );
        if (!this.overlapsAnyObstacle(x, y, spec.size + 18, spec.size + 18)) {
          this.addPickup(kind, x, y);
          break;
        }
      }
    }
  }

  private overlapsAnyObstacle(x: number, y: number, w: number, h: number): boolean {
    for (const obs of this.obstacles) {
      if (
        Math.abs(x - obs.x) < (w + obs.width) / 2 &&
        Math.abs(y - obs.y) < (h + obs.height) / 2
      ) {
        return true;
      }
    }
    return false;
  }

  private addPickup(kind: ItemKind, x: number, y: number): PickupEntity {
    const spec = this.tuning.items.specs[kind];
    const container = this.scene.add
      .container(x, y)
      .setDepth(depthFromFootY(y + spec.size / 2));

    // Glowing halo ring
    const halo = this.scene.add
      .circle(0, 0, spec.size * 0.72, hexToNumber(spec.accentColor), 0.22)
      .setStrokeStyle(2, hexToNumber(spec.accentColor), 0.85);
    container.add(halo);

    if (hasTexture(this.scene, spec.sprite)) {
      const frame = this.scene.textures.getFrame(spec.sprite);
      const dispH = spec.size + 4;
      const dispW =
        frame && frame.height > 0
          ? Math.round((dispH * frame.width) / frame.height)
          : spec.size;
      const img = this.scene.add
        .image(0, 0, spec.sprite)
        .setDisplaySize(dispW, dispH);
      container.add(img);
    } else {
      const badge = this.scene.add
        .circle(0, 0, spec.size / 2, hexToNumber(spec.color))
        .setStrokeStyle(2, 0x0f172a);
      const label = this.scene.add
        .text(0, 0, spec.name, {
          fontSize: '11px',
          fontStyle: 'bold',
          color: '#0f172a',
        })
        .setOrigin(0.5);
      container.add([badge, label]);
    }

    const entity: PickupEntity = {
      id: this.nextPickupId++,
      kind,
      x,
      y,
      size: spec.size,
      collected: false,
      visual: container,
      bobPhase: this.rng.next() * Phaser.Math.TAU,
    };
    this.pickups.push(entity);
    return entity;
  }

  public updatePickups(dtSec: number): void {
    for (const p of this.pickups) {
      if (p.collected) continue;
      p.bobPhase += dtSec * 3.8;
      if (!p.visual.getData('dropping')) {
        p.visual.setY(p.y + Math.sin(p.bobPhase) * 4);
      }
    }
  }

  public unlockBossGate(): void {
    if (this.bossGateUnlocked) return;
    this.bossGateUnlocked = true;
    if (this.bossGateBarRect) {
      this.bossGateBarRect.setFillStyle(0x4ade80, 0.25).setStrokeStyle(2, 0x4ade80);
    }
    if (this.bossGateStatusText) {
      this.bossGateStatusText
        .setText(linesConfig.ui.bossGateOpen)
        .setStyle({
          color: '#052e16',
          backgroundColor: '#4ade80ee',
        });
    }
    if (this.bossGateBarrier) {
      this.scene.tweens.add({
        targets: this.bossGateBarRect,
        alpha: 0,
        duration: 450,
      });
    }
  }

  public resetBossGate(): void {
    this.bossGateUnlocked = false;
    if (this.bossGateBarRect) {
      this.scene.tweens.killTweensOf(this.bossGateBarRect);
      this.bossGateBarRect
        .setAlpha(1)
        .setFillStyle(0xef4444, 0.72)
        .setStrokeStyle(2, 0xfef08a);
    }
    if (this.bossGateStatusText) {
      this.bossGateStatusText
        .setText(this.bossGateLockedText)
        .setStyle({
          color: '#fef08a',
          backgroundColor: '#7f1d1dee',
        });
    }
  }

  public isBossGateUnlocked(): boolean {
    return this.bossGateUnlocked;
  }

  public getSegmentAtX(x: number): SegmentRuntime {
    for (const seg of this.segments) {
      if (x >= seg.startX && x < seg.endX) {
        return seg;
      }
    }
    return this.segments[this.segments.length - 1];
  }

  public getSegmentById(id: number): SegmentRuntime | undefined {
    return this.segments.find((s) => s.id === id);
  }

  public getPlayableBoundsAtX(x: number): { top: number; bottom: number } {
    const halfTrans = this.tuning.world.boundaryTransitionWidth / 2;
    for (let i = 0; i < this.segments.length - 1; i++) {
      const curr = this.segments[i];
      const next = this.segments[i + 1];
      const boundaryX = curr.endX;
      if (x >= boundaryX - halfTrans && x <= boundaryX + halfTrans) {
        const t = (x - (boundaryX - halfTrans)) / (halfTrans * 2);
        return {
          top: Phaser.Math.Linear(curr.playableTop, next.playableTop, t),
          bottom: Phaser.Math.Linear(curr.playableBottom, next.playableBottom, t),
        };
      }
    }
    const seg = this.getSegmentAtX(x);
    return { top: seg.playableTop, bottom: seg.playableBottom };
  }

  /**
   * Bottom-aligned ground-contact collision box for static obstacles so tall sprites
   * (courier trike, construction barriers, parked bikes) only block their lower footprint.
   */
  public getObstacleHitbox(obs: StaticObstacleEntity): Phaser.Geom.Rectangle {
    const scaleYMap: Record<ObstacleKind, number> = {
      shared_bike: 0.56,
      parked_ebike: 0.54,
      construction_barrier: 0.52,
      courier_trike: 0.50,
      dropped_cargo: 0.62,
      queue: 0.56,
    };
    const scaleXMap: Record<ObstacleKind, number> = {
      shared_bike: 0.86,
      parked_ebike: 0.84,
      construction_barrier: 0.92,
      courier_trike: 0.86,
      dropped_cargo: 0.88,
      queue: 0.90,
    };
    const w = obs.width * (scaleXMap[obs.kind] ?? 0.88);
    const h = obs.height * (scaleYMap[obs.kind] ?? 0.56);
    const footY = obs.y + obs.height / 2;
    return new Phaser.Geom.Rectangle(obs.x - w / 2, footY - h, w, h);
  }

  /**
   * Resolves AABB collision between the player and all static obstacles (and locked Boss gate).
   */
  public resolvePlayerCollisions(
    x: number,
    y: number,
    halfW: number,
    halfH: number,
  ): { x: number; y: number } {
    let outX = x;
    let outY = y;

    // Locked Boss gate acts as solid wall before 3 sweeps are cleared
    if (!this.bossGateUnlocked && this.bossGateX > 0) {
      const gateLimitX = this.bossGateX - 10 - halfW;
      if (outX > gateLimitX) {
        outX = gateLimitX;
      }
    }

    for (const obs of this.obstacles) {
      const box = this.getObstacleHitbox(obs);
      const ox = box.centerX;
      const oy = box.centerY;
      const ohw = box.width / 2;
      const ohh = box.height / 2;

      const dx = outX - ox;
      const dy = outY - oy;
      const overlapX = halfW + ohw - Math.abs(dx);
      const overlapY = halfH + ohh - Math.abs(dy);

      if (overlapX > 0 && overlapY > 0) {
        if (overlapX < overlapY) {
          outX += dx >= 0 ? overlapX : -overlapX;
        } else {
          outY += dy >= 0 ? overlapY : -overlapY;
        }
      }
    }

    return { x: outX, y: outY };
  }

  public destroyAll(): void {
    this.constructionOverlay?.destroy();
    this.constructionOverlay = undefined;
    for (const obs of this.obstacles) {
      obs.visual.destroy();
    }
    this.obstacles.length = 0;
    for (const p of this.pickups) {
      p.visual.destroy();
    }
    this.pickups.length = 0;
  }
}
