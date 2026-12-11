"""Arma sets de DJ sintéticos con ground truth.

Cada "slot" es un track que suena entre dos crossfades:

    slot i     |--fade in X_i--|--------- cuerpo ---------|--fade out X_i+1--|
    slot i+1                                               |--fade in X_i+1-- ...

- Tempo: el DJ lo cambia hasta ±max_tempo. Sin keylock (vinilo) el tono
  sube con el tempo (asetrate de ffmpeg); con keylock se estira sin cambiar
  el tono (rubberband de ffmpeg).
- Pitch: en la condición "pitch" se transpone ±2 semitonos sin tocar el tempo.
- Bass swap: el track que entra suena sin graves (HPF 200 Hz) hasta la mitad
  del crossfade, y el que sale los pierde desde esa mitad. Es lo que hace un
  DJ con el EQ para que no choquen los dos kicks.
- Loops: a veces el DJ repite 4 compases.

Ground truth: un track "suena" mientras su ganancia supera -20 dB (0,1 en
amplitud). Con fades lineales, eso es desde el 10 % del fade in hasta el 90 %
del fade out. Eso sirve para emparejar detecciones con la verdad.

Para el error de timestamp, en cambio, un borde dentro de un crossfade no
tiene un instante verdadero: el track que entra está tapado por el que sale y
muchas veces suena sólo su intro de percusión, que no lo identifica. Por eso
cada borde trae su intervalo (`start_lo`..`start_hi`, `end_lo`..`end_hi`):
el fade completo, o un punto si es un corte seco.
"""

import subprocess
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

from radar.audio import _ffmpeg

from . import catalog
from .synth import SR

AUDIBLE = 0.1  # -20 dB


@dataclass(frozen=True)
class SetConfig:
    minutes: float
    catalog_share: float = 0.5
    max_tempo: float = 0.08
    min_tempo: float = 0.0  # >0: |tempo| entre min y max (p. ej. fuera de la grilla de v1)
    keylock_share: float = 0.5
    pitch_semitones: float = 0.0  # >0: modo "pitch", transpone ±este valor
    loop_share: float = 0.0
    only_decoys: bool = False


@dataclass(frozen=True)
class Segment:
    track_id: int
    is_catalog: bool
    start_s: float
    end_s: float
    tempo_ratio: float
    pitch_semitones: float
    mode: str
    source_pos_s: float
    start_lo: float
    start_hi: float
    end_lo: float
    end_hi: float


def ffmpeg_filter(x: np.ndarray, af: str) -> np.ndarray:
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp) / "in.wav", Path(tmp) / "out.wav"
        sf.write(src, x, SR, subtype="FLOAT")
        cmd = [_ffmpeg("ffmpeg"), "-nostdin", "-v", "error", "-y", "-i", str(src),
               "-af", af, "-ar", str(SR), "-ac", "1", str(dst)]
        subprocess.run(cmd, check=True)
        y, _ = sf.read(dst, dtype="float32")
    return y


def transform(x: np.ndarray, mode: str, ratio: float, semitones: float) -> np.ndarray:
    if mode == "vinilo":
        return ffmpeg_filter(x, f"asetrate={SR * ratio:.3f},aresample={SR}")
    if mode == "keylock":
        return ffmpeg_filter(x, f"rubberband=tempo={ratio:.5f}")
    if mode == "pitch":
        return ffmpeg_filter(x, f"rubberband=pitch={2 ** (semitones / 12):.5f}")
    return x


def _fit(y: np.ndarray, n: int) -> np.ndarray:
    return y[:n] if len(y) >= n else np.r_[y, np.zeros(n - len(y), np.float32)]


