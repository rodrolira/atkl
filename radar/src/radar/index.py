"""Índice de fingerprints en memoria.

Tres arreglos paralelos ordenados por hash: (hash, track, tiempo). Buscar un
hash es una búsqueda binaria (`np.searchsorted`): O(log n) por consulta, sin
base de datos. Con 60 tracks son ~3,7 millones de filas, unos 45 MB.

En disco cada track es un `.npz` (hash + tiempo) y `tracks.json` guarda los
metadatos. Es el mismo formato que en la Fase 3 vivirá en el bucket.
"""

import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import NamedTuple

import numpy as np

from .hashing import Hashes, pair_hashes, triplet_hashes
from .params import Params
from .spectrum import Peaks, n_bands, peaks_from_signal


@dataclass(frozen=True)
class TrackInfo:
    track_id: int
    title: str
    artist: str = ""
    duration_s: float = 0.0
    n_hashes: int = 0
    algo_version: str = ""
    source: str = ""


class Matches(NamedTuple):
    query: np.ndarray  # índice del hash de consulta
    track: np.ndarray  # int32
    t_ref: np.ndarray  # float32, cuadros dentro del track
    extra: np.ndarray | None = None  # v2: banda del ancla y Δt13 del master


def fingerprint_peaks(peaks: Peaks, p: Params) -> Hashes:
    if p.algo == "v2":
        return triplet_hashes(peaks.t, peaks.f, p, max_band=n_bands(p) - 1)
    return pair_hashes(peaks.t, peaks.f, p, max_band=n_bands(p) - 1)


def fingerprint_signal(x: np.ndarray, p: Params) -> Hashes:
    return fingerprint_peaks(peaks_from_signal(x, p), p)


