# Cómo funciona ATKL Radar

ATKL Radar escucha un set de DJ de una o dos horas y dice en qué minuto suena
cada track del catálogo de ATKL. Este documento explica el motor paso a paso,
por qué se tomó cada decisión y cómo se mide si funciona. Las figuras salen
del código real (`uv run python docs/demo.py`).

## Instalar y usar (Windows)

```powershell
winget install --id Gyan.FFmpeg -e      # ffmpeg y ffprobe (decodifican cualquier formato)
winget install --id astral-sh.uv -e     # uv: Python 3.12 y dependencias
cd radar
uv sync                                 # crea .venv con numpy, scipy, soundfile...
uv run pytest                           # tests
uv run radar ingest C:\ruta\masters --fondo C:\ruta\ajenos   # masters + tracks ajenos (stop list)
uv run radar scan C:\ruta\set.mp3       # busca el catálogo en un set
uv run radar eval --rapido              # banco de pruebas corto (~5 min)
uv run radar eval                       # banco completo (catálogo de 60, set de 2 h)
```

`ingest` toma artista y título de los tags del archivo y, si no hay, del
nombre `Artista - Título.wav`. El índice queda en `data/index/` (ignorado por
git: los masters y sus huellas no se suben al repo).

## La idea en una frase

Un track no se reconoce comparando audio contra audio, sino comparando
**constelaciones**: los puntos de más energía del espectrograma, que
sobreviven al ruido, a la compresión MP3 y a que el DJ suba un filtro. Es la
idea de Shazam (Avery Wang, 2003), escrita desde cero y adaptada a lo que hace
un DJ de techno: cambiar el tempo, el tono, mezclar dos tracks a la vez y
repetir loops.

## 1. Señal: de audio a espectrograma

- **8 kHz mono.** ffmpeg decodifica cualquier formato y lo baja a 8 kHz. Arriba
  de 4 kHz casi no hay información útil para identificar (y es lo primero que
  destruye un MP3 malo o un micrófono de celular). Un set de 2 h se procesa en
  bloques de 30 s y nunca está entero en memoria.
- **STFT de 1024 muestras y salto de 256**: un cuadro cada 32 ms (31,25 por
  segundo), con resolución de 7,8 Hz.
- **Banco de filtros logarítmico de 1/3 de semitono** (36 bandas por octava,
  de 150 a 3800 Hz: 168 bandas). Es la decisión clave del diseño. En escala
  logarítmica, **cambiar el tono es correr el espectrograma hacia arriba o
  hacia abajo un número fijo de bandas**: +1 semitono son 3 bandas, en
  cualquier parte del espectro. En escala lineal (Hz), en cambio, subir un
  semitono estira las frecuencias de forma distinta en graves y en agudos.

## 2. Picos: la constelación

![Espectrograma y picos](img/constelacion.png)

Un pico es un punto más fuerte que todos sus vecinos en una ventana de ±6
bandas y ±6 cuadros (`scipy.ndimage.maximum_filter`). Antes de buscarlos se
**blanquea** cada banda restándole su promedio de los últimos 3 s; si no, el
kick (que concentra la energía en graves) se llevaría todos los picos. La
posición se refina con una parábola entre el pico y sus vecinos (sub-cuadro y
sub-banda), porque después se van a deformar las coordenadas y un error de
redondeo de media banda importa.

Se guardan como mucho **20 picos por segundo**, los más fuertes. Más picos
hacen el índice más grande y más lento; menos lo vuelven frágil frente al
ruido.

## 3. Hashes: pares de picos

![Pares de picos](img/pares.png)

Un pico solo ("hay energía en 440 Hz") aparece en miles de tracks. Un **par**
de picos es mucho más específico: cada pico (el *ancla*) se empareja con los
primeros 8 picos de una zona por delante (entre 64 ms y 1,28 s después y hasta
una octava arriba o abajo). Cada par da un hash de 24 bits:

| bits | contenido |
|------|-----------|
| 16-23 | banda del ancla |
| 8-15 | diferencia de bandas (con signo) |
| 0-7 | diferencia de cuadros |

