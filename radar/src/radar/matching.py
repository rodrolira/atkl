"""Alineamiento temporal: de coincidencias sueltas a "este track suena acá".

Una coincidencia de hash sola no prueba nada: hay pares de picos que se
repiten por azar. Lo que delata un track es que muchas coincidencias tengan el
MISMO desfase `t_ref - t_set`: si el track arrancó en el minuto 47 del set,
todas sus coincidencias reales cumplen t_ref = t_set - 47 min. Las falsas
caen dispersas. Por eso se cuenta un histograma de desfases por track y se
mira su pico.

Se cuenta por ventanas de 10 s del set y no sobre el set entero porque el DJ
mueve el pitch fader: dentro de 10 s el desfase casi no deriva aunque el
tempo estimado tenga un error de 0,5 %; en 5 minutos derivaría 1,5 s.
"""

from typing import NamedTuple

import numpy as np

from .hashing import pair_hashes
from .index import Index
from .params import Params
from .spectrum import Peaks, n_bands

KEEP_MIN_SCORE = 4  # por debajo de esto ni se guarda: es ruido seguro
# Inicio/fin = k-ésima coincidencia, k = máx(3, 5 % del bin): ignora las
# coincidencias casuales sueltas sin comerse el borde real del track.
ROBUST_K = 3
ROBUST_FRACTION = 0.05

# Posiciones de cada campo dentro de la clave int64 (ventana | track | bin).
_BIN_BITS = 22
_TRACK_BITS = 18
_BIN_BIAS = 1 << (_BIN_BITS - 1)


class Variant(NamedTuple):
    """Cómo deformar el set para volver a la escala del master."""

    time_scale: float  # = ratio de tempo que aplicó el DJ (1,05 = 5 % más rápido)
    band_shift: float  # bandas a restar (pitch que subió el DJ, en bandas)
    mode: str  # "vinilo", "keylock" o "pitch"

    @property
    def pitch_semitones(self) -> float:
        return -self.band_shift / 3.0  # con 36 bandas por octava, 3 por semitono


class WindowHits(NamedTuple):
    """Mejor resultado por (ventana del set, track)."""

    window: np.ndarray
    track: np.ndarray
    score: np.ndarray  # coincidencias alineadas en el mejor desfase
    variant: np.ndarray  # índice en la lista de variantes
    t_first: np.ndarray  # primer y último cuadro del set con coincidencias
    t_last: np.ndarray
    offset: np.ndarray  # desfase t_ref - t_set (cuadros, escala deformada)


def variants(p: Params) -> list[Variant]:
    """Grilla de deformaciones a probar.

    - vinilo: tempo y tono cambian juntos (resampleo). Las bandas se corren
      bands_per_octave * log2(ratio).
    - keylock: cambia el tempo, el tono queda igual.
    - pitch: cambia el tono, el tempo queda igual (±2 semitonos).
    """
    steps = int(round((p.tempo_max - p.tempo_min) / p.tempo_step))
    ratios = [round(p.tempo_min + i * p.tempo_step, 4) for i in range(steps + 1)]
    out = [Variant(r, -p.bands_per_octave * np.log2(r), "vinilo") for r in ratios]
    out += [Variant(r, 0.0, "keylock") for r in ratios if r != 1.0]
    out += [
        Variant(1.0, float(-k), "pitch")
        for k in range(-p.pitch_max_bands, p.pitch_max_bands + 1)
        if k != 0
    ]
    return out


def _score_variant(peaks: Peaks, index: Index, v: Variant, p: Params):
    hq = pair_hashes(
        peaks.t, peaks.f, p, time_scale=v.time_scale, band_shift=v.band_shift,
        max_band=n_bands(p) - 1,
    )
    m = index.lookup(hq.hash)
    if len(m.query) == 0:
        return None
    offset = m.t_ref - hq.t_anchor[m.query]
    obin = np.floor(offset / p.offset_bin_frames).astype(np.int64)
    t_src = hq.t_source[m.query]
    window = np.floor(t_src / (p.window_seconds * p.frames_per_second)).astype(np.int64)
    return best_bins(window, m.track, obin, t_src, p.offset_bin_frames)[0]


