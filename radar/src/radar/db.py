"""Acceso a Postgres del worker: SQL directo sobre las tablas `radar_*`.

El esquema lo define Sequelize (server/src/models/radar.model.js). Todo lo que
este archivo lee o escribe está en COLUMNS, y tests/test_db.py lo compara con
la base real: si alguien renombra una columna en el server, falla el test y no
el worker en producción.

Conexión: RADAR_DATABASE_URL, con un rol propio que sólo ve `radar_*`
(radar/sql/rol-worker.sql). Una conexión por "ronda" de trabajo: el worker
inactivo no tiene conexiones abiertas y Neon puede suspenderse.
"""

import os
from dataclasses import dataclass
from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Json

STALE_MINUTES = 5
ERROR_MAX_CHARS = 500
REVIEWED_OVERLAP = 0.5  # el mismo criterio de acierto que el banco de pruebas

COLUMNS = {
    "radar_jobs": {"id", "type", "payload", "status", "progress", "attempts", "max_attempts",
                   "error", "created_at", "started_at", "heartbeat_at", "finished_at"},
    "radar_tracks": {"id", "title", "artist_credit", "master_key", "audio_key", "status", "error",
                     "n_hashes", "algo_version", "duration_s", "updated_at"},
    "radar_sets": {"id", "audio_key", "status", "error", "duration_s", "updated_at",
                   "delete_audio_after_scan", "audio_deleted_at"},
    "radar_detections": {"id", "set_id", "track_id", "start_s", "end_s", "confidence", "tempo_ratio",
                         "pitch_semitones", "mode", "n_matches", "algo_version", "review_status",
                         "clip_key", "created_at", "updated_at"},
}


@dataclass(frozen=True)
class Job:
    id: int
    type: str
    payload: dict[str, Any]
    attempts: int


def connect(url: str | None = None) -> psycopg.Connection:
    url = url or os.environ.get("RADAR_DATABASE_URL")
    if not url:
        raise RuntimeError("Falta RADAR_DATABASE_URL")
    # autocommit: cada `with conn.transaction()` es una transacción real. Sin
    # esto, el primer SELECT abre una implícita y las escrituras quedan como
    # savepoints sin confirmar hasta cerrar la conexión.
    # keepalives: un paso largo sin consultas (bajar un set grande) no deja
    # que un NAT o el proxy de Neon corte la conexión en silencio.
    return psycopg.connect(url, row_factory=dict_row, connect_timeout=15, autocommit=True,
                           keepalives=1, keepalives_idle=30, keepalives_interval=10, keepalives_count=3)


def _short(error: str) -> str:
    return error[:ERROR_MAX_CHARS]


# --- Cola -------------------------------------------------------------------
def requeue_stale(conn: psycopg.Connection, minutes: int = STALE_MINUTES) -> int:
    """Jobs de un worker que murió: vuelven a la cola o, sin intentos, fallan.

    Al arrancar se llama con minutes=0: con un solo worker, todo lo `running`
    es del contenedor anterior (un redeploy lo mata con SIGKILL a mitad).
    """
    with conn.transaction():
        cur = conn.execute(
            """UPDATE radar_jobs SET
                 status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
                 error = CASE WHEN attempts >= max_attempts
                              THEN 'El worker se detuvo a mitad del trabajo varias veces' END,
                 finished_at = CASE WHEN attempts >= max_attempts THEN now() END
               WHERE status = 'running' AND heartbeat_at <= now() - make_interval(mins => %s)""",
            (minutes,),
        )
        return cur.rowcount


def claim(conn: psycopg.Connection) -> Job | None:
    """El job en cola más viejo, marcado `running`. SKIP LOCKED: dos workers no toman el mismo."""
    with conn.transaction():
        row = conn.execute(
            """SELECT id, type, payload, attempts FROM radar_jobs
               WHERE status = 'queued' ORDER BY created_at, id
               FOR UPDATE SKIP LOCKED LIMIT 1"""
        ).fetchone()
        if row is None:
            return None
        conn.execute(
            """UPDATE radar_jobs SET status = 'running', attempts = attempts + 1, progress = 0,
                 error = NULL, started_at = now(), heartbeat_at = now() WHERE id = %s""",
            (row["id"],),
        )
    return Job(row["id"], row["type"], row["payload"] or {}, row["attempts"] + 1)


def progress(conn: psycopg.Connection, job_id: int, pct: int) -> None:
    """También es el latido: un job sin latido por 5 min se da por muerto."""
    with conn.transaction():
        conn.execute("UPDATE radar_jobs SET progress = %s, heartbeat_at = now() WHERE id = %s",
                     (max(0, min(100, pct)), job_id))


def finish(conn: psycopg.Connection, job_id: int) -> None:
    with conn.transaction():
        conn.execute("""UPDATE radar_jobs SET status = 'done', progress = 100,
                        finished_at = now() WHERE id = %s""", (job_id,))


def fail(conn: psycopg.Connection, job_id: int, error: str) -> None:
    """Un error del job (audio inválido, track inexistente) no se reintenta: daría lo mismo."""
    with conn.transaction():
        conn.execute("""UPDATE radar_jobs SET status = 'failed', error = %s,
                        finished_at = now() WHERE id = %s""", (_short(error), job_id))


def enqueue(conn: psycopg.Connection, job_type: str, payload: dict[str, Any]) -> int:
    """Lo usa la CLI y los tests; en producción encola Express."""
    with conn.transaction():
        return conn.execute("INSERT INTO radar_jobs (type, payload, created_at) VALUES (%s, %s, now()) RETURNING id",
                            (job_type, Json(payload))).fetchone()["id"]


