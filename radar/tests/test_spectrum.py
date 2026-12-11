import numpy as np

from radar.params import Params
from radar.spectrum import band_centers, log_filterbank, n_bands, peaks_from_signal, stream_peaks

P = Params()
SR = P.sample_rate


def tone(freq: float, seconds: float, amp: float = 0.5) -> np.ndarray:
    t = np.arange(int(seconds * SR)) / SR
    return (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def expected_band(freq: float) -> float:
    return P.bands_per_octave * np.log2(freq / P.f_min)


def test_filterbank_rows_cover_every_band():
    fb = log_filterbank(P)
    assert fb.shape == (n_bands(P), P.n_fft // 2 + 1)
    assert np.allclose(fb.sum(axis=1), 1.0)
    assert band_centers(P)[-1] <= P.f_max


def smooth_pulses(seconds: float) -> np.ndarray:
    """Envolvente de pulsos suaves (sin²) de 0,5 s.

    Un seno continuo no tiene picos: la media móvil por banda lo aplana. Y si
    se pulsa con una compuerta cuadrada, cada corte es un click de banda
    ancha que genera picos en todas las bandas. Con pulsos suaves solo queda
    la banda del seno.
    """
    t = np.arange(int(seconds * SR)) / SR
    return (np.sin(np.pi * t / 0.5) ** 2).astype(np.float32)


def strongest_band(freq: float) -> float:
    pk = peaks_from_signal(tone(freq, 8.0) * smooth_pulses(8.0), P)
    assert len(pk.f) > 0
    return float(np.median(pk.f[pk.strength >= np.quantile(pk.strength, 0.5)]))


def test_pulsed_sine_peaks_land_in_its_band():
    assert abs(strongest_band(1000) - expected_band(1000)) < 1.0


def test_two_octaves_apart_are_72_bands_apart():
    for f in (400, 1600):
        assert abs(strongest_band(f) - expected_band(f)) < 1.0
    assert round(expected_band(1600) - expected_band(400)) == 72


def test_click_train_gives_peaks_at_click_times():
    x = np.zeros(int(6 * SR), np.float32)
    rng = np.random.default_rng(0)
    clicks = np.arange(0.5, 5.5, 0.5)
    for c in clicks:
        i = int(c * SR)
        burst = rng.standard_normal(200).astype(np.float32) * np.hanning(200).astype(np.float32)
        x[i : i + 200] += burst
    pk = peaks_from_signal(x, P)
    peak_seconds = P.frame_to_seconds(pk.t)
    for c in clicks:
        assert np.min(np.abs(peak_seconds - c)) < 0.1


def test_silence_has_no_peaks():
    assert len(peaks_from_signal(np.zeros(SR * 3, np.float32), P).t) == 0


def test_streaming_matches_whole_signal():
    rng = np.random.default_rng(1)
    t = np.arange(int(70 * SR)) / SR
    # chirp + ruido: material sin periodicidad, picos por todo el plano
    x = (0.4 * np.sin(2 * np.pi * (200 * t + 15 * t**2)) + 0.1 * rng.standard_normal(len(t)))
    x = x.astype(np.float32)
    whole = stream_peaks([x], P)
    cuts = np.sort(rng.integers(1, len(x), 12))
    chunked = stream_peaks(np.split(x, cuts), P)
    assert len(whole.t) == len(chunked.t)
    assert np.allclose(whole.t, chunked.t) and np.allclose(whole.f, chunked.f)


def test_density_cap():
    rng = np.random.default_rng(2)
    x = rng.standard_normal(10 * SR).astype(np.float32)
    pk = peaks_from_signal(x, P)
    per_second = np.bincount((pk.t / P.frames_per_second).astype(int))
    assert per_second.max() <= P.peaks_per_second
