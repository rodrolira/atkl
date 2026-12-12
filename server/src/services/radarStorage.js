// services/radarStorage.js
// Bucket privado de Radar (Cloudflare R2 por la API S3). El audio nunca pasa
// por Express: el panel pide una URL firmada, sube directo al bucket y después
// confirma. Express solo firma, inspecciona y borra.
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

/** Una subida firmada vale 15 min: alcanza para 2 GB con 20 Mbit/s y no queda viva días. */
export const SUBIDA_EXPIRA_S = 15 * 60
/** Escuchar un set desde el panel: 10 min, el reproductor vuelve a pedirla si vence. */
export const DESCARGA_EXPIRA_S = 10 * 60

let cliente = null

const config = () => {
  const { RADAR_S3_ENDPOINT, RADAR_S3_BUCKET, RADAR_S3_ACCESS_KEY_ID, RADAR_S3_SECRET_ACCESS_KEY } = process.env
  if (!RADAR_S3_ENDPOINT || !RADAR_S3_BUCKET || !RADAR_S3_ACCESS_KEY_ID || !RADAR_S3_SECRET_ACCESS_KEY) {
    const error = new Error('Radar no tiene almacenamiento configurado')
    error.status = 503
    throw error
  }
  return { endpoint: RADAR_S3_ENDPOINT, bucket: RADAR_S3_BUCKET }
}

const s3 = () => {
  const { endpoint } = config()
  if (!cliente) {
    cliente = new S3Client({
      endpoint,
      region: process.env.RADAR_S3_REGION || 'auto',
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.RADAR_S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.RADAR_S3_SECRET_ACCESS_KEY,
      },
      // Los SDK nuevos agregan un checksum CRC32 a cada PUT. En una URL firmada
      // el navegador no lo puede calcular y R2 rechaza la subida: solo cuando
      // la operación lo exija.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    })
  }
  return cliente
}

/**
 * URL para un PUT directo. Content-Type y Content-Length van dentro de la
 * firma: el navegador no puede mandar otro formato ni un archivo más grande
 * que el que declaró (y que el schema ya validó).
 */
export const firmarSubida = async (key, contentType, size) =>
  getSignedUrl(
    s3(),
    new PutObjectCommand({ Bucket: config().bucket, Key: key, ContentType: contentType, ContentLength: size }),
    { expiresIn: SUBIDA_EXPIRA_S, signableHeaders: new Set(['content-type', 'content-length']) }
  )

/** RFC 6266: nombre ASCII de respaldo y el real en UTF-8 (filename*), para tildes y ñ. */
const comoDescarga = (nombre) => {
  const limpio = nombre.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '')
  const extension = /\.\w+$/.exec(nombre)?.[0] ?? ''
  // Un título en otro alfabeto quedaría como ".mp3": el respaldo necesita un nombre.
  const ascii = /[A-Za-z0-9]/.test(limpio.slice(0, limpio.length - extension.length)) ? limpio : `descarga${extension}`
  const utf8 = encodeURIComponent(nombre).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`
}

/** Con `nombre`, el navegador lo baja como archivo con ese nombre en vez de reproducirlo. */
export const firmarDescarga = async (key, nombre) =>
  getSignedUrl(
    s3(),
    new GetObjectCommand({
      Bucket: config().bucket,
      Key: key,
      ...(nombre && { ResponseContentDisposition: comoDescarga(nombre) }),
    }),
    { expiresIn: DESCARGA_EXPIRA_S }
  )

/** Tamaño y tipo reales del objeto, o null si no existe. */
export const inspeccionar = async (key) => {
  try {
    const r = await s3().send(new HeadObjectCommand({ Bucket: config().bucket, Key: key }))
    return { size: Number(r.ContentLength), contentType: r.ContentType }
  } catch (error) {
    if (error?.name === 'NotFound' || error?.$metadata?.httpStatusCode === 404) return null
    throw error
  }
}

export const borrar = async (key) => s3().send(new DeleteObjectCommand({ Bucket: config().bucket, Key: key }))

/** Borrar sin que un fallo del bucket tumbe la operación: queda en el log para limpiarlo a mano. */
export const borrarSinFallar = async (key) => {
  if (!key) return
  try {
    await borrar(key)
  } catch (error) {
    console.error('[radar] no se pudo borrar del bucket', key, error?.name)
  }
}

/** Los clips de un set: uno por uno, en paralelo (un set tiene decenas, no miles). */
export const borrarVarios = (keys) => Promise.all(keys.map(borrarSinFallar))
