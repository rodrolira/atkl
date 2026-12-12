"""Worker sin base ni bucket: el timbre, el progreso y las detecciones revisadas."""

import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import shutil

import numpy as np
import pytest
import soundfile as sf

from radar.audio import cut_clip, probe_duration
from radar.jobs import CLIP_SECONDS, JobError, _id, checked_key, clip_window, detection_rows, with_progress
from radar.segments import Detection
from radar.worker import make_handler

TOKEN = "t" * 40


@pytest.fixture()
def wake_server():
    bell = threading.Event()
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(TOKEN, bell))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}", bell
    server.shutdown()


def _status(url: str, method: str = "GET", auth: str | None = None) -> int:
    req = urllib.request.Request(url, method=method, data=b"" if method == "POST" else None)
    if auth is not None:
        req.add_header("Authorization", auth)
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def test_wake_requires_the_exact_token(wake_server):
    base, bell = wake_server
    assert _status(base + "/wake", "POST") == 401
    assert _status(base + "/wake", "POST", "Bearer " + "x" * 40) == 401
    assert _status(base + "/wake", "POST", TOKEN) == 401  # sin "Bearer "
    assert not bell.is_set()
    assert _status(base + "/wake", "POST", "Bearer " + TOKEN) == 202
    assert bell.is_set()


def test_health_and_unknown_paths(wake_server):
    base, bell = wake_server
    assert _status(base + "/health") == 200
    assert _status(base + "/wake") == 404  # GET no despierta
    assert _status(base + "/otra", "POST", "Bearer " + TOKEN) == 404
    assert not bell.is_set()


def test_progress_is_reported_in_steps_and_passes_chunks_through():
    seen = []
    chunks = [np.zeros(10)] * 100
    out = list(with_progress(chunks, total=1000, report=seen.append, lo=5, hi=95))
    assert len(out) == 100
    assert seen[0] == 5 and seen[-1] == 95
    assert all(b - a >= 2 for a, b in zip(seen, seen[1:]))
    assert len(seen) <= 46  # ~ (95 - 5) / 2 escrituras, no una por bloque


def test_detection_rows_use_plain_python_types():
    det = Detection(np.int64(1), 0.0, 100.0, 0.9, np.float64(1.02), 0.0, "vinilo", np.int64(300), 10)
    (row,) = detection_rows([det], "v2.1")
    assert type(row["track_id"]) is int and type(row["n_matches"]) is int  # psycopg no conoce numpy
    assert type(row["tempo_ratio"]) is float and row["algo_version"] == "v2.1"


def test_bucket_keys_must_belong_to_the_row():
    assert checked_key("masters/3/a.wav", prefix="masters/3/") == "masters/3/a.wav"
    assert checked_key("audio/3.flac", exact="audio/3.flac") == "audio/3.flac"
    for bad in ("masters/31/a.wav", "audio/7.flac", "fingerprints/v2.1/3.npz", "masters/3/../x", "", None):
        with pytest.raises(JobError):
            checked_key(bad, prefix="masters/3/")
    with pytest.raises(JobError):
        checked_key("audio/7.flac", exact="audio/3.flac")


@pytest.mark.parametrize("value", [None, "3", 0, -1, True, 2.5])
def test_payload_ids_are_validated(value):
    with pytest.raises(JobError):
        _id({"track_id": value}, "track_id")
    assert _id({"track_id": 7}, "track_id") == 7


@pytest.mark.parametrize(("start", "end", "duration", "expected"), [
    (100.0, 400.0, 3600.0, (100.0, 30.0)),   # larga: el clip arranca en el minuto de la ficha
    (100.0, 110.0, 3600.0, (90.0, 30.0)),    # corta: centrado en lo que se detectó
    (2.0, 8.0, 3600.0, (0.0, 30.0)),         # no empieza antes del set
    (3590.0, 3600.0, 3600.0, (3570.0, 30.0)),  # ni termina después
    (5.0, 15.0, 20.0, (0.0, 20.0)),          # set más corto que un clip
])
def test_clip_window_contains_the_detection_and_fits_in_the_set(start, end, duration, expected):
    assert clip_window(start, end, duration) == expected
    assert CLIP_SECONDS == 30


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="sin ffmpeg")
def test_cut_clip_makes_an_mp3_of_the_asked_length(tmp_path):
    src = tmp_path / "set.wav"
    sf.write(src, 0.1 * np.sin(np.arange(60 * 16000) / 16000 * 2 * np.pi * 440).astype(np.float32), 16000)
    clip = cut_clip(src, tmp_path / "clip.mp3", 20.0, 30.0)
    assert clip.read_bytes()[:3] in (b"ID3", b"\xff\xfb", b"\xff\xf3")
    assert abs(probe_duration(clip) - 30.0) < 0.2
