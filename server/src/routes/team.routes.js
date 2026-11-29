// routes/team.routes.js
import express from 'express'
import {
  getTeam,
  getAllTeam,
  getTeamMemberById,
  addTeamMember,
  updateTeamMember,
  deleteTeamMember,
} from '../services/teamService.js'
import { verifyTokenAdmin } from '../middlewares/verifyTokenAdmin.js'
import { subirImagen } from '../middlewares/subidaImagen.js'
import { validarIdNumerico } from '../middlewares/validarIdNumerico.js'
import { mensajeSeguro } from '../utils/mensajeSeguro.js'
// validarArtista no tiene nada de artista: arma el 400 con errores por campo
// para cualquier schema de zod.
import { validarArtista as validar } from '../../schemas/artist.schema.js'
import { crearMiembroSchema, actualizarMiembroSchema } from '../../schemas/team.schema.js'

const router = express.Router()

const MAX_IMAGEN = 5 * 1024 * 1024
const subirFoto = subirImagen('team', 'image', { maxBytes: MAX_IMAGEN })

/** Mismo criterio que artists.routes: 4xx tal cual, 5xx sin filtrar internals. */
const responderError = (res, error, contexto) => {
  const status = error.status ?? 500
  if (status >= 500) console.error(contexto, error)
  res.status(status).json({ message: mensajeSeguro(error), errores: error.errores })
}

/**
 * `image_url` sale solo de lo que subió multer: aceptarla del cuerpo dejaría
 * apuntar la foto a cualquier URL.
 */
const datosConImagen = (req, schema) => {
  if (req.file && !req.file.path) {
    const error = new Error('No se pudo guardar la imagen: el almacenamiento no devolvió una URL')
    error.status = 502
    throw error
  }

  const { image_url: _a, image: _b, ...cuerpo } = req.body ?? {}
  const datos = validar(schema, cuerpo)
  return req.file ? { ...datos, image_url: req.file.path } : datos
}

const manejar = (contexto, fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (error) {
    responderError(res, error, contexto)
  }
}

router.get('/team', manejar('Error listing team:', async (req, res) => {
  res.status(200).json(await getTeam())
}))

// Antes de /team/:id. No pasa por el caché del CDN: la función de Vercel solo
// pide /team, así que los inactivos nunca quedan guardados en el edge.
router.get('/team/all', verifyTokenAdmin, manejar('Error listing team:', async (req, res) => {
  res.status(200).json(await getAllTeam())
}))

router.get('/team/:id', validarIdNumerico(), manejar('Error getting team member:', async (req, res) => {
  res.status(200).json(await getTeamMemberById(req.params.id))
}))

router.post('/team', verifyTokenAdmin, subirFoto, manejar('Error adding team member:', async (req, res) => {
  res.status(201).json(await addTeamMember(datosConImagen(req, crearMiembroSchema)))
}))

router.put('/team/:id', verifyTokenAdmin, validarIdNumerico(), subirFoto, manejar('Error updating team member:', async (req, res) => {
  const member = await updateTeamMember(req.params.id, datosConImagen(req, actualizarMiembroSchema))
  if (!member) return res.status(404).json({ message: 'Team member not found' })
  res.status(200).json(member)
}))

router.delete('/team/:id', verifyTokenAdmin, validarIdNumerico(), manejar('Error deleting team member:', async (req, res) => {
  await deleteTeamMember(req.params.id)
  res.status(200).json({ message: 'Team member deleted' })
}))

export default router
