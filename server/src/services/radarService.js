// services/radarService.js
// Lógica de /api/radar. Express no toca audio: firma subidas, valida lo que
// llegó al bucket, escribe filas y encola jobs en radar_jobs para el worker.
import { randomUUID } from 'node:crypto'
import sequelize from '../../db/sequelize.js'
import Release from '../models/release.model.js'
import { RadarTrack, RadarDj, RadarSet, RadarDetection, RadarJob } from '../models/radar.model.js'
import { TIPOS_AUDIO, MAX_BYTES } from '../../schemas/radar.schema.js'
import { firmarSubida, firmarDescarga, inspeccionar, borrarSinFallar, borrarVarios, SUBIDA_EXPIRA_S } from './radarStorage.js'
import { tocarTimbre } from './radarWorker.js'

const ACTIVOS = ['queued', 'running']

const fallo = (status, message) => Object.assign(new Error(message), { status })

const buscar = async (Modelo, id, nombre, opciones) => {
  const fila = await Modelo.findByPk(id, opciones)
  if (!fila) throw fallo(404, `${nombre} no encontrado`)
  return fila
}

/** El job pendiente o corriendo que ya trabaja sobre esta fila, si hay uno. */
const jobActivo = (type, campo, id) =>
  RadarJob.findOne({ where: { type, status: ACTIVOS, payload: { [campo]: id } } })

const sinJobActivo = async (type, campo, id) => {
  if (await jobActivo(type, campo, id)) throw fallo(409, 'Hay un proceso en curso para este registro; espera a que termine')
}

const existeOFalla = async (Modelo, id, mensaje) => {
  if (id != null && !(await Modelo.findByPk(id))) throw fallo(400, mensaje)
}

// --- Subidas en dos pasos -----------------------------------------------------
// 1) firmar: el servidor elige la clave (uuid + extensión según el MIME); el
//    cliente no nombra nada en el bucket.
// 2) confirmar: la clave tiene que ser una de las que este servidor firmaría
//    para ESTA fila, y el objeto tiene que existir con el tamaño y tipo
//    permitidos. Si no, se borra.

const firmarPara = async (prefijo, tipo, { content_type, size }) => {
  if (size > MAX_BYTES[tipo]) throw fallo(413, `El archivo supera el máximo de ${MAX_BYTES[tipo] / 1024 / 1024} MB`)
  const key = `${prefijo}/${randomUUID()}.${TIPOS_AUDIO[content_type]}`
  const url = await firmarSubida(key, content_type, size)
  return { key, url, headers: { 'Content-Type': content_type }, expira_en_s: SUBIDA_EXPIRA_S }
}

const EXTENSIONES = [...new Set(Object.values(TIPOS_AUDIO))].join('|')

const validarSubida = async (prefijo, tipo, key) => {
  const forma = new RegExp(`^${prefijo}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(${EXTENSIONES})$`)
  if (!forma.test(key)) throw fallo(400, 'Clave de subida inválida')

  const objeto = await inspeccionar(key)
  if (!objeto) throw fallo(400, 'El archivo no llegó al almacenamiento; vuelve a subirlo')
  if (!(objeto.contentType in TIPOS_AUDIO) || objeto.size <= 0 || objeto.size > MAX_BYTES[tipo]) {
    await borrarSinFallar(key)
    throw fallo(400, 'El archivo subido no tiene un formato o tamaño permitido')
  }
  return objeto
}

/** Encola dentro de la transacción y, ya confirmada, toca el timbre. */
const encolar = async (type, payload, actualizar) => {
  const job = await sequelize.transaction(async (transaction) => {
    await actualizar(transaction)
    return RadarJob.create({ type, payload }, { transaction })
  })
  return { job, despierto: await tocarTimbre() }
}

/** La estructura del bucket no sale de la API: el panel pide URLs firmadas. */
const sinClaves = (fila) => {
  const { master_key, audio_key, ...resto } = fila.toJSON()
  return resto
}

/** El panel sabe si hay clip; lo pide a /detections/:id/clip. */
const deteccionPublica = (fila) => {
  const { clip_key, ...resto } = fila.toJSON()
  return { ...resto, tiene_clip: Boolean(clip_key) }
}

// --- Catálogo -----------------------------------------------------------------

export const listarTracks = () =>
  RadarTrack.findAll({
    attributes: { exclude: ['master_key', 'audio_key'] },
    include: [{ model: Release, as: 'release', attributes: ['id', 'title'] }],
    order: [['title', 'ASC']],
  })

export const crearTrack = async (datos) => {
  await existeOFalla(Release, datos.release_id, 'El release elegido no existe')
  return RadarTrack.create(datos)
}

export const actualizarTrack = async (id, datos) => {
  const track = await buscar(RadarTrack, id, 'Track')
  await existeOFalla(Release, datos.release_id, 'El release elegido no existe')
  return sinClaves(await track.update(datos))
}

export const borrarTrack = async (id) => {
  const track = await buscar(RadarTrack, id, 'Track')
  if (await RadarDetection.count({ where: { track_id: id } })) {
    throw fallo(409, 'El track tiene detecciones: es evidencia y no se borra')
  }
  await sinJobActivo('index_track', 'track_id', id)
  const claves = [track.master_key, track.audio_key, track.algo_version && `fingerprints/${track.algo_version}/${id}.npz`]
  await track.destroy()
  await Promise.all(claves.map(borrarSinFallar))
}

export const firmarMaster = async (id, archivo) => {
  await buscar(RadarTrack, id, 'Track')
  await sinJobActivo('index_track', 'track_id', id)
  return firmarPara(`masters/${id}`, 'master', archivo)
}

