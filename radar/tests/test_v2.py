"""v2: hashes de tríos invariantes a tempo y tono."""

import numpy as np
import pytest
from scipy.signal import resample_poly

from radar.hashing import triplet_hashes, unpack_extra
from radar.index import Index, TrackInfo, fingerprint_signal
from radar.matching_v2 import classify
from radar.params import V2
from radar.scan import scan_chunks
from radar_eval import synth


def track_8k(seed: int, seconds: float = 120.0) -> np.ndarray:
    return resample_poly(synth.render(synth.make_spec(seed, seconds)), 1, 2).astype(np.float32)


def embed(x: np.ndarray, at_s: float, total_s: float) -> np.ndarray:
    out = 0.02 * np.random.default_rng(0).standard_normal(int(total_s * 8000))
    out[int(at_s * 8000) : int(at_s * 8000) + len(x)] += x
    return out.astype(np.float32)


def random_peaks(n: int = 400, seed: int = 0):
    rng = np.random.default_rng(seed)
    return np.sort(rng.uniform(0, 600, n)), rng.integers(40, 120, n).astype(float)


def test_triplets_survive_tempo_and_pitch():
    t, f = random_peaks()
    base = set(triplet_hashes(t, f, V2).hash.tolist())  # lo que guarda el índice
    # tempo +7 % (tiempos /1,07) y +5 bandas: la consulta con multi-probe
    # tiene que preguntar por casi todos los hashes del índice
    moved = set(triplet_hashes(t / 1.07, f + 5, V2, probe=True).hash.tolist())
    assert len(base & moved) / len(base) > 0.7
    # sin multi-probe se pierden los que cruzaron un tramo
    plain = set(triplet_hashes(t / 1.07, f + 5, V2).hash.tolist())
    assert len(base & plain) < len(base & moved)


def test_extra_measures_tempo_and_shift():
    t, f = random_peaks()
    a, b = triplet_hashes(t, f, V2), triplet_hashes(t / 1.07, f + 5, V2)
    common = np.intersect1d(a.hash, b.hash)
    assert len(common)
    # la misma terna en las dos versiones: Δt13 escala por 1,07 y la banda sube 5
    i = np.flatnonzero(a.hash == common[0])[0]
    j = np.flatnonzero(b.hash == a.hash[i])
    f1, d1 = unpack_extra(a.extra[i : i + 1])
    f2, d2 = unpack_extra(b.extra[j])
    assert np.any((np.abs(d1[0] / d2 - 1.07) < 0.02) & (f2 - f1[0] == 5))


def test_classify_modes():
    assert classify(1.05, -36 * np.log2(1.05), V2).mode == "vinilo"
    assert classify(1.05, 0.0, V2).mode == "keylock"
    assert classify(1.0, 6.0, V2).mode == "pitch"


@pytest.fixture(scope="module")
def index() -> Index:
    idx = Index(V2)
    for seed in range(6):
        h = fingerprint_signal(track_8k(seed), V2)
        idx.add(TrackInfo(seed, f"track {seed}"), h.hash, h.t_anchor, h.extra)
    return idx


def test_finds_track_at_its_position(index):
    piece = track_8k(2)[20 * 8000 : 80 * 8000]
    dets = scan_chunks([embed(piece, at_s=15, total_s=100)], index, V2)
    assert [d.track_id for d in dets] == [2]
    assert abs(dets[0].start_s - 15) < 3 and abs(dets[0].end_s - 75) < 3
    assert abs(dets[0].tempo_ratio - 1.0) < 0.01


def test_vinyl_beyond_v1_grid(index):
    # +15 %: fuera de la grilla de v1 (±10 %)
    piece = track_8k(4)[10 * 8000 : 100 * 8000]
    faster = resample_poly(piece, 100, 115).astype(np.float32)
    dets = scan_chunks([embed(faster, at_s=10, total_s=100)], index, V2)
    assert [d.track_id for d in dets] == [4]
    assert abs(dets[0].tempo_ratio - 1.15) < 0.02
    assert dets[0].mode == "vinilo"


def test_unknown_track_is_not_detected(index):
    stranger = track_8k(1234)[: 90 * 8000]
    assert scan_chunks([embed(stranger, at_s=5, total_s=100)], index, V2) == []
