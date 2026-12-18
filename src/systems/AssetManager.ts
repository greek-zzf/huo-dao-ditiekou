import Phaser from 'phaser';
import rawTuning from '../config/tuning.json';
import rawBikes from '../config/bikes.json';
import rawSegments from '../config/segments.json';
import type { BikeConfig, SegmentConfig, TuningConfig } from '../types';

const tuning = rawTuning as TuningConfig;
const bikes = rawBikes as BikeConfig[];
const segments = rawSegments as SegmentConfig[];

export interface AssetProbeResult {
  images: string[];
  audio: string[];
}

/**
 * All image texture keys supported by the game (resolved to public/assets/<key>.png).
 * If a PNG is missing, the game falls back cleanly to colored greybox shapes.
 */
export const IMAGE_ASSET_KEYS: string[] = Array.from(
  new Set<string>([
    // Player
    tuning.player.sprite,
    tuning.player.sprintSprite,
    tuning.player.hitSprite,
    tuning.player.helmetSprite,
    // Bikes (9 types + Boss, plus dedicated vertical _down / _up sprites where needed)
    ...bikes.flatMap((b) =>
      [b.sprite, b.verticalSprites?.down, b.verticalSprites?.up].filter(
        (k): k is string => Boolean(k),
      ),
    ),
    // Items
    ...Object.values(tuning.items.specs).map((i) => i.sprite),
    // Static Obstacles
    ...Object.values(tuning.obstacles.specs).map((o) => o.sprite),
    // Segment Backgrounds
    ...segments.map((s) => s.bgSprite),
    // World Props & FX
    'prop_subway_gate',
    'prop_traffic_light',
    'prop_checkpoint',
    'fx_star',
    'fx_rain',
    'fx_shout_ring',
  ]),
);

/**
 * All audio keys supported by the game (resolved to public/assets/<key>.mp3).
 * If an audio file is missing, playback is a silent no-op.
 */
export const AUDIO_ASSET_KEYS: string[] = Array.from(
  new Set<string>([
    // Bike-specific horns / audio warnings
    ...bikes.map((b) => b.sfx),
    // Core gameplay & event SFX
    'sfx_shout',
    'sfx_hit',
    'sfx_helmet_block',
    'sfx_near_miss',
    'sfx_pickup',
    'sfx_cargo_drop',
    'sfx_event_alert',
    'sfx_rain_loop',
    'sfx_finish_subway',
    'sfx_fail',
  ]),
);

const ASSET_BASE_PATH = './assets';

async function probeUrl(url: string, kind: 'image' | 'audio'): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
    if (!res.ok) return false;
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    // Guard against Vite / SPA servers returning index.html with 200 OK for missing files
    if (ct.includes('text/html') || ct.includes('text/plain') || ct.includes('application/json')) {
      return false;
    }
    if (kind === 'image') {
      return ct.startsWith('image/') || ct === '' || ct.includes('octet-stream');
    }
    return ct.startsWith('audio/') || ct === '' || ct.includes('octet-stream');
  } catch {
    return false;
  }
}

export async function probeAvailableAssets(): Promise<AssetProbeResult> {
  const imageChecks = IMAGE_ASSET_KEYS.map(async (key) => {
    const ok = await probeUrl(`${ASSET_BASE_PATH}/${key}.png`, 'image');
    return ok ? key : null;
  });
  const audioChecks = AUDIO_ASSET_KEYS.map(async (key) => {
    const ok = await probeUrl(`${ASSET_BASE_PATH}/${key}.mp3`, 'audio');
    return ok ? key : null;
  });

  const [imgResults, audioResults] = await Promise.all([
    Promise.all(imageChecks),
    Promise.all(audioChecks),
  ]);

  return {
    images: imgResults.filter((k): k is string => k !== null),
    audio: audioResults.filter((k): k is string => k !== null),
  };
}

export function queueAvailableAssets(
  scene: Phaser.Scene,
  available: AssetProbeResult,
): number {
  let queued = 0;
  for (const key of available.images) {
    if (!scene.textures.exists(key)) {
      scene.load.image(key, `${ASSET_BASE_PATH}/${key}.png`);
      queued += 1;
    }
  }
  for (const key of available.audio) {
    if (!scene.cache.audio.exists(key)) {
      scene.load.audio(key, `${ASSET_BASE_PATH}/${key}.mp3`);
      queued += 1;
    }
  }
  return queued;
}

export function hasTexture(scene: Phaser.Scene, key: string): boolean {
  if (!key || !scene.textures.exists(key)) return false;
  const tex = scene.textures.get(key);
  return Boolean(tex && tex.key !== '__MISSING');
}

export function hasAudio(scene: Phaser.Scene, key: string): boolean {
  return Boolean(key && scene.cache.audio.exists(key));
}

export function playSfx(
  scene: Phaser.Scene,
  key: string,
  config?: Phaser.Types.Sound.SoundConfig,
): void {
  if (!hasAudio(scene, key)) return;
  try {
    scene.sound.play(key, config);
  } catch {
    // Browser autoplay lock or missing decoder: fail silently
  }
}

export function startLoopSfx(
  scene: Phaser.Scene,
  key: string,
  volume = 0.35,
): Phaser.Sound.BaseSound | null {
  if (!hasAudio(scene, key)) return null;
  try {
    const sound = scene.sound.add(key, { loop: true, volume });
    sound.play();
    return sound;
  } catch {
    return null;
  }
}

export function stopAndDestroySound(sound: Phaser.Sound.BaseSound | null | undefined): void {
  if (!sound) return;
  try {
    if (sound.isPlaying) {
      sound.stop();
    }
    sound.destroy();
  } catch {
    // Ignore cleanup errors
  }
}