El **tiempo absoluto del ancla no va dentro del hash**: se guarda al lado. Así
el mismo fragmento produce los mismos hashes suene en el minuto 1 o en el 47, y
el tiempo sirve después para comprobar que las coincidencias están alineadas.
Un track de 6 minutos da unos 60 mil hashes.

## 4. Índice: un arreglo ordenado en RAM

El índice es un arreglo de numpy ordenado por hash, con el track y el tiempo
de cada fila: 12 bytes por fila. Buscar un hash es una búsqueda binaria
(`np.searchsorted`), y se buscan todos los hashes de un bloque de una vez.
60 tracks ocupan unos 45 MB: entra entero en la RAM del worker y no hace falta
una base de datos para buscar (Postgres guardaría el mismo índice en ~250 MB,
y Neon gratis tiene 1 GB; ver `PLAN.md`).

**Stop list.** Los tracks de un mismo sello comparten kicks, claps y samples.
Un hash que aparece en 3 o más tracks distintos (o en más del 5 % del
catálogo) no identifica a nadie y se descarta. Para que esto funcione con un
catálogo chico, el índice cuenta también un **corpus de fondo** de tracks
ajenos que no se buscan: sirven solo para saber qué es "contenido común".

## 5. Búsqueda: el histograma de desfases

![Histograma de desfases](img/histograma.png)

Por cada hash del set que coincide con uno del índice se calcula el **desfase**
`t_master − t_set`. Si el track suena de verdad, sus coincidencias comparten
el mismo desfase y forman un pico en el histograma; las coincidencias casuales
se reparten. El puntaje de un track en una ventana del set es la altura del
pico más alto de su histograma (bins de 128 ms, sumando el bin vecino para no
partir un pico que cae en el borde).

En techno aparece algo que en un tema pop casi no existe: **el histograma
tiene varios picos** separados por la duración del loop, porque el mismo
compás se repite durante minutos. El motor no se confunde: el puntaje es el
pico más alto, y el instante exacto en el set sale de las coincidencias, no
del desfase.

## 6. Tempo y tono: deformar las coordenadas, no el audio

![Corrección de tempo](img/tempo.png)

Si el DJ sube el track un 4 %, todos los intervalos entre picos se acortan un
4 % y los hashes ya no coinciden (panel izquierdo: 8 coincidencias, puro
azar). Una solución sería re-sintetizar el set a cada tempo posible y volver a
calcular el espectrograma, que es carísimo. En cambio, el motor **multiplica
los tiempos de los picos ya extraídos** por 1,04 y, si el DJ no usó keylock
(el tono sube junto con el tempo, como en un vinilo), **les resta las bandas**
correspondientes (36 · log₂ 1,04 ≈ 2 bandas). Después se hashea de nuevo.
Hashear es barato, la STFT no.

Se prueban **53 variantes** por bloque:

- 21 de vinilo, de 0,90 a 1,10 en pasos de 1 % (tempo y tono juntos);
- 20 con keylock (sólo tempo);
- 12 de transposición de ±1 a ±6 bandas (±2 semitonos, sin tocar el tempo).

Para cada (ventana, track) gana la variante con más puntaje, y esa variante
dice además a qué tempo y con qué tono lo puso el DJ. En el banco de pruebas el
error de tempo estimado es de 0,05 % en la mediana.

## 7. Decisión: ¿suena o no suena?

Probar 53 variantes multiplica también las coincidencias casuales: con loops
de techno, cualquier track saca 10-20 coincidencias alineadas por ventana sin
estar sonando. Un umbral fijo no sirve, porque ese piso cambia con el momento
del set (cuánta música densa hay, cuánto ruido del público). Por eso:

- **Piso de ruido por ventana**: el percentil 90 del puntaje de *todos* los
  tracks del catálogo en esa misma ventana. Con menos de 10 tracks se usa la
  mediana (el p90 de 6 tracks es casi el máximo, o sea el track que suena).
- **Ventana fuerte**: al menos 20 coincidencias alineadas **y** 3,5 veces el
  piso.
- **Segmento**: ventanas fuertes del mismo track, con huecos de hasta 2
  ventanas (un break), al menos 3 ventanas (~30 s) y 60 coincidencias en total.