def best_bins(window: np.ndarray, track: np.ndarray, obin: np.ndarray, t_src: np.ndarray,
              bin_frames: int):
    """Mejor bin de desfase por (ventana, track).

    Devuelve (columnas de WindowHits sin variante, orden, inicio y largo de las
    coincidencias de cada bin elegido dentro del orden). Lo último sirve para
    calcular estadísticos de las coincidencias del bin (v2: tempo y tono).
    """
    key = (
        (window << (_TRACK_BITS + _BIN_BITS))
        | (track.astype(np.int64) << _BIN_BITS)
        | (obin + _BIN_BIAS)
    )
    order = np.lexsort((t_src, key))  # por clave y, dentro de cada clave, por tiempo
    key, t_src = key[order], t_src[order]
    starts = np.r_[0, np.flatnonzero(np.diff(key)) + 1]
    uniq = key[starts]
    count = np.diff(np.r_[starts, len(key)])
    # Inicio y fin: la k-ésima coincidencia más temprana y más tardía, no la
    # primera y la última. Una sola coincidencia casual en el ruido de antes
    # del track no debe correr el inicio varios segundos.
    k = np.minimum(np.maximum(ROBUST_K, np.ceil(ROBUST_FRACTION * count)).astype(np.int64) - 1, count - 1)
    t_first = t_src[starts + k]
    t_last = t_src[starts + count - 1 - k]

    # Un desfase real puede caer justo en el borde entre dos bins: se suma el
    # bin vecino para no partir el pico en dos.
    nxt = np.searchsorted(uniq, uniq + 1)
    has_next = (nxt < len(uniq)) & (uniq[np.minimum(nxt, len(uniq) - 1)] == uniq + 1)
    nxt = np.minimum(nxt, len(uniq) - 1)
    score = count + np.where(has_next, count[nxt], 0)
    # El vecino corre el inicio y el fin solo si es comparable: si tiene un
    # puñado de coincidencias, son casuales y no deben mover los bordes.
    joins = has_next & (count[nxt] >= 0.25 * count)
    t_first = np.where(joins, np.minimum(t_first, t_first[nxt]), t_first)
    t_last = np.where(joins, np.maximum(t_last, t_last[nxt]), t_last)

    # Mejor bin de cada (ventana, track): el último tras ordenar por puntaje.
    group = uniq >> _BIN_BITS
    best = np.lexsort((score, group))
    last_of_group = np.r_[np.flatnonzero(np.diff(group[best])), len(best) - 1]
    pick = best[last_of_group]
    pick = pick[score[pick] >= KEEP_MIN_SCORE]
    g = group[pick]
    obin = (uniq[pick] & ((1 << _BIN_BITS) - 1)) - _BIN_BIAS
    cols = (
        g >> _TRACK_BITS,
        g & ((1 << _TRACK_BITS) - 1),
        score[pick],
        t_first[pick],
        t_last[pick],
        (obin + 1) * bin_frames,  # centro de los dos bins sumados
    )
    return cols, order, starts[pick], count[pick]


def window_hits(peaks: Peaks, index: Index, p: Params, grid: list[Variant]) -> WindowHits:
    """Prueba todas las variantes y se queda con la mejor por (ventana, track)."""
    cols: list[list[np.ndarray]] = [[] for _ in WindowHits._fields]
    for vi, v in enumerate(grid):
        res = _score_variant(peaks, index, v, p)
        if res is None:
            continue
        w, tr, sc, t0, t1, off = res
        for col, arr in zip(cols, (w, tr, sc, np.full(len(w), vi), t0, t1, off)):
            col.append(arr)
    if not cols[0]:
        z = np.zeros(0, np.int64)
        return WindowHits(z, z, z, z, z.astype(float), z.astype(float), z)
    w, tr, sc, vi, t0, t1, off = (np.concatenate(c) for c in cols)
    group = (w << _TRACK_BITS) | tr
    order = np.lexsort((sc, group))
    last = np.r_[np.flatnonzero(np.diff(group[order])), len(order) - 1]
    k = order[last]
    return WindowHits(w[k], tr[k], sc[k], vi[k], t0[k], t1[k], off[k])
