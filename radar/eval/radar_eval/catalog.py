"""Catálogo, señuelos y fondo sintéticos para el banco de pruebas.

- catálogo: los tracks "de ATKL", los que se indexan.
- señuelos: tracks que NO son del catálogo y aparecen en los sets. Miden los
  falsos positivos. Un 20 % son "hermanos": comparten el riff principal y el
  kick con un track del catálogo (el caso del sample compartido).
- fondo: otros tracks que no aparecen en los sets; solo sirven para que la
  stop list aprenda qué suena "a cualquier Hard Techno".

Con datos reales, catálogo = masters de ATKL, señuelos = tracks de otros
sellos (solo locales), y fondo = otra tanda de tracks de otros sellos.
"""

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

from radar.index import Index, TrackInfo, fingerprint_signal
from radar.params import Params

from . import synth

TRACK_SECONDS = 360.0


@dataclass(frozen=True)
class Corpus:
    n_catalog: int = 60
    n_decoys: int = 40
    n_siblings: int = 10
    n_background: int = 30
    seed: int = 7

    @property
    def tag(self) -> str:
        return f"c{self.n_catalog}-d{self.n_decoys}-s{self.n_siblings}-b{self.n_background}-r{self.seed}"


def catalog_ids(c: Corpus) -> list[int]:
    return list(range(1, c.n_catalog + 1))


def decoy_ids(c: Corpus) -> list[int]:
    """Ids negativos: nunca chocan con un track del catálogo."""
    return [-(i + 1) for i in range(c.n_decoys + c.n_siblings)]


@lru_cache(maxsize=256)
def spec_for(track_id: int, c: Corpus) -> synth.TrackSpec:
    base = c.seed * 100_000
    if track_id > 0:
        return synth.make_spec(base + track_id, TRACK_SECONDS)
    k = -track_id - 1
    if k < c.n_decoys:
        return synth.make_spec(base + 50_000 + k, TRACK_SECONDS)
    rng = np.random.default_rng(base + k)
    parent = int(rng.integers(1, c.n_catalog + 1))
    return synth.sibling_spec(base + 60_000 + k, spec_for(parent, c))


def sibling_parent(track_id: int, c: Corpus) -> int | None:
    k = -track_id - 1
    if track_id > 0 or k < c.n_decoys:
        return None
    return int(np.random.default_rng(c.seed * 100_000 + k).integers(1, c.n_catalog + 1))


@lru_cache(maxsize=24)
def audio_16k(track_id: int, c: Corpus) -> np.ndarray:
    return synth.render(spec_for(track_id, c))


def to_8k(x: np.ndarray) -> np.ndarray:
    return resample_poly(x, 1, 2).astype(np.float32)


def build_index(c: Corpus, p: Params, cache_root: Path, log=print) -> Index:
    """Índice del catálogo + fondo, guardado en disco para no recalcularlo."""
    folder = cache_root / f"index-{p.algo_version}-{c.tag}"
    if (folder / "tracks.json").exists():
        return Index.load(folder, p)
    index = Index(p)
    for tid in catalog_ids(c):
        h = fingerprint_signal(to_8k(audio_16k(tid, c)), p)
        index.add(TrackInfo(tid, f"Catálogo {tid:02d}", "ATKL sintético", TRACK_SECONDS,
                            len(h.hash), p.algo_version, "synth"), h.hash, h.t_anchor)
        log(f"  indexado {tid}/{c.n_catalog}")
    for k in range(c.n_background):
        spec = synth.make_spec(c.seed * 100_000 + 80_000 + k, TRACK_SECONDS)
        index.add_background(fingerprint_signal(to_8k(synth.render(spec)), p).hash)
    index.save(folder)
    return index
