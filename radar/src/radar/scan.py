"""Punto de entrada del motor: un set (archivo o señal) -> detecciones."""

from collections.abc import Iterable
from pathlib import Path

import numpy as np

from .audio import stream_pcm
from .index import Index
from .matching import variants, window_hits
from .matching_v2 import window_hits_v2
from .params import Params
from .segments import Detection, segment
from .spectrum import stream_peaks


def scan_chunks(chunks: Iterable[np.ndarray], index: Index, p: Params) -> list[Detection]:
    peaks = stream_peaks(chunks, p)
    if p.algo == "v2":
        hits, grid = window_hits_v2(peaks, index, p)
    else:
        grid = variants(p)
        hits = window_hits(peaks, index, p, grid)
    return segment(hits, grid, p, n_tracks=len(index.tracks))


def scan_file(path: str | Path, index: Index, p: Params) -> list[Detection]:
    return scan_chunks(stream_pcm(path, p.sample_rate), index, p)
