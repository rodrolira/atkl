"""Espectrograma con eje de frecuencia logarítmico y detección de picos.

Un pico es un punto (tiempo, banda) más fuerte que todo su vecindario. Los
picos sobreviven bien a la compresión, al ruido y a la mezcla con otro track:
para borrar un pico hay que tapar justo esa frecuencia en ese instante.
"""

from collections.abc import Iterable
from typing import NamedTuple

import numpy as np
from scipy.ndimage import maximum_filter, uniform_filter1d

from .params import Params


class Peaks(NamedTuple):
    """Picos ordenados por tiempo. `t` en cuadros y `f` en bandas, con decimales."""

    t: np.ndarray  # float64
    f: np.ndarray  # float64
    strength: np.ndarray  # dB sobre la media de la banda


def n_bands(p: Params) -> int:
    return int(np.floor(np.log2(p.f_max / p.f_min) * p.bands_per_octave)) + 1


def band_centers(p: Params) -> np.ndarray:
    return p.f_min * 2.0 ** (np.arange(n_bands(p)) / p.bands_per_octave)


def log_filterbank(p: Params) -> np.ndarray:
    """Matriz (bandas, bins FFT) de filtros triangulares en escala log.

    Arriba de ~400 Hz cada banda abarca varios bins FFT y el filtro los suma.
    Abajo la banda es más angosta que un bin (7,8 Hz) y el filtro, con ancho
    mínimo de un bin, interpola entre bins vecinos: la banda sigue existiendo,
    aunque con menos resolución real.
    """
    centers = band_centers(p)
    fft_freqs = np.fft.rfftfreq(p.n_fft, 1.0 / p.sample_rate)
    bin_hz = fft_freqs[1]
    ratio = 2.0 ** (1.0 / p.bands_per_octave)
    half_width = np.maximum(centers * (ratio - 1.0), bin_hz)
    dist = np.abs(fft_freqs[None, :] - centers[:, None]) / half_width[:, None]
    weights = np.clip(1.0 - dist, 0.0, None)
    return weights / weights.sum(axis=1, keepdims=True)


def log_spectrogram(x: np.ndarray, p: Params, fbank: np.ndarray | None = None) -> np.ndarray:
    """Espectrograma en dB, forma (cuadros, bandas). El cuadro i empieza en i*hop."""
    if len(x) < p.n_fft:
        return np.zeros((0, n_bands(p)), np.float32)
    fbank = log_filterbank(p) if fbank is None else fbank
    frames = np.lib.stride_tricks.sliding_window_view(x, p.n_fft)[:: p.hop]
    spec = np.abs(np.fft.rfft(frames * np.hanning(p.n_fft).astype(np.float32), axis=1)) ** 2
    band_power = spec @ fbank.T
    return (10.0 * np.log10(band_power + 1e-10)).astype(np.float32)


def _refine(s: np.ndarray, ti: np.ndarray, fi: np.ndarray, axis: int) -> np.ndarray:
    """Interpolación parabólica: ubica el máximo entre dos cuadros o bandas."""
    size = s.shape[axis]
    lo = np.clip((ti if axis == 0 else fi) - 1, 0, size - 1)
    hi = np.clip((ti if axis == 0 else fi) + 1, 0, size - 1)
    b = s[ti, fi]
    a = s[lo, fi] if axis == 0 else s[ti, lo]
    c = s[hi, fi] if axis == 0 else s[ti, hi]
    denom = a - 2.0 * b + c
    with np.errstate(divide="ignore", invalid="ignore"):
        delta = np.where(denom < 0, 0.5 * (a - c) / denom, 0.0)
    return np.clip(delta, -0.5, 0.5)