- **Histéresis en los bordes** (como el detector de bordes de Canny): un
  segmento ya confirmado se extiende por las ventanas vecinas más débiles del
  mismo track (8 coincidencias y 1,5 veces el piso). Las ventanas débiles
  nunca crean un segmento por sí solas.
- Cada track se segmenta **por separado**, así que dos tracks pueden estar
  activos a la vez: una transición larga sale como dos segmentos solapados.
- **Inicio y fin robustos**: no se toma la primera coincidencia sino la k-ésima
  (k = 3 o el 5 % de las del bin), para que una coincidencia casual en el ruido
  no corra el inicio varios segundos.

Prioridad del sello: **un falso positivo es peor que un track no detectado**.
Todos los umbrales se eligieron midiendo, en el banco de pruebas, cuántas
ventanas de tracks que no sonaban pasaban cada criterio.

## 8. El banco de pruebas

No hay masters ni sets reales en el repo (derechos de autor), así que el banco
genera todo con un sintetizador de Hard Techno determinista
(`eval/radar_eval/synth.py`): kick, clap, hats, leads, stabs y acid, con
patrones por semilla. Los kicks y la percusión salen de un banco **compartido**
entre tracks, como pasa en un sello real.

- **Catálogo**: 60 tracks de 6 minutos.
- **Señuelos**: 40 tracks ajenos que suenan en los sets pero no están en el
  catálogo, más 10 **hermanos**: ajenos que comparten el riff principal, el
  kick y la tonalidad con un track del catálogo (el caso más difícil: un
  remix, un edit o un bootleg).
- **Corpus de fondo**: 30 tracks más, sólo para la stop list.
- **Sets**: crossfades de 16, 32 o 64 compases con bass swap (el track que
  entra suena sin graves hasta la mitad del fade), tempo ±8-10 % con y sin
  keylock (`rubberband` de ffmpeg), pitch ±2 semitonos, loops de 4 compases.
- **Degradaciones**: barridos de filtro HPF/LPF, público (murmullo, gritos,
  silbidos) a 10 dB de SNR, sala (PA saturada, respuesta al impulso de un
  club con RT60 de 1,1 s y público a 6 dB), todo pasado por MP3 de 128 kbps.

**Cómo se cuenta.** Una detección es correcta si se solapa con un tramo real
del mismo track en al menos la mitad del más corto. Para emparejar, un track
"suena" desde que su volumen supera −20 dB. Para el **error de timestamp**, un
borde dentro de un crossfade no tiene un instante verdadero: el track que
entra está tapado por el que sale, y muchas veces suena sólo su intro de
percusión, que no lo distingue de otro. Por eso el error de un borde es 0 si
cae dentro del crossfade y, si no, la distancia al crossfade; en un corte seco
el intervalo es un punto. (Es la misma idea que las ventanas de tolerancia de
`mir_eval` para segmentación musical.)

## 9. v2: tríos de picos invariantes a tempo y tono

v1 resuelve el tempo y el tono a fuerza bruta: deforma el set 53 veces y
hashea cada vez. Eso tiene tres costos: es lento (53 búsquedas por bloque),
no llega más allá de la grilla (±10 %) y multiplica las coincidencias
casuales (cada variante es una oportunidad más de que dos loops ajenos se
alineen por azar). v2 cambia el hash para que no dependa del tempo ni del
tono, en la línea de Panako (Six y Leman, 2014), escrito desde cero.

**El hash.** En vez de pares, tríos de picos a < b < c (en tiempo):

- `fb − fa` y `fc − fa`: en escala logarítmica, transponer corre todas las
  bandas lo mismo, así que las diferencias no cambian con el tono.
- `(tb − ta) / (tc − ta)`: cambiar el tempo multiplica todos los intervalos
  por el mismo factor, así que el cociente no cambia (se cuantiza en 32
  niveles).

Cada pico se combina con los primeros 5 de su zona (hasta 1,5 s después):
10 tríos por pico.

**Lo que sí cambia, guardado al lado.** La banda exacta del ancla y `tc − ta`
van en una columna aparte del índice (4 bytes más por fila). Cada
coincidencia trae así su propia medición: tempo `k = Δt master / Δt set` y
corrimiento `banda master − banda set`. El tempo y el tono de un segmento
son la mediana de sus coincidencias, medidos, no elegidos de una grilla. El
desfase se calcula con ese `k` y con el tiempo contado desde el centro de la
ventana, para que el error de `k` (±2 % en un Δt corto) no se multiplique por
la hora de set.

