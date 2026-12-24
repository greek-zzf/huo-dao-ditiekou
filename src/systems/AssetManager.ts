import Phaser from 'phaser';
import { isTouchDevice } from './TouchSupport';
import rawTuning from '../config/tuning.json';
import rawBikes from '../config/bikes.json';
import rawRoutes from '../config/routes.json';
import type { BikeConfig, RouteConfig, TuningConfig } from '../types';
import { addText } from './TextStyle';

const tuning = rawTuning as TuningConfig;
const bikes = rawBikes as BikeConfig[];
const routes = rawRoutes as RouteConfig[];

export interface AssetProbeResult {
  images: string[];
  audio: string[];
}

export const COMMON_IMAGE_KEYS: string[] = Array.from(
  new Set<string>([
    tuning.player.sprite,
    tuning.player.sprintSprite,
    tuning.player.hitSprite,
    tuning.player.helmetSprite,
    ...Object.values(tuning.items.specs).map((i) => i.sprite),
    ...Object.values(tuning.obstacles.specs).map((o) => o.sprite),
    'prop_metro_entrance',
    'prop_metro_shutter',
    'prop_metro_totem',
    'prop_road_cone',
    'prop_traffic_light',
    'prop_checkpoint',
    'prop_lamp_post',
    'prop_street_tree',
    'prop_fence',
    'prop_sign_post',
    'title_keyart',
    'fx_star',
    'fx_rain',
    'fx_shout_ring',
  ]),
);

export const COMMON_AUDIO_KEYS: string[] = Array.from(
  new Set<string>([
    'sfx_shout',
    'sfx_hit',
    'sfx_helmet_block',
    'sfx_near_miss',
    'sfx_smash',
    'sfx_rage',
    'sfx_topple',
    'sfx_pickup',
    'sfx_event_alert',
    'sfx_rain_loop',
    'sfx_finish_subway',
    'sfx_shutter',
    'sfx_fail',
    'sfx_stamp',
  ]),
);

export function getRouteAssetKeys(route: RouteConfig): {
  images: string[];
  audio: string[];
} {
  if (route.assets) {
    return {
      images: Array.from(new Set(route.assets.images)),
      audio: Array.from(new Set(route.assets.audio)),
    };
  }
  return {
    images: Array.from(
      new Set<string>([
        ...bikes.flatMap((b) =>
          [b.sprite, b.verticalSprites?.down, b.verticalSprites?.up].filter(
            (k): k is string => Boolean(k),
          ),
        ),
        ...route.segments.map((s) => s.bgSprite),
      ]),
    ),
    audio: Array.from(new Set<string>([...bikes.map((b) => b.sfx), 'sfx_cargo_drop'])),
  };
}

export const IMAGE_ASSET_KEYS: string[] = Array.from(
  new Set<string>([
    ...COMMON_IMAGE_KEYS,
    ...routes.flatMap((r) => getRouteAssetKeys(r).images),
  ]),
);

export const AUDIO_ASSET_KEYS: string[] = Array.from(
  new Set<string>([
    ...COMMON_AUDIO_KEYS,
    ...routes.flatMap((r) => getRouteAssetKeys(r).audio),
  ]),
);

const probeResultCache = new Map<string, boolean>();

const ASSET_BASE_PATH = './assets';
const MUTE_STORAGE_KEY = 'huo_dao_ditiekou_muted';
const MAX_CONCURRENT_HORNS = 3;
const HORN_DEBOUNCE_MS = 120;

// Balanced mix table: horns sit clearly below player feedback & outcome cues.
const DEFAULT_VOLUMES: Record<string, number> = {
  sfx_horn_normal: 0.24,
  sfx_horn_sidewalk: 0.30,
  sfx_horn_wrong_way: 0.32,
  sfx_horn_delivery: 0.28,
  sfx_horn_red_light: 0.30,
  sfx_horn_passenger: 0.24,
  sfx_horn_cargo: 0.26,
  sfx_horn_raincoat: 0.26,
  sfx_horn_boss: 0.48,
  sfx_bike_dj: 0.50,
  sfx_rain_loop: 0.24,
  sfx_shout: 0.58,
  sfx_hit: 0.62,
  sfx_helmet_block: 0.60,
  sfx_near_miss: 0.44,
  sfx_smash: 0.62,
  sfx_rage: 0.6,
  sfx_topple: 0.5,
  sfx_shutter: 0.5,
  sfx_pickup: 0.55,
  sfx_cargo_drop: 0.54,
  sfx_event_alert: 0.55,
  sfx_finish_subway: 0.66,
  sfx_fail: 0.60,
  sfx_stamp: 0.65,
  sfx_domino: 0.6,
  sfx_kickstand: 0.4,
  sfx_splash: 0.45,
  sfx_horn_wave: 0.5,
  sfx_flash: 0.45,
  sfx_bass_boom: 0.6,
  sfx_tire_hiss: 0.4,
};

