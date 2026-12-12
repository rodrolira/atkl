/**
 * Firmado de URLs contra el SDK real (firmar es local, no toca la red).
 * Lo que importa: tipo y tamaño quedan dentro de la firma, y sin credenciales
 * Radar responde 503 en vez de reventar.
 */
const VARS = ['RADAR_S3_ENDPOINT', 'RADAR_S3_BUCKET', 'RADAR_S3_ACCESS_KEY_ID', 'RADAR_S3_SECRET_ACCESS_KEY']

const cargar = () => {
  let mod
  jest.isolateModules(() => {
    mod = require('../src/services/radarStorage.js')
  })
  return mod
}

afterEach(() => VARS.forEach((v) => delete process.env[v]))

test('sin configuración responde 503', async () => {
  const { firmarSubida } = cargar()
  await expect(firmarSubida('masters/1/a.wav', 'audio/wav', 10)).rejects.toMatchObject({ status: 503 })
})

test('la URL de subida firma content-type y content-length y vence en 15 min', async () => {
  process.env.RADAR_S3_ENDPOINT = 'https://cuenta.r2.cloudflarestorage.com'
  process.env.RADAR_S3_BUCKET = 'atkl-radar'
  process.env.RADAR_S3_ACCESS_KEY_ID = 'AKIATEST'
  process.env.RADAR_S3_SECRET_ACCESS_KEY = 'secreto'
  const { firmarSubida } = cargar()

  const url = new URL(await firmarSubida('masters/1/a.wav', 'audio/wav', 1234))

  expect(url.host).toBe('cuenta.r2.cloudflarestorage.com')
  expect(url.pathname).toBe('/atkl-radar/masters/1/a.wav')
  expect(url.searchParams.get('X-Amz-Expires')).toBe('900')
  expect(url.searchParams.get('X-Amz-SignedHeaders').split(';')).toEqual(
    expect.arrayContaining(['content-length', 'content-type', 'host'])
  )
  // Sin checksum CRC32: el navegador no podría calcularlo y R2 rechazaría el PUT.
  expect(url.searchParams.has('x-amz-checksum-crc32')).toBe(false)
  expect(url.searchParams.has('x-amz-sdk-checksum-algorithm')).toBe(false)
})

test('la URL del clip lo baja como archivo con su nombre, tildes incluidas', async () => {
  process.env.RADAR_S3_ENDPOINT = 'https://cuenta.r2.cloudflarestorage.com'
  process.env.RADAR_S3_BUCKET = 'atkl-radar'
  process.env.RADAR_S3_ACCESS_KEY_ID = 'AKIATEST'
  process.env.RADAR_S3_SECRET_ACCESS_KEY = 'secreto'
  const { firmarDescarga } = cargar()

  const url = new URL(await firmarDescarga('clips/3/4.mp3', 'Vértigo - DJ "Ñ" - 2m05s.mp3'))

  expect(url.searchParams.get('response-content-disposition')).toBe(
    `attachment; filename="Vertigo - DJ N - 2m05s.mp3"; filename*=UTF-8''V%C3%A9rtigo%20-%20DJ%20%22%C3%91%22%20-%202m05s.mp3`
  )
  expect(url.searchParams.get('X-Amz-Expires')).toBe('600')

  // Sin un solo carácter latino, el nombre ASCII de respaldo no puede quedar en ".mp3".
  const cirilico = new URL(await firmarDescarga('clips/3/5.mp3', 'Ритуал.mp3'))
  expect(cirilico.searchParams.get('response-content-disposition')).toMatch(/^attachment; filename="descarga\.mp3"; filename\*=UTF-8''%D0/)
})
