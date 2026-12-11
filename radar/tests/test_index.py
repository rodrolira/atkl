import numpy as np
import pytest

from radar.index import Index, TrackInfo
from radar.params import Params

P = Params()


def make_index(tmp_shared: np.ndarray | None = None) -> Index:
    idx = Index(P)
    rng = np.random.default_rng(0)
    for tid in range(5):
        own = rng.integers(0, 2**24, 1000, dtype=np.uint32)
        hashes = own if tmp_shared is None else np.r_[own, tmp_shared]
        idx.add(TrackInfo(tid, f"t{tid}"), hashes, np.arange(len(hashes), dtype=np.float32))
    return idx


def test_lookup_returns_track_and_time():
    idx = make_index()
    h = idx._parts[3][0][10]
    m = idx.lookup(np.array([h], np.uint32))
    assert 3 in m.track.tolist()
    assert 10.0 in m.t_ref[m.track == 3].tolist()


def test_shared_hashes_go_to_stop_list():
    shared = np.array([7, 8, 9], np.uint32)  # "el mismo kick" en los 5 tracks
    idx = make_index(shared)
    assert set(idx.stop_list().tolist()) >= {7, 8, 9}
    assert len(idx.lookup(shared).query) == 0


def test_background_counts_for_stop_list_but_is_not_indexed():
    idx = make_index()
    h = idx._parts[0][0][:3]
    for _ in range(3):
        idx.add_background(h)
    assert set(h.tolist()) <= set(idx.stop_list().tolist())


def test_save_load_roundtrip(tmp_path):
    idx = make_index()
    idx.add_background(np.array([1, 2, 3], np.uint32))
    idx.save(tmp_path)
    again = Index.load(tmp_path, P)
    q = idx._parts[2][0][:50]
    assert np.array_equal(np.sort(idx.lookup(q).t_ref), np.sort(again.lookup(q).t_ref))
    assert len(again._background) == 1


def test_load_refuses_other_algorithm_version(tmp_path):
    make_index().save(tmp_path)
    with pytest.raises(ValueError, match="reindexar"):
        Index.load(tmp_path, Params(algo_version="v9"))