# --- Tracks -----------------------------------------------------------------
def get_track(conn: psycopg.Connection, track_id: int) -> dict | None:
    return conn.execute("SELECT * FROM radar_tracks WHERE id = %s", (track_id,)).fetchone()


def set_track_status(conn: psycopg.Connection, track_id: int, status: str, error: str | None = None) -> None:
    with conn.transaction():
        conn.execute("UPDATE radar_tracks SET status = %s, error = %s, updated_at = now() WHERE id = %s",
                     (status, None if error is None else _short(error), track_id))


def track_indexed(conn: psycopg.Connection, track_id: int, *, audio_key: str, n_hashes: int,
                  algo_version: str, duration_s: float) -> None:
    with conn.transaction():
        conn.execute(
            """UPDATE radar_tracks SET status = 'indexed', error = NULL, audio_key = %s, master_key = NULL,
                 n_hashes = %s, algo_version = %s, duration_s = %s, updated_at = now() WHERE id = %s""",
            (audio_key, n_hashes, algo_version, duration_s, track_id),
        )


def indexed_tracks(conn: psycopg.Connection, algo_version: str) -> list[dict]:
    return conn.execute(
        """SELECT id, title, artist_credit, duration_s, n_hashes, updated_at FROM radar_tracks
           WHERE status = 'indexed' AND algo_version = %s ORDER BY id""",
        (algo_version,),
    ).fetchall()


def tracks_with_audio(conn: psycopg.Connection) -> list[dict]:
    return conn.execute("SELECT id, audio_key FROM radar_tracks WHERE audio_key IS NOT NULL ORDER BY id").fetchall()


def set_algo_version(conn: psycopg.Connection, n_hashes: dict[int, int], algo_version: str) -> None:
    """Al final de un reindex: todos los tracks pasan juntos a la versión nueva."""
    with conn.transaction():
        for track_id, n in n_hashes.items():
            conn.execute("""UPDATE radar_tracks SET algo_version = %s, n_hashes = %s, status = 'indexed',
                            updated_at = now() WHERE id = %s""", (algo_version, n, track_id))


# --- Sets y detecciones -----------------------------------------------------
def get_set(conn: psycopg.Connection, set_id: int) -> dict | None:
    return conn.execute("SELECT * FROM radar_sets WHERE id = %s", (set_id,)).fetchone()


def set_set_status(conn: psycopg.Connection, set_id: int, status: str, *, error: str | None = None,
                   duration_s: float | None = None) -> None:
    with conn.transaction():
        conn.execute(
            """UPDATE radar_sets SET status = %s, error = %s, duration_s = COALESCE(%s, duration_s),
                 updated_at = now() WHERE id = %s""",
            (status, None if error is None else _short(error), duration_s, set_id),
        )


def replace_pending_detections(conn: psycopg.Connection, set_id: int,
                               rows: list[dict]) -> tuple[int, list[str]]:
    """Reescanear reemplaza las pendientes; las ya revisadas por un humano no se tocan.

    Una detección nueva que se solapa (≥ la mitad del más corto) con una ya
    confirmada o descartada del mismo track no se inserta: el filtro va en el
    mismo INSERT, así que una revisión que llega mientras tanto no se duplica.
    Devuelve cuántas filas se insertaron y los clips de las pendientes borradas
    (salen del mismo DELETE: el clip de una que se confirmó mientras tanto no
    está en la lista y no se borra).
    """
    inserted = 0
    with conn.transaction():
        stale = [r["clip_key"] for r in conn.execute(
            "DELETE FROM radar_detections WHERE set_id = %s AND review_status = 'pendiente' RETURNING clip_key",
            (set_id,)) if r["clip_key"]]
        for r in rows:
            inserted += conn.execute(
                """INSERT INTO radar_detections (set_id, track_id, start_s, end_s, confidence, tempo_ratio,
                     pitch_semitones, mode, n_matches, algo_version, review_status, created_at, updated_at)
                   SELECT %(set_id)s, %(track_id)s, %(start_s)s, %(end_s)s, %(confidence)s, %(tempo_ratio)s,
                     %(pitch_semitones)s, %(mode)s, %(n_matches)s, %(algo_version)s, 'pendiente', now(), now()
                   WHERE NOT EXISTS (
                     SELECT 1 FROM radar_detections d
                     WHERE d.set_id = %(set_id)s AND d.track_id = %(track_id)s AND d.review_status <> 'pendiente'
                       AND LEAST(d.end_s, %(end_s)s) - GREATEST(d.start_s, %(start_s)s)
                           >= %(overlap)s * LEAST(d.end_s - d.start_s, %(end_s)s - %(start_s)s))""",
                {**r, "set_id": set_id, "overlap": REVIEWED_OVERLAP},
            ).rowcount
    return inserted, stale


def clipless_detections(conn: psycopg.Connection, set_id: int) -> list[dict]:
    return conn.execute("""SELECT id, start_s, end_s FROM radar_detections
                           WHERE set_id = %s AND clip_key IS NULL ORDER BY start_s""", (set_id,)).fetchall()


def set_clip_key(conn: psycopg.Connection, detection_id: int, key: str) -> None:
    with conn.transaction():
        conn.execute("UPDATE radar_detections SET clip_key = %s, updated_at = now() WHERE id = %s",
                     (key, detection_id))


def set_audio_deleted(conn: psycopg.Connection, set_id: int) -> None:
    with conn.transaction():
        conn.execute("""UPDATE radar_sets SET audio_key = NULL, audio_deleted_at = now(), updated_at = now()
                        WHERE id = %s""", (set_id,))
