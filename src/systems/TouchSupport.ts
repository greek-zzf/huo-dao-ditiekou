import Phaser from 'phaser';

/** Phones and tablets (finger as the main pointer). Touch laptops with a mouse count as desktop. */
export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(pointer: coarse)').matches) return true;
  } catch {
    // ignore
  }
  return false;
}

/** Short haptic tick on Android browsers; silently ignored where unsupported (iOS Safari). */
export function tryVibrate(pattern: number | number[]): void {
  if (!isTouchDevice()) return;
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // ignore
  }
}

/**
 * On phones, enter fullscreen and lock landscape when a run starts, so the browser bars
 * stop eating the short side of a landscape screen. Must run inside a tap handler.
 * No-op where the Fullscreen API is missing (iPhone Safari) or already fullscreen.
 */
export function enterMobileFullscreen(scene: Phaser.Scene): void {
  if (!isTouchDevice()) return;
  const scale = scene.scale;
  if (!scale.fullscreen.available || scale.isFullscreen) return;
  scale.once(Phaser.Scale.Events.ENTER_FULLSCREEN, () => {
    const orientation = (screen as Screen & {
      orientation?: { lock?: (o: string) => Promise<void> };
    }).orientation;
    try {
      orientation?.lock?.('landscape')?.catch(() => undefined);
    } catch {
      // ignore
    }
  });
  try {
    scale.startFullscreen();
  } catch {
    // ignore: stays in the normal browser view
  }
}
