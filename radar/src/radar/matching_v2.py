"""Búsqueda v2: una sola pasada con hashes de tríos invariantes.

v1 deforma el set 53 veces (una por tempo/tono candidato) y hashea cada vez.
v2 hashea una sola vez: el hash de un trío no cambia con el tempo ni con el
tono. A cambio, cada coincidencia trae su propia estimación de los dos:

    k     = Δt13 del master / Δt13 del set      (tempo que puso el DJ)
    shift = banda del ancla en el master − en el set

y el desfase se calcula con ese k. Para que el error de k (un Δt de 10
cuadros medido con ±0,2 cuadros es ±2 %) no se multiplique por la hora de
set, el tiempo se mide desde el centro de la ventana de 10 s: a lo sumo
156 cuadros, así ±2 % mueven el desfase ±3 cuadros, menos que un bin (8).
El tempo y el tono del segmento son la mediana de las coincidencias del bin
ganador.
"""

import numpy as np

from .hashing import triplet_hashes, unpack_extra
from .index import Index
from .matching import Variant, WindowHits, best_bins
from .params import Params
from .spectrum import Peaks, n_bands

SAME_TEMPO = 0.01  # |k - 1| menor que esto: el DJ no tocó el tempo
SAME_KEY_BANDS = 1.5  # medio semitono


def classify(k: float, shift: float, p: Params) -> Variant:
    """De (tempo, corrimiento) medidos a la variante que los explica."""
    vinyl_shift = -p.bands_per_octave * np.log2(k)  # el tono que daría un vinilo a ese tempo
    if abs(k - 1) < SAME_TEMPO:
        mode = "pitch" if abs(shift) >= SAME_KEY_BANDS else "vinilo"
    else:
        mode = "vinilo" if abs(shift - vinyl_shift) < abs(shift) else "keylock"
    return Variant(round(float(k), 4), float(shift), mode)


def _empty() -> tuple[WindowHits, list[Variant]]:
    z = np.zeros(0, np.int64)
    return WindowHits(z, z, z, z, z.astype(float), z.astype(float), z), []


def window_hits_v2(peaks: Peaks, index: Index, p: Params) -> tuple[WindowHits, list[Variant]]:
    """Mejor (ventana, track) con una variante medida por fila (no elegida de una grilla)."""
    h = triplet_hashes(peaks.t, peaks.f, p, max_band=n_bands(p) - 1, probe=True)
    m = index.lookup(h.hash)
    if len(m.query) == 0 or m.extra is None:
        return _empty()
    f_set, d_set = unpack_extra(h.extra[m.query])
    f_ref, d_ref = unpack_extra(m.extra)
    k = d_ref / d_set
    shift = (f_ref - f_set).astype(np.float64)
    ok = (k >= p.v2_scale_min) & (k <= p.v2_scale_max) & (np.abs(shift) <= p.v2_max_shift_bands)
    if not ok.any():
        return _empty()
    k, shift = k[ok], shift[ok]
    t_set = h.t_source[m.query][ok]
    wf = p.window_seconds * p.frames_per_second
    window = np.floor(t_set / wf).astype(np.int64)
    offset = m.t_ref[ok] - k * (t_set - (window + 0.5) * wf)
    obin = np.floor(offset / p.v2_offset_bin_frames).astype(np.int64)
    cols, order, starts, counts = best_bins(window, m.track[ok], obin, t_set, p.v2_offset_bin_frames)
    k_sorted, shift_sorted = k[order], shift[order]
    grid = [
        classify(np.median(k_sorted[s : s + c]), np.median(shift_sorted[s : s + c]), p)
        for s, c in zip(starts, counts)
    ]
    w, tr, sc, t0, t1, off = cols
    return WindowHits(w, tr, sc, np.arange(len(w)), t0, t1, off), grid
