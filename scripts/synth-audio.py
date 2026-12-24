#!/usr/bin/env python3
"""
Synthesize original cartoon-style SFX into audio-raw/ as 44.1kHz mono 16-bit WAV.
No external samples or recordings are used; everything is procedurally generated.
"""

from __future__ import annotations

import math
import wave
from pathlib import Path
import numpy as np

SR = 44100
OUT_DIR = Path("audio-raw")


def phase_from_freq(freq: np.ndarray) -> np.ndarray:
    """Integrate instantaneous frequency array (Hz) into continuous phase (radians)."""
    return 2.0 * np.pi * np.cumsum(freq) / SR


def additive_wave(phase: np.ndarray, weights: list[float]) -> np.ndarray:
    """Generate band-limited waveform from harmonic amplitude weights [h1, h2, h3, ...]."""
    out = np.zeros_like(phase, dtype=np.float64)
    norm = 0.0
    for idx, w in enumerate(weights, start=1):
        if w != 0.0:
            out += w * np.sin(idx * phase)
            norm += abs(w)
    return out / max(norm, 1e-9)


def svf_lowpass(x: np.ndarray, cutoff_hz: np.ndarray | float, q: float = 0.9) -> np.ndarray:
    """Simple Chamberlin state-variable low-pass filter supporting time-varying cutoff."""
    n = len(x)
    out = np.zeros(n, dtype=np.float64)
    if np.isscalar(cutoff_hz):
        fc_arr = np.full(n, float(cutoff_hz), dtype=np.float64)
    else:
        fc_arr = np.asarray(cutoff_hz, dtype=np.float64)

    # Clamp cutoff for stability (f = 2*sin(pi*fc/SR) must stay comfortably < 1)
    fc_arr = np.clip(fc_arr, 40.0, SR * 0.22)
    damp = 1.0 / max(q, 0.5)
    low = 0.0
    band = 0.0
    for i in range(n):
        f = 2.0 * math.sin(math.pi * fc_arr[i] / SR)
        low += f * band
        high = x[i] - low - damp * band
        band += f * high
        out[i] = low
    return out


def svf_bandpass(x: np.ndarray, cutoff_hz: np.ndarray | float, q: float = 2.0) -> np.ndarray:
    """Simple Chamberlin state-variable band-pass filter."""
    n = len(x)
    out = np.zeros(n, dtype=np.float64)
    if np.isscalar(cutoff_hz):
        fc_arr = np.full(n, float(cutoff_hz), dtype=np.float64)
    else:
        fc_arr = np.asarray(cutoff_hz, dtype=np.float64)

    fc_arr = np.clip(fc_arr, 60.0, SR * 0.22)
    damp = 1.0 / max(q, 0.5)
    low = 0.0
    band = 0.0
    for i in range(n):
        f = 2.0 * math.sin(math.pi * fc_arr[i] / SR)
        low += f * band
        high = x[i] - low - damp * band
        band += f * high
        out[i] = band
    return out


def smooth_env(n: int, attack_s: float, release_s: float, sustain_curve: np.ndarray | None = None) -> np.ndarray:
    """Click-free raised-cosine attack/release envelope."""
    env = np.ones(n, dtype=np.float64)
    a = min(max(1, int(attack_s * SR)), n // 2)
    r = min(max(1, int(release_s * SR)), n - a)
    if a > 0:
        env[:a] = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, a)))
    if r > 0:
        env[-r:] = 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, r)))
    if sustain_curve is not None:
        env *= sustain_curve
    return env


def soft_clip(x: np.ndarray, drive: float = 1.35) -> np.ndarray:
    """Gentle tanh saturation for warm cartoon brass/horn grit."""
    return np.tanh(x * drive) / math.tanh(drive)


def light_reverb(x: np.ndarray, mix: float = 0.16) -> np.ndarray:
    """Short clean multi-tap early reflections (keeps SFX tight and crisp)."""
    taps = [(23, 0.45), (37, 0.32), (53, 0.22), (79, 0.14)]
    wet = np.zeros_like(x, dtype=np.float64)
    for delay_ms, gain in taps:
        d = int(delay_ms * 0.001 * SR)
        if 0 < d < len(x):
            wet[d:] += x[:-d] * gain
    wet = svf_lowpass(wet, 3600.0, q=0.7)
    return x * (1.0 - mix) + wet * mix


