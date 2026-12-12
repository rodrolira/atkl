/**
 * Tests de /api/radar. Modelos, transacción y bucket mockeados (no hay base ni
 * R2); el JWT es real para probar el candado de admin. La forma de las URLs
 * firmadas se prueba aparte, contra el SDK de verdad, en radarStorage.test.js.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import { RadarTrack, RadarSet, RadarDetection, RadarJob, RadarDj } from '../src/models/radar.model.js'
import Release from '../src/models/release.model.js'
import * as storage from '../src/services/radarStorage.js'
import sequelize from '../db/sequelize.js'

const modelo = () => ({
  findAll: jest.fn(async () => []),
  findByPk: jest.fn(),
  findOne: jest.fn(async () => null),
  count: jest.fn(async () => 0),
  create: jest.fn(async (datos) => ({ id: 1, ...datos })),
})

jest.mock('../src/models/radar.model.js', () => ({
  __esModule: true,
  REVIEW_STATUS: ['pendiente', 'confirmada', 'descartada'],
  RadarTrack: modelo(),
  RadarDj: modelo(),
  RadarSet: modelo(),
  RadarDetection: modelo(),
  RadarJob: modelo(),
}))
jest.mock('../src/models/release.model.js', () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock('../db/sequelize.js', () => ({
  __esModule: true,
  default: { transaction: jest.fn(async (fn) => fn('tx')), query: jest.fn(async () => []) },
}))
jest.mock('../src/services/radarStorage.js', () => ({
  __esModule: true,
  SUBIDA_EXPIRA_S: 900,
  firmarSubida: jest.fn(async (key) => `https://bucket.test/${key}?firma`),
  firmarDescarga: jest.fn(async (key) => `https://bucket.test/${key}?descarga`),
  borrarVarios: jest.fn(async () => {}),
  inspeccionar: jest.fn(),
  borrarSinFallar: jest.fn(async () => {}),
}))

import radarRouter from '../src/routes/radar.routes.js'

process.env.SECRET = 'test-secret'
const auth = `Bearer ${jwt.sign({ role: 'admin', adminId: 7 }, process.env.SECRET)}`

const app = express()
app.use(express.json())
app.use('/api/radar', radarRouter)

const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const MB = 1024 * 1024

/** Fila con update() que devuelve la fila mezclada, como Sequelize. */
const fila = (datos) => {
  const f = { ...datos }
  f.update = jest.fn(async (cambios) => Object.assign(f, cambios))
  f.destroy = jest.fn(async () => {})
  f.toJSON = () => {
    const { update, destroy, toJSON, ...valores } = f
    return valores
  }
  return f
}

beforeEach(() => {
  jest.clearAllMocks()
  // clearAllMocks no vacía las colas de mockResolvedValueOnce que un test dejó sin consumir.
  for (const m of [RadarTrack, RadarSet, RadarDetection, RadarDj]) m.findByPk.mockReset()
  Release.findByPk.mockReset()
  storage.inspeccionar.mockReset()
  delete process.env.RADAR_WORKER_URL
  delete process.env.RADAR_WAKE_TOKEN
  global.fetch = jest.fn(async () => ({ status: 202 }))
})

describe('candado de admin', () => {
  const rutas = [
    ['get', '/tracks'], ['post', '/tracks'], ['put', '/tracks/1'], ['delete', '/tracks/1'],
    ['post', '/tracks/1/upload'], ['post', '/tracks/1/upload/confirm'],
    ['get', '/djs'], ['post', '/djs'], ['get', '/sets'], ['post', '/sets'], ['get', '/sets/1'],
    ['get', '/sets/1/audio'], ['post', '/sets/1/upload'], ['post', '/sets/1/rescan'],
    ['put', '/detections/1'], ['get', '/jobs'], ['post', '/wake'], ['post', '/reindex'],
    ['get', '/rankings'], ['get', '/detections.csv'], ['get', '/detections/1/clip'],
  ]

  test.each(rutas)('%s %s sin token responde 401', async (metodo, ruta) => {
    const res = await request(app)[metodo](`/api/radar${ruta}`)
    expect(res.status).toBe(401)
  })

  test('un token sin rol admin no entra', async () => {
    const usuario = jwt.sign({ role: 'user', userId: 3 }, process.env.SECRET)
    const res = await request(app).get('/api/radar/tracks').set('Authorization', `Bearer ${usuario}`)
    expect(res.status).toBe(401)
  })
})

