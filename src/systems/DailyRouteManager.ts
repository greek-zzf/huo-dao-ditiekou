import rawRoutes from '../config/routes.json';
import rawSchedule from '../config/schedule.json';
import rawTuning from '../config/tuning.json';
import type {
  CommuteStreakState,
  DailyScheduleInfo,
  EndingType,
  PlayedRouteHistory,
  RandomEventId,
  RouteConfig,
  RouteEndingMeta,
  RunContext,
  RunMode,
  ScheduleConfig,
  TuningConfig,
  WeekScheduleCell,
} from '../types';
import { Rng } from './SeededRandom';

export const routes = rawRoutes as RouteConfig[];
export const schedule = rawSchedule as ScheduleConfig;
const tuning = rawTuning as TuningConfig;

export const WEEKLY_PICK_TOKEN = 'weekly_pick';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PLAYED_ROUTES_STORAGE_KEY = 'huo_dao_ditiekou_played_routes_v1';
const COMMUTE_STREAK_STORAGE_KEY = 'huo_dao_ditiekou_streak_v1';
const DEV_DATE_OVERRIDE_KEY = 'huo_dao_ditiekou_dev_date_override';

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export interface PlannedEvent {
  eventId: RandomEventId;
  segmentId: number;
  triggerX: number;
}

export interface EventPlanSegment {
  id: number;
  startX: number;
  width: number;
  allowedEvents: RandomEventId[];
}

export function planEventFromRng(
  rng: Rng,
  cfg: TuningConfig['events'],
  segments: readonly EventPlanSegment[],
  routePossibleEvents?: readonly RandomEventId[] | null,
): PlannedEvent | null {
  if (rng.next() > cfg.triggerChance) {
    return null;
  }

  const allowedSet =
    routePossibleEvents && routePossibleEvents.length > 0
      ? new Set(routePossibleEvents)
      : null;

  const eligible = segments
    .filter((s) => s.id >= cfg.minSegment && s.id <= cfg.maxSegment)
    .map((s) => ({
      seg: s,
      events: allowedSet
        ? s.allowedEvents.filter((ev) => allowedSet.has(ev))
        : s.allowedEvents,
    }))
    .filter((entry) => entry.events.length > 0);
  if (eligible.length === 0) return null;

  const chosen = rng.pick(eligible);
  if (!chosen) return null;
  const chosenEvent = rng.pick(chosen.events);
  if (!chosenEvent) return null;
  const progress = rng.floatBetween(
    cfg.triggerProgressMin,
    cfg.triggerProgressMax,
  );

  return {
    eventId: chosenEvent,
    segmentId: chosen.seg.id,
    triggerX: chosen.seg.startX + chosen.seg.width * progress,
  };
}

