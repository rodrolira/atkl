"""CLI de ATKL Radar.

    uv run radar ingest <carpeta> [--index data/index]
    uv run radar scan <archivo> [--index data/index] [--json salida.json]
    uv run radar eval [--rapido] [--solo linea,sala]

`worker` llega en la Fase 3 (necesita la base de datos y el bucket).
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


def cmd_ingest(args: argparse.Namespace) -> int:
    from .audio import AudioError, load_pcm, probe_duration
    from .index import Index, TrackInfo, fingerprint_signal
    from .params import DEFAULT as p

    folder = Path(args.carpeta)
    files = sorted(f for f in folder.rglob("*") if f.suffix.lower() in AUDIO_EXT)
    if not files:
        print(f"No hay audio en {folder}", file=sys.stderr)
        return 1
    index_dir = Path(args.index)
    index = Index.load(index_dir, p) if (index_dir / "tracks.json").exists() else Index(p)
    known = {t.source for t in index.tracks.values()}
    next_id = max(index.tracks, default=0) + 1
    for f in files:
        if str(f) in known:
            print(f"  = ya indexado: {f.name}")
            continue
        try:
            duration = probe_duration(f)
            h = fingerprint_signal(load_pcm(f, p.sample_rate), p)
        except AudioError as e:
            print(f"  ! {f.name}: {e}", file=sys.stderr)
            continue
        artist, title = _tags(f)
        index.add(TrackInfo(next_id, title, artist, round(duration, 2), len(h.hash),
                            p.algo_version, str(f)), h.hash, h.t_anchor)
        print(f"  + [{next_id}] {artist} - {title} ({duration / 60:.1f} min, {len(h.hash):,} hashes)")
        next_id += 1
    index.save(index_dir)
    print(f"Índice en {index_dir}: {len(index.tracks)} tracks. La asociación a releases llega en la Fase 3.")
    return 0


def _mmss(s: float) -> str:
    return f"{int(s // 3600)}:{int(s % 3600 // 60):02d}:{int(s % 60):02d}"


def cmd_scan(args: argparse.Namespace) -> int:
    from .index import Index
    from .params import DEFAULT as p
    from .scan import scan_file

    index_dir = Path(args.index)
    if not (index_dir / "tracks.json").exists():
        print(f"No hay índice en {index_dir}: corre primero `radar ingest`.", file=sys.stderr)
        return 1
    index = Index.load(index_dir, p)
    t0 = time.perf_counter()
    dets = scan_file(args.archivo, index, p)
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
    run(quick=args.rapido, only=only, seed=args.semilla)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="radar", description="ATKL Radar")
    sub = parser.add_subparsers(dest="cmd", required=True)

    ing = sub.add_parser("ingest", help="indexa una carpeta de masters")
    ing.add_argument("carpeta")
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
    ev.set_defaults(fn=cmd_eval)

    args = parser.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