describe('catálogo', () => {
  test('crea un track válido y normaliza el ISRC', async () => {
    const res = await request(app).post('/api/radar/tracks').set('Authorization', auth)
      .send({ title: ' Ritual ', artist_credit: 'Ksenia', isrc: 'clabc2400001', bpm: 140 })
    expect(res.status).toBe(201)
    expect(RadarTrack.create).toHaveBeenCalledWith({ title: 'Ritual', artist_credit: 'Ksenia', isrc: 'CLABC2400001', bpm: 140 })
  })

  test('rechaza campos que no son del schema (claves del bucket, estado)', async () => {
    await request(app).post('/api/radar/tracks').set('Authorization', auth)
      .send({ title: 'A', artist_credit: 'B', master_key: 'masters/9/x.wav', status: 'indexed' })
    expect(RadarTrack.create).toHaveBeenCalledWith({ title: 'A', artist_credit: 'B' })
  })

  test('400 con errores por campo si falta el título o el ISRC es inválido', async () => {
    const res = await request(app).post('/api/radar/tracks').set('Authorization', auth)
      .send({ artist_credit: 'B', isrc: 'nope' })
    expect(res.status).toBe(400)
    expect(res.body.errores.map((e) => e.campo).sort()).toEqual(['isrc', 'title'])
  })

  test('400 si el release no existe', async () => {
    Release.findByPk.mockResolvedValueOnce(null)
    const res = await request(app).post('/api/radar/tracks').set('Authorization', auth)
      .send({ title: 'A', artist_credit: 'B', release_id: 99 })
    expect(res.status).toBe(400)
    expect(RadarTrack.create).not.toHaveBeenCalled()
  })

  test('id no numérico responde 400 antes de llegar a la base', async () => {
    const res = await request(app).put('/api/radar/tracks/1%20OR%201').set('Authorization', auth).send({})
    expect(res.status).toBe(400)
    expect(RadarTrack.findByPk).not.toHaveBeenCalled()
  })

  test('un id que desborda el INTEGER de Postgres es 400, no 500', async () => {
    const res = await request(app).get('/api/radar/sets/99999999999').set('Authorization', auth)
    expect(res.status).toBe(400)
    expect(RadarSet.findByPk).not.toHaveBeenCalled()
  })

  test('un track con detecciones no se borra (409)', async () => {
    const track = fila({ id: 4 })
    RadarTrack.findByPk.mockResolvedValueOnce(track)
    RadarDetection.count.mockResolvedValueOnce(3)
    const res = await request(app).delete('/api/radar/tracks/4').set('Authorization', auth)
    expect(res.status).toBe(409)
    expect(track.destroy).not.toHaveBeenCalled()
  })

  test('borrar un track limpia su audio y su fingerprint del bucket', async () => {
    const track = fila({ id: 4, master_key: null, audio_key: 'audio/4.flac', algo_version: 'v2.1' })
    RadarTrack.findByPk.mockResolvedValueOnce(track)
    const res = await request(app).delete('/api/radar/tracks/4').set('Authorization', auth)
    expect(res.status).toBe(204)
    expect(storage.borrarSinFallar.mock.calls.map((c) => c[0])).toEqual([null, 'audio/4.flac', 'fingerprints/v2.1/4.npz'])
  })
})

