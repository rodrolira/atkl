"""Hashes de pares de picos (v1, al estilo de Wang 2003).

Un pico solo dice "hay energía en tal banda". Un par de picos ya es bastante
específico: (banda del ancla, distancia en bandas al otro pico, distancia en
cuadros). Eso entra en 24 bits:

    bits 16-23  f1  banda del ancla (0-255)
    bits  8-15  df  diferencia de bandas + 128 (con signo)
    bits  0-7   dt  diferencia de cuadros (dt_min..dt_max)

El tiempo absoluto del ancla NO va en el hash: se guarda al lado. Así el
mismo fragmento da los mismos hashes suene en el minuto 1 o en el 47, y el
tiempo sirve después para comprobar que las coincidencias están alineadas.
"""

from typing import NamedTuple

import numpy as np

from .params import Params

LOOKAHEAD = 64  # cuántos picos siguientes se miran para elegir los destinos


class Hashes(NamedTuple):
    hash: np.ndarray  # uint32
    t_anchor: np.ndarray  # float64, cuadros (en la escala ya deformada)
    t_source: np.ndarray  # float64, cuadros en la escala original del audio
    extra: np.ndarray | None = None  # v2: banda del ancla y Δt13, ver pack_extra


def pack(f1: np.ndarray, df: np.ndarray, dt: np.ndarray) -> np.ndarray:
    return (
        (f1.astype(np.uint32) << 16)
        | ((df + 128).astype(np.uint32) << 8)
        | dt.astype(np.uint32)
    )


