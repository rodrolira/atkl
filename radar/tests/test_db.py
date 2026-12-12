"""Worker de punta a punta contra un Postgres LOCAL con las tablas de Sequelize.

Se salta si no está RADAR_TEST_DATABASE_URL. Preparación (ver COMO-FUNCIONA.md §12):
    pnpm --dir server db:radar-tablas     (con DATABASE_URL apuntando a la base local)
    $env:RADAR_TEST_DATABASE_URL = "postgresql://postgres@127.0.0.1:54329/radar_test"

Vacía las tablas radar_*: por eso exige que el host sea localhost.
"""

import os
from urllib.parse import urlparse

import boto3
import numpy as np
import pytest
import soundfile as sf
from moto import mock_aws

from radar import db
from radar.jobs import Runner
from radar.params import CURRENT
from radar.audio import probe_duration
from radar.storage import Storage, audio_key, clip_key, fingerprint_key
from radar.worker import drain
from radar_eval import synth

URL = os.environ.get("RADAR_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(
    urlparse(URL).hostname not in ("localhost", "127.0.0.1"),
    reason="RADAR_TEST_DATABASE_URL no definida o no es local",
)
N_TRACKS = 6


@pytest.fixture()
def conn():
    c = db.connect(URL)
    c.execute("TRUNCATE radar_detections, radar_sets, radar_tracks, radar_djs, radar_jobs RESTART IDENTITY CASCADE")
    yield c
    c.close()


@pytest.fixture()
def store(monkeypatch):
    for k in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        monkeypatch.setenv(k, "testing")
    with mock_aws():
        client = boto3.client("s3", region_name="us-east-1")
        client.create_bucket(Bucket="radar-test")
        yield Storage("radar-test", client)


def _keys(store: Storage) -> set[str]:
    return {o["Key"] for o in store.client.list_objects_v2(Bucket=store.bucket).get("Contents", [])}


def _new_track(conn, store, tmp_path, seed: int) -> int:
    path = tmp_path / f"master{seed}.wav"
    sf.write(path, synth.render(synth.make_spec(seed, 120.0)), synth.SR)
    tid = conn.execute(
        """INSERT INTO radar_tracks (title, artist_credit, master_key, status, created_at, updated_at)
           VALUES (%s, 'ATKL', 'pendiente', 'pending', now(), now()) RETURNING id""", (f"track {seed}",),
    ).fetchone()["id"]
    key = f"masters/{tid}/master.wav"
    store.upload(path, key, "audio/wav")
    conn.execute("UPDATE radar_tracks SET master_key = %s WHERE id = %s", (key, tid))
    return tid


def _new_set(conn, store, tmp_path, audio: np.ndarray | bytes) -> int:
    sid = conn.execute("""INSERT INTO radar_sets (title, status, created_at, updated_at)
                          VALUES ('set de prueba', 'queued', now(), now()) RETURNING id""").fetchone()["id"]
    path = tmp_path / f"set{sid}.wav"
    if isinstance(audio, bytes):
        path.write_bytes(audio)
    else:
        sf.write(path, audio, synth.SR)
    store.upload(path, f"sets/{sid}/set.wav", "audio/wav")
    conn.execute("UPDATE radar_sets SET audio_key = %s WHERE id = %s", (f"sets/{sid}/set.wav", sid))
    return sid


def test_worker_columns_exist_in_the_sequelize_schema(conn):
    for table, cols in db.COLUMNS.items():
        real = {r["column_name"] for r in conn.execute(
            "SELECT column_name FROM information_schema.columns WHERE table_name = %s", (table,))}
        assert cols <= real, f"{table}: faltan {cols - real}"


