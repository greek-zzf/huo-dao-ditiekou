import Phaser from 'phaser';
import rawLines from '../config/lines.json';
import type { BikeId, LineEntry, LineLocation, LinesConfig } from '../types';
import { addText } from './TextStyle';

export const linesConfig = rawLines as LinesConfig;

function pickRandom<T>(arr: T[]): T | undefined {
  if (arr.length === 0) return undefined;
  return arr[Math.floor(Math.random() * arr.length)];
}

export function getEntriesByLocation(location: LineLocation): LineEntry[] {
  return linesConfig.entries.filter((e) => e.location === location);
}

function filterByRoute(entries: LineEntry[], routeId?: string): LineEntry[] {
  if (!routeId) {
    return entries.filter((e) => !e.routeIds || e.routeIds.length === 0);
  }
  const routeScoped = entries.filter((e) => e.routeIds?.includes(routeId));
  if (routeScoped.length > 0) return routeScoped;
  return entries.filter((e) => !e.routeIds || e.routeIds.length === 0);
}

export function getLoadingTip(): string {
  const tips = getEntriesByLocation('loading_tip');
  return pickRandom(tips)?.text ?? '';
}

export function getPlayerMonologue(routeId?: string): string {
  const entries = getEntriesByLocation('player_monologue');
  const pool = filterByRoute(entries, routeId);
  return (pickRandom(pool) ?? pickRandom(entries))?.text ?? '';
}

export function getRiderLine(bikeId: BikeId, isBoss = false, routeId?: string): string {
  if (isBoss) {
    const bossEntries = getEntriesByLocation('boss_line');
    const exact = bossEntries.filter((e) => e.bikeIds?.includes(bikeId));
    const scoped = filterByRoute(exact.length > 0 ? exact : bossEntries, routeId);
    return (pickRandom(scoped) ?? pickRandom(bossEntries))?.text ?? '';
  }
  if (bikeId === 'delivery') {
    if (routeId) {
      const routeDeliveryEntries = getEntriesByLocation('rider_line').filter(
        (e) => e.routeIds?.includes(routeId) && e.bikeIds?.includes('delivery'),
      );
      if (routeDeliveryEntries.length > 0) {
        return pickRandom(routeDeliveryEntries)?.text ?? '';
      }
    }
    const delEntries = getEntriesByLocation('delivery_rider_line');
    return pickRandom(delEntries)?.text ?? '';
  }
  const riderEntries = getEntriesByLocation('rider_line');
  const exactBike = riderEntries.filter((e) => e.bikeIds?.includes(bikeId));
  const routeExact = routeId
    ? exactBike.filter((e) => e.routeIds?.includes(routeId))
    : exactBike.filter((e) => !e.routeIds || e.routeIds.length === 0);
  if (routeExact.length > 0) return pickRandom(routeExact)?.text ?? '';
  if (routeId) {
    const routeAny = riderEntries.filter(
      (e) =>
        e.routeIds?.includes(routeId) &&
        (!e.bikeIds || e.bikeIds.includes(bikeId)),
    );
    if (routeAny.length > 0) return pickRandom(routeAny)?.text ?? '';
  }
  const globalExact = exactBike.filter((e) => !e.routeIds || e.routeIds.length === 0);
  return (
    pickRandom(globalExact) ??
    pickRandom(filterByRoute(riderEntries, routeId)) ??
    pickRandom(riderEntries)
  )?.text ?? '';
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
  maxCharsPerLine?: number;
  bgColor?: number;
  strokeColor?: number;
  textColor?: string;
  fontSize?: string;
  depth?: number;
}

export interface BubbleAvoidRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const CLAUSE_BREAK_RE = /[，。！？；]/;
const NO_LINE_START_RE = /^[，。！？；：、）】》,.!?;:\])]/;
const ATOMIC_NUM_UNIT_RE =
  /^\d+(?:[:.]\d+)?\s*(?:分钟|小时|个月|公里|千米|块钱|[\u4e00-\u9fffA-Za-z%])/;

function visualCharWidth(str: string): number {
  let width = 0;
  for (const ch of str) {
    width += ch.charCodeAt(0) <= 0x7f ? 0.56 : 1;
  }
  return width;
}

/**
 * Tokenizes bubble text into atomic pieces so numbers + units (e.g. "90 秒", "3 次")
 * are never split across lines, and closing punctuation stays attached to its token.
 */
