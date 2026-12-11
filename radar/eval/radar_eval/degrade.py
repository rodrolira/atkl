"""Degradaciones de un set completo: filtros, público, sala y compresión."""

import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, oaconvolve, sosfilt, sosfilt_zi

from radar.audio import _ffmpeg

from .synth import SR

BLOCK = SR // 20  # 50 ms: el filtro cambia de corte cada bloque


def filter_sweeps(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Barridos de HPF y LPF como los que hace un DJ con el filtro del mixer.

    Cada 45-90 s, un barrido de 8-16 s: el HPF sube hasta 400-1500 Hz o el
    LPF baja hasta 700-2000 Hz, y vuelve.
    """
    y = x.copy()
    t = int(rng.uniform(20, 60) * SR)
    while t < len(x) - 20 * SR:
        length = int(rng.uniform(8, 16) * SR)
        kind = "highpass" if rng.random() < 0.5 else "lowpass"
        extreme = rng.uniform(400, 1500) if kind == "highpass" else rng.uniform(700, 2000)
        rest = 30.0 if kind == "highpass" else 7000.0
        n_blocks = length // BLOCK
        shape = np.sin(np.linspace(0, np.pi, n_blocks))  # sube y baja
        cutoffs = np.exp(np.log(rest) + shape * (np.log(extreme) - np.log(rest)))
        zi = None
        for b, fc in enumerate(cutoffs):
            sos = butter(2, fc, kind, fs=SR, output="sos")
            seg = slice(t + b * BLOCK, t + (b + 1) * BLOCK)
            if zi is None:
                zi = sosfilt_zi(sos) * x[seg][0]
            y[seg], zi = sosfilt(sos, x[seg], zi=zi)
        t += length + int(rng.uniform(45, 90) * SR)
    return y.astype(np.float32)


def crowd(n: int, rng: np.random.Generator) -> np.ndarray:
    """Público: murmullo rosa que respira, gritos y silbidos.

    Los silbidos son tonales (2-3,5 kHz con vibrato): generan picos limpios
    que no son del track, el peor tipo de ruido para un fingerprinter.
    """
    white = rng.standard_normal(n).astype(np.float32)
    spectrum = np.fft.rfft(white)
    freqs = np.fft.rfftfreq(n, 1 / SR)
    spectrum[1:] /= np.sqrt(freqs[1:])  # 1/f: ruido rosa
    murmur = np.fft.irfft(spectrum, n).astype(np.float32)
    murmur *= 0.6 + 0.4 * np.sin(2 * np.pi * np.arange(n) / SR / rng.uniform(5, 12))
    out = murmur / (np.std(murmur) + 1e-9)
    band = butter(2, [400, 3000], "bandpass", fs=SR, output="sos")
    for _ in range(int(n / SR / 4)):  # un grito cada ~4 s
        length = int(rng.uniform(0.3, 1.0) * SR)
        at = int(rng.integers(0, max(1, n - length)))
        shout = sosfilt(band, rng.standard_normal(length)) * np.hanning(length)
        out[at : at + length] += 3 * shout.astype(np.float32)
    for _ in range(int(n / SR / 20)):  # un silbido cada ~20 s
        length = int(rng.uniform(0.5, 1.5) * SR)
        at = int(rng.integers(0, max(1, n - length)))
        tt = np.arange(length) / SR
        f = rng.uniform(2000, 3500) + 60 * np.sin(2 * np.pi * 6 * tt)
        out[at : at + length] += 2 * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.hanning(length)
    return out


def add_at_snr(x: np.ndarray, noise: np.ndarray, snr_db: float) -> np.ndarray:
    gain = np.sqrt(np.mean(x**2) / (np.mean(noise**2) * 10 ** (snr_db / 10) + 1e-12))
    return (x + gain * noise).astype(np.float32)


def room_ir(rng: np.random.Generator, rt60: float = 1.1) -> np.ndarray:
    """Respuesta de sala sintética: unas reflexiones tempranas + cola exponencial."""
    n = int(rt60 * SR)
    t = np.arange(n) / SR
    ir = rng.standard_normal(n) * np.exp(-6.9 * t / rt60) * 0.3
    ir[0] = 1.0
    for _ in range(6):
        ir[int(rng.uniform(0.005, 0.06) * SR)] += rng.uniform(0.2, 0.6)
    return (ir / np.sqrt(np.sum(ir**2))).astype(np.float32)


def room(x: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Grabación de sala: PA con graves inflados y saturada, reverberación."""
    boost = butter(2, 120, "lowpass", fs=SR, output="sos")
    pa = x + 1.5 * sosfilt(boost, x).astype(np.float32)
    pa = np.tanh(3 * pa / np.abs(pa).max()) / np.tanh(3)  # PA saturada
    wet = np.zeros(len(pa), np.float32)
    ir = room_ir(rng)
    chunk = 60 * SR
    for a in range(0, len(pa), chunk):  # convolución por bloques (overlap-add)
        part = oaconvolve(pa[a : a + chunk], ir)
        end = min(len(wet), a + len(part))
        wet[a:end] += part[: end - a]
    return (0.5 * pa + 0.5 * wet / np.abs(wet).max()).astype(np.float32)


def encode_mp3(x: np.ndarray, path: Path, kbps: int = 128) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "set.wav"
        sf.write(src, np.clip(x, -1, 1), SR, subtype="PCM_16")
        cmd = [_ffmpeg("ffmpeg"), "-nostdin", "-v", "error", "-y", "-i", str(src),
               "-codec:a", "libmp3lame", "-b:a", f"{kbps}k", str(path)]
        subprocess.run(cmd, check=True)
