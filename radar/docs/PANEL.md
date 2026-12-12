# ATKL Radar: la API y el panel (Fase 4)

La Fase 3 dejó un worker que toma trabajos de una cola en Postgres. La Fase 4
es la parte que usa una persona: rutas `/api/radar/*` en Express y un panel
dentro del admin del sitio para cargar el catálogo, subir sets y revisar lo
que Radar encontró.

![Revisión de un set](capturas/fase4-5-revision.jpg)

## 1. El recorrido completo

```
Panel ──POST /tracks/:id/upload──▶ API ── firma una URL PUT (15 min)
  │                                 │
  └──PUT del archivo──────────────▶ Bucket (R2)      ← el audio no pasa por Express
  │
  └──POST /tracks/:id/upload/confirm──▶ API ── HeadObject: ¿existe? ¿tipo y tamaño correctos?
                                         ├─ transacción: actualiza la fila + crea radar_jobs
                                         └─ toca el timbre POST /wake del worker
Worker ── toma el job (SKIP LOCKED) ── indexa o escanea ── escribe detecciones
Panel ── consulta /jobs cada 5 s mientras haya algo activo ── recarga las tablas
```

## 2. Subida en dos pasos con URL firmada

Un set de DJ pesa entre 150 MB y 2 GB. Hacerlo pasar por Express tendría tres
costos: memoria del servidor, el límite de cuerpo de Render y un timeout en
subidas largas. Por eso el navegador sube **directo al bucket** con una URL
firmada, y la API solo firma y después confirma.

- **La key la elige el servidor**: `masters/<id>/<uuid>.<ext>`. Si la eligiera
  el cliente, podría apuntar a la carpeta de otro track (`masters/7/…` desde
  el track 3) o escribir encima de una huella (`fingerprints/…`). Al confirmar,
  una regex anclada exige el prefijo exacto de ese registro, un UUID y una
  extensión permitida. Eso descarta `..`, otros prefijos y `.exe`.
- **Se valida antes de firmar y otra vez después de subir.** Antes: el MIME
  tiene que estar en una lista cerrada y el tamaño bajo el máximo (300 MB un
  master, 2 GB un set). Después: `HeadObject` lee lo que de verdad quedó en el
  bucket; si el tipo o el tamaño no calzan, el objeto se borra y la respuesta
  es 400. La firma incluye `Content-Type` y `Content-Length`, así que el
  navegador no puede mandar otra cosa con la misma URL.
- **El JWT no viaja al bucket.** El PUT usa un `axios` sin configurar, no la
  instancia de la API que agrega `Authorization`.
- **Checksums en `WHEN_REQUIRED`.** Las versiones nuevas del SDK de AWS
  agregan un CRC32 a cada PUT firmado. R2 lo rechaza cuando el que sube es un
  navegador, así que el cliente S3 solo calcula checksums cuando la operación
  los exige.

## 3. Encolar es una transacción

Confirmar actualiza la fila (`status: pending`, la key nueva) y crea el
`radar_jobs` **en la misma transacción**. Si la fila cambiara y el job no se
creara, quedaría un track "pendiente" para siempre. El timbre se toca recién
después del commit: si el worker despertara antes, buscaría un job que todavía
no es visible. Si el timbre falla (Railway tarda en despertar), no se pierde
nada, porque el job ya está en la tabla y el worker revisa la cola al arrancar.
La API responde 202 con `despierto: false`.

Mientras un registro tiene un job `queued` o `running`, firmar otra subida o
re-escanear responde 409. El filtro es un `where` sobre el `payload` JSONB
(`{track_id: 5}`), probado contra Postgres real en la prueba de punta a punta.

## 4. Candado y límites

- `router.use(verifyTokenAdmin)` va antes de cualquier ruta, no ruta por ruta.
  Así, una ruta nueva no puede quedar abierta por olvido.
- zod descarta los campos que no están en el schema. Un `master_key`,
  `status` o `reviewed_by` en el cuerpo no llega al modelo. `reviewed_by` sale
  del token.
- Las respuestas no incluyen `master_key` ni `audio_key`: el reproductor pide
  una URL firmada de 10 min a `/sets/:id/audio`.
- Firmar subidas, re-escanear, `/wake` y `/reindex` tienen un límite propio
  de 120 por hora, además del general. Así, un token robado o un bucle del
  cliente no puede llenar el bucket ni facturar horas de worker.
