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

## 9. Resultados de v1

*Pendiente: tabla de `uv run radar eval` completo (catálogo de 60, set de
2 h). La corrida del banco rápido (catálogo de 30, 2,25 h de sets) dio
100 % de recall, 0 falsos positivos contra tracks sin relación y 6 contra
hermanos, error de borde con mediana 0 s y p90 5 s, y ~25 s de proceso por
hora de audio en un hilo.*

## 10. Límites conocidos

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
- **Datos sintéticos.** Las cifras de arriba son indicativas. Un sintetizador
  no reproduce la variedad de un catálogo real: hacen falta los masters de
  ATKL y sets reales grabados en club para medir de verdad (decisión D7 del
  plan).
- **Catálogos de menos de 10 tracks.** El piso de ruido se mide contra el
  resto del catálogo; con 2 tracks no hay contra qué comparar y la
  percusión compartida da falsos positivos (medido: con 2 tracks, un ajeno
  salió detectado; con 12, ninguno). `radar scan` avisa en ese caso. Cargar
  tracks ajenos con `ingest --fondo` ayuda a la stop list, no al piso.
- **Tempo fuera de ±10 %.** La grilla llega hasta 0,90-1,10. Un DJ que pone un
  track de 140 a 160 BPM (+14 %) no se detecta en v1; los hashes invariantes a
  escala de la Fase 2 apuntan a eso.
