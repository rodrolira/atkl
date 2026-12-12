"""Decodificación con ffmpeg, por bloques.

ffmpeg convierte cualquier formato (MP3, WAV, FLAC, AAC) a PCM mono de 16 bits
a la frecuencia pedida y lo escribe por stdout. Leemos de a pedazos: un set de
2 h a 8 kHz son 115 MB en int16, y no hace falta tenerlos todos a la vez.
"""

import json
import shutil
import subprocess
import tempfile
from collections.abc import Iterator
from pathlib import Path

import numpy as np

CHUNK_SECONDS = 10
PROBE_TIMEOUT_S = 60
CONVERT_TIMEOUT_S = 600
# Sólo archivos locales: un .m3u8 o un "concat" disfrazado de audio no puede
# hacer que ffmpeg abra URLs ni otros protocolos.
INPUT_GUARD = ["-protocol_whitelist", "file"]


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
        _ffmpeg("ffprobe"), "-v", "error", *INPUT_GUARD, "-select_streams", "a:0",
        "-show_entries", "stream=codec_type:format=duration", "-of", "json", str(path),
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=PROBE_TIMEOUT_S)
    except subprocess.TimeoutExpired as e:
        raise AudioError(f"ffprobe tardó más de {PROBE_TIMEOUT_S} s con {path}") from e
    if result.returncode != 0:
        raise AudioError(f"ffprobe no pudo leer {path}: {result.stderr.strip()}")
    info = json.loads(result.stdout or "{}")
    if not info.get("streams"):
        raise AudioError(f"{path} no tiene pista de audio")
    return float(info.get("format", {}).get("duration") or 0.0)


def stream_pcm(path: str | Path, sample_rate: int) -> Iterator[np.ndarray]:
    """Entrega el audio como float32 mono en [-1, 1], en pedazos de ~10 s."""
    cmd = [
        _ffmpeg("ffmpeg"), "-nostdin", "-v", "error", *INPUT_GUARD, "-i", str(path),
        "-ac", "1", "-ar", str(sample_rate), "-f", "s16le", "-",
    ]
    chunk_bytes = CHUNK_SECONDS * sample_rate * 2
    # stderr a un archivo, no a un pipe: con un archivo corrupto ffmpeg puede
    # escribir más de 64 KB de errores, llenar el pipe que nadie lee y colgarse.
    err = tempfile.TemporaryFile()
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err)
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
        if proc.wait() != 0:
            err.seek(0)
            stderr = err.read(4000).decode(errors="replace")
            raise AudioError(f"ffmpeg falló con {path}: {stderr.strip()}")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        proc.stdout.close()
        err.close()


def to_mono_flac(src: str | Path, dest: str | Path, sample_rate: int = 22050) -> Path:
    """La copia que guarda Radar de cada master: mono, 22,05 kHz, sin pérdida (~10 MB por track)."""
    cmd = [_ffmpeg("ffmpeg"), "-nostdin", "-v", "error", "-y", *INPUT_GUARD, "-i", str(src),
           "-vn", "-ac", "1", "-ar", str(sample_rate), "-c:a", "flac", str(dest)]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=CONVERT_TIMEOUT_S)
    except subprocess.TimeoutExpired as e:
        raise AudioError(f"ffmpeg tardó más de {CONVERT_TIMEOUT_S} s convirtiendo {src}") from e
    if result.returncode != 0:
        raise AudioError(f"ffmpeg no pudo convertir {src}: {result.stderr.strip()}")
    return Path(dest)


def cut_clip(src: str | Path, dest: str | Path, start_s: float, seconds: float) -> Path:
    """Clip de evidencia: un tramo del set original en MP3 192 kbps (~700 KB por 30 s).

    Sale del archivo subido, no de la copia mono de 16 kHz que usa el motor:
    es lo que se manda a prensa y tiene que sonar como el set.
    """
    cmd = [_ffmpeg("ffmpeg"), "-nostdin", "-v", "error", "-y", *INPUT_GUARD,
           "-ss", f"{start_s:.3f}", "-t", f"{seconds:.3f}", "-i", str(src),
           "-vn", "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", "192k", str(dest)]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=PROBE_TIMEOUT_S)
    except subprocess.TimeoutExpired as e:
        raise AudioError(f"ffmpeg tardó más de {PROBE_TIMEOUT_S} s cortando un clip de {src}") from e
    if result.returncode != 0:
        raise AudioError(f"ffmpeg no pudo cortar el clip: {result.stderr.strip()}")
    return Path(dest)


def load_pcm(path: str | Path, sample_rate: int) -> np.ndarray:
    """Todo el archivo en memoria. Solo para tracks, no para sets."""
    chunks = list(stream_pcm(path, sample_rate))
    return np.concatenate(chunks) if chunks else np.zeros(0, np.float32)