- `source_url` es solo una referencia y el servidor nunca la descarga.
  Descargar de SoundCloud, YouTube o Mixcloud queda fuera de alcance porque
  sus términos lo prohíben.

## 5. El panel

Vive en el admin existente (`AdminDashboard` → vista `radar`) y se carga con
`React.lazy`: son ~6 kB gzip que solo baja quien abre Radar.

| Pieza | Qué hace |
|---|---|
| `RadarPanel` | Pestañas Sets / Catálogo. Consulta `/jobs` cada 5 s **solo** mientras hay jobs activos; cuando el número de activos baja, recarga las tablas |
| `CatalogoRadar` | Alta de tracks (con su lanzamiento) y subida de masters |
| `SetsRadar` | Alta de sets, con DJ nuevo al vuelo, y subida del audio |
| `SetDetalle` | Reproductor, línea de tiempo, tabla de detecciones y revisión |
| `radarUi` | Insignia de estado y botón de subida con barra de progreso |

**La línea de tiempo no depende del color.** Cada estado se distingue por su
forma: pendiente lleva borde punteado, confirmada va rellena y descartada va
rayada y atenuada. Cada tramo es un `<button>` con un `aria-label` que dice el
track, los tiempos y el estado; al hacer clic, el reproductor salta a ese
punto. Un tramo de 5 s en un set de 2 h mide 0,02 %, así que hay un ancho
mínimo de 0,6 % para que se pueda ver y apretar.

**Windows no siempre informa el MIME de un `.flac` o `.aiff`** (`file.type`
llega vacío). `tipoDeAudio` usa entonces la extensión. En la prueba se subió
un `.flac` así.

Las funciones puras (formato de tiempo, posición en la línea, MIME, cambio de
tempo) tienen tests en `client/src/utils/__tests__/radar.test.ts`.

## 6. Prueba de punta a punta

Entorno local completo: Postgres 18, moto como S3, el worker con su rol SQL
restringido, la API y Vite. Recorrido:

1. Tres tracks sembrados **por la API** con un script (login → crear →
   firmar → PUT → confirmar). Con un job activo, firmar respondió 409. Un
   objeto con tipo falso respondió 400 y se borró.
2. Desde el panel, en Chrome: alta de un track y subida de su master; alta
   de un set con un DJ nuevo; subida del audio (FLAC, 6 min, con tres tracks
   del catálogo adentro).
3. El worker escaneó y encontró los tres tracks en los minutos esperados; el
   que no estaba en el set no apareció. Se revisaron: dos confirmadas, una
   descartada. Al re-escanear, las revisiones se mantuvieron y no se
   duplicó nada.

| | |
|---|---|
| ![Catálogo](capturas/fase4-1-catalogo.jpg) | ![Nuevo set](capturas/fase4-2-nuevo-set.jpg) |
| ![En cola](capturas/fase4-3-en-cola.jpg) | ![Lista de sets](capturas/fase4-4-lista-sets.jpg) |

## 7. Pendientes conocidos

- **Subidas huérfanas**: si alguien firma y nunca confirma, el objeto queda
  en el bucket. Se resuelve con una regla de lifecycle en R2 que borre
  `masters/` y `sets/` sin confirmar pasadas 24 h. Es configuración del
  bucket, no código.
- **La URL de subida sigue viva 15 min después de confirmar.** Quien la
  obtenga puede reemplazar el audio con el mismo tipo y tamaño máximo. El
  riesgo es acotado porque solo un admin recibe la URL. La solución completa
  es que al confirmar se copie el objeto (`CopyObject`) a una key definitiva.
- **Dos confirmaciones simultáneas** sobre la misma fila podrían crear dos
  jobs. El worker los procesa igual (el segundo rehace el primero). Un índice
  único parcial sobre los jobs activos lo cerraría.
- **CORS del bucket**: R2 tiene que permitir `PUT` desde el origen del panel
  con el header `Content-Type`; sin eso, el navegador bloquea la subida.
- **El contenido no se inspecciona en Express.** Un admin podría subir
  cualquier binario declarado como audio. Lo decodifica el worker (ffmpeg),
  que corre con el rol SQL restringido de la Fase 3.