describe('subida de master', () => {
  test('firma con una clave elegida por el servidor', async () => {
    RadarTrack.findByPk.mockResolvedValueOnce(fila({ id: 5 }))
    const res = await request(app).post('/api/radar/tracks/5/upload').set('Authorization', auth)
      .send({ content_type: 'audio/wav', size: 80 * MB })
    expect(res.status).toBe(200)
    expect(res.body.key).toMatch(/^masters\/5\/[0-9a-f-]{36}\.wav$/)
    expect(res.body.headers).toEqual({ 'Content-Type': 'audio/wav' })
    expect(storage.firmarSubida).toHaveBeenCalledWith(res.body.key, 'audio/wav', 80 * MB)
  })

  test.each([
    [{ content_type: 'application/x-php', size: 10 }, 400],
    [{ content_type: 'audio/wav', size: 0 }, 400],
    [{ content_type: 'audio/wav', size: 301 * MB }, 413],
  ])('rechaza %o con %i', async (cuerpo, status) => {
    RadarTrack.findByPk.mockResolvedValueOnce(fila({ id: 5 }))
    const res = await request(app).post('/api/radar/tracks/5/upload').set('Authorization', auth).send(cuerpo)
    expect(res.status).toBe(status)
    expect(storage.firmarSubida).not.toHaveBeenCalled()
  })

  test.each([
    `masters/6/${UUID}.wav`, // de otro track
    `masters/5/../6/${UUID}.wav`,
    `audio/5.flac`,
    `masters/5/${UUID}.exe`,
  ])('confirmar rechaza la clave %s', async (key) => {
    RadarTrack.findByPk.mockResolvedValueOnce(fila({ id: 5 }))
    const res = await request(app).post('/api/radar/tracks/5/upload/confirm').set('Authorization', auth).send({ key })
    expect(res.status).toBe(400)
    expect(storage.inspeccionar).not.toHaveBeenCalled()
  })

  test('si el objeto no tiene el tipo declarado se borra y no se encola', async () => {
    const key = `masters/5/${UUID}.wav`
    RadarTrack.findByPk.mockResolvedValueOnce(fila({ id: 5 }))
    storage.inspeccionar.mockResolvedValueOnce({ size: 100, contentType: 'text/html' })
    const res = await request(app).post('/api/radar/tracks/5/upload/confirm').set('Authorization', auth).send({ key })
    expect(res.status).toBe(400)
    expect(storage.borrarSinFallar).toHaveBeenCalledWith(key)
    expect(RadarJob.create).not.toHaveBeenCalled()
  })

  test('confirmar actualiza el track, encola index_track con id numérico y toca el timbre', async () => {
    process.env.RADAR_WORKER_URL = 'https://worker.test'
    process.env.RADAR_WAKE_TOKEN = 'secreto'
    const key = `masters/5/${UUID}.wav`
    const track = fila({ id: 5, master_key: null })
    RadarTrack.findByPk.mockResolvedValueOnce(track)
    storage.inspeccionar.mockResolvedValueOnce({ size: 80 * MB, contentType: 'audio/wav' })

    const res = await request(app).post('/api/radar/tracks/5/upload/confirm').set('Authorization', auth).send({ key })

    expect(res.status).toBe(202)
    expect(res.body.despierto).toBe(true)
    expect(res.body.track).toMatchObject({ id: 5, status: 'pending' })
    expect(res.body.track).not.toHaveProperty('master_key') // la estructura del bucket no sale
    expect(track.update).toHaveBeenCalledWith({ master_key: key, status: 'pending', error: null }, { transaction: 'tx' })
    expect(RadarJob.create).toHaveBeenCalledWith({ type: 'index_track', payload: { track_id: 5 } }, { transaction: 'tx' })
    const [url, opciones] = global.fetch.mock.calls[0]
    expect(String(url)).toBe('https://worker.test/wake')
    expect(opciones.headers.Authorization).toBe('Bearer secreto')
    expect(opciones.redirect).toBe('error')
  })

  test('409 si el track ya tiene un index_track en curso', async () => {
    RadarTrack.findByPk.mockResolvedValueOnce(fila({ id: 5 }))
    RadarJob.findOne.mockResolvedValueOnce({ id: 1 })
    const res = await request(app).post('/api/radar/tracks/5/upload').set('Authorization', auth)
      .send({ content_type: 'audio/flac', size: 10 })
    expect(res.status).toBe(409)
    expect(RadarJob.findOne).toHaveBeenCalledWith({
      where: { type: 'index_track', status: ['queued', 'running'], payload: { track_id: 5 } },
    })
  })

  test('sin timbre configurado el job queda encolado igual', async () => {
    RadarTrack.findByPk.mockResolvedValueOnce(fila({ id: 5 }))
    storage.inspeccionar.mockResolvedValueOnce({ size: 10, contentType: 'audio/mpeg' })
    const res = await request(app).post('/api/radar/tracks/5/upload/confirm').set('Authorization', auth)
      .send({ key: `masters/5/${UUID}.mp3` })
    expect(res.status).toBe(202)
    expect(res.body.despierto).toBe(false)
    expect(global.fetch).not.toHaveBeenCalled()
    expect(RadarJob.create).toHaveBeenCalled()
  })
})