function tokenizeBubbleText(text: string): string[] {
  const rawTokens: string[] = [];
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const numUnit = ATOMIC_NUM_UNIT_RE.exec(rest);
    if (numUnit) {
      rawTokens.push(numUnit[0]);
      i += numUnit[0].length;
      continue;
    }
    // Keep contiguous ASCII words/numbers together
    const asciiWord = /^[A-Za-z0-9]+/.exec(rest);
    if (asciiWord) {
      rawTokens.push(asciiWord[0]);
      i += asciiWord[0].length;
      continue;
    }
    rawTokens.push(text[i]);
    i += 1;
  }

  // Attach forbidden line-start punctuation to the preceding token
  const tokens: string[] = [];
  for (const tok of rawTokens) {
    if (tokens.length > 0 && NO_LINE_START_RE.test(tok)) {
      tokens[tokens.length - 1] += tok;
    } else {
      tokens.push(tok);
    }
  }
  return tokens;
}

/**
 * Formats bubble text with:
 * 1. Preferred breaks right after Chinese clause punctuation (，。！？；)
 * 2. Atomic number + unit tokens (e.g. "90 秒") that are never split across lines
 */
export function formatBubbleText(text: string, maxCharsPerLine = 13): string {
  const clean = text.trim();
  if (!clean || visualCharWidth(clean) <= maxCharsPerLine) {
    return clean;
  }

  const tokens = tokenizeBubbleText(clean);
  const lines: string[] = [];
  let idx = 0;

  while (idx < tokens.length) {
    // Check if the entire remaining text fits on one line
    const remStr = tokens.slice(idx).join('').trimStart();
    if (visualCharWidth(remStr) <= maxCharsPerLine) {
      lines.push(remStr);
      break;
    }

    // Find the furthest token index that fits within maxCharsPerLine,
    // and track the best clause-punctuation break within this line.
    let width = 0;
    let maxEnd = idx;
    let bestClauseEnd = -1;
    for (let j = idx; j < tokens.length; j++) {
      const tok = j === idx ? tokens[j].trimStart() : tokens[j];
      const w = visualCharWidth(tok);
      if (j > idx && width + w > maxCharsPerLine) {
        break;
      }
      width += w;
      maxEnd = j + 1;
      if (CLAUSE_BREAK_RE.test(tok[tok.length - 1] ?? '') && width >= 4) {
        bestClauseEnd = j + 1;
      }
    }

    const cut = bestClauseEnd > idx ? bestClauseEnd : Math.max(idx + 1, maxEnd);
    const line = tokens.slice(idx, cut).join('').trim();
    if (line) {
      lines.push(line);
    }
    idx = cut;
  }

  return lines.join('\n');
}

/**
 * Builds a comic speech bubble container (default depth 70, below warnings 86..90).
 */
export function buildSpeechBubble(
  scene: Phaser.Scene,
  text: string,
  options: SpeechBubbleOptions,
): Phaser.GameObjects.Container {
  const maxCharsPerLine = options.maxCharsPerLine ?? 13;
  const bgColor = options.bgColor ?? 0xffffff;
  const strokeColor = options.strokeColor ?? 0x0f172a;
  const textColor = options.textColor ?? '#0f172a';
  const fontSize = options.fontSize ?? '13px';

  const formatted = formatBubbleText(text, maxCharsPerLine);
  const container = scene.add
    .container(options.x, options.y)
    .setDepth(options.depth ?? 70);

  const isLightText =
    textColor.toLowerCase() === '#ffffff' ||
    textColor.toLowerCase() === '#f8fafc' ||
    textColor.toLowerCase() === '#fef08a';
  const label = addText(
    scene,
    0,
    0,
    formatted,
    {
      fontSize,
      color: textColor,
      align: 'center',
      lineSpacing: 3,
    },
    { outline: isLightText, shadow: isLightText },
  ).setOrigin(0.5);

  const padX = 10;
  const padY = 6;
  const boxW = Math.max(56, label.width + padX * 2);
  const boxH = Math.max(26, label.height + padY * 2);

  const g = scene.add.graphics();
  g.fillStyle(bgColor, 0.96);
  g.lineStyle(2, strokeColor, 1);
  g.fillRoundedRect(-boxW / 2, -boxH / 2, boxW, boxH, 8);
  g.strokeRoundedRect(-boxW / 2, -boxH / 2, boxW, boxH, 8);

  const tail = scene.add.graphics();
  tail.fillStyle(bgColor, 0.96);
  tail.fillTriangle(-6, boxH / 2 - 1, 6, boxH / 2 - 1, 0, boxH / 2 + 8);
  tail.lineStyle(2, strokeColor, 1);
  tail.lineBetween(-6, boxH / 2, 0, boxH / 2 + 8);
  tail.lineBetween(6, boxH / 2, 0, boxH / 2 + 8);

  container.add([g, tail, label]);
  container.setData('boxW', boxW);
  container.setData('boxH', boxH);
  container.setData('tail', tail);
  return container;
}