export function isValidDateString(dateStr: string | null | undefined): dateStr is string {
  if (!dateStr) return false;
  const match = DATE_RE.exec(dateStr.trim());
  if (!match) return false;
  const y = Number.parseInt(match[1], 10);
  const m = Number.parseInt(match[2], 10);
  const d = Number.parseInt(match[3], 10);
  if (y < 2020 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function getDateDayNumber(dateStr: string): number {
  const match = DATE_RE.exec(dateStr);
  if (!match) return 0;
  const y = Number.parseInt(match[1], 10);
  const m = Number.parseInt(match[2], 10);
  const d = Number.parseInt(match[3], 10);
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

/**
 * Returns day-of-week for a Beijing YYYY-MM-DD date: 0 = Sunday .. 6 = Saturday.
 */
export function getBeijingWeekday(dateStr: string): number {
  const safeDate = isValidDateString(dateStr)
    ? dateStr
    : getEffectiveBeijingDateString();
  return new Date(getDateDayNumber(safeDate) * DAY_MS).getUTCDay();
}

export function formatMonthDay(dateStr: string): string {
  if (!isValidDateString(dateStr)) return dateStr;
  return dateStr.slice(5);
}

const ROTATION_EPOCH_DAY = getDateDayNumber('2026-01-01');

/**
 * Returns the real current date in Beijing Time (UTC+8, Asia/Shanghai, no DST)
 * formatted as YYYY-MM-DD. Switches daily at 00:00 Beijing time.
 */
export function getRealBeijingDateString(nowMs = Date.now()): string {
  const bj = new Date(nowMs + BEIJING_OFFSET_MS);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(bj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftDateString(dateStr: string, deltaDays: number): string {
  if (!isValidDateString(dateStr)) {
    return getRealBeijingDateString();
  }
  const dayNum = getDateDayNumber(dateStr) + deltaDays;
  const dt = new Date(dayNum * DAY_MS);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDevDateOverride(): string | null {
  if (!import.meta.env?.DEV) return null;
  try {
    const stored = localStorage.getItem(DEV_DATE_OVERRIDE_KEY);
    return isValidDateString(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function setDevDateOverride(dateStr: string): boolean {
  if (!import.meta.env?.DEV) return false;
  if (!isValidDateString(dateStr)) return false;
  try {
    localStorage.setItem(DEV_DATE_OVERRIDE_KEY, dateStr.trim());
    return true;
  } catch {
    return false;
  }
}

export function clearDevDateOverride(): void {
  if (!import.meta.env?.DEV) return;
  try {
    localStorage.removeItem(DEV_DATE_OVERRIDE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Effective "today" date in Beijing time.
 * In production builds, Vite replaces `import.meta.env.DEV` with `false`
 * so this always returns real Beijing time.
 */
export function getEffectiveBeijingDateString(): string {
  if (import.meta.env?.DEV) {
    const override = getDevDateOverride();
    if (override) return override;
  }
  return getRealBeijingDateString();
}

export function getAllRoutes(): RouteConfig[] {
  return routes;
}

export function getDefaultRoute(): RouteConfig {
  return routes[0];
}

export function findRouteById(
  routeId: string | null | undefined,
  routeList: readonly RouteConfig[] = routes,
): RouteConfig | undefined {
  if (!routeId) return undefined;
  return routeList.find((r) => r.id === routeId);
}

export function getRouteById(routeId: string | null | undefined): RouteConfig {
  return findRouteById(routeId) ?? getDefaultRoute();
}

export function getRouteGoalText(route: RouteConfig): string {
  return route.goalText ?? route.subtitle;
}

export function getRouteEndingMeta(
  route: RouteConfig,
  ending: EndingType,
  fallbackEndings?: Record<EndingType, RouteEndingMeta>,
): RouteEndingMeta {
  const defaultColors: Record<EndingType, string> = {
    on_time: '#4ade80',
    sick_leave: '#f87171',
    late: '#facc15',
  };
  const fromRoute = route.endings?.[ending];
  if (fromRoute) {
    return {
      title: fromRoute.title,
      subtitle: fromRoute.subtitle,
      color: fromRoute.color ?? fallbackEndings?.[ending]?.color ?? defaultColors[ending],
    };
  }
  const fb = fallbackEndings?.[ending];
  return {
    title: fb?.title ?? ending,
    subtitle: fb?.subtitle ?? '',
    color: fb?.color ?? defaultColors[ending],
  };
}

export function getRouteReleaseDate(
  routeId: string | null | undefined,
  scheduleCfg: ScheduleConfig = schedule,
): string | null {
  if (!routeId) return null;
  const raw = scheduleCfg.releaseDate[routeId];
  return isValidDateString(raw) ? raw : null;
}

export function isRouteReleasedOn(
  routeId: string | null | undefined,
  dateStr: string = getEffectiveBeijingDateString(),
  routeList: readonly RouteConfig[] = routes,
  scheduleCfg: ScheduleConfig = schedule,
): boolean {
  if (!routeId) return false;
  if (!findRouteById(routeId, routeList)) return false;
  if (scheduleCfg.allRoutesOpen) return true;
  const releaseDate = getRouteReleaseDate(routeId, scheduleCfg);
  if (!releaseDate) return true;
  const safeDate = isValidDateString(dateStr) ? dateStr : getEffectiveBeijingDateString();
  return getDateDayNumber(safeDate) >= getDateDayNumber(releaseDate);
}

export function getReleasedRoutes(
  dateStr: string = getEffectiveBeijingDateString(),
  routeList: readonly RouteConfig[] = routes,
  scheduleCfg: ScheduleConfig = schedule,
): RouteConfig[] {
  return routeList.filter((r) => isRouteReleasedOn(r.id, dateStr, routeList, scheduleCfg));
}

function rotateRoutesByDate(
  safeDate: string,
  pool: readonly RouteConfig[],
): RouteConfig {
  const len = Math.max(1, pool.length);
  const dayOffset = getDateDayNumber(safeDate) - ROTATION_EPOCH_DAY;
  const idx = ((dayOffset % len) + len) % len;
  return pool[idx] ?? pool[0];
}

function pickWeeklyRouteBySeed(
  safeDate: string,
  released: readonly RouteConfig[],
): RouteConfig {
  const rng = Rng.fromSeed(`${WEEKLY_PICK_TOKEN}|${safeDate}`);
  return rng.pick(released) ?? released[0];
}

/**
 * Picks today's daily route following the strict priority order:
 * 1. Featured launch: a route currently inside [releaseDate, releaseDate + featuredDays)
 *    (if multiple overlap, picks the most recently released one).
 * 2. Weekday schedule: Sunday `weekly_pick` picks from released routes using the date seed.
 * 3. Fallback: date-based rotation over released routes (if scheduled route is unreleased or missing).
 */
export function getDailyScheduleInfo(
  dateStr: string = getEffectiveBeijingDateString(),
  routeList: readonly RouteConfig[] = routes,
  scheduleCfg: ScheduleConfig = schedule,
): DailyScheduleInfo {
  const safeDate = isValidDateString(dateStr) ? dateStr : getEffectiveBeijingDateString();
  const curDay = getDateDayNumber(safeDate);
  const weekday = getBeijingWeekday(safeDate);
  const scheduledSlot = scheduleCfg.weekday[String(weekday)] ?? null;
  const featuredDays = Math.max(0, Math.floor(scheduleCfg.featuredDays ?? 0));

  // 1. Featured newly-released route within featuredDays window
  if (featuredDays > 0) {
    const featuredCandidates: Array<{ route: RouteConfig; releaseDay: number }> = [];
    for (const r of routeList) {
      const releaseDate = getRouteReleaseDate(r.id, scheduleCfg);
      if (!releaseDate) continue;
      const releaseDay = getDateDayNumber(releaseDate);
      const diff = curDay - releaseDay;
      if (diff >= 0 && diff < featuredDays) {
        featuredCandidates.push({ route: r, releaseDay });
      }
    }
    if (featuredCandidates.length > 0) {
      featuredCandidates.sort((a, b) => {
        if (b.releaseDay !== a.releaseDay) return b.releaseDay - a.releaseDay;
        return a.route.id.localeCompare(b.route.id);
      });
      return {
        date: safeDate,
        weekday,
        route: featuredCandidates[0].route,
        reason: 'featured',
        scheduledSlot,
      };
    }
  }

  const released = getReleasedRoutes(safeDate, routeList, scheduleCfg);

  // 2. Weekday schedule
  if (scheduledSlot === WEEKLY_PICK_TOKEN && released.length > 0) {
    return {
      date: safeDate,
      weekday,
      route: pickWeeklyRouteBySeed(safeDate, released),
      reason: 'weekly_pick',
      scheduledSlot,
    };
  }
  if (scheduledSlot && scheduledSlot !== WEEKLY_PICK_TOKEN) {
    const scheduledRoute = released.find((r) => r.id === scheduledSlot);
    if (scheduledRoute) {
      return {
        date: safeDate,
        weekday,
        route: scheduledRoute,
        reason: 'weekday',
        scheduledSlot,
      };
    }
  }

  // 3. Fallback: rotate among released routes by date (or routes[0] if none released yet)
  const fallbackPool = released.length > 0 ? released : routeList;
  return {
    date: safeDate,
    weekday,
    route: rotateRoutesByDate(safeDate, fallbackPool),
    reason: 'fallback',
    scheduledSlot,
  };
}

export function getDailyRouteForDate(
  dateStr: string,
  routeList: readonly RouteConfig[] = routes,
  scheduleCfg: ScheduleConfig = schedule,
): RouteConfig {
  return getDailyScheduleInfo(dateStr, routeList, scheduleCfg).route;
}

/**
 * Returns the Monday..Sunday 7-cell week strip for the Beijing week containing `todayDate`.
 * Unreleased routes are masked as "?" with their releaseDate.
 */
export function getWeekSchedule(
  todayDate: string = getEffectiveBeijingDateString(),
  routeList: readonly RouteConfig[] = routes,
  scheduleCfg: ScheduleConfig = schedule,
): WeekScheduleCell[] {
  const safeToday = isValidDateString(todayDate) ? todayDate : getEffectiveBeijingDateString();
  const todayWeekday = getBeijingWeekday(safeToday);
  const mondayOffset = todayWeekday === 0 ? -6 : 1 - todayWeekday;
  const mondayDate = shiftDateString(safeToday, mondayOffset);
  const todayInfo = getDailyScheduleInfo(safeToday, routeList, scheduleCfg);
  const releasedToday = getReleasedRoutes(safeToday, routeList, scheduleCfg);

  return WEEK_ORDER.map((wd, idx) => {
    const cellDate = shiftDateString(mondayDate, idx);
    const isToday = cellDate === safeToday;
    const slot = scheduleCfg.weekday[String(wd)] ?? '';
    const isWeeklyPick = slot === WEEKLY_PICK_TOKEN;

    if (isToday && todayInfo.reason === 'featured') {
      return {
        date: cellDate,
        weekday: wd,
        weekdayLabel: WEEKDAY_LABELS[wd],
        slot,
        isToday: true,
        isWeeklyPick,
        isReleased: true,
        isFeatured: true,
        releaseDate: getRouteReleaseDate(todayInfo.route.id, scheduleCfg),
        routeId: todayInfo.route.id,
        displayLabel: todayInfo.route.name,
      };
    }

    // Another day this week where a route's launch replaces the usual slot. Launches that are
    // still secret today keep showing the usual slot or "?".
    const cellInfo = getDailyScheduleInfo(cellDate, routeList, scheduleCfg);
    if (cellInfo.reason === 'featured' && isRouteReleasedOn(cellInfo.route.id, safeToday, routeList, scheduleCfg)) {
      return {
        date: cellDate,
        weekday: wd,
        weekdayLabel: WEEKDAY_LABELS[wd],
        slot,
        isToday,
        isWeeklyPick,
        isReleased: true,
        isFeatured: false,
        releaseDate: getRouteReleaseDate(cellInfo.route.id, scheduleCfg),
        routeId: cellInfo.route.id,
        displayLabel: cellInfo.route.name,
      };
    }

    if (isWeeklyPick) {
      const picked = isToday ? todayInfo.route : null;
      return {
        date: cellDate,
        weekday: wd,
        weekdayLabel: WEEKDAY_LABELS[wd],
        slot,
        isToday,
        isWeeklyPick: true,
        isReleased: releasedToday.length > 0,
        isFeatured: false,
        releaseDate: null,
        routeId: picked?.id ?? null,
        displayLabel: picked ? picked.name : '随机精选',
      };
    }

    const released = isRouteReleasedOn(slot, safeToday, routeList, scheduleCfg);
    if (released) {
      const route = findRouteById(slot, routeList)!;
      return {
        date: cellDate,
        weekday: wd,
        weekdayLabel: WEEKDAY_LABELS[wd],
        slot,
        isToday,
        isWeeklyPick: false,
        isReleased: true,
        isFeatured: false,
        releaseDate: getRouteReleaseDate(slot, scheduleCfg),
        routeId: route.id,
        displayLabel: route.name,
      };
    }

    return {
      date: cellDate,
      weekday: wd,
      weekdayLabel: WEEKDAY_LABELS[wd],
      slot,
      isToday,
      isWeeklyPick: false,
      isReleased: false,
      isFeatured: false,
      releaseDate: getRouteReleaseDate(slot, scheduleCfg),
      routeId: null,
      displayLabel: isToday ? todayInfo.route.name : '？',
    };
  });
}

export function getDailySeedString(dateStr: string, routeId: string): string {
  return `daily|${dateStr}|${routeId}`;
}

/**
 * Predicts the exact random event selected for (dateStr, route) using the same RNG fork
 * and segment sequence that GameScene / EventManager uses at runtime.
 */
export function predictDailyEvent(
  dateStr: string,
  route: RouteConfig,
  eventsCfg: TuningConfig['events'] = tuning.events,
): { eventId: RandomEventId; segmentId: number; segmentShortName: string } | null {
  const safeDate = isValidDateString(dateStr) ? dateStr : getEffectiveBeijingDateString();
  const eventRng = Rng.fromSeed(getDailySeedString(safeDate, route.id)).fork('event');
  let cursorX = 0;
  const planSegments: EventPlanSegment[] = route.segments.map((seg) => {
    const startX = cursorX;
    cursorX += seg.width;
    return {
      id: seg.id,
      startX,
      width: seg.width,
      allowedEvents: seg.allowedEvents,
    };
  });
  const planned = planEventFromRng(
    eventRng,
    eventsCfg,
    planSegments,
    route.possibleEvents,
  );
  if (!planned) return null;
  const seg = route.segments.find((s) => s.id === planned.segmentId);
  return {
    eventId: planned.eventId,
    segmentId: planned.segmentId,
    segmentShortName: seg?.shortName ?? `第${planned.segmentId}段`,
  };
}

export function formatDailyTrafficForecast(
  dateStr: string,
  route: RouteConfig,
  isToday = true,
): string {
  const label = isToday ? '今日路况' : '当日路况';
  const predicted = predictDailyEvent(dateStr, route);
  if (!predicted) {
    return `${label}：难得顺畅无突发事件，但电鸡依旧不少`;
  }
  const seg = predicted.segmentShortName;
  switch (predicted.eventId) {
    case 'rainstorm':
      return `${label}：${seg}附近预计突降暴雨，注意披风电鸡`;
    case 'checkpoint':
      return `${label}：${seg}一带据说前方查车，小心集体掉头`;
    case 'delivery_rush':
      return `${label}：${seg}迎来外卖高峰，急急送全城催单`;
    case 'road_construction':
      return `${label}：${seg}半幅道路施工，行人与电鸡挤一道`;
    case 'typhoon':
      return `${label}：${seg}附近预计台风过境，注意横风和雨衣电鸡`;
    case 'rush_green':
      return `${label}：${seg}红绿灯最后 3 秒易抢跑，过马路别放松`;
    case 'locker_full':
      return `${label}：外卖柜预计爆满，急停车排长队随时刹停`;
    case 'lamps_out':
      return `${label}：${seg}的路灯不太稳，灭了就跟着车灯走`;
    case 'puddles':
      return `${label}：${seg}一带还有积水，踩进去走不快，小心溅一身`;
    default:
      return `${label}：${seg}路段预计有突发路况，多加小心`;
  }
}

export function createRunContext(options?: {
  date?: string;
  routeId?: string;
  mode?: RunMode;
  isChallenge?: boolean;
}): RunContext {
  const mode: RunMode = options?.mode ?? 'daily';
  const date = isValidDateString(options?.date)
    ? options.date
    : getEffectiveBeijingDateString();
  const route = options?.routeId
    ? getRouteById(options.routeId)
    : getDailyRouteForDate(date);

  return {
    date,
    routeId: route.id,
    routeName: route.name,
    bossId: route.boss.id,
    bossName: route.boss.name,
    mode,
    isChallenge: Boolean(options?.isChallenge),
  };
}

export function createTodayDailyContext(): RunContext {
  const today = getEffectiveBeijingDateString();
  const route = getDailyRouteForDate(today);
  return {
    date: today,
    routeId: route.id,
    routeName: route.name,
    bossId: route.boss.id,
    bossName: route.boss.name,
    mode: 'daily',
    isChallenge: false,
  };
}

export function createArchiveRunContext(routeId: string): RunContext {
  const today = getEffectiveBeijingDateString();
  const route = getRouteById(routeId);
  return {
    date: today,
    routeId: route.id,
    routeName: route.name,
    bossId: route.boss.id,
    bossName: route.boss.name,
    mode: 'archive',
    isChallenge: false,
  };
}

function loadPlayedRoutesMap(): Record<string, PlayedRouteHistory> {
  try {
    const raw = localStorage.getItem(PLAYED_ROUTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<PlayedRouteHistory>>;
    if (!parsed || typeof parsed !== 'object') return {};

    const clean: Record<string, PlayedRouteHistory> = {};
    for (const [routeId, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      if (!findRouteById(routeId)) continue;
      const dates = Array.isArray(entry.playedDates)
        ? entry.playedDates.filter((d): d is string => isValidDateString(d))
        : [];
      const sortedDates = Array.from(new Set(dates)).sort();
      const firstDate = isValidDateString(entry.firstPlayedDate)
        ? entry.firstPlayedDate
        : sortedDates[0] ?? getEffectiveBeijingDateString();
      const lastDate = isValidDateString(entry.lastPlayedDate)
        ? entry.lastPlayedDate
        : sortedDates[sortedDates.length - 1] ?? firstDate;

      clean[routeId] = {
        routeId,
        firstPlayedDate: firstDate,
        lastPlayedDate: lastDate,
        playedDates: sortedDates.length > 0 ? sortedDates : [firstDate],
        playCount: typeof entry.playCount === 'number' && entry.playCount > 0 ? entry.playCount : 1,
      };
    }
    return clean;
  } catch {
    return {};
  }
}

export function recordRoutePlayed(dateStr: string, routeId: string): void {
  const safeDate = isValidDateString(dateStr) ? dateStr : getEffectiveBeijingDateString();
  if (!isRouteReleasedOn(routeId, getEffectiveBeijingDateString())) return;
  const map = loadPlayedRoutesMap();
  const prev = map[routeId];

  if (!prev) {
    map[routeId] = {
      routeId,
      firstPlayedDate: safeDate,
      lastPlayedDate: safeDate,
      playedDates: [safeDate],
      playCount: 1,
    };
  } else {
    const dates = prev.playedDates.includes(safeDate)
      ? prev.playedDates
      : [...prev.playedDates, safeDate].sort();
    map[routeId] = {
      routeId,
      firstPlayedDate: dates[0] ?? prev.firstPlayedDate,
      lastPlayedDate: dates[dates.length - 1] ?? safeDate,
      playedDates: dates,
      playCount: prev.playCount + 1,
    };
  }

  try {
    localStorage.setItem(PLAYED_ROUTES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Returns played route histories strictly excluding routes not yet released as of `todayDate`.
 */
export function getPlayedRouteHistories(
  todayDate: string = getEffectiveBeijingDateString(),
): PlayedRouteHistory[] {
  const map = loadPlayedRoutesMap();
  return Object.values(map)
    .filter((entry) => isRouteReleasedOn(entry.routeId, todayDate))
    .sort((a, b) => b.lastPlayedDate.localeCompare(a.lastPlayedDate));
}

export function hasPlayedRoute(
  routeId: string,
  todayDate: string = getEffectiveBeijingDateString(),
): boolean {
  if (!isRouteReleasedOn(routeId, todayDate)) return false;
  return Boolean(loadPlayedRoutesMap()[routeId]);
}

function loadCommuteStreakState(): CommuteStreakState | null {
  try {
    const raw = localStorage.getItem(COMMUTE_STREAK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CommuteStreakState>;
    if (
      !parsed ||
      typeof parsed.count !== 'number' ||
      !Number.isFinite(parsed.count) ||
      parsed.count <= 0 ||
      !isValidDateString(parsed.lastDate)
    ) {
      return null;
    }
    return {
      count: Math.floor(parsed.count),
      lastDate: parsed.lastDate,
    };
  } catch {
    return null;
  }
}

function saveCommuteStreakState(state: CommuteStreakState): void {
  try {
    localStorage.setItem(COMMUTE_STREAK_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Computes active commute streak as of `todayDate`.
 * Keeps the count if last completed today or yesterday; resets to 0 if a day was missed.
 */
export function getCommuteStreak(
  todayDate: string = getEffectiveBeijingDateString(),
): number {
  const safeToday = isValidDateString(todayDate) ? todayDate : getEffectiveBeijingDateString();
  const state = loadCommuteStreakState();
  if (!state) return 0;
  if (state.lastDate === safeToday || state.lastDate === shiftDateString(safeToday, -1)) {
    return state.count;
  }
  return 0;
}

/**
 * Increments the commute streak once per Beijing day when finishing today's daily route
 * (any ending counts). Skips archive replays or challenge runs from other dates.
 */
export function recordDailyCommuteComplete(
  runDate: string,
  routeId: string,
  mode: RunMode,
  todayDate: string = getEffectiveBeijingDateString(),
): number {
  const safeToday = isValidDateString(todayDate) ? todayDate : getEffectiveBeijingDateString();
  if (mode !== 'daily') {
    return getCommuteStreak(safeToday);
  }
  const todayRoute = getDailyRouteForDate(safeToday);
  if (runDate !== safeToday || routeId !== todayRoute.id) {
    return getCommuteStreak(safeToday);
  }

  const prev = loadCommuteStreakState();
  if (prev && prev.lastDate === safeToday) {
    return prev.count;
  }

  const nextCount =
    prev && prev.lastDate === shiftDateString(safeToday, -1) ? prev.count + 1 : 1;
  saveCommuteStreakState({ count: nextCount, lastDate: safeToday });
  return nextCount;
}

// Expose convenience helpers on window in DEV mode only
if (import.meta.env?.DEV && typeof window !== 'undefined') {
  const w = window as unknown as Record<string, unknown>;
  w.__getDevDate = () => getEffectiveBeijingDateString();
  w.__getScheduleInfo = (dateStr?: string) => {
    const d = dateStr ?? getEffectiveBeijingDateString();
    const info = getDailyScheduleInfo(d);
    return {
      date: info.date,
      weekday: WEEKDAY_LABELS[info.weekday],
      routeId: info.route.id,
      routeName: info.route.name,
      reason: info.reason,
      scheduledSlot: info.scheduledSlot,
    };
  };
  w.__setDevDate = (dateStr: string) => {
    const ok = setDevDateOverride(dateStr);
    if (ok) {
      console.info(`[DEV] 模拟日期已设为 ${dateStr}（刷新页面或返回标题页生效）`);
    } else {
      console.warn('[DEV] 日期格式无效，请使用 YYYY-MM-DD（例如 2026-12-20）');
    }
    return ok;
  };
  w.__resetDevDate = () => {
    clearDevDateOverride();
    console.info(`[DEV] 已恢复真实北京时间日期：${getRealBeijingDateString()}`);
  };
}