def test_end_to_end_index_then_scan(conn, store, tmp_path):
    runner = Runner(store, CURRENT, tmp_path / "work")
    ids = [_new_track(conn, store, tmp_path, seed) for seed in range(N_TRACKS)]
    for tid in ids:
        db.enqueue(conn, "index_track", {"track_id": tid})
    assert drain(runner, lambda: db.connect(URL)) == N_TRACKS

    tracks = conn.execute("SELECT * FROM radar_tracks ORDER BY id").fetchall()
    assert {t["status"] for t in tracks} == {"indexed"}
    assert all(t["master_key"] is None and t["algo_version"] == CURRENT.algo_version for t in tracks)
    keys = _keys(store)
    assert not any(k.startswith("masters/") for k in keys)  # D5: el original se borra
    assert {audio_key(i) for i in ids} | {fingerprint_key(CURRENT.algo_version, i) for i in ids} <= keys

    # Un set de 100 s con 60 s del track de semilla 2 desde el segundo 15.
    piece = synth.render(synth.make_spec(2, 120.0))[20 * synth.SR : 80 * synth.SR]
    mix = 0.02 * np.random.default_rng(0).standard_normal(100 * synth.SR)
    mix[15 * synth.SR : 15 * synth.SR + len(piece)] += piece
    sid = _new_set(conn, store, tmp_path, mix.astype(np.float32))
    job = db.enqueue(conn, "scan_set", {"set_id": sid})
    assert drain(runner, lambda: db.connect(URL)) == 1

    dets = conn.execute("SELECT * FROM radar_detections WHERE set_id = %s", (sid,)).fetchall()
    assert [d["track_id"] for d in dets] == [ids[2]]
    assert abs(dets[0]["start_s"] - 15) < 3 and abs(dets[0]["end_s"] - 75) < 3
    assert dets[0]["review_status"] == "pendiente"
    # Cada detección deja su clip de 30 s en el bucket, cortado del set subido.
    assert dets[0]["clip_key"] == clip_key(sid, dets[0]["id"])
    clip = store.download(dets[0]["clip_key"], tmp_path / "clip.mp3")
    assert abs(probe_duration(clip) - 30) < 0.5
    assert conn.execute("SELECT status FROM radar_sets WHERE id = %s", (sid,)).fetchone()["status"] == "done"
    row = conn.execute("SELECT status, progress FROM radar_jobs WHERE id = %s", (job,)).fetchone()
    assert (row["status"], row["progress"]) == ("done", 100)

    # Reescanear no duplica lo que un humano ya confirmó.
    conn.execute("UPDATE radar_detections SET review_status = 'confirmada' WHERE set_id = %s", (sid,))
    db.enqueue(conn, "scan_set", {"set_id": sid})
    drain(runner, lambda: db.connect(URL))
    assert conn.execute("SELECT count(*) AS n FROM radar_detections WHERE set_id = %s",
                        (sid,)).fetchone()["n"] == 1
    assert {k for k in _keys(store) if k.startswith("clips/")} == {dets[0]["clip_key"]}

    # Un set con "borrar el audio después de escanear": quedan detecciones y clips.
    sid2 = _new_set(conn, store, tmp_path, mix.astype(np.float32))
    conn.execute("UPDATE radar_sets SET delete_audio_after_scan = true WHERE id = %s", (sid2,))
    db.enqueue(conn, "scan_set", {"set_id": sid2})
    drain(runner, lambda: db.connect(URL))
    row2 = conn.execute("SELECT * FROM radar_sets WHERE id = %s", (sid2,)).fetchone()
    assert row2["status"] == "done" and row2["audio_key"] is None and row2["audio_deleted_at"] is not None
    assert f"sets/{sid2}/set.wav" not in _keys(store)
    (det2,) = conn.execute("SELECT clip_key FROM radar_detections WHERE set_id = %s", (sid2,)).fetchall()
    assert det2["clip_key"] in _keys(store)


