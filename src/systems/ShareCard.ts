import QRCode from 'qrcode';
import type Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import type { RunResult, ShareCardVariant, TitleEntry, TuningConfig } from '../types';
import { getRouteClockBounds } from '../types';
import { getCommuteStreak, getRouteById, getRouteEndingMeta } from './DailyRouteManager';
import { linesConfig, getSafetyFooter } from './LineManager';
import {
  buildChallengeUrl,
  getDisplayShareUrl,
  isMobileDevice,
  isWeChatBrowser,
  shareConfig,
} from './ChallengeManager';
import { formatClockHHMM, getMinutesEarly, getSegmentShortName } from './TitleManager';
import { canvasFont, waitForGameFont } from './TextStyle';

const tuning = rawTuning as TuningConfig;

const CARD_W = 1080;
const CARD_H = 1440;

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 3,
): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
      if (lines.length === maxLines - 1) {
        break;
      }
    } else {
      current = test;
    }
  }
  const consumed = lines.join('').length;
  const tail = text.slice(consumed);
  if (tail) {
    let trimmed = tail;
    while (ctx.measureText(trimmed).width > maxWidth && trimmed.length > 1) {
      trimmed = trimmed.slice(0, -1);
    }
    if (trimmed.length < tail.length) {
      trimmed = trimmed.slice(0, -1) + '…';
    }
    lines.push(trimmed);
  }
  return lines;
}

function getPoseTextureKey(scene: Phaser.Scene, result: RunResult): string {
  const preferred =
    result.ending === 'on_time'
      ? result.helmetBlocks > 0
        ? ['player_helmet', 'player_sprint', 'player']
        : ['player_sprint', 'player_helmet', 'player']
      : result.ending === 'sick_leave'
        ? ['player_hit', 'player']
        : ['player', 'player_hit'];

  for (const key of preferred) {
    if (scene.textures.exists(key) && scene.textures.get(key).key !== '__MISSING') {
      return key;
    }
  }
  return '';
}

