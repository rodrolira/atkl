"""Catálogo, señuelos y fondo para el banco de pruebas: sintéticos o reales.

- catálogo: los tracks "de ATKL", los que se indexan.
- señuelos: tracks que NO son del catálogo y aparecen en los sets. Miden los
  falsos positivos. En el sintético, un 20 % son "hermanos": comparten el
  riff principal y el kick con un track del catálogo.
- fondo: otros tracks que no aparecen en los sets; solo sirven para que la
  stop list aprenda qué suena "a cualquier Hard Techno".

Con datos reales (`RealCorpus`), catálogo = `<raíz>/catalogo`, y los archivos
de `<raíz>/senuelos` se reparten al azar (con semilla) en dos mitades: una
suena en los sets y la otra es el fondo. Así el fondo nunca contiene un
track que vaya a sonar, como pasaría en producción.
"""

import hashlib
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

from radar.audio import load_pcm
from radar.index import Index, TrackInfo, fingerprint_signal
from radar.params import Params

from . import synth

TRACK_SECONDS = 360.0
AUDIO_EXT = {".wav", ".flac", ".mp3", ".aif", ".aiff", ".m4a", ".ogg"}
# ponytail: los masters no traen BPM; 150 es el centro del Hard Techno. Solo
# afecta el largo en segundos de fades y loops. Estimar el tempo si importa.
REAL_BPM = 150.0


@dataclass(frozen=True)
class Corpus:
    n_catalog: int = 60
    n_decoys: int = 40
    n_siblings: int = 10
    n_background: int = 30
    seed: int = 7

    @property
    def tag(self) -> str:
        return f"c{self.n_catalog}-d{self.n_decoys}-s{self.n_siblings}-b{self.n_background}-r{self.seed}"


@dataclass(frozen=True)
class RealCorpus:
    root: str
    seed: int = 7

    @property
    def catalog_files(self) -> tuple[Path, ...]:
        return _audio_in(Path(self.root) / "catalogo")

    @property
    def _decoy_split(self) -> tuple[tuple[Path, ...], tuple[Path, ...]]:
        files = list(_audio_in(Path(self.root) / "senuelos"))
        np.random.default_rng(self.seed).shuffle(files)
        half = len(files) // 2
        return tuple(files[:half]), tuple(files[half:])

    @property
    def decoy_files(self) -> tuple[Path, ...]:
        return self._decoy_split[0]

    @property
    def background_files(self) -> tuple[Path, ...]:
        return self._decoy_split[1]

    @property
    def tag(self) -> str:
        return f"real-c{len(self.catalog_files)}-d{len(self.decoy_files)}-b{len(self.background_files)}-r{self.seed}"


AnyCorpus = Corpus | RealCorpus


@lru_cache(maxsize=4)
def _audio_in(folder: Path) -> tuple[Path, ...]:
    if not folder.is_dir():
        raise FileNotFoundError(f"No existe {folder}")
    return tuple(sorted(f for f in folder.rglob("*") if f.suffix.lower() in AUDIO_EXT))


def catalog_ids(c: AnyCorpus) -> list[int]:
    n = len(c.catalog_files) if isinstance(c, RealCorpus) else c.n_catalog
    return list(range(1, n + 1))


def decoy_ids(c: AnyCorpus) -> list[int]:
    """Ids negativos: nunca chocan con un track del catálogo."""
    n = len(c.decoy_files) if isinstance(c, RealCorpus) else c.n_decoys + c.n_siblings
    return [-(i + 1) for i in range(n)]


def real_file(track_id: int, c: RealCorpus) -> Path:
    return c.catalog_files[track_id - 1] if track_id > 0 else c.decoy_files[-track_id - 1]


@lru_cache(maxsize=256)
def spec_for(track_id: int, c: Corpus) -> synth.TrackSpec:
    base = c.seed * 100_000
    if track_id > 0:
        return synth.make_spec(base + track_id, TRACK_SECONDS)
    k = -track_id - 1
    if k < c.n_decoys:
        return synth.make_spec(base + 50_000 + k, TRACK_SECONDS)
    rng = np.random.default_rng(base + k)
    parent = int(rng.integers(1, c.n_catalog + 1))
    return synth.sibling_spec(base + 60_000 + k, spec_for(parent, c))


def bpm_for(track_id: int, c: AnyCorpus) -> float:
    return REAL_BPM if isinstance(c, RealCorpus) else spec_for(track_id, c).bpm


def sibling_parent(track_id: int, c: AnyCorpus) -> int | None:
    if isinstance(c, RealCorpus):
        return None
    k = -track_id - 1
    if track_id > 0 or k < c.n_decoys:
        return None
    return int(np.random.default_rng(c.seed * 100_000 + k).integers(1, c.n_catalog + 1))


def _decoded(path: Path, cache: Path) -> np.ndarray:
    """Audio a 16 kHz mono, decodificado una vez y guardado como int16."""
    key = hashlib.sha1(str(path.resolve()).encode()).hexdigest()[:16]
    out = cache / f"{key}-{path.stat().st_size}.npy"
    if out.exists():
        return np.load(out).astype(np.float32) / 32767
    x = load_pcm(path, synth.SR)
    cache.mkdir(parents=True, exist_ok=True)
    np.save(out, np.clip(x * 32767, -32768, 32767).astype(np.int16))
    return x


AUDIO_CACHE = Path(__file__).resolve().parents[1] / "data" / "audio-16k"


@lru_cache(maxsize=8)
def audio_16k(track_id: int, c: AnyCorpus) -> np.ndarray:
    if isinstance(c, RealCorpus):
        return _decoded(real_file(track_id, c), AUDIO_CACHE)
    return synth.render(spec_for(track_id, c))


def to_8k(x: np.ndarray) -> np.ndarray:
    return resample_poly(x, 1, 2).astype(np.float32)


def _background_audio(c: AnyCorpus):
    if isinstance(c, RealCorpus):
        for f in c.background_files:
            yield _decoded(f, AUDIO_CACHE)
    else:
        for k in range(c.n_background):
            yield synth.render(synth.make_spec(c.seed * 100_000 + 80_000 + k, TRACK_SECONDS))


def build_index(c: AnyCorpus, p: Params, cache_root: Path, log=print) -> Index:
    """Índice del catálogo + fondo, guardado en disco para no recalcularlo."""
    folder = cache_root / f"index-{p.algo_version}-{c.tag}"
    if (folder / "tracks.json").exists():
        return Index.load(folder, p)
    index = Index(p)
    for tid in catalog_ids(c):
        x = audio_16k(tid, c)
        h = fingerprint_signal(to_8k(x), p)
        if isinstance(c, RealCorpus):
            name, source = real_file(tid, c).stem, "real"
        else:
            name, source = f"Catálogo {tid:02d}", "synth"
        index.add(TrackInfo(tid, name, "ATKL", round(len(x) / synth.SR, 2),
                            len(h.hash), p.algo_version, source), h.hash, h.t_anchor, h.extra)
        log(f"  indexado {tid}/{len(catalog_ids(c))}")
    for x in _background_audio(c):
        index.add_background(fingerprint_signal(to_8k(x), p).hash)
    index.save(folder)
    return index
