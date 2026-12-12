"""El worker: un bucle que vacía la cola cada vez que alguien toca el timbre.

No consulta la base en bucle (Neon free cobra por tiempo despierto, ver
PLAN.md D2). Express encola el job y hace `POST /wake` con el token; el worker
despierta, procesa todo lo que haya en `radar_jobs` y vuelve a esperar. Al
arrancar también vacía la cola: un job encolado mientras dormía no se pierde.

El endpoint /wake no recibe ni devuelve datos: sólo despierta. Aunque alguien
se robara el token, lo único que puede hacer es despertar al worker.
"""

import hmac
import logging
import os
import signal
import tempfile
import threading
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psycopg

from . import db
from .jobs import JobError, Runner

log = logging.getLogger("radar.worker")

MIN_TOKEN_CHARS = 32


def make_handler(token: str, bell: threading.Event) -> type[BaseHTTPRequestHandler]:
    expected = f"Bearer {token}".encode()

    class Handler(BaseHTTPRequestHandler):
        server_version = "radar"
        sys_version = ""
        timeout = 10  # una conexión que no manda nada no se queda con un hilo para siempre

        def do_GET(self) -> None:
            self._reply(200 if self.path == "/health" else 404)

        def do_POST(self) -> None:
            if self.path != "/wake":
                return self._reply(404)
            got = self.headers.get("Authorization", "").encode()
            if not hmac.compare_digest(got, expected):  # tiempo constante
                return self._reply(401)
            bell.set()
            self._reply(202)

        def _reply(self, status: int) -> None:
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, fmt: str, *args: object) -> None:  # sin headers en el log
            log.debug("%s %s", self.address_string(), fmt % args)

    return Handler


def drain(runner: Runner, connect: Callable[[], psycopg.Connection],
          stop: threading.Event | None = None, stale_minutes: int = db.STALE_MINUTES) -> int:
    """Procesa los jobs en cola hasta vaciarla o hasta `stop`. Devuelve cuántos terminaron bien."""
    conn = connect()
    ok = 0
    try:
        stale = db.requeue_stale(conn, stale_minutes)
        if stale:
            log.warning("%s jobs colgados volvieron a la cola", stale)
        # SIGTERM (redeploy) corta entre jobs: no se toma uno nuevo que después se mataría a mitad.
        while not (stop and stop.is_set()) and (job := db.claim(conn)) is not None:
            log.info("job %s (%s) intento %s", job.id, job.type, job.attempts)
            try:
                runner.run(conn, job)
            except JobError as e:
                db.fail(conn, job.id, str(e))
            except Exception as e:  # error inesperado: queda registrado y se sigue con la cola
                log.exception("job %s falló", job.id)
                db.fail(conn, job.id, f"{type(e).__name__}: {e}")
            else:
                db.finish(conn, job.id)
                ok += 1
    finally:
        conn.close()  # inactivo = sin conexiones: Neon puede suspenderse
    return ok


def serve() -> None:
    from .params import CURRENT
    from .storage import Storage

    logging.basicConfig(level=os.environ.get("RADAR_LOG_LEVEL", "INFO"),
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    token = os.environ.get("RADAR_WAKE_TOKEN", "")
    if len(token) < MIN_TOKEN_CHARS:
        raise SystemExit(f"RADAR_WAKE_TOKEN debe tener al menos {MIN_TOKEN_CHARS} caracteres "
                         "(generar con: openssl rand -hex 32)")
    workdir = Path(os.environ.get("RADAR_WORKDIR") or Path(tempfile.gettempdir()) / "radar")
    runner = Runner(Storage.from_env(), CURRENT, workdir)
    db.connect().close()  # falla al arrancar, no al primer job, si la URL está mal

    bell, stop = threading.Event(), threading.Event()
    bell.set()  # primera ronda al arrancar
    port = int(os.environ.get("PORT", "8080"))
    server = ThreadingHTTPServer(("0.0.0.0", port), make_handler(token, bell))
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def shutdown(*_: object) -> None:
        stop.set()
        bell.set()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    log.info("worker %s escuchando en :%s", CURRENT.algo_version, port)
    # Primera ronda con 0 minutos: con un solo worker (replicas: 1), todo lo que
    # está `running` al arrancar quedó del contenedor anterior.
    stale_minutes = 0
    while not stop.is_set():
        bell.wait()
        bell.clear()  # antes de vaciar: un timbre durante la ronda provoca otra
        if stop.is_set():
            break
        try:
            drain(runner, db.connect, stop, stale_minutes)
            stale_minutes = db.STALE_MINUTES
        except Exception:
            log.exception("ronda interrumpida; el próximo timbre reintenta")
    server.shutdown()