def block_peaks(s_db: np.ndarray, p: Params) -> Peaks:
    """Picos de un bloque de espectrograma (todavía sin el tope por segundo)."""
    if s_db.shape[0] == 0:
        empty = np.zeros(0)
        return Peaks(empty, empty, empty)
    whiten = max(1, int(p.whiten_seconds * p.frames_per_second))
    # Restar la media móvil de cada banda "blanquea" el espectro: un low cut o
    # un EQ que baja 10 dB una banda deja de importar, porque solo cuenta
    # cuánto sobresale cada punto respecto de su propia banda.
    norm = s_db - uniform_filter1d(s_db, size=whiten, axis=0, mode="nearest")
    neigh = (2 * p.peak_half_frames + 1, 2 * p.peak_half_bands + 1)
    local_max = maximum_filter(norm, size=neigh, mode="constant", cval=-np.inf)
    audible = s_db > s_db.max() - p.floor_db
    ti, fi = np.nonzero((norm == local_max) & (norm > p.peak_min_db) & audible)
    t = ti + _refine(s_db, ti, fi, axis=0)
    f = fi + _refine(s_db, ti, fi, axis=1)
    order = np.argsort(t, kind="stable")
    return Peaks(t[order], f[order], norm[ti, fi][order].astype(np.float64))


def limit_density(peaks: Peaks, p: Params) -> Peaks:
    """Deja los `peaks_per_second` picos más fuertes de cada segundo.

    Fijar la densidad hace que el costo y el tamaño del índice sean
    predecibles, y que un pasaje muy cargado no llene el índice de picos
    débiles.
    """
    if len(peaks.t) == 0:
        return peaks
    second = np.floor(peaks.t / p.frames_per_second).astype(np.int64)
    order = np.lexsort((-peaks.strength, second))
    sec_sorted = second[order]
    starts = np.r_[0, np.flatnonzero(np.diff(sec_sorted)) + 1]
    rank = np.arange(len(order)) - np.repeat(starts, np.diff(np.r_[starts, len(order)]))
    keep = np.sort(order[rank < p.peaks_per_second])
    return Peaks(peaks.t[keep], peaks.f[keep], peaks.strength[keep])


def peaks_from_signal(x: np.ndarray, p: Params) -> Peaks:
    return stream_peaks([x], p)


def stream_peaks(chunks: Iterable[np.ndarray], p: Params) -> Peaks:
    """Picos de un audio que llega por pedazos, con memoria acotada.

    Se procesa por bloques de `block_seconds` con `block_pad_seconds` de margen
    a cada lado. El margen existe para que la media móvil y el máximo local de
    los bordes vean el mismo contexto que verían con el archivo entero; de cada
    bloque solo se guardan los picos del centro, así no se duplican.
    """
    fbank = log_filterbank(p)
    core = int(p.block_seconds * p.frames_per_second)
    pad = int(p.block_pad_seconds * p.frames_per_second)
    buf = np.zeros(0, np.float32)
    buf_start = 0  # índice global de la primera muestra de buf
    next_frame = 0
    exhausted = False
    source = iter(chunks)
    parts: list[Peaks] = []
    while True:
        need = (next_frame + core + pad) * p.hop + p.n_fft
        while not exhausted and buf_start + len(buf) < need:
            try:
                buf = np.concatenate([buf, np.asarray(next(source), np.float32)])
            except StopIteration:
                exhausted = True
        first = max(0, next_frame - pad)
        s_db = log_spectrogram(buf[first * p.hop - buf_start :], p, fbank)
        last_available = first + s_db.shape[0]
        stop = min(next_frame + core, last_available) if not exhausted else last_available
        if s_db.shape[0]:
            pk = block_peaks(s_db, p)
            gt = pk.t + first
            keep = (gt >= next_frame) & (gt < stop)
            parts.append(Peaks(gt[keep], pk.f[keep], pk.strength[keep]))
        next_frame = stop
        if exhausted:
            break
        drop = max(0, (next_frame - pad) * p.hop - buf_start)
        buf, buf_start = buf[drop:], buf_start + drop
    if not parts:
        empty = np.zeros(0)
        return Peaks(empty, empty, empty)
    merged = Peaks(*(np.concatenate(cols) for cols in zip(*parts)))
    return limit_density(merged, p)
