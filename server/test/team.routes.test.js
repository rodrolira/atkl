/**
 * Tests de /api/team. Se mockea el modelo (no hay base) y Cloudinary; multer
 * corre de verdad para ejercitar el multipart, el tope de tamaño y el filtro de
 * formato. El token de admin es real: así se prueba el CRUD con y sin token.
 */
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'
import TeamMember from '../src/models/teammember.model.js'
import Artist from '../src/models/artist.model.js'

jest.mock('../src/models/teammember.model.js', () => ({
  __esModule: true,
  default: {
    findAll: jest.fn(),
    findOne: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn(async (data) => ({ id: 1, ...data })),
    destroy: jest.fn(),
  },
}))

jest.mock('../src/models/artist.model.js', () => ({
  __esModule: true,
  default: { findByPk: jest.fn() },
}))

jest.mock('../config/cloudinary.js', () => ({ __esModule: true, default: {} }))

const mockUrlSubida = 'https://res.cloudinary.com/x/image/upload/team/foto.png'
jest.mock('multer-storage-cloudinary', () => ({
  CloudinaryStorage: class {
    _handleFile(req, file, cb) {
      file.stream.resume()
      file.stream.on('end', () => cb(null, { path: mockUrlSubida, filename: 'foto' }))
    }
    _removeFile(req, file, cb) {
      cb(null)
    }
  },
}))

import teamRouter from '../src/routes/team.routes.js'

process.env.SECRET = 'test-secret'
const token = jwt.sign({ role: 'admin', adminId: 1 }, process.env.SECRET)
const auth = `Bearer ${token}`

const app = express()
app.use(express.json())
app.use('/api', teamRouter)
app.use((err, req, res, _next) => {
  res.status(err.status || 500).json({ error: { message: err.message } })
})

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

beforeEach(() => jest.clearAllMocks())

describe('GET /api/team (público)', () => {
  test('pide solo los activos, ordenados por display_order y nombre', async () => {
    TeamMember.findAll.mockResolvedValue([{ id: 1, name: 'Ana' }])

    const res = await request(app).get('/api/team')

    expect(res.status).toBe(200)
    expect(res.body).toEqual([{ id: 1, name: 'Ana' }])
    expect(TeamMember.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { is_active: true },
        order: [['display_order', 'ASC'], ['name', 'ASC']],
      })
    )
  })

  test('un error de la base responde 500 sin el stack', async () => {
    TeamMember.findAll.mockRejectedValue(new Error('boom'))

    const res = await request(app).get('/api/team')

    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.js/)
  })
})

describe('GET /api/team/all (admin)', () => {
  test('sin token responde 401', async () => {
    expect((await request(app).get('/api/team/all')).status).toBe(401)
  })

  test('con token incluye inactivos (sin filtro where)', async () => {
    TeamMember.findAll.mockResolvedValue([])

    const res = await request(app).get('/api/team/all').set('Authorization', auth)

    expect(res.status).toBe(200)
    expect(TeamMember.findAll.mock.calls[0][0].where).toBeUndefined()
  })
})

describe('GET /api/team/:id', () => {
  test('filtra por activo: inexistente o inactivo es 404', async () => {
    TeamMember.findOne.mockResolvedValue(null)

    const res = await request(app).get('/api/team/5')

    expect(res.status).toBe(404)
    expect(TeamMember.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: '5', is_active: true } })
    )
  })

  test('id no numérico es 400', async () => {
    expect((await request(app).get('/api/team/abc')).status).toBe(400)
  })
})

describe('POST /api/team', () => {
  test('sin token responde 401 y no crea', async () => {
    const res = await request(app).post('/api/team').field('name', 'Ana')
    expect(res.status).toBe(401)
    expect(TeamMember.create).not.toHaveBeenCalled()
  })

  test('crea con imagen y solo los campos permitidos', async () => {
    const res = await request(app)
      .post('/api/team')
      .set('Authorization', auth)
      .field('name', 'Ana')
      .field('position', 'A&R')
      .field('display_order', '2')
      .field('is_active', 'false')
      .field('id', '999')
      .field('image_url', 'https://ajeno.test/x.png')
      .attach('image', PNG, 'foto.png')

    expect(res.status).toBe(201)
    expect(TeamMember.create).toHaveBeenCalledWith({
      name: 'Ana',
      position: 'A&R',
      display_order: 2,
      is_active: false,
      image_url: mockUrlSubida,
    })
  })

  test('nombre vacío es 400 con error por campo', async () => {
    const res = await request(app).post('/api/team').set('Authorization', auth).field('name', '')

    expect(res.status).toBe(400)
    expect(res.body.errores).toEqual([expect.objectContaining({ campo: 'name' })])
  })

  test.each([
    ['javascript:alert(1)'],
    ['data:text/html,<script>alert(1)</script>'],
    ['http://instagram.com/ana'],
    ['no-es-url'],
  ])('rechaza el link %s', async (link) => {
    const res = await request(app)
      .post('/api/team')
      .set('Authorization', auth)
      .field('name', 'Ana')
      .field('instagram_link', link)

    expect(res.status).toBe(400)
    expect(res.body.errores).toEqual([expect.objectContaining({ campo: 'instagram_link' })])
    expect(TeamMember.create).not.toHaveBeenCalled()
  })

  test('acepta links https', async () => {
    const res = await request(app)
      .post('/api/team')
      .set('Authorization', auth)
      .field('name', 'Ana')
      .field('linkedin_link', 'https://www.linkedin.com/in/ana')

    expect(res.status).toBe(201)
  })

  test('rechaza un archivo que no es imagen con 400', async () => {
    const res = await request(app)
      .post('/api/team')
      .set('Authorization', auth)
      .field('name', 'Ana')
      .attach('image', Buffer.from('hola'), { filename: 'nota.txt', contentType: 'text/plain' })

    expect(res.status).toBe(400)
    expect(TeamMember.create).not.toHaveBeenCalled()
  })

  test('rechaza una imagen de más de 5 MB con 413', async () => {
    const res = await request(app)
      .post('/api/team')
      .set('Authorization', auth)
      .field('name', 'Ana')
      .attach('image', Buffer.alloc(5 * 1024 * 1024 + 1), 'grande.png')

    expect(res.status).toBe(413)
    expect(TeamMember.create).not.toHaveBeenCalled()
  })
})

