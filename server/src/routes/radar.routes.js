// routes/radar.routes.js
// /api/radar/*: todo exige JWT de admin (router.use, no ruta por ruta, para que
// una ruta nueva no pueda quedar abierta por olvido). Se monta en /api/radar y
// no en /api, así el middleware no alcanza a las demás rutas.
import express from 'express'
import rateLimit from 'express-rate-limit'
import * as radar from '../services/radarService.js'
import { verifyTokenAdmin } from '../middlewares/verifyTokenAdmin.js'
import { validarIdNumerico } from '../middlewares/validarIdNumerico.js'
import { mensajeSeguro } from '../utils/mensajeSeguro.js'
import { validarArtista as validar } from '../../schemas/artist.schema.js'
import {
  crearTrackSchema,
  actualizarTrackSchema,
  crearDjSchema,
  actualizarDjSchema,
  crearSetSchema,
  actualizarSetSchema,
  subidaSchema,
  confirmarSubidaSchema,
  revisionSchema,
  rangoSchema,
} from '../../schemas/radar.schema.js'
import { rankings, csvDetecciones, clipDeDeteccion } from '../services/radarReportes.js'

const router = express.Router()
router.use(verifyTokenAdmin)

const id = validarIdNumerico()

// Lo caro (firmar subidas de hasta 2 GB, despertar el worker de Railway) lleva
// un freno propio además del general de la API: un token robado o un bucle del
// cliente no puede llenar el bucket ni facturar horas de worker.
const caro = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Demasiadas subidas o escaneos seguidos. Intenta de nuevo en un rato.' },
})
router.use(
  ['/tracks/:id/upload', '/sets/:id/upload', '/sets/:id/rescan', '/wake', '/reindex', '/rankings', '/detections.csv'],
  caro
)

/** 4xx tal cual, 5xx sin filtrar internals (mensajeSeguro). */
const responderError = (req, res, error) => {
  const codigo = error.status ?? 500
  if (codigo >= 500) console.error('[radar]', req.method, req.originalUrl, error)
  res.status(codigo).json({ message: mensajeSeguro(error), errores: error.errores })
}

const manejar = (fn, status = 200) => async (req, res) => {
  try {
    const datos = await fn(req, Number(req.params.id))
    if (datos === undefined) return res.status(204).end()
    res.status(status).json(datos)
  } catch (error) {
    responderError(req, res, error)
  }
}

const cuerpo = (schema) => (req) => validar(schema, req.body ?? {})

// Catálogo
router.get('/tracks', manejar(() => radar.listarTracks()))
router.post('/tracks', manejar((req) => radar.crearTrack(cuerpo(crearTrackSchema)(req)), 201))
router.put('/tracks/:id', id, manejar((req, n) => radar.actualizarTrack(n, cuerpo(actualizarTrackSchema)(req))))
router.delete('/tracks/:id', id, manejar((req, n) => radar.borrarTrack(n)))
router.post('/tracks/:id/upload', id, manejar((req, n) => radar.firmarMaster(n, cuerpo(subidaSchema)(req))))
router.post('/tracks/:id/upload/confirm', id, manejar((req, n) => radar.confirmarMaster(n, cuerpo(confirmarSubidaSchema)(req).key), 202))

// DJs
router.get('/djs', manejar(() => radar.listarDjs()))
router.post('/djs', manejar((req) => radar.crearDj(cuerpo(crearDjSchema)(req)), 201))
router.put('/djs/:id', id, manejar((req, n) => radar.actualizarDj(n, cuerpo(actualizarDjSchema)(req))))
router.delete('/djs/:id', id, manejar((req, n) => radar.borrarDj(n)))

// Sets
router.get('/sets', manejar(() => radar.listarSets()))
router.post('/sets', manejar((req) => radar.crearSet(cuerpo(crearSetSchema)(req)), 201))
router.get('/sets/:id', id, manejar((req, n) => radar.detalleSet(n)))
router.put('/sets/:id', id, manejar((req, n) => radar.actualizarSet(n, cuerpo(actualizarSetSchema)(req))))
router.delete('/sets/:id', id, manejar((req, n) => radar.borrarSet(n)))
router.get('/sets/:id/audio', id, manejar((req, n) => radar.audioDelSet(n)))
router.post('/sets/:id/upload', id, manejar((req, n) => radar.firmarSet(n, cuerpo(subidaSchema)(req))))
router.post('/sets/:id/upload/confirm', id, manejar((req, n) => radar.confirmarSet(n, cuerpo(confirmarSubidaSchema)(req).key), 202))
router.post('/sets/:id/rescan', id, manejar((req, n) => radar.reescanearSet(n), 202))

// Revisión: PUT porque CORS de la app no permite PATCH.
router.put('/detections/:id', id, manejar((req, n) => radar.revisarDeteccion(n, cuerpo(revisionSchema)(req).review_status, req.adminId)))

router.get('/detections/:id/clip', id, manejar((req, n) => clipDeDeteccion(n)))

// Reportes: rankings (solo confirmadas) y CSV (todas, con su estado).
const rango = (req) => validar(rangoSchema, req.query ?? {})
router.get('/rankings', manejar((req) => rankings(rango(req))))
router.get('/detections.csv', async (req, res) => {
  try {
    const csv = await csvDetecciones(rango(req))
    const hoy = new Date().toISOString().slice(0, 10)
    res.attachment(`atkl-radar-detecciones-${hoy}.csv`).type('text/csv; charset=utf-8').send(csv)
  } catch (error) {
    responderError(req, res, error)
  }
})

// Cola
router.get('/jobs', manejar(() => radar.listarJobs()))
router.get('/jobs/:id', id, manejar((req, n) => radar.obtenerJob(n)))
router.post('/wake', manejar(() => radar.despertar(), 202))
router.post('/reindex', manejar(() => radar.reindexar(), 202))

export default router
