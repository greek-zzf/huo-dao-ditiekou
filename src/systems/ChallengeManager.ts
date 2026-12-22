import rawShare from '../config/share.json';
import rawTuning from '../config/tuning.json';
import type {
  BestRecord,
  ChallengeInfo,
  EndingType,
  RunResult,
  ShareConfig,
  TuningConfig,
} from '../types';
import { getRouteClockBounds } from '../types';
import {
  findRouteById,
  getAllRoutes,
  getDailyRouteForDate,
  getEffectiveBeijingDateString,
  getRouteById,
  getRouteEndingMeta,
  isRouteReleasedOn,
  isValidDateString,
} from './DailyRouteManager';

export const shareConfig = rawShare as ShareConfig;
const tuning = rawTuning as TuningConfig;

const DAILY_BEST_STORAGE_KEY = 'huo_dao_ditiekou_daily_best_v2';
const VALID_ENDINGS = new Set<EndingType>(['on_time', 'sick_leave', 'late']);

export function isWeChatBrowser(): boolean {
  return /MicroMessenger/i.test(navigator.userAgent);
}

export function setWeChatBannerVisible(visible: boolean): void {
  if (typeof document === 'undefined') return;
  const banner = document.getElementById('wechat-banner');
  if (!banner) return;
  if (!visible || !isWeChatBrowser() || banner.dataset.dismissed === '1') {
    banner.style.display = 'none';
    return;
  }
  banner.style.display = 'flex';
}

export function isMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const uaMobile = /Android|iPhone|iPad|iPod|Mobile|MicroMessenger/i.test(navigator.userAgent);
  const coarse = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  return uaMobile || coarse;
}

export function getBaseShareUrl(): string {
  const configured = shareConfig.gameUrl?.trim();
  if (configured && !configured.includes('example.com')) {
    return configured;
  }
  if (typeof window !== 'undefined' && window.location?.href) {
    return `${window.location.origin}${window.location.pathname}`;
  }
  return shareConfig.displayUrl || 'https://example.com/huo-dao-ditiekou';
}

