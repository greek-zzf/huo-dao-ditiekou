#!/usr/bin/env node
/**
 * Batch process all audio files in audio-raw/ into public/assets/*.mp3.
 *
 * Output specs:
 * - Mono (1 ch), 44.1 kHz, MP3 (libmp3lame, 64 kbps CBR)
 * - Normal SFX: trim leading/trailing silence + normalize active loudness + soft limiter
 * - Loop SFX (sfx_bike_dj, sfx_rain_loop): NEVER trim silence; equal-power crossfade tail->head
 *   for seamless looping + normalize loudness + soft limiter
 * - Overwrites matching <name>.mp3 in public/assets/
 * - Prints per-file stats and total size against the 1 MB budget
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const RAW_DIR = path.resolve('audio-raw');
const OUT_DIR = path.resolve('public/assets');
const SAMPLE_RATE = 44100;
const CHANNELS = 1;
const BITRATE = '64k';
const BUDGET_BYTES = 1024 * 1024; // 1 MB

const LOOP_KEYS = new Set(['sfx_bike_dj', 'sfx_rain_loop']);

const SUPPORTED_EXTS = new Set([
  '.wav',
  '.mp3',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.flac',
  '.aiff',
  '.aif',
  '.wma',
  '.webm',
]);

// Prefer lossless sources when duplicate stems exist in audio-raw/
const EXT_PRIORITY = new Map([
  ['.wav', 1],
  ['.flac', 2],
  ['.aiff', 3],
  ['.aif', 3],
  ['.m4a', 4],
  ['.aac', 5],
  ['.ogg', 6],
  ['.opus', 6],
  ['.mp3', 7],
  ['.webm', 8],
  ['.wma', 9],
]);

// Loudness normalization targets
const TARGET_ACTIVE_RMS_DB = -16.0;
const CEILING_PEAK_DB = -1.5;
const CEILING_PEAK_LIN = 10 ** (CEILING_PEAK_DB / 20); // ~0.8414
const MAX_GAIN_DB = 24.0;
const MIN_GAIN_DB = -24.0;

function checkFfmpeg() {
  const res = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (res.status !== 0 || res.error) {
    console.error('Error: ffmpeg not found. Please install ffmpeg first.');
    process.exit(1);
  }
}

function dbFromLinear(v) {
  return 20 * Math.log10(Math.max(v, 1e-12));
}

function linearFromDb(db) {
  return 10 ** (db / 20);
}

function decodeToMonoFloat32(filePath) {
  const res = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-ac',
      String(CHANNELS),
      '-ar',
      String(SAMPLE_RATE),
      '-f',
      'f32le',
      'pipe:1',
    ],
    {
      maxBuffer: 128 * 1024 * 1024,
    },
  );

  if (res.status !== 0) {
    const err = res.stderr ? res.stderr.toString('utf8').trim() : 'unknown error';
    throw new Error(`ffmpeg decode failed for ${path.basename(filePath)}: ${err}`);
  }

  const buf = res.stdout;
  const count = Math.floor(buf.byteLength / 4);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    samples[i] = buf.readFloatLE(i * 4);
  }
  return samples;
}

function removeDcOffset(samples) {
  if (samples.length === 0) return samples;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    sum += samples[i];
  }
  const mean = sum / samples.length;
  if (Math.abs(mean) < 1e-6) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    out[i] = samples[i] - mean;
  }
  return out;
}

function measurePeak(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

function measureActiveRms(samples, isLoop) {
  if (samples.length === 0) return 0;
  const peak = measurePeak(samples);
  if (peak < 1e-6) return 0;

  if (isLoop) {
    // Continuous loops (music/rain) use overall RMS for stable perceived loudness
    let sumSq = 0;
    for (let i = 0; i < samples.length; i += 1) {
      sumSq += samples[i] * samples[i];
    }
    return Math.sqrt(sumSq / samples.length);
  }

  // For one-shot SFX, exclude near-silent tails when measuring perceived loudness
  const gate = Math.max(0.008, peak * 0.06);
  let sumSq = 0;
  let activeCount = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    if (Math.abs(v) >= gate) {
      sumSq += v * v;
      activeCount += 1;
    }
  }
  if (activeCount < Math.min(64, samples.length)) {
    let fallbackSq = 0;
    for (let i = 0; i < samples.length; i += 1) {
      fallbackSq += samples[i] * samples[i];
    }
    return Math.sqrt(fallbackSq / samples.length);
  }
  return Math.sqrt(sumSq / activeCount);
}

function trimSilence(samples) {
  const n = samples.length;
  if (n === 0) return samples;
  const peak = measurePeak(samples);
  if (peak < 1e-5) return samples;

  // Threshold catches background hiss/silence while keeping gentle chime tails
  const threshold = Math.max(0.004, Math.min(0.02, peak * 0.014));
  let start = 0;
  while (start < n && Math.abs(samples[start]) < threshold) {
    start += 1;
  }
  if (start >= n) return samples;

  let end = n - 1;
  while (end > start && Math.abs(samples[end]) < threshold) {
    end -= 1;
  }

  // Preserve tiny breathing pads (4ms head, 18ms tail)
  const padHead = Math.round(0.004 * SAMPLE_RATE);
  const padTail = Math.round(0.018 * SAMPLE_RATE);
  const sliceStart = Math.max(0, start - padHead);
  const sliceEnd = Math.min(n, end + 1 + padTail);
  const out = samples.slice(sliceStart, sliceEnd);

  // Micro fade-in (3ms) and fade-out (10ms) to guarantee click-free edges
  const fadeIn = Math.min(Math.round(0.003 * SAMPLE_RATE), Math.floor(out.length / 6));
  const fadeOut = Math.min(Math.round(0.010 * SAMPLE_RATE), Math.floor(out.length / 4));
  for (let i = 0; i < fadeIn; i += 1) {
    out[i] *= i / fadeIn;
  }
  for (let i = 0; i < fadeOut; i += 1) {
    out[out.length - 1 - i] *= i / fadeOut;
  }
  return out;
}

function makeSeamlessLoop(samples) {
  const n = samples.length;
  const desiredFade = Math.round(0.25 * SAMPLE_RATE); // 250ms crossfade
  const maxFade = Math.floor(n * 0.2);
  const minFade = Math.round(0.02 * SAMPLE_RATE);

  if (maxFade < minFade) {
    console.warn('  [warn] loop file too short for crossfade; keeping original length');
    return samples;
  }

  const fadeLen = Math.min(desiredFade, maxFade);
  const outLen = n - fadeLen;
  const out = new Float32Array(outLen);

  // Copy body starting at fadeLen..outLen-1 unchanged
  for (let i = fadeLen; i < outLen; i += 1) {
    out[i] = samples[i];
  }

  // Measure correlation between head [0..fadeLen) and tail [outLen..n):
  // - High correlation (e.g. pre-aligned rhythmic loop): linear crossfade keeps energy flat (no +3dB bump)
  // - Low correlation (e.g. rain / ambience / arbitrary recordings): equal-power prevents a volume dip
  let dot = 0;
  let eHead = 0;
  let eTail = 0;
  for (let i = 0; i < fadeLen; i += 1) {
    const a = samples[i];
    const b = samples[outLen + i];
    dot += a * b;
    eHead += a * a;
    eTail += b * b;
  }
  const corr = eHead > 1e-9 && eTail > 1e-9 ? dot / Math.sqrt(eHead * eTail) : 0;
  const useLinear = corr > 0.7;

  // Blend tail [outLen..n) fading out into head [0..fadeLen) fading in.
  // Result wraps cleanly: out[outLen - 1] leads directly into samples[fadeLen] == out[fadeLen].
  for (let i = 0; i < fadeLen; i += 1) {
    const t = i / fadeLen;
    const gainIn = useLinear ? t : Math.sin(t * Math.PI * 0.5);
    const gainOut = useLinear ? 1 - t : Math.cos(t * Math.PI * 0.5);
    out[i] = samples[i] * gainIn + samples[outLen + i] * gainOut;
  }

  return out;
}

function normalizeAndLimit(samples, isLoop) {
  const rms = measureActiveRms(samples, isLoop);
  if (rms < 1e-6) {
    return { samples, rmsDb: -120, peakDb: -120, appliedGainDb: 0 };
  }

  const currentRmsDb = dbFromLinear(rms);
  const rawGainDb = TARGET_ACTIVE_RMS_DB - currentRmsDb;
  const gainDb = Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, rawGainDb));
  const gain = linearFromDb(gainDb);

  // Soft-knee limiter above 0.65 so peaks stay safely <= CEILING_PEAK_LIN without harsh clipping
  const knee = 0.65;
  const headroom = Math.max(0.05, CEILING_PEAK_LIN - knee);
  const out = new Float32Array(samples.length);

  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] * gain;
    const abs = Math.abs(v);
    if (abs <= knee) {
      out[i] = v;
    } else {
      const over = abs - knee;
      const limited = knee + headroom * Math.tanh(over / headroom);
      out[i] = v < 0 ? -limited : limited;
    }
  }

  const finalPeak = measurePeak(out);
  const finalRms = measureActiveRms(out, isLoop);
  return {
    samples: out,
    rmsDb: dbFromLinear(finalRms),
    peakDb: dbFromLinear(finalPeak),
    appliedGainDb: gainDb,
  };
}

function encodeMonoMp3(samples, outPath) {
  const buf = Buffer.allocUnsafe(samples.length * 4);
  for (let i = 0; i < samples.length; i += 1) {
    buf.writeFloatLE(samples[i], i * 4);
  }

  const res = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-f',
      'f32le',
      '-ar',
      String(SAMPLE_RATE),
      '-ac',
      String(CHANNELS),
      '-i',
      'pipe:0',
      '-c:a',
      'libmp3lame',
      '-b:a',
      BITRATE,
      '-ac',
      String(CHANNELS),
      '-ar',
      String(SAMPLE_RATE),
      '-write_xing',
      '1',
      '-id3v2_version',
      '3',
      outPath,
    ],
    {
      input: buf,
      maxBuffer: 16 * 1024 * 1024,
    },
  );

  if (res.status !== 0) {
    const err = res.stderr ? res.stderr.toString('utf8').trim() : 'unknown error';
    throw new Error(`ffmpeg encode failed for ${path.basename(outPath)}: ${err}`);
  }
}

function collectSources() {
  if (!fs.existsSync(RAW_DIR)) {
    fs.mkdirSync(RAW_DIR, { recursive: true });
    return [];
  }

  const entries = fs.readdirSync(RAW_DIR, { withFileTypes: true });
  const byStem = new Map();

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!SUPPORTED_EXTS.has(ext)) continue;

    const stem = path.basename(entry.name, path.extname(entry.name));
    const fullPath = path.join(RAW_DIR, entry.name);
    const prio = EXT_PRIORITY.get(ext) ?? 99;

    const existing = byStem.get(stem);
    if (!existing) {
      byStem.set(stem, { stem, fullPath, ext, prio });
    } else {
      console.warn(
        `[warn] duplicate raw audio for "${stem}": keeping ${
          prio < existing.prio ? entry.name : path.basename(existing.fullPath)
        }, skipping ${prio < existing.prio ? path.basename(existing.fullPath) : entry.name}`,
      );
      if (prio < existing.prio) {
        byStem.set(stem, { stem, fullPath, ext, prio });
      }
    }
  }

  return Array.from(byStem.values()).sort((a, b) => a.stem.localeCompare(b.stem));
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function main() {
  checkFfmpeg();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const sources = collectSources();
  if (sources.length === 0) {
    console.log(`No audio files found in ${RAW_DIR}`);
    return;
  }

  console.log(`Processing ${sources.length} audio file(s) from audio-raw/ -> public/assets/ ...`);
  console.log(
    `${'File'.padEnd(26)} ${'Mode'.padEnd(6)} ${'Orig'.padStart(7)} ${'Out'.padStart(7)} ${'RMS'.padStart(8)} ${'Peak'.padStart(8)} ${'Size'.padStart(9)}`,
  );
  console.log('-'.repeat(77));

  let totalBytes = 0;
  const processed = [];

  for (const src of sources) {
    const isLoop = LOOP_KEYS.has(src.stem);
    const outName = `${src.stem}.mp3`;
    const outPath = path.join(OUT_DIR, outName);

    let samples = decodeToMonoFloat32(src.fullPath);
    const origDur = samples.length / SAMPLE_RATE;

    samples = removeDcOffset(samples);
    if (isLoop) {
      samples = makeSeamlessLoop(samples);
    } else {
      samples = trimSilence(samples);
    }

    const { samples: normSamples, rmsDb, peakDb } = normalizeAndLimit(samples, isLoop);
    const outDur = normSamples.length / SAMPLE_RATE;

    encodeMonoMp3(normSamples, outPath);
    const stat = fs.statSync(outPath);
    totalBytes += stat.size;
    processed.push({ outName, bytes: stat.size, isLoop, outDur });

    console.log(
      `${outName.padEnd(26)} ${(isLoop ? 'LOOP' : 'SFX').padEnd(6)} ${(origDur.toFixed(2) + 's').padStart(7)} ${(outDur.toFixed(2) + 's').padStart(7)} ${(rmsDb.toFixed(1) + 'dB').padStart(8)} ${(peakDb.toFixed(1) + 'dB').padStart(8)} ${formatKb(stat.size).padStart(9)}`,
    );
  }

  console.log('-'.repeat(77));
  const pct = ((totalBytes / BUDGET_BYTES) * 100).toFixed(1);
  console.log(
    `Total: ${processed.length} file(s), ${formatKb(totalBytes)} (${(totalBytes / 1024 / 1024).toFixed(3)} MB) / 1.000 MB budget (${pct}%)`,
  );

  // Also report if public/assets contains extra .mp3 files not in audio-raw/
  const processedSet = new Set(processed.map((p) => p.outName));
  const extraMp3s = fs
    .readdirSync(OUT_DIR)
    .filter((f) => f.endsWith('.mp3') && !processedSet.has(f));
  if (extraMp3s.length > 0) {
    let extraBytes = 0;
    for (const f of extraMp3s) {
      extraBytes += fs.statSync(path.join(OUT_DIR, f)).size;
    }
    console.log(
      `Note: ${extraMp3s.length} other .mp3 file(s) already in public/assets/ (${formatKb(extraBytes)}); combined: ${formatKb(totalBytes + extraBytes)}`,
    );
  }

  if (totalBytes > BUDGET_BYTES) {
    const largest = [...processed].sort((a, b) => b.bytes - a.bytes).slice(0, 3);
    console.warn(
      `\n[WARNING] Total audio size exceeds 1 MB! Largest files: ${largest
        .map((x) => `${x.outName} (${formatKb(x.bytes)})`)
        .join(', ')}`,
    );
  }
}

main();
