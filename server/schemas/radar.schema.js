import { z } from 'zod'
import { REVIEW_STATUS } from '../src/models/radar.model.js'

/**
 * Validación de /api/radar/*. Llega JSON (no multipart), así que los tipos son
 * reales; un texto opcional vacío ("") pasa a null para poder borrarlo desde
 * el panel. Zod descarta las claves no declaradas: claves del bucket, estados
 * o ids que mande el cliente no llegan al modelo.
 */

/** MIME aceptado → extensión con la que se guarda. La extensión del nombre del archivo no se usa. */
export const TIPOS_AUDIO = {
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
}

const MB = 1024 * 1024
/** Topes de subida: un master de 10 min en WAV 24 bit pesa ~150 MB; un set de 3 h en WAV, ~1,9 GB. */
export const MAX_BYTES = { master: 300 * MB, set: 2048 * MB }

const texto = z.string().trim()

const vacioANull = (schema) =>
  z
    .union([schema, z.literal('')])
    .nullable()
    .optional()
    .transform((v) => (v === '' ? null : v))

const esUrl = (protocolos) => (valor) => {
  try {
    return protocolos.includes(new URL(valor).protocol)
  } catch {
    return false
  }
}

const linkHttps = vacioANull(texto.max(500).refine(esUrl(['https:']), 'Tiene que ser un link https://'))

const idOpcional = z.number().int().positive().nullable().optional()

const trackBase = {
  title: texto.min(1, 'El título es obligatorio').max(255),
  artist_credit: texto.min(1, 'El artista es obligatorio').max(255),
  release_id: idOpcional,
  isrc: vacioANull(
    texto.toUpperCase().regex(/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/, 'ISRC inválido (12 caracteres, ej. CLABC2400001)')
  ),
  bpm: z.number().min(40).max(250).nullable().optional(),
  musical_key: vacioANull(texto.max(8)),
}
export const crearTrackSchema = z.object(trackBase)
export const actualizarTrackSchema = z.object(trackBase).partial()

const djBase = {
  name: texto.min(1, 'El nombre es obligatorio').max(255),
  instagram_url: linkHttps,
  soundcloud_url: linkHttps,
  ra_url: linkHttps,
  country: vacioANull(texto.toUpperCase().regex(/^[A-Z]{2}$/, 'País en código ISO de 2 letras (CL, DE...)')),
}
export const crearDjSchema = z.object(djBase)
export const actualizarDjSchema = z.object(djBase).partial()

const setBase = {
  title: texto.min(1, 'El título es obligatorio').max(255),
  dj_id: idOpcional,
  event: vacioANull(texto.max(255)),
  played_on: vacioANull(texto.regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha en formato AAAA-MM-DD')),
  // Solo referencia escrita a mano: Radar nunca descarga desde esta URL.
  source_url: vacioANull(texto.max(500).refine(esUrl(['https:', 'http:']), 'Tiene que ser un link http(s)://')),
  // El worker lo aplica recién cuando cada detección tiene su clip de evidencia.
  delete_audio_after_scan: z.boolean().optional(),
}
export const crearSetSchema = z.object(setBase)
export const actualizarSetSchema = z.object(setBase).partial()

export const subidaSchema = z.object({
  content_type: z.enum(Object.keys(TIPOS_AUDIO), {
    errorMap: () => ({ message: 'Formato no aceptado: MP3, WAV, FLAC, AIFF, AAC o M4A' }),
  }),
  size: z.number().int().positive('El archivo está vacío'),
})

export const confirmarSubidaSchema = z.object({ key: texto.min(1).max(255) })

export const revisionSchema = z.object({ review_status: z.enum(REVIEW_STATUS) })

/** AAAA-MM-DD que además sea una fecha real (2026-13-45 no pasa). */
const fecha = texto.regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha en formato AAAA-MM-DD').refine(
  (v) => {
    const d = new Date(`${v}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) // 2026-02-30 "existe" para Date
  },
  'Fecha inexistente'
)

/** Filtro de rankings y CSV, desde el query string. */
export const rangoSchema = z
  .object({ desde: fecha.optional(), hasta: fecha.optional() })
  .refine((r) => !r.desde || !r.hasta || r.desde <= r.hasta, '"Desde" no puede ser posterior a "hasta"')
