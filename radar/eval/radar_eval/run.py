"""`radar eval`: genera los sets, los escanea y muestra la tabla de métricas."""

import json
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import psutil

from radar.params import DEFAULT, V2
from radar.scan import scan_file

from . import catalog, degrade
from .metrics import Score, fmt_err, fmt_pct, score_set
from .mixer import Segment, SetConfig, build_set, truth_to_json

DATA = Path(__file__).resolve().parents[1] / "data"


@dataclass(frozen=True)
class Condition:
    name: str
    description: str
    config: SetConfig
    degrade: tuple[str, ...] = ()


def conditions(quick: bool) -> list[Condition]:
    m = 15 if quick else 45
    return [
        Condition("linea", "línea + MP3, tempo ±8 %", SetConfig(30 if quick else 120)),
        Condition("tempo10", "tempo ±10 %", SetConfig(m, max_tempo=0.10)),
        Condition("pitch", "pitch ±2 st sin tempo", SetConfig(m, pitch_semitones=2.0)),
        Condition("filtros", "barridos HPF/LPF + loops", SetConfig(m, loop_share=0.3), ("filtros",)),
        Condition("publico", "público SNR 10 dB", SetConfig(m), ("publico",)),
        Condition("sala", "sala: PA saturada + IR + público 6 dB", SetConfig(m), ("sala",)),
        Condition("senuelos", "solo tracks ajenos (FP/h)", SetConfig(30 if quick else 60, only_decoys=True)),
        Condition("tempo16", "tempo entre ±10 y ±16 % (fuera de la grilla de v1)",
                  SetConfig(m, max_tempo=0.16, min_tempo=0.10)),
    ]


def make_set(cond: Condition, corpus: catalog.Corpus, seed: int, folder: Path) -> tuple[Path, list]:
    audio_path, truth_path = folder / f"{cond.name}.mp3", folder / f"{cond.name}.json"
    if audio_path.exists() and truth_path.exists():
        return audio_path, [Segment(**s) for s in json.loads(truth_path.read_text("utf-8"))]
    x, truth = build_set(cond.config, corpus, seed)
    rng = np.random.default_rng(seed + 1)
    if "filtros" in cond.degrade:
        x = degrade.filter_sweeps(x, rng)
    if "publico" in cond.degrade:
        x = degrade.add_at_snr(x, degrade.crowd(len(x), rng), 10.0)
    if "sala" in cond.degrade:
        x = degrade.add_at_snr(degrade.room(x, rng), degrade.crowd(len(x), rng), 6.0)
    degrade.encode_mp3(x / max(1e-9, np.abs(x).max()) * 0.9, audio_path)
    truth_path.write_text(json.dumps(truth_to_json(truth), indent=1), "utf-8")
    return audio_path, truth


class PeakRss:
    """Muestrea la memoria del proceso mientras dura un escaneo."""

    def __enter__(self):
        self.proc, self.peak, self._stop = psutil.Process(), 0, threading.Event()
        self._thread = threading.Thread(target=self._watch, daemon=True)
        self._thread.start()
        return self

    def _watch(self) -> None:
        while not self._stop.is_set():
            self.peak = max(self.peak, self.proc.memory_info().rss)
            self._stop.wait(0.1)

    def __exit__(self, *exc) -> None:
        self._stop.set()
        self._thread.join()


HEADER = (
    f"{'condición':<9} {'horas':>5} {'GT':>4} {'det':>4} {'TP':>4} {'FP':>3} {'herm':>4} "
    f"{'prec %':>6} {'prec* %':>7} {'recall %':>8} {'FP/h':>5} {'err ini med/p90':>15} "
    f"{'err fin med/p90':>15} {'err tempo':>9} {'s/hora':>6} {'RAM MB':>6}"
)


def row(name: str, s: Score) -> str:
    fph = s.fp / s.hours if s.hours else 0.0
    tempo = f"{100 * np.median(s.tempo_err):5.2f} %" if s.tempo_err else "   —   "
    return (
        f"{name:<9} {s.hours:5.2f} {s.truth:4d} {s.detections:4d} {s.tp:4d} {s.fp:3d} {s.fp_sibling:4d} "
        f"{fmt_pct(s.precision):>6} {fmt_pct(s.precision_unrelated):>7} {fmt_pct(s.recall):>8} "
        f"{fph:5.2f} {fmt_err(s.start_err):>15} "
        f"{fmt_err(s.end_err):>15} {tempo:>9} {s.seconds / max(s.hours, 1e-9):6.0f} {s.peak_mb:6.0f}"
    )


def run(quick: bool = False, only: list[str] | None = None, seed: int = 1, log=print,
        real: str | None = None, algo: str = "v1") -> dict:
    p = V2 if algo == "v2" else DEFAULT
    if real:
        corpus = catalog.RealCorpus(real)
    elif quick:
        corpus = catalog.Corpus(n_catalog=30, n_decoys=20, n_siblings=5, n_background=15)
    else:
        corpus = catalog.Corpus()
    log(f"Índice del catálogo ({corpus.tag}, {p.algo_version})...")
    t0 = time.perf_counter()
    index = catalog.build_index(corpus, p, DATA, log=log)
    log(f"  {len(index.tracks)} tracks, {len(index):,} hashes, {time.perf_counter() - t0:.0f} s")
    folder = DATA / f"sets-{corpus.tag}-s{seed}-{'rapido' if quick else 'completo'}"
    results, total = {}, Score()
    for i, cond in enumerate(conditions(quick)):
        if only and cond.name not in only:
            continue
        log(f"[{cond.name}] {cond.description}: generando set...")
        path, truth = make_set(cond, corpus, seed * 1000 + i, folder)
        hours = cond.config.minutes / 60
        log(f"[{cond.name}] escaneando {cond.config.minutes:.0f} min...")
        t0 = time.perf_counter()
        with PeakRss() as mem:
            dets = scan_file(path, index, p)
        s = score_set(dets, truth, hours, lambda t: catalog.sibling_parent(t, corpus))
        s.seconds, s.peak_mb = time.perf_counter() - t0, mem.peak / 2**20
        results[cond.name] = s
        total.add(s)
        log(HEADER)  # cada fila apenas termina: si el proceso muere, lo medido queda
        log(row(cond.name, s))
    log("")
    log(HEADER)
    for name, s in results.items():
        log(row(name, s))
    log(row("TOTAL", total))
    log("herm = FP sobre un ajeno que comparte el riff principal con el track detectado; "
        "prec* = precisión sin contarlos. Errores de borde en segundos, contra el crossfade.")
    if total.fp_examples:
        log("\nFalsos positivos:")
        for ex in total.fp_examples[:15]:
            log(f"  {ex}")
    return {name: vars(s) for name, s in results.items()}