interface ActiveHornEntry {
  key: string;
  sound: Phaser.Sound.BaseSound;
  isBoss: boolean;
  startedAt: number;
}

let audioUnlockedByGesture = false;
let muteInitialized = false;
let isMutedState = false;
const activeHorns: ActiveHornEntry[] = [];
const lastHornAt = new Map<string, number>();
const seamlessBufferCache = new Map<string, AudioBuffer>();

function readStoredMute(): boolean {
  try {
    return localStorage.getItem(MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredMute(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // Ignore storage errors (private mode, sandboxed iframe, etc.)
  }
}

export function initMuteState(scene: Phaser.Scene): boolean {
  if (!muteInitialized) {
    isMutedState = readStoredMute();
    muteInitialized = true;
  }
  scene.sound.mute = isMutedState;
  return isMutedState;
}

export function isAudioMuted(): boolean {
  if (!muteInitialized) {
    isMutedState = readStoredMute();
    muteInitialized = true;
  }
  return isMutedState;
}

export function setAudioMuted(scene: Phaser.Scene, muted: boolean): boolean {
  isMutedState = muted;
  muteInitialized = true;
  scene.sound.mute = muted;
  writeStoredMute(muted);
  return isMutedState;
}

export function toggleAudioMute(scene: Phaser.Scene): boolean {
  return setAudioMuted(scene, !isAudioMuted());
}

/**
 * Unlocks Web Audio on the first real user pointer/key gesture.
 * Safe to call repeatedly across scenes.
 */
export function unlockAudioOnGesture(scene: Phaser.Scene): void {
  audioUnlockedByGesture = true;
  const sm = scene.sound as Phaser.Sound.WebAudioSoundManager;
  try {
    if (typeof sm.unlock === 'function') {
      sm.unlock();
    }
    const ctx = sm.context;
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume();
    }
  } catch {
    // Ignore browsers without Web Audio API
  }
}

export function isAudioReady(scene: Phaser.Scene): boolean {
  if (!audioUnlockedByGesture) return false;
  const sm = scene.sound as Phaser.Sound.WebAudioSoundManager;
  if (sm.locked) return false;
  if (sm.context && sm.context.state === 'suspended') return false;
  return true;
}

/**
 * Attaches a persistent M-key mute shortcut and clickable HUD indicator badge.
 */
export function attachMuteToggleUI(
  scene: Phaser.Scene,
  x: number,
  y: number,
  depth = 110,
): { container: Phaser.GameObjects.Container; refresh: () => void } {
  initMuteState(scene);

  const container = scene.add
    .container(x, y)
    .setScrollFactor(0)
    .setDepth(depth);

  const bg = scene.add
    .rectangle(0, 0, 118, 28, 0x1e293b, 0.92)
    .setStrokeStyle(1.5, 0x64748b)
    .setInteractive({ useHandCursor: true });

  const label = addText(scene, 0, 0, '', {
    fontSize: '13px',
    color: '#e2e8f0',
  }).setOrigin(0.5);

  container.add([bg, label]);
  // Children must also ignore the camera, or the tap area drifts away when the camera scrolls
  bg.setScrollFactor(0);
  label.setScrollFactor(0);

  const touch = isTouchDevice();
  const refresh = () => {
    const muted = isAudioMuted();
    if (muted) {
      bg.setFillStyle(0x7f1d1d, 0.92).setStrokeStyle(1.5, 0xf87171);
      label.setText(touch ? '🔇 已静音' : '🔇 已静音 [M]').setColor('#fecaca');
    } else {
      bg.setFillStyle(0x14532d, 0.90).setStrokeStyle(1.5, 0x4ade80);
      label.setText(touch ? '🔊 音效开' : '🔊 音效开 [M]').setColor('#bbf7d0');
    }
  };

  const onToggle = () => {
    unlockAudioOnGesture(scene);
    toggleAudioMute(scene);
    refresh();
  };

  bg.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, onToggle);

  const onKeyM = () => onToggle();
  scene.input.keyboard?.on(Phaser.Input.Keyboard.Events.KEY_DOWN + 'M', onKeyM);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
    scene.input.keyboard?.off(Phaser.Input.Keyboard.Events.KEY_DOWN + 'M', onKeyM);
  });

  refresh();
  return { container, refresh };
}