function rectOverlapArea(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  b: BubbleAvoidRect,
): number {
  const ox = Math.min(ax + aw, b.x + b.w) - Math.max(ax, b.x);
  if (ox <= 0) return 0;
  const oy = Math.min(ay + ah, b.y + b.h) - Math.max(ay, b.y);
  return oy > 0 ? ox * oy : 0;
}

/**
 * Positions a speech bubble near (speakerX, speakerY) while avoiding warnings,
 * approaching bikes, and HUD/screen borders. Shifts upward or to the opposite side if needed.
 */
export function placeBubbleAvoiding(
  bubble: Phaser.GameObjects.Container,
  speakerX: number,
  speakerY: number,
  speakerHalfW: number,
  speakerHalfH: number,
  camLeft: number,
  camRight: number,
  avoidRects: BubbleAvoidRect[],
  preferSide: -1 | 1 = -1,
): void {
  const boxW = (bubble.getData('boxW') as number | undefined) ?? 140;
  const boxH = (bubble.getData('boxH') as number | undefined) ?? 40;
  const tail = bubble.getData('tail') as Phaser.GameObjects.Graphics | undefined;

  const minX = camLeft + 10 + boxW / 2;
  const maxX = Math.max(minX, camRight - 10 - boxW / 2);
  const minY = 92 + boxH / 2;
  const maxY = 708 - boxH / 2;

  const altSide = (preferSide * -1) as -1 | 1;
  const candidates: Array<{ x: number; y: number; showTail: boolean; bias: number }> = [
    // 1. Default: directly above speaker
    { x: speakerX, y: speakerY - speakerHalfH - boxH / 2 - 14, showTail: true, bias: 0 },
    // 2. Shift higher up (往上挪)
    { x: speakerX, y: speakerY - speakerHalfH - boxH / 2 - 46, showTail: true, bias: 1 },
    // 3. Preferred clear side (换到另一侧)
    {
      x: speakerX + preferSide * (speakerHalfW + boxW / 2 + 14),
      y: speakerY - speakerHalfH * 0.35,
      showTail: false,
      bias: 2,
    },
    // 4. Opposite side
    {
      x: speakerX + altSide * (speakerHalfW + boxW / 2 + 14),
      y: speakerY - speakerHalfH * 0.35,
      showTail: false,
      bias: 3,
    },
    // 5. Higher up + preferred side
    {
      x: speakerX + preferSide * (speakerHalfW + boxW / 2 + 10),
      y: speakerY - speakerHalfH - boxH / 2 - 20,
      showTail: false,
      bias: 4,
    },
    // 6. Below speaker fallback
    { x: speakerX, y: speakerY + speakerHalfH + boxH / 2 + 14, showTail: false, bias: 5 },
  ];

  let best = candidates[0];
  let bestScore = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    const cx = Phaser.Math.Clamp(cand.x, minX, maxX);
    const cy = Phaser.Math.Clamp(cand.y, minY, maxY);
    const clampPenalty = (Math.abs(cx - cand.x) + Math.abs(cy - cand.y)) * 12;

    let overlap = 0;
    const left = cx - boxW / 2 - 4;
    const top = cy - boxH / 2 - 4;
    const w = boxW + 8;
    const h = boxH + 8;
    for (const r of avoidRects) {
      overlap += rectOverlapArea(left, top, w, h, r);
    }

    const score = overlap * 10 + clampPenalty + cand.bias * 0.1;
    if (score < bestScore) {
      bestScore = score;
      best = { x: cx, y: cy, showTail: cand.showTail && Math.abs(cx - speakerX) < boxW * 0.35, bias: cand.bias };
      if (overlap === 0 && clampPenalty === 0) {
        break;
      }
    }
  }

  bubble.setPosition(best.x, best.y);
  if (tail) {
    tail.setVisible(best.showTail);
  }
}