export function getDisplayShareUrl(): string {
  const configured = shareConfig.gameUrl?.trim();
  if (configured && !configured.includes('example.com')) {
    return configured.replace(/^https?:\/\//, '');
  }
  if (typeof window !== 'undefined' && window.location?.host) {
    return `${window.location.host}${window.location.pathname === '/' ? '' : window.location.pathname}`;
  }
  return (shareConfig.displayUrl || '').replace(/^https?:\/\//, '');
}

export function buildChallengeUrl(result: RunResult): string {
  const base = getBaseShareUrl();
  const params = new URLSearchParams({
    d: result.date,
    r: result.routeId,
    e: result.ending,
    t: result.elapsedRealSec.toFixed(1),
    h: String(Math.max(0, result.hitsTaken)),
    n: String(Math.max(0, result.nearMissCount)),
  });
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}${params.toString()}`;
}

export function parseChallengeFromUrl(): ChallengeInfo | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const endingRaw = params.get('e') as EndingType | null;
  if (!endingRaw || !VALID_ENDINGS.has(endingRaw)) return null;

  const t = Number.parseFloat(params.get('t') ?? '');
  const h = Number.parseInt(params.get('h') ?? '', 10);
  const n = Number.parseInt(params.get('n') ?? '', 10);
  if (!Number.isFinite(t) || t < 0 || t > 3600) return null;
  if (!Number.isFinite(h) || h < 0 || h > 99) return null;
  if (!Number.isFinite(n) || n < 0 || n > 999) return null;

  const rawDate = params.get('d');
  const date = isValidDateString(rawDate) ? rawDate : getEffectiveBeijingDateString();
  const todayDate = getEffectiveBeijingDateString();

  const rawRoute = params.get('r')?.trim();
  let matchedRoute;
  if (rawRoute) {
    matchedRoute =
      findRouteById(rawRoute) ??
      getAllRoutes().find((rt) => rt.name === rawRoute);
    if (!matchedRoute || !isRouteReleasedOn(matchedRoute.id, todayDate)) {
      return null;
    }
  } else {
    matchedRoute = getDailyRouteForDate(date);
    if (!isRouteReleasedOn(matchedRoute.id, todayDate)) {
      return null;
    }
  }

  return {
    ending: endingRaw,
    elapsedRealSec: t,
    hitsTaken: h,
    nearMissCount: n,
    date,
    routeId: matchedRoute.id,
  };
}

/** Link that opens the title screen on one route, for videos and posts about that map. */
export function buildRouteUrl(routeId: string): string {
  const base = getBaseShareUrl();
  return `${base}${base.includes('?') ? '&' : '?'}r=${encodeURIComponent(routeId)}`;
}

/** Route picked by a `?r=dongmen` link. Challenge links are handled by parseChallengeFromUrl. */
export function parseRouteLinkFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('r')?.trim().toLowerCase();
  const route = findRouteById(raw);
  return route && isRouteReleasedOn(route.id) ? route.id : null;
}

export function clearChallengeParamsFromUrl(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    for (const key of ['d', 'r', 'e', 't', 'h', 'n']) {
      url.searchParams.delete(key);
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore history API errors in restricted WebViews
  }
}

export function formatChallengeMessage(info: ChallengeInfo): string {
  const route = getRouteById(info.routeId);
  const clock = getRouteClockBounds(route, tuning.clock);
  const goal = route.endpointName ?? '地铁口';
  const prefix = `【${info.date} · ${route.name}】`;
  if (info.ending === 'on_time') {
    if (info.hitsTaken === 0) {
      return `${prefix}朋友 0 撞击、${info.elapsedRealSec.toFixed(1)} 秒冲进${goal}（擦肩 ${info.nearMissCount} 次），能比他更稳吗？`;
    }
    return `${prefix}朋友被撞 ${info.hitsTaken} 次才到${goal}（${info.elapsedRealSec.toFixed(1)} 秒），你能做得更好吗？`;
  }
  if (info.ending === 'sick_leave') {
    return `${prefix}朋友被撞 ${info.hitsTaken} 次${getRouteEndingMeta(route, 'sick_leave').title}（坚持 ${info.elapsedRealSec.toFixed(1)} 秒），你能活着走到吗？`;
  }
  return `${prefix}朋友 ${clock.endLabel} 还没走到${goal}，${getRouteEndingMeta(route, 'late').title}，你能准时到吗？`;
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  // 1. Modern Clipboard API (requires HTTPS or localhost)
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  // 2. Legacy textarea copy (works in some HTTP LAN / WebView contexts)
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) return true;
  } catch {
    // Fall through to manual copy modal
  }

  return false;
}

export function showManualCopyOverlay(url: string): void {
  const existing = document.getElementById('hdd-copy-overlay');
  existing?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'hdd-copy-overlay';
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:10020',
    'background:rgba(15,23,42,0.88)',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'padding:20px',
  ].join(';');

  const box = document.createElement('div');
  box.style.cssText = [
    'width:min(92vw,520px)',
    'background:#1e293b',
    'border:2px solid #facc15',
    'border-radius:14px',
    'padding:18px',
    'color:#f8fafc',
    'text-align:center',
    'box-shadow:0 16px 40px rgba(0,0,0,0.5)',
  ].join(';');

  const tip = document.createElement('p');
  tip.textContent = '自动复制失败（微信或非 HTTPS 环境常见），请长按/全选下方链接手动复制：';
  tip.style.cssText = 'font-size:14px;line-height:1.5;color:#fde047;margin-bottom:12px;font-weight:400;';

  const input = document.createElement('input');
  input.type = 'text';
  input.readOnly = true;
  input.value = url;
  input.style.cssText = [
    'width:100%',
    'padding:10px 12px',
    'border-radius:8px',
    'border:1px solid #64748b',
    'background:#0f172a',
    'color:#e2e8f0',
    'font-size:14px',
    'margin-bottom:14px',
    'user-select:all',
    '-webkit-user-select:all',
  ].join(';');
  input.addEventListener('focus', () => input.select());

  const closeBtn = document.createElement('button');
  closeBtn.textContent = '知道了，关闭';
  closeBtn.style.cssText = [
    'padding:10px 26px',
    'border:none',
    'border-radius:8px',
    'background:#22c55e',
    'color:#052e16',
    'font-size:15px',
    'font-weight:400',
    'cursor:pointer',
  ].join(';');
  closeBtn.addEventListener('click', () => overlay.remove());

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  box.append(tip, input, closeBtn);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  window.setTimeout(() => {
    input.focus();
    input.select();
  }, 40);
}

export function getDailyBestKey(date: string, routeId: string): string {
  return `${date}::${routeId}`;
}

function normalizeBestRecord(
  parsed: Partial<BestRecord> | null | undefined,
  fallbackDate?: string,
  fallbackRouteId?: string,
): BestRecord | null {
  if (!parsed || typeof parsed !== 'object') return null;
  if (!parsed.ending || !VALID_ENDINGS.has(parsed.ending)) return null;
  if (typeof parsed.elapsedRealSec !== 'number' || typeof parsed.hitsTaken !== 'number') {
    return null;
  }
  const routeId = parsed.routeId ?? fallbackRouteId;
  const routeName =
    parsed.routeName ?? (routeId ? getRouteById(routeId).name : undefined);
  return {
    ending: parsed.ending,
    elapsedRealSec: parsed.elapsedRealSec,
    hitsTaken: parsed.hitsTaken,
    nearMissCount: parsed.nearMissCount ?? 0,
    score: parsed.score ?? 0,
    reachedSegment: parsed.reachedSegment ?? 1,
    title: parsed.title ?? '',
    savedAt: parsed.savedAt ?? 0,
    date: parsed.date ?? fallbackDate,
    routeId,
    routeName,
  };
}

function loadDailyBestMap(): Record<string, BestRecord> {
  try {
    const raw = localStorage.getItem(DAILY_BEST_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<BestRecord>>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, BestRecord> = {};
    for (const [key, entry] of Object.entries(parsed)) {
      const [keyDate, keyRouteId] = key.split('::');
      const rec = normalizeBestRecord(entry, keyDate, keyRouteId);
      if (rec) {
        out[key] = rec;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadBestRecordFor(date: string, routeId: string): BestRecord | null {
  const map = loadDailyBestMap();
  return map[getDailyBestKey(date, routeId)] ?? null;
}

export function loadBestRecordsForRoute(routeId: string): BestRecord[] {
  const map = loadDailyBestMap();
  return Object.values(map)
    .filter((rec) => rec.routeId === routeId)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}

export function isBetterRecord(candidate: BestRecord, existing: BestRecord | null): boolean {
  if (!existing) return true;
  const candWin = candidate.ending === 'on_time';
  const prevWin = existing.ending === 'on_time';
  if (candWin !== prevWin) return candWin;

  if (candWin && prevWin) {
    if (candidate.hitsTaken !== existing.hitsTaken) {
      return candidate.hitsTaken < existing.hitsTaken;
    }
    if (Math.abs(candidate.elapsedRealSec - existing.elapsedRealSec) > 0.05) {
      return candidate.elapsedRealSec < existing.elapsedRealSec;
    }
    return candidate.nearMissCount > existing.nearMissCount;
  }

  // Both failed: further segment -> longer survival -> more near-misses
  if (candidate.reachedSegment !== existing.reachedSegment) {
    return candidate.reachedSegment > existing.reachedSegment;
  }
  if (Math.abs(candidate.elapsedRealSec - existing.elapsedRealSec) > 0.05) {
    return candidate.elapsedRealSec > existing.elapsedRealSec;
  }
  return candidate.nearMissCount > existing.nearMissCount;
}

/**
 * Saves local best keyed by (date + routeId).
 * Archive / past-route replays never write to daily records.
 */
export function saveBestIfImprovedFor(
  result: RunResult,
  title: string,
): { best: BestRecord | null; isNewBest: boolean } {
  const key = getDailyBestKey(result.date, result.routeId);
  const map = loadDailyBestMap();
  const prev = map[key] ?? null;

  if (result.mode === 'archive') {
    return { best: prev, isNewBest: false };
  }

  const candidate: BestRecord = {
    ending: result.ending,
    elapsedRealSec: result.elapsedRealSec,
    hitsTaken: result.hitsTaken,
    nearMissCount: result.nearMissCount,
    score: result.score,
    reachedSegment: result.reachedSegment,
    title,
    savedAt: Date.now(),
    date: result.date,
    routeId: result.routeId,
    routeName: result.routeName,
  };

  if (isBetterRecord(candidate, prev)) {
    map[key] = candidate;
    try {
      localStorage.setItem(DAILY_BEST_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // Ignore storage errors
    }
    return { best: candidate, isNewBest: true };
  }
  return { best: prev ?? candidate, isNewBest: false };
}

export function formatBestSummary(best: BestRecord): string {
  const endLabel =
    best.ending === 'on_time'
      ? '准时打卡'
      : best.ending === 'sick_leave'
        ? '请病假'
        : '迟到';
  return `${endLabel} · ${best.elapsedRealSec.toFixed(1)}s · 撞${best.hitsTaken}次 · 擦肩${best.nearMissCount}次`;
}