async function probeUrl(url: string, kind: 'image' | 'audio'): Promise<boolean> {
  const cached = probeResultCache.get(url);
  if (cached !== undefined) return cached;
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
    if (!res.ok) {
      probeResultCache.set(url, false);
      return false;
    }
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('text/plain') || ct.includes('application/json')) {
      probeResultCache.set(url, false);
      return false;
    }
    const ok =
      kind === 'image'
        ? ct.startsWith('image/') || ct === '' || ct.includes('octet-stream')
        : ct.startsWith('audio/') || ct === '' || ct.includes('octet-stream');
    probeResultCache.set(url, ok);
    return ok;
  } catch {
    return false;
  }
}

export async function probeAssetKeys(
  imageKeys: readonly string[],
  audioKeys: readonly string[],
): Promise<AssetProbeResult> {
  const imageChecks = Array.from(new Set(imageKeys)).map(async (key) => {
    const ok = await probeUrl(`${ASSET_BASE_PATH}/${key}.webp`, 'image');
    return ok ? key : null;
  });
  const audioChecks = Array.from(new Set(audioKeys)).map(async (key) => {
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

export async function probeBootAssets(route: RouteConfig): Promise<AssetProbeResult> {
  const routeKeys = getRouteAssetKeys(route);
  return probeAssetKeys(
    [...COMMON_IMAGE_KEYS, ...routeKeys.images],
    [...COMMON_AUDIO_KEYS, ...routeKeys.audio],
  );
}

export function getMissingRouteAssetKeys(
  scene: Phaser.Scene,
  route: RouteConfig,
): { images: string[]; audio: string[] } {
  const keys = getRouteAssetKeys(route);
  const images = keys.images.filter((key) => {
    if (scene.textures.exists(key)) return false;
    return probeResultCache.get(`${ASSET_BASE_PATH}/${key}.webp`) !== false;
  });
  const audio = keys.audio.filter((key) => {
    if (scene.cache.audio.exists(key)) return false;
    return probeResultCache.get(`${ASSET_BASE_PATH}/${key}.mp3`) !== false;
  });
  return { images, audio };
}

export function isRouteAssetsLoaded(scene: Phaser.Scene, route: RouteConfig): boolean {
  const missing = getMissingRouteAssetKeys(scene, route);
  return missing.images.length === 0 && missing.audio.length === 0;
}

/**
 * Lazily probes and loads a route's assets on demand.
 * Returns true if it actually had to load assets, false if already ready.
 */
export async function ensureRouteAssetsLoaded(
  scene: Phaser.Scene,
  route: RouteConfig,
  onProgress?: (progress: number) => void,
): Promise<boolean> {
  const missing = getMissingRouteAssetKeys(scene, route);
  if (missing.images.length === 0 && missing.audio.length === 0) {
    return false;
  }

  onProgress?.(0.05);
  const available = await probeAssetKeys(missing.images, missing.audio);
  onProgress?.(0.2);

  const queued = queueAvailableAssets(scene, available);
  if (queued === 0) {
    onProgress?.(1);
    return true;
  }

  await new Promise<void>((resolve) => {
    const handleProgress = (value: number) => {
      onProgress?.(0.2 + 0.8 * Math.max(0, Math.min(1, value)));
    };
    const handleError = () => {
      // Optional asset missing or corrupt: fall back cleanly to greybox / silent audio
    };
    const cleanup = () => {
      scene.load.off(Phaser.Loader.Events.PROGRESS, handleProgress);
      scene.load.off(Phaser.Loader.Events.FILE_LOAD_ERROR, handleError);
    };
    scene.load.on(Phaser.Loader.Events.PROGRESS, handleProgress);
    scene.load.on(Phaser.Loader.Events.FILE_LOAD_ERROR, handleError);
    scene.load.once(Phaser.Loader.Events.COMPLETE, () => {
      cleanup();
      onProgress?.(1);
      resolve();
    });
    scene.load.start();
  });

  return true;
}

export async function probeAvailableAssets(): Promise<AssetProbeResult> {
  return probeAssetKeys(IMAGE_ASSET_KEYS, AUDIO_ASSET_KEYS);
}

export function queueAvailableAssets(
  scene: Phaser.Scene,
  available: AssetProbeResult,
): number {
  let queued = 0;
  for (const key of available.images) {
    if (!scene.textures.exists(key)) {
      scene.load.image(key, `${ASSET_BASE_PATH}/${key}.webp`);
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

function pruneActiveHorns(): void {
  const now = performance.now();
  for (let i = activeHorns.length - 1; i >= 0; i--) {
    const entry = activeHorns[i];
    if (!entry.sound || !entry.sound.isPlaying || now - entry.startedAt > 3000) {
      activeHorns.splice(i, 1);
    }
  }
}

export function getBalancedVolume(key: string, requested?: number): number {
  const base = DEFAULT_VOLUMES[key];
  if (base !== undefined) {
    return requested !== undefined ? Math.min(base, requested) : base;
  }
  return requested ?? 0.5;
}

export function playSfx(
  scene: Phaser.Scene,
  key: string,
  config?: Phaser.Types.Sound.SoundConfig,
): void {
  if (!hasAudio(scene, key) || !isAudioReady(scene) || isAudioMuted()) return;

  const isHorn = key.startsWith('sfx_horn_');
  const isBossHorn = key === 'sfx_horn_boss';
  const now = performance.now();

  if (isHorn) {
    const prev = lastHornAt.get(key) ?? 0;
    if (!isBossHorn && now - prev < HORN_DEBOUNCE_MS) return;

    pruneActiveHorns();
    if (activeHorns.length >= MAX_CONCURRENT_HORNS) {
      if (!isBossHorn) return;
      // Boss horn preempts the oldest non-boss horn
      const evictIdx = activeHorns.findIndex((h) => !h.isBoss);
      if (evictIdx >= 0) {
        const [evicted] = activeHorns.splice(evictIdx, 1);
        stopAndDestroySound(evicted.sound);
      } else {
        return;
      }
    }
  }

  const volume = getBalancedVolume(key, config?.volume);
  try {
    const sound = scene.sound.add(key, { ...config, volume });
    if (isHorn) {
      lastHornAt.set(key, now);
      const entry: ActiveHornEntry = { key, sound, isBoss: isBossHorn, startedAt: now };
      activeHorns.push(entry);
      const cleanup = () => {
        const idx = activeHorns.indexOf(entry);
        if (idx >= 0) activeHorns.splice(idx, 1);
        stopAndDestroySound(sound);
      };
      sound.once(Phaser.Sound.Events.COMPLETE, cleanup);
      sound.once(Phaser.Sound.Events.DESTROY, () => {
        const idx = activeHorns.indexOf(entry);
        if (idx >= 0) activeHorns.splice(idx, 1);
      });
    } else {
      sound.once(Phaser.Sound.Events.COMPLETE, () => stopAndDestroySound(sound));
    }
    sound.play();
  } catch {
    // Browser autoplay lock or missing decoder: fail silently
  }
}

/**
 * Strips MP3 encoder priming/trailing silence and equal-power crossfades tail->head
 * directly on the decoded AudioBuffer so loops (especially rain) never click in any browser.
 */
function buildSeamlessLoopBuffer(
  ctx: AudioContext,
  key: string,
  src: AudioBuffer,
): AudioBuffer {
  const cached = seamlessBufferCache.get(key);
  if (cached) return cached;

  const chCount = src.numberOfChannels;
  const sr = src.sampleRate;
  const n = src.length;
  const first = src.getChannelData(0);

  // Detect leading/trailing encoder padding silence
  const thresh = key === 'sfx_rain_loop' ? 0.006 : 0.003;
  let start = 0;
  while (start < n - 1 && Math.abs(first[start]) < thresh) start++;
  let end = n - 1;
  while (end > start && Math.abs(first[end]) < thresh) end--;

  // Add a small extra safety trim on rain loop to remove residual MP3 frame fade-in/out
  if (key === 'sfx_rain_loop') {
    const extra = Math.round(sr * 0.03);
    if (end - start > extra * 4) {
      start += extra;
      end -= extra;
    }
  }

  const trimmedLen = Math.max(1, end - start + 1);
  const fadeLen =
    key === 'sfx_rain_loop'
      ? Math.min(Math.round(sr * 0.16), Math.floor(trimmedLen * 0.18))
      : Math.min(Math.round(sr * 0.012), Math.floor(trimmedLen * 0.05));

  const outLen = Math.max(1, trimmedLen - fadeLen);
  const out = ctx.createBuffer(chCount, outLen, sr);

  for (let c = 0; c < chCount; c++) {
    const srcData = src.getChannelData(c);
    const dstData = out.getChannelData(c);

    for (let i = fadeLen; i < outLen; i++) {
      dstData[i] = srcData[start + i];
    }
    for (let i = 0; i < fadeLen; i++) {
      const t = i / Math.max(1, fadeLen);
      const gainIn = key === 'sfx_rain_loop' ? Math.sin(t * Math.PI * 0.5) : t;
      const gainOut = key === 'sfx_rain_loop' ? Math.cos(t * Math.PI * 0.5) : 1 - t;
      dstData[i] = srcData[start + i] * gainIn + srcData[start + outLen + i] * gainOut;
    }
  }

  seamlessBufferCache.set(key, out);
  return out;
}

export interface ManagedLoopSound {
  setVolume: (v: number) => void;
  stopAndDestroy: () => void;
}

export function startLoopSfx(
  scene: Phaser.Scene,
  key: string,
  volume?: number,
): ManagedLoopSound | null {
  if (!hasAudio(scene, key)) return null;
  const targetVol = volume ?? getBalancedVolume(key);

  const sm = scene.sound as Phaser.Sound.WebAudioSoundManager;
  if (sm.context && isAudioReady(scene)) {
    try {
      const rawBuf = scene.cache.audio.get(key) as AudioBuffer | undefined;
      if (rawBuf && typeof rawBuf.getChannelData === 'function') {
        const ctx = sm.context;
        const loopBuf = buildSeamlessLoopBuffer(ctx, key, rawBuf);
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = loopBuf;
        source.loop = true;
        // Micro fade-in avoids onset click when rain starts
        const now = ctx.currentTime;
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(Math.max(0.0001, targetVol), now + 0.08);
        source.connect(gain);
        gain.connect(sm.masterVolumeNode ?? ctx.destination);
        source.start(now);

        let stopped = false;
        return {
          setVolume: (v: number) => {
            if (stopped) return;
            const clamped = Math.max(0, Math.min(1, v));
            gain.gain.setTargetAtTime(clamped, ctx.currentTime, 0.04);
          },
          stopAndDestroy: () => {
            if (stopped) return;
            stopped = true;
            try {
              const t = ctx.currentTime;
              gain.gain.cancelScheduledValues(t);
              gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), t);
              gain.gain.linearRampToValueAtTime(0.0001, t + 0.06);
              source.stop(t + 0.07);
              window.setTimeout(() => {
                source.disconnect();
                gain.disconnect();
              }, 120);
            } catch {
              // Ignore cleanup errors
            }
          },
        };
      }
    } catch {
      // Fall back to Phaser sound manager below
    }
  }

  if (!isAudioReady(scene)) return null;
  try {
    const sound = scene.sound.add(key, { loop: true, volume: targetVol });
    sound.play();
    return {
      setVolume: (v: number) => {
        if ('setVolume' in sound) {
          (sound as Phaser.Sound.WebAudioSound).setVolume(Math.max(0, Math.min(1, v)));
        }
      },
      stopAndDestroy: () => stopAndDestroySound(sound),
    };
  } catch {
    return null;
  }
}

export function stopAndDestroySound(
  sound: Phaser.Sound.BaseSound | ManagedLoopSound | null | undefined,
): void {
  if (!sound) return;
  try {
    if ('stopAndDestroy' in sound) {
      sound.stopAndDestroy();
      return;
    }
    if (sound.isPlaying) {
      sound.stop();
    }
    sound.destroy();
  } catch {
    // Ignore cleanup errors
  }
}
