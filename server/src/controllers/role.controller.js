// controllers/role.controller.js
import {
  getAllRoles as getAllRolesService,
  createRole as createRoleService,
  updateRole as updateRoleService,
  deleteRole as deleteRoleService,
} from '../services/roleService.js'
import { mensajeSeguro } from '../utils/mensajeSeguro.js'

/**
 * Un error con `status` es una respuesta prevista (label vacío, duplicado, no
 * encontrado) y se devuelve tal cual; lo que no lo trae es un bug y va al log
 * con stack. mensajeSeguro generaliza los 5xx en producción para no filtrar el
 * error crudo de Postgres. Mismo criterio que artists.routes.js.
 */
const responderError = (res, error, contexto) => {
  const status = error.status ?? 500
  if (status >= 500) console.error(contexto, error)
  res.status(status).json({ message: mensajeSeguro(error) })
}

export const getAllRoles = async (req, res) => {
  try {
    res.status(200).json(await getAllRolesService())
  } catch (error) {
    responderError(res, error, 'GET /roles')
  }
}

export const createRole = async (req, res) => {
  try {
    res.status(201).json(await createRoleService(req.body))
  } catch (error) {
    responderError(res, error, 'POST /roles')
  }
}

export const updateRole = async (req, res) => {
  try {
    res.json(await updateRoleService(req.params.id, req.body))
  } catch (error) {
    responderError(res, error, 'PUT /roles/:id')
  }
}

export const deleteRole = async (req, res) => {
  try {
    res.json(await deleteRoleService(req.params.id))
  } catch (error) {
    responderError(res, error, 'DELETE /roles/:id')
  }
}

export default { getAllRoles, createRole, updateRole, deleteRole }
