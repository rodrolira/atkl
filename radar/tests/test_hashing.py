import numpy as np

from radar.hashing import pack, pair_hashes, unpack
from radar.params import Params

P = Params()


def constellation(n: int = 400, seed: int = 0):
    rng = np.random.default_rng(seed)
    t = np.sort(rng.uniform(0, 600, n))
    f = rng.uniform(10, 150, n)
    return t, f


def test_pack_unpack_roundtrip():
    f1 = np.array([0, 17, 255])
    df = np.array([-36, 0, 36])
    dt = np.array([2, 20, 40])
    h = pack(f1, df, dt)
    assert h.dtype == np.uint32 and h.max() < 2**24
    for a, b in zip(unpack(h), (f1, df, dt)):
        assert np.array_equal(a, b)


def test_hashes_do_not_depend_on_absolute_time():
    t, f = constellation()
    a = pair_hashes(t, f, P)
    b = pair_hashes(t + 1234.0, f, P)
    assert np.array_equal(a.hash, b.hash)
    assert np.allclose(b.t_anchor - a.t_anchor, 1234.0)


def test_fanout_limits_pairs_per_anchor():
    t, f = constellation()
    h = pair_hashes(t, f, P)
    _, per_anchor = np.unique(h.t_anchor, return_counts=True)
    assert per_anchor.max() <= P.fanout


def test_time_scale_undoes_tempo_change():
    t, f = constellation()
    ref = pair_hashes(t, f, P)
    played_faster = t / 1.05  # el DJ subió el tempo un 5 %
    q = pair_hashes(played_faster, f, P, time_scale=1.05)
    assert np.array_equal(q.hash, ref.hash)
    assert np.allclose(q.t_source * 1.05, q.t_anchor)


def test_band_shift_undoes_pitch_change():
    t, f = constellation()
    ref = pair_hashes(t, f, P)
    q = pair_hashes(t, f + 3, P, band_shift=-3)  # un semitono arriba
    assert np.array_equal(q.hash, ref.hash)


def test_without_correction_tempo_change_breaks_hashes():
    t, f = constellation()
    ref = set(pair_hashes(t, f, P).hash.tolist())
    q = pair_hashes(t / 1.08, f, P).hash
    assert np.isin(q, list(ref)).mean() < 0.5
