import numpy as np

from radar.matching import Variant, WindowHits
from radar.params import Params
from radar.segments import noise_floor, segment

P = Params()
GRID = [Variant(1.0, 0.0, "vinilo"), Variant(1.04, -2.04, "vinilo")]
WF = P.window_seconds * P.frames_per_second  # cuadros por ventana


def hits(rows):
    """rows: (ventana, track, puntaje, variante)."""
    w, tr, sc, vi = (np.array(c) for c in zip(*rows))
    return WindowHits(w, tr, sc, vi, w * WF + 1.0, (w + 1) * WF - 1.0, np.zeros_like(w))


def test_two_overlapping_tracks_give_two_segments():
    rows = [(w, 1, 80, 0) for w in range(0, 10)] + [(w, 2, 60, 1) for w in range(7, 16)]
    dets = segment(hits(rows), GRID, P, n_tracks=2)
    assert [d.track_id for d in dets] == [1, 2]
    a, b = dets
    assert a.end_s > b.start_s  # se solapan: la transición
    assert b.tempo_ratio == 1.04 and abs(b.pitch_semitones - 0.68) < 0.01


def test_isolated_window_is_not_a_detection():
    dets = segment(hits([(5, 1, 200, 0), (6, 1, 3, 0)]), GRID, P, n_tracks=1)
    assert dets == []


def test_small_gap_is_bridged_big_gap_splits():
    rows = [(w, 1, 50, 0) for w in (0, 1, 2, 4, 5, 6)]  # hueco de 1 ventana
    assert len(segment(hits(rows), GRID, P, n_tracks=1)) == 1
    rows = [(w, 1, 50, 0) for w in (0, 1, 2, 10, 11, 12)]  # hueco de 7
    assert len(segment(hits(rows), GRID, P, n_tracks=1)) == 2


def test_weak_edges_extend_a_segment_but_never_create_one():
    weak = P.extend_min_score + 2  # bajo el umbral fuerte, sobre el de extensión
    rows = [(1, 1, weak, 0), (2, 1, weak, 0)] + [(w, 1, 80, 0) for w in range(3, 7)]
    det = segment(hits(rows), GRID, P, n_tracks=1)[0]
    assert det.start_s < P.frame_to_seconds(2 * WF)  # arrancó en la ventana 1
    only_weak = [(w, 1, weak, 0) for w in range(0, 8)]
    assert segment(hits(only_weak), GRID, P, n_tracks=1) == []


def test_noise_floor_uses_whole_catalog():
    # 10 tracks con 20 puntos de ruido en la ventana 0 y uno con 200.
    rows = [(0, t, 20, 0) for t in range(10)] + [(0, 10, 200, 0)]
    floor = noise_floor(hits(rows), n_tracks=11)
    assert np.all(floor == 20)


def test_steady_noise_across_catalog_is_rejected():
    # Todos los tracks con 20 por ventana: nada sobresale del piso.
    rows = [(w, t, 20, 0) for w in range(8) for t in range(10)]
    assert segment(hits(rows), GRID, P, n_tracks=10) == []


def test_timestamps_come_from_matches_not_window_edges():
    h = hits([(w, 1, 80, 0) for w in range(3, 8)])
    first = np.array(h.t_first, float)
    first[0] = 3 * WF + 120  # la primera coincidencia llega a mitad de ventana
    h = h._replace(t_first=first)
    det = segment(h, GRID, P, n_tracks=1)[0]
    assert abs(det.start_s - P.frame_to_seconds(3 * WF + 120)) < 0.01