**Lo que salió mal primero (y por qué importa).** La primera versión usaba
sólo los 19 bits invariantes. Con audio sintético funcionaba; con los masters
reales **no detectó nada**: 2^19 = 524 mil combinaciones es poco para música
real, los mismos tríos aparecían en muchos tracks y la stop list se comía casi
todo (quedaron 10 mil hashes distintos en 63 tracks). La solución fue sumar
entropía con dos datos que sí cambian con el tempo y el tono, pero en forma
**gruesa**: el tramo de la banda del ancla (24 bandas = 8 semitonos) y el
tramo de `tc − ta` en escala logarítmica (factor 1,62 por tramo). Para no
perder la invariancia, la consulta pregunta también por el tramo vecino
cuando el tempo o el tono admitidos (±20-25 %, ±3 semitonos) podrían haberlo
cruzado: es *multi-probe*, la misma técnica que se usa en búsqueda por
similitud (LSH). Son a lo sumo 4 consultas por trío y sigue siendo una sola
pasada. Con 26 bits quedaron 1,2 millones de hashes distintos, y un master
limpio pasó de 8-23 coincidencias por ventana a 480-1346, contra un máximo de
7 del resto del catálogo.

**Umbral.** La separación es mucho mayor que en v1, pero cuando dos tracks
suenan juntos aparecen ráfagas de hasta 48 coincidencias de un tercero. El
umbral por ventana de v2 es 35 (v1: 20), elegido barriendo 20-40 sobre los
sets reales: desde 30 no hay falsos positivos y hasta 35 no se pierde recall.

## 10. Resultados: v1 contra v2

Banco rápido con los **masters reales**: un catálogo de 63 tracks y 68
señuelos, de los cuales 34 suenan en los sets y 34 son fondo de la stop list.
Se corrió con dos semillas, es decir, dos juegos de sets distintos. Cada
juego tiene 8 condiciones y 2,5 h de audio, así que son 5 h de audio por
algoritmo. Los sets son los mismos para v1 y para v2.

```
uv run radar eval --rapido --algo v1 --reales <carpeta> [--semilla 2]
uv run radar eval --rapido --algo v2 --reales <carpeta> [--semilla 2]
```

| | v1 | v2 |
|---|---|---|
| tracks en los sets | 42 | 42 |
| detectados (TP) | 35 | 37 |
| falsos positivos | 6 | **0** |
| precisión | 85,4 % | **100 %** |
| recall | 83,3 % | 88,1 % |
| recall sin la condición "sala" | 92,1 % | 94,7 % |
| FP por hora (sólo señuelos) | 1 en 1 h | 0 en 1 h |
| recall en tempo ±10-16 % | 3 / 5 | **5 / 5** |
| error de borde, inicio p90 | 0 s / 17 s (semillas 1 / 2) | 1,6 s / 0,5 s |
| error de tempo, mediana | 0,2 % | 0,3 % |
| proceso | ~25 s por hora de audio | **~8 s por hora** |
| RAM pico | 160-350 MB | 210-440 MB |
| índice en disco (63 + 34 tracks) | 25 MB | 50 MB |

**Qué se lee ahí:**

- **Precisión.** Es lo que más importa en un reporte de reproducciones. v1
  confundió tracks reales entre sí: un master ajeno dio coincidencias con el
  track 28 incluso sonando limpio. v2 no dio ningún falso positivo en 5 h. La
  diferencia sale de no probar 53 variantes: cada una es otra oportunidad de
  una alineación casual.
- **Tempo fuera de la grilla.** Entre ±10 y ±16 %, v1 detecta los tracks que
  caen cerca del borde de su grilla y, a veces, al track equivocado. v2 los
  encontró todos y midió el tempo con 0,2 % de error.
- **Velocidad.** Es una sola pasada contra 53, así que un set de 2 h se
  procesa en ~16 s en un hilo. La meta era menos de 10 min.