class Index:
    def __init__(self, p: Params) -> None:
        self.p = p
        self.tracks: dict[int, TrackInfo] = {}
        self._parts: dict[int, tuple[np.ndarray, np.ndarray, np.ndarray | None]] = {}
        self._background: list[np.ndarray] = []
        self.background_sources: list[str] = []  # para no repetir al re-ingerir
        self._built = False

    # --- Construcción ---
    def add(self, info: TrackInfo, hashes: np.ndarray, times: np.ndarray,
            extra: np.ndarray | None = None) -> None:
        self.tracks[info.track_id] = info
        self._parts[info.track_id] = (
            hashes.astype(np.uint32),
            times.astype(np.float32),
            None if extra is None else extra.astype(np.uint32),
        )
        self._built = False

    def add_background(self, hashes: np.ndarray, source: str = "") -> None:
        """Track que NO es del catálogo: solo cuenta para la stop list.

        Sirve para enseñarle al índice qué suena "a cualquier Hard Techno"
        (kicks, claps, hats de sample packs) sin buscarlo nunca.
        """
        self._background.append(np.unique(hashes.astype(np.uint32)))
        self.background_sources.append(source)
        self._built = False

    @property
    def n_background(self) -> int:
        return len(self._background)

    def stop_list(self) -> np.ndarray:
        """Hashes presentes en demasiados tracks distintos (catálogo + fondo)."""
        sets = [np.unique(h) for h, _, _ in self._parts.values()] + self._background
        if not sets:
            return np.zeros(0, np.uint32)
        uniq, df = np.unique(np.concatenate(sets), return_counts=True)
        limit = max(self.p.stop_min_tracks, int(np.ceil(self.p.stop_track_fraction * len(sets))))
        return uniq[df >= limit]

    def _build(self) -> None:
        ids = sorted(self._parts)
        hs = [self._parts[i][0] for i in ids]
        ts = [self._parts[i][1] for i in ids]
        tr = [np.full(len(self._parts[i][0]), i, np.int32) for i in ids]
        h = np.concatenate(hs) if hs else np.zeros(0, np.uint32)
        keep = ~np.isin(h, self.stop_list())
        order = np.argsort(h[keep], kind="stable")
        self.hash = h[keep][order]
        self.track = (np.concatenate(tr) if tr else np.zeros(0, np.int32))[keep][order]
        self.time = (np.concatenate(ts) if ts else np.zeros(0, np.float32))[keep][order]
        ex = [self._parts[i][2] for i in ids]
        has_extra = bool(ex) and all(e is not None for e in ex)
        self.extra = np.concatenate(ex)[keep][order] if has_extra else None
        self._built = True

    def __len__(self) -> int:
        return sum(len(h) for h, _, _ in self._parts.values())

    # --- Búsqueda ---
    def lookup(self, query: np.ndarray) -> Matches:
        """Todas las filas del índice cuyo hash coincide con cada consulta.

        Los hashes con más de `max_hits_per_hash` filas se ignoran: un hash que
        está en todos lados (el par de picos de un kick distorsionado que
        comparten mil tracks) no ayuda a distinguir y solo agrega ruido.
        """
        if not self._built:
            self._build()
        lo = np.searchsorted(self.hash, query, side="left")
        hi = np.searchsorted(self.hash, query, side="right")
        counts = hi - lo
        counts[counts > self.p.max_hits_per_hash] = 0
        total = int(counts.sum())
        q_idx = np.repeat(np.arange(len(query)), counts)
        starts = np.repeat(lo - (np.cumsum(counts) - counts), counts)
        ref = np.arange(total) + starts
        extra = None if self.extra is None else self.extra[ref]
        return Matches(q_idx, self.track[ref], self.time[ref], extra)

    # --- Disco ---
    def save(self, folder: str | Path) -> None:
        folder = Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        for tid, (h, t, e) in self._parts.items():
            cols = {"hash": h, "time": t} | ({} if e is None else {"extra": e})
            np.savez(folder / f"{tid}.npz", **cols)
        if self._background:
            save_background_npz(folder / "background.npz", self._background)
        meta = {
            "algo_version": self.p.algo_version,
            "tracks": [asdict(info) for info in self.tracks.values()],
            "background_sources": self.background_sources,
        }
        (folder / "tracks.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), "utf-8")

    @classmethod
    def load(cls, folder: str | Path, p: Params) -> "Index":
        folder = Path(folder)
        meta = json.loads((folder / "tracks.json").read_text("utf-8"))
        if meta.get("algo_version") != p.algo_version:
            raise ValueError(
                f"El índice en {folder} es {meta.get('algo_version')} y el motor es "
                f"{p.algo_version}: hay que reindexar."
            )
        index = cls(p)
        for raw in meta["tracks"]:
            info = TrackInfo(**raw)
            index.add_npz(info, folder / f"{info.track_id}.npz")
        if (folder / "background.npz").exists():
            index.add_background_npz(folder / "background.npz", meta.get("background_sources"))
        return index

    # --- Un archivo por vez (lo usa el worker al bajar del bucket) ---
    def add_npz(self, info: TrackInfo, path: str | Path) -> None:
        with np.load(path) as data:
            self.add(info, data["hash"], data["time"], data["extra"] if "extra" in data.files else None)

    def add_background_npz(self, path: str | Path, sources: list[str] | None = None) -> None:
        with np.load(path) as data:
            parts = np.split(data["hash"], np.cumsum(data["sizes"])[:-1])
        for part, source in zip(parts, sources or [""] * len(parts)):
            self.add_background(part, source)


def save_track_npz(path: str | Path, hashes: Hashes) -> None:
    """El mismo formato que `Index.save` escribe por track."""
    cols = {"hash": hashes.hash.astype(np.uint32), "time": hashes.t_anchor.astype(np.float32)}
    if hashes.extra is not None:
        cols["extra"] = hashes.extra.astype(np.uint32)
    np.savez(path, **cols)


def save_background_npz(path: str | Path, parts: list[np.ndarray]) -> None:
    """Hashes únicos de cada track ajeno, concatenados, con el largo de cada uno."""
    uniq = [np.unique(np.asarray(h, np.uint32)) for h in parts]
    np.savez(path, hash=np.concatenate(uniq), sizes=np.array([len(u) for u in uniq]))
