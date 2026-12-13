# Fase 5: evidencia, rankings y exportes

Qué se agregó para que una detección sirva fuera del panel (en un mail a un
DJ, en una nota de prensa, en una planilla) y por qué está hecho así.

![Rankings](capturas/fase5-rankings.jpg)

## 1. Clips de evidencia de 30 segundos

**Qué:** por cada detección, el worker corta 30 s del set original y los sube a
`clips/{set_id}/{detection_id}.mp3` (MP3 192 kbps, sin metadatos). En el panel,
cada detección confirmada tiene **Descargar clip**.

**Cuándo se cortan: al escanear, no al confirmar.** Es la decisión que más
pesa de la fase. Si el clip se cortara recién cuando alguien confirma, el set
tendría que seguir en el bucket hasta que alguien lo revise, y eso choca con la
opción de borrar el audio para ahorrar espacio. Al cortarlos al escanear, el
audio se puede borrar apenas termina el job sin perder la prueba. El costo es
guardar clips de detecciones que después se descartan. Son ~700 KB cada una, y
un set de 2 horas rara vez pasa de 30 detecciones: ~20 MB contra los ~200 MB
del set.

**Desde dónde se corta.** Se corta del archivo que subió el usuario, no de la
copia mono a 16 kHz que usa el motor: un clip para prensa tiene que sonar bien.
`-ss` va antes de `-i`, así ffmpeg salta directo al minuto pedido en vez de
decodificar todo lo anterior.

**Qué ventana.** `clip_window()` en `jobs.py`:

```python
length = min(30, duracion_del_set)
centro = inicio + min(length, fin - inicio) / 2
desde  = min(max(centro - length / 2, 0), duracion - length)
```

Si la detección dura más de 30 s, el clip empieza donde empieza la detección
(es el momento que alguien va a querer escuchar). Si dura menos, el clip la
centra. Siempre queda dentro del set, aunque la detección esté pegada al
principio o al final. Hay un test parametrizado con los cuatro casos.

**Re-escanear no deja basura.** Al re-escanear se borran las detecciones
`pendiente` y se insertan las nuevas. El `DELETE ... RETURNING clip_key`
devuelve los clips de las filas que realmente se borraron, y solo esos se
eliminan del bucket. Si alguien confirmó una detección mientras el job corría,
su fila no se borra (el `WHERE review_status = 'pendiente'` ya no la toma), así
que su clip tampoco. Las detecciones revisadas que todavía no tienen clip lo
reciben en el mismo escaneo.

**Orden de borrado:** primero se marca el set `done` y se confirma la
transacción, después se borran los clips viejos del bucket. Si el borrado
falla, queda un objeto huérfano (que solo ocupa espacio), nunca una detección
que apunta a un clip que ya no existe. Por eso esos borrados son "silenciosos":
se registran en el log y no fallan el job.

**El nombre del archivo.** La URL firmada lleva `ResponseContentDisposition`,
así el navegador baja el clip como `Pulso Norte - Ksenia - 0m30s.mp3` y no como
`17.mp3`. Va en los dos formatos de RFC 6266: `filename="..."` en ASCII (sin
tildes ni comillas, para navegadores viejos) y `filename*=UTF-8''...`
percent-encoded para el nombre real con tildes. Los caracteres que Windows no
acepta en un nombre (`/\:*?"<>|`) se reemplazan por `-`.

## 2. Borrar el audio del set después de escanear

Al crear un set hay un checkbox: *Borrar el audio del set después de
escanearlo*. Si está marcado, cuando el job termina bien el worker borra el
objeto del bucket, pone `audio_key = NULL` y anota `audio_deleted_at`. Se
conservan las detecciones y sus clips.

![Set con el audio borrado](capturas/fase5-audio-borrado.jpg)

En el detalle, un set así no muestra reproductor ni **Re-escanear**, sino un
aviso. Re-escanear necesitaría el audio, y ofrecer "subir otra vez" en el mismo
set mezclaría detecciones de dos archivos que podrían no ser el mismo.

**Permisos del worker.** El rol `radar_worker` tiene UPDATE por columna. La
prueba de punta a punta con el rol real (los tests de BD corren como dueño) lo
mostró: el worker no podía anotar `clip_key` ni limpiar `audio_key`. Se
agregaron:

- `radar_sets`: UPDATE de `audio_key, audio_deleted_at`.
- `radar_detections`: UPDATE de `clip_key, updated_at`, con la política RLS
  `USING (clip_key IS NULL) WITH CHECK (clip_key = 'clips/' || set_id || '/' || id || '.mp3')`.
  El worker puede anotar el clip **una vez** y **solo con su clave exacta**. No
  puede reemplazar el clip de una evidencia que ya tiene uno, ni apuntarlo a
  otro objeto del bucket (por ejemplo un master), ni tocar `review_status`
  (no tiene el GRANT). Las tres cosas se probaron como `radar_worker`:
  `UPDATE 0`, `violates row-level security policy` y `permission denied`.

**Defensa en la API también.** La revisión de seguridad de la fase señaló que,
si el worker estuviera comprometido, podría escribir en `clip_key` o en
`audio_key` la clave de otro objeto, y la API la firmaría. Además de la
política RLS, la API ahora firma un clip solo si la clave es exactamente
`clips/{set_id}/{id}.mp3`, y el audio de un set solo si empieza por
`sets/{id}/`. `audio_key` en `radar_sets` no tiene RLS, así que ahí esta
validación es la única barrera. El CSV y los rankings pasan por el mismo
limitador de pedidos que las subidas, porque son las consultas más pesadas
del panel.

Un rol creado antes de esta fase necesita el parche:
`psql "<DATABASE_URL del dueño>" -f radar/sql/rol-worker-fase5.sql`
(idempotente).

## 3. Rankings

![Gráfico mensual con tooltip](capturas/fase5-grafico-tooltip.jpg)

Pestaña **Rankings** del panel, `GET /api/radar/rankings?desde=&hasta=`:

- **Tracks más tocados**, ordenables por cantidad de sets o por DJs distintos.
- **DJs que más tocan ATKL**, con cuántos tracks distintos y en cuántos sets.
- **Detecciones confirmadas por mes**.

**Solo cuenta lo confirmado.** Una detección pendiente es una sospecha del
motor, no un hecho. Si contara, un falso positivo inflaría el ranking justo en
el lugar donde más se va a mirar. El proyecto prefiere perder una detección a
mostrar una falsa, y eso vale también para los números.

**Qué fecha.** `COALESCE(played_on, created_at::date)`: la fecha del evento si
se cargó y, si no, la de subida. Filtrar por la fecha de subida haría que un set
de marzo subido en junio contara en junio.

**Un mes en cero también es un dato.** La consulta solo devuelve meses con
detecciones; `mesesContinuos()` en el cliente rellena los huecos. Sin eso, un
mes sin detecciones desaparecería del eje y dos meses separados por medio año
quedarían pegados.

**El gráfico** es SVG propio (sin librería de gráficos: es una sola serie de
barras y el panel ya pesa poco). Sigue las reglas de la skill de dataviz: una
serie, un solo color (el rojo del sello, validado contra el fondo: contraste
≥ 3:1), sin leyenda porque el título dice qué se grafica, barras de ≤ 24 px con
el extremo redondeado y la base recta, grilla tenue, etiqueta solo en el
máximo, y eje Y en números redondos (`ticksLimpios()`: paso 1, 2 o 5 × 10ⁿ,
nunca decimales porque son conteos). El tooltip aparece con el mouse **y con el
foco del teclado**. Cada barra tiene `aria-label`, y debajo hay una tabla con
los mismos datos ("Ver los datos como tabla"), así ningún valor depende de
pasar el mouse.

**Al refiltrar** se mantiene lo anterior atenuado hasta que llegan los datos
nuevos: no hay esqueleto ni salto de layout.

## 4. CSV de detecciones

`GET /api/radar/detections.csv?desde=&hasta=`, botón **Exportar CSV**. A
diferencia de los rankings trae **todas** las detecciones del rango, con su
columna `estado`: el CSV es para auditar, y ahí también interesa lo descartado.

Columnas: `deteccion_id, estado, fecha, dj, pais, set, evento, track, artista,
isrc, inicio, fin, inicio_s, confianza, enlace_set`. Tope de 50 000 filas.

**Inyección de fórmulas.** Un CSV se abre en Excel, y Excel ejecuta una celda
que empieza con `=`, `+`, `-` o `@` como fórmula. El nombre de un DJ o de un
evento lo escribe una persona y podría ser `=HYPERLINK("http://...")`. Toda
celda de texto que empiece con `= + - @`, tab o retorno de carro se antepone
con `'` y va entre comillas (recomendación de OWASP). En la prueba de punta a
punta, un DJ llamado `=HYPERLINK("x")` salió como `"'=HYPERLINK(""x"")"`. En el
panel ese nombre se ve como texto plano: React escapa todo.