def finalize(x: np.ndarray, peak: float = 0.88, edge_fade: bool = True) -> np.ndarray:
    """Remove DC offset, normalize peak, and optionally apply tiny edge fade."""
    y = x.astype(np.float64)
    y -= np.mean(y)
    max_abs = float(np.max(np.abs(y)))
    if max_abs > 1e-9:
        y = y * (peak / max_abs)
    # 2ms safety fade at both ends (skip for seamless loops)
    if edge_fade:
        fade = min(int(0.002 * SR), len(y) // 10)
        if fade > 0:
            ramp = np.linspace(0.0, 1.0, fade)
            y[:fade] *= ramp
            y[-fade:] *= ramp[::-1]
    return np.clip(y, -1.0, 1.0)


def write_wav(path: Path, samples: np.ndarray, edge_fade: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = (finalize(samples, edge_fade=edge_fade) * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def make_horn_tone(
    dur_s: float,
    f_start: float,
    f_end: float,
    detune_hz: float,
    harmonics: list[float],
    cutoff_hz: float,
    attack_s: float = 0.015,
    release_s: float = 0.045,
    drive: float = 1.4,
    vibrato_hz: float = 0.0,
    vibrato_depth_hz: float = 0.0,
    scoop_up_s: float = 0.02,
    scoop_ratio: float = 0.93,
) -> np.ndarray:
    n = int(dur_s * SR)
    t = np.linspace(0.0, dur_s, n, endpoint=False)
    freq = np.linspace(f_start, f_end, n)
    if scoop_up_s > 0:
        sn = min(int(scoop_up_s * SR), n // 2)
        if sn > 1:
            scoop = np.linspace(scoop_ratio, 1.0, sn) ** 0.7
            freq[:sn] *= scoop
    if vibrato_hz > 0 and vibrato_depth_hz > 0:
        freq += vibrato_depth_hz * np.sin(2.0 * np.pi * vibrato_hz * t)

    p1 = phase_from_freq(freq)
    p2 = phase_from_freq(freq + detune_hz)
    raw = 0.62 * additive_wave(p1, harmonics) + 0.38 * additive_wave(p2, harmonics)
    filtered = svf_lowpass(raw, cutoff_hz, q=1.05)
    driven = soft_clip(filtered, drive=drive)
    env = smooth_env(n, attack_s=attack_s, release_s=release_s)
    return driven * env


def make_chime_note(
    dur_s: float,
    freq_hz: float,
    decay_rate: float = 6.5,
    attack_s: float = 0.005,
    overtone2: float = 0.25,
    overtone3: float = 0.14,
    overtone4: float = 0.06,
) -> np.ndarray:
    n = int(dur_s * SR)
    t = np.linspace(0.0, dur_s, n, endpoint=False)
    w = (
        1.0 * np.sin(2.0 * np.pi * freq_hz * t) * np.exp(-decay_rate * t)
        + overtone2 * np.sin(2.0 * np.pi * freq_hz * 2.0 * t) * np.exp(-(decay_rate * 1.45) * t)
        + overtone3 * np.sin(2.0 * np.pi * freq_hz * 3.0 * t) * np.exp(-(decay_rate * 2.2) * t)
        + overtone4 * np.sin(2.0 * np.pi * freq_hz * 4.0 * t) * np.exp(-(decay_rate * 3.1) * t)
    )
    env = smooth_env(n, attack_s=attack_s, release_s=min(0.04, dur_s * 0.2))
    return (w * env) / (1.0 + overtone2 + overtone3 + overtone4)


def place(buf: np.ndarray, clip: np.ndarray, start_s: float, gain: float = 1.0) -> None:
    s = int(start_s * SR)
    if s >= len(buf):
        return
    end = min(len(buf), s + len(clip))
    buf[s:end] += clip[: end - s] * gain


# 1. sfx_horn_normal: medium-pitch short "di", ~0.3s
def synth_horn_normal() -> np.ndarray:
    tone = make_horn_tone(
        dur_s=0.29,
        f_start=515.0,
        f_end=498.0,
        detune_hz=8.5,
        harmonics=[1.0, 0.55, 0.42, 0.24, 0.14, 0.08],
        cutoff_hz=2000.0,
        attack_s=0.012,
        release_s=0.055,
        drive=1.45,
        scoop_up_s=0.022,
        scoop_ratio=0.92,
    )
    # Subtle plastic click on horn button press
    n_click = int(0.012 * SR)
    rng = np.random.default_rng(101)
    click = svf_bandpass(rng.normal(0, 1, n_click), 1600.0, q=2.5) * np.linspace(1.0, 0.0, n_click) * 0.12
    buf = np.zeros(int(0.30 * SR), dtype=np.float64)
    place(buf, tone, 0.0, 1.0)
    place(buf, click, 0.0, 1.0)
    return buf


# 2. sfx_horn_sidewalk: urgent "didi" double-beep, slightly higher, ~0.5s
def synth_horn_sidewalk() -> np.ndarray:
    buf = np.zeros(int(0.50 * SR), dtype=np.float64)
    beep1 = make_horn_tone(
        dur_s=0.145,
        f_start=655.0,
        f_end=642.0,
        detune_hz=10.0,
        harmonics=[1.0, 0.6, 0.48, 0.25, 0.16, 0.09],
        cutoff_hz=2450.0,
        attack_s=0.008,
        release_s=0.028,
        drive=1.55,
        scoop_up_s=0.015,
        scoop_ratio=0.94,
    )
    beep2 = make_horn_tone(
        dur_s=0.185,
        f_start=678.0,
        f_end=662.0,
        detune_hz=11.0,
        harmonics=[1.0, 0.62, 0.5, 0.28, 0.18, 0.1],
        cutoff_hz=2600.0,
        attack_s=0.008,
        release_s=0.04,
        drive=1.65,
        scoop_up_s=0.015,
        scoop_ratio=0.94,
    )
    place(buf, beep1, 0.01, 0.88)
    place(buf, beep2, 0.20, 1.0)
    return buf


# 3. sfx_horn_wrong_way: sharp, harsh horn, ~0.6s
def synth_horn_wrong_way() -> np.ndarray:
    dur = 0.60
    n = int(dur * SR)
    t = np.linspace(0.0, dur, n, endpoint=False)
    # Dissonant high dual-horn + subtle fast buzz for unmistakable "wrong way!" urgency
    f1 = np.linspace(780.0, 815.0, n) + 14.0 * np.sin(2.0 * np.pi * 34.0 * t)
    f2 = np.linspace(838.0, 868.0, n) + 11.0 * np.sin(2.0 * np.pi * 29.0 * t)
    f3 = np.linspace(1120.0, 1165.0, n)

    harm_harsh = [1.0, 0.35, 0.72, 0.22, 0.52, 0.18, 0.36, 0.14]
    w1 = additive_wave(phase_from_freq(f1), harm_harsh)
    w2 = additive_wave(phase_from_freq(f2), harm_harsh)
    w3 = additive_wave(phase_from_freq(f3), [1.0, 0.45, 0.3])

    raw = 0.45 * w1 + 0.38 * w2 + 0.17 * w3
    # Slight nasal AM rasp
    rasp = 0.86 + 0.14 * np.sin(2.0 * np.pi * 46.0 * t)
    raw *= rasp
    # Emphasize upper-mid harshness while still preventing ear-splitting ultrasonic fizz
    filtered = svf_lowpass(raw, 3400.0, q=1.5) + 0.38 * svf_bandpass(raw, 2150.0, q=2.2)
    driven = soft_clip(filtered, drive=2.1)
    env = smooth_env(n, attack_s=0.008, release_s=0.065)
    # Tiny double-punch swell at start
    punch = 1.0 + 0.18 * np.exp(-24.0 * t)
    return driven * env * punch


# 4. sfx_horn_passenger: low, sluggish horn, ~0.5s
def synth_horn_passenger() -> np.ndarray:
    tone = make_horn_tone(
        dur_s=0.50,
        f_start=312.0,
        f_end=286.0,
        detune_hz=5.5,
        harmonics=[1.0, 0.62, 0.28, 0.12, 0.06],
        cutoff_hz=960.0,
        attack_s=0.068,
        release_s=0.11,
        drive=1.25,
        vibrato_hz=4.5,
        vibrato_depth_hz=2.8,
        scoop_up_s=0.06,
        scoop_ratio=0.90,
    )
    return tone


# 5. sfx_horn_cargo: even lower and more muffled than passenger, ~0.7s
def synth_horn_cargo() -> np.ndarray:
    dur = 0.70
    n = int(dur * SR)
    t = np.linspace(0.0, dur, n, endpoint=False)
    f = np.linspace(198.0, 174.0, n)
    # Slight sluggish dip at the start
    sn = int(0.08 * SR)
    f[:sn] *= np.linspace(0.89, 1.0, sn) ** 0.8
    f += 2.2 * np.sin(2.0 * np.pi * 3.8 * t)

    h_warm = [1.0, 0.72, 0.3, 0.14, 0.05]
    main = 0.55 * additive_wave(phase_from_freq(f), h_warm) + 0.32 * additive_wave(phase_from_freq(f + 4.2), h_warm)
    sub = 0.28 * np.sin(phase_from_freq(f * 0.5))
    raw = main + sub
    # Muffled low-pass filter
    filtered = svf_lowpass(raw, 610.0, q=0.95)
    driven = soft_clip(filtered, drive=1.45)
    env = smooth_env(n, attack_s=0.09, release_s=0.16)
    return driven * env


# 6. sfx_horn_red_light: multiple horns at different pitches honking chaotically, ~1.2s
def synth_horn_red_light() -> np.ndarray:
    buf = np.zeros(int(1.20 * SR), dtype=np.float64)
    events = [
        # (start_s, dur_s, freq_hz, cutoff_hz, gain, drive)
        (0.00, 0.24, 465.0, 1900.0, 0.68, 1.45),
        (0.11, 0.14, 685.0, 2400.0, 0.62, 1.55),
        (0.24, 0.18, 355.0, 1300.0, 0.72, 1.35),
        (0.32, 0.36, 585.0, 2250.0, 0.74, 1.65),
        (0.45, 0.12, 740.0, 2650.0, 0.58, 1.7),
        (0.58, 0.38, 412.0, 1500.0, 0.74, 1.5),
        (0.61, 0.14, 742.0, 2650.0, 0.60, 1.7),
        (0.84, 0.28, 632.0, 2350.0, 0.66, 1.6),
    ]
    for start_s, dur_s, freq_hz, cutoff_hz, gain, drive in events:
        h = make_horn_tone(
            dur_s=dur_s,
            f_start=freq_hz,
            f_end=freq_hz * 0.96,
            detune_hz=freq_hz * 0.015,
            harmonics=[1.0, 0.55, 0.42, 0.24, 0.15, 0.08],
            cutoff_hz=cutoff_hz,
            attack_s=0.012,
            release_s=0.04,
            drive=drive,
            scoop_up_s=0.015,
            scoop_ratio=0.93,
        )
        place(buf, h, start_s, gain)
    return soft_clip(buf * 0.75, drive=1.45)


# 7. sfx_horn_delivery: cheerful original two-note "ding-dong" notification, ~0.5s
def synth_horn_delivery() -> np.ndarray:
    buf = np.zeros(int(0.50 * SR), dtype=np.float64)
    # Original bright rising interval: E5 (659.25) -> A5 (880.0)
    ding1 = make_chime_note(0.26, 659.25, decay_rate=10.0, attack_s=0.004, overtone2=0.30, overtone3=0.16, overtone4=0.08)
    ding2 = make_chime_note(0.36, 880.00, decay_rate=8.0, attack_s=0.004, overtone2=0.32, overtone3=0.18, overtone4=0.09)
    # Tiny bright bell shimmer on second note
    t2 = np.linspace(0.0, 0.18, int(0.18 * SR), endpoint=False)
    sparkle = np.sin(2.0 * np.pi * 1760.0 * t2) * np.exp(-22.0 * t2) * 0.14
    place(buf, ding1, 0.00, 0.86)
    place(buf, ding2, 0.13, 1.0)
    place(buf, sparkle, 0.13, 1.0)
    return light_reverb(buf, mix=0.18)


# 8. sfx_pickup: bright rising "ding", ~0.3s
def synth_pickup() -> np.ndarray:
    buf = np.zeros(int(0.30 * SR), dtype=np.float64)
    # Quick playful upward chirp into a sparkling bell note
    n_chirp = int(0.075 * SR)
    f_chirp = np.geomspace(784.0, 1174.66, n_chirp)  # G5 -> D6
    chirp = np.sin(phase_from_freq(f_chirp)) * smooth_env(n_chirp, 0.004, 0.025)
    ding = make_chime_note(0.24, 1318.51, decay_rate=11.5, attack_s=0.003, overtone2=0.28, overtone3=0.14, overtone4=0.07)
    place(buf, chirp, 0.0, 0.72)
    place(buf, ding, 0.055, 1.0)
    return light_reverb(buf, mix=0.14)


# 9. sfx_event_alert: short, noticeable but non-scary cartoon alert, ~0.8s
def synth_event_alert() -> np.ndarray:
    buf = np.zeros(int(0.80 * SR), dtype=np.float64)
    # Friendly two-pair bouncing marimba/bell motif: E5-G5, then E5-A5
    notes = [
        (0.00, 0.15, 659.25, 0.82),  # E5
        (0.14, 0.17, 783.99, 0.92),  # G5
        (0.38, 0.15, 659.25, 0.84),  # E5
        (0.52, 0.27, 880.00, 1.00),  # A5
    ]
    for start_s, dur_s, freq_hz, gain in notes:
        n = int(dur_s * SR)
        t = np.linspace(0.0, dur_s, n, endpoint=False)
        p = 2.0 * np.pi * freq_hz * t
        # Soft triangle + sine blend for non-harsh friendly alert tone
        tri = (2.0 / np.pi) * np.arcsin(np.sin(p))
        w = 0.62 * np.sin(p) + 0.30 * tri + 0.08 * np.sin(2.0 * p)
        w = svf_lowpass(w, 2400.0, q=0.75)
        env = smooth_env(n, attack_s=0.008, release_s=min(0.075, dur_s * 0.45)) * np.exp(-3.2 * t)
        place(buf, w * env, start_s, gain)
    return light_reverb(buf, mix=0.16)


# 10. sfx_finish_subway: warm original "ding--dong" arrival chime, ~1.0s
def synth_finish_subway() -> np.ndarray:
    buf = np.zeros(int(1.00 * SR), dtype=np.float64)
    # Original clean descending fourth: F5 (698.46) -> C5 (523.25)
    ding = make_chime_note(
        dur_s=0.58,
        freq_hz=698.46,
        decay_rate=4.6,
        attack_s=0.008,
        overtone2=0.22,
        overtone3=0.09,
        overtone4=0.03,
    )
    dong = make_chime_note(
        dur_s=0.64,
        freq_hz=523.25,
        decay_rate=3.8,
        attack_s=0.010,
        overtone2=0.20,
        overtone3=0.08,
        overtone4=0.02,
    )
    # Subtle warm harmonic shimmer underneath "dong"
    dong_hi = make_chime_note(dur_s=0.52, freq_hz=1046.5, decay_rate=6.0, attack_s=0.012, overtone2=0.1, overtone3=0.0, overtone4=0.0)
    place(buf, ding, 0.01, 0.96)
    place(buf, dong, 0.34, 1.00)
    place(buf, dong_hi, 0.34, 0.18)
    return light_reverb(buf, mix=0.24)


# 11. sfx_fail: cartoon deflating trombone "wah wah waaaah---", ~1.0s
def synth_fail() -> np.ndarray:
    buf = np.zeros(int(1.00 * SR), dtype=np.float64)

    def make_wah_note(
        dur_s: float,
        f0: float,
        f1: float,
        vibrato_hz: float = 0.0,
        vibrato_depth: float = 0.0,
        slide_exp: float = 1.0,
    ) -> np.ndarray:
        n = int(dur_s * SR)
        t = np.linspace(0.0, dur_s, n, endpoint=False)
        u = np.linspace(0.0, 1.0, n)
        freq = f0 + (f1 - f0) * (u ** slide_exp)
        if vibrato_hz > 0 and vibrato_depth > 0:
            # Vibrato deepens as the sad trombone deflates
            vib_env = np.clip((u - 0.15) / 0.5, 0.0, 1.0)
            freq += vibrato_depth * vib_env * np.sin(2.0 * np.pi * vibrato_hz * t)

        p = phase_from_freq(freq)
        brass = additive_wave(p, [1.0, 0.78, 0.62, 0.45, 0.32, 0.22, 0.14, 0.09])
        # Wah-wah formant sweep: closed -> open -> closed
        wah_shape = np.sin(math.pi * np.clip(u, 0.0, 1.0)) ** 0.75
        cutoff = 420.0 + 1150.0 * wah_shape
        filtered = svf_lowpass(brass, cutoff, q=1.85)
        driven = soft_clip(filtered, drive=1.55)
        env = smooth_env(n, attack_s=0.025, release_s=min(0.08, dur_s * 0.28))
        return driven * env

    n1 = make_wah_note(0.21, 293.66, 277.18)                         # D4 -> C#4
    n2 = make_wah_note(0.21, 261.63, 246.94)                         # C4 -> B3
    n3 = make_wah_note(0.51, 233.08, 174.61, 6.2, 5.5, slide_exp=1.35)  # Bb3 -> F3 deflate
    place(buf, n1, 0.00, 0.92)
    place(buf, n2, 0.23, 0.94)
    place(buf, n3, 0.46, 1.00)
    return light_reverb(buf, mix=0.14)


# 12. sfx_horn_raincoat: gusting wind/raincape flap + slightly muffled horn, ~0.7s
def synth_horn_raincoat() -> np.ndarray:
    dur = 0.70
    n = int(dur * SR)
    t = np.linspace(0.0, dur, n, endpoint=False)
    rng = np.random.default_rng(202)
    # Gusting wind / flapping raincoat noise
    noise = rng.normal(0.0, 1.0, n)
    fc = 550.0 + 950.0 * np.sin(math.pi * t / dur) ** 0.8 + 180.0 * np.sin(2.0 * np.pi * 6.5 * t)
    wind = svf_bandpass(noise, fc, q=1.8)
    wind_env = smooth_env(n, attack_s=0.08, release_s=0.16) * (0.65 + 0.35 * np.sin(2.0 * np.pi * 7.5 * t))
    # Subtle rain hiss bed
    rain = svf_bandpass(rng.normal(0.0, 1.0, n), 3400.0, q=0.9) * 0.14 * smooth_env(n, 0.05, 0.14)
    # Slightly muffled scooter horn heard through rain
    horn = make_horn_tone(
        dur_s=0.34,
        f_start=485.0,
        f_end=452.0,
        detune_hz=7.5,
        harmonics=[1.0, 0.52, 0.34, 0.16, 0.08],
        cutoff_hz=1450.0,
        attack_s=0.02,
        release_s=0.06,
        drive=1.45,
        scoop_up_s=0.025,
        scoop_ratio=0.92,
    )
    buf = wind * wind_env * 0.52 + rain
    place(buf, horn, 0.15, 0.95)
    return soft_clip(buf, drive=1.25)


# 13. sfx_horn_boss: big dramatic cartoon air-horn alarm for Boss E-bike King, ~1.1s
def synth_horn_boss() -> np.ndarray:
    buf = np.zeros(int(1.10 * SR), dtype=np.float64)

    def make_boss_blast(dur_s: float, pitch_mult: float = 1.0, drop: float = 0.95) -> np.ndarray:
        n = int(dur_s * SR)
        t = np.linspace(0.0, dur_s, n, endpoint=False)
        f_base = np.linspace(130.81 * pitch_mult, 130.81 * pitch_mult * drop, n)  # C3 base
        # Aggressive tri-tone/fifth power air-horn stack
        h_brass = [1.0, 0.72, 0.58, 0.44, 0.30, 0.20, 0.12]
        w_low = additive_wave(phase_from_freq(f_base), h_brass)
        w_fifth = additive_wave(phase_from_freq(f_base * 1.498), h_brass)
        w_hi = additive_wave(phase_from_freq(f_base * 3.04 + 6.0 * np.sin(2.0 * np.pi * 24.0 * t)), [1.0, 0.45, 0.35, 0.2])
        raw = 0.45 * w_low + 0.36 * w_fifth + 0.28 * w_hi
        filt = svf_lowpass(raw, 2100.0, q=1.35)
        driven = soft_clip(filt, drive=2.0)
        return driven * smooth_env(n, attack_s=0.018, release_s=min(0.11, dur_s * 0.25))

    blast1 = make_boss_blast(0.28, pitch_mult=1.0, drop=0.98)
    blast2 = make_boss_blast(0.72, pitch_mult=1.06, drop=0.90)
    # Low rumble punch at start of each blast
    n_p = int(0.18 * SR)
    t_p = np.linspace(0.0, 0.18, n_p, endpoint=False)
    punch = np.sin(phase_from_freq(np.geomspace(110.0, 42.0, n_p))) * np.exp(-14.0 * t_p) * 0.38
    place(buf, blast1, 0.00, 0.88)
    place(buf, punch, 0.00, 0.85)
    place(buf, blast2, 0.34, 1.00)
    place(buf, punch, 0.34, 0.95)
    return light_reverb(soft_clip(buf, drive=1.45), mix=0.18)


# 14. sfx_shout: cartoon pedestrian shout ("kan lu a!"), procedural formant voice, ~0.55s
def synth_shout() -> np.ndarray:
    dur = 0.55
    n = int(dur * SR)
    t = np.linspace(0.0, dur, n, endpoint=False)
    u = t / dur
    # Urgent cartoon vocal pitch contour: quick punch up then trailing fall
    pitch = np.interp(u, [0.0, 0.12, 0.36, 0.55, 0.72, 1.0], [270.0, 430.0, 390.0, 320.0, 455.0, 290.0])
    pitch += 7.0 * np.sin(2.0 * np.pi * 11.0 * t)
    source = additive_wave(phase_from_freq(pitch), [1.0, 0.82, 0.68, 0.55, 0.42, 0.32, 0.22, 0.14, 0.09])

    # Three-syllable shout rhythm ("hey! look! ah!") via amplitude & formant sweeps
    syl_env = (
        0.92 * np.exp(-((u - 0.16) / 0.11) ** 2)
        + 0.86 * np.exp(-((u - 0.42) / 0.12) ** 2)
        + 1.00 * np.exp(-((u - 0.74) / 0.16) ** 2)
    )
    syl_env = np.clip(syl_env, 0.0, 1.0) * smooth_env(n, 0.012, 0.07)

    # Dual vowel formants (F1/F2) sweeping across mouth shapes
    f1 = np.interp(u, [0.0, 0.2, 0.42, 0.74, 1.0], [680.0, 780.0, 430.0, 820.0, 620.0])
    f2 = np.interp(u, [0.0, 0.2, 0.42, 0.74, 1.0], [1350.0, 1280.0, 920.0, 1380.0, 1180.0])
    v1 = svf_bandpass(source, f1, q=3.2)
    v2 = svf_bandpass(source, f2, q=3.6)

    # Short breathy consonant burst on first syllable
    rng = np.random.default_rng(303)
    n_c = int(0.055 * SR)
    burst = svf_bandpass(rng.normal(0.0, 1.0, n_c), 2400.0, q=1.8) * np.linspace(1.0, 0.0, n_c) * 0.35
    out = (0.62 * v1 + 0.55 * v2) * syl_env
    place(out, burst, 0.01, 1.0)
    return light_reverb(soft_clip(out * 1.4, drive=1.5), mix=0.14)


# 15. sfx_hit: cartoon "bonk!" + comical dizzy slide + tiny stars, ~0.65s
def synth_hit() -> np.ndarray:
    buf = np.zeros(int(0.65 * SR), dtype=np.float64)
    # Heavy cartoon impact thump
    n_th = int(0.22 * SR)
    t_th = np.linspace(0.0, 0.22, n_th, endpoint=False)
    thump = np.sin(phase_from_freq(np.geomspace(240.0, 48.0, n_th))) * np.exp(-16.0 * t_th)
    rng = np.random.default_rng(404)
    smack = svf_lowpass(rng.normal(0.0, 1.0, int(0.08 * SR)), 1600.0, q=0.9) * np.linspace(1.0, 0.0, int(0.08 * SR))
    # Comical springy dizzy pitch fall
    n_dz = int(0.38 * SR)
    t_dz = np.linspace(0.0, 0.38, n_dz, endpoint=False)
    f_dz = np.geomspace(680.0, 175.0, n_dz) + 42.0 * np.sin(2.0 * np.pi * 17.0 * t_dz)
    dizzy = additive_wave(phase_from_freq(f_dz), [1.0, 0.45, 0.2]) * smooth_env(n_dz, 0.01, 0.09) * np.exp(-4.0 * t_dz)
    # Tiny cartoon star pings
    star1 = make_chime_note(0.18, 1760.0, decay_rate=16.0, attack_s=0.002, overtone2=0.2, overtone3=0.05, overtone4=0.0)
    star2 = make_chime_note(0.20, 2217.46, decay_rate=15.0, attack_s=0.002, overtone2=0.18, overtone3=0.05, overtone4=0.0)

    place(buf, thump, 0.00, 1.00)
    place(buf, smack, 0.00, 0.65)
    place(buf, dizzy, 0.05, 0.58)
    place(buf, star1, 0.30, 0.24)
    place(buf, star2, 0.42, 0.22)
    return soft_clip(buf, drive=1.4)


# 16. sfx_helmet_block: crisp plastic/metal "clang-bonk!" deflection, ~0.45s
def synth_helmet_block() -> np.ndarray:
    buf = np.zeros(int(0.45 * SR), dtype=np.float64)
    n = int(0.42 * SR)
    t = np.linspace(0.0, 0.42, n, endpoint=False)
    # Inharmonic helmet shell modes for unmistakable hard plastic/metal clang
    modes = [
        (540.0, 1.0, 10.5),
        (1185.0, 0.62, 13.0),
        (1795.0, 0.40, 16.5),
        (2640.0, 0.24, 21.0),
    ]
    clang = np.zeros(n, dtype=np.float64)
    for freq, amp, dec in modes:
        clang += amp * np.sin(2.0 * np.pi * freq * t) * np.exp(-dec * t)
    # Upward rubbery deflection bounce
    n_b = int(0.14 * SR)
    bounce = np.sin(phase_from_freq(np.geomspace(280.0, 520.0, n_b))) * smooth_env(n_b, 0.004, 0.04) * 0.55
    # Crisp tap transient
    rng = np.random.default_rng(505)
    tap = svf_bandpass(rng.normal(0.0, 1.0, int(0.025 * SR)), 2800.0, q=2.0) * np.linspace(1.0, 0.0, int(0.025 * SR)) * 0.45
    place(buf, clang * smooth_env(n, 0.002, 0.05), 0.0, 0.65)
    place(buf, bounce, 0.0, 0.85)
    place(buf, tap, 0.0, 1.0)
    return light_reverb(soft_clip(buf, drive=1.25), mix=0.16)


# 17. sfx_near_miss: fast Doppler "whoosh!", ~0.38s
def synth_near_miss() -> np.ndarray:
    dur = 0.38
    n = int(dur * SR)
    t = np.linspace(0.0, dur, n, endpoint=False)
    u = t / dur
    rng = np.random.default_rng(606)
    noise = rng.normal(0.0, 1.0, n)
    # Sweeping bandpass peak for passing scooter air burst
    fc = np.interp(u, [0.0, 0.38, 0.55, 1.0], [420.0, 2650.0, 1650.0, 320.0])
    whoosh = svf_bandpass(noise, fc, q=2.4)
    # Subtle soft sine zip layer underneath
    zip_f = np.interp(u, [0.0, 0.42, 1.0], [360.0, 740.0, 220.0])
    zip_tone = np.sin(phase_from_freq(zip_f)) * 0.14
    env = np.sin(math.pi * u) ** 1.6
    return (whoosh * 1.15 + zip_tone) * env


# 18. sfx_cargo_drop: heavy crash thud + bouncing box/jug clatter, ~0.75s
def synth_cargo_drop() -> np.ndarray:
    buf = np.zeros(int(0.75 * SR), dtype=np.float64)
    rng = np.random.default_rng(707)

    def impact(dur_s: float, f0: float, f1: float, noise_fc: float, hollow_hz: float, gain: float) -> np.ndarray:
        n = int(dur_s * SR)
        t = np.linspace(0.0, dur_s, n, endpoint=False)
        body = np.sin(phase_from_freq(np.geomspace(f0, f1, n))) * np.exp(-15.0 * t)
        hollow = np.sin(2.0 * np.pi * hollow_hz * t) * np.exp(-19.0 * t) * 0.38
        crunch = svf_lowpass(rng.normal(0.0, 1.0, n), noise_fc, q=1.0) * np.exp(-20.0 * t) * 0.72
        return (body + hollow + crunch) * smooth_env(n, 0.002, 0.025) * gain

    place(buf, impact(0.28, 145.0, 40.0, 950.0, 210.0, 1.00), 0.00, 1.0)   # heavy slam
    place(buf, impact(0.20, 195.0, 75.0, 1450.0, 340.0, 0.62), 0.24, 1.0)  # first bounce
    place(buf, impact(0.14, 240.0, 110.0, 1800.0, 420.0, 0.36), 0.43, 1.0) # second bounce
    place(buf, impact(0.10, 290.0, 150.0, 2200.0, 510.0, 0.20), 0.56, 1.0) # final settle
    return soft_clip(buf, drive=1.45)


# 19. sfx_bike_dj: seamless 4-bar 128 BPM original street-speaker DJ loop (7.50s + 0.25s overlap = 7.75s)
def synth_bike_dj() -> np.ndarray:
    bpm = 128.0
    beat_s = 60.0 / bpm          # 0.46875s
    beats = 16                   # 4 bars in 4/4
    loop_dur = beats * beat_s    # 7.50s exact
    loop_n = int(round(loop_dur * SR))
    overlap_n = int(round(0.25 * SR))  # matches process-audio.mjs crossfade length

    buf = np.zeros(loop_n, dtype=np.float64)

    def place_wrap(clip: np.ndarray, start_s: float, gain: float = 1.0) -> None:
        s = int(round(start_s * SR)) % loop_n
        for i in range(len(clip)):
            buf[(s + i) % loop_n] += clip[i] * gain

    # 1) Punchy four-on-the-floor kick
    n_k = int(0.24 * SR)
    t_k = np.linspace(0.0, 0.24, n_k, endpoint=False)
    kick = np.sin(phase_from_freq(np.geomspace(155.0, 48.0, n_k))) * np.exp(-12.5 * t_k)
    kick = soft_clip(kick, drive=1.35)

    # 2) Crisp clap/snare on beats 2 & 4
    rng = np.random.default_rng(808)
    n_s = int(0.15 * SR)
    t_s = np.linspace(0.0, 0.15, n_s, endpoint=False)
    snare = svf_bandpass(rng.normal(0.0, 1.0, n_s), 1950.0, q=1.1) * np.exp(-24.0 * t_s)
    snare += np.sin(2.0 * np.pi * 205.0 * t_s) * np.exp(-28.0 * t_s) * 0.42

    # 3) Off-beat bright hi-hat
    n_h = int(0.075 * SR)
    t_h = np.linspace(0.0, 0.075, n_h, endpoint=False)
    hat = svf_bandpass(rng.normal(0.0, 1.0, n_h), 5600.0, q=1.2) * np.exp(-42.0 * t_h)

    for b in range(beats):
        bt = b * beat_s
        place_wrap(kick, bt, 0.92)
        if b % 2 == 1:
            place_wrap(snare, bt, 0.48)
        place_wrap(hat, bt + beat_s * 0.5, 0.30)

    # 4) Bouncy off-beat bassline (Am - Am - F - G, original progression)
    bass_roots = [110.0, 110.0, 87.31, 98.0]
    for b in range(beats):
        bar = b // 4
        f_bass = bass_roots[bar]
        n_b = int(0.20 * SR)
        t_b = np.linspace(0.0, 0.20, n_b, endpoint=False)
        p_b = 2.0 * np.pi * f_bass * t_b
        bass = additive_wave(p_b, [1.0, 0.72, 0.45, 0.24])
        bass = svf_lowpass(bass, 680.0, q=1.4) * smooth_env(n_b, 0.008, 0.04) * np.exp(-6.5 * t_b)
        place_wrap(bass, b * beat_s + beat_s * 0.5, 0.62)

    # 5) Catchy original street-synth lead arpeggio (16th-ish bouncing groove)
    arp_notes = [
        # Bar 1 (Am)
        (0.0, 440.0), (0.5, 523.25), (1.0, 659.25), (1.5, 523.25),
        (2.0, 440.0), (2.5, 587.33), (3.0, 659.25), (3.5, 783.99),
        # Bar 2 (Am variation)
        (4.0, 659.25), (4.5, 523.25), (5.0, 440.0), (5.5, 523.25),
        (6.0, 659.25), (6.5, 659.25), (7.0, 587.33), (7.5, 523.25),
        # Bar 3 (F)
        (8.0, 349.23), (8.5, 440.0), (9.0, 523.25), (9.5, 698.46),
        (10.0, 523.25), (10.5, 440.0), (11.0, 523.25), (11.5, 659.25),
        # Bar 4 (G turnaround back to Am)
        (12.0, 392.0), (12.5, 493.88), (13.0, 587.33), (13.5, 783.99),
        (14.0, 659.25), (14.5, 587.33), (15.0, 493.88), (15.5, 523.25),
    ]
    for beat_pos, freq in arp_notes:
        n_l = int(0.19 * SR)
        t_l = np.linspace(0.0, 0.19, n_l, endpoint=False)
        p_l = 2.0 * np.pi * freq * t_l
        lead = 0.55 * additive_wave(p_l, [1.0, 0.0, 0.42, 0.0, 0.22]) + 0.45 * additive_wave(p_l * 1.006, [1.0, 0.5, 0.28])
        lead = svf_lowpass(lead, 2400.0, q=1.2) * smooth_env(n_l, 0.005, 0.04) * np.exp(-9.0 * t_l)
        place_wrap(lead, beat_pos * beat_s, 0.30)

    # Portable street-speaker character (subtle upper-mid boost + mild saturation + gentle low cut)
    dj = buf - svf_lowpass(buf, 85.0, q=0.7)  # gentle high-pass ~85 Hz
    dj = svf_lowpass(dj, 5000.0, q=0.8) + 0.18 * svf_bandpass(dj, 1300.0, q=1.0)
    dj = soft_clip(dj * 1.15, drive=1.5)

    # Append the exact first 0.25s so process-audio.mjs crossfades back into a precise 7.50s 4-bar loop
    return np.concatenate([dj, dj[:overlap_n]])


# 20. sfx_rain_loop: layered heavy rain ambience (6.25s -> 6.00s seamless loop after crossfade)
def synth_rain_loop() -> np.ndarray:
    dur = 6.25
    n = int(round(dur * SR))
    t = np.linspace(0.0, dur, n, endpoint=False)
    rng = np.random.default_rng(909)

    raw_white = rng.normal(0.0, 1.0, n)
    # Three natural rain strata: deep roar, dense mid shower, crisp spray
    low_bed = svf_lowpass(raw_white, 380.0, q=0.7) * (0.85 + 0.15 * np.sin(2.0 * np.pi * t / dur))
    mid_shower = svf_bandpass(rng.normal(0.0, 1.0, n), 1350.0, q=0.75)
    hi_spray = svf_bandpass(rng.normal(0.0, 1.0, n), 4100.0, q=0.8) * 0.58

    # Gentle random close-up raindrops scattered evenly across the loop
    drops = np.zeros(n, dtype=np.float64)
    for _ in range(95):
        pos = int(rng.integers(0, n - int(0.03 * SR)))
        dn = int(rng.uniform(0.008, 0.022) * SR)
        dt = np.linspace(0.0, dn / SR, dn, endpoint=False)
        df = rng.uniform(950.0, 3200.0)
        amp = rng.uniform(0.08, 0.24)
        drop = (np.sin(2.0 * np.pi * df * dt) * 0.55 + rng.normal(0.0, 0.45, dn)) * np.exp(-dt * rng.uniform(180.0, 340.0))
        drops[pos : pos + dn] += drop * amp

    rain = 0.72 * low_bed + 0.95 * mid_shower + 0.62 * hi_spray + 0.48 * drops
    # Soft top roll-off keeps 64 kbps mono MP3 rain smooth and free of metallic swirl
    rain = svf_lowpass(rain, 6600.0, q=0.7)
    return soft_clip(rain * 1.15, drive=1.15)


# 21. sfx_stamp: rubber stamp slammed onto paper on a wooden desk — muffled "pum!" thud, ~0.38s
#     Most energy sits at 200-1000 Hz so it still reads on phone speakers, which drop the deep thump.
def synth_stamp() -> np.ndarray:
    buf = np.zeros(int(0.38 * SR), dtype=np.float64)
    rng = np.random.default_rng(2112)
    # Desk body: fast pitch drop gives the weight of the slam
    n_th = int(0.30 * SR)
    t_th = np.linspace(0.0, 0.30, n_th, endpoint=False)
    thump = np.sin(phase_from_freq(np.geomspace(230.0, 70.0, n_th))) * np.exp(-20.0 * t_th)
    # Wooden desk/handle resonance: a few short inharmonic modes for a hollow "pum"
    n_wd = int(0.22 * SR)
    t_wd = np.linspace(0.0, 0.22, n_wd, endpoint=False)
    wood = np.zeros(n_wd, dtype=np.float64)
    for freq, amp, dec in [(315.0, 1.0, 26.0), (585.0, 0.55, 38.0), (955.0, 0.22, 55.0)]:
        wood += amp * np.sin(2.0 * np.pi * freq * t_wd) * np.exp(-dec * t_wd)
    # Handle knock: short band-limited noise around 460 Hz
    n_kn = int(0.07 * SR)
    t_kn = np.linspace(0.0, 0.07, n_kn, endpoint=False)
    knock = svf_bandpass(rng.normal(0.0, 1.0, n_kn), 460.0, q=1.6) * np.exp(-50.0 * t_kn)
    # Rubber-on-paper slap: very short, darkened noise burst so it stays muffled
    n_sl = int(0.022 * SR)
    slap = svf_lowpass(rng.normal(0.0, 1.0, n_sl), 3000.0, q=0.8) * np.linspace(1.0, 0.0, n_sl) ** 1.5
    # Tiny second contact as the stamp rocks and settles
    n_st = int(0.06 * SR)
    t_st = np.linspace(0.0, 0.06, n_st, endpoint=False)
    settle = svf_bandpass(rng.normal(0.0, 1.0, n_st), 560.0, q=1.8) * np.exp(-70.0 * t_st)

    place(buf, thump * smooth_env(n_th, 0.0015, 0.05), 0.000, 0.75)
    place(buf, wood * smooth_env(n_wd, 0.001, 0.04), 0.000, 0.60)
    place(buf, knock, 0.000, 1.10)
    place(buf, slap, 0.000, 0.45)
    place(buf, settle, 0.048, 0.30)
    out = svf_lowpass(buf, 4000.0, q=0.75)
    return light_reverb(soft_clip(out * 1.2, drive=1.5), mix=0.12)

# 22. sfx_domino: a row of parked e-bikes clattering down one after another, ~1.7s
def synth_domino() -> np.ndarray:
    buf = np.zeros(int(1.85 * SR), dtype=np.float64)
    rng = np.random.default_rng(2222)
    for i in range(16):
        start = max(0.0, 0.09 * i + rng.uniform(-0.008, 0.008))
        n = int(0.16 * SR)
        t = np.linspace(0.0, 0.16, n, endpoint=False)
        base = rng.uniform(190.0, 250.0)
        thud = np.sin(phase_from_freq(np.geomspace(base, base * 0.5, n))) * np.exp(-30.0 * t)
        rattle = svf_bandpass(rng.normal(0.0, 1.0, n), rng.uniform(1100.0, 2100.0), q=2.4) * np.exp(-38.0 * t)
        ring = np.sin(2.0 * np.pi * rng.uniform(1500.0, 2600.0) * t) * np.exp(-46.0 * t)
        gain = 0.75 + 0.25 * (i / 15.0)
        place(buf, thud, start, 0.70 * gain)
        place(buf, rattle, start, 0.55 * gain)
        place(buf, ring, start + 0.006, 0.12 * gain)
    # Last bike settles
    n_end = int(0.3 * SR)
    t_end = np.linspace(0.0, 0.3, n_end, endpoint=False)
    place(buf, svf_bandpass(rng.normal(0.0, 1.0, n_end), 700.0, q=1.4) * np.exp(-16.0 * t_end), 1.46, 0.45)
    return light_reverb(soft_clip(buf * 1.1, drive=1.4), mix=0.12)


# 23. sfx_kickstand: metal kickstand "ka-chak", ~0.22s
def synth_kickstand() -> np.ndarray:
    buf = np.zeros(int(0.24 * SR), dtype=np.float64)
    rng = np.random.default_rng(2323)
    for start, f0, gain in [(0.0, 1250.0, 0.6), (0.075, 880.0, 1.0)]:
        n = int(0.09 * SR)
        t = np.linspace(0.0, 0.09, n, endpoint=False)
        click = svf_bandpass(rng.normal(0.0, 1.0, n), f0, q=2.2) * np.exp(-60.0 * t)
        tone = sum(a * np.sin(2.0 * np.pi * f0 * m * t) for m, a in [(1.0, 0.5), (1.83, 0.22)]) * np.exp(-55.0 * t)
        body = np.sin(phase_from_freq(np.geomspace(300.0, 170.0, n))) * np.exp(-40.0 * t)
        place(buf, click, start, 0.8 * gain)
        place(buf, tone, start, 0.35 * gain)
        place(buf, body, start, 0.5 * gain)
    return light_reverb(soft_clip(buf, drive=1.3), mix=0.10)


# 25. sfx_horn_wave: a cheap loudspeaker blaring, ~0.75s
def synth_horn_wave() -> np.ndarray:
    dur = 0.75
    n = int(dur * SR)
    t = np.linspace(0.0, dur, n, endpoint=False)
    freq = 175.0 + 22.0 * np.sin(2.0 * np.pi * 7.0 * t) - 50.0 * (t / dur)
    ph = phase_from_freq(freq)
    saw = sum(np.sin(ph * k) / k for k in range(1, 12))
    honk = svf_bandpass(saw, 900.0, q=1.1) + 0.45 * np.sin(ph)
    env = np.minimum(1.0, t / 0.03) * np.exp(-3.4 * t)
    return light_reverb(soft_clip(honk * env * 1.5, drive=2.0), mix=0.2)


# 26. sfx_flash: capacitor charging up before the flash, 0.5s
def synth_flash() -> np.ndarray:
    n = int(0.52 * SR)
    t = np.linspace(0.0, 0.52, n, endpoint=False)
    ph = phase_from_freq(np.geomspace(420.0, 2300.0, n))
    tone = np.sin(ph) + 0.35 * np.sin(2.0 * ph)
    env = np.clip(t / 0.4, 0.0, 1.0) ** 1.4 * np.clip((0.52 - t) / 0.04, 0.0, 1.0)
    return light_reverb(soft_clip(tone * env * 0.6, drive=1.2), mix=0.15)


# 27. sfx_bass_boom: the subwoofer on the back seat, ~0.8s
def synth_bass_boom() -> np.ndarray:
    n = int(0.8 * SR)
    t = np.linspace(0.0, 0.8, n, endpoint=False)
    ph = phase_from_freq(48.0 + 90.0 * np.exp(-18.0 * t))
    boom = (np.sin(ph) + 0.4 * np.sin(2.0 * ph) + 0.18 * np.sin(3.0 * ph)) * np.exp(-5.0 * t)
    rng = np.random.default_rng(2727)
    click = svf_bandpass(rng.normal(0.0, 1.0, n), 1500.0, q=1.2) * np.exp(-70.0 * t)
    return light_reverb(soft_clip(boom * 1.4 + click * 0.4, drive=2.2), mix=0.12)


# 28. sfx_tire_hiss: tyres on wet-ish asphalt with no engine, ~0.7s
def synth_tire_hiss() -> np.ndarray:
    n = int(0.7 * SR)
    t = np.linspace(0.0, 0.7, n, endpoint=False)
    rng = np.random.default_rng(2828)
    noise = rng.normal(0.0, 1.0, n)
    hiss = svf_bandpass(noise, 2400.0, q=0.8) + 0.5 * svf_bandpass(noise, 850.0, q=1.4)
    env = np.sin(np.pi * np.clip(t / 0.7, 0.0, 1.0)) ** 1.5 * (0.8 + 0.2 * np.sin(2.0 * np.pi * 17.0 * t))
    return soft_clip(hiss * env * 0.8, drive=1.2)


# 29. sfx_smash: a cartoon clang with a rising spring as the bike takes off, ~0.55s
def synth_smash() -> np.ndarray:
    n = int(0.58 * SR)
    t = np.linspace(0.0, 0.58, n, endpoint=False)
    rng = np.random.default_rng(2929)
    thud = np.sin(phase_from_freq(np.geomspace(230.0, 60.0, n))) * np.exp(-15.0 * t)
    crunch = svf_bandpass(rng.normal(0.0, 1.0, n), 1700.0, q=1.3) * np.exp(-26.0 * t)
    clang = sum(np.sin(2.0 * np.pi * f * t) for f in (1130.0, 1690.0, 2470.0)) * np.exp(-17.0 * t) / 3.0
    wob = 1.0 + 0.16 * np.sin(2.0 * np.pi * 24.0 * t)
    spring = np.sin(phase_from_freq(np.geomspace(330.0, 1250.0, n) * wob)) * np.clip((t - 0.04) / 0.03, 0, 1) * np.exp(-5.5 * t)
    return light_reverb(soft_clip(1.1 * thud + 0.8 * crunch + 0.35 * clang + 0.42 * spring, drive=1.7), mix=0.12)


# 30. sfx_rage: a growl swelling into a brass stab, ~0.8s
def synth_rage() -> np.ndarray:
    n = int(0.85 * SR)
    t = np.linspace(0.0, 0.85, n, endpoint=False)
    ph = phase_from_freq(np.where(t < 0.28, 95.0 + 420.0 * t, 330.0) * (1.0 + 0.012 * np.sin(2.0 * np.pi * 6.5 * t)))
    saw = sum(np.sin(ph * k) / k for k in range(1, 14))
    fifth = sum(np.sin(ph * 1.5 * k) / k for k in range(1, 9)) * (t >= 0.28)
    env = np.where(t < 0.28, (t / 0.28) ** 1.6 * 0.8, np.exp(-4.2 * (t - 0.28)))
    boom = np.sin(phase_from_freq(48.0 + 110.0 * np.exp(-20.0 * np.maximum(0.0, t - 0.28)))) * (t >= 0.28) * np.exp(-7.0 * np.maximum(0.0, t - 0.28))
    return light_reverb(soft_clip((saw + 0.7 * fifth) * env * 0.55 + boom, drive=1.8), mix=0.18)


# 31. sfx_topple: tyre squeal, then the bike clatters over, ~0.7s
def synth_topple() -> np.ndarray:
    buf = np.zeros(int(0.8 * SR), dtype=np.float64)
    rng = np.random.default_rng(3131)
    n = int(0.24 * SR)
    t = np.linspace(0.0, 0.24, n, endpoint=False)
    squeal = np.sin(phase_from_freq(1500.0 + 260.0 * np.sin(2.0 * np.pi * 21.0 * t) - 900.0 * t)) * np.sin(np.pi * t / 0.24)
    place(buf, squeal, 0.0, 0.42)
    for i, start in enumerate((0.22, 0.32, 0.40)):
        m = int(0.2 * SR)
        u = np.linspace(0.0, 0.2, m, endpoint=False)
        thud = np.sin(phase_from_freq(np.geomspace(210.0, 90.0, m))) * np.exp(-24.0 * u)
        rattle = svf_bandpass(rng.normal(0.0, 1.0, m), 1900.0, q=2.0) * np.exp(-30.0 * u)
        place(buf, thud, start, 0.8 / (i + 1))
        place(buf, rattle, start, 0.6 / (i + 1))
    return soft_clip(buf, drive=1.4)


# 32. sfx_shutter: a rolling shutter rattling up, then a clunk, ~0.85s
def synth_shutter() -> np.ndarray:
    buf = np.zeros(int(0.9 * SR), dtype=np.float64)
    rng = np.random.default_rng(3232)
    at, step = 0.0, 0.052
    while at < 0.62:
        m = int(0.045 * SR)
        u = np.linspace(0.0, 0.045, m, endpoint=False)
        tick = svf_bandpass(rng.normal(0.0, 1.0, m), 1500.0 + 1300.0 * at, q=2.2) * np.exp(-75.0 * u)
        place(buf, tick, at, 0.8)
        at += step
        step = max(0.022, step * 0.93)
    m = int(0.22 * SR)
    u = np.linspace(0.0, 0.22, m, endpoint=False)
    clunk = np.sin(phase_from_freq(np.geomspace(190.0, 80.0, m))) * np.exp(-19.0 * u)
    clunk += 0.4 * svf_bandpass(rng.normal(0.0, 1.0, m), 1100.0, q=1.5) * np.exp(-34.0 * u)
    place(buf, clunk, 0.63, 1.0)
    return light_reverb(soft_clip(buf, drive=1.4), mix=0.14)


# 24. sfx_splash: wheels through a puddle, ~0.45s
def synth_splash() -> np.ndarray:
    n = int(0.48 * SR)
    t = np.linspace(0.0, 0.48, n, endpoint=False)
    rng = np.random.default_rng(2424)
    noise = rng.normal(0.0, 1.0, n)
    sweep = np.geomspace(2600.0, 700.0, n)
    wash = svf_bandpass(noise, sweep, q=0.9) * np.minimum(1.0, t / 0.02) * np.exp(-8.5 * t)
    buf = wash * 0.9
    for _ in range(11):
        s = rng.uniform(0.05, 0.34)
        m = int(0.045 * SR)
        tm = np.linspace(0.0, 0.045, m, endpoint=False)
        f = rng.uniform(700.0, 1500.0)
        drop = np.sin(phase_from_freq(np.geomspace(f, f * 1.7, m))) * np.exp(-70.0 * tm)
        place(buf, drop, s, rng.uniform(0.12, 0.28))
    return light_reverb(soft_clip(buf, drive=1.2), mix=0.12)


SYNTHS = {
    "sfx_horn_normal": synth_horn_normal,
    "sfx_horn_sidewalk": synth_horn_sidewalk,
    "sfx_horn_wrong_way": synth_horn_wrong_way,
    "sfx_horn_passenger": synth_horn_passenger,
    "sfx_horn_cargo": synth_horn_cargo,
    "sfx_horn_red_light": synth_horn_red_light,
    "sfx_horn_delivery": synth_horn_delivery,
    "sfx_pickup": synth_pickup,
    "sfx_event_alert": synth_event_alert,
    "sfx_finish_subway": synth_finish_subway,
    "sfx_fail": synth_fail,
    "sfx_horn_raincoat": synth_horn_raincoat,
    "sfx_horn_boss": synth_horn_boss,
    "sfx_shout": synth_shout,
    "sfx_hit": synth_hit,
    "sfx_helmet_block": synth_helmet_block,
    "sfx_near_miss": synth_near_miss,
    "sfx_cargo_drop": synth_cargo_drop,
    "sfx_bike_dj": synth_bike_dj,
    "sfx_rain_loop": synth_rain_loop,
    "sfx_stamp": synth_stamp,
    "sfx_domino": synth_domino,
    "sfx_kickstand": synth_kickstand,
    "sfx_splash": synth_splash,
    "sfx_horn_wave": synth_horn_wave,
    "sfx_flash": synth_flash,
    "sfx_bass_boom": synth_bass_boom,
    "sfx_tire_hiss": synth_tire_hiss,
    "sfx_smash": synth_smash,
    "sfx_rage": synth_rage,
    "sfx_topple": synth_topple,
    "sfx_shutter": synth_shutter,
}


def main() -> None:
    import sys

    only_missing = "--only-missing" in sys.argv
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    targets = [
        (name, fn)
        for name, fn in SYNTHS.items()
        if not only_missing or not (OUT_DIR / f"{name}.wav").exists()
    ]
    loop_keys = {"sfx_bike_dj", "sfx_rain_loop"}
    print(f"Synthesizing {len(targets)} original cartoon SFX to {OUT_DIR}/ ...")
    for name, fn in targets:
        samples = fn()
        out_path = OUT_DIR / f"{name}.wav"
        write_wav(out_path, samples, edge_fade=(name not in loop_keys))
        dur = len(samples) / SR
        size_kb = out_path.stat().st_size / 1024.0
        print(f"  {out_path.name:<24} {dur:5.2f}s  {size_kb:6.1f} KB")
    print("Done.")


if __name__ == "__main__":
    main()