describe('sets', () => {
  test('un set nuevo nace en draft y valida el DJ', async () => {
    RadarDj.findByPk.mockResolvedValueOnce({ id: 2 })
    const res = await request(app).post('/api/radar/sets').set('Authorization', auth)
      .send({ title: 'Closing', dj_id: 2, played_on: '2026-11-30', source_url: 'https://soundcloud.com/x/y' })
    expect(res.status).toBe(201)
    expect(RadarSet.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft', dj_id: 2 }))
  })

  test('source_url con javascript: se rechaza', async () => {
    const res = await request(app).post('/api/radar/sets').set('Authorization', auth)
      .send({ title: 'X', source_url: 'javascript:alert(1)' })
    expect(res.status).toBe(400)
  })

  test('el detalle no expone la clave del audio', async () => {
    RadarSet.findByPk.mockResolvedValueOnce(fila({ id: 3, title: 'S', audio_key: `sets/3/${UUID}.wav` }))
    RadarDetection.findAll.mockResolvedValueOnce([fila({ id: 1, start_s: 10, clip_key: 'clips/3/1.mp3' })])
    const res = await request(app).get('/api/radar/sets/3').set('Authorization', auth)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      id: 3, title: 'S', tiene_audio: true, detecciones: [{ id: 1, start_s: 10, tiene_clip: true }],
    })
  })

  test('el audio se entrega como URL firmada y 404 si no hay', async () => {
    RadarSet.findByPk.mockResolvedValueOnce(fila({ id: 3, audio_key: null }))
    expect((await request(app).get('/api/radar/sets/3/audio').set('Authorization', auth)).status).toBe(404)

    RadarSet.findByPk.mockResolvedValueOnce(fila({ id: 3, audio_key: `sets/3/${UUID}.wav` }))
    const res = await request(app).get('/api/radar/sets/3/audio').set('Authorization', auth)
    expect(res.body.url).toBe(`https://bucket.test/sets/3/${UUID}.wav?descarga`)

    // audio_key apuntando fuera del set (el worker puede escribir esa columna): no se firma.
    RadarSet.findByPk.mockResolvedValueOnce(fila({ id: 3, audio_key: 'tracks/9/master.wav' }))
    expect((await request(app).get('/api/radar/sets/3/audio').set('Authorization', auth)).status).toBe(404)
  })

  test('confirmar un set guarda el tamaño real y encola scan_set', async () => {
    const key = `sets/3/${UUID}.flac`
    const set = fila({ id: 3, audio_key: null })
    RadarSet.findByPk.mockResolvedValueOnce(set)
    storage.inspeccionar.mockResolvedValueOnce({ size: 900 * MB, contentType: 'audio/flac' })
    const res = await request(app).post('/api/radar/sets/3/upload/confirm').set('Authorization', auth).send({ key })
    expect(res.status).toBe(202)
    expect(set.update).toHaveBeenCalledWith({ audio_key: key, size_bytes: 900 * MB, status: 'queued', error: null }, { transaction: 'tx' })
    expect(RadarJob.create).toHaveBeenCalledWith({ type: 'scan_set', payload: { set_id: 3 } }, { transaction: 'tx' })
  })

  test('re-escanear sin audio responde 409', async () => {
    RadarSet.findByPk.mockResolvedValueOnce(fila({ id: 3, audio_key: null }))
    const res = await request(app).post('/api/radar/sets/3/rescan').set('Authorization', auth)
    expect(res.status).toBe(409)
  })
})

