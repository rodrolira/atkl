"""Decodificación con ffmpeg, por bloques.

ffmpeg convierte cualquier formato (MP3, WAV, FLAC, AAC) a PCM mono de 16 bits
a la frecuencia pedida y lo escribe por stdout. Leemos de a pedazos: un set de
2 h a 8 kHz son 115 MB en int16, y no hace falta tenerlos todos a la vez.
"""

import json
import shutil
import subprocess
from collections.abc import Iterator
from pathlib import Path

import numpy as np

CHUNK_SECONDS = 10


class AudioError(RuntimeError):
    """El archivo no se pudo leer como audio."""


def _ffmpeg(binary: str) -> str:
    path = shutil.which(binary)
    if not path:
        raise AudioError(
            f"No encuentro {binary}. En Windows: winget install --id Gyan.FFmpeg -e"
        )
    return path


def probe_duration(path: str | Path) -> float:
    """Duración en segundos según ffprobe. Falla si el archivo no es audio."""
    cmd = [
        _ffmpeg("ffprobe"), "-v", "error", "-select_streams", "a:0",
        "-show_entries", "stream=codec_type:format=duration", "-of", "json", str(path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise AudioError(f"ffprobe no pudo leer {path}: {result.stderr.strip()}")
    info = json.loads(result.stdout or "{}")
    if not info.get("streams"):
        raise AudioError(f"{path} no tiene pista de audio")
    return float(info.get("format", {}).get("duration") or 0.0)


def stream_pcm(path: str | Path, sample_rate: int) -> Iterator[np.ndarray]:
    """Entrega el audio como float32 mono en [-1, 1], en pedazos de ~10 s."""
    cmd = [
        _ffmpeg("ffmpeg"), "-nostdin", "-v", "error", "-i", str(path),
        "-ac", "1", "-ar", str(sample_rate), "-f", "s16le", "-",
    ]
    chunk_bytes = CHUNK_SECONDS * sample_rate * 2
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        leftover = b""
        while True:
            data = proc.stdout.read(chunk_bytes)
            if not data:
                break
            data = leftover + data
            usable = len(data) - len(data) % 2
            leftover = data[usable:]
            yield np.frombuffer(data[:usable], dtype="<i2").astype(np.float32) / 32768.0
        stderr = proc.stderr.read().decode(errors="replace")
        if proc.wait() != 0:
            raise AudioError(f"ffmpeg falló con {path}: {stderr.strip()}")
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.stdout.close()
        proc.stderr.close()


def load_pcm(path: str | Path, sample_rate: int) -> np.ndarray:
    """Todo el archivo en memoria. Solo para tracks, no para sets."""
    chunks = list(stream_pcm(path, sample_rate))
    return np.concatenate(chunks) if chunks else np.zeros(0, np.float32)
