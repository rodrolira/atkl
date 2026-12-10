# ATKL Radar: plan (Fase 0)

> Estado: **borrador para aprobar**. Nada de código hasta tu OK.
> Fecha: 2026-12-10. Las cifras marcadas como *hipótesis* se confirman con el
> banco de pruebas de la Fase 1; si no se cumplen, lo digo con la tabla delante.

---

## 1. Lo que encontré en el repo y choca con el prompt

Antes de diseñar, cuatro cosas del repo que cambian decisiones:

| El prompt dice | El repo dice | Consecuencia |
|---|---|---|
| "Archivos: AWS S3" | `.env.example`: *"el proyecto NO usa AWS/S3… no hay SDK de AWS instalado y el bucket `atkl` no existe"*. Las claves AWS viejas quedaron en el historial de git (SECURITY-AUDIT #0). | Hay que crear almacenamiento de objetos **desde cero**, con credenciales nuevas. Ver decisión D1 (propongo Cloudflare R2, que usa la API de S3). |
| "Deploy: Vercel serverless (`@vercel/node`)" | La API corre en **Render free** (`render.yaml`, auditoría: `atkl-api.onrender.com`). Vercel sirve el front y un proxy de caché (`client/api/cache`). El README está desactualizado. | No cambia mucho: igual ningún audio pasa por Express (Render free duerme a los 15 min, tiene 512 MB y `express.json` está limitado a 1 MB). El primer request del panel después de dormir tarda ~28 s. |
| "Hoy no existe un modelo de tracks" | Existe `Discography` (`discography.model.js`): una fila por track con `title`, `artist`, `release_title`, `catalogue`, pero **sin FK** a `Release`. | Propongo no depender de ella (no está enlazada y no sé qué tan limpia está). `radar_tracks` enlaza a `releases` por FK. Ver D8. |
| Postgres "plan actual" | `DATABASE_URL` apunta a Neon (host `verceldb`). **Neon free: 1 GB por proyecto, 100 CU-h de cómputo al mes y autosuspensión a los 5 min (no se puede desactivar).** | Dos consecuencias grandes: los fingerprints no caben en Neon (sección 4) y un worker que consulta la cola 24/7 mantiene el cómputo despierto (~0,25 CU × 730 h ≈ 182 CU-h > 100). Ver D2. |

---

## 2. Arquitectura

```
                    ┌─────────────────────── Render (free) ───────────────────────┐
Panel admin ──JWT──►│ Express: /api/radar/*  (CRUD, URLs firmadas, encola, lee)  │
(Vercel, React)     └──────┬──────────────────────────────┬───────────────────────┘
     │                     │ INSERT radar_jobs            │ POST /wake (token, sin datos)
     │ PUT firmado         ▼                              ▼
     │              Neon Postgres (free)          Railway: worker Python (radar/)
     ▼               tablas radar_* (metadatos)   ├─ duerme cuando no hay trabajo
  R2 / S3 privado ◄───────────────────────────────┤─ índice de fingerprints en RAM (numpy)
  masters/ sets/ fingerprints/ clips/             └─ ffmpeg + motor DSP + CLI
```

### Flujo de un set
1. El admin pide `POST /api/radar/sets/upload-url`. Express valida tipo y tamaño y devuelve una URL **PUT firmada** (15 min) con `Content-Type` y `Content-Length` firmados, así el bucket rechaza un archivo distinto del declarado.
2. El navegador sube directo al bucket con barra de progreso (XHR `upload.onprogress`). Multipart solo sobre 500 MB (WAV).
3. `POST /api/radar/sets/:id/scan`: Express inserta el job y "toca el timbre" del worker (D2).
4. El worker toma el job con `SELECT … FOR UPDATE SKIP LOCKED`, descarga el audio, valida el formato real con `ffprobe` (no confía en la extensión), procesa en streaming, escribe el progreso cada ~2 % y las detecciones.
5. El panel hace polling de `GET /api/radar/jobs/:id` cada 5 s.

### Por qué un "timbre" y no polling a la base (D2)
El worker podría preguntarle a Postgres "¿hay trabajo?" cada pocos segundos, pero cada consulta despierta el cómputo de Neon y el plan free se agota. La alternativa barata es que Express, después de encolar, haga `POST https://<worker>/wake` con un token compartido (`RADAR_WAKE_TOKEN`, comparado en tiempo constante). Ese endpoint **no recibe ni devuelve datos**: solo despierta el bucle, que igual lee el trabajo desde la base. Con el modo *Serverless* de Railway el contenedor duerme cuando no hay tráfico y el timbre lo despierta, así que el worker inactivo cuesta casi cero.
Es una pequeña desviación del "Python no expone HTTP en v1": por eso es decisión abierta. Si falla el timbre (cold boot de Railway puede dar 502), el job queda `queued` y el panel muestra "Reintentar", que vuelve a tocarlo.

### Redis
No hace falta. La cola tiene, como mucho, decenas de jobs por semana; `SKIP LOCKED` sobra. Redis sería otro servicio siempre encendido que pagar y vigilar.

---

## 3. Esquema de datos

**Quién manda sobre el esquema (D4).** Propongo que las tablas `radar_*` las definan **modelos Sequelize** en `server/src/models/radar/` y las cree el mismo `sequelize.sync()` que ya arranca el server. Python las usa con SQL directo (`psycopg`). Razones: es lo que el proyecto ya hace, no suma herramientas y la FK a `releases` queda real.
Costo conocido: `sync({force:false})` no altera tablas existentes, así que agregar una columna después requiere un script como `server/scripts/team-columnas.js`, igual que hoy. Para que Python y Sequelize no se desalineen, uso `VARCHAR` con validación (Zod / Python) en vez de `ENUM` de Postgres, que con `sync` son difíciles de cambiar. Un test de contrato en pytest compara las columnas reales de la base con las que usa el worker.
**Los fingerprints no van en Postgres** (sección 4).

```
radar_tracks
  id, release_id → releases.id (ON DELETE SET NULL)
  title, artist_credit         -- texto histórico, sobrevive a borrar el release
  isrc NULL, duration_s, bpm NULL, musical_key NULL
  master_key NULL              -- objeto original (opcional, D5)
  audio_key                    -- copia mono 22,05 kHz FLAC, lo que usa el motor
  status: pending|indexing|indexed|failed, error NULL
  n_hashes, algo_version       -- versión con la que está indexado HOY
  created_at, updated_at

radar_djs
  id, name, instagram_url, soundcloud_url, ra_url, country (ISO-2), timestamps

radar_sets
  id, title, dj_id → radar_djs (SET NULL), event, played_on DATE
  source_url NULL              -- texto a mano, se valida http(s) como safeExternalUrl
  audio_key NULL               -- NULL cuando el audio se borró
  size_bytes, duration_s, status: uploaded|queued|scanning|done|failed
  delete_audio_after_scan BOOL, audio_deleted_at NULL
  timestamps

radar_detections
  id, set_id → radar_sets (CASCADE), track_id → radar_tracks (RESTRICT)
  start_s, end_s, confidence, tempo_ratio, pitch_semitones, n_matches
  algo_version                 -- con qué versión se detectó
  review_status: pendiente|confirmada|descartada, reviewed_by → admins, reviewed_at
  clip_key NULL                -- clip de evidencia de 30 s
  timestamps
  índices: (set_id), (track_id, review_status)

radar_jobs
  id BIGSERIAL, type: index_track|scan_set|reindex_all|export_clip
  payload JSONB, status: queued|running|done|failed
  progress SMALLINT 0-100, attempts, max_attempts (3), error NULL
  created_at, started_at, heartbeat_at, finished_at
  índice parcial: (created_at) WHERE status = 'queued'
```

**Versionado del algoritmo.** Cada conjunto de parámetros tiene un `algo_version` (ej. `v1.0`). Reindexar escribe los fingerprints nuevos en `fingerprints/<versión>/<track_id>.npz` sin tocar los viejos. Solo cuando terminan todos los tracks se actualiza `radar_tracks.algo_version`. Las detecciones guardan su versión: reescanear un set con otra versión agrega filas nuevas y **nunca borra las confirmadas**.

**Jobs colgados.** Si un worker muere a mitad de un job, `heartbeat_at` deja de avanzar. Al despertar, el worker devuelve a `queued` los `running` con heartbeat de más de 5 min, y después de 3 intentos los marca `failed`.

---

## 4. Tamaño de los fingerprints

### Parámetros de partida (*hipótesis*, se ajustan en Fase 1)
- 8 kHz mono → banda útil hasta 4 kHz. STFT Hann, `n_fft = 1024` (128 ms), `hop = 256` (32 ms → 31,25 cuadros/s).
- Picos solo entre **150 Hz y 4 kHz** (el sub y el kick quedan fuera, ver 6.1), con densidad objetivo de **20 picos/s**.
- Fan-out 8 → **~160 hashes/s**.
- Track promedio de 6,5 min (390 s) → **~62 000 hashes por track**.

El sitio tiene 15 releases (comentario de `render.yaml`). Asumí ~60 tracks; se confirma con `SELECT SUM(bandcamp_track_count) FROM releases`.

| Catálogo | Hashes | Postgres (tabla + índice btree) | numpy en RAM | Blobs `.npz` |
|---|---|---|---|---|
| 60 tracks | 3,7 M | **~250 MB** | ~45 MB | ~30 MB |
| 300 tracks | 18,7 M | **~1,25 GB** (no cabe en Neon free) | ~225 MB | ~150 MB |
| 1000 tracks | 62 M | ~4,2 GB | ~750 MB (~500 MB empaquetado) | ~500 MB |

Cómo se calcula cada columna:
- **Postgres, ~67 B por fila.** Cada fila de `(hash int4, track_id int4, t int4)` pesa ~44 B en el heap (23 B de cabecera alineada a 24 + 12 B de datos, alineado a 40, + 4 B de puntero), más ~22 B en el btree de `hash`. Además, durante un reindex coexisten dos versiones, así que se duplica.
- **numpy, 12 B por hash.** `uint32` hash + `uint32` track + `uint32` tiempo. Empaquetando track (12 bits) y tiempo (20 bits) en un solo `uint32` baja a 8 B.

### Recomendación (D3): índice en RAM, persistencia como blobs
- Un archivo `.npz` por track y versión en el bucket. Al arrancar, el worker carga todos, concatena y ordena por hash (`argsort`). Con 60 tracks es descargar ~30 MB, que toma segundos.
- Búsqueda con `np.searchsorted`. Un set de 2 h genera ~1,15 M hashes por cada variante de velocidad (ver 5.2). Con ~35 variantes son ~40 M búsquedas. `searchsorted` hace cada una en ~100–200 ns: **~5–8 s en total**. Hacer eso contra Postgres, aunque sea en lotes con `WHERE hash = ANY($1)`, cuesta órdenes de magnitud más y además despierta Neon todo el rato.
- Así **no hace falta `RADAR_DATABASE_URL`**: Neon guarda solo metadatos (unos pocos MB).
- El prompt pide medir ambas opciones. En la Fase 3 corro el mismo set contra una tabla `radar_fingerprints` en un Postgres efímero local (como en la auditoría, nunca contra Neon) y contra numpy, y elijo con esa tabla de tiempos.

---

## 5. El motor

### 5.1 Pipeline v1
1. **Decodificación**: `ffmpeg -i set.mp3 -ac 1 -ar 8000 -f s16le -` por stdin, leído en bloques de 60 s con un solapamiento igual al alcance máximo de un par de picos (~2 s). La RAM queda constante sin importar si el set dura 1 o 3 horas.
2. **Espectrograma** con `scipy.signal` (STFT Hann). Los bins se agrupan en **escala log de 1/3 de semitono** (≈1,9 %): de 150 Hz a 4 kHz son 4,74 octavas, unas **171 bandas**. No uso `librosa`: la CQT no hace falta si el agrupamiento log funciona, y `librosa` arrastra `numba`/`llvmlite` (~150 MB más en la imagen Docker). Si la Fase 1 muestra que la CQT mejora, la agrego.
3. **Picos**: `scipy.ndimage.maximum_filter` 2D con umbral adaptativo por banda (mediana móvil de la banda + margen en dB). Después se recorta a los N picos más fuertes por segundo para fijar la densidad.
4. **Hash de pares**: `f1` (8 bits, banda log) | `Δf` (8 bits con signo) | `Δt` (8 bits, cuadros) → 24 bits en un `uint32`. Se guarda junto con `t_ancla` y `track_id`.
5. **Alineamiento**: por ventana del set (30 s, salto 10 s), cada coincidencia aporta `offset = t_ref − t_query` y se arma un histograma por track. Un pico alto y angosto significa "este track suena acá". El umbral se calibra contra los señuelos (5.4).
6. **Segmentación**: se unen las ventanas consecutivas del mismo track con offset coherente. Cada track se segmenta por separado, así que **dos tracks pueden estar activos a la vez** y las transiciones largas salen como dos segmentos solapados. Un segmento solo se reporta si dura ≥ 20 s y acumula un mínimo de coincidencias.

### 5.2 Tempo y pitch en v1: deformar los picos, no el audio
El prompt sugiere remuestrear cada ventana del set con una grilla de velocidades. Hay una versión mucho más barata del mismo método: **los picos se calculan una sola vez y lo que se deforma son sus coordenadas**.
- **Sin keylock (vinilo / pitch fader)**: tiempo × r y frecuencia × r. En escala log, multiplicar la frecuencia por r es **sumar un número entero de bandas**, si el paso de la grilla coincide con el ancho de banda (1/3 de semitono ≈ 1,9 %).
- **Con keylock**: solo se escala el tiempo.
- **Pitch shift sin cambio de tempo**: solo se desplaza la frecuencia.

Grilla: velocidades de 0,90 a 1,10 en pasos de 2 % (11) × {acoplado, solo tiempo} + desplazamientos de ±6 bandas (±2 semitonos) → **~35 variantes**. Cada una cuesta solo rehashear y buscar, no recalcular el espectrograma.
¿Por qué un paso de 2 % y no de 1 %? Porque el error residual máximo (±1 %) queda dentro de media banda log (±0,95 %), así que el hash cae en la misma banda. Para `Δt` el mismo error significa ≤ 0,6 cuadros en el par más largo (63 cuadros), y se absorbe dejando cierta tolerancia.

### 5.3 v2 (Fase 2): hashes invariantes
Tripletes de picos: (`Δf₁`, `Δf₂` en bandas log, razón `Δt₂/Δt₁` cuantizada). No cambian con la escala de tiempo ni con un desplazamiento de pitch, así que una sola pasada cubre vinilo, keylock y pitch shift. A cambio, cada hash discrimina menos y aparecen más candidatos. Por eso la verificación pasa a ser un ajuste robusto de (escala, offset): histograma 2D o RANSAC. Se compara con v1 en la misma tabla de métricas.

### 5.4 Precisión primero (Hard Techno)
- **Banda sub/low fuera** del hashing (< 150 Hz): kick y rumble se parecen entre tracks. Lo verifico en Fase 1 midiendo precisión con y sin esa banda.
- **Peso tipo IDF**: los hashes que aparecen en muchos tracks (catálogo + señuelos) valen menos, y los más repetidos van a una *stop list*. Esto ataca justo los samples compartidos (el mismo kick de un sample pack en dos sellos).
- **Autosimilitud**: un loop de 4 compases se repite dentro del mismo track y el histograma de offsets muestra varios picos separados por la duración del loop. El track se identifica igual. Para el timestamp elijo el offset que mantiene continuidad entre ventanas.
- **Umbral calibrado sobre señuelos**: se elige para ≤ 1 falso positivo cada 10 h de señuelos, no a ojo. Y todo pasa por revisión humana (`pendiente` → `confirmada`) antes de usarse como evidencia.

### 5.5 Rendimiento esperado (*hipótesis*, 1 vCPU, set de 2 h)
| Etapa | Estimación |
|---|---|
| Decodificar con ffmpeg a 8 kHz mono | 20–40 s |
| STFT + picos (una sola vez) | 20–40 s |
| 35 variantes × hashear + `searchsorted` + histogramas | 1–3 min |
| **Total** | **~2–4 min** (meta: < 10 min) |
| RAM | ~150 MB de proceso + índice (~45 MB con 60 tracks) |

---

## 6. Banco de pruebas (`radar/eval/`)

- **Datos**: necesito los masters del catálogo y tracks que no sean del catálogo como señuelos (D7). Viven en `radar/eval/data/` (en `.gitignore`), nunca se commitean ni se suben. Si no hay señuelos reales, genero techno sintético (kick + bajo + stabs con semillas), pero lo marco como señuelo débil: no reemplaza tracks reales de otros sellos.
- **Generador** de mezclas de 30–90 min: crossfades de 16–64 compases, tempo ±10 % sin keylock (`asetrate` + `aresample` de ffmpeg) y con keylock (filtro `rubberband` de ffmpeg si el build lo trae, el "full" de gyan.dev debería; si no, `atempo` y lo documento), pitch ±2 st, EQ low cut en transición, barridos HPF/LPF, loops, ruido de público (rosa + ráfagas), IR de sala sintética (ruido con decaimiento exponencial y RT60 configurable) y recompresión MP3/AAC a 128 kbps.
- **Ground truth** en JSON: track, inicio y fin audibles (cuando su ganancia en la mezcla supera −20 dB), ratio de tempo, pitch y modo keylock.
- **Métricas**: un segmento cuenta como acierto si es el mismo track y se solapa ≥ 50 % con uno del ground truth. Se reportan precisión, recall, error de inicio y de fin (s), FP por hora, tiempo de proceso por hora de audio y RAM máxima (`tracemalloc` + RSS). La tabla se separa por tipo de degradación.
- `uv run radar eval` imprime esa tabla.

### Sobre las metas
- **Precisión ≥ 98 %, recall ≥ 90 % con tempo ±8 %**: me parecen alcanzables con sets de **línea** (mixer o stream) + MP3. Con **grabaciones de sala** (PA saturada + público + IR) espero bastante menos recall y no quiero prometerlo sin datos. Propongo que la meta de 90 % aplique a "línea + MP3 + tempo ±8 %" y que la de sala se fije con los números de la Fase 1. La meta de precisión ≥ 98 % sí aplica a todo.
- **Error de timestamp ≤ 5 s**: en un fade de 32 compases (~50 s a 150 BPM) el "inicio" es ambiguo. Por eso lo defino como el umbral audible de −20 dB y no como el primer sample.

---

## 7. Costos aproximados (diciembre 2026)

| Servicio | Uso estimado | Costo/mes |
|---|---|---|
| **Railway** Hobby | $5 de base, que incluye $5 de uso. Tarifas: $20/vCPU-mes y $10/GB-mes, cobrados por uso real. Un set de 2 h ≈ 4 min × 1 vCPU ≈ $0,002. Inactivo con Serverless ≈ $0. Aun siempre encendido con 300 MB serían ~$3,5. | **$5** |
| **R2** (D1) | 10 GB gratis, sin egress. Masters derivados (mono FLAC, ~10 MB/track × 60) = 0,6 GB. Sets de ~150 MB: 20 al mes y guardados un año son ~36 GB → ~$0,40. Con "borrar audio después de procesar", ~$0. | **$0 – 0,40** |
| S3 (alternativa) | $0,023/GB + egress $0,09/GB (100 GB gratis al mes). Cada escaneo descarga el set a Railway. | ~$0,10 – 1 |
| **Neon** | Solo metadatos (< 10 MB). El timbre evita gastar CU-h con polling. | **$0** |
| Render / Vercel | Sin cambios. | $0 |
| **Total** | | **≈ $5/mes** |

Si la decisión D2 fuera "polling a Neon", habría que pasar al plan Launch de Neon (~$0,106/CU-h × ~182 h ≈ $19/mes) o montar un Postgres aparte en Railway.

---

## 8. Seguridad
- Bucket **privado**, sin listado público. CORS del bucket solo para `https://atkl.vercel.app` y `localhost:5173`, métodos `PUT, GET`.
- URLs firmadas de 15 min (subida) y 10 min (reproducción y clip). Lista blanca de MIME (`audio/mpeg`, `audio/wav`, `audio/x-wav`, `audio/flac`, `audio/aac`, `audio/mp4`) y tope de tamaño (masters 300 MB, sets 2 GB). El worker revalida el formato real con `ffprobe`.
- `/api/radar/*` con `router.use(verifyTokenAdmin)`. Validación con Zod y errores con `mensajeSeguro`, igual que `team.routes.js`. `:id` con `validarIdNumerico`. El proxy de caché de Vercel **no** cubre rutas de radar (ya usa lista blanca).
- CORS de la API solo permite `GET, POST, DELETE, PUT`, así que no uso `PATCH`.
- El worker usa un **rol de Postgres propio** con permisos solo sobre `radar_*` y `SELECT` sobre `releases`, más credenciales de bucket propias, todo por variables de entorno. Las claves AWS viejas filtradas no se reutilizan: hay que desactivarlas en IAM (pendiente de la auditoría).
- Variables nuevas en `.env.example`, sin valores: `RADAR_S3_ENDPOINT`, `RADAR_S3_BUCKET`, `RADAR_S3_ACCESS_KEY_ID`, `RADAR_S3_SECRET_ACCESS_KEY`, `RADAR_S3_REGION`, `RADAR_WORKER_URL`, `RADAR_WAKE_TOKEN`, y en el worker `RADAR_DATABASE_URL` (el rol restringido).
- **Borrar audio después de procesar**: choca con los clips de evidencia, porque la confirmación humana llega después. Solución: al terminar el escaneo, el worker corta **de inmediato** un clip de 30 s por cada detección (~0,5 MB c/u) y recién entonces borra el set. Los clips de detecciones descartadas se borran al revisar.
- **Fuera de alcance v1**: descargar o scrapear SoundCloud, YouTube o Mixcloud, identificar tracks que no son del catálogo y el monitoreo en vivo.
- **Ojo legal**: los clips son fragmentos de la grabación del DJ o del evento. Sugiero pedir permiso al DJ antes de publicar un clip en prensa. La ficha puede salir sin audio.

---

## 9. Estructura de `radar/`

```
radar/
  PLAN.md
  pyproject.toml, uv.lock          Python 3.12; numpy, scipy, soundfile, psycopg[binary],
                                    boto3, mutagen (tags ID3), matplotlib (docs), pytest
  Dockerfile, railway.json          Fase 3 (python:3.12-slim + ffmpeg)
  src/radar/
    audio.py      decodificación en streaming con ffmpeg
    spectrum.py   STFT + agrupamiento log
    peaks.py      detección de picos
    hashing.py    v1 (pares) — hashing_v2.py en Fase 2
    index.py      índice numpy (construir, guardar, cargar, buscar)
    matching.py   histogramas de offset / (escala, offset)
    segments.py   ventanas → segmentos solapables
    params.py     parámetros + algo_version
    cli.py        ingest | scan | eval | worker  (argparse, stdlib)
    worker.py, db.py, storage.py   Fase 3
  eval/  generate.py, degrade.py, metrics.py, data/ (gitignored)
  tests/ test_peaks, test_hashing, test_matching, test_segments (senos, chirps, clicks)
  docs/  COMO-FUNCIONA.md, demo.py, figuras generadas
```

### Instalación en Windows (PowerShell)
```powershell
winget install --id Gyan.FFmpeg -e      # build "full", trae el filtro rubberband
winget install --id astral-sh.uv -e
# abrir una terminal nueva para que tome el PATH
ffmpeg -version; uv --version
cd radar; uv sync; uv run pytest; uv run radar eval
```

---

## 10. Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Falsos positivos entre tracks de Hard Techno (samples compartidos, kicks parecidos) | Alto: evidencia pública falsa | Banda baja fuera, IDF + stop list, umbral calibrado con señuelos, revisión humana obligatoria |
| Keylock: el time-stretch ensucia los transitorios y mueve los picos | Recall de v1 menor en keylock | Medirlo aparte en la tabla; v2 en Fase 2 |
| Grabaciones de sala | Recall bajo | Meta separada (sección 6) |
| No hay masters ni señuelos para evaluar | Bloquea la Fase 1 | D7: me los pasas tú; mientras, tests con señales sintéticas |
| Neon free (CU-h y 1 GB) | Sitio caído o cobros | Fingerprints fuera de Neon + timbre |
| Railway cold boot da 502 al timbre | Job no arranca | El job queda en la cola, botón "Reintentar" y el worker drena todo lo pendiente al despertar |
| Desalineación entre Sequelize y SQL de Python | Errores en runtime | VARCHAR en vez de ENUM + test de contrato |
| Borrar un release o un track con detecciones | Historia perdida | `SET NULL` / `RESTRICT` + texto histórico (`artist_credit`, mismo criterio que `releases`) |
| Bundle del cliente ya pesa 981 KB | Panel lento | Páginas de Radar con `React.lazy`; gráficos en SVG propio antes que sumar una librería (se decide en Fase 5) |
| El alcance de las fases 4–5 es grande | Retraso | Fases cortas con entrega y OK en cada una |

---

## 11. Decisiones abiertas (necesito tu respuesta)

- **D1. Almacenamiento**: **Cloudflare R2 (recomendado)** o AWS S3. R2 usa la misma API de S3 (mismo SDK y mismas URLs firmadas: el código solo cambia el `endpoint`), tiene 10 GB gratis y no cobra egress. No hay cuenta AWS activa y las claves viejas se filtraron.
- **D2. Despertar al worker**: **timbre `POST /wake` con token (recomendado)**, polling a Neon (~$19/mes en el plan Launch) o polling lento cada 30 min (gratis, pero un job puede esperar hasta 30 min).
- **D3. Fingerprints**: **blobs `.npz` + índice en RAM (recomendado)** o tabla `radar_fingerprints` en Postgres. Igual lo mido en Fase 3.
- **D4. Dueño del esquema**: **modelos Sequelize + `sync` (recomendado)** o migraciones SQL propias en `radar/migrations/`.
- **D5. Masters**: guardar el original además de la copia mono FLAC que usa el motor, o solo la copia. La copia basta para reindexar; el original es archivo del sello, no de Radar.
- **D6. Metas**: ¿aceptas separar la meta de recall entre línea y sala (sección 6)?
- **D7. Datos de evaluación**: ¿dónde dejo o recibo los masters del catálogo (WAV/FLAC) y cuántos señuelos de otros sellos puedes juntar (ideal ≥ 50 tracks de Hard Techno, solo uso local)?
- **D8. `Discography`**: ¿la ignoro (recomendado) o la uso para precargar título y artista al subir masters?

---

## 12. Fases y entregables

| Fase | Entregable | Te muestro |
|---|---|---|
| 1 | Motor v1 offline, tests pytest, `radar eval`, `scan` local, `COMO-FUNCIONA.md` + `demo.py` | Tabla de métricas v1 por degradación |
| 2 | Hashes v2 invariantes | Tabla v1 vs v2 |
| 3 | Modelos `radar_*`, worker + cola + timbre, almacenamiento, Dockerfile, Railway, benchmark Postgres vs RAM | Set procesado de punta a punta en local |
| 4 | `/api/radar/*` + panel: catálogo, sets, subida, línea de tiempo, revisión | Capturas del panel, tests jest |
| 5 | Rankings, clips, ficha de prensa, CSV | Capturas + export de ejemplo |
