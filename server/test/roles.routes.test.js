/**
 * Tests del ABM de roles: lo que importa es que el catálogo deje de ser de
 * solo lectura sin abrirse de más.
 *
 * Se mockean los modelos (no hay base) y el middleware de admin (no hay token).
 * Lo verificado es el contrato de la ruta: etiqueta obligatoria, duplicado como
 * 409 y no como 500, y que borrar un rol primero lo desasigne de los artistas.
 */
import express from 'express'
import request from 'supertest'
import Role from '../src/models/role.model.js'
import ArtistRoles from '../src/models/artist_role.model.js'

jest.mock('../src/models/role.model.js', () => ({
  __esModule: true,
  default: {
    findAll: jest.fn(async () => [{ id: 1, label: 'DJ' }]),
    findByPk: jest.fn(async (id) => ({ id: Number(id), label: 'DJ' })),
    create: jest.fn(async (data) => ({ id: 1, ...data })),
    update: jest.fn(async () => [1]),
    destroy: jest.fn(async () => 1),
  },
}))

jest.mock('../src/models/artist_role.model.js', () => ({
  __esModule: true,
  default: { destroy: jest.fn(async () => 2) },
}))

jest.mock('../src/middlewares/verifyTokenAdmin.js', () => ({
  verifyTokenAdmin: (req, res, next) => next(),
}))

import rolesRouter from '../src/routes/roles.routes.js'

const app = express()
app.use(express.json())
app.use('/api', rolesRouter)

const errorDeUnicidad = () => {
  const error = new Error('duplicate key value violates unique constraint')
  error.name = 'SequelizeUniqueConstraintError'
  return error
}

beforeEach(() => jest.clearAllMocks())

describe('POST /api/roles', () => {
  test('crea el rol con la etiqueta recortada', async () => {
    const res = await request(app).post('/api/roles').send({ label: '  Live Act  ' })

    expect(res.status).toBe(201)
    expect(Role.create).toHaveBeenCalledWith({ label: 'Live Act' })
  })

  test('rechaza una etiqueta vacía con 400 y no toca la base', async () => {
    const res = await request(app).post('/api/roles').send({ label: '   ' })

    expect(res.status).toBe(400)
    expect(Role.create).not.toHaveBeenCalled()
  })

  test('una etiqueta repetida responde 409, no 500', async () => {
    Role.create.mockRejectedValueOnce(errorDeUnicidad())

    const res = await request(app).post('/api/roles').send({ label: 'DJ' })

    expect(res.status).toBe(409)
  })
})

describe('PUT /api/roles/:id', () => {
  test('un id no numérico se corta antes de llegar al modelo', async () => {
    const res = await request(app).put('/api/roles/notanumber').send({ label: 'DJ' })

    expect(res.status).toBe(400)
    expect(Role.update).not.toHaveBeenCalled()
  })

  test('un rol inexistente responde 404', async () => {
    Role.update.mockResolvedValueOnce([0])

    const res = await request(app).put('/api/roles/99').send({ label: 'Nuevo' })

    expect(res.status).toBe(404)
  })
})

describe('DELETE /api/roles/:id', () => {
  test('desasigna el rol de los artistas ANTES de borrarlo', async () => {
    const orden = []
    ArtistRoles.destroy.mockImplementationOnce(async () => {
      orden.push('artist_roles')
      return 2
    })
    Role.destroy.mockImplementationOnce(async () => {
      orden.push('role')
      return 1
    })

    const res = await request(app).delete('/api/roles/3')

    expect(res.status).toBe(200)
    expect(ArtistRoles.destroy).toHaveBeenCalledWith({ where: { role_id: '3' } })
    // Al revés fallaría por clave foránea si la FK no quedó con ON DELETE CASCADE.
    expect(orden).toEqual(['artist_roles', 'role'])
  })

  test('un rol inexistente responde 404 y no borra asignaciones', async () => {
    Role.findByPk.mockResolvedValueOnce(null)

    const res = await request(app).delete('/api/roles/99')

    expect(res.status).toBe(404)
    expect(ArtistRoles.destroy).not.toHaveBeenCalled()
  })
})
