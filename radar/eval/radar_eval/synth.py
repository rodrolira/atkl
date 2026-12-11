"""Tracks sintéticos de "Hard Techno" para el banco de pruebas.

No pretende sonar bien: pretende tener las propiedades que complican el
fingerprinting del género.
- Kick distorsionado, clap y hats salen de un banco COMPARTIDO entre todos
  los tracks, como un sample pack: generan picos idénticos en tracks distintos.
- Todo es loop: los patrones se repiten durante minutos.
- Lo único propio de cada track son los leads, stabs y la línea acid.
- Hay intros y outros solo de kick + hats, sin nada identificable.

Todo es determinista a partir de una semilla, así que los tracks no se guardan
en disco: se regeneran cuando hacen falta.
"""

from dataclasses import dataclass, field, replace
from functools import lru_cache

import numpy as np

SR = 16000
MINOR = (0, 2, 3, 5, 7, 8, 10)


def midi_hz(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


@dataclass(frozen=True)
class Motif:
    steps: tuple[int, ...]  # 16 pasos por compás, 2 compases: -1 = silencio
    wave: str  # "saw" | "square" | "fm"
    length_s: float
    octave: int


@dataclass(frozen=True)
class TrackSpec:
    seed: int
    bpm: float
    root: int  # nota MIDI base
    kick: int  # índice en el banco compartido
    lead1: Motif
    lead2: Motif
    stab: Motif
    acid: Motif
    sections: tuple[str, ...] = field(default=())
    duration_s: float = 300.0


# ---------------------------------------------------------------- sonidos
def _tone(freq: float, n: int, wave: str, rng_seed: int = 0) -> np.ndarray:
    t = np.arange(n) / SR
    if wave == "fm":
        mod = np.sin(2 * np.pi * freq * 2.0 * t) * 2.5 * np.exp(-t * 8)
        return np.sin(2 * np.pi * freq * t + mod)
    out = np.zeros(n)
    k_max = int((SR / 2) // freq)
    for k in range(1, min(k_max, 14) + 1):
        if wave == "square" and k % 2 == 0:
            continue
        out += np.sin(2 * np.pi * freq * k * t) / k
    return out


@lru_cache(maxsize=4096)
def _note(midi: int, wave: str, length_s: float) -> np.ndarray:
    n = int(length_s * SR)
    env = np.exp(-np.arange(n) / SR / (length_s / 3)) * np.minimum(1, np.arange(n) / 40)
    return (_tone(midi_hz(midi), n, wave) * env).astype(np.float32)


@lru_cache(maxsize=8)
def _kick(variant: int) -> np.ndarray:
    n = int(0.38 * SR)
    t = np.arange(n) / SR
    hi, lo = ((190, 48), (170, 52), (210, 45))[variant % 3]
    freq = lo + (hi - lo) * np.exp(-t * 30)
    body = np.sin(2 * np.pi * np.cumsum(freq) / SR) * np.exp(-t * 7)
    # La distorsión es lo que hace "hard" al kick: genera armónicos que suben
    # hasta los kHz y aparecen en TODOS los tracks que usan el mismo kick.
    return (np.tanh(5 * body) * 0.9).astype(np.float32)


@lru_cache(maxsize=4)
def _noise_hit(kind: str) -> np.ndarray:
    rng = np.random.default_rng({"hat": 1, "clap": 2, "riser": 3}[kind])
    if kind == "hat":
        n = int(0.05 * SR)
        x = np.diff(rng.standard_normal(n + 1)) * np.exp(-np.arange(n) / SR * 60)
    else:  # clap
        n = int(0.18 * SR)
        x = rng.standard_normal(n)
        x = np.convolve(x, np.hanning(9), "same") - np.convolve(x, np.hanning(31), "same")
        x *= np.exp(-np.arange(n) / SR * 18)
    return (0.5 * x / np.abs(x).max()).astype(np.float32)


# ---------------------------------------------------------------- spec
def _motif(rng: np.random.Generator, octave: int, density: float, wave=None) -> Motif:
    steps = tuple(
        int(rng.choice(len(MINOR) * 2)) if rng.random() < density else -1 for _ in range(32)
    )
    return Motif(
        steps=steps,
        wave=wave or str(rng.choice(["saw", "square", "fm"])),
        length_s=float(rng.uniform(0.08, 0.3)),
        octave=octave,
    )


SECTION_TEMPLATES = (
    ("intro", "groove", "lead1", "full", "break", "full2", "lead2", "outro"),
    ("intro", "lead1", "full", "full2", "break", "full", "lead1", "outro"),
    ("intro", "groove", "full2", "break", "full", "lead2", "full", "outro"),
)


def make_spec(seed: int, duration_s: float = 300.0) -> TrackSpec:
    rng = np.random.default_rng(seed)
    return TrackSpec(
        seed=seed,
        bpm=float(rng.uniform(145, 158)),
        root=int(rng.integers(45, 57)),
        kick=int(rng.integers(0, 3)),
        lead1=_motif(rng, octave=int(rng.integers(1, 3)), density=0.55),
        lead2=_motif(rng, octave=int(rng.integers(1, 3)), density=0.4),
        stab=_motif(rng, octave=1, density=0.2, wave="saw"),
        acid=_motif(rng, octave=0, density=0.75, wave="saw"),
        sections=SECTION_TEMPLATES[int(rng.integers(len(SECTION_TEMPLATES)))],
        duration_s=duration_s,
    )


def sibling_spec(seed: int, parent: TrackSpec) -> TrackSpec:
    """Señuelo difícil: comparte el lead1 y el kick con `parent`, todo lo demás cambia.

    Es lo más parecido a dos tracks que usan el mismo sample o el mismo riff.
    """
    own = make_spec(seed, parent.duration_s)
    return replace(own, lead1=parent.lead1, kick=parent.kick, root=parent.root)


# ---------------------------------------------------------------- render
LAYERS = {
    "intro": ("kick", "hat"),
    "groove": ("kick", "hat", "clap", "acid"),
    "lead1": ("kick", "hat", "clap", "lead1"),
    "lead2": ("kick", "hat", "acid", "lead2"),
    "full": ("kick", "hat", "clap", "acid", "lead1", "stab"),
    "full2": ("kick", "hat", "clap", "lead2", "stab"),
    "break": ("lead1", "stab"),
    "outro": ("kick", "hat"),
}


def _place(out: np.ndarray, sound: np.ndarray, at: int, gain: float) -> None:
    end = min(len(out), at + len(sound))
    if at < end:
        out[at:end] += gain * sound[: end - at]


def _play_motif(out, m: Motif, root: int, start: int, step_len: float, bar: int,
                gain: float, chord: bool = False) -> None:
    for s in range(16):
        degree = m.steps[(bar % 2) * 16 + s]
        if degree < 0:
            continue
        octave, idx = divmod(degree, len(MINOR))
        midi = root + 12 * (m.octave + octave) + MINOR[idx]
        at = start + int(s * step_len)
        for interval in (0, 3, 7) if chord else (0,):
            _place(out, _note(midi + interval, m.wave, m.length_s), at, gain)


def render(spec: TrackSpec) -> np.ndarray:
    """Audio mono float32 a 16 kHz."""
    n = int(spec.duration_s * SR)
    out = np.zeros(n, np.float32)
    beat = 60.0 / spec.bpm * SR
    step = beat / 4
    bar_len = 4 * beat
    n_bars = int(n // bar_len)
    per_section = max(1, n_bars // len(spec.sections))
    kick = _kick(spec.kick)
    for bar in range(n_bars):
        section = spec.sections[min(bar // per_section, len(spec.sections) - 1)]
        layers = LAYERS[section]
        start = int(bar * bar_len)
        for b in range(4):
            at = start + int(b * beat)
            if "kick" in layers:
                _place(out, kick, at, 0.9)
            if "hat" in layers:
                _place(out, _noise_hit("hat"), at + int(2 * step), 0.35)
            if "clap" in layers and b in (1, 3):
                _place(out, _noise_hit("clap"), at, 0.4)
        for name, gain in (("acid", 0.22), ("lead1", 0.3), ("lead2", 0.28), ("stab", 0.15)):
            if name in layers:
                _play_motif(out, getattr(spec, name), spec.root, start, step, bar, gain,
                            chord=name == "stab")
    peak = np.abs(out).max() or 1.0
    return np.tanh(1.5 * out / peak).astype(np.float32) * 0.9
