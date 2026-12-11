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
