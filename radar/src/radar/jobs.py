"""Los trabajos del worker: indexar un track, escanear un set, reindexar todo.

Cada trabajo baja lo que necesita del bucket a una carpeta temporal, valida el
audio real con ffprobe (la extensión y el Content-Type no prueban nada) y
escribe el resultado en Postgres. Un error de datos (track inexistente, audio
corrupto) es un `JobError`: se reporta en el panel tal cual y no se reintenta.
"""

import logging
import tempfile
from collections.abc import Callable, Iterable, Iterator
from pathlib import Path

import numpy as np
import psycopg

from . import db
from .audio import cut_clip, load_pcm, probe_duration, stream_pcm, to_mono_flac
from .index import Index, TrackInfo, fingerprint_signal, save_track_npz
from .params import Params
from .scan import scan_chunks
from .segments import Detection
from .storage import Storage, audio_key, background_key, clip_key, fingerprint_key

log = logging.getLogger("radar.jobs")

MAX_TRACK_SECONDS = 30 * 60
MAX_SET_SECONDS = 6 * 3600
PROGRESS_STEP = 2  # % entre escrituras de progreso: ~50 UPDATE por set
HEARTBEAT_EVERY_TRACKS = 10  # al cargar el índice
CLIP_SECONDS = 30  # evidencia para prensa

Report = Callable[[int], None]


class JobError(RuntimeError):
    """Error de datos, con un mensaje apto para mostrar en el panel."""


def _id(payload: dict, field: str) -> int:
    value = payload.get(field)
    if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
        raise JobError(f"payload.{field} debe ser un entero positivo")
    return value


def with_progress(chunks: Iterable[np.ndarray], total: float, report: Report,
                  lo: int = 0, hi: int = 100) -> Iterator[np.ndarray]:
    """Deja pasar los bloques de audio y reporta cuánto va (de `lo` a `hi` %)."""
    done, last = 0, lo - PROGRESS_STEP
    for chunk in chunks:
        done += len(chunk)
        pct = lo + int((hi - lo) * min(1.0, done / max(total, 1.0)))
        if pct >= last + PROGRESS_STEP:
            report(pct)
            last = pct
        yield chunk


def checked_key(key: str | None, *, prefix: str = "", exact: str = "") -> str:
    """Una clave del bucket leída de la base, sólo si es la que corresponde a esa fila.

    El worker borra y procesa lo que dice la fila: si un bug o un admin
    comprometido escribiera otra clave (`audio/7.flac`, `fingerprints/...`),
    sin esta comprobación el worker la borraría.
    """
    if not key or (exact and key != exact) or (prefix and not key.startswith(prefix)) or ".." in key:
        raise JobError(f"Clave del bucket inesperada para esta fila: {key!r}")
    return key


def detection_rows(dets: list[Detection], algo_version: str) -> list[dict]:
    """Detecciones del motor como filas (tipos de Python: psycopg no conoce numpy)."""
    return [{
        "track_id": int(d.track_id), "start_s": float(d.start_s), "end_s": float(d.end_s),
        "confidence": float(d.confidence), "tempo_ratio": float(d.tempo_ratio),
        "pitch_semitones": float(d.pitch_semitones), "mode": d.mode,
        "n_matches": int(d.n_matches), "algo_version": algo_version,
    } for d in dets]


def clip_window(start_s: float, end_s: float, duration: float,
                length: float = CLIP_SECONDS) -> tuple[float, float]:
    """Desde dónde y cuánto cortar el clip de una detección.

    Una detección larga se corta desde su inicio: el clip empieza en el minuto
    que dice la ficha. Una más corta que el clip queda centrada. Nunca se sale
    del set.
    """
    length = min(length, duration)
    center = start_s + min(length, end_s - start_s) / 2
    return min(max(center - length / 2, 0.0), duration - length), length


