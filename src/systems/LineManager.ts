import Phaser from 'phaser';
import rawLines from '../config/lines.json';
import type { BikeId, LineEntry, LineLocation, LinesConfig } from '../types';

export const linesConfig = rawLines as LinesConfig;

function pickRandom<T>(arr: T[]): T | undefined {
  if (arr.length === 0) return undefined;
  return arr[Math.floor(Math.random() * arr.length)];
}

export function getEntriesByLocation(location: LineLocation): LineEntry[] {
  return linesConfig.entries.filter((e) => e.location === location);
}

export function getLoadingTip(): string {
  const tips = getEntriesByLocation('loading_tip');
  return pickRandom(tips)?.text ?? '';
}

export function getPlayerMonologue(): string {
  const entries = getEntriesByLocation('player_monologue');
  return pickRandom(entries)?.text ?? '';
}

export function getRiderLine(bikeId: BikeId): string {
  if (bikeId === 'boss') {
    const bossEntries = getEntriesByLocation('boss_line');
    return pickRandom(bossEntries)?.text ?? '';
  }
  if (bikeId === 'delivery') {
    const delEntries = getEntriesByLocation('delivery_rider_line');
    return pickRandom(delEntries)?.text ?? '';
  }
  const riderEntries = getEntriesByLocation('rider_line');
  const exact = riderEntries.filter((e) => e.bikeIds?.includes(bikeId));
  return (pickRandom(exact) ?? pickRandom(riderEntries))?.text ?? '';
}

export function getSignText(location: 'sign_crosswalk' | 'sign_bike_lane'): string {
  const entries = getEntriesByLocation(location);
  return entries[0]?.text ?? '';
}

export function getResultRoast(nearMiss: number): string {
  const entries = getEntriesByLocation('result_roast');
  const template = pickRandom(entries)?.text ?? '';
  return template.replace(/\{nearMiss\}/g, String(nearMiss));
}

export function getSafetyFooter(): string {
  const entries = getEntriesByLocation('safety_footer');
  return entries[0]?.text ?? '';
}

export interface SpeechBubbleOptions {
  x: number;
  y: number;
  maxWidth?: number;
  bgColor?: number;
  strokeColor?: number;
  textColor?: string;
  fontSize?: string;
  depth?: number;
}

/**
 * Builds a comic speech bubble container anchored above the target (y is the bubble center).
 */
export function buildSpeechBubble(
  scene: Phaser.Scene,
  text: string,
  options: SpeechBubbleOptions,
): Phaser.GameObjects.Container {
  const maxWidth = options.maxWidth ?? 230;
  const bgColor = options.bgColor ?? 0xffffff;
  const strokeColor = options.strokeColor ?? 0x0f172a;
  const textColor = options.textColor ?? '#0f172a';
  const fontSize = options.fontSize ?? '13px';

  const container = scene.add.container(options.x, options.y);
  if (options.depth !== undefined) {
    container.setDepth(options.depth);
  }

  const label = scene.add
    .text(0, 0, text, {
      fontSize,
      fontStyle: 'bold',
      color: textColor,
      align: 'center',
      wordWrap: { width: maxWidth, useAdvancedWrap: true },
    })
    .setOrigin(0.5);

  const padX = 10;
  const padY = 6;
  const boxW = Math.max(56, label.width + padX * 2);
  const boxH = Math.max(26, label.height + padY * 2);

  const g = scene.add.graphics();
  g.fillStyle(bgColor, 0.96);
  g.lineStyle(2, strokeColor, 1);
  g.fillRoundedRect(-boxW / 2, -boxH / 2, boxW, boxH, 8);
  g.strokeRoundedRect(-boxW / 2, -boxH / 2, boxW, boxH, 8);

  // Small tail pointing down toward the speaker
  g.fillStyle(bgColor, 0.96);
  g.fillTriangle(-6, boxH / 2 - 1, 6, boxH / 2 - 1, 0, boxH / 2 + 8);
  g.lineStyle(2, strokeColor, 1);
  g.lineBetween(-6, boxH / 2, 0, boxH / 2 + 8);
  g.lineBetween(6, boxH / 2, 0, boxH / 2 + 8);

  container.add([g, label]);
  return container;
}