export const confirmarMaster = async (id, key) => {
  const track = await buscar(RadarTrack, id, 'Track')
  await sinJobActivo('index_track', 'track_id', id)
  await validarSubida(`masters/${id}`, 'master', key)
  const anterior = track.master_key !== key ? track.master_key : null
  const r = await encolar('index_track', { track_id: id }, (transaction) =>
    track.update({ master_key: key, status: 'pending', error: null }, { transaction })
  )
  await borrarSinFallar(anterior) // un master anterior que no llegó a indexarse
  return { track: sinClaves(track), ...r }
}

// --- DJs ----------------------------------------------------------------------

export const listarDjs = () => RadarDj.findAll({ order: [['name', 'ASC']] })
export const crearDj = (datos) => RadarDj.create(datos)
export const actualizarDj = async (id, datos) => (await buscar(RadarDj, id, 'DJ')).update(datos)
export const borrarDj = async (id) => (await buscar(RadarDj, id, 'DJ')).destroy() // sus sets quedan sin DJ

// --- Sets ---------------------------------------------------------------------

export const listarSets = () =>
  RadarSet.findAll({
    attributes: { exclude: ['audio_key'] },
    include: [{ model: RadarDj, as: 'dj', attributes: ['id', 'name'] }],
    order: [['created_at', 'DESC']],
  })

export const crearSet = async (datos) => {
  await existeOFalla(RadarDj, datos.dj_id, 'El DJ elegido no existe')
  return RadarSet.create({ ...datos, status: 'draft' })
}

export const actualizarSet = async (id, datos) => {
  const set = await buscar(RadarSet, id, 'Set')
  await existeOFalla(RadarDj, datos.dj_id, 'El DJ elegido no existe')
  return sinClaves(await set.update(datos))
}

export const borrarSet = async (id) => {
  const set = await buscar(RadarSet, id, 'Set')
  await sinJobActivo('scan_set', 'set_id', id)
  const key = set.audio_key
  const clips = await RadarDetection.findAll({ where: { set_id: id }, attributes: ['clip_key'] })
  await set.destroy() // las detecciones caen en cascada
  await borrarSinFallar(key)
  await borrarVarios(clips.map((d) => d.clip_key).filter(Boolean))
}

export const detalleSet = async (id) => {
  const set = await buscar(RadarSet, id, 'Set', {
    include: [{ model: RadarDj, as: 'dj', attributes: ['id', 'name', 'country'] }],
  })
  const detecciones = await RadarDetection.findAll({
    where: { set_id: id },
    include: [{ model: RadarTrack, as: 'track', attributes: ['id', 'title', 'artist_credit', 'isrc'] }],
    order: [['start_s', 'ASC']],
  })
  // El reproductor no usa la clave: pide una URL firmada a /sets/:id/audio.
  return { ...sinClaves(set), tiene_audio: Boolean(set.audio_key), detecciones: detecciones.map(deteccionPublica) }
}

export const audioDelSet = async (id) => {
  const set = await buscar(RadarSet, id, 'Set')
  if (!set.audio_key) throw fallo(404, 'Este set no tiene audio guardado')
  // El worker puede escribir audio_key (para borrarlo): sólo se firma una clave de este set.
  if (!set.audio_key.startsWith(`sets/${set.id}/`)) throw fallo(404, 'El audio de este set no es válido')
  return { url: await firmarDescarga(set.audio_key) }
}

export const firmarSet = async (id, archivo) => {
  await buscar(RadarSet, id, 'Set')
  await sinJobActivo('scan_set', 'set_id', id)
  return firmarPara(`sets/${id}`, 'set', archivo)
}

export const confirmarSet = async (id, key) => {
  const set = await buscar(RadarSet, id, 'Set')
  await sinJobActivo('scan_set', 'set_id', id)
  const { size } = await validarSubida(`sets/${id}`, 'set', key)
  const anterior = set.audio_key !== key ? set.audio_key : null
  const r = await encolar('scan_set', { set_id: id }, (transaction) =>
    set.update({ audio_key: key, size_bytes: size, status: 'queued', error: null }, { transaction })
  )
  await borrarSinFallar(anterior)
  return { set: sinClaves(set), ...r }
}

export const reescanearSet = async (id) => {
  const set = await buscar(RadarSet, id, 'Set')
  if (!set.audio_key) throw fallo(409, 'El set no tiene audio para escanear')
  await sinJobActivo('scan_set', 'set_id', id)
  // Las detecciones revisadas se conservan: el worker solo reemplaza las pendientes.
  return encolar('scan_set', { set_id: id }, (transaction) => set.update({ status: 'queued', error: null }, { transaction }))
}

// --- Revisión -----------------------------------------------------------------

export const revisarDeteccion = async (id, review_status, adminId) => {
  const deteccion = await buscar(RadarDetection, id, 'Detección')
  const pendiente = review_status === 'pendiente'
  await deteccion.update({
    review_status,
    reviewed_by: pendiente ? null : adminId,
    reviewed_at: pendiente ? null : new Date(),
  })
  return deteccionPublica(deteccion)
}

// --- Jobs ---------------------------------------------------------------------

const ULTIMOS_JOBS = 50

export const listarJobs = () => RadarJob.findAll({ order: [['id', 'DESC']], limit: ULTIMOS_JOBS })

export const obtenerJob = (id) => buscar(RadarJob, id, 'Job')

export const despertar = async () => ({ despierto: await tocarTimbre() })

export const reindexar = async () => {
  if (await RadarJob.findOne({ where: { type: 'reindex_all', status: ACTIVOS } })) {
    throw fallo(409, 'Ya hay una reindexación en curso')
  }
  return encolar('reindex_all', {}, async () => {})
}