def _dj_loop(y: np.ndarray, bpm: float, rng: np.random.Generator) -> np.ndarray:
    """Repite 4 compases a mitad del slot (y recorta para mantener el largo)."""
    bars4 = int(4 * 4 * 60 / bpm * SR)
    if len(y) < 4 * bars4:
        return y
    at = int(rng.integers(len(y) // 3, len(y) // 2))
    return np.r_[y[: at + bars4], y[at : len(y) - bars4]]


def build_set(cfg: SetConfig, corpus: catalog.AnyCorpus, seed: int):
    """Devuelve (audio 16 kHz, lista de Segment)."""
    rng = np.random.default_rng(seed)
    total = int(cfg.minutes * 60 * SR)
    mix = np.zeros(total, np.float32)
    hp = butter(2, 200, "highpass", fs=SR, output="sos")
    truth: list[Segment] = []
    cursor, prev_fade, last = 0, 0, None
    while cursor < total - 60 * SR:
        if cfg.only_decoys or rng.random() >= cfg.catalog_share:
            choices = [t for t in catalog.decoy_ids(corpus) if t != last]
        else:
            choices = [t for t in catalog.catalog_ids(corpus) if t != last]
        tid = int(rng.choice(choices))
        last = tid
        if cfg.pitch_semitones:
            mode, ratio = "pitch", 1.0
            semis = float(rng.choice([-1, 1]) * rng.uniform(0.5, 1.0) * cfg.pitch_semitones)
        else:
            if cfg.min_tempo:
                ratio = float(1 + rng.choice([-1, 1]) * rng.uniform(cfg.min_tempo, cfg.max_tempo))
            else:  # rama aparte: no cambia la secuencia aleatoria de los sets ya generados
                ratio = float(1 + rng.uniform(-cfg.max_tempo, cfg.max_tempo))
            mode = "keylock" if rng.random() < cfg.keylock_share else "vinilo"
            semis = 12 * np.log2(ratio) if mode == "vinilo" else 0.0
        bpm = catalog.bpm_for(tid, corpus) * ratio
        audio = catalog.audio_16k(tid, corpus)
        # Un master corto no alcanza para un slot largo: se acorta el cuerpo para
        # que fade in + cuerpo + fade out (≤ 1,45 cuerpo) quepan en el master.
        room = max(0.0, (len(audio) - 2 * SR) / ratio - prev_fade)
        body = min(rng.uniform(120, 200) * SR, 0.6 * room)
        fade_out = int(min(rng.choice([16, 32, 64]) * 4 * 60 / bpm * SR, 0.45 * body))
        dur = int(prev_fade + body + fade_out)
        src_len = int(dur * ratio) + SR
        pos = int(rng.integers(0, max(1, len(audio) - src_len)))
        y = _fit(transform(audio[pos : pos + src_len], mode, ratio, semis), dur)
        if rng.random() < cfg.loop_share:
            y = _dj_loop(y, bpm, rng)
        # Bass swap: sin graves la primera mitad del fade in y la segunda del fade out.
        y_hp = sosfilt(hp, y).astype(np.float32)
        no_bass = np.zeros(dur, bool)
        no_bass[: prev_fade // 2] = True
        no_bass[dur - fade_out // 2 :] = True
        y = np.where(no_bass, y_hp, y)
        gain = np.ones(dur, np.float32)
        if prev_fade:
            gain[:prev_fade] = np.linspace(0, 1, prev_fade)
        gain[dur - fade_out :] = np.linspace(1, 0, fade_out)
        end = min(total, cursor + dur)
        mix[cursor:end] += (y * gain)[: end - cursor]
        start_s = (cursor + AUDIBLE * prev_fade) / SR
        end_s = min(end, cursor + dur - AUDIBLE * fade_out) / SR
        truth.append(Segment(
            tid, tid > 0, round(start_s, 2), round(end_s, 2), round(ratio, 4),
            round(float(semis), 3), mode, round(pos / SR, 2),
            start_lo=round(cursor / SR, 2), start_hi=round((cursor + prev_fade) / SR, 2),
            end_lo=round(min(end, cursor + dur - fade_out) / SR, 2), end_hi=round(end / SR, 2),
        ))
        cursor += dur - fade_out
        prev_fade = fade_out
    return mix / max(1e-9, np.abs(mix).max()) * 0.9, truth


def truth_to_json(truth: list[Segment]) -> list[dict]:
    return [asdict(s) for s in truth]
