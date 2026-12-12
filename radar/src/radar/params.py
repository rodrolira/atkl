"""Parámetros del algoritmo, todos en un solo lugar.

Cada combinación tiene un `algo_version`: si cambia algo que afecta a los
hashes, sube la versión y los tracks se reindexan sin tocar las detecciones
viejas (que guardan la versión con que se hicieron). COMO-FUNCIONA.md explica
de dónde sale cada valor.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Params:
    algo_version: str = "v1.0"
    algo: str = "v1"  # "v1": pares + grilla de variantes; "v2": tríos invariantes

    # --- Señal ---
    sample_rate: int = 8000  # banda útil hasta 4 kHz: medios, donde están los leads
    n_fft: int = 1024  # 128 ms: resolución de 7,8 Hz
    hop: int = 256  # 32 ms -> 31,25 cuadros por segundo

    # --- Eje de frecuencia logarítmico ---
    f_min: float = 150.0  # bajo esto: kick y rumble, iguales entre tracks
    f_max: float = 3800.0
    bands_per_octave: int = 36  # 1/3 de semitono por banda

    # --- Picos ---
    whiten_seconds: float = 3.0  # media móvil por banda: anula EQ y filtros lentos
    peak_half_bands: int = 6  # vecindario del máximo local (±2 semitonos)
    peak_half_frames: int = 6  # ±190 ms
    peak_min_db: float = 3.0  # el pico debe sobresalir de la media de su banda
    floor_db: float = 60.0  # descarta lo que esté 60 dB bajo el máximo del bloque
    peaks_per_second: int = 20

    # --- Hashes de pares ---
    fanout: int = 8
    dt_min: int = 2  # cuadros
    dt_max: int = 40  # 1,28 s
    df_max: int = 36  # ±1 octava, en bandas

    # --- Hashes de tríos (v2) ---
    v2_targets: int = 5  # primeros picos de la zona; tríos = pares de ellos (10)
    v2_dt_max: int = 48  # cuadros entre el primer y el tercer pico (1,5 s)
    v2_ratio_bins: int = 32  # cuantización de (t2 - t1) / (t3 - t1)
    v2_offset_bin_frames: int = 8  # el tempo por coincidencia es ruidoso: bins de 256 ms
    v2_scale_min: float = 0.80  # tempo máximo que se acepta (±20-25 %)
    v2_scale_max: float = 1.25
    v2_max_shift_bands: int = 9  # ±3 semitonos

    # --- Streaming ---
    block_seconds: float = 30.0
    block_pad_seconds: float = 2.0

    # --- Stop list ---
    # Un hash presente en muchos tracks distintos es contenido compartido (el
    # mismo kick, el mismo clap de un sample pack) y no identifica a nadie.
    stop_min_tracks: int = 3
    stop_track_fraction: float = 0.05

    # --- Búsqueda ---
    max_hits_per_hash: int = 200  # techo de filas por hash en una búsqueda
    window_seconds: float = 10.0
    offset_bin_frames: int = 4  # 128 ms
    tempo_min: float = 0.90
    tempo_max: float = 1.10
    tempo_step: float = 0.01
    pitch_max_bands: int = 6  # ±2 semitonos

    # --- Decisión ---
    window_min_score: int = 20  # coincidencias alineadas mínimas por ventana
    # ...y además N veces el "piso de ruido" de esa ventana: el percentil 90
    # del puntaje de todos los tracks del catálogo en el mismo momento del set.
    window_min_ratio: float = 3.5
    floor_quantile: float = 0.9
    segment_min_windows: int = 3  # ~30 s
    segment_max_gap: int = 2  # ventanas vacías toleradas dentro de un segmento
    segment_min_score: int = 60  # suma de coincidencias del segmento
    # Histéresis: un segmento ya confirmado por ventanas fuertes se extiende
    # por ventanas vecinas más débiles del mismo track (el fade in y el fade
    # out, donde el otro track tapa a este). No crea segmentos nuevos.
    extend_min_score: int = 8
    extend_min_ratio: float = 1.5

    @property
    def frames_per_second(self) -> float:
        return self.sample_rate / self.hop

    def frame_to_seconds(self, frames):
        """Centro temporal de un cuadro, en segundos."""
        return (frames * self.hop + self.n_fft / 2) / self.sample_rate


DEFAULT = Params()
# v2 separa mucho más (ruido ≤ 10 coincidencias por ventana contra ~60 de un
# track que suena), pero las mezclas de dos tracks dan ráfagas de hasta 48.
# Umbral calibrado con los masters reales: 35 da 0 FP sin perder recall.
V2 = Params(algo="v2", algo_version="v2.1", window_min_score=35)

# Lo que usa el worker en producción (decisión de la Fase 2: v2 por defecto).
CURRENT = V2
