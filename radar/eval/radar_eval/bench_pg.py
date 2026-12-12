"""Benchmark de la decisión D3: buscar fingerprints en RAM (numpy) o en Postgres.

    uv run python -m radar_eval.bench_pg --url postgresql://postgres@127.0.0.1:54329/radar_test \
        --index eval/data/index-v2.1-real-... --set eval/data/sets-real-.../linea.mp3

Carga en una tabla las MISMAS filas que el índice en RAM (ya sin la stop
list), con un btree sobre el hash, y compara cuánto tarda cada uno en resolver
todos los hashes de consulta de un set. Usar sólo contra un Postgres LOCAL:
crea y borra la tabla radar_fp_bench.
"""

import argparse
import io
import time

import numpy as np
import psycopg

from radar.hashing import triplet_hashes
from radar.index import Index
from radar.params import V2
from radar.spectrum import n_bands, stream_peaks
from radar.audio import stream_pcm

BATCH = 20_000
COPY_ROWS = 500_000


def _copy(conn: psycopg.Connection, index: Index) -> None:
    h = index.hash.view(np.int32)  # uint32 -> int4 (sólo se compara por igualdad)
    ex = index.extra.view(np.int32)
    with conn.cursor().copy("COPY radar_fp_bench (hash, track, t, extra) FROM STDIN") as cp:
        for i in range(0, len(h), COPY_ROWS):
            buf = io.StringIO()
            sl = slice(i, i + COPY_ROWS)
            np.savetxt(buf, np.column_stack([h[sl], index.track[sl], index.time[sl], ex[sl]]),
                       fmt=["%d", "%d", "%.2f", "%d"], delimiter="\t")
            cp.write(buf.getvalue())


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--index", required=True)
    ap.add_argument("--set", required=True)
    args = ap.parse_args()

    index = Index.load(args.index, V2)
    index.lookup(np.zeros(1, np.uint32))  # arma el arreglo ordenado
    rows = len(index.hash)
    peaks = stream_peaks(stream_pcm(args.set, V2.sample_rate), V2)
    query = triplet_hashes(peaks.t, peaks.f, V2, max_band=n_bands(V2) - 1, probe=True).hash
    print(f"índice: {len(index.tracks)} tracks, {rows:,} filas | consulta: {len(query):,} hashes")

    t0 = time.perf_counter()
    ram = index.lookup(query)
    t_ram = time.perf_counter() - t0
    ram_mb = sum(a.nbytes for a in (index.hash, index.track, index.time, index.extra)) / 2**20

    with psycopg.connect(args.url, autocommit=True) as conn:
        conn.execute("DROP TABLE IF EXISTS radar_fp_bench")
        conn.execute("CREATE TABLE radar_fp_bench (hash int4, track int4, t real, extra int4)")
        t0 = time.perf_counter()
        _copy(conn, index)
        conn.execute("CREATE INDEX ON radar_fp_bench (hash)")
        conn.execute("ANALYZE radar_fp_bench")
        t_load = time.perf_counter() - t0
        size = conn.execute("SELECT pg_total_relation_size('radar_fp_bench')").fetchone()[0]
        uniq = np.unique(query).view(np.int32)
        t0 = time.perf_counter()
        n_pg = 0
        for i in range(0, len(uniq), BATCH):
            n_pg += len(conn.execute("SELECT hash, track, t, extra FROM radar_fp_bench WHERE hash = ANY(%s)",
                                     (uniq[i:i + BATCH].tolist(),)).fetchall())
        t_pg = time.perf_counter() - t0
        conn.execute("DROP TABLE radar_fp_bench")

    print(f"RAM (numpy searchsorted): {t_ram:6.2f} s, {len(ram.track):,} coincidencias, {ram_mb:.0f} MB")
    print(f"Postgres (btree, ANY):    {t_pg:6.2f} s, {n_pg:,} filas distintas, "
          f"{size / 2**20:.0f} MB en disco ({size / rows:.0f} B/fila), carga {t_load:.0f} s")
    print(f"Postgres / RAM: x{t_pg / t_ram:.0f}")


if __name__ == "__main__":
    main()
