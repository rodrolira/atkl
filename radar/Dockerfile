# Worker de ATKL Radar (Railway). Se construye desde radar/:
#   docker build -t atkl-radar radar
FROM python:3.12-slim

# ffmpeg decodifica cualquier formato; ffprobe valida que el archivo sea audio.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.11.30 /uv /usr/local/bin/uv

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never

# Dependencias primero: si sólo cambia el código, esta capa queda en caché.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY src ./src
COPY eval/radar_eval ./eval/radar_eval
RUN uv sync --frozen --no-dev

# Sin root: el worker sólo escribe en /work (temporales y caché de fingerprints).
RUN useradd --system --uid 10001 radar && mkdir /work && chown radar /work
USER radar

ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1 RADAR_WORKDIR=/work PORT=8080
EXPOSE 8080
CMD ["radar", "worker"]