function drawEndingPose(
  ctx: CanvasRenderingContext2D,
  scene: Phaser.Scene,
  result: RunResult,
  cx: number,
  cy: number,
  boxW: number,
  boxH: number,
): void {
  const auraColor =
    result.ending === 'on_time'
      ? '#dcfce7'
      : result.ending === 'sick_leave'
        ? '#fee2e2'
        : '#fef3c7';
  ctx.save();
  ctx.fillStyle = auraColor;
  ctx.beginPath();
  ctx.ellipse(cx, cy + 20, boxW * 0.34, boxH * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();

  const key = getPoseTextureKey(scene, result);
  let drawn = false;
  if (key) {
    const tex = scene.textures.get(key);
    const src = tex.getSourceImage() as HTMLImageElement | HTMLCanvasElement | undefined;
    if (src && 'width' in src && src.width > 0 && src.height > 0) {
      const maxH = boxH * 0.80;
      const maxW = boxW * 0.62;
      const scale = Math.min(maxW / src.width, maxH / src.height);
      const dw = src.width * scale;
      const dh = src.height * scale;
      ctx.drawImage(src, cx - dw / 2, cy - dh / 2 + 8, dw, dh);
      drawn = true;
    }
  }

  if (!drawn) {
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 8;
    ctx.fillStyle = result.ending === 'on_time' ? '#22c55e' : '#f97316';
    ctx.beginPath();
    ctx.arc(cx, cy - 40, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#38bdf8';
    drawRoundRect(ctx, cx - 44, cy + 16, 88, 96, 18);
    ctx.fill();
    ctx.stroke();
  }

  ctx.save();
  ctx.translate(cx + boxW * 0.31, cy - boxH * 0.25);
  ctx.rotate(0.14);
  const route = getRouteById(result.routeId);
  const clockBounds = getRouteClockBounds(route, tuning.clock);
  const endMeta = getRouteEndingMeta(route, result.ending, linesConfig.endings);
  const stampText =
    result.ending === 'on_time'
      ? '准点 ✓'
      : result.ending === 'sick_leave'
        ? endMeta.title
        : `${clockBounds.endLabel} 迟到`;
  const stampColor =
    result.ending === 'on_time'
      ? '#16a34a'
      : result.ending === 'sick_leave'
        ? '#dc2626'
        : '#d97706';
  ctx.fillStyle = '#fffdf7';
  ctx.strokeStyle = stampColor;
  ctx.lineWidth = 6;
  drawRoundRect(ctx, -108, -36, 216, 72, 12);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = stampColor;
  let stampFontSize = 34;
  ctx.font = canvasFont(stampFontSize);
  while (ctx.measureText(stampText).width > 192 && stampFontSize > 20) {
    stampFontSize -= 2;
    ctx.font = canvasFont(stampFontSize);
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(stampText, 0, 2);
  ctx.restore();

  ctx.restore();
}

export async function generateShareCardDataUrl(
  scene: Phaser.Scene,
  result: RunResult,
  title: TitleEntry,
  roast: string,
  variant: ShareCardVariant = 'wechat',
): Promise<{ dataUrl: string; shareUrl: string }> {
  const shareUrl = buildChallengeUrl(result);
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  const route = getRouteById(result.routeId);
  const endMeta = getRouteEndingMeta(route, result.ending, linesConfig.endings);
  const commuteStreak = result.commuteStreak ?? getCommuteStreak();
  const sampleText = [
    linesConfig.ui.gameTitle,
    title.title,
    title.subtitle,
    roast,
    endMeta.title,
    result.routeName,
    result.date,
    getSegmentShortName(result.reachedSegment, result.routeId),
    shareConfig.authorName,
    shareConfig.cardFooterTip,
    getSafetyFooter(),
    '到达赶上高铁压哨通勤报告打卡时间倒下时间往期自选连续天本局获得称号准时提前分钟压哨第段被撞次数擦肩而过次扫码来挑战看你能活到第几段作者0123456789:-/·',
  ].join('');
  await waitForGameFont(sampleText, 2500);

  // 1. Cream paper background matching game art style (docs/design.md)
  ctx.fillStyle = '#faf4e6';
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  ctx.fillStyle = 'rgba(17, 24, 39, 0.045)';
  for (let y = 36; y < CARD_H; y += 36) {
    for (let x = 36; x < CARD_W; x += 36) {
      ctx.beginPath();
      ctx.arc(x, y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Outer thick black comic border
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 10;
  drawRoundRect(ctx, 30, 30, CARD_W - 60, CARD_H - 60, 28);
  ctx.stroke();

  const accent =
    result.ending === 'on_time'
      ? '#16a34a'
      : result.ending === 'sick_leave'
        ? '#ea580c'
        : '#ca8a04';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  drawRoundRect(ctx, 48, 48, CARD_W - 96, CARD_H - 96, 20);
  ctx.stroke();

  // 2. Header strip + Clock pill (HH:MM with 打卡时间 / 倒下时间)
  ctx.fillStyle = '#111827';
  drawRoundRect(ctx, 84, 78, 430, 56, 14);
  ctx.fill();
  ctx.fillStyle = '#fde047';
  ctx.font = canvasFont(30);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`《${linesConfig.ui.gameTitle}》通勤报告`, 299, 107);

  const clockPrefix = result.ending === 'on_time'
      ? getRouteById(result.routeId).endpointName
        ? '到达时间'
        : '打卡时间'
      : '倒下时间';
  const clockLabel = `${clockPrefix} ${formatClockHHMM(result.finalGameSeconds)}`;
  ctx.fillStyle = '#fffdf7';
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 5;
  drawRoundRect(ctx, CARD_W - 356, 78, 272, 56, 14);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.font = canvasFont(28);
  ctx.textAlign = 'center';
  ctx.fillText(clockLabel, CARD_W - 220, 107);

  // 2b. Date + Route name + Commute Streak pill
  const routePillText =
    result.mode === 'archive'
      ? `${result.date} · ${result.routeName}（自选）`
      : `${result.date} · ${result.routeName}`;
  ctx.fillStyle = '#fffbeb';
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 4;
  drawRoundRect(ctx, 84, 146, CARD_W - 168, 44, 12);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#0f172a';
  ctx.font = canvasFont(25);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(routePillText, 112, 169);

  const streakText = `🔥 连续通勤 ${commuteStreak} 天`;
  ctx.font = canvasFont(24);
  const streakW = Math.max(230, ctx.measureText(streakText).width + 32);
  const streakX = CARD_W - 84 - streakW - 10;
  ctx.fillStyle = commuteStreak > 0 ? '#f97316' : '#64748b';
  drawRoundRect(ctx, streakX, 152, streakW, 32, 8);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(streakText, streakX + streakW / 2, 169);

  // 3. Big Title (称号)
  ctx.fillStyle = '#6b7280';
  ctx.font = canvasFont(26);
  ctx.textAlign = 'center';
  ctx.fillText(`— ${endMeta.title} · 本局获得称号 —`, CARD_W / 2, 222);

  let titleFontSize = 84;
  ctx.font = canvasFont(titleFontSize);
  while (ctx.measureText(title.title).width > CARD_W - 168 && titleFontSize > 44) {
    titleFontSize -= 4;
    ctx.font = canvasFont(titleFontSize);
  }
  const tw = Math.min(CARD_W - 160, ctx.measureText(title.title).width + 44);
  ctx.fillStyle = '#fde047';
  drawRoundRect(ctx, (CARD_W - tw) / 2, 282, tw, 32, 8);
  ctx.fill();

  ctx.fillStyle = '#111827';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title.title, CARD_W / 2, 278);

  ctx.fillStyle = '#475569';
  ctx.font = canvasFont(25);
  const subLines = wrapTextLines(ctx, title.subtitle, CARD_W - 180, 2);
  subLines.forEach((line, i) => {
    ctx.fillText(line, CARD_W / 2, 344 + i * 32);
  });

  // 4. Center Character Illustration Panel
  const illusX = 84;
  const illusY = 408;
  const illusW = CARD_W - 168;
  const illusH = 404;
  ctx.fillStyle = '#fffdf7';
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 6;
  drawRoundRect(ctx, illusX, illusY, illusW, illusH, 24);
  ctx.fill();
  ctx.stroke();

  drawEndingPose(ctx, scene, result, CARD_W / 2, illusY + illusH / 2, illusW, illusH);

  // 5. Three Stat Boxes (First stat adapts to ending!)
  const statY = 844;
  const statH = 178;
  const gap = 24;
  const firstW = 352;
  const otherW = (CARD_W - 168 - firstW - gap * 2) / 2;

  const isWin = result.ending === 'on_time';
  const minutesEarly = getMinutesEarly(result);
  const segShort = getSegmentShortName(result.reachedSegment, result.routeId);

  const stats: Array<{
    x: number;
    w: number;
    label: string;
    lines: string[];
    color: string;
    bg: string;
    fontSize: number;
  }> = [
    isWin
      ? {
          x: 84,
          w: firstW,
          label: getRouteEndingMeta(getRouteById(result.routeId), 'on_time').title,
          lines: minutesEarly > 0 ? [`提前 ${minutesEarly} 分钟`] : [getRouteById(result.routeId).endpointName ? '压哨到达' : '压哨打卡'],
          color: '#0f766e',
          bg: '#f0fdfa',
          fontSize: minutesEarly > 0 ? 46 : 48,
        }
      : {
          x: 84,
          w: firstW,
          label: `倒在第 ${result.reachedSegment} 段`,
          lines: [segShort],
          color: '#b91c1c',
          bg: '#fef2f2',
          fontSize: 48,
        },
    {
      x: 84 + firstW + gap,
      w: otherW,
      label: '被撞次数',
      lines: [`${result.hitsTaken} 次`],
      color: '#c2410c',
      bg: '#fff7ed',
      fontSize: 52,
    },
    {
      x: 84 + firstW + gap * 2 + otherW,
      w: otherW,
      label: '擦肩而过',
      lines: [`${result.nearMissCount} 次`],
      color: '#b45309',
      bg: '#fefce8',
      fontSize: 52,
    },
  ];

  for (const st of stats) {
    ctx.fillStyle = st.bg;
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 5;
    drawRoundRect(ctx, st.x, statY, st.w, statH, 20);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#475569';
    ctx.font = canvasFont(26);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(st.label, st.x + st.w / 2, statY + 46);

    let fz = st.fontSize;
    ctx.font = canvasFont(fz);
    const maxLineW = st.w - 32;
    while (st.lines.some((l) => ctx.measureText(l).width > maxLineW) && fz > 28) {
      fz -= 2;
      ctx.font = canvasFont(fz);
    }
    ctx.fillStyle = st.color;
    st.lines.forEach((line, i) => {
      const ly = statY + 116 + (i - (st.lines.length - 1) / 2) * (fz + 6);
      ctx.fillText(line, st.x + st.w / 2, ly);
    });
  }

  // 6. Roast Quote Speech Box
  const quoteY = 1054;
  const quoteH = 118;
  ctx.fillStyle = '#fef08a';
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 5;
  drawRoundRect(ctx, 84, quoteY, CARD_W - 168, quoteH, 18);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#111827';
  ctx.font = canvasFont(30);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const qLines = wrapTextLines(ctx, `“${roast}”`, CARD_W - 220, 2);
  const startQY = quoteY + quoteH / 2 - ((qLines.length - 1) * 38) / 2;
  qLines.forEach((line, idx) => {
    ctx.fillText(line, CARD_W / 2, startQY + idx * 38);
  });

  // 7. Bottom Footer (WeChat = QR + URL + game + author; Xiaohongshu = ONLY game + author + safety line)
  const footY = 1202;
  if (variant === 'wechat') {
    const qrSize = 156;
    const qrX = CARD_W - 84 - qrSize;
    const qrY = footY;

    const qrCanvas = document.createElement('canvas');
    await QRCode.toCanvas(qrCanvas, shareUrl, {
      width: qrSize,
      margin: 1,
      color: { dark: '#111827', light: '#fffdf7' },
      errorCorrectionLevel: 'M',
    });
    ctx.fillStyle = '#fffdf7';
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 4;
    drawRoundRect(ctx, qrX - 8, qrY - 8, qrSize + 16, qrSize + 16, 12);
    ctx.fill();
    ctx.stroke();
    ctx.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#111827';
    ctx.font = canvasFont(30);
    ctx.fillText(shareConfig.cardFooterTip || '扫码来挑战 · 看你能活到第几段', 88, footY + 6);

    ctx.fillStyle = '#334155';
    ctx.font = canvasFont(24);
    const displayUrl = getDisplayShareUrl();
    const shortUrl = displayUrl.length > 38 ? `${displayUrl.slice(0, 38)}…` : displayUrl;
    ctx.fillText(`🔗 ${shortUrl}`, 88, footY + 56);

    ctx.fillStyle = '#0f172a';
    ctx.font = canvasFont(26);
    ctx.fillText(`作者：${shareConfig.authorName}`, 88, footY + 98);

    ctx.fillStyle = '#64748b';
    ctx.font = canvasFont(20);
    ctx.fillText(getSafetyFooter(), 88, footY + 138);
  } else {
    // Xiaohongshu clean edition: no QR code, no URL
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#111827';
    ctx.font = canvasFont(42);
    ctx.fillText(`《${linesConfig.ui.gameTitle}》`, CARD_W / 2, footY + 46);

    ctx.fillStyle = '#334155';
    ctx.font = canvasFont(30);
    ctx.fillText(`作者：${shareConfig.authorName}`, CARD_W / 2, footY + 102);

    ctx.fillStyle = '#64748b';
    ctx.font = canvasFont(22);
    ctx.fillText(getSafetyFooter(), CARD_W / 2, footY + 148);
  }

  return { dataUrl: canvas.toDataURL('image/png'), shareUrl };
}

export function showShareCardOverlay(
  dataUrl: string,
  variant: ShareCardVariant,
  mobileMode: boolean,
  downloadFilename: string,
  onSwitchVariant: (next: ShareCardVariant) => void,
): void {
  const existing = document.getElementById('hdd-share-overlay');
  existing?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'hdd-share-overlay';
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:10010',
    'background:rgba(15,23,42,0.96)',
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'justify-content:center',
    'gap:10px',
    'padding:12px',
    'overflow:auto',
  ].join(';');

  const variantName = variant === 'wechat' ? '微信版' : '小红书版';
  const nextVariant: ShareCardVariant = variant === 'wechat' ? 'xiaohongshu' : 'wechat';
  const nextLabel = nextVariant === 'wechat' ? '切换微信版' : '切换小红书版';

  const tip = document.createElement('div');
  tip.textContent = mobileMode
    ? `${variantName} · 长按下方图片即可保存到相册`
    : `${variantName} · 已保存 PNG，也可右键图片另存为`;
  tip.style.cssText = [
    'color:#fde047',
    'font-size:15px',
    'font-weight:400',
    'text-align:center',
    'padding:6px 14px',
    'background:rgba(30,41,59,0.9)',
    'border-radius:999px',
    'border:1px solid #facc15',
    'flex-shrink:0',
  ].join(';');

  const img = document.createElement('img');
  img.src = dataUrl;
  img.alt = `活到地铁口 分享卡 ${variantName}`;
  img.style.cssText = [
    'max-width:96vw',
    'max-height:76vh',
    'width:auto',
    'height:auto',
    'object-fit:contain',
    'border-radius:10px',
    'box-shadow:0 12px 36px rgba(0,0,0,0.55)',
    'touch-action:auto',
    'user-select:auto',
    '-webkit-user-select:auto',
    '-webkit-touch-callout:default',
  ].join(';');

  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;justify-content:center;flex-shrink:0;';

  if (!mobileMode) {
    const dlBtn = document.createElement('button');
    dlBtn.textContent = '重新下载 PNG';
    dlBtn.style.cssText = [
      'padding:10px 18px',
      'border:none',
      'border-radius:8px',
      'background:#22c55e',
      'color:#052e16',
      'font-size:15px',
      'font-weight:400',
      'cursor:pointer',
    ].join(';');
    dlBtn.addEventListener('click', () => triggerPngDownload(dataUrl, downloadFilename));
    btnRow.appendChild(dlBtn);
  }

  const switchBtn = document.createElement('button');
  switchBtn.textContent = nextLabel;
  switchBtn.style.cssText = [
    'padding:10px 18px',
    'border:1px solid #facc15',
    'border-radius:8px',
    'background:#713f12',
    'color:#fef08a',
    'font-size:15px',
    'font-weight:400',
    'cursor:pointer',
  ].join(';');
  switchBtn.addEventListener('click', () => onSwitchVariant(nextVariant));
  btnRow.appendChild(switchBtn);

  const closeBtn = document.createElement('button');
  closeBtn.textContent = '关闭预览';
  closeBtn.style.cssText = [
    'padding:10px 22px',
    'border:1px solid #64748b',
    'border-radius:8px',
    'background:#334155',
    'color:#f8fafc',
    'font-size:15px',
    'font-weight:400',
    'cursor:pointer',
  ].join(';');
  closeBtn.addEventListener('click', () => overlay.remove());
  btnRow.appendChild(closeBtn);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  overlay.append(tip, img, btnRow);
  document.body.appendChild(overlay);
}

export function triggerPngDownload(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export async function saveOrPreviewShareCard(
  scene: Phaser.Scene,
  result: RunResult,
  title: TitleEntry,
  roast: string,
  variant: ShareCardVariant,
): Promise<void> {
  const { dataUrl } = await generateShareCardDataUrl(scene, result, title, roast, variant);
  const mobile = isMobileDevice() || isWeChatBrowser();
  const filename = `huo-dao-ditiekou-${result.date}-${result.routeId}-${variant}.png`;
  if (!mobile) {
    triggerPngDownload(dataUrl, filename);
  }
  showShareCardOverlay(dataUrl, variant, mobile, filename, (next) => {
    void saveOrPreviewShareCard(scene, result, title, roast, next);
  });
}

/**
 * Prompts player to choose between WeChat (with QR & URL) and Xiaohongshu (clean, no QR/URL) edition.
 */
export function openShareVariantPicker(
  scene: Phaser.Scene,
  result: RunResult,
  title: TitleEntry,
  roast: string,
): void {
  const existing = document.getElementById('hdd-variant-picker');
  existing?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'hdd-variant-picker';
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:10005',
    'background:rgba(15,23,42,0.86)',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'padding:20px',
  ].join(';');

  const panel = document.createElement('div');
  panel.style.cssText = [
    'width:min(92vw,440px)',
    'background:#1e293b',
    'border:2px solid #facc15',
    'border-radius:16px',
    'padding:22px 20px',
    'color:#f8fafc',
    'text-align:center',
    'box-shadow:0 16px 40px rgba(0,0,0,0.55)',
  ].join(';');

  const heading = document.createElement('h3');
  heading.textContent = '选择要保存的分享卡版本';
  heading.style.cssText = 'font-size:18px;font-weight:400;color:#fde047;margin:0 0 14px 0;';

  const makeChoice = (
    titleText: string,
    descText: string,
    bg: string,
    fg: string,
    variant: ShareCardVariant,
  ) => {
    const btn = document.createElement('button');
    btn.style.cssText = [
      'width:100%',
      'padding:14px 16px',
      'margin-bottom:10px',
      'border:none',
      'border-radius:10px',
      `background:${bg}`,
      `color:${fg}`,
      'cursor:pointer',
      'text-align:left',
    ].join(';');
    const t = document.createElement('div');
    t.textContent = titleText;
    t.style.cssText = 'font-size:16px;font-weight:400;margin-bottom:2px;';
    const d = document.createElement('div');
    d.textContent = descText;
    d.style.cssText = 'font-size:12px;opacity:0.88;';
    btn.append(t, d);
    btn.addEventListener('click', () => {
      overlay.remove();
      void saveOrPreviewShareCard(scene, result, title, roast, variant);
    });
    return btn;
  };

  const wechatBtn = makeChoice(
    '微信版',
    '带二维码和挑战链接，适合发群聊 / 朋友圈',
    '#22c55e',
    '#052e16',
    'wechat',
  );
  const xhsBtn = makeChoice(
    '小红书版',
    '无二维码和网址，只留游戏名与作者，防限流',
    '#f43f5e',
    '#ffffff',
    'xiaohongshu',
  );

  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = '取消';
  cancelBtn.style.cssText = [
    'margin-top:4px',
    'padding:8px 24px',
    'border:1px solid #64748b',
    'border-radius:8px',
    'background:#334155',
    'color:#e2e8f0',
    'font-size:14px',
    'font-weight:400',
    'cursor:pointer',
  ].join(';');
  cancelBtn.addEventListener('click', () => overlay.remove());

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  panel.append(heading, wechatBtn, xhsBtn, cancelBtn);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
}
