"""CLI de ATKL Radar.

    uv run radar ingest <carpeta> [--fondo <carpeta>] [--index data/index]
    uv run radar scan <archivo> [--index data/index] [--json salida.json]
    uv run radar eval [--rapido] [--solo linea,sala] [--reales <carpeta>] [--algo v1|v2]
    uv run radar worker                       (producción: necesita RADAR_* en el entorno)
    uv run radar fondo-subir <carpeta>        (hashes de tracks ajenos al bucket)
"""

import os

# Un solo hilo de BLAS/OpenMP, ANTES de importar numpy: el worker corre en
# 1 vCPU y los tiempos que mide `eval` tienen que ser los de esa máquina.
for _var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_var, "1")

import argparse  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402
from dataclasses import asdict  # noqa: E402
from pathlib import Path  # noqa: E402

AUDIO_EXT = {".wav", ".flac", ".mp3", ".aif", ".aiff", ".m4a", ".ogg"}
DEFAULT_INDEX = Path("data") / "index"
MIN_RELIABLE_TRACKS = 10  # debajo de esto el piso de ruido relativo no es estimable


def _tags(path: Path) -> tuple[str, str]:
    """(artista, título) desde los tags; si no hay, desde "Artista - Título.ext"."""
    import mutagen

    try:
        meta = mutagen.File(path, easy=True)
    except mutagen.MutagenError:
        meta = None
    title = (meta.get("title", [""])[0] if meta else "").strip()
    artist = (meta.get("artist", [""])[0] if meta else "").strip()
    if title:
        return artist, title
    stem = re.sub(r"^\d+[\s._-]+", "", path.stem)  # "01 - " de numeración
    if " - " in stem:
        a, t = stem.split(" - ", 1)
        return a.strip(), t.strip()
    return artist, stem.strip()


def _audio_files(folder: Path, known: set[str], p):
    """(archivo, duración, hashes) de cada audio nuevo de la carpeta."""
    from .audio import AudioError, load_pcm, probe_duration
    from .index import fingerprint_signal

    for f in sorted(f for f in folder.rglob("*") if f.suffix.lower() in AUDIO_EXT):
        if str(f) in known:
            print(f"  = ya indexado: {f.name}")
            continue
        try:
            yield f, probe_duration(f), fingerprint_signal(load_pcm(f, p.sample_rate), p)
        except AudioError as e:
            print(f"  ! {f.name}: {e}", file=sys.stderr)


def _params(index_dir: Path, algo: str = "v2"):
    """Los parámetros del índice si ya existe (su versión manda), si no los de `algo`."""
    from .params import DEFAULT, V2

    meta = index_dir / "tracks.json"
    if meta.exists():
        algo = "v2" if json.loads(meta.read_text("utf-8"))["algo_version"].startswith("v2") else "v1"
    return V2 if algo == "v2" else DEFAULT


def cmd_ingest(args: argparse.Namespace) -> int:
    from .index import Index, TrackInfo

    p = _params(Path(args.index), args.algo)

    folders = [Path(args.carpeta)] + ([Path(args.fondo)] if args.fondo else [])
    missing = [f for f in folders if not f.is_dir()]
    if missing:
        print(f"No existe la carpeta {missing[0]}", file=sys.stderr)
        return 1
    index_dir = Path(args.index)
    index = Index.load(index_dir, p) if (index_dir / "tracks.json").exists() else Index(p)
    next_id = max(index.tracks, default=0) + 1
    for f, duration, h in _audio_files(folders[0], {t.source for t in index.tracks.values()}, p):
        artist, title = _tags(f)
        index.add(TrackInfo(next_id, title, artist, round(duration, 2), len(h.hash),
                            p.algo_version, str(f)), h.hash, h.t_anchor, h.extra)
        print(f"  + [{next_id}] {artist} - {title} ({duration / 60:.1f} min, {len(h.hash):,} hashes)")
        next_id += 1
    if args.fondo:
        for f, _, h in _audio_files(folders[1], set(index.background_sources), p):
            index.add_background(h.hash, str(f))
            print(f"  + fondo: {f.name}")
    index.save(index_dir)
    print(f"Índice en {index_dir}: {len(index.tracks)} tracks y {index.n_background} de fondo. "
          "La asociación a releases llega en la Fase 3.")
    return 0


def _mmss(s: float) -> str:
    return f"{int(s // 3600)}:{int(s % 3600 // 60):02d}:{int(s % 60):02d}"