describe('revisión', () => {
  test('confirmar firma con el admin del token', async () => {
    const det = fila({ id: 9, review_status: 'pendiente' })
    RadarDetection.findByPk.mockResolvedValueOnce(det)
    const res = await request(app).put('/api/radar/detections/9').set('Authorization', auth).send({ review_status: 'confirmada' })
    expect(res.status).toBe(200)
    expect(det.update).toHaveBeenCalledWith({ review_status: 'confirmada', reviewed_by: 7, reviewed_at: expect.any(Date) })
  })

  test('volver a pendiente borra quién y cuándo', async () => {
    const det = fila({ id: 9, review_status: 'confirmada' })
    RadarDetection.findByPk.mockResolvedValueOnce(det)
    await request(app).put('/api/radar/detections/9').set('Authorization', auth).send({ review_status: 'pendiente' })
    expect(det.update).toHaveBeenCalledWith({ review_status: 'pendiente', reviewed_by: null, reviewed_at: null })
  })

  test('un estado inventado es 400', async () => {
    const res = await request(app).put('/api/radar/detections/9').set('Authorization', auth).send({ review_status: 'ok' })
    expect(res.status).toBe(400)
  })
})

describe('cola', () => {
  test('no encola dos reindexaciones', async () => {
    RadarJob.findOne.mockResolvedValueOnce({ id: 1 })
    expect((await request(app).post('/api/radar/reindex').set('Authorization', auth)).status).toBe(409)
  })

  test('el timbre caído no rompe la respuesta', async () => {
    process.env.RADAR_WORKER_URL = 'https://worker.test'
    process.env.RADAR_WAKE_TOKEN = 'secreto'
    global.fetch = jest.fn(async () => { throw new Error('ECONNREFUSED') })
    const res = await request(app).post('/api/radar/wake').set('Authorization', auth)
    expect(res.status).toBe(202)
    expect(res.body).toEqual({ despierto: false })
  })
})

