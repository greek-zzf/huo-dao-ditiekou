import Phaser from 'phaser';
import type {
  ItemKind,
  LaneInfo,
  ObstacleKind,
  ObstacleSpec,
  PickupEntity,
  SegmentConfig,
  SegmentRuntime,
  StaticObstacleEntity,
  TuningConfig,
} from '../types';
import { depthFromFootY, hexToNumber } from '../types';
import { hasTexture, playSfx } from './AssetManager';
import { getSignText, linesConfig } from './LineManager';
import { BossParkingArena } from './parking/BossParkingArena';
import { ParkingSea } from './parking/ParkingSea';
import { addText } from './TextStyle';
import { Rng } from './SeededRandom';

type TransitionPropKey =
  | 'prop_lamp_post'
  | 'prop_street_tree'
  | 'prop_fence'
  | 'prop_sign_post';

type GroundDecalKind = 'curb_ramp' | 'crosswalk_stripes' | 'manhole';

interface SeamPlan {
  topProp: TransitionPropKey;
  bottomProp: TransitionPropKey;
  groundDecal: GroundDecalKind;
  signPlacement: 'top' | 'bottom' | 'extra_top';
  signText: string;
}

const SEAM_HALF_WIDTH = 80;
// Light pavement next to dark asphalt (or the reverse) blends into a grey haze over 160px,
// so high-contrast junctions use a narrower crossfade plus a drawn curb line.
const SEAM_HALF_WIDTH_HIGH_CONTRAST = 48;
const SEAM_CONTRAST_THRESHOLD = 0.22;
// Road signs at junctions are drawn in code so the text can always be read (>= 16px).
const ROAD_SIGN_FONT_PX = 20;
const ROAD_SIGN_BOARD_H = 38;
const ROAD_SIGN_PAD_X = 16;
const ROAD_SIGN_MAX_POST_H = 46;
const TOP_HUD_HEIGHT = 84;
const COMMERCIAL_MECHANICS = new Set<string>(['huaqiangbei', 'lockers', 'stalls', 'market']);

