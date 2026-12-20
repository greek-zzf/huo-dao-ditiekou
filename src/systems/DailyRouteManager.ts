import rawRoutes from '../config/routes.json';
import type {
  PlayedRouteHistory,
  RouteConfig,
  RunContext,
  RunMode,
} from '../types';

export const routes = rawRoutes as RouteConfig[];

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PLAYED_ROUTES_STORAGE_KEY = 'huo_dao_ditiekou_played_routes_v1';
const DEV_DATE_OVERRIDE_KEY = 'huo_dao_ditiekou_dev_date_override';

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
  if (!import.meta.env.DEV) return null;
  try {
    const stored = localStorage.getItem(DEV_DATE_OVERRIDE_KEY);
    return isValidDateString(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function setDevDateOverride(dateStr: string): boolean {
  if (!import.meta.env.DEV) return false;
  if (!isValidDateString(dateStr)) return false;
  try {
    localStorage.setItem(DEV_DATE_OVERRIDE_KEY, dateStr.trim());
    return true;
  } catch {
    return false;
  }
}

export function clearDevDateOverride(): void {
  if (!import.meta.env.DEV) return;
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
  if (import.meta.env.DEV) {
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

export function findRouteById(routeId: string | null | undefined): RouteConfig | undefined {
  if (!routeId) return undefined;
  return routes.find((r) => r.id === routeId);
}

export function getRouteById(routeId: string | null | undefined): RouteConfig {
  return findRouteById(routeId) ?? getDefaultRoute();
}

/**
 * Deterministically picks the daily route for a given YYYY-MM-DD Beijing date.
 * Rotates evenly through all configured routes as new routes are added.
 */
export function getDailyRouteForDate(dateStr: string): RouteConfig {
  const safeDate = isValidDateString(dateStr) ? dateStr : getEffectiveBeijingDateString();
  const len = Math.max(1, routes.length);
  const dayOffset = getDateDayNumber(safeDate) - ROTATION_EPOCH_DAY;
  const idx = ((dayOffset % len) + len) % len;
  return routes[idx] ?? routes[0];
}

export function getDailySeedString(dateStr: string, routeId: string): string {
  return `daily|${dateStr}|${routeId}`;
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
  if (!findRouteById(routeId)) return;
  const safeDate = isValidDateString(dateStr) ? dateStr : getEffectiveBeijingDateString();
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

export function getPlayedRouteHistories(): PlayedRouteHistory[] {
  const map = loadPlayedRoutesMap();
  return Object.values(map).sort((a, b) => b.lastPlayedDate.localeCompare(a.lastPlayedDate));
}

export function hasPlayedRoute(routeId: string): boolean {
  return Boolean(loadPlayedRoutesMap()[routeId]);
}

// Expose convenience helpers on window in DEV mode only
if (import.meta.env.DEV && typeof window !== 'undefined') {
  const w = window as unknown as Record<string, unknown>;
  w.__getDevDate = () => getEffectiveBeijingDateString();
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