- **Costo.** El índice ocupa el doble (10 tríos por pico más la columna
  `extra`) y usa algo más de RAM. Con el catálogo de ATKL sigue siendo chico.
- **Sala.** Es la condición débil de los dos: PA saturada, respuesta de una
  sala real y público a 6 dB. v2 encontró 1 de 4 tracks y v1 0 de 4. La
  saturación aplana los picos del espectro y deja menos de qué agarrarse.
  Sin esta condición, los dos pasan la meta de 90 % de recall.
- **Bordes.** La mediana es 0 s en los dos: el borde cae dentro del
  crossfade. El p90 de v1 se dispara en la semilla 2 (53 s en "pitch") porque
  arranca la detección en un tramo vecino equivocado. En v2 ningún p90 pasa
  de 2,2 s, salvo el único track de "sala" (18,5 s).

**Propuesta:** que v2 sea el algoritmo por defecto para índices nuevos
desde la Fase 3. v1 quedaría en el código como referencia y para el banco.

Antes de tener los masters, v1 se midió con el banco sintético: un catálogo
de 30 tracks y 2,25 h de sets. Dio 100 % de recall, 0 falsos positivos
contra tracks sin relación y 6 contra hermanos (ver los límites), con un
error de borde de mediana 0 s y p90 5 s.

Son números de un banco **rápido**: 15-30 min por condición y 42 tracks
detectables. Alcanzan para comparar los dos algoritmos sobre los mismos
sets, no para dar intervalos de confianza. Un track más o menos mueve el
recall en 2-3 puntos.

## 11. Límites conocidos

- **Sala saturada.** La condición más dura del banco (ver la sección 10):
  ninguno de los dos algoritmos encuentra ahí más de un track de cuatro.
  Hacen falta grabaciones reales de club para saber si el banco exagera.
- **Hermanos.** Si un track ajeno comparte el riff principal con uno del
  catálogo, v1 lo detecta como ese track. En la vida real eso es un remix, un
  edit o un sample compartido: vale la pena que alguien lo revise, pero no es
  el track original. Ningún estadístico de v1 (concentración del desfase,
  coherencia entre ventanas, tasa de acierto) los separó en las mediciones.
  La propuesta es marcarlos en el panel como "posible remix" a partir de qué
  capas del master coinciden.
- **Intros y outros de percusión.** Si el DJ mezcla sobre un intro de sólo
  kick y hats compartidos, no hay nada que identifique al track hasta que
  entra el riff: la detección arranca ahí.
- **Sets simulados.** Desde la Fase 2 el banco usa los masters reales
  (`radar eval --reales <carpeta>`, con `catalogo/` y `senuelos/`), pero los
  sets siguen siendo mezclas simuladas. Falta medir con sets reales grabados
  en club, con su ground truth anotado a mano.
- **Catálogos de menos de 10 tracks.** El piso de ruido se mide contra el
  resto del catálogo; con 2 tracks no hay contra qué comparar y la
  percusión compartida da falsos positivos (medido: con 2 tracks, un ajeno
  salió detectado; con 12, ninguno). `radar scan` avisa en ese caso. Cargar
  tracks ajenos con `ingest --fondo` ayuda a la stop list, no al piso.
- **Tempo fuera de rango.** La grilla de v1 llega hasta 0,90-1,10: un track
  de 140 puesto a 160 BPM (+14 %) no se detecta. v2 acepta 0,80-1,25 y ±3
  semitonos; más allá, ninguno de los dos.

## 12. En producción: worker, cola y despliegue (Fase 3)

```
Panel admin ──JWT──► Express (Render)  ──INSERT radar_jobs──►  Neon Postgres
                         │                                       ▲
                         └── POST /wake (token) ──► Worker (Railway, Docker)
                                                     │  índice en RAM (numpy)
                         R2 privado ◄────────────────┘  masters, sets, fingerprints
```

**La cola es una tabla.** `radar_jobs` tiene un estado (`queued`, `running`,
`done`, `failed`), un progreso de 0 a 100 y un latido (`heartbeat_at`). El
worker toma el job más viejo con `SELECT … FOR UPDATE SKIP LOCKED`: si
hubiera dos workers, el segundo salta la fila tomada en vez de esperar o
duplicar el trabajo (hay un test que lo prueba). Con decenas de jobs por
semana no hace falta Redis.

