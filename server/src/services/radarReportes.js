// services/radarReportes.js
// Rankings, CSV de detecciones y clips de evidencia. Solo lectura: lo que
// cuenta como "sonó" es lo que un humano confirmó, nunca lo que detectó el motor.
import { QueryTypes } from 'sequelize'
import sequelize from '../../db/sequelize.js'
import { RadarDetection, RadarTrack, RadarSet, RadarDj } from '../models/radar.model.js'
import { firmarDescarga } from './radarStorage.js'

const fallo = (status, message) => Object.assign(new Error(message), { status })

const LIMITE_RANKING = 50
const LIMITE_CSV = 50_000

// La fecha de un set es la del evento; si nadie la cargó, la de subida.
const FECHA = 'COALESCE(s.played_on, s.created_at::date)'
// Fechas como replacements (Sequelize las escapa); CAST para que NULL tenga tipo.
const EN_RANGO = `(CAST(:desde AS date) IS NULL OR ${FECHA} >= CAST(:desde AS date))
  AND (CAST(:hasta AS date) IS NULL OR ${FECHA} <= CAST(:hasta AS date))`
const CONFIRMADAS = `d.review_status = 'confirmada' AND ${EN_RANGO}`

const consultar = (sql, rango) =>
  sequelize.query(sql, { replacements: { desde: rango.desde ?? null, hasta: rango.hasta ?? null }, type: QueryTypes.SELECT })

/** Tracks más tocados (sets y DJs distintos), DJs que más tocan ATKL y detecciones por mes. */
export const rankings = async (rango) => {
  const [tracks, djs, evolucion] = await Promise.all([
    consultar(
      `SELECT t.id, t.title, t.artist_credit, COUNT(DISTINCT d.set_id)::int AS sets,
              COUNT(DISTINCT s.dj_id)::int AS djs, COUNT(*)::int AS detecciones
         FROM radar_detections d
         JOIN radar_tracks t ON t.id = d.track_id
         JOIN radar_sets s ON s.id = d.set_id
        WHERE ${CONFIRMADAS}
        GROUP BY t.id
        ORDER BY sets DESC, djs DESC, detecciones DESC, t.title
        LIMIT ${LIMITE_RANKING}`,
      rango
    ),
    consultar(
      `SELECT dj.id, dj.name, dj.country, COUNT(DISTINCT d.set_id)::int AS sets,
              COUNT(DISTINCT d.track_id)::int AS tracks, COUNT(*)::int AS detecciones
         FROM radar_detections d
         JOIN radar_sets s ON s.id = d.set_id
         JOIN radar_djs dj ON dj.id = s.dj_id
        WHERE ${CONFIRMADAS}
        GROUP BY dj.id
        ORDER BY tracks DESC, sets DESC, detecciones DESC, dj.name
        LIMIT ${LIMITE_RANKING}`,
      rango
    ),
    consultar(
      `SELECT to_char(date_trunc('month', ${FECHA}), 'YYYY-MM') AS mes,
              COUNT(*)::int AS detecciones, COUNT(DISTINCT d.set_id)::int AS sets
         FROM radar_detections d
         JOIN radar_sets s ON s.id = d.set_id
        WHERE ${CONFIRMADAS}
        GROUP BY 1
        ORDER BY 1`,
      rango
    ),
  ])
  return { tracks, djs, evolucion }
}

// --- CSV ------------------------------------------------------------------------

/** h:mm:ss, o m:ss bajo la hora: igual que el panel. */
export const hms = (segundos) => {
  const s = Math.max(0, Math.floor(segundos))
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60))
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}

/**
 * Una celda RFC 4180. Un texto que empieza con = + - @ (o tab/CR) se abre en
 * Excel como fórmula: un nombre de DJ como =HYPERLINK(...) ejecutaría algo al
 * abrir el archivo. Va con un apóstrofo delante (OWASP, CSV injection).
 */
const celda = (valor) => {
  if (valor === null || valor === undefined) return ''
  let texto = String(valor)
  if (typeof valor === 'string' && /^[=+\-@\t\r\n]/.test(texto)) texto = `'${texto}`
  return /[",\r\n]/.test(texto) || texto !== String(valor) ? `"${texto.replace(/"/g, '""')}"` : texto
}

const COLUMNAS = [
  ['deteccion_id', (r) => r.id],
  ['estado', (r) => r.review_status],
  ['fecha', (r) => r.fecha],
  ['dj', (r) => r.dj],
  ['pais', (r) => r.country],
  ['set', (r) => r.set],
  ['evento', (r) => r.event],
  ['track', (r) => r.track],
  ['artista', (r) => r.artist],
  ['isrc', (r) => r.isrc],
  ['inicio', (r) => hms(r.start_s)],
  ['fin', (r) => hms(r.end_s)],
  ['inicio_s', (r) => Math.round(r.start_s)],
  ['confianza', (r) => Number(r.confidence).toFixed(2)],
  ['enlace_set', (r) => r.source_url],
]

/** Todas las detecciones del rango (con su estado): el filtro fino se hace en la planilla. */
export const csvDetecciones = async (rango) => {
  const filas = await consultar(
    `SELECT d.id, d.review_status, to_char(${FECHA}, 'YYYY-MM-DD') AS fecha, dj.name AS dj, dj.country,
            s.title AS set, s.event, t.title AS track, t.artist_credit AS artist, t.isrc,
            d.start_s, d.end_s, d.confidence, s.source_url
       FROM radar_detections d
       JOIN radar_sets s ON s.id = d.set_id
       JOIN radar_tracks t ON t.id = d.track_id
       LEFT JOIN radar_djs dj ON dj.id = s.dj_id
      WHERE ${EN_RANGO}
      ORDER BY ${FECHA} DESC, s.id, d.start_s
      LIMIT ${LIMITE_CSV}`,
    rango
  )
  const lineas = [COLUMNAS.map(([nombre]) => nombre).join(',')]
  for (const fila of filas) lineas.push(COLUMNAS.map(([, valor]) => celda(valor(fila))).join(','))
  // BOM: sin él Excel abre el UTF-8 como Latin-1 y rompe las tildes.
  return `﻿${lineas.join('\r\n')}\r\n`
}

// --- Clips ----------------------------------------------------------------------

/** "Ritual - Ksenia - 47m12s.mp3": se entiende en la carpeta de descargas de quien lo recibe. */
const nombreClip = (d) => {
  const s = Math.floor(d.start_s)
  const minuto = `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
  return `${d.track?.title ?? 'track'} - ${d.set?.dj?.name ?? d.set?.title ?? 'set'} - ${minuto}.mp3`.replace(/[/\\:*?"<>|]/g, '-')
}

export const clipDeDeteccion = async (id) => {
  const deteccion = await RadarDetection.findByPk(id, {
    include: [
      { model: RadarTrack, as: 'track', attributes: ['title'] },
      { model: RadarSet, as: 'set', attributes: ['title'], include: [{ model: RadarDj, as: 'dj', attributes: ['name'] }] },
    ],
  })
  if (!deteccion) throw fallo(404, 'Detección no encontrada')
  if (!deteccion.clip_key) throw fallo(404, 'Esta detección todavía no tiene clip; vuelve a escanear el set')
  // El worker escribe exactamente esta clave. Cualquier otra (p. ej. la de un
  // master, si el worker estuviera comprometido) no se firma.
  if (deteccion.clip_key !== `clips/${deteccion.set_id}/${deteccion.id}.mp3`) {
    throw fallo(404, 'El clip de esta detección no es válido')
  }
  return { url: await firmarDescarga(deteccion.clip_key, nombreClip(deteccion)) }
}