def unpack(h: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    h = h.astype(np.uint32)
    return (
        (h >> 16).astype(np.int64),
        ((h >> 8) & 0xFF).astype(np.int64) - 128,
        (h & 0xFF).astype(np.int64),
    )


def pair_hashes(
    t: np.ndarray,
    f: np.ndarray,
    p: Params,
    time_scale: float = 1.0,
    band_shift: float = 0.0,
    max_band: int = 255,
) -> Hashes:
    """Hashes de los picos (t, f), ordenados por tiempo.

    `time_scale` y `band_shift` deshacen lo que hizo el DJ antes de hashear:
    si subió el track un 5 %, los tiempos del set están comprimidos y se
    multiplican por 1,05; si además subió el pitch (sin keylock), las bandas
    están corridas y se restan. Así el set "vuelve" a la escala del master.
    """
    t_src = np.asarray(t, np.float64)
    tw = t_src * time_scale
    fw = np.rint(np.asarray(f, np.float64) + band_shift).astype(np.int64)
    n = len(tw)
    hashes, anchors, sources = [], [], []
    taken = np.zeros(n, np.int64)
    for j in range(1, min(LOOKAHEAD, n)):
        i = np.arange(n - j)
        k = i + j
        dt = np.rint(tw[k] - tw[i]).astype(np.int64)
        df = fw[k] - fw[i]
        ok = (
            (taken[i] < p.fanout)
            & (dt >= p.dt_min)
            & (dt <= p.dt_max)
            & (np.abs(df) <= p.df_max)
            & (fw[i] >= 0)
            & (fw[i] <= max_band)
            & (fw[k] >= 0)
            & (fw[k] <= max_band)
        )
        sel = i[ok]
        if sel.size:
            taken[sel] += 1
            hashes.append(pack(fw[sel], df[ok], dt[ok]))
            anchors.append(tw[sel])
            sources.append(t_src[sel])
        # Los picos están ordenados por tiempo: si ya ningún par cabe en la
        # zona, mirar más adelante no sirve.
        if np.all(tw[j:] - tw[: n - j] > p.dt_max + 0.5):
            break
    if not hashes:
        empty = np.zeros(0)
        return Hashes(np.zeros(0, np.uint32), empty, empty)
    return Hashes(np.concatenate(hashes), np.concatenate(anchors), np.concatenate(sources))


# --- v2: tríos invariantes a tempo y tono -----------------------------------
#
# Tres picos a < b < c (en tiempo). Si el DJ cambia el tempo por un factor k,
# todos los intervalos se multiplican por k y el cociente (tb - ta)/(tc - ta)
# no cambia. Si transpone (con o sin keylock), todas las bandas se corren lo
# mismo y las diferencias fb - fa, fc - fa no cambian. Un hash con esas tres
# cosas sirve a cualquier tempo y tono: no hace falta probar variantes.
#
#     bits 22-25  tramo de Δt13 en escala log (factor 1,62 por tramo)
#     bits 19-21  tramo de la banda del ancla (24 bandas = 8 semitonos)
#     bits 12-18  fb - fa + 64
#     bits  5-11  fc - fa + 64
#     bits  0-4   cociente cuantizado en 32 niveles
#
# Con solo los 19 bits invariantes, en música real las combinaciones se
# repiten entre muchos tracks: la stop list se comía casi todo (medido: 10 mil
# hashes distintos en 63 tracks). Los dos tramos de arriba suman entropía y
# SÍ cambian con el tempo y el tono, pero de a poco: la consulta pregunta
# también por el tramo vecino cuando el tempo o el tono admitidos podrían
# haberlo cruzado (multi-probe). A lo sumo 4 consultas por trío.
#
# El valor exacto de la banda del ancla y de tc - ta se guarda al lado, en
# `extra`: de cada coincidencia sale una estimación del tempo (Δt del master
# / Δt del set) y del corrimiento de bandas.

DT_SCALE = 16  # Δt13 se guarda en 1/16 de cuadro
F1_BIN_BANDS = 24  # ≥ 2 · v2_max_shift_bands: basta un tramo vecino
DT_BIN_LOG2 = 0.7  # ≥ 2 · log2(v2_scale_max): basta un tramo vecino


def pack_extra(f1: np.ndarray, dt13: np.ndarray) -> np.ndarray:
    return (f1.astype(np.uint32) << 16) | np.rint(dt13 * DT_SCALE).astype(np.uint32)


def unpack_extra(extra: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    extra = extra.astype(np.uint32)
    return (extra >> 16).astype(np.int64), (extra & 0xFFFF).astype(np.float64) / DT_SCALE


def _targets(t: np.ndarray, f: np.ndarray, p: Params, max_band: int) -> np.ndarray:
    """Para cada pico, los índices de los primeros `v2_targets` picos de su zona (-1 si faltan)."""
    n = len(t)
    in_range = (f >= 0) & (f <= max_band)
    cand = np.full((n, p.v2_targets), -1, np.int64)
    taken = np.zeros(n, np.int64)
    for j in range(1, min(LOOKAHEAD, n)):
        i = np.arange(n - j)
        k = i + j
        dt = t[k] - t[i]
        ok = (
            (taken[i] < p.v2_targets) & (dt >= p.dt_min) & (dt <= p.v2_dt_max)
            & (np.abs(f[k] - f[i]) <= p.df_max) & in_range[i] & in_range[k]
        )
        sel = i[ok]
        cand[sel, taken[sel]] = k[ok]
        taken[sel] += 1
        if np.all(t[j:] - t[: n - j] > p.v2_dt_max + 0.5):
            break
    return cand


def _dt_bin(d13: np.ndarray) -> np.ndarray:
    return np.floor(np.log2(np.maximum(d13, 1.0)) / DT_BIN_LOG2).astype(np.int64)


def _bin_pairs(f1: np.ndarray, d13: np.ndarray, p: Params, probe: bool, max_band: int):
    """Tramos (banda, Δt) a consultar: el propio, o los que el master podría tener."""
    if not probe:
        return [(f1 // F1_BIN_BANDS, _dt_bin(d13), np.ones(len(f1), bool))]
    top = max_band // F1_BIN_BANDS  # 3 bits alcanzan mientras max_band < 192
    f_lo = np.clip((f1 - p.v2_max_shift_bands) // F1_BIN_BANDS, 0, top)
    f_hi = np.clip((f1 + p.v2_max_shift_bands) // F1_BIN_BANDS, 0, top)
    d_lo, d_hi = _dt_bin(d13 * p.v2_scale_min), _dt_bin(d13 * p.v2_scale_max)
    every = np.ones(len(f1), bool)
    return [(f_lo, d_lo, every), (f_hi, d_lo, f_hi != f_lo),
            (f_lo, d_hi, d_hi != d_lo), (f_hi, d_hi, (f_hi != f_lo) & (d_hi != d_lo))]


def triplet_hashes(t: np.ndarray, f: np.ndarray, p: Params, max_band: int = 255,
                   probe: bool = False) -> Hashes:
    """Tríos de picos. `probe=True` (consulta) agrega las variantes de tramo vecino."""
    t = np.asarray(t, np.float64)
    f = np.rint(np.asarray(f, np.float64)).astype(np.int64)
    cand = _targets(t, f, p, max_band)
    rb = (p.v2_ratio_bins - 1).bit_length()
    hashes, anchors, extras = [], [], []
    for a in range(p.v2_targets):
        for b in range(a + 1, p.v2_targets):
            i = np.flatnonzero((cand[:, a] >= 0) & (cand[:, b] >= 0))
            j2, j3 = cand[i, a], cand[i, b]
            d12, d13 = t[j2] - t[i], t[j3] - t[i]
            r = np.clip((d12 / d13 * p.v2_ratio_bins).astype(np.int64), 0, p.v2_ratio_bins - 1)
            core = (((f[j2] - f[i] + 64) << (rb + 7)) | ((f[j3] - f[i] + 64) << rb) | r).astype(np.uint32)
            extra = pack_extra(f[i], d13)
            for fb, db, use in _bin_pairs(f[i], d13, p, probe, max_band):
                hashes.append(core[use] | (fb[use].astype(np.uint32) << (rb + 14))
                              | (db[use].astype(np.uint32) << (rb + 17)))
                anchors.append(t[i][use])
                extras.append(extra[use])
    if not hashes:
        empty = np.zeros(0)
        return Hashes(np.zeros(0, np.uint32), empty, empty, np.zeros(0, np.uint32))
    ta = np.concatenate(anchors)
    return Hashes(np.concatenate(hashes), ta, ta, np.concatenate(extras))