**El timbre en vez de preguntar.** Un worker que consulta "¿hay trabajo?"
cada pocos segundos mantiene despierto el cómputo de Neon, y el plan gratis se
agota. En cambio, Express encola y hace `POST /wake` con un token compartido
(comparado en tiempo constante). El endpoint no recibe ni devuelve datos: sólo
despierta el bucle, que lee el trabajo desde la base. Al arrancar, el worker
también vacía la cola, así que un job encolado mientras dormía no se pierde.
Entre rondas cierra la conexión a Postgres.

**Jobs colgados.** Si el contenedor muere a mitad de un set, el latido deja de
avanzar. En la siguiente ronda, los jobs `running` con más de 5 minutos sin
latido vuelven a la cola, y después de 3 intentos quedan `failed`. Al arrancar
el worker la cuenta es 0 minutos: con un solo worker, todo lo `running` quedó
del contenedor anterior, que un redeploy mata a mitad de trabajo. Al recibir
SIGTERM, el worker termina el job en curso pero no toma otro. Un error
de datos (audio corrupto, un archivo que no es audio, un payload inválido)
falla de una: reintentarlo daría lo mismo.

**Los tres trabajos:**

- `index_track`: baja el master, valida con ffprobe que sea audio (la
  extensión no prueba nada), guarda una copia mono FLAC de 22,05 kHz, sube las
  huellas a `fingerprints/<versión>/<id>.npz` y **borra el master original**
  (decisión D5: el archivo del sello no es trabajo de Radar).
- `scan_set`: baja el set y lo procesa en bloques mientras reporta el
  progreso (unas 50 escrituras por set). Reemplaza las detecciones
  `pendiente`; las que un humano ya confirmó o descartó no se tocan ni se
  duplican.
- `reindex_all`: con un algoritmo nuevo, escribe las huellas en la carpeta
  de la versión nueva sin tocar las viejas. Recién al final todos los tracks
  pasan juntos a esa versión: si falla a mitad, el catálogo sigue andando.

**¿Fingerprints en Postgres o en RAM? (medido).** Se cargó el mismo índice
v2.1 (63 masters reales, 2,2 millones de filas después de la stop list) en una
tabla con btree sobre el hash, y se buscaron los 1,1 millones de hashes de un
set de 30 min (`radar_eval/bench_pg.py`, Postgres local sin red):

| | RAM (numpy) | Postgres (btree) |
|---|---|---|
| búsqueda | 0,23 s | 1,75 s (×8) |
| tamaño | 34 MB | 132 MB en disco (62 B/fila) |

El plan estimaba "órdenes de magnitud" de diferencia: en local, sin red, son
×8. Igual gana la RAM, por tamaño y por costo. A 62 B por fila, 1000 tracks
ocupan ~2 GB, y el doble durante un reindex, cuando el plan gratis de Neon
tiene 1 GB. Además cada búsqueda cruzaría la red hasta Neon y lo despertaría.
En RAM, el worker baja ~0,5 MB por track al arrancar y no vuelve a preguntar
mientras el catálogo no cambie.

### Probarlo en local (sin nube)

Un Postgres efímero en otro puerto, las tablas creadas por el mismo
`sequelize.sync()` del server, y S3 simulado con moto:

```powershell
initdb -D $env:TEMP\radar-pg -U postgres -A trust -E UTF8 --locale=C
pg_ctl -D $env:TEMP\radar-pg -o "-p 54329" -w start
psql -h 127.0.0.1 -p 54329 -U postgres -c "CREATE DATABASE radar_test"
$env:DATABASE_URL = "postgresql://postgres@127.0.0.1:54329/radar_test"
pnpm --dir server install; pnpm --dir server db:radar-tablas
cd radar
$env:RADAR_TEST_DATABASE_URL = $env:DATABASE_URL
uv run pytest                     # incluye test_db.py: indexa 6 tracks y escanea un set
```

