import rawTitles from '../config/titles.json';
import rawTuning from '../config/tuning.json';
import type {
  RoastCondition,
  RunResult,
  TitleCondition,
  TitleEntry,
  TitlesConfig,
  TuningConfig,
} from '../types';
import { getRouteClockBounds } from '../types';
import { getRouteById, getRouteEndingMeta } from './DailyRouteManager';

export const titlesConfig = rawTitles as TitlesConfig;
const tuning = rawTuning as TuningConfig;
const UNLOCKED_TITLES_STORAGE_KEY = 'huo_dao_ditiekou_unlocked_titles_v1';

function readUnlockedTitleIds(): string[] {
  try {
    const raw = localStorage.getItem(UNLOCKED_TITLES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Persists a title ID in localStorage and returns true if this is the first time unlocking it.
 */
export function recordTitleUnlocked(titleId: string): boolean {
  if (!titleId) return false;
  const current = readUnlockedTitleIds();
  if (current.includes(titleId)) return false;
  try {
    localStorage.setItem(UNLOCKED_TITLES_STORAGE_KEY, JSON.stringify([...current, titleId]));
  } catch {
    // Ignore storage errors (private mode, sandboxed iframe, etc.)
  }
  return true;
}

function getEndGameSeconds(routeId?: string): number {
  const route = getRouteById(routeId);
  return getRouteClockBounds(route, tuning.clock).endSec;
}

export function getTotalItemsCollected(result: RunResult): number {
  return (
    (result.itemsCollected.changfen ?? 0) +
    (result.itemsCollected.milktea ?? 0) +
    (result.itemsCollected.helmet ?? 0)
  );
}

/**
 * Returns minutes early matching the HH:MM clock displayed on the share card
 * (e.g. 08:57 -> 3 minutes before 09:00).
 */
export function getMinutesEarly(result: RunResult): number {
  const endClockMin = Math.floor(getEndGameSeconds(result.routeId) / 60);
  const finishClockMin = Math.floor(Math.max(0, result.finalGameSeconds) / 60);
  return Math.max(0, endClockMin - finishClockMin);
}

export function formatClockHHMM(totalGameSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalGameSeconds)) % 86400;
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export function getSegmentShortName(segmentId: number, routeId?: string): string {
  const route = getRouteById(routeId);
  return (
    route.segments.find((s) => s.id === segmentId)?.shortName ??
    `第${segmentId}段`
  );
}

function matchesTitleCondition(condition: TitleCondition, result: RunResult): boolean {
  const totalItems = getTotalItemsCollected(result);
  const remainGameSec = Math.max(
    0,
    getEndGameSeconds(result.routeId) - result.finalGameSeconds,
  );

  switch (condition) {
    case 'zero_hit_fast':
      return (
        result.ending === 'on_time' &&
        result.hitsTaken === 0 &&
        result.elapsedRealSec <= titlesConfig.fastTimeThresholdSec
      );
    case 'no_items_on_time':
      return result.ending === 'on_time' && totalItems === 0;
    case 'changfen_3_plus':
      return (result.itemsCollected.changfen ?? 0) >= 3;
    case 'rainstorm_on_time':
      return result.ending === 'on_time' && result.triggeredEvent === 'rainstorm';
    case 'near_miss_12_plus':
      return result.nearMissCount >= 12;
    case 'boss_phase2_zero_hit':
      return (
        result.ending === 'on_time' &&
        result.bossEncountered &&
        result.bossDefeated &&
        result.bossPhase2Hits === 0
      );
    case 'boss_phase3_all_dodged':
      return (
        result.ending === 'on_time' &&
        result.bossEncountered &&
        result.bossDefeated &&
        result.bossPhase3Dodged >= 5 &&
        result.bossPhase3Hits === 0
      );
    case 'touts_repelled_3':
      return result.ending === 'on_time' && (result.toutsRepelled ?? 0) >= 3;
    case 'crowd_bumps_10':
      return result.ending === 'on_time' && (result.crowdBumps ?? 0) >= 10;
    case 'waves_cancelled_2':
      return result.ending === 'on_time' && (result.wavesCancelled ?? 0) >= 2;
    case 'no_unlit_hit':
      return result.ending === 'on_time' && (result.unlitHitsTaken ?? 0) === 0;
    case 'boss_zero_hit':
      return result.ending === 'on_time' && result.bossDefeated && result.bossHitsTaken === 0;
    case 'smashed_6':
      return (result.bikesSmashed ?? 0) >= 6;
    case 'toppled_3':
      return (result.bikesToppled ?? 0) >= 3;
    case 'never_blocked':
      return result.ending === 'on_time' && (result.timesBlocked ?? 0) === 0;
    case 'boss_last_gap':
      return result.ending === 'on_time' && result.bossLastGapEscape === true;
    case 'no_delivery_hit':
      return result.ending === 'on_time' && result.deliveryHitsTaken === 0;
    case 'route_on_time':
      return result.ending === 'on_time';
    case 'boss_ko':
      return result.ending === 'sick_leave' && result.reachedSegment >= 5;
    case 'last_minute_on_time':
      return (
        result.ending === 'on_time' &&
        remainGameSec < titlesConfig.lastMinuteThresholdSec
      );
    case 'shout_over_10':
      return result.shoutCount > 10;
    case 'helmet_blocked':
      return result.helmetBlocks > 0;
    case 'saw_checkpoint':
      return result.triggeredEvent === 'checkpoint';
    case 'first_hit_seg1':
      return result.firstHitSegment === 1;
    case 'ending_sick_leave':
      return result.ending === 'sick_leave';
    case 'ending_late':
      return result.ending === 'late';
    case 'fallback':
      return true;
    default:
      return false;
  }
}

/**
 * Evaluates titles allowed for this ending in descending priority order
 * so praise titles never appear on failure runs and vice versa.
 */
export function resolveTitleForRun(result: RunResult): TitleEntry {
  const sorted = [...titlesConfig.titles]
    .filter((entry) => {
      if (!entry.allowedEndings.includes(result.ending)) return false;
      if (entry.excludeRouteIds?.includes(result.routeId)) return false;
      if (entry.routeIds && entry.routeIds.length > 0) {
        return entry.routeIds.includes(result.routeId);
      }
      return true;
    })
    .sort((a, b) => b.priority - a.priority);

  for (const entry of sorted) {
    if (matchesTitleCondition(entry.condition, result)) {
      return entry;
    }
  }

  const route = getRouteById(result.routeId);
  const fallbackMeta = getRouteEndingMeta(route, result.ending);
  return (
    sorted[sorted.length - 1] ?? {
      id: result.ending === 'on_time' ? 'survivor' : result.ending,
      title: fallbackMeta.title,
      subtitle: fallbackMeta.subtitle,
      priority: 1,
      condition: 'fallback',
      allowedEndings: [result.ending],
    }
  );
}

function matchesRoastCondition(when: RoastCondition | undefined, result: RunResult): boolean {
  if (!when) return true;
  if (when.endings && !when.endings.includes(result.ending)) return false;
  if (when.excludeRouteIds?.includes(result.routeId)) return false;
  if (when.routeIds && when.routeIds.length > 0 && !when.routeIds.includes(result.routeId)) {
    return false;
  }

  const totalItems = getTotalItemsCollected(result);
  const minutesEarly = getMinutesEarly(result);
  const changfen = result.itemsCollected.changfen ?? 0;

  if (when.minNearMiss !== undefined && result.nearMissCount < when.minNearMiss) return false;
  if (when.minSmashed !== undefined && (result.bikesSmashed ?? 0) < when.minSmashed) return false;
  if (when.maxNearMiss !== undefined && result.nearMissCount > when.maxNearMiss) return false;
  if (when.minHits !== undefined && result.hitsTaken < when.minHits) return false;
  if (when.maxHits !== undefined && result.hitsTaken > when.maxHits) return false;
  if (when.minMinutesEarly !== undefined && minutesEarly < when.minMinutesEarly) return false;
  if (when.maxMinutesEarly !== undefined && minutesEarly > when.maxMinutesEarly) return false;
  if (when.minChangfen !== undefined && changfen < when.minChangfen) return false;
  if (when.minShout !== undefined && result.shoutCount < when.minShout) return false;
  if (when.maxItems !== undefined && totalItems > when.maxItems) return false;
  if (when.maxElapsedSec !== undefined && result.elapsedRealSec > when.maxElapsedSec) return false;
  return true;
}

/**
 * Picks a roast template whose declarative numeric & ending conditions match the run.
 */
export function formatResultRoast(result: RunResult): string {
  const remainGameSec = Math.max(
    0,
    Math.round(getEndGameSeconds(result.routeId) - result.finalGameSeconds),
  );
  const minutesEarly = getMinutesEarly(result);
  const segName = getSegmentShortName(result.reachedSegment, result.routeId);

  const matched = titlesConfig.roasts.filter((r) => matchesRoastCondition(r.when, result));
  const endingFallback = titlesConfig.roasts.filter(
    (r) =>
      (!r.when?.endings || r.when.endings.includes(result.ending)) &&
      !r.when?.excludeRouteIds?.includes(result.routeId),
  );
  const pool =
    matched.length > 0
      ? matched
      : endingFallback.length > 0
        ? endingFallback
        : titlesConfig.roasts;

  const picked = pool[Math.floor(Math.random() * pool.length)];
  const template =
    picked?.text ?? '离地铁口只差一段路，全勤奖说它等不了。';

  return template
    .replace(/\{擦肩次数\}|\{nearMiss\}/g, String(result.nearMissCount))
    .replace(/\{撞飞次数\}/g, String(result.bikesSmashed ?? 0))
    .replace(/\{被撞次数\}/g, String(result.hitsTaken))
    .replace(/\{用时\}/g, result.elapsedRealSec.toFixed(1))
    .replace(/\{分钟\}/g, String(minutesEarly))
    .replace(/\{段号\}/g, String(result.reachedSegment))
    .replace(/\{肠粉数\}/g, String(result.itemsCollected.changfen ?? 0))
    .replace(/\{喊话次数\}/g, String(result.shoutCount))
    .replace(/\{到达路段\}/g, segName)
    .replace(/\{剩余秒数\}/g, String(remainGameSec));
}
