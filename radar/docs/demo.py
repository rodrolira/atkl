"""Genera las figuras de COMO-FUNCIONA.md con el motor real y audio sintético.

    uv run python docs/demo.py

Escribe docs/img/*.png. Es determinista: misma semilla, mismas figuras.
"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap  # noqa: E402
from scipy.signal import resample_poly  # noqa: E402

from radar.hashing import pair_hashes  # noqa: E402
from radar.index import Index, TrackInfo, fingerprint_signal  # noqa: E402
from radar.params import DEFAULT as P  # noqa: E402
from radar.spectrum import band_centers, log_spectrogram, n_bands, peaks_from_signal  # noqa: E402
from radar_eval.synth import make_spec, render  # noqa: E402

OUT = Path(__file__).parent / "img"

# Paleta: slots categóricos 1 y 2, rampa azul secuencial, tintas de texto.
BLUE, ORANGE = "#257de0", "#f47230"
INK, INK2, GRID, AXIS = "#191919", "#666666", "#e7e7e7", "#c2c2c2"
RAMP = LinearSegmentedColormap.from_list("azul", ["#ffffff", "#cce3fd", "#84b9f3", "#257de0", "#0e3d7e"])

plt.rcParams.update({
    "figure.dpi": 150, "savefig.bbox": "tight", "font.size": 9,
    "text.color": INK, "axes.labelcolor": INK2, "axes.edgecolor": AXIS,
    "xtick.color": INK2, "ytick.color": INK2, "axes.spines.top": False,
    "axes.spines.right": False, "axes.titlesize": 10, "axes.titleweight": "bold",
    "axes.titlelocation": "left", "legend.frameon": False,
})


def track(seed: int) -> np.ndarray:
    """Un track sintético de 90 s, a 8 kHz como lo ve el motor."""
    return resample_poly(render(make_spec(seed, duration_s=90)), 1, 2).astype(np.float32)


def noisy(x: np.ndarray, snr_db: float, seed: int = 0) -> np.ndarray:
    noise = np.random.default_rng(seed).standard_normal(len(x)).astype(np.float32)
    return x + noise * np.sqrt(np.mean(x**2) / 10 ** (snr_db / 10) / np.mean(noise**2))


def seconds(frames):
    return P.frame_to_seconds(np.asarray(frames))


def fig_constellation(x: np.ndarray) -> None:
    a, b = int(30 * P.sample_rate), int(36 * P.sample_rate)
    s = log_spectrogram(x[a:b], P)
    pk = peaks_from_signal(x[a:b], P)
    hz = band_centers(P)
    fig, ax = plt.subplots(figsize=(6.5, 3))
    ax.imshow(s.T, origin="lower", aspect="auto", cmap=RAMP, vmin=s.max() - 60, vmax=s.max(),
              extent=(0, seconds(len(s)), 0, n_bands(P)))
    ax.scatter(seconds(pk.t), pk.f, s=14, c=ORANGE, edgecolors="white", linewidths=0.6)
    ticks = list(range(0, n_bands(P), 36))
    ax.set_yticks(ticks, [f"{hz[t]:.0f}" for t in ticks])
    ax.set_xlabel("segundos")
    ax.set_ylabel("Hz (escala logarítmica)")
    ax.set_title(f"Espectrograma de 6 s y sus picos (puntos naranjos, {len(pk.t) / 6:.0f} por segundo)")
    fig.savefig(OUT / "constelacion.png")
    plt.close(fig)


def fig_pairs(x: np.ndarray) -> None:
    a = int(30 * P.sample_rate)
    pk = peaks_from_signal(x[a : a + 3 * P.sample_rate], P)
    t, f = np.asarray(pk.t), np.asarray(pk.f)
    i = int(np.argmin(np.abs(t - 25) + np.abs(f - 90) / 4))  # un ancla cerca del centro
    zone = (t > t[i] + P.dt_min) & (t <= t[i] + P.dt_max) & (np.abs(f - f[i]) <= P.df_max)
    targets = np.flatnonzero(zone)[: P.fanout]
    fig, ax = plt.subplots(figsize=(6.5, 3))
    ax.add_patch(plt.Rectangle((t[i] + P.dt_min, f[i] - P.df_max), P.dt_max - P.dt_min, 2 * P.df_max,
                               facecolor="#cce3fd", edgecolor=BLUE, linewidth=1, label="zona de destino"))
    ax.scatter(t, f, s=10, c=AXIS, label="otros picos")
    for k in targets:
        ax.plot([t[i], t[k]], [f[i], f[k]], color=BLUE, linewidth=1.2)
    ax.scatter(t[targets], f[targets], s=22, c=BLUE, edgecolors="white", linewidths=0.6,
               label=f"{len(targets)} destinos = {len(targets)} hashes", zorder=3)
    ax.scatter([t[i]], [f[i]], s=60, c=ORANGE, edgecolors="white", linewidths=0.8, label="ancla", zorder=4)
    ax.set_xlabel("cuadro (32 ms)")
    ax.set_ylabel("banda (1/3 de semitono)")
    ax.set_title("Un ancla se empareja con los primeros picos de su zona")
    ax.legend(loc="upper left", bbox_to_anchor=(1, 1), labelcolor=INK)
    fig.savefig(OUT / "pares.png")
    plt.close(fig)


def offsets(query: np.ndarray, index: Index, track_id: int, scale: float = 1.0, shift: float = 0.0):
    pk = peaks_from_signal(query, P)
    h = pair_hashes(pk.t, pk.f, P, scale, shift, n_bands(P) - 1)
    m = index.lookup(h.hash)
    sel = m.track == track_id
    return seconds(m.t_ref[sel]) - seconds(h.t_anchor[m.query[sel]])


def hist_panels(path: Path, title: str, panels: list[tuple[str, np.ndarray, str]], true_offset: float) -> None:
    """Histogramas de desfase lado a lado, misma escala vertical."""
    bins = np.arange(-5, 95, P.offset_bin_frames / P.frames_per_second)
    fig, axes = plt.subplots(1, len(panels), figsize=(6.5, 2.8), sharey=True, layout="constrained")
    for ax, (label, off, color) in zip(axes, panels):
        counts, edges = np.histogram(off, bins)
        ax.vlines(edges[:-1], 0, counts, color=color, linewidth=1.2)
        ax.set_title(f"{label} · máximo {counts.max()}", fontsize=9, fontweight="normal")
        ax.set_xlabel("desfase master − set (s)")
        ax.grid(axis="y", color=GRID, linewidth=0.6)
        ax.set_axisbelow(True)
        top = counts.max()
        if top > 100:  # anotar el pico real y los ecos del loop
            ax.annotate(f"desfase real ({true_offset:.0f} s)", (true_offset, top), (true_offset + 6, top * 0.95),
                        fontsize=8, color=INK2, arrowprops={"arrowstyle": "-", "color": INK2, "lw": 0.6})
            ax.text(62, top * 0.55, "los otros picos son\nel mismo loop repetido", fontsize=8, color=INK2)
    axes[0].set_ylabel("coincidencias por bin de 128 ms")
    fig.suptitle(title, x=0.01, ha="left", fontsize=10, fontweight="bold")
    fig.savefig(path)
    plt.close(fig)


def main() -> None:
    OUT.mkdir(exist_ok=True)
    a, b = track(11), track(12)
    fig_constellation(a)
    fig_pairs(a)

    index = Index(P)
    for tid, x in ((1, a), (2, b)):
        h = fingerprint_signal(x, P)
        index.add(TrackInfo(tid, f"track {tid}", "demo", len(x) / P.sample_rate, len(h.hash), P.algo_version, "demo"),
                  h.hash, h.t_anchor, h.extra)

    # 20 s del track 1 desde el segundo 40, con ruido a 5 dB de SNR.
    sr = P.sample_rate
    query = noisy(a[40 * sr : 60 * sr], snr_db=5)
    hist_panels(OUT / "histograma.png", "20 s del track 1 con ruido, contra dos tracks del índice", [
        ("contra el track 1 (sí suena)", offsets(query, index, 1), BLUE),
        ("contra el track 2 (no suena)", offsets(query, index, 2), AXIS),
    ], true_offset=40)

    # El DJ sube el track 1 un 4 % sin keylock: resampleo 25/26.
    fast = resample_poly(a, 25, 26).astype(np.float32)
    query = noisy(fast[int(40 / 1.04 * sr) : int(60 / 1.04 * sr)], snr_db=5)
    hist_panels(OUT / "tempo.png", "El mismo fragmento con el tempo subido un 4 % (vinilo)", [
        ("sin corregir", offsets(query, index, 1), AXIS),
        ("corregido: ×1,04 y −2 bandas", offsets(query, index, 1, 1.04, -P.bands_per_octave * np.log2(1.04)), BLUE),
    ], true_offset=40)
    print(f"Figuras en {OUT}")


if __name__ == "__main__":
    main()
