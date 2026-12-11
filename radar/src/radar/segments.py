"""De ventanas a segmentos: "track X suena de 47:12 a 51:40".

Cada track se segmenta por separado, así que dos tracks pueden estar activos a
la vez: una transición de 32 compases sale como dos segmentos solapados.

Las ventanas se unen por presencia (mismo track, huecos de hasta
`segment_max_gap` ventanas) y no exigiendo el mismo desfase. En techno un loop
de 4 compases se repite durante minutos y el histograma de desfases tiene
varios picos iguales separados por la duración del loop: exigir continuidad
de desfase partiría el segmento en pedazos.
ponytail: si el mismo track suena dos veces seguidas sin hueco, sale como un
solo segmento; separar por desfase cuando aparezca el caso real.
"""

from dataclasses import dataclass

import numpy as np

from .matching import KEEP_MIN_SCORE, Variant, WindowHits
from .params import Params

MIN_TRACKS_FOR_QUANTILE = 10


@dataclass(frozen=True)
class Detection:
    track_id: int
    start_s: float
    end_s: float
    confidence: float
    tempo_ratio: float
    pitch_semitones: float
    mode: str
    n_matches: int
    n_windows: int


def _confidence(scores: np.ndarray, p: Params) -> float:
    """0 a 1. Mitad por fuerza (coincidencias por ventana) y mitad por largo.

    No es una probabilidad calibrada: sirve para ordenar la revisión humana.
    """
    strength = min(1.0, float(np.median(scores)) / (3 * p.window_min_score))
    length = min(1.0, len(scores) / (3 * p.segment_min_windows))
    return round(0.5 * strength + 0.5 * length, 3)


def _close(track: int, core: np.ndarray, rows: np.ndarray, hits: WindowHits,
           grid: list[Variant], p: Params) -> Detection | None:
    """`core`: ventanas fuertes, deciden si hay detección. `rows`: todas, dan los bordes."""
    if len(core) < p.segment_min_windows or hits.score[core].sum() < p.segment_min_score:
        return None
    scores = hits.score[rows]
    # El tempo y el pitch se votan con el puntaje de cada ventana.
    weights = scores.astype(float)
    chosen = [grid[i] for i in hits.variant[rows]]
    ratio = float(np.average([v.time_scale for v in chosen], weights=weights))
    pitch = float(np.average([v.pitch_semitones for v in chosen], weights=weights))
    modes, mode_w = np.unique([v.mode for v in chosen], return_inverse=True)
    mode = str(modes[np.bincount(mode_w, weights=weights).argmax()])
    return Detection(
        track_id=int(track),
        start_s=round(float(p.frame_to_seconds(hits.t_first[rows].min())), 2),
        end_s=round(float(p.frame_to_seconds(hits.t_last[rows].max())), 2),
        confidence=_confidence(scores, p),
        tempo_ratio=round(ratio, 4),
        pitch_semitones=round(pitch, 2),
        mode=mode,
        n_matches=int(scores.sum()),
        n_windows=len(rows),
    )


def noise_floor(hits: WindowHits, n_tracks: int, quantile: float = 0.9) -> np.ndarray:
    """Percentil del puntaje de TODOS los tracks del catálogo en cada ventana.

    Los loops de techno producen coincidencias casuales que se apilan en el
    mismo desfase: probando 53 variantes de tempo, cualquier track saca 15-20
    puntos por ventana sin estar sonando. Ese piso depende del momento (cuánta
    música densa hay, cuánto ruido), así que se mide en cada ventana en vez de
    fijarlo. Los tracks que ni aparecen cuentan con el puntaje mínimo guardado.
    Con menos de 10 tracks un p90 es casi el máximo (el propio track que suena):
    ahí se usa la mediana. Con menos de 3, no hay con qué comparar.
    """
    floor = np.full(len(hits.window), float(KEEP_MIN_SCORE))
    if n_tracks < 3 or len(hits.window) == 0:
        return floor
    if n_tracks < MIN_TRACKS_FOR_QUANTILE:
        quantile = 0.5
    order = np.argsort(hits.window, kind="stable")
    w = hits.window[order]
    starts = np.r_[0, np.flatnonzero(np.diff(w)) + 1, len(w)]
    for a, b in zip(starts[:-1], starts[1:]):
        present = hits.score[order[a:b]]
        missing = max(0, n_tracks - len(present))
        scores = np.r_[present, np.full(missing, KEEP_MIN_SCORE - 1)]
        floor[order[a:b]] = max(float(np.quantile(scores, quantile)), float(KEEP_MIN_SCORE))
    return floor


def _runs(rows: np.ndarray, hits: WindowHits, max_gap: int) -> list[np.ndarray]:
    """Parte filas (ya ordenadas por ventana) donde el hueco supera `max_gap`."""
    cuts = np.flatnonzero(np.diff(hits.window[rows]) > max_gap + 1) + 1
    return np.split(rows, cuts)


def segment(hits: WindowHits, grid: list[Variant], p: Params, n_tracks: int) -> list[Detection]:
    floor = noise_floor(hits, n_tracks, p.floor_quantile)
    strong = (hits.score >= p.window_min_score) & (hits.score >= p.window_min_ratio * floor)
    weak = strong | (
        (hits.score >= p.extend_min_score) & (hits.score >= p.extend_min_ratio * floor)
    )
    detections: list[Detection] = []
    for track in np.unique(hits.track[strong]):
        rows = np.flatnonzero(weak & (hits.track == track))
        rows = rows[np.argsort(hits.window[rows], kind="stable")]
        # Tramos de ventanas débiles; cuenta el que tiene un núcleo fuerte. Dos
        # núcleos unidos por ventanas débiles del mismo track (un break) son el
        # mismo segmento.
        for run in _runs(rows, hits, p.segment_max_gap):
            det = _close(track, run[strong[run]], run, hits, grid, p)
            if det:
                detections.append(det)
    return sorted(detections, key=lambda d: (d.start_s, d.track_id))