def cmd_scan(args: argparse.Namespace) -> int:
    from .audio import AudioError
    from .index import Index
    from .scan import scan_file

    index_dir = Path(args.index)
    p = _params(index_dir)
    if not (index_dir / "tracks.json").exists():
        print(f"No hay índice en {index_dir}: corre primero `radar ingest`.", file=sys.stderr)
        return 1
    if not Path(args.archivo).is_file():
        print(f"No existe el archivo {args.archivo}", file=sys.stderr)
        return 1
    index = Index.load(index_dir, p)
    if len(index.tracks) < MIN_RELIABLE_TRACKS or index.n_background == 0:
        print(f"Aviso: el índice tiene {len(index.tracks)} tracks y {index.n_background} de fondo. "
              f"Con menos de {MIN_RELIABLE_TRACKS} tracks o sin fondo (`ingest --fondo`), la percusión "
              "compartida no se filtra y puede haber falsos positivos.", file=sys.stderr)
    t0 = time.perf_counter()
    try:
        dets = scan_file(args.archivo, index, p)
    except AudioError as e:
        print(f"No se pudo leer el set: {e}", file=sys.stderr)
        return 1
    elapsed = time.perf_counter() - t0
    print(f"{'inicio':>8} {'fin':>8}  {'conf':>4} {'tempo':>6} {'pitch':>6}  {'modo':<7} track")
    for d in dets:
        info = index.tracks[d.track_id]
        print(f"{_mmss(d.start_s):>8} {_mmss(d.end_s):>8}  {d.confidence:4.2f} "
              f"{(d.tempo_ratio - 1) * 100:+5.1f}% {d.pitch_semitones:+5.1f}st  {d.mode:<7} "
              f"{info.artist} - {info.title}")
    print(f"{len(dets)} detecciones en {elapsed:.0f} s")
    if args.json:
        Path(args.json).write_text(json.dumps([asdict(d) for d in dets], indent=2), "utf-8")
    return 0


def cmd_eval(args: argparse.Namespace) -> int:
    from radar_eval.run import run

    only = [s.strip() for s in args.solo.split(",")] if args.solo else None
    run(quick=args.rapido, only=only, seed=args.semilla, log=lambda m: print(m, flush=True),
        real=args.reales, algo=args.algo)
    return 0


def cmd_worker(args: argparse.Namespace) -> int:
    from .worker import serve

    serve()
    return 0


def cmd_fondo_subir(args: argparse.Namespace) -> int:
    """Stop list de producción: los tracks ajenos se procesan acá y sólo viajan sus hashes."""
    import tempfile

    from .index import save_background_npz
    from .params import CURRENT as p
    from .storage import Storage, StorageError, background_key

    folder = Path(args.carpeta)
    if not folder.is_dir():
        print(f"No existe la carpeta {folder}", file=sys.stderr)
        return 1
    try:
        store = Storage.from_env()
    except StorageError as e:
        print(e, file=sys.stderr)
        return 1
    parts = []
    for f, _, h in _audio_files(folder, set(), p):
        parts.append(h.hash)
        print(f"  + {f.name}")
    if not parts:
        print("No encontré audio en la carpeta.", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "background.npz"
        save_background_npz(path, parts)
        store.upload(path, background_key(p.algo_version))
    print(f"{len(parts)} tracks de fondo en {background_key(p.algo_version)}. "
          "El worker los toma al recargar el índice.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="radar", description="ATKL Radar")
    sub = parser.add_subparsers(dest="cmd", required=True)

    ing = sub.add_parser("ingest", help="indexa una carpeta de masters")
    ing.add_argument("carpeta")
    ing.add_argument("--fondo", help="carpeta de tracks ajenos: sólo enseñan qué es percusión común")
    ing.add_argument("--algo", choices=["v1", "v2"], default="v2", help="sólo para un índice nuevo")
    ing.add_argument("--index", default=str(DEFAULT_INDEX))
    ing.set_defaults(fn=cmd_ingest)

    sc = sub.add_parser("scan", help="busca el catálogo en un set")
    sc.add_argument("archivo")
    sc.add_argument("--index", default=str(DEFAULT_INDEX))
    sc.add_argument("--json", help="guarda las detecciones en este archivo")
    sc.set_defaults(fn=cmd_scan)

    ev = sub.add_parser("eval", help="banco de pruebas con sets sintéticos")
    ev.add_argument("--rapido", action="store_true", help="sets cortos y catálogo chico")
    ev.add_argument("--solo", help="condiciones separadas por coma")
    ev.add_argument("--semilla", type=int, default=1)
    ev.add_argument("--reales", help="carpeta con catalogo/ y senuelos/ (masters reales, locales)")
    ev.add_argument("--algo", choices=["v1", "v2"], default="v2")
    ev.set_defaults(fn=cmd_eval)

    wk = sub.add_parser("worker", help="procesa la cola de radar_jobs (despierta con POST /wake)")
    wk.set_defaults(fn=cmd_worker)

    fs = sub.add_parser("fondo-subir", help="sube al bucket los hashes de tracks ajenos (el audio no sale)")
    fs.add_argument("carpeta")
    fs.set_defaults(fn=cmd_fondo_subir)

    args = parser.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