describe('PUT /api/team/:id', () => {
  test('sin token responde 401', async () => {
    expect((await request(app).put('/api/team/1').field('name', 'X')).status).toBe(401)
  })

  test('un campo vacío se guarda como null (borra el link)', async () => {
    const update = jest.fn(async (d) => ({ id: 1, ...d }))
    TeamMember.findByPk.mockResolvedValue({ update })

    const res = await request(app)
      .put('/api/team/1')
      .set('Authorization', auth)
      .field('instagram_link', '')
      .field('is_active', 'true')

    expect(res.status).toBe(200)
    expect(update).toHaveBeenCalledWith({ instagram_link: null, is_active: true })
  })

  test('inexistente es 404', async () => {
    TeamMember.findByPk.mockResolvedValue(null)

    const res = await request(app).put('/api/team/9').set('Authorization', auth).field('name', 'X')

    expect(res.status).toBe(404)
  })

  test('orden negativo es 400', async () => {
    const res = await request(app)
      .put('/api/team/1')
      .set('Authorization', auth)
      .field('display_order', '-1')

    expect(res.status).toBe(400)
  })
})

describe('DELETE /api/team/:id', () => {
  test('sin token responde 401 y no borra', async () => {
    expect((await request(app).delete('/api/team/1')).status).toBe(401)
    expect(TeamMember.destroy).not.toHaveBeenCalled()
  })

  test('con token borra', async () => {
    TeamMember.destroy.mockResolvedValue(1)
    const res = await request(app).delete('/api/team/1').set('Authorization', auth)
    expect(res.status).toBe(200)
  })

  test('inexistente es 404', async () => {
    TeamMember.destroy.mockResolvedValue(0)
    const res = await request(app).delete('/api/team/1').set('Authorization', auth)
    expect(res.status).toBe(404)
  })
})

describe('vínculo con un artista (artist_id)', () => {
  test('vincula a un artista existente', async () => {
    Artist.findByPk.mockResolvedValue({ id: 3 })

    const res = await request(app)
      .post('/api/team')
      .set('Authorization', auth)
      .field('name', 'Ana')
      .field('artist_id', '3')

    expect(res.status).toBe(201)
    expect(TeamMember.create).toHaveBeenCalledWith({ name: 'Ana', artist_id: 3 })
  })

  test('un artista que no existe es 400 y no crea', async () => {
    Artist.findByPk.mockResolvedValue(null)

    const res = await request(app)
      .post('/api/team')
      .set('Authorization', auth)
      .field('name', 'Ana')
      .field('artist_id', '99')

    expect(res.status).toBe(400)
    expect(res.body.errores).toEqual([expect.objectContaining({ campo: 'artist_id' })])
    expect(TeamMember.create).not.toHaveBeenCalled()
  })

  test.each([['abc'], ['-1'], ['1.5']])('artist_id %s es 400', async (valor) => {
    const res = await request(app)
      .post('/api/team')
      .set('Authorization', auth)
      .field('name', 'Ana')
      .field('artist_id', valor)

    expect(res.status).toBe(400)
    expect(Artist.findByPk).not.toHaveBeenCalled()
  })

  test('vacío desvincula sin consultar artistas', async () => {
    const update = jest.fn(async () => {})
    TeamMember.findByPk.mockResolvedValue({ update })

    const res = await request(app).put('/api/team/1').set('Authorization', auth).field('artist_id', '')

    expect(res.status).toBe(200)
    expect(update).toHaveBeenCalledWith({ artist_id: null })
    expect(Artist.findByPk).not.toHaveBeenCalled()
  })

  test('la lista pública solo trae id y nombre del artista, no su email', async () => {
    TeamMember.findAll.mockResolvedValue([])

    await request(app).get('/api/team')

    expect(TeamMember.findAll.mock.calls[0][0].include).toEqual([
      expect.objectContaining({ as: 'artist', attributes: ['id', 'artist_name'] }),
    ])
  })
})

