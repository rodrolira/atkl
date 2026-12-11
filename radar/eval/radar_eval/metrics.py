"""Comparación de detecciones contra el ground truth.

Reglas:
- Una detección es correcta (TP) si hay un segmento verdadero del MISMO track
  que se solapa con ella al menos en la mitad del más corto de los dos.
- Todo lo demás es falso positivo: track equivocado, o el correcto en otro
  momento.
- Un segmento verdadero del catálogo cuenta como encontrado si alguna
  detección correcta lo cubre. Si una detección lo partió en dos, cuenta una
  vez para el recall y las dos partes son correctas para la precisión.
- El error de timestamp se mide con la detección que más se solapa, contra
  el intervalo del borde: 0 si cae dentro del crossfade, si no la distancia
  al intervalo (en un corte seco el intervalo es un punto).
"""

from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np

from radar.segments import Detection

from .mixer import Segment


def overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def distance_to(x: float, lo: float, hi: float) -> float:
    return max(0.0, lo - x, x - hi)


@dataclass
class Score:
    hours: float = 0.0
    truth: int = 0
    found: int = 0
    detections: int = 0
    tp: int = 0
    fp: int = 0
    fp_sibling: int = 0  # de esos FP, cuántos son un ajeno con el mismo riff
    start_err: list[float] = field(default_factory=list)
    end_err: list[float] = field(default_factory=list)
    tempo_err: list[float] = field(default_factory=list)
    seconds: float = 0.0
    peak_mb: float = 0.0
    fp_examples: list[str] = field(default_factory=list)

    def add(self, other: "Score") -> None:
        for name in ("hours", "truth", "found", "detections", "tp", "fp", "fp_sibling", "seconds"):
            setattr(self, name, getattr(self, name) + getattr(other, name))
        self.start_err += other.start_err
        self.end_err += other.end_err
        self.tempo_err += other.tempo_err
        self.peak_mb = max(self.peak_mb, other.peak_mb)
        self.fp_examples += other.fp_examples

    @property
    def precision(self) -> float:
        return self.tp / self.detections if self.detections else 1.0

    @property
    def precision_unrelated(self) -> float:
        """Precisión contando sólo los FP contra tracks sin relación."""
        n = self.detections - self.fp_sibling
        return self.tp / n if n else 1.0

    @property
    def recall(self) -> float:
        return self.found / self.truth if self.truth else float("nan")


def _is_sibling_hit(d: Detection, truth: list[Segment], parent_of: Callable[[int], int | None]) -> bool:
    """¿La detección cae sobre un track ajeno que comparte el riff con el detectado?"""
    return any(
        parent_of(t.track_id) == d.track_id
        and overlap(d.start_s, d.end_s, t.start_s, t.end_s) >= 0.5 * (d.end_s - d.start_s)
        for t in truth
    )


def score_set(dets: list[Detection], truth: list[Segment], hours: float,
              parent_of: Callable[[int], int | None] = lambda _: None) -> Score:
    s = Score(hours=hours, detections=len(dets))
    catalog_truth = [t for t in truth if t.is_catalog]
    s.truth = len(catalog_truth)
    best_for_truth: dict[int, tuple[float, Detection]] = {}
    for d in dets:
        hit = False
        for i, t in enumerate(catalog_truth):
            if t.track_id != d.track_id:
                continue
            ov = overlap(d.start_s, d.end_s, t.start_s, t.end_s)
            if ov >= 0.5 * min(d.end_s - d.start_s, t.end_s - t.start_s):
                hit = True
                if ov > best_for_truth.get(i, (0.0, None))[0]:
                    best_for_truth[i] = (ov, d)
        if hit:
            s.tp += 1
        else:
            s.fp += 1
            sibling = _is_sibling_hit(d, truth, parent_of)
            s.fp_sibling += sibling
            s.fp_examples.append(
                f"track {d.track_id} {d.start_s:.0f}-{d.end_s:.0f}s conf {d.confidence} "
                f"({d.n_matches} coinc.){' — hermano' if sibling else ''}"
            )
    s.found = len(best_for_truth)
    for i, (_, d) in best_for_truth.items():
        t = catalog_truth[i]
        s.start_err.append(distance_to(d.start_s, t.start_lo, t.start_hi))
        s.end_err.append(distance_to(d.end_s, t.end_lo, t.end_hi))
        s.tempo_err.append(abs(d.tempo_ratio - t.tempo_ratio))
    return s


def fmt_pct(x: float) -> str:
    return "  —  " if np.isnan(x) else f"{100 * x:5.1f}"


def fmt_err(errs: list[float]) -> str:
    if not errs:
        return "    —     "
    return f"{np.median(errs):4.1f} / {np.percentile(errs, 90):4.1f}"