const TRANSITION_PROP_SPECS: Record<TransitionPropKey, { width: number; height: number }> = {
  // Logical 1x sizes (0.5x of the 2x asset spec in docs/next-version-plan.md)
  prop_lamp_post: { width: 40, height: 180 },
  prop_street_tree: { width: 110, height: 150 },
  prop_fence: { width: 160, height: 80 },
  prop_sign_post: { width: 100, height: 110 },
};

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

  /** Moving-gap parking rows (第 4 段 电鸡停车海), if this route has them. */
  public parkingSea?: ParkingSea;
  /** Parked-bike Boss arena, if this route has one. */
  public bossParking?: BossParkingArena;

  private bossGateBarrier?: Phaser.GameObjects.Container;
  private bossGateBarRect?: Phaser.GameObjects.Rectangle;
  private bossGateStatusText?: Phaser.GameObjects.Text;
  private bossGateLockedText = linesConfig.ui.bossGateLocked;
  private bossGateUnlocked = false;
  private constructionOverlay?: Phaser.GameObjects.Graphics;

  private nextObstacleId = 1;
  private nextPickupId = 1;
  private readonly seamTextureKeys: string[] = [];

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
      const bgKey = this.resolveBgKey(seg);
      if (bgKey) {
        this.scene.add
          .tileSprite(seg.startX, 0, seg.width, worldH, bgKey)
          .setOrigin(0, 0)
          .setDepth(0);
      } else {
        this.drawSegmentGreybox(seg, worldH);
      }
    }

    // Smooth crossfades, flat ground decals, non-colliding transition props & road signs at every junction
    this.buildSegmentSeams(worldH);

    // Always render interactive / structural markers (traffic lights, road signs, subway gate)
    for (const seg of this.segments) {
      this.drawSegmentLandmarks(seg, worldH);
    }

    // Generate static obstacles & random pickups across all segments
    for (const seg of this.segments) {
      this.populateSegmentObstacles(seg);
      this.populateSegmentPickups(seg);
    }
  }

  private resolveBgKey(seg: SegmentConfig): string | null {
    if (hasTexture(this.scene, seg.bgSprite)) return seg.bgSprite;
    if (seg.bgFallbackSprite && hasTexture(this.scene, seg.bgFallbackSprite)) {
      return seg.bgFallbackSprite;
    }
    return null;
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
            addText(this.scene, bx + maxW / 2, yStart + height - 22, lbl, {
              fontSize: '12px',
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
        addText(this.scene, cx, seg.playableTop - 16, '▼ 拐角', {
          fontSize: '12px',
          color: '#94a3b8',
        })
          .setOrigin(0.5)
          .setDepth(2);
        addText(this.scene, cx, seg.playableBottom + 16, '▲ 拐角', {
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
          addText(this.scene, sx + 90, 96 + (seg.playableTop - 104) / 2, stalls[sIdx % stalls.length], {
            fontSize: '15px',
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
        addText(this.scene, bx + 95, 90 + (seg.playableTop - 98) / 2, boothLabels[idx % boothLabels.length], {
          fontSize: '14px',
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

        addText(this.scene, bx + 98, 112, lockerNames[idx % lockerNames.length], {
          fontSize: '13px',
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
  }

  private resolveSeamPlan(curr: SegmentRuntime, next: SegmentRuntime): SeamPlan {
    const nextLabel = next.shortName || next.name;
    const aheadText = `前方：${nextLabel}`;

    if (next.mechanicType === 'subway_boss') {
      return {
        topProp: 'prop_sign_post',
        bottomProp: 'prop_street_tree',
        groundDecal: 'curb_ramp',
        signPlacement: 'top',
        signText: '地铁站 →',
      };
    }

    if (curr.mechanicType === 'village_alley' && next.mechanicType === 'sidewalk') {
      return {
        topProp: 'prop_fence',
        bottomProp: 'prop_street_tree',
        groundDecal: 'curb_ramp',
        signPlacement: 'extra_top',
        signText: aheadText,
      };
    }

    if (curr.mechanicType === 'sidewalk' && next.mechanicType === 'crosswalk') {
      return {
        topProp: 'prop_lamp_post',
        bottomProp: 'prop_sign_post',
        groundDecal: 'crosswalk_stripes',
        signPlacement: 'bottom',
        signText: aheadText,
      };
    }

    if (curr.mechanicType === 'crosswalk' && COMMERCIAL_MECHANICS.has(next.mechanicType)) {
      return {
        topProp: 'prop_street_tree',
        bottomProp: 'prop_lamp_post',
        groundDecal: 'manhole',
        signPlacement: 'extra_top',
        signText: aheadText,
      };
    }

    return {
      topProp: 'prop_lamp_post',
      bottomProp: 'prop_street_tree',
      groundDecal: 'curb_ramp',
      signPlacement: 'extra_top',
      signText: aheadText,
    };
  }

  private buildSegmentSeams(worldH: number): void {
    for (let i = 0; i < this.segments.length - 1; i++) {
      const curr = this.segments[i];
      const next = this.segments[i + 1];
      const boundaryX = curr.endX;
      const safeTop = Math.min(curr.playableTop, next.playableTop);
      const safeBottom = Math.max(curr.playableBottom, next.playableBottom);
      const plan = this.resolveSeamPlan(curr, next);

      // 1. Gradient crossfade around the boundary (narrower + curb line when the two grounds contrast strongly)
      const walkTop = Math.max(curr.playableTop, next.playableTop);
      const walkBottom = Math.min(curr.playableBottom, next.playableBottom);
      const contrast = this.measureSeamContrast(curr, next, walkTop, walkBottom, worldH);
      const highContrast = contrast !== null && Math.abs(contrast) >= SEAM_CONTRAST_THRESHOLD;
      const halfW = highContrast ? SEAM_HALF_WIDTH_HIGH_CONTRAST : SEAM_HALF_WIDTH;
      this.drawSeamBackgroundBlend(curr, next, boundaryX, worldH, halfW);
      if (highContrast && contrast !== null) {
        this.drawSeamCurbLine(boundaryX, walkTop, walkBottom, contrast > 0 ? 'right' : 'left');
      }

      // 2. Flat ground decal inside walkable zone (zero collision)
      this.drawSeamGroundDecal(plan.groundDecal, boundaryX, safeTop, safeBottom);

      // 3. Non-walkable transition props (zero collision)
      const topFootY = Math.max(TOP_HUD_HEIGHT + 40, safeTop - 4);
      const bottomFootY = worldH - 4;
      const topBandH = Math.max(64, topFootY - TOP_HUD_HEIGHT);
      const bottomBandH = Math.max(64, bottomFootY - safeBottom - 2);

      if (plan.signPlacement === 'extra_top') {
        // Prop on the left of the junction, road sign on the right, with a small gap so they never overlap
        const topSpec = TRANSITION_PROP_SPECS[plan.topProp];
        const topScale = Math.min(1, Math.max(0.45, topBandH / topSpec.height));
        const topW = topSpec.width * topScale;
        const signW = this.measureRoadSignWidth(plan.signText);
        this.placeTransitionProp(plan.topProp, boundaryX - topW / 2 - 8, topFootY, topBandH, 'top');
        this.placeTransitionProp('prop_sign_post', boundaryX + signW / 2 + 8, topFootY, topBandH, 'top', plan.signText);
      } else {
        this.placeTransitionProp(
          plan.topProp,
          boundaryX,
          topFootY,
          topBandH,
          'top',
          plan.signPlacement === 'top' ? plan.signText : undefined,
        );
      }

      this.placeTransitionProp(
        plan.bottomProp,
        boundaryX,
        bottomFootY,
        bottomBandH,
        'bottom',
        plan.signPlacement === 'bottom' ? plan.signText : undefined,
      );
    }
  }

  private renderSegmentStripToCanvas(
    seg: SegmentRuntime,
    startOffsetInSeg: number,
    width: number,
    height: number,
  ): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const bgKey = this.resolveBgKey(seg);
    if (bgKey) {
      const source = this.scene.textures.get(bgKey).getSourceImage() as
        | HTMLImageElement
        | HTMLCanvasElement
        | ImageBitmap
        | null;
      const texW = source ? (source.width as number) : 0;
      const texH = source ? (source.height as number) : 0;
      if (source && texW > 0 && texH > 0) {
        let u = ((startOffsetInSeg % texW) + texW) % texW;
        let dx = 0;
        while (dx < width) {
          const drawW = Math.min(texW - u, width - dx);
          ctx.drawImage(source, u, 0, drawW, Math.min(texH, height), dx, 0, drawW, height);
          dx += drawW;
          u = 0;
        }
        return canvas;
      }
    }

    // Greybox fallback strip so missing-texture segments also blend smoothly
    ctx.fillStyle = seg.sidewalkColor;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = seg.roadColor;
    ctx.fillRect(0, seg.playableTop, width, seg.playableBottom - seg.playableTop);
    ctx.fillStyle = seg.accentColor;
    ctx.globalAlpha = 0.45;
    ctx.fillRect(0, seg.playableTop - 1, width, 3);
    ctx.fillRect(0, seg.playableBottom - 2, width, 3);
    ctx.globalAlpha = 1;
    return canvas;
  }

  private drawSeamBackgroundBlend(
    curr: SegmentRuntime,
    next: SegmentRuntime,
    boundaryX: number,
    worldH: number,
    halfWidth: number = SEAM_HALF_WIDTH,
  ): void {
    const SEAM_HALF_WIDTH = halfWidth;
    const seamW = SEAM_HALF_WIDTH * 2;
    const key = `seam_blend_${curr.id}_${next.id}`;
    if (this.scene.textures.exists(key)) {
      this.scene.textures.remove(key);
    }

    const canvasTex = this.scene.textures.createCanvas(key, seamW, worldH);
    if (!canvasTex) return;
    this.seamTextureKeys.push(key);

    const ctx = canvasTex.getContext();
    if (!ctx) return;
    ctx.clearRect(0, 0, seamW, worldH);

    // Left half [0, SEAM_HALF_WIDTH): overlay `next` fading from 0 -> 0.5 over opaque `curr`
    const nextStrip = this.renderSegmentStripToCanvas(next, -SEAM_HALF_WIDTH, SEAM_HALF_WIDTH, worldH);
    if (nextStrip) {
      const nCtx = nextStrip.getContext('2d');
      if (nCtx) {
        const grad = nCtx.createLinearGradient(0, 0, SEAM_HALF_WIDTH, 0);
        // Smoothstep half-curve: u in [0, 1] maps to t = u * 0.5 eased smoothly at u=0
        grad.addColorStop(0.0, 'rgba(0,0,0,0)');
        grad.addColorStop(0.25, 'rgba(0,0,0,0.06)');
        grad.addColorStop(0.5, 'rgba(0,0,0,0.18)');
        grad.addColorStop(0.75, 'rgba(0,0,0,0.34)');
        grad.addColorStop(1.0, 'rgba(0,0,0,0.5)');
        nCtx.globalCompositeOperation = 'destination-in';
        nCtx.fillStyle = grad;
        nCtx.fillRect(0, 0, SEAM_HALF_WIDTH, worldH);
      }
      ctx.drawImage(nextStrip, 0, 0);
    }

    // Right half [SEAM_HALF_WIDTH, seamW): overlay `curr` fading from 0.5 -> 0 over opaque `next`
    const currStrip = this.renderSegmentStripToCanvas(curr, curr.width, SEAM_HALF_WIDTH, worldH);
    if (currStrip) {
      const cCtx = currStrip.getContext('2d');
      if (cCtx) {
        const grad = cCtx.createLinearGradient(0, 0, SEAM_HALF_WIDTH, 0);
        grad.addColorStop(0.0, 'rgba(0,0,0,0.5)');
        grad.addColorStop(0.25, 'rgba(0,0,0,0.34)');
        grad.addColorStop(0.5, 'rgba(0,0,0,0.18)');
        grad.addColorStop(0.75, 'rgba(0,0,0,0.06)');
        grad.addColorStop(1.0, 'rgba(0,0,0,0)');
        cCtx.globalCompositeOperation = 'destination-in';
        cCtx.fillStyle = grad;
        cCtx.fillRect(0, 0, SEAM_HALF_WIDTH, worldH);
      }
      ctx.drawImage(currStrip, SEAM_HALF_WIDTH, 0);
    }

    canvasTex.refresh();
    this.scene.add
      .image(boundaryX - SEAM_HALF_WIDTH, 0, key)
      .setOrigin(0, 0)
      .setDepth(0.4);
  }

  private drawSeamGroundDecal(
    decal: GroundDecalKind,
    boundaryX: number,
    safeTop: number,
    safeBottom: number,
  ): void {
    const g = this.scene.add.graphics().setDepth(0.8);
    const roadH = Math.max(80, safeBottom - safeTop);

    if (decal === 'curb_ramp') {
      // Flat sloped concrete curb transition strip (no border line cut, purely horizontal ground bevel)
      const rampW = 54;
      const left = boundaryX - rampW / 2;
      g.fillStyle(0x94a3b8, 0.28);
      g.fillRect(left, safeTop + 2, rampW, roadH - 4);
      g.fillStyle(0xe2e8f0, 0.18);
      g.fillRect(left + 4, safeTop + 2, 10, roadH - 4);
      g.fillStyle(0x334155, 0.22);
      g.fillRect(left + rampW - 10, safeTop + 2, 8, roadH - 4);
      // Subtle tactile ridges along ramp
      g.lineStyle(2, 0x0f172a, 0.2);
      for (let y = safeTop + 18; y < safeBottom - 12; y += 26) {
        g.lineBetween(left + 12, y, left + rampW - 12, y);
      }
    } else if (decal === 'crosswalk_stripes') {
      // Flat zebra bars bridging sidewalk into crosswalk
      const stripeW = 56;
      const stripeH = 20;
      const gap = 38;
      for (let y = safeTop + 16; y < safeBottom - stripeH - 8; y += gap) {
        g.fillStyle(0x0f172a, 0.22);
        g.fillRoundedRect(boundaryX - stripeW / 2 + 2, y + 2, stripeW, stripeH, 3);
        g.fillStyle(0xf8fafc, 0.68);
        g.fillRoundedRect(boundaryX - stripeW / 2, y, stripeW, stripeH, 3);
      }
    } else if (decal === 'manhole') {
      // Flat round cast-iron manhole covers placed cleanly on the road surface
      const ys = [safeTop + roadH * 0.24, safeTop + roadH * 0.54, safeTop + roadH * 0.82];
      const xOffsets = [-12, 18, -6];
      ys.forEach((my, idx) => {
        const mx = boundaryX + xOffsets[idx % xOffsets.length];
        g.fillStyle(0x334155, 0.72);
        g.fillEllipse(mx, my, 46, 28);
        g.lineStyle(2.5, 0x0f172a, 0.72);
        g.strokeEllipse(mx, my, 46, 28);
        g.lineStyle(1.5, 0x64748b, 0.65);
        g.strokeEllipse(mx, my, 32, 18);
        g.lineBetween(mx - 12, my - 4, mx + 12, my - 4);
        g.lineBetween(mx - 12, my + 4, mx + 12, my + 4);
      });
    }
  }

  private placeTransitionProp(
    key: TransitionPropKey,
    x: number,
    footY: number,
    availableHeight: number,
    side: 'top' | 'bottom',
    signText?: string,
  ): void {
    if (key === 'prop_sign_post' && signText) {
      this.placeRoadSign(x, footY, availableHeight, side, signText);
      return;
    }

    const spec = TRANSITION_PROP_SPECS[key];
    // Preserve aspect ratio while keeping props strictly inside non-walkable zones (and below top HUD)
    const scale = Math.min(1, Math.max(0.45, availableHeight / spec.height));
    const dispW = Math.round(spec.width * scale);
    const dispH = Math.round(spec.height * scale);

    // Decorative only: strictly non-colliding, never added to this.obstacles
    const depth = side === 'top' ? 17 : 38;
    const container = this.scene.add.container(x, footY).setDepth(depth);

    if (hasTexture(this.scene, key)) {
      // Keep the drawn art's own proportions (only the height comes from the spec) so it never stretches
      const src = this.scene.textures.get(key).getSourceImage() as { width: number; height: number };
      const imgW = src && src.height > 0 ? Math.round(dispH * (src.width / src.height)) : dispW;
      const img = this.scene.add
        .image(0, 0, key)
        .setOrigin(0.5, 1)
        .setDisplaySize(imgW, dispH);
      container.add(img);
    } else {
      this.buildTransitionPropPlaceholder(container, key, dispW, dispH);
    }
  }

  /** Average luminance (0..1) of `next` minus `curr` across the shared walkable band; null if unreadable. */
  private measureSeamContrast(
    curr: SegmentRuntime,
    next: SegmentRuntime,
    walkTop: number,
    walkBottom: number,
    worldH: number,
  ): number | null {
    const sampleW = 24;
    const top = Math.max(0, Math.round(walkTop));
    const h = Math.max(1, Math.round(walkBottom - walkTop));
    const lum = (seg: SegmentRuntime, offset: number): number | null => {
      const strip = this.renderSegmentStripToCanvas(seg, offset, sampleW, worldH);
      const ctx = strip?.getContext('2d');
      if (!ctx) return null;
      try {
        const data = ctx.getImageData(0, top, sampleW, h).data;
        let sum = 0;
        let n = 0;
        for (let i = 0; i < data.length; i += 16) {
          sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
          n++;
        }
        return n > 0 ? sum / n : null;
      } catch {
        return null;
      }
    };
    const a = lum(curr, curr.width - sampleW);
    const b = lum(next, 0);
    if (a === null || b === null) return null;
    return b - a;
  }

  /** Curb line at a light/dark junction; the shadow edge goes on the darker side. */
  private drawSeamCurbLine(
    boundaryX: number,
    walkTop: number,
    walkBottom: number,
    darkSide: 'left' | 'right',
  ): void {
    const g = this.scene.add.graphics().setDepth(0.7);
    const h = walkBottom - walkTop;
    g.fillStyle(0xd6d3d1, 0.95);
    g.fillRect(boundaryX - 4, walkTop, 8, h);
    g.fillStyle(0x1f2937, 0.5);
    g.fillRect(darkSide === 'left' ? boundaryX - 6 : boundaryX + 4, walkTop, 2, h);
    g.fillStyle(0xffffff, 0.55);
    g.fillRect(darkSide === 'left' ? boundaryX + 4 : boundaryX - 6, walkTop, 2, h);
  }

  private measureRoadSignWidth(text: string): number {
    const probe = addText(this.scene, -2000, -2000, text, { fontSize: `${ROAD_SIGN_FONT_PX}px` }, { shadow: false });
    const w = Math.ceil(probe.width);
    probe.destroy();
    return w + ROAD_SIGN_PAD_X * 2;
  }

  /**
   * Green road sign on two posts, sized to its text so it stays readable.
   * Always fits inside `availableHeight` (the band between the HUD / bottom edge and the walkable area).
   */
  private placeRoadSign(
    x: number,
    footY: number,
    availableHeight: number,
    side: 'top' | 'bottom',
    text: string,
  ): void {
    const boardW = this.measureRoadSignWidth(text);
    const boardH = ROAD_SIGN_BOARD_H;
    const postH = Phaser.Math.Clamp(availableHeight - boardH - 8, 10, ROAD_SIGN_MAX_POST_H);
    const boardTop = -(postH + boardH);
    const depth = side === 'top' ? 17 : 38;
    const container = this.scene.add.container(x, footY).setDepth(depth);
    const outline = 0x0f172a;

    const g = this.scene.add.graphics();
    const postW = 6;
    g.fillStyle(0x94a3b8, 1);
    g.lineStyle(2, outline, 1);
    for (const px of [-boardW * 0.3, boardW * 0.3]) {
      g.fillRect(px - postW / 2, -postH - 2, postW, postH + 2);
      g.strokeRect(px - postW / 2, -postH - 2, postW, postH + 2);
    }
    g.fillStyle(0x0f172a, 0.25);
    g.fillRoundedRect(-boardW / 2 + 3, boardTop + 3, boardW, boardH, 6);
    g.fillStyle(0x15803d, 1);
    g.fillRoundedRect(-boardW / 2, boardTop, boardW, boardH, 6);
    g.lineStyle(3, outline, 1);
    g.strokeRoundedRect(-boardW / 2, boardTop, boardW, boardH, 6);
    g.lineStyle(2, 0xf8fafc, 0.95);
    g.strokeRoundedRect(-boardW / 2 + 4, boardTop + 4, boardW - 8, boardH - 8, 4);
    container.add(g);

    const label = addText(
      this.scene,
      0,
      boardTop + boardH / 2,
      text,
      {
        fontSize: `${ROAD_SIGN_FONT_PX}px`,
        color: '#ffffff',
        stroke: '#052e16',
        strokeThickness: 3,
        align: 'center',
      },
      { shadow: false },
    ).setOrigin(0.5);
    container.add(label);
  }

  private buildTransitionPropPlaceholder(
    container: Phaser.GameObjects.Container,
    key: TransitionPropKey,
    w: number,
    h: number,
  ): void {
    const g = this.scene.add.graphics();
    const outline = 0x0f172a;

    if (key === 'prop_lamp_post') {
      const poleW = Math.max(6, Math.round(w * 0.28));
      // Base plate
      g.fillStyle(0x334155, 1);
      g.fillRoundedRect(-w * 0.36, -10, w * 0.72, 10, 3);
      g.lineStyle(2, outline, 1);
      g.strokeRoundedRect(-w * 0.36, -10, w * 0.72, 10, 3);
      // Pole
      g.fillStyle(0x475569, 1);
      g.fillRect(-poleW / 2, -h + 16, poleW, h - 22);
      g.strokeRect(-poleW / 2, -h + 16, poleW, h - 22);
      // Lamp head & warm glow
      g.fillStyle(0x1e293b, 1);
      g.fillRoundedRect(-w * 0.45, -h, w * 0.9, 18, 6);
      g.strokeRoundedRect(-w * 0.45, -h, w * 0.9, 18, 6);
      g.fillStyle(0xfef08a, 0.92);
      g.fillEllipse(0, -h + 14, w * 0.56, 8);
    } else if (key === 'prop_street_tree') {
      // Square concrete tree pit
      const pitW = w * 0.68;
      const pitH = Math.max(18, h * 0.2);
      g.fillStyle(0x94a3b8, 1);
      g.fillRoundedRect(-pitW / 2, -pitH, pitW, pitH, 4);
      g.lineStyle(2.5, outline, 1);
      g.strokeRoundedRect(-pitW / 2, -pitH, pitW, pitH, 4);
      g.fillStyle(0x78350f, 0.85);
      g.fillRect(-pitW * 0.36, -pitH + 4, pitW * 0.72, pitH - 8);
      // Trunk
      const trunkW = Math.max(12, w * 0.16);
      g.fillStyle(0x92400e, 1);
      g.fillRect(-trunkW / 2, -h * 0.56, trunkW, h * 0.5);
      g.strokeRect(-trunkW / 2, -h * 0.56, trunkW, h * 0.5);
      // Canopy puffs
      g.fillStyle(0x22c55e, 1);
      g.fillCircle(0, -h * 0.66, w * 0.34);
      g.fillCircle(-w * 0.22, -h * 0.54, w * 0.24);
      g.fillCircle(w * 0.22, -h * 0.54, w * 0.24);
      g.lineStyle(3, outline, 1);
      g.strokeCircle(0, -h * 0.66, w * 0.34);
      g.strokeCircle(-w * 0.22, -h * 0.54, w * 0.24);
      g.strokeCircle(w * 0.22, -h * 0.54, w * 0.24);
      // Inner foliage fill to soften overlapping stroke arcs
      g.fillStyle(0x4ade80, 0.9);
      g.fillCircle(-w * 0.06, -h * 0.7, w * 0.24);
      g.fillStyle(0x22c55e, 1);
      g.fillCircle(0, -h * 0.56, w * 0.26);
    } else if (key === 'prop_fence') {
      // Blue-and-white striped construction fence (no text)
      const panelH = h * 0.74;
      const topY = -panelH - 10;
      // Legs
      g.fillStyle(0x334155, 1);
      g.fillRect(-w * 0.42, -14, 12, 14);
      g.fillRect(w * 0.42 - 12, -14, 12, 14);
      // Panel base
      g.fillStyle(0x2563eb, 1);
      g.fillRoundedRect(-w / 2, topY, w, panelH, 4);
      // White vertical stripes
      g.fillStyle(0xf8fafc, 1);
      const stripeCount = 4;
      const stripeW = w / (stripeCount * 2);
      for (let s = 0; s < stripeCount; s++) {
        g.fillRect(-w / 2 + (s * 2 + 1) * stripeW, topY + 4, stripeW, panelH - 8);
      }
      g.lineStyle(3, outline, 1);
      g.strokeRoundedRect(-w / 2, topY, w, panelH, 4);
      g.strokeRect(-w * 0.42, -14, 12, 14);
      g.strokeRect(w * 0.42 - 12, -14, 12, 14);
    } else if (key === 'prop_sign_post') {
      const postW = Math.max(8, Math.round(w * 0.1));
      const boardH = Math.round(h * 0.48);
      const boardTop = -h * 0.9;
      // Base
      g.fillStyle(0x475569, 1);
      g.fillRoundedRect(-w * 0.22, -8, w * 0.44, 8, 3);
      g.lineStyle(2, outline, 1);
      g.strokeRoundedRect(-w * 0.22, -8, w * 0.44, 8, 3);
      // Vertical post
      g.fillStyle(0x94a3b8, 1);
      g.fillRect(-postW / 2, boardTop + boardH - 2, postW, -boardTop - boardH - 2);
      g.strokeRect(-postW / 2, boardTop + boardH - 2, postW, -boardTop - boardH - 2);
      // Blank green rectangular signboard
      g.fillStyle(0x15803d, 1);
      g.fillRoundedRect(-w / 2, boardTop, w, boardH, 6);
      g.lineStyle(3, outline, 1);
      g.strokeRoundedRect(-w / 2, boardTop, w, boardH, 6);
      g.lineStyle(2, 0xf8fafc, 0.95);
      g.strokeRoundedRect(-w / 2 + 4, boardTop + 4, w - 8, boardH - 8, 4);
    }

    container.add(g);
  }

  private drawSegmentLandmarks(seg: SegmentRuntime, worldH: number): void {
    if (seg.signLocation === 'sign_bike_lane') {
      const signX = seg.startX + 440;
      const signY = seg.playableBottom + 26;
      const signText = seg.signText ?? getSignText('sign_bike_lane');
      this.scene.add
        .rectangle(signX, signY, Math.max(214, signText.length * 16 + 32), 34, 0x1d4ed8, 0.95)
        .setStrokeStyle(2, 0xffffff)
        .setDepth(4);
      addText(this.scene, signX, signY, signText, {
        fontSize: '14px',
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
        addText(this.scene, lane.centerX, arrowY, arrow, {
          fontSize: '18px',
          color: '#64748b',
        })
          .setOrigin(0.5)
          .setDepth(2);
      }

      // Safety island sign from segment override or lines.json
      const signText = getSignText('sign_crosswalk');
      addText(
        this.scene,
        medianStart + cw.medianWidth / 2,
        seg.playableTop + 26,
        seg.crosswalkTitle ?? '深南大道\n安全岛',
        {
          fontSize: '18px',
          color: '#facc15',
          align: 'center',
          backgroundColor: '#0f172abb',
          padding: { x: 8, y: 4 },
        },
      )
        .setOrigin(0.5, 0)
        .setDepth(4);

      addText(this.scene, medianStart + cw.medianWidth / 2, seg.playableBottom - 34, signText, {
        fontSize: '14px',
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

        addText(this.scene, this.finishX + 96, midY, '地铁口\n闸机', {
          fontSize: '26px',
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
        addText(this.scene, signX - badgeW / 2, signY, badgeText, {
          fontSize: '15px',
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
      const statusText = addText(this.scene, -16, -gateH / 2 + 26, this.bossGateLockedText, {
        fontSize: '14px',
        color: '#fef08a',
        backgroundColor: '#7f1d1dee',
        padding: { x: 8, y: 4 },
      }).setOrigin(1, 0.5);
      barrier.add([barRect, statusText]);
      this.bossGateBarrier = barrier;
      this.bossGateBarRect = barRect;
      this.bossGateStatusText = statusText;
      this.bossGateUnlocked = false;
    }

    // Subtle top/bottom world frame note on Seg 1 start
    if (seg.id === 1) {
      addText(this.scene, 84, (seg.playableTop + seg.playableBottom) / 2, seg.startLabel ?? '出租屋\n出发', {
        fontSize: '15px',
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
      if (seg.bossArena.parkedArena) {
        this.bossParking = new BossParkingArena(this.scene, this, seg);
      }
      return;
    }

    if (seg.mechanicType === 'parking_sea' && seg.parking) {
      this.parkingSea = new ParkingSea(
        this.scene,
        this,
        seg,
        seg.parking,
        this.rng.fork(`parking:seg-${seg.id}`),
      );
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

  public canPlaceObstacle(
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

      const tag = addText(
        this.scene,
        0,
        kind === 'queue' ? spec.height / 2 - 11 : 0,
        labelOverride ?? spec.label,
        {
          fontSize: kind === 'shared_bike' || kind === 'parked_ebike' ? '10px' : '11px',
          color: '#ffffff',
          stroke: '#0f172a',
          strokeThickness: 3,
        },
      ).setOrigin(0.5);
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

  public getObstacleSpec(kind: ObstacleKind): ObstacleSpec {
    return this.tuning.obstacles.specs[kind];
  }

  public removeObstacle(target: StaticObstacleEntity): void {
    const idx = this.obstacles.indexOf(target);
    if (idx >= 0) this.obstacles.splice(idx, 1);
    target.visual.destroy();
  }

  /** Stops an obstacle from blocking right away, then fades its picture out. */
  public fadeOutObstacle(target: StaticObstacleEntity, durationMs: number): void {
    const idx = this.obstacles.indexOf(target);
    if (idx >= 0) this.obstacles.splice(idx, 1);
    this.scene.tweens.add({
      targets: target.visual,
      alpha: 0,
      x: target.x + 60,
      duration: durationMs,
      onComplete: () => target.visual.destroy(),
    });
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
      const tag = addText(this.scene, 0, 0, spec.label, {
        fontSize: '11px',
        color: '#ffffff',
        stroke: '#0f172a',
        strokeThickness: 3,
      }).setOrigin(0.5);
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
        if (this.parkingSea?.isNearRow(x, 40)) continue;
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
      const label = addText(
        this.scene,
        0,
        0,
        spec.name,
        {
          fontSize: '11px',
          color: '#0f172a',
        },
        { outline: false, shadow: false },
      ).setOrigin(0.5);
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
          color: '#f0fdf4',
          backgroundColor: '#15803dee',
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
      ebike_fallen: 0.7,
      queue: 0.56,
    };
    const scaleXMap: Record<ObstacleKind, number> = {
      shared_bike: 0.86,
      parked_ebike: 0.84,
      construction_barrier: 0.92,
      courier_trike: 0.86,
      dropped_cargo: 0.88,
      ebike_fallen: 0.86,
      queue: 0.90,
    };
    if (obs.fallen) {
      const spec = this.tuning.obstacles.specs.ebike_fallen;
      const fw = spec.width * scaleXMap.ebike_fallen;
      const fh = spec.height * scaleYMap.ebike_fallen;
      return new Phaser.Geom.Rectangle(obs.x - fw / 2, obs.y + spec.height / 2 - fh, fw, fh);
    }
    const w = obs.width * (scaleXMap[obs.kind] ?? 0.88);
    const h = obs.height * (scaleYMap[obs.kind] ?? 0.56);
    const footY = obs.y + obs.height / 2;
    return new Phaser.Geom.Rectangle(obs.x - w / 2, footY - h, w, h);
  }

  /**
   * Resolves AABB collision between the player and all static obstacles (and locked Boss gate).
   */
  private copyObstacleVisual(obs: StaticObstacleEntity): Phaser.GameObjects.Container {
    const copy = this.scene.add.container(obs.visual.x, obs.visual.y);
    for (const child of obs.visual.list) {
      if (!(child instanceof Phaser.GameObjects.Image)) continue;
      copy.add(
        this.scene.add
          .image(child.x, child.y, child.texture.key)
          .setDisplaySize(child.displayWidth, child.displayHeight)
          .setTint(child.tintTopLeft)
          .setFlipX(child.flipX),
      );
    }
    return copy;
  }

  /** Removes loose things the raging player runs into and returns them, so they can be sent flying. */
  public takeKickableObstacles(
    box: Phaser.Geom.Rectangle,
    includeRows: boolean,
  ): Array<{ x: number; height: number; visual: Phaser.GameObjects.Container }> {
    const kicked: Array<{ x: number; height: number; visual: Phaser.GameObjects.Container }> = [];
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const obs = this.obstacles[i];
      // People in a queue are not things
      if (obs.ghost || obs.kicked || obs.bossOwned || obs.kind === 'queue') continue;
      if (obs.rowOwned && !includeRows) continue;
      if (!Phaser.Geom.Intersects.RectangleToRectangle(box, this.getObstacleHitbox(obs))) continue;
      if (obs.rowOwned) {
        // The row keeps its slot, so only a copy of the picture flies off
        const visual = this.copyObstacleVisual(obs);
        obs.kicked = true;
        obs.visual.setVisible(false);
        kicked.push({ x: obs.x, height: obs.height, visual });
        continue;
      }
      this.obstacles.splice(i, 1);
      kicked.push(obs);
    }
    return kicked;
  }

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
      if (obs.ghost || obs.kicked) continue;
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
    for (const key of this.seamTextureKeys) {
      if (this.scene.textures.exists(key)) {
        this.scene.textures.remove(key);
      }
    }
    this.seamTextureKeys.length = 0;
    this.parkingSea?.destroy();
    this.parkingSea = undefined;
    this.bossParking?.destroy();
    this.bossParking = undefined;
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