describe('reportes', () => {
  const get = (ruta) => request(app).get(`/api/radar${ruta}`).set('Authorization', auth)

  test('rankings: solo confirmadas, con el filtro de fechas como replacements', async () => {
    sequelize.query
      .mockResolvedValueOnce([{ id: 2, title: 'Ritual', sets: 3, djs: 2, detecciones: 4 }])
      .mockResolvedValueOnce([{ id: 5, name: 'Ksenia', sets: 2, tracks: 3, detecciones: 4 }])
      .mockResolvedValueOnce([{ mes: '2026-11', detecciones: 4, sets: 2 }])
    const res = await get('/rankings?desde=2026-01-01&hasta=2026-12-31')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      tracks: [{ id: 2, title: 'Ritual', sets: 3, djs: 2, detecciones: 4 }],
      djs: [{ id: 5, name: 'Ksenia', sets: 2, tracks: 3, detecciones: 4 }],
      evolucion: [{ mes: '2026-11', detecciones: 4, sets: 2 }],
    })
    for (const [sql, opciones] of sequelize.query.mock.calls) {
      expect(sql).toContain("review_status = 'confirmada'")
      expect(opciones.replacements).toEqual({ desde: '2026-01-01', hasta: '2026-12-31' })
    }
  })

  test.each(['?desde=ayer', '?hasta=2026-13-45', '?desde=2026-12-01&hasta=2026-01-01'])(
    'rankings con fechas inválidas (%s) responde 400',
    async (q) => {
      expect((await get(`/rankings${q}`)).status).toBe(400)
      expect(sequelize.query).not.toHaveBeenCalled()
    }
  )

  test('CSV con BOM, escapado y sin fórmulas ejecutables', async () => {
    sequelize.query.mockResolvedValueOnce([{
      id: 9, review_status: 'confirmada', set: 'Cierre, "sala" sur', dj: '=HYPERLINK("http://x")', country: 'CL',
      event: null, fecha: '2026-11-28', track: 'Ritual', artist: 'Ksenia', isrc: null,
      start_s: 3725.4, end_s: 3800, confidence: 0.94, source_url: null,
    }])
    const res = await get('/detections.csv')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/^text\/csv/)
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="atkl-radar-detecciones.*\.csv"/)
    expect(res.text.startsWith('﻿')).toBe(true)
    const [cabecera, linea] = res.text.replace(/^﻿/, '').trim().split('\r\n')
    expect(cabecera.split(',')[0]).toBe('deteccion_id')
    expect(linea).toContain('"Cierre, ""sala"" sur"')
    expect(linea).toContain(`"'=HYPERLINK(""http://x"")"`)
    expect(linea).toContain('1:02:05')
  })

  test('el clip se entrega firmado como descarga con nombre legible, 404 sin clip', async () => {
    RadarDetection.findByPk.mockResolvedValueOnce(fila({ id: 4, clip_key: null }))
    expect((await get('/detections/4/clip')).status).toBe(404)

    RadarDetection.findByPk.mockResolvedValueOnce(fila({
      id: 4, set_id: 3, clip_key: 'clips/3/4.mp3', start_s: 125,
      track: { title: 'Ritual' }, set: { title: 'Cierre', dj: { name: 'Ksenia' } },
    }))
    const res = await get('/detections/4/clip')
    expect(res.status).toBe(200)
    expect(res.body.url).toBe('https://bucket.test/clips/3/4.mp3?descarga')
    expect(storage.firmarDescarga).toHaveBeenCalledWith('clips/3/4.mp3', 'Ritual - Ksenia - 2m05s.mp3')
  })

  test('una clave de clip que no es la de esa detección no se firma (p. ej. un master)', async () => {
    storage.firmarDescarga.mockClear()
    RadarDetection.findByPk.mockResolvedValueOnce(fila({ id: 4, set_id: 3, clip_key: 'tracks/9/master.wav', start_s: 1 }))
    expect((await get('/detections/4/clip')).status).toBe(404)
    expect(storage.firmarDescarga).not.toHaveBeenCalled()
  })

  test('borrar un set borra también sus clips del bucket', async () => {
    RadarSet.findByPk.mockResolvedValueOnce(fila({ id: 3, audio_key: null }))
    RadarDetection.findAll.mockResolvedValueOnce([{ clip_key: 'clips/3/1.mp3' }, { clip_key: null }])
    const res = await request(app).delete('/api/radar/sets/3').set('Authorization', auth)
    expect(res.status).toBe(204)
    expect(storage.borrarVarios).toHaveBeenCalledWith(['clips/3/1.mp3'])
  })

  test('la revisión no devuelve la clave del clip', async () => {
    RadarDetection.findByPk.mockResolvedValueOnce(
      fila({ id: 1, review_status: 'pendiente', clip_key: 'clips/3/1.mp3' })
    )
    const res = await request(app).put('/api/radar/detections/1').set('Authorization', auth)
      .send({ review_status: 'confirmada' })
    expect(res.status).toBe(200)
    expect(res.body).not.toHaveProperty('clip_key')
    expect(res.body.tiene_clip).toBe(true)
  })
})