**Excel y los acentos.** El archivo empieza con BOM UTF-8 y usa CRLF; sin el
BOM, Excel en Windows abre "Vértigo" como "VÃ©rtigo".

**Coma o punto y coma.** El separador es la coma (RFC 4180). Excel con
configuración regional es-CL espera `;` y puede abrir todo en una columna. En
ese caso: *Datos → Desde texto/CSV* y elegir coma, o abrirlo en Google Sheets,
que detecta solo. Se eligió la coma porque es lo que leen pandas, Sheets y
cualquier otra herramienta sin configurar nada.

El CSV se baja con `axios` como blob (necesita el JWT) y se guarda con un link
temporal. El nombre del archivo se arma en el cliente: leer
`Content-Disposition` desde otro origen exigiría exponer ese header en CORS.

## 5. Ficha de prensa

**Copiar ficha** (en detecciones confirmadas) copia al portapapeles un texto
listo para pegar:

```
ATKL Radar · Ficha de detección
«Pulso Norte» de Artista de prueba sonó en «Warm-up» de Ksenia, en el minuto 0:30.

Track: Pulso Norte — Artista de prueba
ISRC: CLATK2600001
DJ: Ksenia
Set: Warm-up
Fecha: 2026-12-05
Tramo: 0:30 – 1:39
```

Las líneas sin dato (evento, ISRC, enlace) no aparecen. El texto sale de
`fichaPrensa()`, una función pura con test, y todas las frases están en los
archivos de idioma (es/en). El tempo y la confianza no van en la ficha: son
datos internos del motor, no de prensa.

## 6. Cómo se probó

- **Worker** (pytest, 63 tests con Postgres + moto): ventana del clip, que el
  clip dure lo pedido, clips obsoletos al re-escanear, borrado del audio.
- **API** (jest, 64 tests): auth en las rutas nuevas, fechas inválidas e
  invertidas → 400, CSV con BOM y fórmulas neutralizadas, nombre del clip,
  borrado de clips al borrar el set, que `clip_key` nunca salga en una
  respuesta.
- **Cliente** (vitest, 78 tests): `mesesContinuos`, `ticksLimpios`,
  `fichaPrensa`.
- **Punta a punta** (Postgres + moto + worker con su rol real + API + panel):
  3 tracks, 2 sets en meses distintos (uno con borrado de audio), clips de
  30,0 s, rankings, filtro por fecha, CSV y ficha copiada desde el panel.

## 7. Pendiente y límites conocidos

- **Estimación de tempo.** En una corrida de esta fase el motor informó +4,1 %
  de tempo para un track sintético que en realidad no estaba acelerado, con
  confianza 1,0. En la corrida final de punta a punta el mismo caso dio +0,1 %.
  La detección y el minuto fueron correctos en ambas; lo que varía es el número
  de tempo. Por eso no va en la ficha de prensa. Queda para revisar en el motor.
- **Ancho de celular (390 px): revisado y corregido.** Se probó en un iframe
  de 390 px. El panel se salía de la pantalla por dos razones:
  1. El contenedor del dashboard centra a sus hijos (`items-center`), así que
     la raíz del panel tomaba el ancho de su contenido (518 px) en vez del
     disponible (275 px). Se arregló con `w-full min-w-0`.
  2. Los grids de una columna implícita no bajan del ancho mínimo de su
     contenido, y con eso las tablas de rankings no llegaban a hacer scroll
     dentro de su caja. Se arregló con `grid-cols-1`, que es `minmax(0, 1fr)`.

  Ahora ninguna vista desborda: Sets, Catálogo, Rankings y el detalle de un
  set. Las tablas anchas se deslizan en horizontal dentro de su caja.
  Capturas: `capturas/fase5-movil-detalle.png` y
  `capturas/fase5-movil-rankings.png`. Falta probarlo en un teléfono físico.
  Otra cosa que se ve a ese ancho: el sidebar del admin general deja asomar
  texto cortado en la franja de la izquierda. Ese componente es anterior al
  Radar y no se tocó.
- **Clips de detecciones descartadas** quedan en el bucket hasta que se borre el
  set. Si el espacio llega a importar, un job que borre los clips de
  descartadas con más de N días lo resuelve.