`test_db.py` vacía las tablas `radar_*`, por eso se salta si la URL no apunta
a `localhost`. Para ver el worker de verdad: `uv run moto_server -p 5005` en
otra terminal, las variables `RADAR_*` del worker apuntando ahí
(`RADAR_S3_ENDPOINT=http://127.0.0.1:5005`), `uv run radar worker` y un
`POST http://127.0.0.1:8080/wake` con `Authorization: Bearer <token>`.

### Desplegar

1. **R2.** En Cloudflare, crea un bucket `atkl-radar` **sin acceso público**.
   Crea dos tokens de API de R2 con permiso sólo sobre ese bucket: uno para el
   worker (lectura y escritura) y otro para Express. Las claves AWS viejas que
   se filtraron no se reutilizan (`SECURITY-AUDIT.md`). La política CORS del
   bucket llega con la subida desde el navegador, en la Fase 4.
2. **Tablas.** Al reiniciar, el server de Render las crea solo, con su
   `sync()`. También se pueden crear antes con `pnpm --dir server
   db:radar-tablas`.
3. **Rol del worker.** `psql "<URL del dueño>" -v pw="<contraseña>" -f
   radar/sql/rol-worker.sql`. El rol `radar_worker` no ve admins, usuarios ni
   releases, y sólo puede actualizar las columnas que el worker escribe: no
   puede cambiar títulos ni créditos. En `radar_detections` hay seguridad por
   fila (RLS): sólo puede insertar y borrar detecciones `pendiente`, así que
   un worker comprometido no puede tocar lo que un humano ya revisó (probado:
   esos intentos dan "permission denied" o violan la política). Express sigue
   como dueño de las tablas y no está sujeto a esas políticas.
4. **Railway.** Crea un proyecto nuevo y, dentro, un servicio desde el repo
   de GitHub con *Root Directory* `radar`. Railway detecta el `Dockerfile`.
   Las variables van en el panel: `RADAR_DATABASE_URL` (la del rol),
   `RADAR_S3_*` y `RADAR_WAKE_TOKEN` (`openssl rand -hex 32`). `PORT` la
   pone Railway. En *Settings* hay que configurar a mano:
   - *Healthcheck Path* en `/health`.
   - *Serverless* activado, para que duerma sin tráfico y el timbre lo
     despierte.
   - *Restart Policy* en *On Failure*.
   - Un dominio público, que es el `RADAR_WORKER_URL` de Express.

   `radar/.railway/railway.ts` describe lo mismo como código. Railway ya no lee
   `railway.json`: Config as Code dejó de funcionar el 2026-12-01. El archivo
   se aplica a mano con `npx railway config plan` y `npx railway config apply`
   desde `radar/`. Como describe el proyecto **entero**, úsalo sólo en un
   proyecto dedicado a Radar.
5. **Stop list.** En tu PC, con las variables `RADAR_S3_*` del worker:
   `uv run radar fondo-subir C:\ruta\senuelos`. Calcula las huellas de los
   tracks ajenos en tu máquina y sube **sólo los hashes**: el audio de otros
   sellos nunca sale de tu PC.

La imagen sale de `python:3.12-slim` con ffmpeg de Debian, corre sin root y
escribe sólo en `/work`. ffmpeg y ffprobe abren sólo archivos locales
(`-protocol_whitelist file`) y tienen tiempo máximo. El worker además
comprueba que cada clave del bucket leída de la base sea la de esa fila
(`masters/<id>/…`, `audio/<id>.flac`, `sets/<id>/…`) antes de bajarla o
borrarla. Todavía no se construyó en local, porque Docker
Desktop estaba apagado y con poca RAM libre. El primer build de Railway es
la prueba.

**Pendiente para las fases siguientes:** las rutas `/api/radar/*`, la subida
con URL firmada y el botón que toca el timbre (Fase 4). Borrar el audio del
set después de escanear (`delete_audio_after_scan`) espera a los clips de
evidencia de la Fase 5: borrar antes dejaría las detecciones sin prueba.

## 13. La API y el panel (Fase 4)

Las rutas `/api/radar/*`, la subida directa al bucket con URL firmada y el
panel de revisión están explicados en [PANEL.md](PANEL.md).

## 14. Evidencia, rankings y exportes (Fase 5)

Clips de 30 s, borrado opcional del audio del set, rankings, CSV y ficha de
prensa: [REPORTES.md](REPORTES.md).
