import type Phaser from 'phaser';

export const GAME_FONT_NAME = 'ZCOOL KuaiLe';
export const GAME_FONT_FAMILY = `"${GAME_FONT_NAME}", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif`;

const DEFAULT_STROKE = '#0f172a';
const DEFAULT_SHADOW_COLOR = 'rgba(0, 0, 0, 0.45)';

function parseFontSizePx(fontSize: string | number | undefined): number {
  if (typeof fontSize === 'number' && Number.isFinite(fontSize)) return fontSize;
  if (typeof fontSize === 'string') {
    const parsed = Number.parseFloat(fontSize);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 16;
}

function defaultStrokeThickness(fontSizePx: number): number {
  if (fontSizePx >= 48) return 6;
  if (fontSizePx >= 28) return 4;
  if (fontSizePx >= 20) return 3;
  if (fontSizePx >= 15) return 2;
  return 1;
}

function normalizeFontStyle(fontStyle: string | undefined): string {
  // ZCOOL KuaiLe only ships weight 400; faux-bold thickens strokes and blurs small CJK glyphs.
  if (!fontStyle) return 'normal';
  const cleaned = fontStyle.replace(/\bbold\b/gi, '').trim();
  return cleaned || 'normal';
}

export interface GameTextOptions {
  /** Set false for dark text on bright/light backgrounds (buttons, pills, speech bubbles). */
  outline?: boolean;
  /** Set false to disable drop shadow. */
  shadow?: boolean;
}

/**
 * Unified text style helper: ZCOOL KuaiLe font, black stroke outline, and subtle drop shadow.
 */
export function createTextStyle(
  style: Phaser.Types.GameObjects.Text.TextStyle = {},
  options: GameTextOptions = {},
): Phaser.Types.GameObjects.Text.TextStyle {
  const fontSizePx = parseFontSizePx(style.fontSize);
  const useOutline = options.outline !== false && style.strokeThickness !== 0;
  const useShadow = options.shadow !== false && style.shadow === undefined;

  const stroke = style.stroke ?? DEFAULT_STROKE;
  const strokeThickness = useOutline
    ? style.strokeThickness ?? defaultStrokeThickness(fontSizePx)
    : 0;

  const shadow: Phaser.Types.GameObjects.Text.TextShadow =
    style.shadow ??
    (useShadow
      ? {
          offsetX: 0,
          offsetY: fontSizePx >= 36 ? 3 : 2,
          color: DEFAULT_SHADOW_COLOR,
          blur: fontSizePx >= 36 ? 4 : 2,
          fill: true,
          stroke: useOutline,
        }
      : {
          offsetX: 0,
          offsetY: 0,
          color: 'rgba(0, 0, 0, 0)',
          blur: 0,
          fill: false,
          stroke: false,
        });

  return {
    ...style,
    fontFamily: GAME_FONT_FAMILY,
    fontStyle: normalizeFontStyle(style.fontStyle),
    stroke,
    strokeThickness,
    shadow,
  };
}

/**
 * Unified replacement for `scene.add.text(...)`.
 */
export function addText(
  scene: Phaser.Scene,
  x: number,
  y: number,
  text: string | string[],
  style: Phaser.Types.GameObjects.Text.TextStyle = {},
  options: GameTextOptions = {},
): Phaser.GameObjects.Text {
  return scene.add.text(x, y, text, createTextStyle(style, options));
}

/**
 * Canvas 2D font shorthand using the unified game font family (weight 400).
 */
export function canvasFont(sizePx: number): string {
  return `400 ${Math.round(sizePx)}px ${GAME_FONT_FAMILY}`;
}

/**
 * Waits for ZCOOL KuaiLe unicode-range subsets covering `sampleText` to load,
 * capping the wait at `timeoutMs` so slow networks fall back to system fonts.
 */
export async function waitForGameFont(
  sampleText = '活到地铁口0123456789',
  timeoutMs = 3000,
): Promise<boolean> {
  if (typeof document === 'undefined' || !document.fonts?.load) {
    return false;
  }

  const uniqueChars = Array.from(new Set(sampleText)).join('') || '活到地铁口';
  let timerId: number | undefined;

  const loadPromise = document.fonts
    .load(`400 24px "${GAME_FONT_NAME}"`, uniqueChars)
    .then((faces) => faces.length > 0)
    .catch(() => false);

  const timeoutPromise = new Promise<boolean>((resolve) => {
    timerId = window.setTimeout(() => resolve(false), timeoutMs);
  });

  try {
    return await Promise.race([loadPromise, timeoutPromise]);
  } finally {
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
    }
  }
}
