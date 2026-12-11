"""Alineamiento y escaneo de punta a punta con tracks sintéticos cortos."""

import numpy as np
import pytest
from scipy.signal import resample_poly

from radar.index import Index, TrackInfo, fingerprint_signal
from radar.matching import variants
from radar.params import Params
from radar.scan import scan_chunks
from radar_eval import synth

P = Params()


def track_8k(seed: int, seconds: float = 120.0) -> np.ndarray:
    return resample_poly(synth.render(synth.make_spec(seed, seconds)), 1, 2).astype(np.float32)


@pytest.fixture(scope="module")
def index() -> Index:
    idx = Index(P)
    for seed in range(6):
        h = fingerprint_signal(track_8k(seed), P)
        idx.add(TrackInfo(seed, f"track {seed}"), h.hash, h.t_anchor)
    return idx


def embed(x: np.ndarray, at_s: float, total_s: float, seed: int = 0) -> np.ndarray:
    out = 0.02 * np.random.default_rng(seed).standard_normal(int(total_s * 8000))
    i = int(at_s * 8000)
    out[i : i + len(x)] += x
    return out.astype(np.float32)


def test_grid_covers_tempo_and_pitch():
    grid = variants(P)
    vinyl = [v for v in grid if v.mode == "vinilo"]
    assert min(v.time_scale for v in vinyl) == 0.90 and max(v.time_scale for v in vinyl) == 1.10
    assert {v.pitch_semitones for v in grid if v.mode == "pitch"} >= {-2.0, 2.0}


def test_finds_track_and_its_position(index):
    piece = track_8k(2)[20 * 8000 : 80 * 8000]  # del segundo 20 al 80 del track
    dets = scan_chunks([embed(piece, at_s=15, total_s=100)], index, P)
    assert [d.track_id for d in dets] == [2]
    assert abs(dets[0].start_s - 15) < 3 and abs(dets[0].end_s - 75) < 3
    assert dets[0].tempo_ratio == 1.0


def test_vinyl_speedup_is_found_with_its_ratio(index):
    piece = track_8k(4)[10 * 8000 : 90 * 8000]
    faster = resample_poly(piece, 100, 104).astype(np.float32)  # +4 %, tono incluido
    dets = scan_chunks([embed(faster, at_s=10, total_s=100)], index, P)
    assert [d.track_id for d in dets] == [4]
    assert abs(dets[0].tempo_ratio - 1.04) < 0.011
    assert abs(dets[0].pitch_semitones - 12 * np.log2(1.04)) < 0.2


def test_unknown_track_is_not_detected(index):
    stranger = track_8k(1234)[: 90 * 8000]
    assert scan_chunks([embed(stranger, at_s=5, total_s=100)], index, P) == []