class Runner:
    """Ejecuta jobs. Mantiene el índice en RAM entre jobs mientras el catálogo no cambie."""

    def __init__(self, store: Storage, p: Params, workdir: Path) -> None:
        self.store, self.p, self.workdir = store, p, Path(workdir)
        self.workdir.mkdir(parents=True, exist_ok=True)
        self._index: Index | None = None
        self._stamp: tuple = ()

    def run(self, conn: psycopg.Connection, job: db.Job) -> None:
        handlers = {"index_track": self.index_track, "scan_set": self.scan_set, "reindex_all": self.reindex_all}
        handler = handlers.get(job.type)
        if handler is None:
            raise JobError(f"Tipo de job desconocido: {job.type}")
        handler(conn, job, lambda pct: db.progress(conn, job.id, pct))

    # --- index_track -----------------------------------------------------
    def index_track(self, conn: psycopg.Connection, job: db.Job, report: Report) -> None:
        track_id = _id(job.payload, "track_id")
        track = db.get_track(conn, track_id)
        if track is None:
            raise JobError(f"No existe el track {track_id}")
        try:
            if track["master_key"]:
                source = checked_key(track["master_key"], prefix=f"masters/{track_id}/")
            elif track["audio_key"]:
                source = checked_key(track["audio_key"], exact=audio_key(track_id))
            else:
                raise JobError("El track no tiene audio subido")
            db.set_track_status(conn, track_id, "indexing")
            with tempfile.TemporaryDirectory(dir=self.workdir) as tmp:
                local = self.store.download(source, Path(tmp) / "original")
                duration = probe_duration(local)
                if not 0 < duration <= MAX_TRACK_SECONDS:
                    raise JobError(f"Duración fuera de rango para un track: {duration:.0f} s")
                report(20)
                flac = local
                if track["master_key"]:  # D5: Radar guarda sólo la copia mono, no el master
                    flac = to_mono_flac(local, Path(tmp) / "audio.flac")
                    self.store.upload(flac, audio_key(track_id), "audio/flac")
                report(50)
                n_hashes = self._fingerprint_and_upload(flac, track_id, Path(tmp))
            db.track_indexed(conn, track_id, audio_key=audio_key(track_id) if track["master_key"] else source,
                             n_hashes=n_hashes, algo_version=self.p.algo_version, duration_s=duration)
        except Exception as e:
            db.set_track_status(conn, track_id, "failed", str(e))
            raise
        if track["master_key"]:  # recién ahora: la copia y la fila ya están confirmadas
            try:
                self.store.delete(source)
            except Exception:  # el track ya está indexado: no fallar el job por esto
                log.exception("No pude borrar el master %s: borrarlo a mano del bucket", source)
        log.info("track %s indexado: %s hashes", track_id, n_hashes)

    def _fingerprint_and_upload(self, audio: Path, track_id: int, tmp: Path) -> int:
        hashes = fingerprint_signal(load_pcm(audio, self.p.sample_rate), self.p)
        npz = tmp / f"{track_id}.npz"
        save_track_npz(npz, hashes)
        self.store.upload(npz, fingerprint_key(self.p.algo_version, track_id))
        return len(hashes.hash)

    # --- scan_set ----------------------------------------------------------
    def scan_set(self, conn: psycopg.Connection, job: db.Job, report: Report) -> None:
        set_id = _id(job.payload, "set_id")
        row = db.get_set(conn, set_id)
        if row is None:
            raise JobError(f"No existe el set {set_id}")
        try:  # todo lo que falle desde acá deja el set en `failed` con su motivo
            if not row["audio_key"]:
                raise JobError("El audio de este set ya se borró: no se puede volver a escanear")
            key = checked_key(row["audio_key"], prefix=f"sets/{set_id}/")
            index = self.load_index(conn, report)
            db.set_set_status(conn, set_id, "scanning")
            with tempfile.TemporaryDirectory(dir=self.workdir) as tmp:
                # ponytail: la bajada no manda latido; un set de 2 GB desde R2 tarda
                # menos de un minuto. Si el enlace es lento, latido con Callback de boto3.
                local = self.store.download(key, Path(tmp) / "set")
                duration = probe_duration(local)
                if not 0 < duration <= MAX_SET_SECONDS:
                    raise JobError(f"Duración fuera de rango para un set: {duration:.0f} s")
                report(5)
                chunks = with_progress(stream_pcm(local, self.p.sample_rate),
                                       duration * self.p.sample_rate, report, lo=5, hi=95)
                dets = scan_chunks(chunks, index, self.p)
                inserted, stale_clips = db.replace_pending_detections(
                    conn, set_id, detection_rows(dets, self.p.algo_version))
                # También las revisadas que no tengan clip (las de antes de la Fase 5).
                self._cut_clips(conn, set_id, local, duration, Path(tmp))
            db.set_set_status(conn, set_id, "done", duration_s=duration)
        except Exception as e:
            db.set_set_status(conn, set_id, "failed", error=str(e))
            raise
        for stale in stale_clips:  # clips de pendientes que el reescaneo reemplazó
            self._delete_quietly(stale)
        if row["delete_audio_after_scan"]:  # recién ahora: cada detección ya tiene su clip
            self._delete_quietly(key)
            db.set_audio_deleted(conn, set_id)
        log.info("set %s escaneado: %s detecciones nuevas", set_id, inserted)

    def _cut_clips(self, conn: psycopg.Connection, set_id: int, audio: Path, duration: float, tmp: Path) -> None:
        for d in db.clipless_detections(conn, set_id):
            start, length = clip_window(d["start_s"], d["end_s"], duration)
            mp3 = cut_clip(audio, tmp / f"clip-{d['id']}.mp3", start, length)
            key = clip_key(set_id, d["id"])
            self.store.upload(mp3, key, "audio/mpeg")
            db.set_clip_key(conn, d["id"], key)

    def _delete_quietly(self, key: str) -> None:
        try:
            self.store.delete(key)
        except Exception:  # el resultado ya está guardado: no fallar el job por esto
            log.exception("No pude borrar %s: borrarlo a mano del bucket", key)

    def load_index(self, conn: psycopg.Connection, report: Report | None = None) -> Index:
        """Índice de la versión actual; se rearma sólo si cambió algún track."""
        tracks = db.indexed_tracks(conn, self.p.algo_version)
        if not tracks:
            raise JobError(f"No hay tracks indexados con {self.p.algo_version}: indexa el catálogo primero")
        stamp = tuple((t["id"], t["updated_at"]) for t in tracks)
        if self._index is not None and stamp == self._stamp:
            return self._index
        version = self.p.algo_version
        cache = self.workdir / "fingerprints" / version
        index = Index(self.p)
        for i, t in enumerate(tracks):
            if report and i % HEARTBEAT_EVERY_TRACKS == 0:
                report(1)  # latido: con cientos de tracks la bajada tarda
            path = self.store.download(fingerprint_key(version, t["id"]), cache / f"{t['id']}.npz")
            index.add_npz(TrackInfo(t["id"], t["title"], t["artist_credit"], t["duration_s"] or 0.0,
                                    t["n_hashes"] or 0, version), path)
        background = self.store.download_if_exists(background_key(version), cache / "background.npz")
        if background is None:
            log.warning("Sin %s: la stop list sólo ve el catálogo (radar fondo-subir)", background_key(version))
        else:
            index.add_background_npz(background)
        self._index, self._stamp = index, stamp
        log.info("índice %s cargado: %s tracks, %s de fondo", version, len(tracks), index.n_background)
        return index

    # --- reindex_all -------------------------------------------------------
    def reindex_all(self, conn: psycopg.Connection, job: db.Job, report: Report) -> None:
        """Fingerprints de la versión actual para todos los tracks, sin tocar los viejos.

        Los .npz nuevos van a otra carpeta del bucket; recién al final todos los
        tracks pasan juntos a la versión nueva. Si falla a mitad, el catálogo
        sigue funcionando con la versión anterior.
        """
        tracks = db.tracks_with_audio(conn)
        counts: dict[int, int] = {}
        for i, t in enumerate(tracks):
            with tempfile.TemporaryDirectory(dir=self.workdir) as tmp:
                key = checked_key(t["audio_key"], exact=audio_key(t["id"]))
                local = self.store.download(key, Path(tmp) / "audio")
                probe_duration(local)
                counts[t["id"]] = self._fingerprint_and_upload(local, t["id"], Path(tmp))
            report(int(100 * (i + 1) / len(tracks)))
        db.set_algo_version(conn, counts, self.p.algo_version)
        self._index = None
        log.info("reindex a %s: %s tracks", self.p.algo_version, len(counts))