def test_bad_audio_fails_the_job_and_the_set(conn, store, tmp_path):
    runner = Runner(store, CURRENT, tmp_path / "work")
    tid = _new_track(conn, store, tmp_path, 0)
    db.enqueue(conn, "index_track", {"track_id": tid})
    drain(runner, lambda: db.connect(URL))
    sid = _new_set(conn, store, tmp_path, b"<?php echo 'no soy audio'; ?>")
    job = db.enqueue(conn, "scan_set", {"set_id": sid})
    assert drain(runner, lambda: db.connect(URL)) == 0
    row = conn.execute("SELECT status, error FROM radar_jobs WHERE id = %s", (job,)).fetchone()
    assert row["status"] == "failed" and row["error"]
    assert conn.execute("SELECT status FROM radar_sets WHERE id = %s", (sid,)).fetchone()["status"] == "failed"


def test_unknown_payload_fails_without_retry(conn, store, tmp_path):
    job = db.enqueue(conn, "scan_set", {"set_id": "1; DROP TABLE radar_sets"})
    drain(Runner(store, CURRENT, tmp_path / "work"), lambda: db.connect(URL))
    row = conn.execute("SELECT status, attempts FROM radar_jobs WHERE id = %s", (job,)).fetchone()
    assert (row["status"], row["attempts"]) == ("failed", 1)


def test_stale_jobs_are_requeued_until_attempts_run_out(conn):
    conn.execute("""INSERT INTO radar_jobs (type, payload, status, attempts, heartbeat_at, created_at) VALUES
                    ('scan_set', '{}', 'running', 1, now() - interval '10 minutes', now()),
                    ('scan_set', '{}', 'running', 3, now() - interval '10 minutes', now()),
                    ('scan_set', '{}', 'running', 1, now(), now())""")
    assert db.requeue_stale(conn) == 2
    assert [r["status"] for r in conn.execute("SELECT status FROM radar_jobs ORDER BY id")] == \
        ["queued", "failed", "running"]


def test_two_claims_never_take_the_same_job(conn):
    db.enqueue(conn, "scan_set", {"set_id": 1})
    other = db.connect(URL)
    try:
        with conn.transaction():
            first = conn.execute("""SELECT id FROM radar_jobs WHERE status = 'queued'
                                    FOR UPDATE SKIP LOCKED LIMIT 1""").fetchone()
            assert first is not None
            assert db.claim(other) is None  # la fila está tomada: el otro no espera, salta
    finally:
        other.close()

def test_rescan_keeps_reviewed_and_skips_overlapping_duplicates(conn):
    sid = conn.execute("""INSERT INTO radar_sets (title, status, created_at, updated_at)
                          VALUES ('s', 'done', now(), now()) RETURNING id""").fetchone()["id"]
    tid = conn.execute("""INSERT INTO radar_tracks (title, artist_credit, status, created_at, updated_at)
                          VALUES ('t', 'a', 'indexed', now(), now()) RETURNING id""").fetchone()["id"]
    base = {"track_id": tid, "confidence": 0.9, "tempo_ratio": 1.0, "pitch_semitones": 0.0,
            "mode": "vinilo", "n_matches": 100, "algo_version": "v2.1"}
    db.replace_pending_detections(conn, sid, [{**base, "start_s": 10.0, "end_s": 90.0},
                                              {**base, "start_s": 300.0, "end_s": 400.0}])
    conn.execute("UPDATE radar_detections SET clip_key = 'clips/x/' || id || '.mp3'")
    conn.execute("UPDATE radar_detections SET review_status = 'descartada' WHERE start_s = 10")
    # reescaneo: la primera se solapa con la descartada, la segunda sigue pendiente, la tercera es nueva
    n, stale = db.replace_pending_detections(conn, sid, [{**base, "start_s": 0.0, "end_s": 100.0},
                                                  {**base, "start_s": 300.0, "end_s": 400.0},
                                                  {**base, "start_s": 600.0, "end_s": 700.0}])
    rows = conn.execute("SELECT start_s, review_status FROM radar_detections ORDER BY start_s").fetchall()
    assert n == 2
    assert stale == ["clips/x/2.mp3"]  # sólo el de la pendiente reemplazada, no el de la descartada
    assert [(r["start_s"], r["review_status"]) for r in rows] == \
        [(10.0, "descartada"), (300.0, "pendiente"), (600.0, "pendiente")]
